const { spawn } = require('child_process');
const { Events, PermissionsBitField } = require('discord.js');
const mongoose = require('mongoose');
const {
    joinVoiceChannel,
    createAudioPlayer,
    createAudioResource,
    AudioPlayerStatus,
    VoiceConnectionStatus,
    NoSubscriberBehavior,
    StreamType,
    entersState,
} = require('@discordjs/voice');

const { synthesizeTtsBuffer, synthesizeTtsPlayback } = require('./ttsManager');
const { getFfmpegPath, getChildProcessEnv, ensureYtdlpCommand } = require('./binaryResolver');
const { isOwner } = require('./adminManager');
const GuildVoiceConfig = require('../schema/guildvoiceschema');

const IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const EMPTY_VC_TIMEOUT_MS = 30 * 1000; // 30 seconds
const NORMALIZE_AUDIO_FILTER = 'dynaudnorm=f=100:g=5:p=0.7:m=30:s=5';
const DEFAULT_GUILD_VOICE = { volume: 100, normalize: true };

// Map<guildId, GuildVoiceState>
const guildStates = new Map();
// Map<guildId, { volume, normalize }>
const guildVoiceSettings = new Map();
let voiceEventsInitialized = false;

function clampVolume(val) {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n)) return 100;
    return Math.max(0, Math.min(200, n));
}

async function initVoiceSettings() {
    if (mongoose.connection.readyState !== 1) return;
    try {
        const docs = await GuildVoiceConfig.find({});
        guildVoiceSettings.clear();
        for (const doc of docs) {
            if (!doc?.guildId) continue;
            guildVoiceSettings.set(doc.guildId, {
                volume: clampVolume(doc.volume ?? DEFAULT_GUILD_VOICE.volume),
                normalize: typeof doc.normalize === 'boolean' ? doc.normalize : DEFAULT_GUILD_VOICE.normalize,
            });
        }
        console.log(`✅ Loaded ${guildVoiceSettings.size} guild voice setting(s) into cache.`);
    } catch (err) {
        console.error('❌ Failed to load guild voice settings:', err?.message || err);
    }
}

function getGuildVoiceSettings(guildId) {
    const cached = guildId ? guildVoiceSettings.get(guildId) : null;
    if (!cached) return { ...DEFAULT_GUILD_VOICE };
    return {
        volume: clampVolume(cached.volume),
        normalize: typeof cached.normalize === 'boolean' ? cached.normalize : DEFAULT_GUILD_VOICE.normalize,
    };
}

