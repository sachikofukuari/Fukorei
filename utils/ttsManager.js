const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const axios = require('axios');
const mongoose = require('mongoose');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const TtsSetting = require('../schema/ttssettingschema');
const GuildTtsConfig = require('../schema/guildttsschema');
const { sanitizeTtsText, detectLanguage } = require('./ttsLangDetect');
const { isCommandDisabled } = require('./adminManager');
const { getFfmpegPath, getAppTempRoot, getChildProcessEnv } = require('./binaryResolver');

async function createTtsTempDir() {
    const root = getAppTempRoot();
    await fs.promises.mkdir(root, { recursive: true });
    return fs.promises.mkdtemp(path.join(root, 'fukorei-tts-'));
}

const VI_VOICES = {
    hoaimy: {
        alias: 'hoaimy',
        name: 'vi-VN-HoaiMyNeural',
        label: 'Hoài My (Female, VI)',
        gender: 'Female',
        locale: 'vi-VN',
    },
    namminh: {
        alias: 'namminh',
        name: 'vi-VN-NamMinhNeural',
        label: 'Nam Minh (Male, VI)',
        gender: 'Male',
        locale: 'vi-VN',
    },
};

const EN_VOICES = {
    aria: {
        alias: 'aria',
        name: 'en-US-AriaNeural',
        label: 'Aria (Female, US)',
        gender: 'Female',
        locale: 'en-US',
    },
    guy: {
        alias: 'guy',
        name: 'en-US-GuyNeural',
        label: 'Guy (Male, US)',
        gender: 'Male',
        locale: 'en-US',
    },
    jenny: {
        alias: 'jenny',
        name: 'en-US-JennyNeural',
        label: 'Jenny (Female, US)',
        gender: 'Female',
        locale: 'en-US',
    },
    andrew: {
        alias: 'andrew',
        name: 'en-US-AndrewNeural',
        label: 'Andrew (Male, US)',
        gender: 'Male',
        locale: 'en-US',
    },
    emma: {
        alias: 'emma',
        name: 'en-US-EmmaNeural',
        label: 'Emma (Female, US)',
        gender: 'Female',
        locale: 'en-US',
    },
    sonia: {
        alias: 'sonia',
        name: 'en-GB-SoniaNeural',
        label: 'Sonia (Female, UK)',
        gender: 'Female',
        locale: 'en-GB',
    },
    ryan: {
        alias: 'ryan',
        name: 'en-GB-RyanNeural',
        label: 'Ryan (Male, UK)',
        gender: 'Male',
        locale: 'en-GB',
    },
    natasha: {
        alias: 'natasha',
        name: 'en-AU-NatashaNeural',
        label: 'Natasha (Female, AU)',
        gender: 'Female',
        locale: 'en-AU',
    },
    william: {
        alias: 'william',
        name: 'en-AU-WilliamNeural',
        label: 'William (Male, AU)',
        gender: 'Male',
        locale: 'en-AU',
    },
};

const DEFAULT_USER_TTS = {
    viVoice: VI_VOICES.hoaimy.name,
    enVoice: EN_VOICES.aria.name,
    speed: 1.0,
    langMode: 'auto',
};

// In-memory caches synced with MongoDB
// Map<userId, { userId, viVoice, enVoice, speed, langMode }>
const userTtsCache = new Map();
// Map<guildId, Set<channelId>>
const guildAutoTtsCache = new Map();

function clampSpeed(speed) {
    const num = Number(speed);
    if (!Number.isFinite(num)) return 1.0;
    return Math.max(0.5, Math.min(2.0, Math.round(num * 100) / 100));
}

function escapeXml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function speedToEdgeRate(speed) {
    const clamped = clampSpeed(speed);
    const pct = Math.round((clamped - 1) * 100);
    const clampedPct = Math.max(-50, Math.min(100, pct));
    return `${clampedPct >= 0 ? '+' : ''}${clampedPct}%`;
}

/**
 * Resolve a voice alias, label substring, or exact Edge Neural shortName.
 * @param {string} input
 * @param {'vi' | 'en'} [expectedLang]
 * @returns {{ lang: 'vi' | 'en', voice: { alias: string, name: string, label: string, gender: string, locale: string } } | null}
 */
