const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const dns = require('dns');
const crypto = require('crypto');
const { spawn } = require('child_process');
const axios = require('axios');
const {
    getAppTempRoot,
    getChildProcessEnv,
    getFfmpegPath: resolveFfmpegPath,
    getFfprobePath: resolveFfprobePath,
    getFfmpegLocationForYtdlp,
    ensureYtdlpCommand,
} = require('./binaryResolver');

async function createTempDir(prefix) {
    const root = getAppTempRoot();
    await fs.promises.mkdir(root, { recursive: true });
    return fs.promises.mkdtemp(path.join(root, prefix));
}

const PLAYABLE_EXTENSIONS = new Set([
    '.mp3',
    '.wav',
    '.ogg',
    '.m4a',
    '.flac',
    '.aac',
    '.opus',
    '.webm',
    '.mp4',
    '.mov',
    '.mkv',
]);

function getYtdlpPath() {
    return process.env.YTDLP_PATH || 'yt-dlp';
}

function getFfmpegPath() {
    return resolveFfmpegPath();
}

function getFfprobePath() {
    return resolveFfprobePath();
}

function getYtdlpRuntimeArgs() {
    const args = ['--no-cache-dir', '--no-progress', '--js-runtimes', `node:${process.execPath}`];
    try {
        const ffmpegDir = getFfmpegLocationForYtdlp();
        if (ffmpegDir) {
            args.push('--ffmpeg-location', ffmpegDir);
        }
    } catch {}
    return args;
}

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_COOKIES_PATH = path.join(ROOT_DIR, 'cookies.txt');

let cachedCookiesB64Hash = null;
let cachedCookiesB64Path = null;

function isNonEmptyCookieFile(filePath) {
    try {
        const stat = fs.statSync(filePath);
        return stat.isFile() && stat.size > 0;
    } catch {
        return false;
    }
}

function getBase64CookiesPath() {
    const raw = process.env.YTDLP_COOKIES_BASE64;
    if (!raw || !raw.trim()) return null;

    const compact = raw.replace(/\s+/g, '');
    const hash = crypto.createHash('sha256').update(compact).digest('hex');
    if (cachedCookiesB64Hash === hash && cachedCookiesB64Path && isNonEmptyCookieFile(cachedCookiesB64Path)) {
        return cachedCookiesB64Path;
    }

    const decoded = Buffer.from(compact, 'base64');
    if (decoded.length === 0) return null;

    const candidateDirs = [
        path.join(ROOT_DIR, '.cache'),
        path.join(os.tmpdir(), 'fukorei-bin'),
    ];
    for (const dir of candidateDirs) {
        try {
            fs.mkdirSync(dir, { recursive: true });
            const outPath = path.join(dir, 'cookies.txt');
            fs.writeFileSync(outPath, decoded, { mode: 0o600 });
            try {
                fs.chmodSync(outPath, 0o600);
            } catch {}
            cachedCookiesB64Hash = hash;
            cachedCookiesB64Path = outPath;
            return outPath;
        } catch {}
    }
    return null;
}

function resolveCookiesSource() {
    const envFile = process.env.YTDLP_COOKIES_FILE?.trim();
    if (envFile) {
        const candidates = path.isAbsolute(envFile)
            ? [envFile]
            : [path.resolve(ROOT_DIR, envFile), path.resolve(envFile)];
        for (const p of candidates) {
            if (isNonEmptyCookieFile(p)) {
                return { path: p, source: 'file (env)' };
            }
        }
    }

    const b64Path = getBase64CookiesPath();
    if (b64Path) {
        return { path: b64Path, source: 'base64 (env)' };
    }

    if (isNonEmptyCookieFile(DEFAULT_COOKIES_PATH)) {
        return { path: DEFAULT_COOKIES_PATH, source: 'cookies.txt (auto)' };
    }

    return { path: null, source: 'none' };
}

function getCookieArgs() {
    const resolved = resolveCookiesSource();
    return resolved.path ? ['--cookies', resolved.path] : [];
}

function getCookiesStatus() {
    return resolveCookiesSource().source;
}

function formatYtdlpError(err) {
    const raw = typeof err === 'string' ? err : (err?.message || String(err || 'process failed'));
    const trimmed = raw.trim();
    if (!trimmed) return 'process failed';
    if (trimmed.includes('[resolver-v2 |')) {
        return trimmed.slice(0, 400);
    }
    const lines = trimmed
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        if (/^ERROR:/i.test(lines[i])) {
            return lines[i].slice(0, 400);
        }
    }
    return trimmed.slice(-400);
}

