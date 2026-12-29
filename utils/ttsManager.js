const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const { PassThrough } = require('stream');
const axios = require('axios');
const mongoose = require('mongoose');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const TtsSetting = require('../schema/ttssettingschema');
const GuildTtsConfig = require('../schema/guildttsschema');
const { sanitizeTtsText, detectLanguageDetailed } = require('./ttsLangDetect');
const { isCommandDisabled } = require('./adminManager');
const { getFfmpegPath, getAppTempRoot, getChildProcessEnv } = require('./binaryResolver');

const googleTtsHttp = axios.create({
    httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 8 }),
    timeout: 5000,
    headers: { 'User-Agent': 'Mozilla/5.0' },
});

const STICKY_LANG_TTL_MS = 5 * 60 * 1000;
const EDGE_IDLE_TTL_MS = 45_000;
const EDGE_CIRCUIT_TTL_MS = 120_000;
const EDGE_SYNTH_TIMEOUT_MS = 5000;
const GOOGLE_CHUNK_MAX_CHARS = 180;
const EDGE_CHUNK_MAX_CHARS = 550;
const GOOGLE_MAX_CONCURRENCY = 2;
const STREAM_PREFETCH_AHEAD = 2;

async function createTtsTempDir() {
    const root = getAppTempRoot();
    await fs.promises.mkdir(root, { recursive: true });
    return fs.promises.mkdtemp(path.join(root, 'fukorei-tts-'));
}

const VI_VOICES = {
    google: {
        alias: 'google',
        name: 'google-vi',
        label: 'Google VI (Instant ~0.2s)',
        gender: 'Female',
        locale: 'vi',
        engine: 'fast',
    },
    hoaimy: {
        alias: 'hoaimy',
        name: 'vi-VN-HoaiMyNeural',
        label: 'Hoài My (Female, VI)',
        gender: 'Female',
        locale: 'vi-VN',
        engine: 'edge',
    },
    namminh: {
        alias: 'namminh',
        name: 'vi-VN-NamMinhNeural',
        label: 'Nam Minh (Male, VI)',
        gender: 'Male',
        locale: 'vi-VN',
        engine: 'edge',
    },
};

const EN_VOICES = {
    'google-us': {
        alias: 'google-us',
        name: 'google-en-US',
        label: 'Google US (Instant ~0.2s)',
        gender: 'Female',
        locale: 'en-US',
        engine: 'fast',
    },
    'google-uk': {
        alias: 'google-uk',
        name: 'google-en-GB',
        label: 'Google UK (Instant ~0.2s)',
        gender: 'Female',
        locale: 'en-GB',
        engine: 'fast',
    },
    'google-au': {
        alias: 'google-au',
        name: 'google-en-AU',
        label: 'Google AU (Instant ~0.2s)',
        gender: 'Female',
        locale: 'en-AU',
        engine: 'fast',
    },
    aria: {
        alias: 'aria',
        name: 'en-US-AriaNeural',
        label: 'Aria (Female, US)',
        gender: 'Female',
        locale: 'en-US',
        engine: 'edge',
    },
    guy: {
        alias: 'guy',
        name: 'en-US-GuyNeural',
        label: 'Guy (Male, US)',
        gender: 'Male',
        locale: 'en-US',
        engine: 'edge',
    },
    jenny: {
        alias: 'jenny',
        name: 'en-US-JennyNeural',
        label: 'Jenny (Female, US)',
        gender: 'Female',
        locale: 'en-US',
        engine: 'edge',
    },
    andrew: {
        alias: 'andrew',
        name: 'en-US-AndrewNeural',
        label: 'Andrew (Male, US)',
        gender: 'Male',
        locale: 'en-US',
        engine: 'edge',
    },
    emma: {
        alias: 'emma',
        name: 'en-US-EmmaNeural',
        label: 'Emma (Female, US)',
        gender: 'Female',
        locale: 'en-US',
        engine: 'edge',
    },
    sonia: {
        alias: 'sonia',
        name: 'en-GB-SoniaNeural',
        label: 'Sonia (Female, UK)',
        gender: 'Female',
        locale: 'en-GB',
        engine: 'edge',
    },
    ryan: {
        alias: 'ryan',
        name: 'en-GB-RyanNeural',
        label: 'Ryan (Male, UK)',
        gender: 'Male',
        locale: 'en-GB',
        engine: 'edge',
    },
    natasha: {
        alias: 'natasha',
        name: 'en-AU-NatashaNeural',
        label: 'Natasha (Female, AU)',
        gender: 'Female',
        locale: 'en-AU',
        engine: 'edge',
    },
    william: {
        alias: 'william',
        name: 'en-AU-WilliamNeural',
        label: 'William (Male, AU)',
        gender: 'Male',
        locale: 'en-AU',
        engine: 'edge',
    },
};

const DEFAULT_USER_TTS = {
    engine: 'fast',
    viVoice: 'google-vi',
    enVoice: 'google-en-US',
    speed: 1.0,
    langMode: 'auto',
};

