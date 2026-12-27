const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const axios = require('axios');

const PROJECT_CACHE_DIR = path.resolve(__dirname, '../.cache/bin');
const PROJECT_TMP_DIR = path.resolve(__dirname, '../.cache/tmp');
const PROJECT_XDG_CACHE_DIR = path.resolve(__dirname, '../.cache/xdg');
const TMP_CACHE_DIR = path.join(os.tmpdir(), 'fukorei-bin');
const REPO_BIN_DIR = path.resolve(__dirname, '../bin');

const pathCheckCache = new Map();
const warnedEnvKeys = new Set();

let cachedAppTempRoot = null;
let cachedXdgCacheDir = null;
let cachedFfmpegPath = null;
let cachedFfprobePath = null;
let cachedYtdlpRunner = null;
let ytdlpResolvePromise = null;

function isMuslLinux() {
    if (process.platform !== 'linux') return false;
    try {
        const report = process.report?.getReport?.();
        return !report?.header?.glibcVersionRuntime;
    } catch {
        return false;
    }
}

function getPlatformTag() {
    const libc = process.platform === 'linux' ? (isMuslLinux() ? 'musl' : 'glibc') : '';
    return `${process.platform}/${process.arch}${libc ? ` ${libc}` : ''}`;
}

function warnOnce(key, message) {
    if (warnedEnvKeys.has(key)) return;
    warnedEnvKeys.add(key);
    console.warn(message);
}

function isExecutable(cmd, args = ['--version']) {
    if (!cmd || typeof cmd !== 'string') return false;
    const argList = Array.isArray(args) ? args : [args];
    try {
        const res = spawnSync(cmd, argList, {
            shell: false,
            timeout: 15000,
            stdio: 'ignore',
            windowsHide: true,
            env: getChildProcessEnv(),
        });
        return !res.error && res.status === 0;
    } catch {
        return false;
    }
}

function isExecutableCached(cmd, flag = '--version') {
    const key = `${cmd}:${flag}`;
    if (pathCheckCache.has(key)) return pathCheckCache.get(key);
    const ok = isExecutable(cmd, [flag]);
    pathCheckCache.set(key, ok);
    return ok;
}

function ensureExecutable(filePath) {
    if (!filePath || process.platform === 'win32') return;
    try {
        fs.chmodSync(filePath, 0o755);
    } catch {}
}

function resolveStaticPackage(loader, flag = '-version') {
    try {
        const p = loader();
        if (typeof p === 'string' && p.length > 0 && fs.existsSync(p)) {
            ensureExecutable(p);
            if (isExecutable(p, [flag])) {
                return p;
            }
        }
    } catch {}
    return null;
}

function isWritableDir(dirPath) {
    try {
        fs.mkdirSync(dirPath, { recursive: true });
        const probe = path.join(dirPath, `.write-probe-${process.pid}-${Date.now()}`);
        fs.writeFileSync(probe, 'ok');
        fs.rmSync(probe, { force: true });
        return true;
    } catch {
        return false;
    }
}

function getAppTempRoot() {
    const envDir = process.env.BOT_TMP_DIR?.trim();
    if (envDir && isWritableDir(envDir)) {
        return envDir;
    }

    if (cachedAppTempRoot) {
        try {
            fs.mkdirSync(cachedAppTempRoot, { recursive: true });
        } catch {}
        return cachedAppTempRoot;
    }

    if (isWritableDir(PROJECT_TMP_DIR)) {
        cachedAppTempRoot = PROJECT_TMP_DIR;
        return cachedAppTempRoot;
    }

    return os.tmpdir();
}

function getChildProcessEnv() {
    const tmpRoot = getAppTempRoot();
    if (cachedXdgCacheDir === null) {
        cachedXdgCacheDir = isWritableDir(PROJECT_XDG_CACHE_DIR) ? PROJECT_XDG_CACHE_DIR : '';
    }
    const xdgCache = cachedXdgCacheDir || tmpRoot;
    if (cachedXdgCacheDir) {
        try {
            fs.mkdirSync(cachedXdgCacheDir, { recursive: true });
        } catch {}
    }
    return {
        ...process.env,
        TMPDIR: tmpRoot,
        TEMP: tmpRoot,
        TMP: tmpRoot,
        XDG_CACHE_HOME: xdgCache,
    };
}

