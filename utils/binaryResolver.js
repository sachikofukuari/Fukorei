const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const axios = require('axios');

const CACHE_DIR = path.join(os.tmpdir(), 'fukorei-bin');
const REPO_BIN_DIR = path.resolve(__dirname, '../bin');

const pathCheckCache = new Map();
let cachedFfmpegPath = null;
let cachedFfprobePath = null;
let cachedYtdlpPath = null;
let ytdlpDownloadPromise = null;

function isExecutableInPath(cmd, flag = '--version') {
    const key = `${cmd}:${flag}`;
    if (pathCheckCache.has(key)) return pathCheckCache.get(key);

    let ok = false;
    try {
        const res = spawnSync(cmd, [flag], {
            shell: false,
            timeout: 4000,
            stdio: 'ignore',
            windowsHide: true,
        });
        ok = !res.error && res.status === 0;
    } catch {
        ok = false;
    }

    pathCheckCache.set(key, ok);
    return ok;
}

function ensureExecutable(filePath) {
    if (!filePath || process.platform === 'win32') return;
    try {
        fs.chmodSync(filePath, 0o755);
    } catch {}
}

function resolveStaticPackage(loader) {
    try {
        const p = loader();
        if (typeof p === 'string' && p.length > 0 && fs.existsSync(p)) {
            ensureExecutable(p);
            return p;
        }
    } catch {}
    return null;
}

/**
 * Resolve ffmpeg binary path: FFMPEG_PATH env -> system PATH -> ffmpeg-static -> 'ffmpeg'.
 */
function getFfmpegPath() {
    if (process.env.FFMPEG_PATH && process.env.FFMPEG_PATH.trim()) {
        return process.env.FFMPEG_PATH.trim();
    }
    if (cachedFfmpegPath) return cachedFfmpegPath;

    if (isExecutableInPath('ffmpeg', '-version')) {
        cachedFfmpegPath = 'ffmpeg';
        return cachedFfmpegPath;
    }

    const staticBin = resolveStaticPackage(() => require('ffmpeg-static'));
    if (staticBin) {
        cachedFfmpegPath = staticBin;
        return cachedFfmpegPath;
    }

    return 'ffmpeg';
}

/**
 * Resolve ffprobe binary path: FFPROBE_PATH env -> system PATH -> ffprobe-static -> 'ffprobe'.
 */
function getFfprobePath() {
    if (process.env.FFPROBE_PATH && process.env.FFPROBE_PATH.trim()) {
        return process.env.FFPROBE_PATH.trim();
    }
    if (cachedFfprobePath) return cachedFfprobePath;

    if (isExecutableInPath('ffprobe', '-version')) {
        cachedFfprobePath = 'ffprobe';
        return cachedFfprobePath;
    }

    const staticBin = resolveStaticPackage(() => require('ffprobe-static').path);
    if (staticBin) {
        cachedFfprobePath = staticBin;
        return cachedFfprobePath;
    }

    return 'ffprobe';
}