// In-memory caches synced with MongoDB
// Map<userId, { userId, engine, viVoice, enVoice, speed, langMode }>
const userTtsCache = new Map();
// Map<guildId, Set<channelId>>
const guildAutoTtsCache = new Map();
// Map<`${guildId}:${userId}`, { lang: 'vi' | 'en', updatedAt: number }>
const userStickyLang = new Map();
// Edge TTS per-locale circuit breaker & reusable client pool
// Map<'vi' | 'en', number>
const edgeCircuitUntil = new Map();
// Map<voiceName, { tts: MsEdgeTTS, idleTimer: NodeJS.Timeout | null }>
const edgeClientPool = new Map();

// Bounded in-memory LRU cache for synthesized TTS MP3 buffers
const TTS_CACHE_MAX_ENTRIES = 150;
const TTS_CACHE_MAX_BYTES = 6 * 1024 * 1024;
const TTS_CACHE_MAX_ITEM_BYTES = 256 * 1024;
const ttsBufferCache = new Map();
let ttsCacheBytes = 0;

function getCachedTtsBuffer(key) {
    const buf = ttsBufferCache.get(key);
    if (!buf) return null;
    ttsBufferCache.delete(key);
    ttsBufferCache.set(key, buf);
    return buf;
}

function setCachedTtsBuffer(key, buf) {
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0 || buf.length > TTS_CACHE_MAX_ITEM_BYTES) {
        return;
    }
    const existing = ttsBufferCache.get(key);
    if (existing) {
        ttsCacheBytes -= existing.length;
        ttsBufferCache.delete(key);
    }
    ttsBufferCache.set(key, buf);
    ttsCacheBytes += buf.length;

    while (ttsBufferCache.size > TTS_CACHE_MAX_ENTRIES || ttsCacheBytes > TTS_CACHE_MAX_BYTES) {
        const oldestKey = ttsBufferCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestBuf = ttsBufferCache.get(oldestKey);
        ttsBufferCache.delete(oldestKey);
        if (oldestBuf) {
            ttsCacheBytes -= oldestBuf.length;
        }
    }
    if (ttsCacheBytes < 0) ttsCacheBytes = 0;
}

function clearTtsCache() {
    ttsBufferCache.clear();
    ttsCacheBytes = 0;
}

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

function getGoogleAccentForVoice(voice, lang) {
    if (lang === 'vi') return 'vi';
    if (typeof voice === 'string' && voice.startsWith('google-en-')) {
        return voice.slice('google-'.length);
    }
    if (typeof voice === 'string' && voice.includes('-GB-')) {
        return 'en-GB';
    }
    if (typeof voice === 'string' && voice.includes('-AU-')) {
        return 'en-AU';
    }
    return 'en-US';
}

function resolveAutoLanguage(guildId, userId, text) {
    const key = `${guildId || 'dm'}:${userId || 'unknown'}`;
    const detected = detectLanguageDetailed(text);
    const now = Date.now();

    if (detected.confidence === 'high') {
        userStickyLang.set(key, { lang: detected.lang, updatedAt: now });
        return detected.lang;
    }

    const entry = userStickyLang.get(key);
    if (entry && now - entry.updatedAt < STICKY_LANG_TTL_MS) {
        entry.updatedAt = now;
        return entry.lang;
    }

    return 'vi';
}

function clearStickyLang(guildId, userId) {
    if (!guildId && !userId) {
        userStickyLang.clear();
        return;
    }
    userStickyLang.delete(`${guildId || 'dm'}:${userId || 'unknown'}`);
}