async function setGuildVolume(guildId, level) {
    const clamped = clampVolume(level);
    const current = getGuildVoiceSettings(guildId);
    guildVoiceSettings.set(guildId, { volume: clamped, normalize: current.normalize });

    const state = guildStates.get(guildId);
    const appliedLive = Boolean(state?.currentResource?.volume);
    if (appliedLive) {
        state.currentResource.volume.setVolumeLogarithmic(clamped / 100);
    }

    if (mongoose.connection.readyState === 1) {
        await GuildVoiceConfig.findOneAndUpdate(
            { guildId },
            { guildId, volume: clamped, normalize: current.normalize },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { volume: clamped, appliedLive };
}

async function setGuildNormalize(guildId, enabled) {
    const boolEnabled = Boolean(enabled);
    const current = getGuildVoiceSettings(guildId);
    guildVoiceSettings.set(guildId, { volume: current.volume, normalize: boolEnabled });

    if (mongoose.connection.readyState === 1) {
        await GuildVoiceConfig.findOneAndUpdate(
            { guildId },
            { guildId, volume: current.volume, normalize: boolEnabled },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { normalize: boolEnabled };
}

function buildAudioFilterArgs({ atempo = null, normalize = true } = {}) {
    const filters = [];
    if (atempo !== null && atempo !== undefined) filters.push(`atempo=${atempo}`);
    if (normalize) filters.push(NORMALIZE_AUDIO_FILTER);
    return filters.length > 0 ? ['-af', filters.join(',')] : [];
}

function resolveFfmpegPath() {
    return getFfmpegPath();
}

function clearTimers(state) {
    if (state.idleTimer) {
        clearTimeout(state.idleTimer);
        state.idleTimer = null;
    }
    if (state.emptyTimer) {
        clearTimeout(state.emptyTimer);
        state.emptyTimer = null;
    }
}

function killFfmpeg(proc) {
    if (!proc || proc.killed) return;
    try {
        proc.kill('SIGKILL');
    } catch {}
}

async function safeCleanup(fn) {
    if (typeof fn !== 'function') return;
    try {
        await fn();
    } catch {}
}

function scheduleIdleLeave(guildId, state) {
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
        const latest = guildStates.get(guildId);
        if (latest && !latest.processing && !latest.current && latest.queue.length === 0) {
            leave(guildId);
        }
    }, IDLE_TIMEOUT_MS);
}

function createGuildState(guildId) {
    const player = createAudioPlayer({
        behaviors: {
            noSubscriber: NoSubscriberBehavior.Stop,
        },
    });

    const state = {
        guildId,
        connection: null,
        channelId: null,
        connectingPromise: null,
        connectingChannelId: null,
        player,
        queue: [],
        current: null,
        currentResource: null,
        currentFfmpeg: null,
        currentHelperProc: null,
        currentSkipped: false,
        processing: false,
        idleTimer: null,
        emptyTimer: null,
        destroyed: false,
    };

    guildStates.set(guildId, state);
    return state;
}

function cleanupState(guildId) {
    const state = guildStates.get(guildId);
    if (!state) return;

    state.destroyed = true;
    state.currentSkipped = true;
    clearTimers(state);

    killFfmpeg(state.currentFfmpeg);
    state.currentFfmpeg = null;
    killFfmpeg(state.currentHelperProc);
    state.currentHelperProc = null;

    const queuedItems = state.queue.splice(0, state.queue.length);
    for (const item of queuedItems) {
        safeCleanup(item.cleanup);
    }

    try {
        state.player.stop(true);
    } catch {}

    if (state.connection) {
        try {
            if (state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
                state.connection.destroy();
            }
        } catch {}
        state.connection = null;
    }

    state.channelId = null;
    state.current = null;
    state.currentResource = null;
    guildStates.delete(guildId);
}

/**
 * Register Discord voice state listener to auto-clean on bot kick or empty VC.
 */
function initVoiceEvents(client) {
    if (voiceEventsInitialized) return;
    voiceEventsInitialized = true;

    client.on(Events.VoiceStateUpdate, (oldState, newState) => {
        const guild = newState.guild || oldState.guild;
        if (!guild) return;

        const state = guildStates.get(guild.id);
        if (!state) return;

        // If the bot itself was disconnected
        if (oldState.id === client.user?.id) {
            if (oldState.channelId && !newState.channelId) {
                cleanupState(guild.id);
                return;
            }
            if (newState.channelId) {
                state.channelId = newState.channelId;
            }
        }

        if (!state.channelId) return;
        const botChannel = guild.channels.cache.get(state.channelId);
        if (!botChannel || !botChannel.members) return;

        const humanCount = botChannel.members.filter(m => !m.user.bot).size;
        if (humanCount === 0) {
            if (!state.emptyTimer) {
                state.emptyTimer = setTimeout(() => {
                    const latest = guildStates.get(guild.id);
                    if (!latest || !latest.channelId) return;
                    const ch = guild.channels.cache.get(latest.channelId);
                    const humansNow = ch?.members ? ch.members.filter(m => !m.user.bot).size : 0;
                    if (humansNow === 0) {
                        leave(guild.id);
                    }
                }, EMPTY_VC_TIMEOUT_MS);
            }
        } else if (state.emptyTimer) {
            clearTimeout(state.emptyTimer);
            state.emptyTimer = null;
        }
    });
}

async function connectToChannel(guild, voiceChannel, state) {
    if (state.connection) {
        try {
            if (state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
                state.connection.destroy();
            }
        } catch {}
        state.connection = null;
    }

    const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false,
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
            await Promise.race([
                entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
                entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
            ]);
        } catch {
            if (guildStates.get(guild.id)?.connection === connection) {
                cleanupState(guild.id);
            } else {
                try {
                    if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
                        connection.destroy();
                    }
                } catch {}
            }
        }
    });

    connection.on('error', (err) => {
        console.error(`Voice connection error in guild ${guild.id}:`, err?.message || err);
    });

    try {
        await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch (err) {
        try {
            if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
                connection.destroy();
            }
        } catch {}
        throw new Error(`failed to connect to voice channel: ${err?.message || err}`);
    }

    connection.subscribe(state.player);
    state.connection = connection;
    state.channelId = voiceChannel.id;
}