function cleanupStaleTemp(maxAgeMs = 0) {
    let removed = 0;
    try {
        const tmpRoot = getAppTempRoot();
        const isSystemTmp = path.resolve(tmpRoot) === path.resolve(os.tmpdir());
        const pattern = isSystemTmp
            ? /^fukorei-(dl|aud|play|clip|tts)-/
            : /^(fukorei-(dl|aud|play|clip|tts)-|_MEI)/;

        if (!fs.existsSync(tmpRoot)) {
            return { removed: 0 };
        }

        const now = Date.now();
        const entries = fs.readdirSync(tmpRoot);
        for (const name of entries) {
            if (!pattern.test(name)) continue;
            const entryPath = path.join(tmpRoot, name);
            try {
                const stat = fs.lstatSync(entryPath);
                if (maxAgeMs <= 0 || now - stat.mtimeMs >= maxAgeMs) {
                    fs.rmSync(entryPath, { recursive: true, force: true });
                    removed += 1;
                }
            } catch {}
        }
    } catch {}
    return { removed };
}

function getWritableBinDirs() {
    const dirs = [];
    if (isWritableDir(PROJECT_CACHE_DIR)) dirs.push(PROJECT_CACHE_DIR);
    if (isWritableDir(TMP_CACHE_DIR)) dirs.push(TMP_CACHE_DIR);
    return dirs.length > 0 ? dirs : [PROJECT_CACHE_DIR];
}

function getWritableBinDir() {
    return getWritableBinDirs()[0];
}

/**
 * Resolve ffmpeg binary path: validated FFMPEG_PATH env -> system PATH -> ffmpeg-static -> 'ffmpeg'.
 */
function getFfmpegPath() {
    const envVal = process.env.FFMPEG_PATH?.trim();
    if (envVal) {
        if (isExecutable(envVal, ['-version'])) {
            return envVal;
        }
        warnOnce(
            `FFMPEG_PATH:${envVal}`,
            `⚠️ FFMPEG_PATH="${envVal}" is not executable on ${getPlatformTag()}; falling back automatically.`
        );
    }

    if (cachedFfmpegPath && (cachedFfmpegPath === 'ffmpeg' ? isExecutableCached('ffmpeg', '-version') : fs.existsSync(cachedFfmpegPath))) {
        return cachedFfmpegPath;
    }

    if (isExecutableCached('ffmpeg', '-version')) {
        cachedFfmpegPath = 'ffmpeg';
        return cachedFfmpegPath;
    }

    const staticBin = resolveStaticPackage(() => require('ffmpeg-static'), '-version');
    if (staticBin) {
        cachedFfmpegPath = staticBin;
        return cachedFfmpegPath;
    }

    return 'ffmpeg';
}

/**
 * Resolve ffprobe binary path: validated FFPROBE_PATH env -> system PATH -> ffprobe-static -> 'ffprobe'.
 */