/**
 * Resolve a voice alias, label substring, or exact voice name (Google Instant or Edge Neural).
 * @param {string} input
 * @param {'vi' | 'en'} [expectedLang]
 * @returns {{ lang: 'vi' | 'en', voice: { alias: string, name: string, label: string, gender: string, locale: string, engine: 'fast' | 'edge' } } | null}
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

    // 1. Exact alias or exact voice name (including google-vi, google-en-US/GB/AU, and Edge shortNames)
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

    // 3. Direct Google Instant voice names
    if ((!expectedLang || expectedLang === 'vi') && /^google-vi$/i.test(raw)) {
        return { lang: 'vi', voice: VI_VOICES.google };
    }
    if ((!expectedLang || expectedLang === 'en') && /^google-en-(US|GB|AU)$/i.test(raw)) {
        const region = raw.slice('google-en-'.length).toUpperCase();
        const key = region === 'GB' ? 'google-uk' : region === 'AU' ? 'google-au' : 'google-us';
        return { lang: 'en', voice: EN_VOICES[key] };
    }

    // 4. Direct valid Edge shortName (e.g., vi-VN-... or en-US-...)
    if ((!expectedLang || expectedLang === 'vi') && /^vi-VN-[A-Za-z0-9-]+$/i.test(raw)) {
        return {
            lang: 'vi',
            voice: {
                alias: raw,
                name: raw,
                label: raw,
                gender: 'Unknown',
                locale: 'vi-VN',
                engine: 'edge',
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
                engine: 'edge',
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
                engine: ['fast', 'edge'].includes(doc.engine) ? doc.engine : 'fast',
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
        const cached = userTtsCache.get(userId);
        return {
            ...cached,
            engine: ['fast', 'edge'].includes(cached.engine) ? cached.engine : 'fast',
        };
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
        engine: ['fast', 'edge'].includes(patch.engine)
            ? patch.engine
            : (['fast', 'edge'].includes(current.engine) ? current.engine : 'fast'),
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
                engine: updated.engine,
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

function splitTextIntoChunks(text, maxLen = GOOGLE_CHUNK_MAX_CHARS) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];

    const chunks = [];
    let remaining = clean;
    while (remaining.length > maxLen) {
        const slice = remaining.slice(0, maxLen);
        let splitIdx = -1;

        // 1. Strong sentence punctuation followed by space or end of slice
        const sentenceMin = Math.floor(maxLen * 0.35);
        const sentenceRe = /[.!?…](?=\s|$)/g;
        let match;
        while ((match = sentenceRe.exec(slice)) !== null) {
            if (match.index + 1 >= sentenceMin) {
                splitIdx = match.index + 1;
            }
        }

        // 2. Clause punctuation followed by space
        if (splitIdx === -1) {
            const clauseMin = Math.floor(maxLen * 0.4);
            const clauseRe = /[,;:\-–—](?=\s)/g;
            while ((match = clauseRe.exec(slice)) !== null) {
                if (match.index + 1 >= clauseMin) {
                    splitIdx = match.index + 1;
                }
            }
        }

        // 3. Last space
        if (splitIdx === -1) {
            const lastSpace = slice.lastIndexOf(' ');
            if (lastSpace > Math.floor(maxLen * 0.4)) {
                splitIdx = lastSpace;
            }
        }

        // 4. Hard fallback
        if (splitIdx <= 0) {
            splitIdx = maxLen;
        }

        const piece = remaining.slice(0, splitIdx).trim();
        if (piece) chunks.push(piece);
        remaining = remaining.slice(splitIdx).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks;
}

function isAbortError(err, signal = null) {
    return Boolean(
        signal?.aborted ||
        err?.code === 'ERR_CANCELED' ||
        err?.name === 'AbortError' ||
        err?.name === 'CanceledError'
    );
}

function createAbortError(message = 'TTS synthesis aborted') {
    const err = new Error(message);
    err.name = 'AbortError';
    err.code = 'ERR_CANCELED';
    return err;
}

function sleepAbortable(ms, signal = null) {
    if (signal?.aborted) {
        return Promise.reject(createAbortError());
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(createAbortError());
        };
        const timer = setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

async function mapWithConcurrency(items, concurrency, worker) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const limit = Math.max(1, Math.min(concurrency, items.length));
    const results = new Array(items.length);
    let nextIdx = 0;
    let firstError = null;

    const runners = Array.from({ length: limit }, async () => {
        while (firstError === null) {
            const idx = nextIdx++;
            if (idx >= items.length) break;
            try {
                results[idx] = await worker(items[idx], idx);
            } catch (err) {
                if (firstError === null) {
                    firstError = err;
                }
                break;
            }
        }
    });

    await Promise.all(runners);
    if (firstError !== null) {
        throw firstError;
    }
    return results;
}

async function fetchGoogleTtsChunkBuffer(chunk, tl, signal = null) {
    for (let attempt = 0; attempt < 2; attempt++) {
        if (signal?.aborted) {
            throw createAbortError();
        }
        try {
            const res = await googleTtsHttp.get('https://translate.google.com/translate_tts', {
                params: {
                    ie: 'UTF-8',
                    q: chunk,
                    tl,
                    client: 'tw-ob',
                },
                responseType: 'arraybuffer',
                signal: signal || undefined,
            });
            const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
            const buf = Buffer.from(res.data);
            const headText = buf.subarray(0, 64).toString('utf8').trimStart();
            if (contentType.includes('text/html') || headText.startsWith('<')) {
                const htmlErr = new Error('Google TTS returned HTML instead of audio (possible rate limit)');
                htmlErr.isGoogleHtmlError = true;
                throw htmlErr;
            }
            if (buf.length === 0) {
                throw new Error('Google TTS returned empty audio');
            }
            return buf;
        } catch (err) {
            if (isAbortError(err, signal)) {
                throw err;
            }
            const status = err?.response?.status;
            const is4xx = typeof status === 'number' && status >= 400 && status < 500;
            const shouldRetry = attempt === 0 && !err?.isGoogleHtmlError && !is4xx;
            if (!shouldRetry) {
                throw err;
            }
            await sleepAbortable(150, signal);
        }
    }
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

function evictEdgeClient(voiceName) {
    const entry = edgeClientPool.get(voiceName);
    if (!entry) return;
    if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
    }
    edgeClientPool.delete(voiceName);
    try {
        entry.tts.close();
    } catch {}
}

function touchEdgeClient(voiceName) {
    const entry = edgeClientPool.get(voiceName);
    if (!entry) return;
    if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
    }
    entry.idleTimer = setTimeout(() => {
        evictEdgeClient(voiceName);
    }, EDGE_IDLE_TTL_MS);
    entry.idleTimer.unref?.();
}

async function getOrCreateEdgeClient(voiceName) {
    const existing = edgeClientPool.get(voiceName);
    if (existing) {
        if (existing.idleTimer) {
            clearTimeout(existing.idleTimer);
            existing.idleTimer = null;
        }
        return existing.tts;
    }

    const tts = new MsEdgeTTS({
        connectionTimeoutMs: EDGE_SYNTH_TIMEOUT_MS,
        synthesisTimeoutMs: EDGE_SYNTH_TIMEOUT_MS,
    });
    await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    edgeClientPool.set(voiceName, { tts, idleTimer: null });
    return tts;
}

async function synthesizeEdgeChunkBuffer({ text, chosenVoice, clampedSpeed, signal = null }) {
    if (signal?.aborted) {
        throw createAbortError();
    }

    try {
        const tts = await getOrCreateEdgeClient(chosenVoice);
        if (signal?.aborted) {
            throw createAbortError();
        }

        const { audioStream } = tts.toStream(escapeXml(text), {
            rate: speedToEdgeRate(clampedSpeed),
        });

        const buffer = await new Promise((resolve, reject) => {
            const chunks = [];
            let settled = false;

            const cleanupListeners = () => {
                clearTimeout(timer);
                audioStream.off('data', onData);
                audioStream.off('end', onEnd);
                audioStream.off('error', onError);
                audioStream.off('close', onClose);
                if (signal) {
                    signal.removeEventListener('abort', onAbort);
                }
            };

            const done = (err, result) => {
                if (settled) return;
                settled = true;
                cleanupListeners();
                if (err) {
                    try {
                        audioStream.destroy();
                    } catch {}
                    reject(err);
                } else {
                    resolve(result);
                }
            };

            const onAbort = () => {
                done(createAbortError());
            };

            const onData = (chunk) => {
                if (chunk && chunk.length > 0) {
                    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                }
            };

            const onEnd = () => {
                const combined = Buffer.concat(chunks);
                if (combined.length === 0) {
                    return done(new Error('Edge TTS produced empty audio stream'));
                }
                done(null, combined);
            };

            const onClose = () => {
                if (!settled) {
                    const combined = Buffer.concat(chunks);
                    if (combined.length > 0) {
                        done(null, combined);
                    } else {
                        done(new Error('Edge TTS stream closed without audio'));
                    }
                }
            };

            const onError = (err) => {
                done(err || new Error('Edge TTS stream error'));
            };

            const timer = setTimeout(() => {
                done(new Error(`Edge TTS synthesis timed out after ${(EDGE_SYNTH_TIMEOUT_MS / 1000).toFixed(1)}s`));
            }, EDGE_SYNTH_TIMEOUT_MS);

            if (signal) {
                if (signal.aborted) {
                    return onAbort();
                }
                signal.addEventListener('abort', onAbort, { once: true });
            }

            audioStream.on('data', onData);
            audioStream.once('end', onEnd);
            audioStream.once('error', onError);
            audioStream.once('close', onClose);
        });

        touchEdgeClient(chosenVoice);
        return buffer;
    } catch (err) {
        if (!isAbortError(err, signal)) {
            evictEdgeClient(chosenVoice);
        }
        throw err;
    }
}

function writeWithBackpressure(pass, buf, signal) {
    if (signal?.aborted || pass.destroyed) {
        return Promise.resolve(false);
    }
    if (pass.write(buf)) {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            pass.off('drain', finish);
            pass.off('close', finish);
            pass.off('error', finish);
            if (signal) {
                signal.removeEventListener('abort', finish);
            }
            resolve(!signal?.aborted && !pass.destroyed);
        };
        pass.once('drain', finish);
        pass.once('close', finish);
        pass.once('error', finish);
        if (signal) {
            signal.addEventListener('abort', finish, { once: true });
        }
    });
}

async function createChunkedTtsStream({
    chunks,
    fetchChunk,
    prefetchAhead = STREAM_PREFETCH_AHEAD,
    cacheKey = null,
    signal = null,
}) {
    if (signal?.aborted) {
        throw createAbortError();
    }

    const ac = new AbortController();
    const onCallerAbort = () => ac.abort();
    if (signal) {
        signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const pass = new PassThrough({ highWaterMark: 32 * 1024 });
    const onPassClose = () => ac.abort();
    pass.once('close', onPassClose);
    pass.once('error', onPassClose);

    const inflight = new Map();
    const ensurePrefetched = (startIdx) => {
        if (ac.signal.aborted || pass.destroyed) return;
        const endIdx = Math.min(chunks.length - 1, startIdx + prefetchAhead);
        for (let idx = startIdx; idx <= endIdx; idx++) {
            if (!inflight.has(idx) && !ac.signal.aborted) {
                const p = Promise.resolve().then(() => fetchChunk(chunks[idx], ac.signal, idx));
                p.catch(() => {});
                inflight.set(idx, p);
            }
        }
    };

    ensurePrefetched(0);

    let firstBuf;
    try {
        firstBuf = await inflight.get(0);
        inflight.delete(0);
    } catch (err) {
        ac.abort();
        if (signal) signal.removeEventListener('abort', onCallerAbort);
        pass.off('close', onPassClose);
        pass.off('error', onPassClose);
        if (!pass.destroyed) {
            try { pass.destroy(); } catch {}
        }
        inflight.clear();
        throw err;
    }

    const captured = [];
    let capturedBytes = 0;
    let cacheable = Boolean(cacheKey);
    const recordCacheChunk = (buf) => {
        if (!cacheable || !buf || buf.length === 0) return;
        if (capturedBytes + buf.length <= TTS_CACHE_MAX_ITEM_BYTES) {
            captured.push(buf);
            capturedBytes += buf.length;
        } else {
            cacheable = false;
            captured.length = 0;
        }
    };

    if (pass.destroyed || ac.signal.aborted) {
        ac.abort();
        if (signal) signal.removeEventListener('abort', onCallerAbort);
        pass.off('close', onPassClose);
        pass.off('error', onPassClose);
        inflight.clear();
        captured.length = 0;
        return { stream: pass, cancel: () => ac.abort() };
    }

    recordCacheChunk(firstBuf);
    pass.write(firstBuf);

    (async () => {
        try {
            for (let i = 1; i < chunks.length; i++) {
                if (ac.signal.aborted || pass.destroyed) break;
                ensurePrefetched(i);
                const buf = await inflight.get(i);
                inflight.delete(i);
                if (ac.signal.aborted || pass.destroyed) break;
                if (buf && buf.length > 0) {
                    recordCacheChunk(buf);
                    const ok = await writeWithBackpressure(pass, buf, ac.signal);
                    if (!ok) break;
                }
            }
            if (!ac.signal.aborted && !pass.destroyed) {
                if (cacheable && capturedBytes > 0) {
                    setCachedTtsBuffer(cacheKey, Buffer.concat(captured));
                }
                pass.end();
            }
        } catch (err) {
            if (!isAbortError(err, ac.signal) && !pass.destroyed) {
                pass.destroy(err);
            }
        } finally {
            ac.abort();
            if (signal) signal.removeEventListener('abort', onCallerAbort);
            pass.off('close', onPassClose);
            pass.off('error', onPassClose);
            inflight.clear();
            captured.length = 0;
        }
    })();

    return { stream: pass, cancel: () => ac.abort() };
}

/**
 * Zero-disk in-memory TTS synthesis via keep-alive Google Translate TTS.
 */