function runFfmpegPlayback(state, ffmpeg) {
    return new Promise((resolve) => {
        state.currentFfmpeg = ffmpeg;
        let stderrBuf = '';
        let settled = false;
        let enteredPlaying = false;
        let bufferingTimer = null;
        let idleWaitTimer = null;
        let bytesEmitted = 0;
        let ffmpegClosed = false;
        let ffmpegExitCode = null;
        let idlePending = false;

        const finish = (outcome) => {
            if (settled) return;
            settled = true;
            if (bufferingTimer) {
                clearTimeout(bufferingTimer);
                bufferingTimer = null;
            }
            if (idleWaitTimer) {
                clearTimeout(idleWaitTimer);
                idleWaitTimer = null;
            }
            state.player.off(AudioPlayerStatus.Playing, onPlaying);
            state.player.off(AudioPlayerStatus.Idle, onIdle);
            state.player.off('error', onPlayerError);
            killFfmpeg(ffmpeg);
            if (state.currentFfmpeg === ffmpeg) {
                state.currentFfmpeg = null;
            }
            if (state.currentHelperProc) {
                killFfmpeg(state.currentHelperProc);
                state.currentHelperProc = null;
            }
            state.currentResource = null;
            resolve(outcome);
        };

        const resolveAfterIdle = () => {
            if (settled) return;
            if (state.currentSkipped) {
                return finish({ ok: false, skipped: true });
            }
            if (ffmpegExitCode && ffmpegExitCode !== 0) {
                return finish({
                    ok: false,
                    skipped: false,
                    error: new Error(stderrBuf.trim().slice(0, 250) || `ffmpeg exited with code ${ffmpegExitCode}`),
                });
            }
            if (bytesEmitted === 0) {
                return finish({
                    ok: false,
                    skipped: false,
                    error: new Error(stderrBuf.trim().slice(0, 250) || 'ffmpeg produced no audio data'),
                });
            }
            return finish({ ok: true, skipped: false });
        };

        const onPlaying = () => {
            enteredPlaying = true;
            if (bufferingTimer) {
                clearTimeout(bufferingTimer);
                bufferingTimer = null;
            }
        };

        const onIdle = () => {
            if (state.currentSkipped || ffmpegClosed) {
                return resolveAfterIdle();
            }
            idlePending = true;
            idleWaitTimer = setTimeout(() => {
                resolveAfterIdle();
            }, 350);
        };

        const onPlayerError = (err) => {
            console.error(`AudioPlayer error in guild ${state.guildId}:`, err?.message || err);
            finish({ ok: false, skipped: state.currentSkipped, error: err });
        };

        ffmpeg.stderr.on('data', (chunk) => {
            if (stderrBuf.length < 1024) {
                stderrBuf += chunk.toString();
            }
        });

        ffmpeg.stdout.on('data', (chunk) => {
            bytesEmitted += chunk.length;
        });

        ffmpeg.stdout.on('error', (err) => {
            if (err && err.code !== 'EPIPE') {
                console.error(`ffmpeg stdout error in guild ${state.guildId}:`, err.message);
            }
        });

        ffmpeg.on('error', (err) => {
            console.error(`ffmpeg spawn error in guild ${state.guildId}:`, err?.message || err);
            try {
                state.player.stop(true);
            } catch {}
            finish({ ok: false, skipped: state.currentSkipped, error: err });
        });

        ffmpeg.on('close', (code) => {
            ffmpegClosed = true;
            ffmpegExitCode = code;
            if (code && code !== 0 && !state.currentSkipped && stderrBuf.trim()) {
                console.warn(`ffmpeg exited (${code}) in guild ${state.guildId}: ${stderrBuf.trim().slice(0, 250)}`);
            }
            if (idlePending && !settled) {
                resolveAfterIdle();
                return;
            }
            if (code && code !== 0 && !state.currentSkipped && !enteredPlaying && !settled) {
                try {
                    state.player.stop(true);
                } catch {}
                finish({
                    ok: false,
                    skipped: false,
                    error: new Error(stderrBuf.trim().slice(0, 250) || `ffmpeg exited with code ${code}`),
                });
            }
        });

        state.player.once(AudioPlayerStatus.Playing, onPlaying);
        state.player.once(AudioPlayerStatus.Idle, onIdle);
        state.player.once('error', onPlayerError);

        bufferingTimer = setTimeout(() => {
            if (!settled && !enteredPlaying) {
                try {
                    state.player.stop(true);
                } catch {}
                finish({
                    ok: false,
                    skipped: false,
                    error: new Error('audio stream timed out while buffering'),
                });
            }
        }, 25000);

        try {
            const resource = createAudioResource(ffmpeg.stdout, {
                inputType: StreamType.Raw,
                inlineVolume: true,
            });
            const { volume } = getGuildVoiceSettings(state.guildId);
            if (resource.volume) {
                resource.volume.setVolumeLogarithmic(volume / 100);
            }
            state.currentResource = resource;
            state.player.play(resource);
        } catch (err) {
            finish({ ok: false, skipped: state.currentSkipped, error: err });
        }
    });
}