function runProcess(binary, args, { timeout = 30000, captureStdout = false, maxStdoutBytes = 4 * 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, {
            shell: false,
            windowsHide: true,
            env: getChildProcessEnv(),
            stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'pipe'],
        });

        let settled = false;
        let stdoutChunks = [];
        let stdoutBytes = 0;
        let stderrTail = '';

        const finishReject = (err) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            reject(err);
        };

        const finishResolve = (result) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(result);
        };

        const killChild = () => {
            try {
                if (!child.killed) child.kill('SIGKILL');
            } catch {}
        };

        const timer = timeout > 0
            ? setTimeout(() => {
                killChild();
                const wrapped = new Error(`process timed out after ${Math.round(timeout / 1000)}s`);
                wrapped.code = 'ETIMEDOUT';
                finishReject(wrapped);
            }, timeout)
            : null;

        if (captureStdout && child.stdout) {
            child.stdout.on('data', (chunk) => {
                if (settled) return;
                stdoutBytes += chunk.length;
                if (stdoutBytes > maxStdoutBytes) {
                    killChild();
                    finishReject(new Error(`stdout exceeded limit (${Math.round(maxStdoutBytes / (1024 * 1024))}MB)`));
                    return;
                }
                stdoutChunks.push(chunk);
            });
            child.stdout.on('error', () => {});
        }

        if (child.stderr) {
            child.stderr.on('data', (chunk) => {
                stderrTail += chunk.toString('utf8');
                if (stderrTail.length > 16384) {
                    stderrTail = stderrTail.slice(-16384);
                }
            });
            child.stderr.on('error', () => {});
        }

        child.on('error', (err) => {
            if (err && err.code === 'ENOENT') {
                const wrapped = new Error(
                    `spawn ${binary} ENOENT [resolver-v2 | ${process.platform}/${process.arch}]`
                );
                wrapped.code = 'ENOENT';
                return finishReject(wrapped);
            }
            const wrapped = new Error(formatYtdlpError(stderrTail || err?.message || 'process failed'));
            wrapped.code = err?.code;
            finishReject(wrapped);
        });

        child.on('close', (code, signal) => {
            if (settled) return;
            if (code !== 0) {
                const fallback = signal ? `process killed by ${signal}` : `process exited with code ${code}`;
                const detail = formatYtdlpError(stderrTail.trim() || fallback);
                const wrapped = new Error(detail);
                wrapped.code = code ?? signal;
                return finishReject(wrapped);
            }
            const stdout = captureStdout ? Buffer.concat(stdoutChunks).toString('utf8') : '';
            finishResolve({ stdout, stderr: stderrTail });
        });
    });
}

function isBlockedIpv4(ip) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
        return true;
    }
    const [a, b] = parts;
    // 0.0.0.0/8 (unspecified/current network)
    if (a === 0) return true;
    // 10.0.0.0/8 (private)
    if (a === 10) return true;
    // 100.64.0.0/10 (CGNAT)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (private)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16 (private)
    if (a === 192 && b === 168) return true;
    // 192.0.0.0/24, 192.0.2.0/24, 198.18.0.0/15 (reserved/benchmark)
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
    if (a >= 224) return true;
    return false;
}

function isBlockedIpv6(ip) {
    const lower = ip.toLowerCase().split('%')[0];
    if (lower === '::' || lower === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) {
        return isBlockedIpv4(v4Mapped[1]);
    }
    // Unique local fc00::/7 (fc.. / fd..)
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    // Link-local fe80::/10 (fe80..febf)
    if (/^fe[89ab]/.test(lower)) return true;
    // Multicast ff00::/8
    if (lower.startsWith('ff')) return true;
    return false;
}

function isBlockedIp(ip) {
    const version = net.isIP(ip);
    if (version === 4) return isBlockedIpv4(ip);
    if (version === 6) return isBlockedIpv6(ip);
    return true;
}

/**
 * Validate a media URL against SSRF (protocol, hostname, literal IP, and DNS resolution).
 */
async function validateMediaUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
        return { ok: false, error: 'please provide a valid url.' };
    }

    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        return { ok: false, error: 'invalid url format.' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'only http and https urls are allowed.' };
    }

    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
        !hostname ||
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal')
    ) {
        return { ok: false, error: 'local or internal hostnames are not allowed.' };
    }

    if (net.isIP(hostname)) {
        if (isBlockedIp(hostname)) {
            return { ok: false, error: 'private or restricted ip addresses are not allowed.' };
        }
        return { ok: true, url: parsed.toString() };
    }

    try {
        const records = await dns.promises.lookup(hostname, { all: true });
        if (!records || records.length === 0) {
            return { ok: false, error: 'could not resolve hostname.' };
        }
        for (const rec of records) {
            if (isBlockedIp(rec.address)) {
                return { ok: false, error: 'url resolves to a private or restricted network address.' };
            }
        }
    } catch {
        return { ok: false, error: 'could not resolve url hostname.' };
    }

    return { ok: true, url: parsed.toString() };
}

function getGuildUploadLimitBytes(guild) {
    const tier = guild?.premiumTier ?? 0;
    if (tier >= 3) return 99 * 1024 * 1024;
    if (tier === 2) return 49 * 1024 * 1024;
    return Math.floor(9.5 * 1024 * 1024);
}

function extractUrlFromText(text) {
    if (!text || typeof text !== 'string') return null;
    const match = text.match(/https?:\/\/\S+/i);
    if (!match) return null;
    return match[0].replace(/[)>\].,;"'|`]+$/g, '');
}

function extractUrlFromMessage(message) {
    if (!message) return null;
    const contentUrl = extractUrlFromText(message.content || '');
    if (contentUrl) return contentUrl;

    const embeds = Array.isArray(message.embeds) ? message.embeds : [];
    for (const embed of embeds) {
        const candidates = [
            extractUrlFromText(embed?.url || ''),
            extractUrlFromText(embed?.video?.url || ''),
            extractUrlFromText(embed?.description || ''),
        ];
        for (const candidate of candidates) {
            if (candidate) return candidate;
        }
    }
    return null;
}