async function synthesizeGoogleTtsBuffer({ text, lang = 'vi', voice = null, speed = 1.0, signal = null }) {
    if (signal?.aborted) {
        throw createAbortError();
    }
    const cleanText = String(text || '').trim();
    const clampedSpeed = clampSpeed(speed);
    const chunks = splitTextIntoChunks(cleanText, GOOGLE_CHUNK_MAX_CHARS);
    if (chunks.length === 0) {
        throw new Error('Empty TTS text');
    }

    const tl = getGoogleAccentForVoice(voice, lang);
    const cacheKey = `fast|${tl}|${cleanText}`;
    const cached = getCachedTtsBuffer(cacheKey);
    if (cached) {
        return {
            buffer: cached,
            engine: 'fast',
            speed: clampedSpeed,
            needsAtempo: Math.abs(clampedSpeed - 1.0) > 0.01,
            cached: true,
        };
    }

    const buffers = await mapWithConcurrency(
        chunks,
        GOOGLE_MAX_CONCURRENCY,
        (chunk) => fetchGoogleTtsChunkBuffer(chunk, tl, signal)
    );

    const nonEmpty = buffers.filter(b => b && b.length > 0);
    if (nonEmpty.length === 0) {
        throw new Error('Google TTS returned empty audio');
    }

    const combined = Buffer.concat(nonEmpty);
    setCachedTtsBuffer(cacheKey, combined);

    return {
        buffer: combined,
        engine: 'fast',
        speed: clampedSpeed,
        needsAtempo: Math.abs(clampedSpeed - 1.0) > 0.01,
        cached: false,
    };
}