function playFfmpegStream(state, ffmpegArgs) {
    const ffmpeg = spawn(resolveFfmpegPath(), ffmpegArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: getChildProcessEnv(),
    });
    return runFfmpegPlayback(state, ffmpeg);
}

async function playFfmpegInput(state, { buffer = null, stream = null, format = 'mp3', speed = 1.0, needsAtempo = false } = {}) {
    const { normalize } = getGuildVoiceSettings(state.guildId);
    const ffmpegArgs = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-fflags',
        'nobuffer',
        '-flags',
        'low_delay',
        '-probesize',
        '32',
        '-analyzeduration',
        '0',
        ...(format ? ['-f', format] : []),
        '-i',
        'pipe:0',
        '-vn',
        ...buildAudioFilterArgs({ atempo: needsAtempo ? speed : null, normalize }),
        '-f',
        's16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        'pipe:1',
    ];

    const ffmpeg = spawn(resolveFfmpegPath(), ffmpegArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: getChildProcessEnv(),
    });

    ffmpeg.stdin.on('error', () => {});

    if (buffer) {
        ffmpeg.stdin.end(buffer);
        return runFfmpegPlayback(state, ffmpeg);
    }

    if (stream) {
        stream.on('error', () => {
            try { ffmpeg.stdin.destroy(); } catch {}
            try { killFfmpeg(ffmpeg); } catch {}
        });
        stream.pipe(ffmpeg.stdin);
        const cleanupStream = () => {
            try {
                if (!stream.destroyed) stream.destroy();
            } catch {}
        };
        const outcome = await runFfmpegPlayback(state, ffmpeg);
        cleanupStream();
        return outcome;
    }

    try { ffmpeg.stdin.end(); } catch {}
    return runFfmpegPlayback(state, ffmpeg);
}

function playFfmpegBuffer(state, inputBuffer, opts = {}) {
    return playFfmpegInput(state, { buffer: inputBuffer, format: 'mp3', ...opts });
}

async function playYtdlpPipe(state, originalUrl) {
    const { getCookieArgs, getYtdlpRuntimeArgs } = require('./ytdlpHelper');
    const ytdlp = await ensureYtdlpCommand();
    const yt = spawn(
        ytdlp.command,
        [
            ...ytdlp.prefixArgs,
            ...getCookieArgs(),
            ...getYtdlpRuntimeArgs(),
            '--quiet',
            '--no-warnings',
            '--no-playlist',
            '--playlist-items',
            '1',
            '-f',
            'bestaudio/best',
            '-o',
            '-',
            '--',
            originalUrl,
        ],
        {
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: getChildProcessEnv(),
        }
    );

    state.currentHelperProc = yt;

    const { normalize } = getGuildVoiceSettings(state.guildId);
    const ffmpeg = spawn(
        resolveFfmpegPath(),
        [
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            'pipe:0',
            '-vn',
            '-analyzeduration',
            '0',
            ...buildAudioFilterArgs({ normalize }),
            '-f',
            's16le',
            '-ar',
            '48000',
            '-ac',
            '2',
            'pipe:1',
        ],
        {
            shell: false,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: getChildProcessEnv(),
        }
    );

    yt.on('error', () => {
        try { ffmpeg.stdin.destroy(); } catch {}
        killFfmpeg(ffmpeg);
    });
    yt.stdout.on('error', () => {});
    yt.stderr.on('error', () => {});
    yt.stderr.resume();
    ffmpeg.stdin.on('error', () => {});

    yt.stdout.pipe(ffmpeg.stdin);

    return runFfmpegPlayback(state, ffmpeg);
}