function extractPlayableAttachment(message) {
    if (!message?.attachments || message.attachments.size === 0) return null;
    for (const att of message.attachments.values()) {
        const ct = (att.contentType || '').toLowerCase();
        if (ct.startsWith('audio/') || ct.startsWith('video/')) {
            return att;
        }
        const name = (att.name || '').toLowerCase();
        const ext = path.extname(name);
        if (ext && PLAYABLE_EXTENSIONS.has(ext)) {
            return att;
        }
    }
    return null;
}

function sanitizeFilename(title, ext = '.mp4') {
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
    const base = String(title || 'media')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60)
        .trim();
    return `${base || 'media'}${cleanExt}`;
}

function parsePrintedJson(line) {
    if (line === undefined || line === null) return null;
    const trimmed = String(line).trim();
    if (!trimmed || trimmed === 'NA' || trimmed === 'null') return null;
    try {
        return JSON.parse(trimmed);
    } catch {
        return trimmed;
    }
}

async function probeMediaInfo(url) {
    const ytdlp = await ensureYtdlpCommand();
    const args = [
        ...ytdlp.prefixArgs,
        ...getCookieArgs(),
        ...getYtdlpRuntimeArgs(),
        '--skip-download',
        '--playlist-items',
        '1',
        '--no-playlist',
        '--no-warnings',
        '--print',
        '%(title)j',
        '--print',
        '%(duration)j',
        '--print',
        '%(webpage_url)j',
        '--print',
        '%(extractor)j',
        '--print',
        '%(is_live)j',
        '--',
        url,
    ];
    const { stdout } = await runProcess(ytdlp.command, args, { timeout: 25000, captureStdout: true });
    const lines = stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    if (lines.length === 0 || (lines.length === 1 && !lines[0].trim())) {
        throw new Error('failed to parse media metadata from yt-dlp.');
    }

    const title = parsePrintedJson(lines[0]);
    const durationRaw = parsePrintedJson(lines[1]);
    const webpageUrl = parsePrintedJson(lines[2]);
    const extractor = parsePrintedJson(lines[3]);
    const isLiveRaw = parsePrintedJson(lines[4]);

    const durationNum = Number(durationRaw);
    return {
        title: typeof title === 'string' && title.trim() ? title.trim() : 'media',
        duration: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : 0,
        webpageUrl: typeof webpageUrl === 'string' && webpageUrl.trim() ? webpageUrl.trim() : url,
        extractor: typeof extractor === 'string' && extractor.trim() ? extractor.trim() : 'unknown',
        isLive: isLiveRaw === true || String(isLiveRaw).toLowerCase() === 'true',
    };
}

async function probeMediaFile(filePath) {
    const args = [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
    ];
    const { stdout } = await runProcess(getFfprobePath(), args, { timeout: 20000, captureStdout: true });
    const data = JSON.parse(stdout || '{}');
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const videoStream = streams.find(s => s.codec_type === 'video');
    const audioStream = streams.find(s => s.codec_type === 'audio');
    const stat = await fs.promises.stat(filePath);

    return {
        duration: Number(data.format?.duration) || Number(videoStream?.duration) || 0,
        sizeBytes: stat.size,
        videoCodec: videoStream?.codec_name || null,
        audioCodec: audioStream?.codec_name || null,
        width: Number(videoStream?.width) || 0,
        height: Number(videoStream?.height) || 0,
    };
}

async function findDownloadedFile(tempDir, prefix) {
    const entries = await fs.promises.readdir(tempDir);
    const match = entries.find(
        name => name.startsWith(prefix) && !name.endsWith('.part') && !name.endsWith('.ytdl')
    );
    return match ? path.join(tempDir, match) : null;
}