/**
 * In-memory Edge Neural TTS with socket reuse, chunked synthesis, and per-locale circuit breaker.
 */
async function synthesizeEdgeTtsBuffer({ text, voice, lang = 'vi', speed = 1.0, signal = null }) {
    if (signal?.aborted) {
        throw createAbortError();
    }
    const cleanText = String(text || '').trim();
    if (!cleanText) {
        throw new Error('Cannot synthesize empty text');
    }

    const clampedSpeed = clampSpeed(speed);
    const localeKey = lang === 'en' ? 'en' : 'vi';
    const chosenVoice = voice && !String(voice).startsWith('google-')
        ? voice
        : (lang === 'en' ? EN_VOICES.aria.name : VI_VOICES.hoaimy.name);

    const cacheKey = `edge|${chosenVoice}|${clampedSpeed}|${cleanText}`;
    const cached = getCachedTtsBuffer(cacheKey);
    if (cached) {
        return {
            buffer: cached,
            engine: 'edge',
            speed: clampedSpeed,
            needsAtempo: false,
            cached: true,
        };
    }

    if (Date.now() < (edgeCircuitUntil.get(localeKey) || 0)) {
        return synthesizeGoogleTtsBuffer({ text: cleanText, lang, voice, speed: clampedSpeed, signal });
    }

    const chunks = splitTextIntoChunks(cleanText, EDGE_CHUNK_MAX_CHARS);
    if (chunks.length === 0) {
        throw new Error('Cannot synthesize empty text');
    }

    try {
        const buffers = [];
        for (const chunk of chunks) {
            if (signal?.aborted) {
                throw createAbortError();
            }
            const buf = await synthesizeEdgeChunkBuffer({
                text: chunk,
                chosenVoice,
                clampedSpeed,
                signal,
            });
            if (buf && buf.length > 0) {
                buffers.push(buf);
            }
        }

        if (buffers.length === 0) {
            throw new Error('Edge TTS produced empty audio stream');
        }

        const combined = Buffer.concat(buffers);
        setCachedTtsBuffer(cacheKey, combined);
        return {
            buffer: combined,
            engine: 'edge',
            speed: clampedSpeed,
            needsAtempo: false,
            cached: false,
        };
    } catch (err) {
        if (isAbortError(err, signal)) {
            throw err;
        }
        edgeCircuitUntil.set(localeKey, Date.now() + EDGE_CIRCUIT_TTL_MS);
        console.warn(`⚠️ Edge TTS (${localeKey}) failed (${err?.message || err}); circuit open 120s, using Google Instant.`);
        return synthesizeGoogleTtsBuffer({ text: cleanText, lang, voice, speed: clampedSpeed, signal });
    }
}