function prefetchTtsItem(item) {
    if (item?.type === 'tts' && !item.audioPromise) {
        item.audioPromise = synthesizeTtsBuffer({
            text: item.text,
            voice: item.voice,
            lang: item.lang,
            speed: item.speed,
            engine: item.engine,
        }).catch(err => ({ error: err }));
    }
}

async function processQueue(guildId) {
    const state = guildStates.get(guildId);
    if (!state || state.processing || state.destroyed) return;

    state.processing = true;

    try {
        while (!state.destroyed && state.queue.length > 0) {
            if (state.idleTimer) {
                clearTimeout(state.idleTimer);
                state.idleTimer = null;
            }

            const item = state.queue.shift();
            state.current = item;
            state.currentSkipped = false;

            if (state.queue[0]?.type === 'tts') {
                prefetchTtsItem(state.queue[0]);
            }

            if (item.type === 'tts') {
                let reactPromise = null;
                try {
                    const synth = await (item.audioPromise || synthesizeTtsPlayback({
                        text: item.text,
                        voice: item.voice,
                        lang: item.lang,
                        speed: item.speed,
                        engine: item.engine,
                    }));
                    if (synth?.error) {
                        throw synth.error;
                    }

                    if (state.destroyed || state.currentSkipped) {
                        continue;
                    }

                    reactPromise = item.message?.react
                        ? item.message.react('🗣️').then(() => true).catch(() => false)
                        : Promise.resolve(false);

                    const outcome = await playFfmpegInput(state, {
                        buffer: synth.buffer,
                        stream: synth.stream,
                        format: synth.format || 'mp3',
                        speed: synth.speed,
                        needsAtempo: synth.needsAtempo,
                    });

                    const reactedSpeaking = await reactPromise;
                    if (reactedSpeaking && item.message?.reactions) {
                        const botId = item.message.client?.user?.id;
                        if (botId) {
                            await item.message.reactions.cache.get('🗣️')?.users?.remove(botId).catch(() => {});
                        }
                    }

                    if (outcome.ok && !outcome.skipped && !state.destroyed && item.message?.react) {
                        await item.message.react('🤐').catch(() => {});
                    } else if (!outcome.ok && !outcome.skipped && !state.destroyed && item.message?.react) {
                        await item.message.react('❌').catch(() => {});
                    }
                } catch (err) {
                    console.error(`TTS playback error in guild ${guildId}:`, err?.message || err);
                    const reactedSpeaking = reactPromise ? await reactPromise.catch(() => false) : false;
                    if (reactedSpeaking && item.message?.reactions) {
                        const botId = item.message.client?.user?.id;
                        if (botId) {
                            await item.message.reactions.cache.get('🗣️')?.users?.remove(botId).catch(() => {});
                        }
                    }
                    if (!state.destroyed && !state.currentSkipped && item.message?.react) {
                        await item.message.react('❌').catch(() => {});
                    }
                } finally {
                    await safeCleanup(item.cleanup);
                    state.current = null;
                }
            } else if (item.type === 'media') {
                try {
                    let input = null;
                    let isRemote = false;

                    if (item.filePath) {
                        input = item.filePath;
                    } else if (item.sourceUrl) {
                        const { validateMediaUrl } = require('./ytdlpHelper');
                        const validation = await validateMediaUrl(item.sourceUrl);
                        if (!validation.ok) {
                            throw new Error(validation.error || 'Invalid media source URL');
                        }
                        input = validation.url;
                        isRemote = true;
                    } else {
                        throw new Error('Media queue item has neither filePath nor sourceUrl');
                    }

                    const { normalize } = getGuildVoiceSettings(state.guildId);
                    const ffmpegArgs = isRemote
                        ? [
                            '-user_agent',
                            'Mozilla/5.0',
                            '-reconnect',
                            '1',
                            '-reconnect_streamed',
                            '1',
                            '-reconnect_delay_max',
                            '5',
                            '-i',
                            input,
                            '-vn',
                            '-analyzeduration',
                            '0',
                            ...buildAudioFilterArgs({ normalize }),
                            '-loglevel',
                            'error',
                            '-f',
                            's16le',
                            '-ar',
                            '48000',
                            '-ac',
                            '2',
                            'pipe:1',
                        ]
                        : [
                            '-i',
                            input,
                            '-vn',
                            '-analyzeduration',
                            '0',
                            ...buildAudioFilterArgs({ normalize }),
                            '-loglevel',
                            'error',
                            '-f',
                            's16le',
                            '-ar',
                            '48000',
                            '-ac',
                            '2',
                            'pipe:1',
                        ];

                    await playFfmpegStream(state, ffmpegArgs);
                } catch (err) {
                    console.error(`Media playback error in guild ${guildId}:`, err?.message || err);
                } finally {
                    await safeCleanup(item.cleanup);
                    state.current = null;
                }
            } else if (item.type === 'stream') {
                try {
                    const { validateMediaUrl, sanitizeHttpHeaders, evictCachedStreamInfo } = require('./ytdlpHelper');
                    const validation = await validateMediaUrl(item.streamUrl);
                    if (!validation.ok) {
                        throw new Error(validation.error || 'Invalid stream URL');
                    }
                    const { normalize } = getGuildVoiceSettings(state.guildId);
                    const headerStr = sanitizeHttpHeaders(item.headers);
                    const ffmpegArgs = [
                        '-hide_banner',
                        '-loglevel',
                        'error',
                        '-fflags',
                        'nobuffer',
                        '-flags',
                        'low_delay',
                        '-reconnect',
                        '1',
                        '-reconnect_streamed',
                        '1',
                        '-reconnect_delay_max',
                        '5',
                        ...(headerStr ? ['-headers', headerStr] : []),
                        '-i',
                        validation.url,
                        '-vn',
                        '-analyzeduration',
                        '0',
                        '-probesize',
                        '16384',
                        ...buildAudioFilterArgs({ normalize }),
                        '-f',
                        's16le',
                        '-ar',
                        '48000',
                        '-ac',
                        '2',
                        'pipe:1',
                    ];
                    const outcome = await playFfmpegStream(state, ffmpegArgs);
                    if (!outcome.ok && !outcome.skipped && !state.destroyed && item.originalUrl) {
                        console.warn(
                            `Direct stream failed in guild ${guildId} (${outcome.error?.message || 'unknown error'}); falling back to yt-dlp pipe.`
                        );
                        evictCachedStreamInfo(item.originalUrl);
                        await playYtdlpPipe(state, item.originalUrl);
                    }
                } catch (err) {
                    console.error(`Stream playback error in guild ${guildId}:`, err?.message || err);
                } finally {
                    await safeCleanup(item.cleanup);
                    state.current = null;
                }
            } else {
                await safeCleanup(item.cleanup);
                state.current = null;
            }
        }
    } finally {
        state.processing = false;
        state.current = null;
        if (!state.destroyed && guildStates.has(guildId)) {
            if (state.queue.length > 0) {
                processQueue(guildId);
            } else {
                scheduleIdleLeave(guildId, state);
            }
        }
    }
}

