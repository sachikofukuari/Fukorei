const ms = require('ms');

/**
 * Multipliers for time units in milliseconds.
 */
const UNIT_MULTIPLIERS = {
    // Seconds
    s: 1000,
    sec: 1000,
    secs: 1000,
    second: 1000,
    seconds: 1000,
    // Minutes
    m: 60 * 1000,
    min: 60 * 1000,
    mins: 60 * 1000,
    minute: 60 * 1000,
    minutes: 60 * 1000,
    // Hours
    h: 60 * 60 * 1000,
    hr: 60 * 60 * 1000,
    hrs: 60 * 60 * 1000,
    hour: 60 * 60 * 1000,
    hours: 60 * 60 * 1000,
    // Days
    d: 24 * 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    days: 24 * 60 * 60 * 1000,
    // Weeks
    w: 7 * 24 * 60 * 60 * 1000,
    wk: 7 * 24 * 60 * 60 * 1000,
    wks: 7 * 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    weeks: 7 * 24 * 60 * 60 * 1000,
    // Years
    y: 365 * 24 * 60 * 60 * 1000,
    yr: 365 * 24 * 60 * 60 * 1000,
    yrs: 365 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
    years: 365 * 24 * 60 * 60 * 1000,
};

/**
 * Parses single or compound duration strings like:
 * '1h30m', '1h 30m', '1d2h30m10s', '10m', '2 hours 30 mins', '1.5h'
 * @param {string} str
 * @returns {number|null} Duration in milliseconds or null if invalid
 */