/**
 * Unified zero-disk TTS buffer synthesizer.
 */
async function synthesizeTtsBuffer({ text, voice, lang = 'vi', speed = 1.0, engine = 'fast', signal = null }) {
    const cleanText = String(text || '').trim();
    if (!cleanText) {
        throw new Error('Cannot synthesize empty text');
    }

    if (engine !== 'edge' || String(voice || '').startsWith('google-')) {
        return synthesizeGoogleTtsBuffer({ text: cleanText, lang, voice, speed, signal });
    }

    return synthesizeEdgeTtsBuffer({ text: cleanText, voice, lang, speed, signal });
}

/**
 * Low-latency TTS playback synthesizer: serves RAM LRU hits immediately, streams
 * single-chunk Google Instant TTS directly over HTTP while populating the cache,
 * and streams multi-chunk Google Instant / Edge Neural TTS with bounded prefetch & backpressure.
 */
async function synthesizeTtsPlayback({ text, voice, lang = 'vi', speed = 1.0, engine = 'fast', signal = null }) {
    if (signal?.aborted) {
        throw createAbortError();
    }
    const cleanText = String(text || '').trim();
    if (!cleanText) {
        throw new Error('Cannot synthesize empty text');
    }

    const clampedSpeed = clampSpeed(speed);
    const needsAtempo = Math.abs(clampedSpeed - 1.0) > 0.01;

    if (engine !== 'edge' || String(voice || '').startsWith('google-')) {
        const tl = getGoogleAccentForVoice(voice, lang);
        const cacheKey = `fast|${tl}|${cleanText}`;
        const cached = getCachedTtsBuffer(cacheKey);
        if (cached) {
            return {
                buffer: cached,
                format: 'mp3',
                engine: 'fast',
                speed: clampedSpeed,
                needsAtempo,
                cached: true,
            };
        }

        const chunks = splitTextIntoChunks(cleanText, GOOGLE_CHUNK_MAX_CHARS);
        if (chunks.length === 1) {
            const res = await googleTtsHttp.get('https://translate.google.com/translate_tts', {
                params: {
                    ie: 'UTF-8',
                    q: chunks[0],
                    tl,
                    client: 'tw-ob',
                },
                responseType: 'stream',
                signal: signal || undefined,
            });

            const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
            if (contentType.includes('text/html')) {
                try { res.data.destroy(); } catch {}
                throw new Error('Google TTS returned HTML instead of audio (possible rate limit)');
            }

            const pass = new PassThrough();
            let firstChunk = true;
            const captured = [];
            let capturedBytes = 0;
            let cacheable = true;

            const onAbort = () => {
                try { if (!res.data.destroyed) res.data.destroy(); } catch {}
                try { if (!pass.destroyed) pass.destroy(); } catch {}
            };
            const cleanupAbort = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
            };

            if (signal) {
                if (signal.aborted) {
                    onAbort();
                    throw createAbortError();
                }
                signal.addEventListener('abort', onAbort, { once: true });
            }

            res.data.on('data', (chunk) => {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                if (firstChunk) {
                    firstChunk = false;
                    if (buf.subarray(0, 64).toString('utf8').trimStart().startsWith('<')) {
                        cleanupAbort();
                        try { res.data.destroy(); } catch {}
                        pass.destroy(new Error('Google TTS returned HTML instead of audio (possible rate limit)'));
                        return;
                    }
                }
                if (cacheable) {
                    capturedBytes += buf.length;
                    if (capturedBytes <= TTS_CACHE_MAX_ITEM_BYTES) {
                        captured.push(buf);
                    } else {
                        cacheable = false;
                        captured.length = 0;
                    }
                }
                pass.write(buf);
            });

            res.data.on('end', () => {
                cleanupAbort();
                if (cacheable && capturedBytes > 0) {
                    setCachedTtsBuffer(cacheKey, Buffer.concat(captured));
                }
                pass.end();
            });

            res.data.on('error', (err) => {
                cleanupAbort();
                if (!pass.destroyed) {
                    pass.destroy(err);
                }
            });

            pass.on('close', () => {
                cleanupAbort();
                if (!res.data.destroyed) {
                    try { res.data.destroy(); } catch {}
                }
            });

            return {
                stream: pass,
                format: 'mp3',
                engine: 'fast',
                speed: clampedSpeed,
                needsAtempo,
                cached: false,
            };
        }

        const { stream } = await createChunkedTtsStream({
            chunks,
            fetchChunk: (chunk, sig) => fetchGoogleTtsChunkBuffer(chunk, tl, sig),
            prefetchAhead: STREAM_PREFETCH_AHEAD,
            cacheKey,
            signal,
        });
        return {
            stream,
            format: 'mp3',
            engine: 'fast',
            speed: clampedSpeed,
            needsAtempo,
            cached: false,
        };
    }

    // Edge Neural path
    const localeKey = lang === 'en' ? 'en' : 'vi';
    const chosenVoice = voice && !String(voice).startsWith('google-')
        ? voice
        : (lang === 'en' ? EN_VOICES.aria.name : VI_VOICES.hoaimy.name);

    const cacheKey = `edge|${chosenVoice}|${clampedSpeed}|${cleanText}`;
    const cached = getCachedTtsBuffer(cacheKey);
    if (cached) {
        return {
            buffer: cached,
            format: 'mp3',
            engine: 'edge',
            speed: clampedSpeed,
            needsAtempo: false,
            cached: true,
        };
    }

    if (Date.now() < (edgeCircuitUntil.get(localeKey) || 0)) {
        return synthesizeTtsPlayback({ text: cleanText, voice, lang, speed: clampedSpeed, engine: 'fast', signal });
    }

    const chunks = splitTextIntoChunks(cleanText, EDGE_CHUNK_MAX_CHARS);
    if (chunks.length === 1) {
        const res = await synthesizeEdgeTtsBuffer({ text: cleanText, voice, lang, speed: clampedSpeed, signal });
        return {
            buffer: res.buffer,
            format: 'mp3',
            engine: res.engine,
            speed: res.speed,
            needsAtempo: res.needsAtempo,
            cached: Boolean(res.cached),
        };
    }

    const tl = getGoogleAccentForVoice(voice, lang);
    const fetchGoogleFallbackForChunk = async (chunkText, sig) => {
        const subChunks = splitTextIntoChunks(chunkText, GOOGLE_CHUNK_MAX_CHARS);
        const subBuffers = [];
        for (const sub of subChunks) {
            if (sig?.aborted) throw createAbortError();
            const b = await fetchGoogleTtsChunkBuffer(sub, tl, sig);
            if (b && b.length > 0) subBuffers.push(b);
        }
        if (subBuffers.length === 0) {
            throw new Error('Google TTS fallback returned empty audio');
        }
        return Buffer.concat(subBuffers);
    };

    try {
        const { stream } = await createChunkedTtsStream({
            chunks,
            prefetchAhead: 1,
            cacheKey,
            signal,
            fetchChunk: async (chunkText, sig, idx) => {
                if (sig?.aborted) throw createAbortError();
                if (idx >= 1 && Date.now() < (edgeCircuitUntil.get(localeKey) || 0)) {
                    return fetchGoogleFallbackForChunk(chunkText, sig);
                }
                try {
                    return await synthesizeEdgeChunkBuffer({
                        text: chunkText,
                        chosenVoice,
                        clampedSpeed,
                        signal: sig,
                    });
                } catch (err) {
                    if (isAbortError(err, sig)) {
                        throw err;
                    }
                    if (idx === 0) {
                        throw err;
                    }
                    edgeCircuitUntil.set(localeKey, Date.now() + EDGE_CIRCUIT_TTL_MS);
                    console.warn(`⚠️ Edge TTS (${localeKey}) failed mid-stream (${err?.message || err}); circuit open 120s, falling back to Google Instant for remaining chunks.`);
                    return fetchGoogleFallbackForChunk(chunkText, sig);
                }
            },
        });

        return {
            stream,
            format: 'mp3',
            engine: 'edge',
            speed: clampedSpeed,
            needsAtempo: false,
            cached: false,
        };
    } catch (err) {
        if (isAbortError(err, signal)) {
            throw err;
        }
        edgeCircuitUntil.set(localeKey, Date.now() + EDGE_CIRCUIT_TTL_MS);
        console.warn(`⚠️ Edge TTS (${localeKey}) failed (${err?.message || err}); circuit open 120s, using Google Instant.`);
        return synthesizeTtsPlayback({ text: cleanText, voice, lang, speed: clampedSpeed, engine: 'fast', signal });
    }
}