/**
 * Pre-join a voice channel in parallel with URL resolution (never throws).
 */
async function preJoinVoiceChannel(guild, voiceChannel) {
    try {
        if (!guild || !voiceChannel) {
            return { ok: false, error: 'you need to join a voice channel first.' };
        }

        const me = guild.members?.me;
        const perms = me && typeof voiceChannel.permissionsFor === 'function'
            ? voiceChannel.permissionsFor(me)
            : null;
        if (
            !perms ||
            !perms.has(PermissionsBitField.Flags.Connect) ||
            !perms.has(PermissionsBitField.Flags.Speak)
        ) {
            return {
                ok: false,
                error: 'i do not have permission to connect and speak in that voice channel.',
            };
        }

        let state = guildStates.get(guild.id);
        if (!state) {
            state = createGuildState(guild.id);
        }

        if (state.connectingPromise) {
            if (state.connectingChannelId === voiceChannel.id) {
                try {
                    await state.connectingPromise;
                } catch (err) {
                    return { ok: false, error: err?.message || 'failed to join voice channel.' };
                }
                state = guildStates.get(guild.id);
                if (!state) {
                    state = createGuildState(guild.id);
                }
            } else {
                return { ok: false, error: 'bot is currently connecting to another voice channel.' };
            }
        }

        if (
            state.connection &&
            state.connection.state.status !== VoiceConnectionStatus.Destroyed &&
            state.channelId &&
            state.channelId !== voiceChannel.id
        ) {
            const oldChannel = guild.channels.cache.get(state.channelId);
            const humanCount = oldChannel?.members
                ? oldChannel.members.filter(m => !m.user.bot).size
                : 0;
            const canMove = !state.processing && !state.current && state.queue.length === 0 && humanCount === 0;
            if (!canMove) {
                return { ok: false, error: 'bot is currently busy in another voice channel.' };
            }
        }

        clearTimers(state);

        const needsJoin =
            !state.connection ||
            state.connection.state.status === VoiceConnectionStatus.Destroyed ||
            state.channelId !== voiceChannel.id;

        if (needsJoin) {
            try {
                state.connectingChannelId = voiceChannel.id;
                state.connectingPromise = connectToChannel(guild, voiceChannel, state).finally(() => {
                    state.connectingPromise = null;
                    state.connectingChannelId = null;
                });
                await state.connectingPromise;
            } catch (err) {
                if (!state.processing && state.queue.length === 0) {
                    cleanupState(guild.id);
                }
                return { ok: false, error: err?.message || 'failed to join voice channel.' };
            }
        }

        if (!state.processing && !state.current && state.queue.length === 0) {
            scheduleIdleLeave(guild.id, state);
        }

        return { ok: true };
    } catch (err) {
        return { ok: false, error: err?.message || 'failed to join voice channel.' };
    }
}

