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
const { PcmMixer } = require('./pcmMixer');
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
    const hasMixer = Boolean(state?.mixer && !state.mixer.destroyed);
    if (hasMixer) {
        state.mixer.setMasterVolumeLogarithmic(clamped / 100);
    } else if (state?.currentResource?.volume) {
        state.currentResource.volume.setVolumeLogarithmic(clamped / 100);
    }
    const appliedLive = hasMixer || Boolean(state?.currentResource?.volume);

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

function isStateBusy(state) {
    if (!state) return false;
    return Boolean(
        state.musicProcessing ||
        state.currentMusic ||
        state.musicQueue.length > 0 ||
        state.ttsProcessing ||
        state.currentTts ||
        state.ttsQueue.length > 0
    );
}

function ensureMixerPlaying(state) {
    if (state.mixer && !state.mixer.isFinishing && !state.mixer.destroyed) {
        return state.mixer;
    }

    const mixer = new PcmMixer({ outputMode: 'opus' });
    const { volume } = getGuildVoiceSettings(state.guildId);
    mixer.setMasterVolumeLogarithmic(volume / 100);
    const resource = createAudioResource(mixer, {
        inputType: StreamType.Opus,
        inlineVolume: false,
    });

    state.mixer = mixer;
    state.currentResource = resource;
    state.player.play(resource);
    return mixer;
}

function maybeFinishMixer(guildId, state, { forceStop = false } = {}) {
    if (!state || isStateBusy(state)) return;

    if (state.mixer) {
        const activeMixer = state.mixer;
        state.mixer = null;
        state.currentResource = null;
        if (forceStop) {
            activeMixer.destroy();
            try {
                state.player.stop(true);
            } catch {}
        } else {
            activeMixer.finish();
        }
    }

    if (!state.destroyed && guildStates.has(guildId)) {
        scheduleIdleLeave(guildId, state);
    }
}

function scheduleIdleLeave(guildId, state) {
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
        const latest = guildStates.get(guildId);
        if (latest && !isStateBusy(latest)) {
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
        mixer: null,
        currentResource: null,
        // Music / media / stream channel
        musicQueue: [],
        currentMusic: null,
        musicControl: null,
        musicFfmpeg: null,
        musicHelperProc: null,
        musicProcessing: false,
        // TTS channel (plays concurrently with music at 100% + 100%, no ducking)
        ttsQueue: [],
        currentTts: null,
        ttsControl: null,
        ttsFfmpeg: null,
        ttsProcessing: false,
        idleTimer: null,
        emptyTimer: null,
        destroyed: false,
    };

    player.on('error', (err) => {
        console.error(`AudioPlayer error in guild ${guildId}:`, err?.message || err);
        if (state.mixer) {
            const deadMixer = state.mixer;
            state.mixer = null;
            state.currentResource = null;
            deadMixer.destroy(err);
        }
    });

    player.on('stateChange', (oldS, newS) => {
        if (
            newS.status === AudioPlayerStatus.Idle &&
            state.mixer &&
            !state.mixer.isFinishing &&
            oldS.resource &&
            oldS.resource === state.currentResource
        ) {
            const deadMixer = state.mixer;
            state.mixer = null;
            state.currentResource = null;
            deadMixer.destroy();
        }
    });

    guildStates.set(guildId, state);
    return state;
}

function abortControl(control) {
    if (!control) return;
    control.skipped = true;
    if (typeof control.abort === 'function') {
        try {
            control.abort();
        } catch {}
    }
}