async function transcodeVideoToFit(inputPath, outputPath, durationSec, maxBytes, factor = 0.88, forceWidth = null) {
    const safeDuration = Math.max(durationSec || 10, 1);
    const totalBitrateKbps = Math.floor((maxBytes * 8 * factor) / safeDuration / 1000);

    let audioKbps = 96;
    if (totalBitrateKbps < 320) audioKbps = 48;
    else if (totalBitrateKbps < 600) audioKbps = 64;

    const videoKbps = Math.max(120, totalBitrateKbps - audioKbps);
    const maxrateKbps = Math.round(videoKbps * 1.2);
    const bufsizeKbps = Math.round(videoKbps * 2);

    let scaleWidth = forceWidth;
    if (!scaleWidth) {
        if (videoKbps >= 800) scaleWidth = 1280;
        else if (videoKbps >= 350) scaleWidth = 854;
        else scaleWidth = 640;
    }

    const args = [
        '-y',
        '-i',
        inputPath,
        '-vf',
        `scale='min(${scaleWidth},iw)':'min(${scaleWidth},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-b:v',
        `${videoKbps}k`,
        '-maxrate',
        `${maxrateKbps}k`,
        '-bufsize',
        `${bufsizeKbps}k`,
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        `${audioKbps}k`,
        '-movflags',
        '+faststart',
        outputPath,
    ];

    await runProcess(getFfmpegPath(), args, { timeout: 180000 });
    const stat = await fs.promises.stat(outputPath);
    return stat.size;
}

function buildVideoFormatSelector(maxBytes) {
    const capM = Math.max(5, Math.floor(maxBytes / (1024 * 1024)));
    const maxHeight = maxBytes <= 12 * 1024 * 1024 ? 720 : 1080;
    return `bestvideo[vcodec^=avc1][ext=mp4][height<=${maxHeight}][filesize<=${capM}M]+bestaudio[ext=m4a]/best[vcodec^=avc1][ext=mp4][filesize<=${capM}M]/bestvideo[vcodec^=avc1][ext=mp4][height<=${maxHeight}]+bestaudio[ext=m4a]/best[vcodec^=avc1][ext=mp4][height<=${maxHeight}]/bv*[ext=mp4][height<=${maxHeight}]+ba[ext=m4a]/b[ext=mp4][height<=${maxHeight}]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b`;
}

/**
 * Download a video via yt-dlp and compress/transcode to H.264 MP4 within Discord's guild upload limit.
 */
async function downloadVideoForDiscord(rawUrl, maxBytes) {
    const validation = await validateMediaUrl(rawUrl);
    if (!validation.ok) {
        throw new Error(validation.error);
    }
    const url = validation.url;

    const info = await probeMediaInfo(url);
    if (info.isLive) {
        throw new Error('live streams cannot be downloaded.');
    }
    if (info.duration > 600) {
        throw new Error('video is longer than 10 minutes (max supported for discord upload).');
    }

    const tempDir = await createTempDir('fukorei-dl-');
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const ytdlp = await ensureYtdlpCommand();
        const formatSelector = buildVideoFormatSelector(maxBytes);
        const args = [
            ...ytdlp.prefixArgs,
            ...getCookieArgs(),
            ...getYtdlpRuntimeArgs(),
            '--no-playlist',
            '--no-warnings',
            '--max-filesize',
            '200M',
            '-f',
            formatSelector,
            '--merge-output-format',
            'mp4',
            '-o',
            path.join(tempDir, 'input.%(ext)s'),
            '--',
            url,
        ];

        await runProcess(ytdlp.command, args, { timeout: 120000 });
        const downloadedPath = await findDownloadedFile(tempDir, 'input.');
        if (!downloadedPath) {
            throw new Error('download completed but output file was not found.');
        }

        const probed = await probeMediaFile(downloadedPath);
        const duration = probed.duration || info.duration || 10;
        const ext = path.extname(downloadedPath).toLowerCase();
        const needsTranscode = probed.sizeBytes > maxBytes || probed.videoCodec !== 'h264' || ext !== '.mp4';

        let finalPath = downloadedPath;
        let finalSize = probed.sizeBytes;
        let compressed = false;

        if (needsTranscode) {
            compressed = true;
            const outPath1 = path.join(tempDir, 'output.mp4');
            finalSize = await transcodeVideoToFit(downloadedPath, outPath1, duration, maxBytes, 0.88);
            finalPath = outPath1;

            if (finalSize > maxBytes) {
                await fs.promises.rm(outPath1, { force: true }).catch(() => {});
                const outPath2 = path.join(tempDir, 'output-tight.mp4');
                finalSize = await transcodeVideoToFit(downloadedPath, outPath2, duration, maxBytes, 0.72, 640);
                finalPath = outPath2;
            }

            if (finalSize > maxBytes) {
                throw new Error(
                    `video could not be compressed under the ${(maxBytes / (1024 * 1024)).toFixed(1)}MB upload limit.`
                );
            }
        }

        if (finalPath !== downloadedPath && finalSize <= maxBytes) {
            await fs.promises.rm(downloadedPath, { force: true }).catch(() => {});
        }

        return {
            filePath: finalPath,
            filename: sanitizeFilename(info.title, '.mp4'),
            title: info.title,
            duration,
            sizeBytes: finalSize,
            compressed,
            cleanup,
        };
    } catch (err) {
        await cleanup();
        throw err;
    }
}

/**
 * Download audio as MP3 via yt-dlp and re-encode if needed to fit Discord's guild upload limit.
 */
async function downloadAudioForDiscord(rawUrl, maxBytes) {
    const validation = await validateMediaUrl(rawUrl);
    if (!validation.ok) {
        throw new Error(validation.error);
    }
    const url = validation.url;

    const info = await probeMediaInfo(url);
    if (info.isLive) {
        throw new Error('live streams cannot be downloaded.');
    }
    if (info.duration > 1800) {
        throw new Error('audio is longer than 30 minutes (max supported for discord upload).');
    }

    const tempDir = await createTempDir('fukorei-aud-');
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const ytdlp = await ensureYtdlpCommand();
        const args = [
            ...ytdlp.prefixArgs,
            ...getCookieArgs(),
            ...getYtdlpRuntimeArgs(),
            '--no-playlist',
            '--no-warnings',
            '--max-filesize',
            '200M',
            '-x',
            '--audio-format',
            'mp3',
            '--audio-quality',
            '192K',
            '-o',
            path.join(tempDir, 'audio.%(ext)s'),
            '--',
            url,
        ];

        await runProcess(ytdlp.command, args, { timeout: 120000 });
        const downloadedPath = await findDownloadedFile(tempDir, 'audio.');
        if (!downloadedPath) {
            throw new Error('audio download completed but output file was not found.');
        }

        const probed = await probeMediaFile(downloadedPath);
        const duration = Math.max(probed.duration || info.duration || 10, 1);
        let finalPath = downloadedPath;
        let finalSize = probed.sizeBytes;

        if (finalSize > maxBytes) {
            const targetKbps = Math.max(32, Math.min(160, Math.floor((maxBytes * 8 * 0.88) / duration / 1000)));
            const outPath = path.join(tempDir, 'audio-compressed.mp3');
            await runProcess(
                getFfmpegPath(),
                [
                    '-y',
                    '-i',
                    downloadedPath,
                    '-vn',
                    '-acodec',
                    'libmp3lame',
                    '-b:a',
                    `${targetKbps}k`,
                    outPath,
                ],
                { timeout: 120000 }
            );
            const stat = await fs.promises.stat(outPath);
            finalPath = outPath;
            finalSize = stat.size;

            if (finalSize > maxBytes) {
                throw new Error(
                    `audio could not be compressed under the ${(maxBytes / (1024 * 1024)).toFixed(1)}MB upload limit.`
                );
            }
            await fs.promises.rm(downloadedPath, { force: true }).catch(() => {});
        }

        return {
            filePath: finalPath,
            filename: sanitizeFilename(info.title, '.mp3'),
            title: info.title,
            duration,
            sizeBytes: finalSize,
            cleanup,
        };
    } catch (err) {
        await cleanup();
        throw err;
    }
}

/**
 * Download best audio track via yt-dlp for voice channel playback.
 */
async function downloadAudioForPlayback(rawUrl) {
    const validation = await validateMediaUrl(rawUrl);
    if (!validation.ok) {
        throw new Error(validation.error);
    }
    const url = validation.url;

    const info = await probeMediaInfo(url);
    if (info.isLive) {
        throw new Error('live streams are not supported for playback.');
    }
    if (info.duration > 3600) {
        throw new Error('media is longer than 60 minutes (max supported for voice playback).');
    }

    const tempDir = await createTempDir('fukorei-play-');
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const ytdlp = await ensureYtdlpCommand();
        const args = [
            ...ytdlp.prefixArgs,
            ...getCookieArgs(),
            ...getYtdlpRuntimeArgs(),
            '--no-playlist',
            '--no-warnings',
            '--max-filesize',
            '150M',
            '-f',
            'bestaudio/best',
            '-o',
            path.join(tempDir, 'track.%(ext)s'),
            '--',
            url,
        ];

        await runProcess(ytdlp.command, args, { timeout: 120000 });
        const downloadedPath = await findDownloadedFile(tempDir, 'track.');
        if (!downloadedPath) {
            throw new Error('download completed but audio track was not found.');
        }

        return {
            filePath: downloadedPath,
            title: info.title,
            duration: info.duration,
            cleanup,
        };
    } catch (err) {
        await cleanup();
        throw err;
    }
}

const DIRECT_STREAM_EXTENSIONS = [
    '.mp3',
    '.ogg',
    '.opus',
    '.aac',
    '.m4a',
    '.wav',
    '.flac',
    '.webm',
    '.mp4',
    '.m3u8',
    '.pls',
];

const ALLOWED_HTTP_HEADERS = new Set([
    'user-agent',
    'referer',
    'origin',
    'cookie',
    'accept',
    'accept-language',
]);

function isDirectStreamUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        const pathname = (parsed.pathname || '').toLowerCase();
        return DIRECT_STREAM_EXTENSIONS.some(ext => pathname.endsWith(ext));
    } catch {
        return false;
    }
}

function sanitizeHttpHeaders(headersObj) {
    if (!headersObj || typeof headersObj !== 'object' || Array.isArray(headersObj)) {
        return '';
    }
    const lines = [];
    for (const [rawKey, rawVal] of Object.entries(headersObj)) {
        if (rawVal === undefined || rawVal === null) continue;
        const cleanKey = String(rawKey).replace(/[\r\n]+/g, '').trim();
        if (!cleanKey || !ALLOWED_HTTP_HEADERS.has(cleanKey.toLowerCase())) continue;
        const cleanVal = String(rawVal).replace(/[\r\n]+/g, '').trim();
        if (!cleanVal) continue;
        lines.push(`${cleanKey}: ${cleanVal}`);
    }
    return lines.length ? `${lines.join('\r\n')}\r\n` : '';
}

const STREAM_CACHE_TTL_MS = 20 * 60 * 1000;
const STREAM_CACHE_MAX_ENTRIES = 100;
const streamResolveCache = new Map();

function getCachedStreamInfo(url) {
    const entry = streamResolveCache.get(url);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > STREAM_CACHE_TTL_MS) {
        streamResolveCache.delete(url);
        return null;
    }
    streamResolveCache.delete(url);
    streamResolveCache.set(url, entry);
    return {
        ...entry.value,
        headers: { ...(entry.value.headers || {}) },
    };
}

function setCachedStreamInfo(url, value) {
    if (!url || !value) return;
    streamResolveCache.delete(url);
    streamResolveCache.set(url, {
        value: {
            ...value,
            headers: { ...(value.headers || {}) },
        },
        cachedAt: Date.now(),
    });
    while (streamResolveCache.size > STREAM_CACHE_MAX_ENTRIES) {
        const oldestKey = streamResolveCache.keys().next().value;
        streamResolveCache.delete(oldestKey);
    }
}

function evictCachedStreamInfo(url) {
    if (!url) return;
    streamResolveCache.delete(url);
}

function clearStreamResolveCache() {
    streamResolveCache.clear();
}

/**
 * Resolve a direct audio/livestream URL for zero-disk voice playback.
 */
async function resolveStreamForPlayback(rawUrl) {
    const validation = await validateMediaUrl(rawUrl);
    if (!validation.ok) {
        throw new Error(validation.error);
    }

    if (isDirectStreamUrl(validation.url)) {
        const parsed = new URL(validation.url);
        const pathname = parsed.pathname || '';
        const rawBase = path.basename(pathname);
        let title = 'direct stream';
        if (rawBase) {
            try {
                const decoded = decodeURIComponent(rawBase).trim();
                if (decoded) title = decoded;
            } catch {
                if (rawBase.trim()) title = rawBase.trim();
            }
        }
        return {
            title,
            streamUrl: validation.url,
            originalUrl: null,
            duration: 0,
            isLive: /\.(m3u8|pls)$/i.test(pathname),
            headers: {},
            direct: true,
            cached: false,
        };
    }

    const cached = getCachedStreamInfo(validation.url);
    if (cached) {
        return { ...cached, cached: true };
    }

    const ytdlp = await ensureYtdlpCommand();
    const args = [
        ...ytdlp.prefixArgs,
        ...getCookieArgs(),
        ...getYtdlpRuntimeArgs(),
        '--skip-download',
        '--playlist-items',
        '1',
        '--no-playlist',
        '--no-warnings',
        '-f',
        'bestaudio/best',
        '--print',
        '%(title)j',
        '--print',
        '%(url)j',
        '--print',
        '%(duration)j',
        '--print',
        '%(is_live)j',
        '--print',
        '%(http_headers)j',
        '--',
        validation.url,
    ];

    const { stdout } = await runProcess(ytdlp.command, args, { timeout: 25000, captureStdout: true });
    const lines = stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    if (lines.length < 2 || !lines[1]?.trim()) {
        throw new Error('failed to resolve direct audio stream from yt-dlp.');
    }

    const titleRaw = parsePrintedJson(lines[0]);
    const streamUrlRaw = parsePrintedJson(lines[1]);
    const durationRaw = parsePrintedJson(lines[2]);
    const isLiveRaw = parsePrintedJson(lines[3]);
    const headersRaw = parsePrintedJson(lines[4]);

    if (typeof streamUrlRaw !== 'string' || !streamUrlRaw.trim()) {
        throw new Error('yt-dlp did not return a playable stream url.');
    }

    const validStream = await validateMediaUrl(streamUrlRaw.trim());
    if (!validStream.ok) {
        throw new Error(validStream.error || 'resolved stream url failed validation.');
    }

    const durationNum = Number(durationRaw);
    const headers = headersRaw && typeof headersRaw === 'object' && !Array.isArray(headersRaw)
        ? headersRaw
        : {};
    const isLive = isLiveRaw === true || String(isLiveRaw).toLowerCase() === 'true';

    const resolved = {
        title: typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw.trim() : 'audio stream',
        streamUrl: validStream.url,
        originalUrl: validation.url,
        duration: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : 0,
        isLive,
        headers,
        direct: false,
    };

    if (!isLive) {
        setCachedStreamInfo(validation.url, resolved);
    }

    return { ...resolved, cached: false };
}

function parseTimestampToSeconds(raw) {
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw) || raw < 0) return null;
        return Math.round(raw * 1000) / 1000;
    }
    if (typeof raw !== 'string') return null;
    const str = raw.trim();
    if (!str) return null;

    if (!str.includes(':')) {
        if (!/^\d+(?:\.\d+)?$/.test(str)) return null;
        const sec = Number(str);
        if (!Number.isFinite(sec) || sec < 0) return null;
        return Math.round(sec * 1000) / 1000;
    }

    const parts = str.split(':');
    if (parts.length === 2) {
        const [mm, ss] = parts;
        if (!/^\d+$/.test(mm) || !/^\d+(?:\.\d+)?$/.test(ss)) return null;
        const m = Number(mm);
        const s = Number(ss);
        if (!Number.isFinite(m) || !Number.isFinite(s) || s >= 60) return null;
        return Math.round((m * 60 + s) * 1000) / 1000;
    }
    if (parts.length === 3) {
        const [hh, mm, ss] = parts;
        if (!/^\d+$/.test(hh) || !/^\d+$/.test(mm) || !/^\d+(?:\.\d+)?$/.test(ss)) return null;
        const h = Number(hh);
        const m = Number(mm);
        const s = Number(ss);
        if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s) || m >= 60 || s >= 60) return null;
        return Math.round((h * 3600 + m * 60 + s) * 1000) / 1000;
    }
    return null;
}

function formatSecondsToTimestamp(sec) {
    const safe = Math.max(0, Number(sec) || 0);
    const rounded = Math.round(safe * 10) / 10;
    const whole = Math.floor(rounded);
    const frac = Math.round((rounded - whole) * 10);
    const hours = Math.floor(whole / 3600);
    const mins = Math.floor((whole % 3600) / 60);
    const secs = whole % 60;
    const fracStr = frac > 0 ? `.${frac}` : '';
    if (hours > 0) {
        return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${fracStr}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${fracStr}`;
}

function parseClipRangeArgs(args) {
    const tokens = Array.isArray(args) ? args.map(t => String(t).trim()).filter(Boolean) : [];
    const timestamps = [];
    const remaining = [];

    for (const tok of tokens) {
        if (/^https?:\/\//i.test(tok)) {
            remaining.push(tok);
            continue;
        }

        if (timestamps.length === 0 && tok.includes('-')) {
            const parts = tok.split('-');
            if (parts.length === 2) {
                const a = parseTimestampToSeconds(parts[0]);
                const b = parseTimestampToSeconds(parts[1]);
                if (a !== null && b !== null) {
                    timestamps.push(a, b);
                    continue;
                }
            }
        }

        if (timestamps.length < 2) {
            const parsed = parseTimestampToSeconds(tok);
            if (parsed !== null) {
                timestamps.push(parsed);
                continue;
            }
        }

        remaining.push(tok);
    }

    if (timestamps.length < 2) {
        return { ok: false, error: 'usage: `f clip <start> <end> [url]` (e.g. `f clip 0:10 0:35`)' };
    }

    const [startSec, endSec] = timestamps;
    if (endSec <= startSec) {
        return { ok: false, error: 'end time must be after start time.' };
    }

    return {
        ok: true,
        startSec,
        endSec,
        remainingText: remaining.join(' '),
    };
}

async function cutAudioFileToMp3(inputPath, tempDir, { startSec, endSec, maxBytes, alreadyTrimmed = false }) {
    const clipDuration = Math.max(endSec - startSec, 0.1);
    const probed = await probeMediaFile(inputPath);

    if (!alreadyTrimmed && probed.duration > 0 && startSec >= probed.duration) {
        throw new Error(
            `start time (${formatSecondsToTimestamp(startSec)}) is past the end of the media (${formatSecondsToTimestamp(probed.duration)}).`
        );
    }

    const effectiveDuration = (!alreadyTrimmed && probed.duration > 0)
        ? Math.min(clipDuration, Math.max(probed.duration - startSec, 0.1))
        : clipDuration;

    const kbps = Math.min(192, Math.max(32, Math.floor((maxBytes * 8 * 0.88) / effectiveDuration / 1000)));
    let outPath = path.join(tempDir, 'clip.mp3');
    const buildArgs = (bitrateKbps, targetPath) => [
        '-y',
        '-i',
        inputPath,
        ...(alreadyTrimmed ? [] : ['-ss', String(startSec)]),
        '-t',
        String(effectiveDuration),
        '-vn',
        '-acodec',
        'libmp3lame',
        '-b:a',
        `${bitrateKbps}k`,
        targetPath,
    ];

    await runProcess(getFfmpegPath(), buildArgs(kbps, outPath), { timeout: 180000 });
    let stat = await fs.promises.stat(outPath);

    if (stat.size > maxBytes) {
        await fs.promises.rm(outPath, { force: true }).catch(() => {});
        const tightKbps = Math.max(32, Math.floor((maxBytes * 8 * 0.80) / effectiveDuration / 1000));
        outPath = path.join(tempDir, 'clip-tight.mp3');
        await runProcess(getFfmpegPath(), buildArgs(tightKbps, outPath), { timeout: 180000 });
        stat = await fs.promises.stat(outPath);
        if (stat.size > maxBytes) {
            throw new Error(
                `clipped audio could not be compressed under the ${(maxBytes / (1024 * 1024)).toFixed(1)}MB upload limit.`
            );
        }
    }

    await fs.promises.rm(inputPath, { force: true }).catch(() => {});

    const outProbed = await probeMediaFile(outPath);
    return {
        filePath: outPath,
        sizeBytes: stat.size,
        duration: outProbed.duration || effectiveDuration,
    };
}

async function clipAudioFromAttachment(attachment, startSec, endSec, maxBytes) {
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
        throw new Error('end time must be after start time.');
    }
    if (endSec - startSec > 1800) {
        throw new Error('clip length cannot exceed 30 minutes.');
    }

    const validation = await validateMediaUrl(attachment?.url);
    if (!validation.ok) {
        throw new Error(validation.error);
    }

    const tempDir = await createTempDir('fukorei-clip-');
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const attName = attachment.name || 'audio';
        const rawExt = path.extname(attName).toLowerCase();
        const safeExt = /^\.[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt : '.bin';
        const baseName = (rawExt ? attName.slice(0, -rawExt.length) : attName) || 'audio';
        const inputPath = path.join(tempDir, `input${safeExt}`);

        const maxDownloadBytes = 100 * 1024 * 1024;
        const response = await axios.get(validation.url, {
            responseType: 'stream',
            timeout: 60000,
            maxRedirects: 5,
        });

        await new Promise((resolve, reject) => {
            let downloaded = 0;
            let settled = false;
            const writer = fs.createWriteStream(inputPath);
            const fail = (err) => {
                if (settled) return;
                settled = true;
                response.data.destroy();
                writer.destroy();
                reject(err);
            };
            response.data.on('data', (chunk) => {
                downloaded += chunk.length;
                if (downloaded > maxDownloadBytes) {
                    fail(new Error('attachment exceeds the 100MB download limit.'));
                }
            });
            response.data.on('error', fail);
            writer.on('error', fail);
            writer.on('finish', () => {
                if (!settled) {
                    settled = true;
                    resolve();
                }
            });
            response.data.pipe(writer);
        });

        const cut = await cutAudioFileToMp3(inputPath, tempDir, {
            startSec,
            endSec,
            maxBytes,
            alreadyTrimmed: false,
        });

        const actualEndSec = Math.round((startSec + cut.duration) * 1000) / 1000;
        const startTag = formatSecondsToTimestamp(startSec).replace(/:/g, '.');
        const endTag = formatSecondsToTimestamp(actualEndSec).replace(/:/g, '.');
        const filename = sanitizeFilename(`${baseName} [${startTag}-${endTag}]`, '.mp3');

        return {
            filePath: cut.filePath,
            filename,
            title: baseName,
            startSec,
            endSec: actualEndSec,
            duration: cut.duration,
            sizeBytes: cut.sizeBytes,
            cleanup,
        };
    } catch (err) {
        await cleanup();
        throw err;
    }
}

