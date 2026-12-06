const axios = require('axios');

const ALLOWED_IMAGE_HOSTS = new Set([
    'cdn.discordapp.com',
    'media.discordapp.net',
    'images-ext-1.discordapp.net',
    'images-ext-2.discordapp.net',
]);

const ALLOWED_MIME_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
]);

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 6000;

/**
 * Checks whether a URL uses HTTPS and points to an allowlisted Discord CDN host.
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isAllowedDiscordImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'https:' && ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
        return false;
    }
}

/**
 * Normalizes an HTTP Content-Type or filename extension to an allowlisted image MIME type.
 * @param {string|null|undefined} contentType
 * @param {string|null|undefined} filenameOrUrl
 * @returns {string|null}
 */
function normalizeImageMime(contentType, filenameOrUrl) {
    const raw = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (raw) {
        const mapped = raw === 'image/jpg' ? 'image/jpeg' : raw;
        return ALLOWED_MIME_TYPES.has(mapped) ? mapped : null;
    }

    const cleanTarget = String(filenameOrUrl || '').split('?')[0].split('#')[0].toLowerCase();
    if (cleanTarget.endsWith('.png')) return 'image/png';
    if (cleanTarget.endsWith('.jpg') || cleanTarget.endsWith('.jpeg')) return 'image/jpeg';
    if (cleanTarget.endsWith('.webp')) return 'image/webp';
    if (cleanTarget.endsWith('.gif')) return 'image/gif';
    return null;
}

/**
 * Verifies actual image file signature (magic bytes) to reject HTML/error payloads.
 * @param {Buffer} buf
 * @returns {string|null}
 */
function detectImageMimeFromMagicBytes(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
    ) {
        return 'image/png';
    }

    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }

    // GIF: 47 49 46 38 (GIF8)
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
        return 'image/gif';
    }

    // WEBP: RIFF....WEBP
    if (
        buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
        return 'image/webp';
    }

    return null;
}

/**
 * Extracts supported image candidates and non-image attachment metadata from a Discord message.
 * @param {import('discord.js').Message} msg
 * @param {number} [maxBytes=MAX_IMAGE_BYTES]
 */
function extractDiscordImageCandidates(msg, maxBytes = MAX_IMAGE_BYTES) {
    const imageCandidates = [];
    const nonImageFiles = [];
    let oversizedImageCount = 0;
    const seenUrls = new Set();

    const attachments = msg?.attachments?.values ? Array.from(msg.attachments.values()) : [];
    for (const att of attachments) {
        const mime = normalizeImageMime(att.contentType, att.name || att.url);
        if (!mime) {
            nonImageFiles.push(att.name || 'file');
            continue;
        }
        if (att.size && att.size > maxBytes) {
            oversizedImageCount++;
            continue;
        }

        const proxyAllowed = isAllowedDiscordImageUrl(att.proxyURL);
        const urlAllowed = isAllowedDiscordImageUrl(att.url);
        const primaryUrl = proxyAllowed ? att.proxyURL : (urlAllowed ? att.url : null);
        const fallbackUrl = proxyAllowed && urlAllowed && att.url !== att.proxyURL ? att.url : null;

        if (!primaryUrl || seenUrls.has(primaryUrl)) continue;
        seenUrls.add(primaryUrl);

        imageCandidates.push({
            url: primaryUrl,
            fallbackUrl,
            contentType: mime,
            filename: att.name || 'image',
            size: att.size || 0,
            source: 'attachment',
        });
    }

    const embeds = Array.isArray(msg?.embeds) ? msg.embeds : [];
    for (const embed of embeds) {
        const imgObj = embed?.image;
        if (!imgObj) continue;

        const proxyAllowed = isAllowedDiscordImageUrl(imgObj.proxyURL);
        const urlAllowed = isAllowedDiscordImageUrl(imgObj.url);
        const primaryUrl = proxyAllowed ? imgObj.proxyURL : (urlAllowed ? imgObj.url : null);
        const fallbackUrl = proxyAllowed && urlAllowed && imgObj.url !== imgObj.proxyURL ? imgObj.url : null;

        if (!primaryUrl || seenUrls.has(primaryUrl)) continue;
        const inferredMime = normalizeImageMime(null, primaryUrl) || normalizeImageMime(null, fallbackUrl) || 'image/png';
        seenUrls.add(primaryUrl);

        imageCandidates.push({
            url: primaryUrl,
            fallbackUrl,
            contentType: inferredMime,
            filename: 'embed-image',
            size: 0,
            source: 'embed',
        });
    }

    return {
        imageCandidates,
        nonImageFiles,
        oversizedImageCount,
    };
}