function getFfprobePath() {
    const envVal = process.env.FFPROBE_PATH?.trim();
    if (envVal) {
        if (isExecutable(envVal, ['-version'])) {
            return envVal;
        }
        warnOnce(
            `FFPROBE_PATH:${envVal}`,
            `⚠️ FFPROBE_PATH="${envVal}" is not executable on ${getPlatformTag()}; falling back automatically.`
        );
    }

    if (cachedFfprobePath && (cachedFfprobePath === 'ffprobe' ? isExecutableCached('ffprobe', '-version') : fs.existsSync(cachedFfprobePath))) {
        return cachedFfprobePath;
    }

    if (isExecutableCached('ffprobe', '-version')) {
        cachedFfprobePath = 'ffprobe';
        return cachedFfprobePath;
    }

    const staticBin = resolveStaticPackage(() => require('ffprobe-static').path, '-version');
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
        if (fs.existsSync(linkPath) || (() => { try { return fs.lstatSync(linkPath).isSymbolicLink(); } catch { return false; } })()) {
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

    if (ffmpegBin === 'ffmpeg' && ffprobeBin === 'ffprobe') {
        const absFfmpeg = resolveAbsoluteExecutable('ffmpeg');
        const absFfprobe = resolveAbsoluteExecutable('ffprobe');
        if (absFfmpeg && absFfprobe && path.dirname(absFfmpeg) === path.dirname(absFfprobe)) {
            return path.dirname(absFfmpeg);
        }
    }

    const absFfmpeg = resolveAbsoluteExecutable(ffmpegBin);
    const absFfprobe = resolveAbsoluteExecutable(ffprobeBin);

    const dir = getWritableBinDir();
    fs.mkdirSync(dir, { recursive: true });
    const ext = process.platform === 'win32' ? '.exe' : '';
    if (absFfmpeg) {
        ensureSymlinkOrCopy(absFfmpeg, path.join(dir, `ffmpeg${ext}`));
    }
    if (absFfprobe) {
        ensureSymlinkOrCopy(absFfprobe, path.join(dir, `ffprobe${ext}`));
    }
    return dir;
}

function getYtdlpCandidates() {
    if (process.platform === 'win32') {
        return ['yt-dlp.exe'];
    }
    if (process.platform === 'darwin') {
        return ['yt-dlp_macos', 'yt-dlp'];
    }
    if (process.platform === 'linux') {
        const musl = isMuslLinux();
        if (process.arch === 'arm64') {
            return musl
                ? ['yt-dlp_musllinux_aarch64', 'yt-dlp_linux_aarch64', 'yt-dlp']
                : ['yt-dlp_linux_aarch64', 'yt-dlp_musllinux_aarch64', 'yt-dlp'];
        }
        return musl
            ? ['yt-dlp_musllinux', 'yt-dlp_linux', 'yt-dlp']
            : ['yt-dlp_linux', 'yt-dlp_musllinux', 'yt-dlp'];
    }
    return ['yt-dlp'];
}

function isNonEmptyFile(filePath) {
    try {
        const stat = fs.statSync(filePath);
        return stat.isFile() && stat.size > 100 * 1024;
    } catch {
        return false;
    }
}

function probeYtdlpCandidate(filePath, assetName) {
    if (!isNonEmptyFile(filePath)) return null;
    ensureExecutable(filePath);

    if (isExecutable(filePath, ['--version'])) {
        return { command: filePath, prefixArgs: [], label: filePath };
    }

    // Pure Python zipapp fallback (requires python3/python on host)
    if (assetName === 'yt-dlp') {
        for (const py of ['python3', 'python']) {
            if (isExecutable(py, [filePath, '--version'])) {
                return { command: py, prefixArgs: [filePath], label: `${py} ${filePath}` };
            }
        }
    }

    return null;
}

async function downloadYtdlpAsset(assetName, destPath) {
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

async function resolveYtdlpRunner() {
    // 1. Check validated YTDLP_PATH env override
    const envVal = process.env.YTDLP_PATH?.trim();
    if (envVal) {
        if (isExecutable(envVal, ['--version'])) {
            return { command: envVal, prefixArgs: [], label: envVal };
        }
        warnOnce(
            `YTDLP_PATH:${envVal}`,
            `⚠️ YTDLP_PATH="${envVal}" is not executable on ${getPlatformTag()}; falling back automatically.`
        );
    }

    // 2. Cached valid runner
    if (cachedYtdlpRunner) {
        const target = cachedYtdlpRunner.prefixArgs[0] || cachedYtdlpRunner.command;
        if (cachedYtdlpRunner.command === 'yt-dlp' || fs.existsSync(target)) {
            return cachedYtdlpRunner;
        }
        cachedYtdlpRunner = null;
    }

    // 3. System yt-dlp in PATH
    if (isExecutable('yt-dlp', ['--version'])) {
        cachedYtdlpRunner = { command: 'yt-dlp', prefixArgs: [], label: 'yt-dlp' };
        return cachedYtdlpRunner;
    }

    const candidates = getYtdlpCandidates();

    // 4. Existing binaries in repo bin/, .cache/bin/, or os.tmpdir()/fukorei-bin/
    const searchDirs = [REPO_BIN_DIR, PROJECT_CACHE_DIR, TMP_CACHE_DIR];
    for (const dir of searchDirs) {
        for (const asset of candidates) {
            const candidatePath = path.join(dir, asset);
            const runner = probeYtdlpCandidate(candidatePath, asset);
            if (runner) {
                cachedYtdlpRunner = runner;
                return runner;
            }
        }
    }

    // 5. Download official standalone release binary (tries candidates + writable dirs)
    const writableDirs = getWritableBinDirs();
    const errors = [];

    for (const asset of candidates) {
        for (const dir of writableDirs) {
            const destPath = path.join(dir, asset);
            try {
                await downloadYtdlpAsset(asset, destPath);
                const runner = probeYtdlpCandidate(destPath, asset);
                if (runner) {
                    cachedYtdlpRunner = runner;
                    console.log(`✅ Bootstrapped yt-dlp (${asset}) on ${getPlatformTag()} -> ${runner.label}`);
                    return runner;
                }
                errors.push(`${asset} downloaded to ${dir} but failed --version exec check`);
                try {
                    fs.rmSync(destPath, { force: true });
                } catch {}
            } catch (err) {
                errors.push(`${asset} (${dir}): ${err?.message || err}`);
                try {
                    fs.rmSync(destPath, { force: true });
                } catch {}
                // If network/HTTP error on this asset, don't retry same asset in another dir
                if (err?.isAxiosError || err?.response) {
                    break;
                }
            }
        }
    }

    throw new Error(
        `[yt-dlp-resolver v2 | ${getPlatformTag()}] unable to obtain working yt-dlp: ${errors.join('; ')}`
    );
}

/**
 * Resolve a verified runnable yt-dlp command descriptor: { command, prefixArgs, label }.
 */
async function ensureYtdlpCommand() {
    if (cachedYtdlpRunner) {
        const envVal = process.env.YTDLP_PATH?.trim();
        if (!envVal || cachedYtdlpRunner.command === envVal) {
            const target = cachedYtdlpRunner.prefixArgs[0] || cachedYtdlpRunner.command;
            if (cachedYtdlpRunner.command === 'yt-dlp' || fs.existsSync(target)) {
                return cachedYtdlpRunner;
            }
            cachedYtdlpRunner = null;
        }
    }

    if (!ytdlpResolvePromise) {
        ytdlpResolvePromise = resolveYtdlpRunner().finally(() => {
            ytdlpResolvePromise = null;
        });
    }
    return ytdlpResolvePromise;
}

/**
 * Backwards-compatible helper returning the executable command string.
 */
async function ensureYtdlpPath() {
    const runner = await ensureYtdlpCommand();
    return runner.command;
}

/**
 * Non-blocking startup / postinstall warm-up so yt-dlp, ffmpeg, and ffprobe are ready.
 */
async function warmupBinaries() {
    const swept = cleanupStaleTemp(0);
    const ffmpeg = getFfmpegPath();
    const ffprobe = getFfprobePath();
    let ytdlpLabel = 'unavailable';
    try {
        const runner = await ensureYtdlpCommand();
        ytdlpLabel = runner.label;
    } catch (err) {
        console.warn(`⚠️ Failed to bootstrap yt-dlp: ${err?.message || err}`);
    }
    let cookiesStatus = 'none';
    try {
        const { getCookiesStatus } = require('./ytdlpHelper');
        cookiesStatus = getCookiesStatus();
    } catch {}
    const cleanedNote = swept.removed > 0 ? ` (cleaned ${swept.removed} stale temp)` : '';
    console.log(
        `🛠️ Media binaries ready [${getPlatformTag()}] — yt-dlp: ${ytdlpLabel} | ffmpeg: ${ffmpeg} | ffprobe: ${ffprobe} | cookies: ${cookiesStatus} | tmp: ${getAppTempRoot()}${cleanedNote}`
    );
    return { ytdlp: ytdlpLabel, ffmpeg, ffprobe, cookiesStatus };
}

module.exports = {
    getAppTempRoot,
    getChildProcessEnv,
    cleanupStaleTemp,
    getFfmpegPath,
    getFfprobePath,
    getFfmpegLocationForYtdlp,
    ensureYtdlpCommand,
    ensureYtdlpPath,
    warmupBinaries,
    getPlatformTag,
};