/**
 * Write a synthesized TTS buffer to a temp MP3 file (applying atempo if needed).
 */
async function writeSynthesizedBufferToFile(synth, tempDir = null) {
    const ownTempDir = !tempDir;
    const workDir = tempDir || (await createTtsTempDir());
    const cleanup = async () => {
        await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const rawPath = path.join(workDir, 'tts-raw.mp3');
        await fs.promises.writeFile(rawPath, synth.buffer);

        let outPath = rawPath;
        if (synth.needsAtempo) {
            const tempoPath = path.join(workDir, 'tts-tempo.mp3');
            await runFfmpegAtempo(rawPath, tempoPath, synth.speed);
            outPath = tempoPath;
        }

        const stat = await fs.promises.stat(outPath);
        if (!stat || stat.size <= 0) {
            throw new Error('TTS output file is empty');
        }

        return { filePath: outPath, engine: synth.engine, cleanup };
    } catch (err) {
        if (ownTempDir) {
            await cleanup();
        }
        throw err;
    }
}

/**
 * Synthesize Google TTS to a temp MP3 file (delegates to synthesizeGoogleTtsBuffer).
 */
async function synthesizeGoogleTtsToFile({ text, lang = 'vi', voice = null, speed = 1.0, tempDir = null }) {
    const synth = await synthesizeGoogleTtsBuffer({ text, lang, voice, speed });
    return writeSynthesizedBufferToFile(synth, tempDir);
}