/**
 * Enqueue a TTS or media item into the guild's voice playback queue.
 */
async function enqueueItem(guild, voiceChannel, item) {
    if (!guild || !voiceChannel) {
        return { ok: false, error: 'you need to join a voice channel first.' };
    }

    const me = guild.members.me;
    const perms = me ? voiceChannel.permissionsFor(me) : null;
    if (
        !perms ||
        !perms.has(PermissionsBitField.Flags.Connect) ||
        !perms.has(PermissionsBitField.Flags.Speak)
    ) {
        return {
            ok: false,
            error: 'i do not have permission to connect and speak in that voice channel.',
        };
    }

    let state = guildStates.get(guild.id);
    if (!state) {
        state = createGuildState(guild.id);
    }

    // Single-flight VC join lock
    if (state.connectingPromise) {
        if (state.connectingChannelId === voiceChannel.id) {
            if (item.type === 'tts' && state.queue.length < 2) {
                prefetchTtsItem(item);
            }
            try {
                await state.connectingPromise;
            } catch (err) {
                return { ok: false, error: err?.message || 'failed to join voice channel.' };
            }
            state = guildStates.get(guild.id);
            if (!state) {
                state = createGuildState(guild.id);
            }
        } else {
            return { ok: false, error: 'bot is currently connecting to another voice channel.' };
        }
    }

    // Check if bot is connected to a different VC in the same guild
    if (
        state.connection &&
        state.connection.state.status !== VoiceConnectionStatus.Destroyed &&
        state.channelId &&
        state.channelId !== voiceChannel.id
    ) {
        const oldChannel = guild.channels.cache.get(state.channelId);
        const humanCount = oldChannel?.members
            ? oldChannel.members.filter(m => !m.user.bot).size
            : 0;
        const canMove = !state.processing && !state.current && state.queue.length === 0 && humanCount === 0;
        if (!canMove) {
            return { ok: false, error: 'bot is currently busy in another voice channel.' };
        }
    }

    clearTimers(state);

    // Join or move to the requested voice channel if needed
    const needsJoin =
        !state.connection ||
        state.connection.state.status === VoiceConnectionStatus.Destroyed ||
        state.channelId !== voiceChannel.id;

    // Prefetch TTS audio only when joining VC or waiting behind another queued item;
    // when already connected and idle, let processQueue stream straight from HTTP for minimum TTFB.
    if (item.type === 'tts' && state.queue.length < 2 && (needsJoin || state.processing || state.queue.length > 0)) {
        prefetchTtsItem(item);
    }

    if (needsJoin) {
        try {
            state.connectingChannelId = voiceChannel.id;
            state.connectingPromise = connectToChannel(guild, voiceChannel, state).finally(() => {
                state.connectingPromise = null;
                state.connectingChannelId = null;
            });
            await state.connectingPromise;
        } catch (err) {
            if (!state.processing && state.queue.length === 0) {
                cleanupState(guild.id);
            }
            return { ok: false, error: err.message || 'failed to join voice channel.' };
        }
    }

    const nowPlaying = !state.processing && !state.current && state.queue.length === 0;
    state.queue.push(item);
    const position = nowPlaying ? 0 : state.queue.length;

    if (!state.processing) {
        processQueue(guild.id);
    }

    return { ok: true, position, nowPlaying };
}

