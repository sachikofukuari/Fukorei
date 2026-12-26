const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const dns = require('dns');
const crypto = require('crypto');
const { execFile } = require('child_process');
const {
    getFfmpegPath: resolveFfmpegPath,
    getFfprobePath: resolveFfprobePath,
    getFfmpegLocationForYtdlp,
    ensureYtdlpCommand,
} = require('./binaryResolver');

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
    const args = ['--js-runtimes', `node:${process.execPath}`];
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

function runProcess(binary, args, { timeout = 30000, maxBuffer = 8 * 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => {
        execFile(
            binary,
            args,
            {
                shell: false,
                timeout,
                maxBuffer,
                windowsHide: true,
            },
            (err, stdout, stderr) => {
                if (err) {
                    if (err.code === 'ENOENT') {
                        const wrapped = new Error(
                            `spawn ${binary} ENOENT [resolver-v2 | ${process.platform}/${process.arch}]`
                        );
                        wrapped.code = 'ENOENT';
                        return reject(wrapped);
                    }
                    const stderrText = (stderr || '').toString().trim();
                    const detail = formatYtdlpError(stderrText || err.message || 'process failed');
                    const wrapped = new Error(detail);
                    wrapped.code = err.code;
                    return reject(wrapped);
                }
                resolve({
                    stdout: (stdout || '').toString(),
                    stderr: (stderr || '').toString(),
                });
            }
        );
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

async function probeMediaInfo(url) {
    const ytdlp = await ensureYtdlpCommand();
    const args = [
        ...ytdlp.prefixArgs,
        ...getCookieArgs(),
        ...getYtdlpRuntimeArgs(),
        '--dump-single-json',
        '--no-playlist',
        '--no-warnings',
        '--',
        url,
    ];
    const { stdout } = await runProcess(ytdlp.command, args, { timeout: 25000 });
    let data;
    try {
        data = JSON.parse(stdout);
    } catch {
        throw new Error('failed to parse media metadata from yt-dlp.');
    }

    return {
        title: data.title || 'media',
        duration: Number.isFinite(Number(data.duration)) ? Number(data.duration) : 0,
        webpageUrl: data.webpage_url || url,
        extractor: data.extractor || 'unknown',
        isLive: Boolean(data.is_live),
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
    const { stdout } = await runProcess(getFfprobePath(), args, { timeout: 20000 });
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

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fukorei-dl-'));
    const cleanup = async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
        const ytdlp = await ensureYtdlpCommand();
        const formatSelector =
            'bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/best[vcodec^=avc1][ext=mp4]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b';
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

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fukorei-aud-'));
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

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fukorei-play-'));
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

module.exports = {
    getYtdlpPath,
    getFfmpegPath,
    getFfprobePath,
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
    transcodeVideoToFit,
    downloadVideoForDiscord,
    downloadAudioForDiscord,
    downloadAudioForPlayback,
    sanitizeFilename,
};