function parseDuration(str) {
    if (!str || typeof str !== 'string') return null;
    const clean = str.trim();
    if (!clean) return null;

    // Must have at least one unit letter (e.g. s, m, h, d, w, y)
    if (!/[a-zA-Z]/.test(clean)) return null;

    // Check if the entire string consists only of number-unit pairs, spaces, commas, and 'and'
    const stripped = clean
        .replace(/(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g, '')
        .replace(/[\s,]+/g, '')
        .replace(/\band\b/gi, '');

    if (stripped.length > 0) {
        // Fallback to ms library only if it has a unit
        try {
            const fallback = ms(clean);
            if (typeof fallback === 'number' && !isNaN(fallback) && fallback >= 1000) {
                return fallback;
            }
        } catch {}
        return null;
    }

    const regex = /(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g;
    let match;
    let totalMs = 0;
    let matchCount = 0;

    while ((match = regex.exec(clean)) !== null) {
        const val = parseFloat(match[1]);
        const unit = match[2].toLowerCase();
        const multiplier = UNIT_MULTIPLIERS[unit];
        if (!multiplier) return null;
        totalMs += val * multiplier;
        matchCount++;
    }

    if (matchCount === 0 || totalMs <= 0 || isNaN(totalMs)) {
        try {
            const fallback = ms(clean);
            if (typeof fallback === 'number' && !isNaN(fallback) && fallback >= 1000) {
                return fallback;
            }
        } catch {}
        return null;
    }

    return totalMs;
}

/**
 * Extracts time and reason from message arguments array.
 * Correctly identifies multi-token compound times such as ['1h', '30m', 'do', 'homework']
 * or single-token compound times such as ['1h30m', 'do', 'homework'].
 * @param {string[]} args
 * @returns {{ timeStr: string|null, duration: number|null, reason: string|null }}
 */
function extractTimeAndReason(args) {
    if (!args || !args.length) {
        return { timeStr: null, duration: null, reason: null };
    }

    let bestIndex = -1;
    let bestDuration = null;
    let bestTimeStr = null;

    for (let i = 1; i <= args.length; i++) {
        const candidate = args.slice(0, i).join(' ');
        const dur = parseDuration(candidate);
        if (dur !== null) {
            bestIndex = i;
            bestDuration = dur;
            bestTimeStr = candidate;
        } else if (bestIndex !== -1) {
            // Once a valid duration was found, stop as soon as extra tokens break validity
            break;
        }
    }

    if (bestIndex === -1) {
        return {
            timeStr: args[0] || null,
            duration: null,
            reason: args.slice(1).join(' ') || null,
        };
    }

    const reason = args.slice(bestIndex).join(' ');
    return {
        timeStr: bestTimeStr,
        duration: bestDuration,
        reason: reason || null,
    };
}

/**
 * Multipliers for English + Vietnamese natural duration units (in milliseconds).
 */
const VN_UNIT_MULTIPLIERS = {
    // Seconds
    s: 1000,
    sec: 1000,
    secs: 1000,
    second: 1000,
    seconds: 1000,
    'giây': 1000,
    giay: 1000,
    // Minutes
    m: 60 * 1000,
    p: 60 * 1000,
    ph: 60 * 1000,
    min: 60 * 1000,
    mins: 60 * 1000,
    minute: 60 * 1000,
    minutes: 60 * 1000,
    'phút': 60 * 1000,
    phut: 60 * 1000,
    // Hours
    h: 60 * 60 * 1000,
    g: 60 * 60 * 1000,
    hr: 60 * 60 * 1000,
    hrs: 60 * 60 * 1000,
    hour: 60 * 60 * 1000,
    hours: 60 * 60 * 1000,
    'giờ': 60 * 60 * 1000,
    gio: 60 * 60 * 1000,
    'tiếng': 60 * 60 * 1000,
    tieng: 60 * 60 * 1000,
    // Days
    d: 24 * 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    days: 24 * 60 * 60 * 1000,
    'ngày': 24 * 60 * 60 * 1000,
    ngay: 24 * 60 * 60 * 1000,
    // Weeks
    w: 7 * 24 * 60 * 60 * 1000,
    wk: 7 * 24 * 60 * 60 * 1000,
    wks: 7 * 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    weeks: 7 * 24 * 60 * 60 * 1000,
    'tuần': 7 * 24 * 60 * 60 * 1000,
    tuan: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Extracts a duration expression embedded inside natural Vietnamese/English text.
 * Supports: "3 tiếng", "1 tiếng 30 phút", "1h30m", "1 tiếng rưỡi", "nửa tiếng", "1,5 tiếng", "2 ngày".
 * @param {string} text
 * @returns {{ durationMs: number, matchedText: string }|null}
 */
function extractDurationFromText(text) {
    if (!text || typeof text !== 'string') return null;
    const input = text.trim();
    if (!input) return null;

    // 1. "<number> tiếng/giờ rưỡi" (e.g., "1 tiếng rưỡi", "2h rưỡi")
    const halfMoreRegex = /(?<![0-9\p{L}])(\d+)\s*(?:tiếng|tieng|giờ|gio|h)\s*(?:rưỡi|ruoi)(?![0-9\p{L}])/iu;
    const halfMoreMatch = input.match(halfMoreRegex);
    if (halfMoreMatch) {
        const hours = parseInt(halfMoreMatch[1], 10);
        if (!isNaN(hours) && hours >= 0) {
            return {
                durationMs: Math.round((hours + 0.5) * 60 * 60 * 1000),
                matchedText: halfMoreMatch[0].trim(),
            };
        }
    }

    // 2. "nửa tiếng" / "nửa giờ"
    const halfHourRegex = /(?<![0-9\p{L}])(?:nửa|nua)\s*(?:tiếng|tieng|giờ|gio)(?![0-9\p{L}])/iu;
    const halfHourMatch = input.match(halfHourRegex);
    if (halfHourMatch) {
        return {
            durationMs: 30 * 60 * 1000,
            matchedText: halfHourMatch[0].trim(),
        };
    }

    // 3. Compound or single number+unit tokens (e.g. "1 tiếng 30 phút", "1h30m", "1,5 tiếng", "30 phút")
    const compactOrSpacedRegex = /(?<![0-9\p{L}])(\d+(?:[.,]\d+)?)\s*([a-zA-Z\p{L}]+?)(?=(?:\d|$|[^\p{L}0-9]))/gu;

    const tokens = [];
    let m;
    while ((m = compactOrSpacedRegex.exec(input)) !== null) {
        const rawNum = m[1].replace(',', '.');
        const val = parseFloat(rawNum);
        const unit = m[2].toLowerCase();
        const multiplier = VN_UNIT_MULTIPLIERS[unit];

        // Reject if followed immediately by a non-separator alphanumeric char that wasn't start of next token
        const afterIndex = m.index + m[0].length;
        const nextChar = input[afterIndex];
        if (nextChar && /\p{L}/u.test(nextChar)) {
            continue;
        }
        // Reject things like "5v5" where unit "v" isn't valid anyway, or "1h30x" where next isn't a valid pair
        if (!multiplier || isNaN(val) || val <= 0) {
            continue;
        }

        tokens.push({
            start: m.index,
            end: afterIndex,
            raw: m[0],
            ms: val * multiplier,
        });
    }

    if (tokens.length === 0) return null;

    // Group consecutive valid tokens separated only by empty string, spaces, commas, or "và"/"va"/"and"
    const separatorAllowed = /^(?:[\s,]+(?:(?:và|va|and)[\s,]+)?|)$/i;
    let groupStart = tokens[0].start;
    let groupEnd = tokens[0].end;
    let totalMs = tokens[0].ms;

    for (let i = 1; i < tokens.length; i++) {
        const between = input.slice(groupEnd, tokens[i].start);
        if (separatorAllowed.test(between)) {
            groupEnd = tokens[i].end;
            totalMs += tokens[i].ms;
        } else {
            break;
        }
    }

    if (totalMs <= 0 || isNaN(totalMs)) return null;

    return {
        durationMs: Math.round(totalMs),
        matchedText: input.slice(groupStart, groupEnd).trim(),
    };
}

/**
 * Parses standalone single or compound English/Vietnamese duration string.
 * Only succeeds if the entire string is a valid duration (ignoring trailing punctuation).
 * @param {string} str
 * @returns {number|null}
 */
function parseNaturalDuration(str) {
    if (!str || typeof str !== 'string') return null;
    const clean = str.trim().replace(/[.,!?;:]+$/, '').trim();
    if (!clean) return null;

    const extracted = extractDurationFromText(clean);
    if (!extracted) return null;

    // Ensure the matched duration covers the whole string (ignoring whitespace/commas)
    const leftover = clean.replace(extracted.matchedText, '').replace(/[\s,]+/g, '');
    if (leftover.length > 0) return null;

    return extracted.durationMs;
}

/**
 * Formats milliseconds into concise Vietnamese duration text (e.g., "1 tiếng", "1 tiếng 30 phút").
 * @param {number} msVal
 * @returns {string}
 */
function formatDurationVi(msVal) {
    if (!msVal || msVal < 60 * 1000) {
        const secs = Math.max(1, Math.round((msVal || 0) / 1000));
        return `${secs} giây`;
    }

    const totalMinutes = Math.round(msVal / (60 * 1000));
    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
    const minutes = totalMinutes % 60;

    const parts = [];
    if (days > 0) parts.push(`${days} ngày`);
    if (hours > 0) parts.push(`${hours} tiếng`);
    if (minutes > 0) parts.push(`${minutes} phút`);

    return parts.join(' ') || '1 phút';
}

module.exports = {
    parseDuration,
    extractTimeAndReason,
    parseNaturalDuration,
    extractDurationFromText,
    formatDurationVi,
};