function cleanupState(guildId) {
    const state = guildStates.get(guildId);
    if (!state) return;

    state.destroyed = true;
    clearTimers(state);

    abortControl(state.musicControl);
    abortControl(state.ttsControl);
    state.musicControl = null;
    state.ttsControl = null;

    killFfmpeg(state.musicFfmpeg);
    state.musicFfmpeg = null;
    killFfmpeg(state.musicHelperProc);
    state.musicHelperProc = null;
    killFfmpeg(state.ttsFfmpeg);
    state.ttsFfmpeg = null;

    if (state.mixer) {
        const activeMixer = state.mixer;
        state.mixer = null;
        activeMixer.destroy();
    }

    const queuedMusic = state.musicQueue.splice(0, state.musicQueue.length);
    for (const item of queuedMusic) {
        safeCleanup(item.cleanup);
    }
    const queuedTts = state.ttsQueue.splice(0, state.ttsQueue.length);
    for (const item of queuedTts) {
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
    state.currentMusic = null;
    state.currentTts = null;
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

function runTrackPlayback(state, channel, ffmpeg, control = null, { onAbort = null } = {}) {
    const ctrl = control || { skipped: false, abort: null };
    const isMusic = channel === 'music';

    return new Promise((resolve) => {
        if (isMusic) {
            state.musicFfmpeg = ffmpeg;
        } else {
            state.ttsFfmpeg = ffmpeg;
        }

        let stderrBuf = '';
        let bytesEmitted = 0;
        let firstByteReceived = false;
        let ffmpegClosed = false;
        let ffmpegExitCode = null;
        let spawnError = null;
        let timedOut = false;
        let mixerDone = false;
        let mixerResult = null;
        let settled = false;
        let bufferingTimer = null;
        let safetyTimer = null;
        let input = null;

        const clearPlaybackTimers = () => {
            if (bufferingTimer) {
                clearTimeout(bufferingTimer);
                bufferingTimer = null;
            }
            if (safetyTimer) {
                clearTimeout(safetyTimer);
                safetyTimer = null;
            }
        };

        const cleanupResources = () => {
            clearPlaybackTimers();
            killFfmpeg(ffmpeg);
            if (isMusic && state.musicFfmpeg === ffmpeg) {
                state.musicFfmpeg = null;
            } else if (!isMusic && state.ttsFfmpeg === ffmpeg) {
                state.ttsFfmpeg = null;
            }
            if (isMusic && state.musicHelperProc) {
                killFfmpeg(state.musicHelperProc);
                state.musicHelperProc = null;
            }
            ctrl.abort = null;
        };

        const settle = () => {
            if (settled) return;
            settled = true;
            cleanupResources();

            if (ctrl.skipped || state.destroyed) {
                resolve({ ok: false, skipped: true });
                return;
            }
            if (timedOut) {
                resolve({
                    ok: false,
                    skipped: false,
                    error: new Error('audio stream timed out while buffering'),
                });
                return;
            }
            if (spawnError) {
                resolve({ ok: false, skipped: false, error: spawnError });
                return;
            }
            if (ffmpegExitCode && ffmpegExitCode !== 0) {
                resolve({
                    ok: false,
                    skipped: false,
                    error: new Error(stderrBuf.trim().slice(0, 250) || `ffmpeg exited with code ${ffmpegExitCode}`),
                });
                return;
            }
            if (bytesEmitted === 0) {
                resolve({
                    ok: false,
                    skipped: false,
                    error: new Error(stderrBuf.trim().slice(0, 250) || 'ffmpeg produced no audio data'),
                });
                return;
            }
            if (mixerResult?.aborted) {
                resolve({
                    ok: false,
                    skipped: false,
                    error: new Error('audio playback was interrupted by the mixer'),
                });
                return;
            }
            resolve({ ok: true, skipped: false });
        };

        const trySettle = () => {
            if (settled) return;
            if (ffmpegClosed && mixerDone) {
                settle();
                return;
            }
            if (ffmpegClosed && !mixerDone && !safetyTimer) {
                const remainingMs = Math.ceil(((input?.bufferedBytes || 0) / 192000) * 1000);
                const drainTimeoutMs = Math.max(3000, remainingMs + 1500);
                safetyTimer = setTimeout(() => {
                    if (input) input.abort();
                    settle();
                }, drainTimeoutMs);
            }
        };

        const forceAbort = () => {
            ctrl.skipped = true;
            if (typeof onAbort === 'function') {
                try { onAbort(); } catch {}
            }
            if (input) {
                input.abort();
            }
            killFfmpeg(ffmpeg);
            if (isMusic && state.musicHelperProc) {
                killFfmpeg(state.musicHelperProc);
                state.musicHelperProc = null;
            }
            if (!safetyTimer) {
                safetyTimer = setTimeout(() => {
                    settle();
                }, 1500);
            }
        };

        ctrl.abort = forceAbort;

        try {
            const mixer = ensureMixerPlaying(state);
            // Both music and TTS play at 100% gain (1.0) — NO auto-ducking.
            input = mixer.addInput(channel, ffmpeg.stdout, { gain: 1.0 });
        } catch (err) {
            spawnError = err;
            ffmpegClosed = true;
            mixerDone = true;
            settle();
            return;
        }

        if (ctrl.skipped || state.destroyed) {
            forceAbort();
        }

        input.done.then((res) => {
            mixerDone = true;
            mixerResult = res;
            if (res?.aborted && !ffmpegClosed) {
                killFfmpeg(ffmpeg);
                if (isMusic && state.musicHelperProc) {
                    killFfmpeg(state.musicHelperProc);
                    state.musicHelperProc = null;
                }
                if (!safetyTimer) {
                    safetyTimer = setTimeout(() => settle(), 1500);
                }
            }
            trySettle();
        });

        ffmpeg.stderr.on('data', (chunk) => {
            if (stderrBuf.length < 1024) {
                stderrBuf += chunk.toString();
            }
        });

        ffmpeg.stdout.on('data', (chunk) => {
            bytesEmitted += chunk.length;
            if (!firstByteReceived) {
                firstByteReceived = true;
                if (bufferingTimer) {
                    clearTimeout(bufferingTimer);
                    bufferingTimer = null;
                }
            }
        });

        ffmpeg.stdout.on('error', (err) => {
            if (err && err.code !== 'EPIPE') {
                console.error(`ffmpeg stdout error in guild ${state.guildId}:`, err.message);
            }
        });

        ffmpeg.on('error', (err) => {
            console.error(`ffmpeg spawn error in guild ${state.guildId}:`, err?.message || err);
            spawnError = err;
            ffmpegClosed = true;
            if (input) input.abort();
            trySettle();
        });

        ffmpeg.on('close', (code) => {
            ffmpegClosed = true;
            ffmpegExitCode = code;
            if (code && code !== 0 && !ctrl.skipped && stderrBuf.trim()) {
                console.warn(`ffmpeg exited (${code}) in guild ${state.guildId}: ${stderrBuf.trim().slice(0, 250)}`);
            }
            if ((code && code !== 0 && !ctrl.skipped) || ctrl.skipped) {
                if (input) input.abort();
            }
            trySettle();
        });

        bufferingTimer = setTimeout(() => {
            if (!settled && !firstByteReceived) {
                timedOut = true;
                if (input) input.abort();
                killFfmpeg(ffmpeg);
                if (isMusic && state.musicHelperProc) {
                    killFfmpeg(state.musicHelperProc);
                    state.musicHelperProc = null;
                }
                if (!safetyTimer) {
                    safetyTimer = setTimeout(() => settle(), 1500);
                }
            }
        }, 25000);
    });
}

function playFfmpegStream(state, ffmpegArgs, { channel = 'music', control = null } = {}) {
    const ffmpeg = spawn(resolveFfmpegPath(), ffmpegArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: getChildProcessEnv(),
    });
    return runTrackPlayback(state, channel, ffmpeg, control);
}

async function playFfmpegInput(
    state,
    { buffer = null, stream = null, format = 'mp3', speed = 1.0, needsAtempo = false, channel = 'tts', control = null, onAbort = null } = {}
) {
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
        return runTrackPlayback(state, channel, ffmpeg, control, { onAbort });
    }

    if (stream) {
        const cleanupStream = () => {
            try {
                if (!stream.destroyed) stream.destroy();
            } catch {}
        };
        stream.on('error', () => {
            try { ffmpeg.stdin.destroy(); } catch {}
            try { killFfmpeg(ffmpeg); } catch {}
        });
        stream.pipe(ffmpeg.stdin);
        const outcome = await runTrackPlayback(state, channel, ffmpeg, control, {
            onAbort: () => {
                cleanupStream();
                if (typeof onAbort === 'function') onAbort();
            },
        });
        cleanupStream();
        return outcome;
    }

    try { ffmpeg.stdin.end(); } catch {}
    return runTrackPlayback(state, channel, ffmpeg, control, { onAbort });
}

