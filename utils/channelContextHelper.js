const moment = require('moment');

const DEFAULT_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour max lookback
const DEFAULT_SILENCE_GAP_MS = 30 * 60 * 1000; // Break at >= 30m idle gap
const DEFAULT_MAX_MESSAGES = 40;
const DEFAULT_MAX_CHARS = 6000;
const DEFAULT_FETCH_LIMIT = 60;

/**
 * Selects active-session messages from newest-first Discord messages.
 * Stops at messages older than maxAgeMs or across a silence gap >= silenceGapMs.
 */
function selectActiveSessionMessages(
    messagesNewestFirst,
    {
        now = Date.now(),
        maxAgeMs = DEFAULT_MAX_AGE_MS,
        silenceGapMs = DEFAULT_SILENCE_GAP_MS,
        maxMessages = DEFAULT_MAX_MESSAGES,
        excludeMessageId = null,
        botUserId = null,
    } = {}
) {
    const rawList = Array.isArray(messagesNewestFirst)
        ? [...messagesNewestFirst]
        : (messagesNewestFirst?.values ? Array.from(messagesNewestFirst.values()) : []);

    rawList.sort((a, b) => Number(b?.createdTimestamp || 0) - Number(a?.createdTimestamp || 0));

    const kept = [];
    let referenceTimestamp = now;

    for (const msg of rawList) {
        if (!msg) continue;
        if (excludeMessageId && msg.id === excludeMessageId) continue;

        const ts = Number(msg.createdTimestamp || 0);
        if (!ts || now - ts > maxAgeMs) break;
        if (referenceTimestamp - ts >= silenceGapMs) break;

        // Track silence gaps even across empty/embed-only messages
        referenceTimestamp = ts;

        const text = String(msg.cleanContent || msg.content || '').replace(/\s+/g, ' ').trim();
        const hasAttachment = Boolean(msg.attachments && msg.attachments.size > 0);
        if (botUserId && msg.author?.id === botUserId && !text) continue;
        if (!text && !hasAttachment) continue;

        kept.push(msg);
        if (kept.length >= maxMessages) break;
    }

    return kept.reverse();
}

/**
 * Formats chronologically ordered messages into a compact chat log string.
 */
function formatChannelContextTranscript(orderedMessages, maxChars = DEFAULT_MAX_CHARS) {
    if (!Array.isArray(orderedMessages) || orderedMessages.length === 0) {
        return '';
    }

    const lines = [];
    for (const msg of orderedMessages) {
        const timeStr = moment(msg.createdTimestamp).format('HH:mm');
        const name = msg.member?.displayName || msg.author?.globalName || msg.author?.username || 'unknown';
        let text = String(msg.cleanContent || msg.content || '').replace(/\s+/g, ' ').trim();
        if (text.length > 220) {
            text = text.slice(0, 217) + '...';
        }

        const tags = [];
        if (msg.attachments?.size > 0) {
            const firstMime = String(Array.from(msg.attachments.values())[0]?.contentType || '');
            tags.push(firstMime.startsWith('image/') ? '[ảnh]' : '[tệp]');
        }

        const body = [text, ...tags].filter(Boolean).join(' ');
        if (!body) continue;

        lines.push(`[${timeStr}] ${name}: ${body}`);
    }

    let joined = lines.join('\n');
    if (joined.length <= maxChars) return joined;

    const trimmed = [];
    let total = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
        const len = lines[i].length + 1;
        if (trimmed.length > 0 && total + len > maxChars) break;
        trimmed.unshift(lines[i]);
        total += len;
    }
    return trimmed.join('\n');
}

/**
 * Safely fetches recent active-session context from a Discord text channel.
 */
async function fetchActiveChannelContext(
    channel,
    {
        excludeMessageId = null,
        botUserId = null,
        now = Date.now(),
        maxAgeMs = DEFAULT_MAX_AGE_MS,
        silenceGapMs = DEFAULT_SILENCE_GAP_MS,
        maxMessages = DEFAULT_MAX_MESSAGES,
        maxChars = DEFAULT_MAX_CHARS,
    } = {}
) {
    if (!channel || !channel.messages?.fetch) {
        return { transcript: '', count: 0, messages: [] };
    }

    try {
        const fetchOpts = { limit: DEFAULT_FETCH_LIMIT };
        if (excludeMessageId) fetchOpts.before = excludeMessageId;

        const batch = await channel.messages.fetch(fetchOpts);
        const ordered = selectActiveSessionMessages(batch, {
            now,
            maxAgeMs,
            silenceGapMs,
            maxMessages,
            excludeMessageId,
            botUserId,
        });
        const transcript = formatChannelContextTranscript(ordered, maxChars);

        return {
            transcript,
            count: ordered.length,
            messages: ordered,
        };
    } catch {
        return { transcript: '', count: 0, messages: [] };
    }
}

module.exports = {
    DEFAULT_MAX_AGE_MS,
    DEFAULT_SILENCE_GAP_MS,
    DEFAULT_MAX_MESSAGES,
    DEFAULT_MAX_CHARS,
    DEFAULT_FETCH_LIMIT,
    selectActiveSessionMessages,
    formatChannelContextTranscript,
    fetchActiveChannelContext,
};