/**
 * Synthesize TTS to a temp MP3 file (delegates to synthesizeTtsBuffer).
 */
async function synthesizeTtsToFile({ text, voice, lang = 'vi', speed = 1.0, engine = 'fast' }) {
    const synth = await synthesizeTtsBuffer({ text, voice, lang, speed, engine });
    return writeSynthesizedBufferToFile(synth);
}

/**
 * Returns true if a message in an auto-TTS channel should be skipped
 * (`.` / `/` prefixes, bot commands, other-bot prefixes, no-prefix wake/triggers).
 */
function shouldSkipAutoTts(client, message) {
    const trimmed = String(message?.content || '').trim();
    if (!trimmed) return true;
    if (trimmed.startsWith('.') || trimmed.startsWith('/')) return true;
    if (/^(?:f|fuko)\s+[\s\S]+/i.test(trimmed)) return true;
    if (/^[!?;][a-zA-Z0-9]/u.test(trimmed)) return true;
    if (/^[$+\-~>][a-zA-Z]/u.test(trimmed)) return true;
    if (/^[a-zA-Z]{1,3}[!?;.$][a-zA-Z0-9]/u.test(trimmed)) return true;

    const lower = trimmed.toLowerCase();
    const clean = lower.replace(/^[\s.,!?:;~]+|[\s.,!?:;~]+$/g, '');

    try {
        const { parseBotWakeMessage } = require('../commands/special/cmdswithoutprfx');
        if (typeof parseBotWakeMessage === 'function' && parseBotWakeMessage(trimmed, client?.user?.id)) {
            return true;
        }
    } catch {}

    if (
        lower.startsWith('khóa miệng thằng này cho mẹ') ||
        lower.startsWith('khóa kênh này hộ mẹ') ||
        lower.startsWith('mở kênh này hộ mẹ') ||
        lower.startsWith('how much is')
    ) {
        return true;
    }

    try {
        const { getTriggerByName, findMatchingTrigger } = require('./triggerManager');
        const conGaiTrig = getTriggerByName('con_gai');
        if (conGaiTrig && conGaiTrig.enabled && (conGaiTrig.phrases.includes(lower) || conGaiTrig.phrases.includes(clean))) {
            return true;
        }
        const lgTrig = getTriggerByName('luong_giac');
        if (lgTrig && lgTrig.enabled && (lgTrig.phrases.includes(lower) || lgTrig.phrases.includes(clean))) {
            return true;
        }
        if (findMatchingTrigger(lower, clean)) {
            return true;
        }
    } catch {}

    return false;
}

/**
 * Auto-TTS handler for messages sent in configured auto-TTS channels.
 */
async function handleAutoTtsMessage(client, message) {
    if (!message?.guild || message.author?.bot) return;
    if (!isAutoTtsChannel(message.guild.id, message.channel.id)) return;
    if (isCommandDisabled('tts')) return;
    if (shouldSkipAutoTts(client, message)) return;

    if (message.reference?.messageId && client?.user?.id) {
        try {
            const { shouldContinueAiReply } = require('../commands/special/cmdswithoutprfx');
            const { getThreadByMessageId } = require('./aiMemoryManager');
            if (
                typeof shouldContinueAiReply === 'function' &&
                shouldContinueAiReply(message, client.user.id, message.attachments?.size > 0)
            ) {
                const thread = await getThreadByMessageId(message.reference.messageId);
                if (thread) return;
            }
        } catch {}
    }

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
    const lang = settings.langMode === 'auto'
        ? resolveAutoLanguage(message.guild.id, message.author.id, cleanText)
        : settings.langMode;
    const voice = lang === 'en' ? settings.enVoice : settings.viVoice;

    await voiceManager.enqueueItem(message.guild, vc, {
        type: 'tts',
        text: cleanText,
        voice,
        lang,
        speed: settings.speed,
        engine: settings.engine,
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
    getGoogleAccentForVoice,
    resolveAutoLanguage,
    clearStickyLang,
    initTtsSettings,
    getUserTtsSettings,
    updateUserTtsSettings,
    getAutoTtsChannels,
    isAutoTtsChannel,
    addAutoTtsChannel,
    removeAutoTtsChannel,
    clearAutoTtsChannels,
    splitTextIntoChunks,
    synthesizeGoogleTtsBuffer,
    synthesizeEdgeTtsBuffer,
    synthesizeTtsBuffer,
    synthesizeTtsPlayback,
    clearTtsCache,
    synthesizeTtsToFile,
    synthesizeGoogleTtsToFile,
    shouldSkipAutoTts,
    handleAutoTtsMessage,
};