function skip(guildId) {
    const state = guildStates.get(guildId);
    if (!state || (!state.current && !state.processing)) {
        return { ok: false, skippedTitle: null };
    }

    const skippedTitle = state.current?.title || 'current track';
    state.currentSkipped = true;
    killFfmpeg(state.currentFfmpeg);
    killFfmpeg(state.currentHelperProc);
    state.currentHelperProc = null;
    try {
        state.player.stop(true);
    } catch {}

    return { ok: true, skippedTitle };
}

function stop(guildId) {
    const state = guildStates.get(guildId);
    if (!state) {
        return { ok: false, clearedCount: 0 };
    }

    const queued = state.queue.splice(0, state.queue.length);
    for (const item of queued) {
        safeCleanup(item.cleanup);
    }

    const hadCurrent = Boolean(state.current || state.processing);
    if (hadCurrent) {
        state.currentSkipped = true;
        killFfmpeg(state.currentFfmpeg);
        killFfmpeg(state.currentHelperProc);
        state.currentHelperProc = null;
        try {
            state.player.stop(true);
        } catch {}
    }

    return { ok: hadCurrent || queued.length > 0, clearedCount: queued.length };
}

function leave(guildId) {
    const state = guildStates.get(guildId);
    if (!state) {
        return { ok: false };
    }
    cleanupState(guildId);
    return { ok: true };
}

function getQueueState(guildId) {
    const state = guildStates.get(guildId);
    if (!state) {
        return {
            connected: false,
            channelId: null,
            current: null,
            queue: [],
            isPlaying: false,
        };
    }

    const connected = Boolean(
        state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed
    );

    return {
        connected,
        channelId: state.channelId,
        current: state.current ? { ...state.current } : null,
        queue: state.queue.map(item => ({ ...item })),
        isPlaying: Boolean(state.current || state.processing),
    };
}

function canControlVoice(guild, member, userId) {
    const state = guild ? guildStates.get(guild.id) : null;
    if (!state || !state.channelId) {
        return { ok: true };
    }
    if (isOwner(userId)) {
        return { ok: true };
    }
    if (
        member?.permissions?.has?.(PermissionsBitField.Flags.MoveMembers) ||
        member?.permissions?.has?.(PermissionsBitField.Flags.ManageChannels)
    ) {
        return { ok: true };
    }
    if (member?.voice?.channelId === state.channelId) {
        return { ok: true };
    }
    return {
        ok: false,
        error: 'you must be in the same voice channel as the bot to use this command.',
    };
}

module.exports = {
    initVoiceEvents,
    initVoiceSettings,
    getGuildVoiceSettings,
    setGuildVolume,
    setGuildNormalize,
    NORMALIZE_AUDIO_FILTER,
    preJoinVoiceChannel,
    enqueueItem,
    skip,
    stop,
    leave,
    getQueueState,
    resolveFfmpegPath,
    canControlVoice,
    playFfmpegStream,
    playFfmpegInput,
    playFfmpegBuffer,
};
