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
let cachedPythonCmd = undefined;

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

function findCompatiblePython() {
    if (cachedPythonCmd !== undefined) return cachedPythonCmd;
    for (const py of ['python3', 'python']) {
        try {
            const res = spawnSync(
                py,
                ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'],
                {
                    shell: false,
                    timeout: 4000,
                    stdio: 'ignore',
                    windowsHide: true,
                }
            );
            if (!res.error && res.status === 0) {
                cachedPythonCmd = py;
                return cachedPythonCmd;
            }
        } catch {}
    }
    cachedPythonCmd = null;
    return null;
}

function extractZipWithYauzl(zipPath, destDir) {
    const yauzl = require('yauzl');
    const rootDir = path.resolve(destDir);

    return new Promise((resolve, reject) => {
        yauzl.open(zipPath, { lazyEntries: true }, (openErr, zipfile) => {
            if (openErr || !zipfile) {
                return reject(openErr || new Error('failed to open zip archive'));
            }

            let settled = false;
            const fail = (err) => {
                if (settled) return;
                settled = true;
                try {
                    zipfile.close();
                } catch {}
                reject(err);
            };
            const done = () => {
                if (settled) return;
                settled = true;
                resolve();
            };

            zipfile.on('error', fail);
            zipfile.on('end', done);

            zipfile.on('entry', (entry) => {
                if (settled) return;
                const name = entry.fileName || '';
                if (
                    name.includes('\0') ||
                    path.isAbsolute(name) ||
                    name.startsWith('/') ||
                    name.startsWith('\\') ||
                    /^[a-zA-Z]:/.test(name)
                ) {
                    return fail(new Error(`zip-slip path traversal detected: ${name}`));
                }

                const entryPath = path.resolve(rootDir, name);
                if (entryPath !== rootDir && !entryPath.startsWith(rootDir + path.sep)) {
                    return fail(new Error(`zip-slip path traversal detected: ${name}`));
                }

                const mode = (entry.externalFileAttributes >>> 16) & 0o177777;

                if (name.endsWith('/')) {
                    try {
                        fs.mkdirSync(entryPath, { recursive: true });
                    } catch (err) {
                        return fail(err);
                    }
                    zipfile.readEntry();
                    return;
                }

                if ((mode & 0o170000) === 0o120000) {
                    zipfile.openReadStream(entry, (streamErr, readStream) => {
                        if (streamErr || !readStream) {
                            return fail(streamErr || new Error('failed to read symlink entry'));
                        }
                        const chunks = [];
                        readStream.on('data', (c) => chunks.push(c));
                        readStream.on('error', fail);
                        readStream.on('end', () => {
                            if (settled) return;
                            try {
                                const linkTarget = Buffer.concat(chunks).toString('utf8');
                                if (linkTarget.includes('\0')) {
                                    return fail(new Error('unsafe symlink traversal in zip archive'));
                                }
                                const resolvedTarget = path.resolve(path.dirname(entryPath), linkTarget);
                                if (resolvedTarget !== rootDir && !resolvedTarget.startsWith(rootDir + path.sep)) {
                                    return fail(new Error('unsafe symlink traversal in zip archive'));
                                }
                                fs.mkdirSync(path.dirname(entryPath), { recursive: true });
                                try {
                                    fs.rmSync(entryPath, { recursive: true, force: true });
                                } catch {}
                                fs.symlinkSync(linkTarget, entryPath);
                                zipfile.readEntry();
                            } catch (err) {
                                fail(err);
                            }
                        });
                    });
                    return;
                }

                try {
                    fs.mkdirSync(path.dirname(entryPath), { recursive: true });
                } catch (err) {
                    return fail(err);
                }

                zipfile.openReadStream(entry, (streamErr, readStream) => {
                    if (streamErr || !readStream) {
                        return fail(streamErr || new Error('failed to read zip entry'));
                    }
                    const writeStream = fs.createWriteStream(entryPath);
                    readStream.on('error', fail);
                    writeStream.on('error', fail);
                    writeStream.on('finish', () => {
                        if (settled) return;
                        if (process.platform !== 'win32' && (mode & 0o111)) {
                            try {
                                fs.chmodSync(entryPath, mode & 0o777);
                            } catch {}
                        }
                        zipfile.readEntry();
                    });
                    readStream.pipe(writeStream);
                });
            });

            zipfile.readEntry();
        });
    });
}

async function extractZipArchive(zipPath, destDir) {
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });

    if (process.platform !== 'win32') {
        try {
            const res = spawnSync('unzip', ['-q', '-o', zipPath, '-d', destDir], {
                shell: false,
                timeout: 60000,
                stdio: 'ignore',
                windowsHide: true,
            });
            if (!res.error && res.status === 0) {
                return;
            }
        } catch {}
        // Clean up any partial extraction before falling back to yauzl
        fs.rmSync(destDir, { recursive: true, force: true });
        fs.mkdirSync(destDir, { recursive: true });
    }

    await extractZipWithYauzl(zipPath, destDir);
}

const ONEDIR_CANDIDATE_BASENAMES = [
    'yt-dlp_linux',
    'yt-dlp_linux_aarch64',
    'yt-dlp_musllinux',
    'yt-dlp_musllinux_aarch64',
    'yt-dlp_macos',
    'yt-dlp.exe',
    'yt-dlp',
];

function findExecutableInOnedir(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return null;
    const dirsToSearch = [dirPath];
    try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const ent of entries) {
            if (ent.isDirectory()) {
                dirsToSearch.push(path.join(dirPath, ent.name));
            }
        }
    } catch {
        return null;
    }

    for (const dir of dirsToSearch) {
        for (const base of ONEDIR_CANDIDATE_BASENAMES) {
            const candidate = path.join(dir, base);
            try {
                const stat = fs.statSync(candidate);
                if (!stat.isFile()) continue;
            } catch {
                continue;
            }
            ensureExecutable(candidate);
            if (isExecutable(candidate, ['--version'])) {
                return { command: candidate, prefixArgs: [], label: candidate };
            }
        }
    }
    return null;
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