/**
 * Downloads and validates a single allowlisted Discord CDN image into memory.
 */
async function fetchFromUrl(url, maxBytes, timeoutMs) {
    const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: timeoutMs,
        maxContentLength: maxBytes,
        maxBodyLength: maxBytes,
        maxRedirects: 0,
        headers: { 'User-Agent': 'FukoreiDiscordBot/2.0' },
    });

    const buf = Buffer.from(res.data);
    if (buf.length === 0 || buf.length > maxBytes) {
        return null;
    }

    const headerMime = res.headers?.['content-type']
        ? normalizeImageMime(res.headers['content-type'], url)
        : null;
    const detectedMime = detectImageMimeFromMagicBytes(buf);
    if (!detectedMime || !ALLOWED_MIME_TYPES.has(detectedMime)) {
        return null;
    }
    if (res.headers?.['content-type'] && !headerMime) {
        // Reject explicit non-image HTTP Content-Type even if bytes happen to match
        return null;
    }

    return {
        base64: buf.toString('base64'),
        mimeType: detectedMime,
        bytes: buf.length,
    };
}

/**
 * Fetches a single Discord image candidate with optional fallback URL retry.
 */
async function fetchSingleDiscordImage(candidate, { maxBytes = MAX_IMAGE_BYTES, timeoutMs = IMAGE_FETCH_TIMEOUT_MS } = {}) {
    if (!candidate || !isAllowedDiscordImageUrl(candidate.url)) return null;

    try {
        const result = await fetchFromUrl(candidate.url, maxBytes, timeoutMs);
        if (result) return result;
    } catch {
        // Retry below if a valid fallbackUrl exists
    }

    if (
        candidate.fallbackUrl &&
        candidate.fallbackUrl !== candidate.url &&
        isAllowedDiscordImageUrl(candidate.fallbackUrl)
    ) {
        try {
            return await fetchFromUrl(candidate.fallbackUrl, maxBytes, timeoutMs);
        } catch {
            return null;
        }
    }

    return null;
}

/**
 * Fetches up to `maxCount` images concurrently while enforcing per-image and cumulative byte budgets.
 */
async function fetchDiscordImages(
    candidates,
    {
        maxCount = 8,
        maxBytesPerImage = MAX_IMAGE_BYTES,
        maxTotalBytes = MAX_TOTAL_IMAGE_BYTES,
        timeoutMs = IMAGE_FETCH_TIMEOUT_MS,
    } = {}
) {
    if (!Array.isArray(candidates) || candidates.length === 0) return [];

    const selected = candidates.length > maxCount ? candidates.slice(-maxCount) : candidates;
    const settled = await Promise.allSettled(
        selected.map(cand => fetchSingleDiscordImage(cand, { maxBytes: maxBytesPerImage, timeoutMs }))
    );

    const results = [];
    let totalBytes = 0;

    for (let i = 0; i < selected.length; i++) {
        const item = settled[i];
        if (item.status !== 'fulfilled' || !item.value) continue;

        const { base64, mimeType, bytes } = item.value;
        if (totalBytes + bytes > maxTotalBytes) continue;

        totalBytes += bytes;
        results.push({
            ...selected[i],
            base64,
            mimeType,
            bytes,
        });
    }

    return results;
}

module.exports = {
    ALLOWED_IMAGE_HOSTS,
    ALLOWED_MIME_TYPES,
    MAX_IMAGE_BYTES,
    MAX_TOTAL_IMAGE_BYTES,
    IMAGE_FETCH_TIMEOUT_MS,
    isAllowedDiscordImageUrl,
    normalizeImageMime,
    detectImageMimeFromMagicBytes,
    extractDiscordImageCandidates,
    fetchSingleDiscordImage,
    fetchDiscordImages,
};