function resolveAbsoluteExecutable(cmdOrPath) {
    if (path.isAbsolute(cmdOrPath) && fs.existsSync(cmdOrPath)) {
        return cmdOrPath;
    }
    const lookupCmd = process.platform === 'win32' ? 'where' : 'which';
    try {
        const res = spawnSync(lookupCmd, [cmdOrPath], {
            shell: false,
            timeout: 3000,
            encoding: 'utf8',
            windowsHide: true,
        });
        if (!res.error && res.status === 0) {
            const firstLine = (res.stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
            if (firstLine && fs.existsSync(firstLine)) return firstLine;
        }
    } catch {}
    return null;
}

function ensureSymlinkOrCopy(targetPath, linkPath) {
    try {
        if (fs.existsSync(linkPath)) {
            const stat = fs.lstatSync(linkPath);
            if (stat.isSymbolicLink() && fs.readlinkSync(linkPath) === targetPath) {
                return;
            }
            fs.rmSync(linkPath, { force: true });
        }
        fs.symlinkSync(targetPath, linkPath);
    } catch {
        try {
            fs.copyFileSync(targetPath, linkPath);
            ensureExecutable(linkPath);
        } catch {}
    }
}

/**
 * Returns a directory containing BOTH `ffmpeg` and `ffprobe` for `yt-dlp --ffmpeg-location`.
 */
function getFfmpegLocationForYtdlp() {
    const ffmpegBin = getFfmpegPath();
    const ffprobeBin = getFfprobePath();

    // If both are already in PATH, still safe to pass dirname of ffmpeg if absolute,
    // or create a unified directory when static packages live in different folders.
    if (ffmpegBin === 'ffmpeg' && ffprobeBin === 'ffprobe') {
        const absFfmpeg = resolveAbsoluteExecutable('ffmpeg');
        const absFfprobe = resolveAbsoluteExecutable('ffprobe');
        if (absFfmpeg && absFfprobe && path.dirname(absFfmpeg) === path.dirname(absFfprobe)) {
            return path.dirname(absFfmpeg);
        }
    }

    const absFfmpeg = resolveAbsoluteExecutable(ffmpegBin);
    const absFfprobe = resolveAbsoluteExecutable(ffprobeBin);

    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const ext = process.platform === 'win32' ? '.exe' : '';
    if (absFfmpeg) {
        ensureSymlinkOrCopy(absFfmpeg, path.join(CACHE_DIR, `ffmpeg${ext}`));
    }
    if (absFfprobe) {
        ensureSymlinkOrCopy(absFfprobe, path.join(CACHE_DIR, `ffprobe${ext}`));
    }
    return CACHE_DIR;
}

function getYtdlpAssetName() {
    if (process.platform === 'win32') return 'yt-dlp.exe';
    if (process.platform === 'darwin') return 'yt-dlp_macos';
    if (process.platform === 'linux') {
        if (process.arch === 'arm64') return 'yt-dlp_linux_aarch64';
        return 'yt-dlp_linux';
    }
    return 'yt-dlp';
}

function isNonEmptyFile(filePath) {
    try {
        const stat = fs.statSync(filePath);
        return stat.isFile() && stat.size > 100 * 1024;
    } catch {
        return false;
    }
}

async function downloadYtdlpBinary(assetName, destPath) {
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${assetName}`;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;

    const res = await axios.get(url, {
        responseType: 'stream',
        maxRedirects: 5,
        timeout: 60000,
        headers: { 'User-Agent': 'FukoreiDiscordBot/2.0' },
    });

    try {
        await new Promise((resolve, reject) => {
            const writer = fs.createWriteStream(tmpPath);
            res.data.on('error', reject);
            writer.on('error', reject);
            writer.on('finish', resolve);
            res.data.pipe(writer);
        });

        if (!isNonEmptyFile(tmpPath)) {
            throw new Error(`downloaded ${assetName} appears incomplete or empty`);
        }

        ensureExecutable(tmpPath);
        fs.renameSync(tmpPath, destPath);
        return destPath;
    } catch (err) {
        try {
            fs.rmSync(tmpPath, { force: true });
        } catch {}
        throw err;
    }
}

/**
 * Resolve yt-dlp binary path, automatically downloading the official standalone release
 * for the current OS/architecture if not installed in PATH or bin/.
 */
async function ensureYtdlpPath() {
    if (process.env.YTDLP_PATH && process.env.YTDLP_PATH.trim()) {
        return process.env.YTDLP_PATH.trim();
    }

    if (cachedYtdlpPath) {
        if (cachedYtdlpPath === 'yt-dlp' || fs.existsSync(cachedYtdlpPath)) {
            return cachedYtdlpPath;
        }
        cachedYtdlpPath = null;
    }

    if (isExecutableInPath('yt-dlp', '--version')) {
        cachedYtdlpPath = 'yt-dlp';
        return cachedYtdlpPath;
    }

    const assetName = getYtdlpAssetName();
    const repoCandidate = path.join(REPO_BIN_DIR, assetName);
    if (isNonEmptyFile(repoCandidate)) {
        ensureExecutable(repoCandidate);
        cachedYtdlpPath = repoCandidate;
        return cachedYtdlpPath;
    }

    const cacheCandidate = path.join(CACHE_DIR, assetName);
    if (isNonEmptyFile(cacheCandidate)) {
        ensureExecutable(cacheCandidate);
        cachedYtdlpPath = cacheCandidate;
        return cachedYtdlpPath;
    }

    if (!ytdlpDownloadPromise) {
        ytdlpDownloadPromise = downloadYtdlpBinary(assetName, cacheCandidate)
            .then((resolved) => {
                cachedYtdlpPath = resolved;
                console.log(`✅ Downloaded standalone ${assetName} to ${resolved}`);
                return resolved;
            })
            .finally(() => {
                ytdlpDownloadPromise = null;
            });
    }

    return ytdlpDownloadPromise;
}

/**
 * Non-blocking startup warm-up so ffmpeg, ffprobe, and yt-dlp are ready before first command.
 */
async function warmupBinaries() {
    const ffmpeg = getFfmpegPath();
    const ffprobe = getFfprobePath();
    let ytdlp = 'unavailable';
    try {
        ytdlp = await ensureYtdlpPath();
    } catch (err) {
        console.warn(`⚠️ Failed to bootstrap yt-dlp on startup: ${err?.message || err}`);
    }
    console.log(`🛠️ Media binaries ready — yt-dlp: ${ytdlp} | ffmpeg: ${ffmpeg} | ffprobe: ${ffprobe}`);
}

module.exports = {
    getFfmpegPath,
    getFfprobePath,
    getFfmpegLocationForYtdlp,
    ensureYtdlpPath,
    warmupBinaries,
};