function getYtdlpBootstrapPlan() {
    const plan = [];
    const hasZipapp = process.platform !== 'win32' && Boolean(findCompatiblePython());
    if (hasZipapp) {
        plan.push({ kind: 'zipapp', asset: 'yt-dlp' });
    }

    let onedirAssets = [];
    if (process.platform === 'win32') {
        onedirAssets = ['yt-dlp_win.zip'];
    } else if (process.platform === 'darwin') {
        onedirAssets = ['yt-dlp_macos.zip'];
    } else if (process.platform === 'linux') {
        const musl = isMuslLinux();
        if (process.arch === 'arm64') {
            onedirAssets = musl
                ? ['yt-dlp_musllinux_aarch64.zip', 'yt-dlp_linux_aarch64.zip']
                : ['yt-dlp_linux_aarch64.zip', 'yt-dlp_musllinux_aarch64.zip'];
        } else {
            onedirAssets = musl
                ? ['yt-dlp_musllinux.zip', 'yt-dlp_linux.zip']
                : ['yt-dlp_linux.zip', 'yt-dlp_musllinux.zip'];
        }
    }
    for (const asset of onedirAssets) {
        plan.push({ kind: 'onedir', asset });
    }

    for (const asset of getYtdlpCandidates()) {
        if (hasZipapp && asset === 'yt-dlp') continue;
        plan.push({ kind: 'onefile', asset });
    }

    return plan;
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

    const plan = getYtdlpBootstrapPlan();

    // 4. Existing fast cached artifacts (zipapp / onedir) in priority order.
    // Remember any old cached onefile ONLY as a fallback if bootstrapping zipapp/onedir fails (e.g. offline).
    const searchDirs = [REPO_BIN_DIR, PROJECT_CACHE_DIR, TMP_CACHE_DIR];
    let fallbackOnefile = null;
    for (const step of plan) {
        if (step.kind === 'onefile') continue;
        for (const dir of searchDirs) {
            let runner = null;
            if (step.kind === 'zipapp') {
                runner = probeYtdlpCandidate(path.join(dir, 'yt-dlp'), 'yt-dlp');
            } else if (step.kind === 'onedir') {
                const onedirName = `onedir-${step.asset.replace(/\.zip$/i, '')}`;
                runner = findExecutableInOnedir(path.join(dir, onedirName));
            }
            if (runner) {
                cachedYtdlpRunner = runner;
                return runner;
            }
        }
    }
    for (const step of plan) {
        if (step.kind !== 'onefile') continue;
        for (const dir of searchDirs) {
            const runner = probeYtdlpCandidate(path.join(dir, step.asset), step.asset);
            if (runner) {
                fallbackOnefile = runner;
                break;
            }
        }
        if (fallbackOnefile) break;
    }

    // 5. Download & bootstrap following getYtdlpBootstrapPlan() order into writable dirs
    // (skip onefile downloads if a working cached onefile already exists)
    const writableDirs = getWritableBinDirs();
    const errors = [];

    for (const step of plan) {
        const { kind, asset } = step;
        if (kind === 'onefile' && fallbackOnefile) {
            continue;
        }
        for (const dir of writableDirs) {
            if (kind === 'onedir') {
                const zipPath = path.join(dir, `${asset}.dl-${process.pid}`);
                const tmpExtractDir = path.join(dir, `onedir-tmp-${process.pid}`);
                const finalDir = path.join(dir, `onedir-${asset.replace(/\.zip$/i, '')}`);
                try {
                    await downloadYtdlpAsset(asset, zipPath);
                    await extractZipArchive(zipPath, tmpExtractDir);
                    fs.rmSync(finalDir, { recursive: true, force: true });
                    fs.renameSync(tmpExtractDir, finalDir);
                    const runner = findExecutableInOnedir(finalDir);
                    if (runner) {
                        cachedYtdlpRunner = runner;
                        console.log(`✅ Bootstrapped yt-dlp (${kind}:${asset}) on ${getPlatformTag()} -> ${runner.label}`);
                        return runner;
                    }
                    errors.push(`${asset} extracted to ${finalDir} but failed --version exec check`);
                    try {
                        fs.rmSync(finalDir, { recursive: true, force: true });
                    } catch {}
                } catch (err) {
                    errors.push(`${asset} (${dir}): ${err?.message || err}`);
                    if (err?.isAxiosError || err?.response) {
                        break;
                    }
                } finally {
                    try {
                        fs.rmSync(zipPath, { force: true });
                    } catch {}
                    try {
                        fs.rmSync(tmpExtractDir, { recursive: true, force: true });
                    } catch {}
                }
                continue;
            }

            const destPath = path.join(dir, asset);
            try {
                await downloadYtdlpAsset(asset, destPath);
                const runner = probeYtdlpCandidate(destPath, asset);
                if (runner) {
                    cachedYtdlpRunner = runner;
                    console.log(`✅ Bootstrapped yt-dlp (${kind}:${asset}) on ${getPlatformTag()} -> ${runner.label}`);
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

    if (fallbackOnefile) {
        console.warn(`⚠️ Using cached onefile yt-dlp fallback (${fallbackOnefile.label}): ${errors.join('; ')}`);
        cachedYtdlpRunner = fallbackOnefile;
        return fallbackOnefile;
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
    findCompatiblePython,
    extractZipArchive,
};
