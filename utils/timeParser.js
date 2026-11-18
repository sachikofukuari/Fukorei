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

module.exports = {
    parseDuration,
    extractTimeAndReason,
};