function resolveVoiceInput(input, expectedLang) {
    if (!input || typeof input !== 'string') return null;
    const raw = input.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    const pools = [];
    if (!expectedLang || expectedLang === 'vi') {
        pools.push({ lang: 'vi', map: VI_VOICES });
    }
    if (!expectedLang || expectedLang === 'en') {
        pools.push({ lang: 'en', map: EN_VOICES });
    }

    // 1. Exact alias or exact Edge shortName
    for (const { lang, map } of pools) {
        for (const voice of Object.values(map)) {
            if (voice.alias.toLowerCase() === lower || voice.name.toLowerCase() === lower) {
                return { lang, voice };
            }
        }
    }

    // 2. Label substring match
    for (const { lang, map } of pools) {
        for (const voice of Object.values(map)) {
            if (voice.label.toLowerCase().includes(lower)) {
                return { lang, voice };
            }
        }
    }

    // 3. Direct valid Edge shortName (e.g., vi-VN-... or en-US-...)
    if ((!expectedLang || expectedLang === 'vi') && /^vi-VN-[A-Za-z0-9-]+$/i.test(raw)) {
        return {
            lang: 'vi',
            voice: {
                alias: raw,
                name: raw,
                label: raw,
                gender: 'Unknown',
                locale: 'vi-VN',
            },
        };
    }
    if ((!expectedLang || expectedLang === 'en') && /^en-[A-Z]{2}-[A-Za-z0-9-]+$/i.test(raw)) {
        const locale = raw.slice(0, 5);
        return {
            lang: 'en',
            voice: {
                alias: raw,
                name: raw,
                label: raw,
                gender: 'Unknown',
                locale,
            },
        };
    }

    return null;
}

/**
 * Load user TTS settings and guild auto-TTS channels from MongoDB into memory.
 */
async function initTtsSettings() {
    if (mongoose.connection.readyState !== 1) return;

    try {
        const [userDocs, guildDocs] = await Promise.all([
            TtsSetting.find({}),
            GuildTtsConfig.find({}),
        ]);

        userTtsCache.clear();
        for (const doc of userDocs) {
            userTtsCache.set(doc.userId, {
                userId: doc.userId,
                viVoice: doc.viVoice || DEFAULT_USER_TTS.viVoice,
                enVoice: doc.enVoice || DEFAULT_USER_TTS.enVoice,
                speed: clampSpeed(doc.speed ?? DEFAULT_USER_TTS.speed),
                langMode: ['auto', 'vi', 'en'].includes(doc.langMode) ? doc.langMode : 'auto',
            });
        }

        guildAutoTtsCache.clear();
        for (const doc of guildDocs) {
            const ids = Array.isArray(doc.channelIds) ? doc.channelIds.filter(Boolean) : [];
            if (ids.length > 0) {
                guildAutoTtsCache.set(doc.guildId, new Set(ids));
            }
        }

        console.log(
            `✅ Loaded ${userTtsCache.size} TTS user setting(s) and ${guildAutoTtsCache.size} auto-TTS guild config(s).`
        );
    } catch (err) {
        console.error('❌ Failed to load TTS settings:', err.message);
    }
}

/**
 * Get a user's TTS settings (returns defaults if not yet customized).
 */
function getUserTtsSettings(userId) {
    if (userId && userTtsCache.has(userId)) {
        return { ...userTtsCache.get(userId) };
    }
    return {
        userId: userId || 'unknown',
        ...DEFAULT_USER_TTS,
    };
}

/**
 * Update a user's TTS settings in cache and MongoDB.
 */