function playFfmpegBuffer(state, inputBuffer, opts = {}) {
    return playFfmpegInput(state, { buffer: inputBuffer, format: 'mp3', ...opts });
}

async function playYtdlpPipe(state, originalUrl, control = null) {
    const { getCookieArgs, getYtdlpRuntimeArgs } = require('./ytdlpHelper');
    const ytdlp = await ensureYtdlpCommand();
    if (control?.skipped || state.destroyed) {
        return { ok: false, skipped: true };
    }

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

    state.musicHelperProc = yt;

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

    return runTrackPlayback(state, 'music', ffmpeg, control);
}

function prefetchTtsItem(item) {
    if (item?.type === 'tts' && !item.audioPromise && String(item.text || '').length <= 400) {
        item.audioPromise = synthesizeTtsBuffer({
            text: item.text,
            voice: item.voice,
            lang: item.lang,
            speed: item.speed,
            engine: item.engine,
        }).catch(err => ({ error: err }));
    }
}

async function processMusicQueue(guildId) {
    const state = guildStates.get(guildId);
    if (!state || state.musicProcessing || state.destroyed) return;

    state.musicProcessing = true;
    let lastWasSkipped = false;

    try {
        while (!state.destroyed && state.musicQueue.length > 0) {
            if (state.idleTimer) {
                clearTimeout(state.idleTimer);
                state.idleTimer = null;
            }

            const item = state.musicQueue.shift();
            const control = { skipped: false, abort: null };
            state.currentMusic = item;
            state.musicControl = control;
            lastWasSkipped = false;

            if (item.type === 'media') {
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

                    if (state.destroyed || control.skipped) {
                        lastWasSkipped = true;
                        continue;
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

                    const outcome = await playFfmpegStream(state, ffmpegArgs, { channel: 'music', control });
                    lastWasSkipped = Boolean(outcome?.skipped || control.skipped);
                } catch (err) {
                    console.error(`Media playback error in guild ${guildId}:`, err?.message || err);
                } finally {
                    await safeCleanup(item.cleanup);
                    state.currentMusic = null;
                    state.musicControl = null;
                }
            } else if (item.type === 'stream') {
                try {
                    const { validateMediaUrl, sanitizeHttpHeaders, evictCachedStreamInfo } = require('./ytdlpHelper');
                    const validation = await validateMediaUrl(item.streamUrl);
                    if (!validation.ok) {
                        throw new Error(validation.error || 'Invalid stream URL');
                    }

                    if (state.destroyed || control.skipped) {
                        lastWasSkipped = true;
                        continue;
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
                    const outcome = await playFfmpegStream(state, ffmpegArgs, { channel: 'music', control });
                    lastWasSkipped = Boolean(outcome?.skipped || control.skipped);
                    if (!outcome.ok && !outcome.skipped && !control.skipped && !state.destroyed && item.originalUrl) {
                        console.warn(
                            `Direct stream failed in guild ${guildId} (${outcome.error?.message || 'unknown error'}); falling back to yt-dlp pipe.`
                        );
                        evictCachedStreamInfo(item.originalUrl);
                        const fbOutcome = await playYtdlpPipe(state, item.originalUrl, control);
                        lastWasSkipped = Boolean(fbOutcome?.skipped || control.skipped);
                    }
                } catch (err) {
                    console.error(`Stream playback error in guild ${guildId}:`, err?.message || err);
                } finally {
                    await safeCleanup(item.cleanup);
                    state.currentMusic = null;
                    state.musicControl = null;
                }
            } else {
                await safeCleanup(item.cleanup);
                state.currentMusic = null;
                state.musicControl = null;
            }
        }
    } finally {
        state.musicProcessing = false;
        state.currentMusic = null;
        state.musicControl = null;
        if (!state.destroyed && guildStates.has(guildId)) {
            if (state.musicQueue.length > 0) {
                processMusicQueue(guildId);
            } else {
                maybeFinishMixer(guildId, state, { forceStop: lastWasSkipped });
            }
        }
    }
}

async function processTtsQueue(guildId) {
    const state = guildStates.get(guildId);
    if (!state || state.ttsProcessing || state.destroyed) return;

    state.ttsProcessing = true;
    let lastWasSkipped = false;

    try {
        while (!state.destroyed && state.ttsQueue.length > 0) {
            if (state.idleTimer) {
                clearTimeout(state.idleTimer);
                state.idleTimer = null;
            }

            const item = state.ttsQueue.shift();
            const synthAbort = new AbortController();
            const control = {
                skipped: false,
                abort: () => {
                    control.skipped = true;
                    synthAbort.abort();
                },
            };
            state.currentTts = item;
            state.ttsControl = control;
            lastWasSkipped = false;

            if (state.ttsQueue[0]?.type === 'tts') {
                prefetchTtsItem(state.ttsQueue[0]);
            }

            let reactPromise = null;
            try {
                const synth = await (item.audioPromise || synthesizeTtsPlayback({
                    text: item.text,
                    voice: item.voice,
                    lang: item.lang,
                    speed: item.speed,
                    engine: item.engine,
                    signal: synthAbort.signal,
                }));
                if (synth?.error) {
                    throw synth.error;
                }

                if (state.destroyed || control.skipped) {
                    synthAbort.abort();
                    if (synth?.stream && !synth.stream.destroyed) {
                        try { synth.stream.destroy(); } catch {}
                    }
                    lastWasSkipped = true;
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
                    channel: 'tts',
                    control,
                    onAbort: () => synthAbort.abort(),
                });
                lastWasSkipped = Boolean(outcome?.skipped || control.skipped);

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
                const abortedBySkip = Boolean(
                    control.skipped ||
                    (synthAbort.signal.aborted && (err?.name === 'AbortError' || err?.code === 'ERR_CANCELED'))
                );
                if (abortedBySkip) {
                    lastWasSkipped = true;
                } else {
                    console.error(`TTS playback error in guild ${guildId}:`, err?.message || err);
                }
                const reactedSpeaking = reactPromise ? await reactPromise.catch(() => false) : false;
                if (reactedSpeaking && item.message?.reactions) {
                    const botId = item.message.client?.user?.id;
                    if (botId) {
                        await item.message.reactions.cache.get('🗣️')?.users?.remove(botId).catch(() => {});
                    }
                }
                if (!state.destroyed && !abortedBySkip && item.message?.react) {
                    await item.message.react('❌').catch(() => {});
                }
            } finally {
                synthAbort.abort();
                await safeCleanup(item.cleanup);
                state.currentTts = null;
                state.ttsControl = null;
            }
        }
    } finally {
        state.ttsProcessing = false;
        state.currentTts = null;
        state.ttsControl = null;
        if (!state.destroyed && guildStates.has(guildId)) {
            if (state.ttsQueue.length > 0) {
                processTtsQueue(guildId);
            } else {
                maybeFinishMixer(guildId, state, { forceStop: lastWasSkipped });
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
            const canMove = !isStateBusy(state) && humanCount === 0;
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
                if (!isStateBusy(state)) {
                    cleanupState(guild.id);
                }
                return { ok: false, error: err?.message || 'failed to join voice channel.' };
            }
        }

        if (!isStateBusy(state)) {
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

    const channel = item.type === 'tts' ? 'tts' : 'music';

    // Single-flight VC join lock
    if (state.connectingPromise) {
        if (state.connectingChannelId === voiceChannel.id) {
            if (channel === 'tts' && state.ttsQueue.length < 2) {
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
        const canMove = !isStateBusy(state) && humanCount === 0;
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

    // Prefetch TTS audio only when joining VC or waiting behind another queued TTS item;
    // when TTS channel is idle (even if music is playing!), stream straight from HTTP for minimum TTFB.
    if (channel === 'tts' && state.ttsQueue.length < 2 && (needsJoin || state.ttsProcessing || state.ttsQueue.length > 0)) {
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
            if (!isStateBusy(state)) {
                cleanupState(guild.id);
            }
            return { ok: false, error: err.message || 'failed to join voice channel.' };
        }
    }

    if (channel === 'tts') {
        const nowPlaying = !state.ttsProcessing && !state.currentTts && state.ttsQueue.length === 0;
        state.ttsQueue.push(item);
        const position = nowPlaying ? 0 : state.ttsQueue.length;
        if (!state.ttsProcessing) {
            processTtsQueue(guild.id);
        }
        return { ok: true, position, nowPlaying, channel: 'tts' };
    }

    const nowPlaying = !state.musicProcessing && !state.currentMusic && state.musicQueue.length === 0;
    state.musicQueue.push(item);
    const position = nowPlaying ? 0 : state.musicQueue.length;
    if (!state.musicProcessing) {
        processMusicQueue(guild.id);
    }
    return { ok: true, position, nowPlaying, channel: 'music' };
}

function normalizeSkipTarget(target) {
    const val = String(target || 'auto').trim().toLowerCase();
    if (['music', 'tts', 'all', 'auto'].includes(val)) return val;
    return 'auto';
}

function normalizeStopTarget(target) {
    const val = String(target || 'all').trim().toLowerCase();
    if (['music', 'tts', 'all'].includes(val)) return val;
    return 'all';
}

function skip(guildId, target = 'auto') {
    const state = guildStates.get(guildId);
    if (!state) {
        return { ok: false, skippedTitle: null, skippedChannel: null, skippedItems: [] };
    }

    const mode = normalizeSkipTarget(target);
    const skippedItems = [];

    const skipChannel = (ch) => {
        if (ch === 'music') {
            if (!state.currentMusic && !state.musicProcessing) return null;
            const title = state.currentMusic?.title || 'current track';
            if (state.musicControl) {
                abortControl(state.musicControl);
            }
            killFfmpeg(state.musicFfmpeg);
            killFfmpeg(state.musicHelperProc);
            state.musicHelperProc = null;
            state.mixer?.removeInput('music');
            return { channel: 'music', title };
        }
        if (ch === 'tts') {
            if (!state.currentTts && !state.ttsProcessing) return null;
            const title = state.currentTts?.title || 'current TTS';
            if (state.ttsControl) {
                abortControl(state.ttsControl);
            }
            killFfmpeg(state.ttsFfmpeg);
            state.mixer?.removeInput('tts');
            return { channel: 'tts', title };
        }
        return null;
    };

    if (mode === 'auto') {
        const musicActive = Boolean(state.currentMusic || state.musicProcessing);
        const res = musicActive ? skipChannel('music') : skipChannel('tts');
        if (res) skippedItems.push(res);
    } else if (mode === 'music') {
        const res = skipChannel('music');
        if (res) skippedItems.push(res);
    } else if (mode === 'tts') {
        const res = skipChannel('tts');
        if (res) skippedItems.push(res);
    } else if (mode === 'all') {
        const m = skipChannel('music');
        if (m) skippedItems.push(m);
        const t = skipChannel('tts');
        if (t) skippedItems.push(t);
    }

    if (skippedItems.length === 0) {
        return { ok: false, skippedTitle: null, skippedChannel: null, skippedItems: [] };
    }

    // Only stop the shared player/mixer immediately if no channel has active playback or queued items remaining.
    const skippedMusic = skippedItems.some(i => i.channel === 'music');
    const skippedTts = skippedItems.some(i => i.channel === 'tts');
    const musicRemaining = (skippedMusic ? false : Boolean(state.currentMusic || state.musicProcessing)) || state.musicQueue.length > 0;
    const ttsRemaining = (skippedTts ? false : Boolean(state.currentTts || state.ttsProcessing)) || state.ttsQueue.length > 0;

    if (!musicRemaining && !ttsRemaining && state.mixer) {
        const activeMixer = state.mixer;
        state.mixer = null;
        state.currentResource = null;
        activeMixer.destroy();
        try {
            state.player.stop(true);
        } catch {}
    }

    return {
        ok: true,
        skippedTitle: skippedItems[0].title,
        skippedChannel: skippedItems[0].channel,
        skippedItems,
    };
}

function stop(guildId, target = 'all') {
    const mode = normalizeStopTarget(target);
    const state = guildStates.get(guildId);
    if (!state) {
        return { ok: false, clearedCount: 0, target: mode };
    }

    let clearedCount = 0;
    let hadActive = false;

    const stopMusic = mode === 'all' || mode === 'music';
    const stopTts = mode === 'all' || mode === 'tts';

    if (stopMusic) {
        const queued = state.musicQueue.splice(0, state.musicQueue.length);
        clearedCount += queued.length;
        for (const item of queued) {
            safeCleanup(item.cleanup);
        }
        if (state.currentMusic || state.musicProcessing) {
            hadActive = true;
            abortControl(state.musicControl);
            killFfmpeg(state.musicFfmpeg);
            killFfmpeg(state.musicHelperProc);
            state.musicHelperProc = null;
            state.mixer?.removeInput('music');
        }
    }

    if (stopTts) {
        const queued = state.ttsQueue.splice(0, state.ttsQueue.length);
        clearedCount += queued.length;
        for (const item of queued) {
            safeCleanup(item.cleanup);
        }
        if (state.currentTts || state.ttsProcessing) {
            hadActive = true;
            abortControl(state.ttsControl);
            killFfmpeg(state.ttsFfmpeg);
            state.mixer?.removeInput('tts');
        }
    }

    const otherBusy =
        mode === 'all'
            ? false
            : (stopMusic
                ? Boolean(state.ttsProcessing || state.currentTts || state.ttsQueue.length > 0)
                : Boolean(state.musicProcessing || state.currentMusic || state.musicQueue.length > 0));

    if (!otherBusy && state.mixer) {
        const activeMixer = state.mixer;
        state.mixer = null;
        state.currentResource = null;
        activeMixer.destroy();
        try {
            state.player.stop(true);
        } catch {}
    }

    return { ok: hadActive || clearedCount > 0, clearedCount, target: mode };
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
            currentMusic: null,
            musicQueue: [],
            currentTts: null,
            ttsQueue: [],
            isMusicPlaying: false,
            isTtsPlaying: false,
            current: null,
            queue: [],
            isPlaying: false,
        };
    }

    const connected = Boolean(
        state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed
    );
    const currentMusic = state.currentMusic ? { ...state.currentMusic } : null;
    const musicQueue = state.musicQueue.map(item => ({ ...item }));
    const currentTts = state.currentTts ? { ...state.currentTts } : null;
    const ttsQueue = state.ttsQueue.map(item => ({ ...item }));
    const isMusicPlaying = Boolean(state.currentMusic || state.musicProcessing);
    const isTtsPlaying = Boolean(state.currentTts || state.ttsProcessing);

    return {
        connected,
        channelId: state.channelId,
        currentMusic,
        musicQueue,
        currentTts,
        ttsQueue,
        isMusicPlaying,
        isTtsPlaying,
        // Backward-compatible aggregate fields
        current: currentMusic || currentTts || null,
        queue: [...musicQueue, ...ttsQueue],
        isPlaying: Boolean(isMusicPlaying || isTtsPlaying),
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