async function clipAudioFromUrl(rawUrl, startSec, endSec, maxBytes) {
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
        throw new Error('end time must be after start time.');
    }
    if (endSec - startSec > 1800) {
        throw new Error('clip length cannot exceed 30 minutes.');
    }

    const validation = await validateMediaUrl(rawUrl);
    if (!validation.ok) {
        throw new Error(validation.error);
    }
    const url = validation.url;

    const info = await probeMediaInfo(url);
    if (info.isLive) {
        throw new Error('live streams cannot be clipped.');
    }
    if (info.duration > 10800) {
        throw new Error('media is longer than 3 hours.');
    }
    if (info.duration > 0 && startSec >= info.duration) {
        throw new Error(
            `start time (${formatSecondsToTimestamp(startSec)}) is past the end of the media (${formatSecondsToTimestamp(info.duration)}).`
        );
    }

    const effectiveEnd = info.duration > 0 ? Math.min(endSec, info.duration) : endSec;
    const tempDir = await createTempDir('fukorei-clip-');
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const ytdlp = await ensureYtdlpCommand();
        let cut = null;

        if (info.duration > 600) {
            try {
                const sectionArgs = [
                    ...ytdlp.prefixArgs,
                    ...getCookieArgs(),
                    ...getYtdlpRuntimeArgs(),
                    '--no-playlist',
                    '--no-warnings',
                    '--max-filesize',
                    '150M',
                    '-f',
                    'bestaudio/best',
                    '--download-sections',
                    `*${startSec}-${effectiveEnd}`,
                    '-o',
                    path.join(tempDir, 'section.%(ext)s'),
                    '--',
                    url,
                ];
                await runProcess(ytdlp.command, sectionArgs, { timeout: 180000 });
                const sectionPath = await findDownloadedFile(tempDir, 'section.');
                if (!sectionPath) {
                    throw new Error('section download completed but audio file was not found.');
                }
                cut = await cutAudioFileToMp3(sectionPath, tempDir, {
                    startSec,
                    endSec: effectiveEnd,
                    maxBytes,
                    alreadyTrimmed: true,
                });
            } catch (sectionErr) {
                if (info.duration > 1800) {
                    throw sectionErr;
                }
            }
        }

        if (!cut) {
            const fullArgs = [
                ...ytdlp.prefixArgs,
                ...getCookieArgs(),
                ...getYtdlpRuntimeArgs(),
                '--no-playlist',
                '--no-warnings',
                '--max-filesize',
                '150M',
                '-f',
                'bestaudio/best',
                '-o',
                path.join(tempDir, 'track.%(ext)s'),
                '--',
                url,
            ];
            await runProcess(ytdlp.command, fullArgs, { timeout: 180000 });
            const trackPath = await findDownloadedFile(tempDir, 'track.');
            if (!trackPath) {
                throw new Error('download completed but audio track was not found.');
            }
            cut = await cutAudioFileToMp3(trackPath, tempDir, {
                startSec,
                endSec: effectiveEnd,
                maxBytes,
                alreadyTrimmed: false,
            });
        }

        const startTag = formatSecondsToTimestamp(startSec).replace(/:/g, '.');
        const endTag = formatSecondsToTimestamp(effectiveEnd).replace(/:/g, '.');
        const filename = sanitizeFilename(`${info.title} [${startTag}-${endTag}]`, '.mp3');

        return {
            filePath: cut.filePath,
            filename,
            title: info.title,
            startSec,
            endSec: effectiveEnd,
            duration: cut.duration,
            sizeBytes: cut.sizeBytes,
            cleanup,
        };
    } catch (err) {
        await cleanup();
        throw err;
    }
}

module.exports = {
    getYtdlpPath,
    getFfmpegPath,
    getFfprobePath,
    getYtdlpRuntimeArgs,
    getCookieArgs,
    getCookiesStatus,
    formatYtdlpError,
    validateMediaUrl,
    getGuildUploadLimitBytes,
    extractUrlFromText,
    extractUrlFromMessage,
    extractPlayableAttachment,
    probeMediaInfo,
    probeMediaFile,
    buildVideoFormatSelector,
    transcodeVideoToFit,
    downloadVideoForDiscord,
    downloadAudioForDiscord,
    downloadAudioForPlayback,
    sanitizeHttpHeaders,
    resolveStreamForPlayback,
    evictCachedStreamInfo,
    clearStreamResolveCache,
    sanitizeFilename,
    parseTimestampToSeconds,
    formatSecondsToTimestamp,
    parseClipRangeArgs,
    cutAudioFileToMp3,
    clipAudioFromAttachment,
    clipAudioFromUrl,
};