async function updateUserTtsSettings(userId, patch = {}) {
    const current = getUserTtsSettings(userId);
    const updated = {
        userId,
        viVoice: typeof patch.viVoice === 'string' && patch.viVoice.trim() ? patch.viVoice.trim() : current.viVoice,
        enVoice: typeof patch.enVoice === 'string' && patch.enVoice.trim() ? patch.enVoice.trim() : current.enVoice,
        speed: patch.speed !== undefined ? clampSpeed(patch.speed) : current.speed,
        langMode: ['auto', 'vi', 'en'].includes(patch.langMode) ? patch.langMode : current.langMode,
    };

    userTtsCache.set(userId, updated);

    if (mongoose.connection.readyState === 1) {
        await TtsSetting.findOneAndUpdate(
            { userId },
            {
                userId,
                viVoice: updated.viVoice,
                enVoice: updated.enVoice,
                speed: updated.speed,
                langMode: updated.langMode,
            },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { ...updated };
}

function getAutoTtsChannels(guildId) {
    if (!guildId) return [];
    const set = guildAutoTtsCache.get(guildId);
    return set ? Array.from(set) : [];
}

function isAutoTtsChannel(guildId, channelId) {
    if (!guildId || !channelId) return false;
    const set = guildAutoTtsCache.get(guildId);
    return Boolean(set && set.has(channelId));
}

async function addAutoTtsChannel(guildId, channelId) {
    if (!guildId || !channelId) return [];
    let set = guildAutoTtsCache.get(guildId);
    if (!set) {
        set = new Set();
        guildAutoTtsCache.set(guildId, set);
    }
    set.add(channelId);
    const channelIds = Array.from(set);

    if (mongoose.connection.readyState === 1) {
        await GuildTtsConfig.findOneAndUpdate(
            { guildId },
            { guildId, channelIds },
            { upsert: true, returnDocument: 'after' }
        );
    }
    return channelIds;
}

async function removeAutoTtsChannel(guildId, channelId) {
    if (!guildId || !channelId) return [];
    const set = guildAutoTtsCache.get(guildId);
    if (set) {
        set.delete(channelId);
        if (set.size === 0) {
            guildAutoTtsCache.delete(guildId);
        }
    }
    const channelIds = getAutoTtsChannels(guildId);

    if (mongoose.connection.readyState === 1) {
        await GuildTtsConfig.findOneAndUpdate(
            { guildId },
            { guildId, channelIds },
            { upsert: true, returnDocument: 'after' }
        );
    }
    return channelIds;
}

async function clearAutoTtsChannels(guildId) {
    if (!guildId) return [];
    guildAutoTtsCache.delete(guildId);

    if (mongoose.connection.readyState === 1) {
        await GuildTtsConfig.findOneAndUpdate(
            { guildId },
            { guildId, channelIds: [] },
            { upsert: true, returnDocument: 'after' }
        );
    }
    return [];
}

function splitTextIntoChunks(text, maxLen = 180) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];

    const chunks = [];
    let remaining = clean;
    while (remaining.length > maxLen) {
        const slice = remaining.slice(0, maxLen);
        let splitIdx = slice.lastIndexOf(' ');
        if (splitIdx <= Math.floor(maxLen * 0.4)) {
            splitIdx = maxLen;
        }
        chunks.push(remaining.slice(0, splitIdx).trim());
        remaining = remaining.slice(splitIdx).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks;
}

function runFfmpegAtempo(rawPath, outPath, speed) {
    const ffmpegPath = getFfmpegPath();
    return new Promise((resolve, reject) => {
        execFile(
            ffmpegPath,
            [
                '-y',
                '-i',
                rawPath,
                '-filter:a',
                `atempo=${speed}`,
                '-vn',
                '-acodec',
                'libmp3lame',
                '-q:a',
                '4',
                outPath,
            ],
            { shell: false, timeout: 15000, maxBuffer: 1024 * 1024, env: getChildProcessEnv() },
            (err, _stdout, stderr) => {
                if (err) {
                    const detail = (stderr || err.message || '').toString().slice(0, 300);
                    return reject(new Error(`ffmpeg atempo failed: ${detail}`));
                }
                resolve(outPath);
            }
        );
    });
}

/**
 * Fallback TTS using Google Translate TTS endpoint.
 */
async function synthesizeGoogleTtsToFile({ text, lang = 'vi', speed = 1.0, tempDir = null }) {
    const clampedSpeed = clampSpeed(speed);
    const ownTempDir = !tempDir;
    const workDir = tempDir || (await createTtsTempDir());
    const cleanup = async () => {
        await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const chunks = splitTextIntoChunks(text, 180);
        if (chunks.length === 0) {
            throw new Error('Empty TTS text');
        }

        const buffers = [];
        const tl = lang === 'en' ? 'en' : 'vi';
        for (const chunk of chunks) {
            const res = await axios.get('https://translate.google.com/translate_tts', {
                params: {
                    ie: 'UTF-8',
                    q: chunk,
                    tl,
                    client: 'tw-ob',
                },
                responseType: 'arraybuffer',
                timeout: 10000,
                headers: {
                    'User-Agent': 'Mozilla/5.0',
                },
            });
            const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
            const buf = Buffer.from(res.data);
            const headText = buf.subarray(0, 64).toString('utf8').trimStart();
            if (contentType.includes('text/html') || headText.startsWith('<')) {
                throw new Error('Google TTS returned HTML instead of audio (possible rate limit)');
            }
            if (buf.length > 0) {
                buffers.push(buf);
            }
        }

        if (buffers.length === 0) {
            throw new Error('Google TTS returned empty audio');
        }

        const rawPath = path.join(workDir, 'google-raw.mp3');
        await fs.promises.writeFile(rawPath, Buffer.concat(buffers));

        let outPath = rawPath;
        if (Math.abs(clampedSpeed - 1.0) > 0.01) {
            const tempoPath = path.join(workDir, 'google-tempo.mp3');
            await runFfmpegAtempo(rawPath, tempoPath, clampedSpeed);
            outPath = tempoPath;
        }

        const stat = await fs.promises.stat(outPath);
        if (!stat || stat.size <= 0) {
            throw new Error('Google TTS output file is empty');
        }

        return { filePath: outPath, engine: 'google', cleanup };
    } catch (err) {
        if (ownTempDir) {
            await cleanup();
        }
        throw err;
    }
}

/**
 * Synthesize text to an MP3 file using Microsoft Edge TTS with automatic Google TTS fallback.
 */
async function synthesizeTtsToFile({ text, voice, lang = 'vi', speed = 1.0 }) {
    const cleanText = String(text || '').trim();
    if (!cleanText) {
        throw new Error('Cannot synthesize empty text');
    }

    const clampedSpeed = clampSpeed(speed);
    const chosenVoice = voice || (lang === 'en' ? EN_VOICES.aria.name : VI_VOICES.hoaimy.name);
    const tempDir = await createTtsTempDir();
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    // 1. Attempt Microsoft Edge TTS (with 1 fast retry for intermittent "no turn.end" drops)
    let edgeError = null;
    const rate = speedToEdgeRate(clampedSpeed);
    const escapedText = escapeXml(cleanText);
    const maxEdgeAttempts = 2;

    for (let attempt = 1; attempt <= maxEdgeAttempts; attempt++) {
        const attemptDir = path.join(tempDir, `edge-${attempt}`);
        await fs.promises.mkdir(attemptDir, { recursive: true });
        const tts = new MsEdgeTTS({ connectionTimeoutMs: 6000, synthesisTimeoutMs: 7000 });
        let timeoutHandle = null;

        try {
            const synthPromise = (async () => {
                await tts.setMetadata(chosenVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
                return tts.toFile(attemptDir, escapedText, { rate });
            })();

            const timeoutPromise = new Promise((_, reject) => {
                timeoutHandle = setTimeout(() => {
                    reject(new Error('Edge TTS synthesis timed out after 7s'));
                }, 7000);
            });

            const result = await Promise.race([synthPromise, timeoutPromise]);
            const audioFilePath = result?.audioFilePath;
            if (!audioFilePath) {
                throw new Error('Edge TTS did not return an audio file path');
            }

            const stat = await fs.promises.stat(audioFilePath);
            if (!stat || stat.size <= 0) {
                throw new Error('Edge TTS produced an empty audio file');
            }

            return { filePath: audioFilePath, engine: 'edge', cleanup };
        } catch (err) {
            edgeError = err;
            await fs.promises.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
            if (attempt < maxEdgeAttempts) {
                await new Promise(r => setTimeout(r, 200));
            }
        } finally {
            if (timeoutHandle) clearTimeout(timeoutHandle);
            try {
                tts.close();
            } catch {}
        }
    }

    // 2. Fallback to Google Translate TTS
    try {
        console.warn(`⚠️ Edge TTS failed (${edgeError?.message || edgeError}), falling back to Google TTS.`);
        return await synthesizeGoogleTtsToFile({
            text: cleanText,
            lang,
            speed: clampedSpeed,
            tempDir,
        });
    } catch (googleErr) {
        await cleanup();
        throw new Error(
            `TTS synthesis failed (Edge: ${edgeError?.message || edgeError}; Google: ${googleErr?.message || googleErr})`
        );
    }
}

/**
 * Auto-TTS handler for messages sent in configured auto-TTS channels.
 */
async function handleAutoTtsMessage(client, message) {
    if (!message?.guild || message.author?.bot) return;
    if (!isAutoTtsChannel(message.guild.id, message.channel.id)) return;
    if (isCommandDisabled('tts')) return;
    if (message.content?.trim().startsWith('//')) return;

    const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
    const vc = member?.voice?.channel;
    if (!vc) return;

    // Lazy require to avoid circular dependency with voiceManager.js
    const voiceManager = require('./voiceManager');
    const state = voiceManager.getQueueState(message.guild.id);
    if (state.connected && state.channelId && state.channelId !== vc.id) {
        const currentChannel = message.guild.channels.cache.get(state.channelId);
        const humanCount = currentChannel?.members
            ? currentChannel.members.filter(m => !m.user.bot).size
            : 0;
        if (state.isPlaying || state.queue.length > 0 || humanCount >= 1) {
            return;
        }
    }

    const cleanText = sanitizeTtsText(message.content, message);
    if (!cleanText) return;

    const settings = getUserTtsSettings(message.author.id);
    const lang = settings.langMode === 'auto' ? detectLanguage(cleanText) : settings.langMode;
    const voice = lang === 'en' ? settings.enVoice : settings.viVoice;

    await voiceManager.enqueueItem(message.guild, vc, {
        type: 'tts',
        text: cleanText,
        voice,
        lang,
        speed: settings.speed,
        requestedBy: message.author.tag || message.author.username,
        message,
        title: `TTS: ${cleanText.slice(0, 40)}`,
    });
}

module.exports = {
    VI_VOICES,
    EN_VOICES,
    DEFAULT_USER_TTS,
    resolveVoiceInput,
    initTtsSettings,
    getUserTtsSettings,
    updateUserTtsSettings,
    getAutoTtsChannels,
    isAutoTtsChannel,
    addAutoTtsChannel,
    removeAutoTtsChannel,
    clearAutoTtsChannels,
    synthesizeTtsToFile,
    synthesizeGoogleTtsToFile,
    handleAutoTtsMessage,
};
