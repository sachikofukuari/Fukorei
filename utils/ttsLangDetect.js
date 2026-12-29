const MAX_TTS_CHARS = 4000;

const VI_DIACRITIC_REGEX = /[ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i;
const EN_CHAR_REGEX = /[fwzj]/i;
const EN_SUFFIX_REGEX = /(tion|sion|ment|ness|able|ible|ous|ful|less|ing|ght)$/i;

// Unaccented Vietnamese words & common chat slang (excluding high-collision EN words like a, i, on, no, to, so, in, me, it, can, an, do, may)
const VI_UNACCENTED_WORDS = new Set([
    'khong', 'ko', 'dc', 'duoc', 'roi', 'qua', 'vay', 'nha', 'nhe', 'nguoi',
    'minh', 'ban', 'tao', 'anh', 'em', 'chi', 'cai', 'nay', 'kia', 'sao',
    'the', 'nhung', 'ma', 'thi', 'cung', 'rat', 'lam', 'chua', 'dang', 'se',
    'da', 'bi', 'cho', 'voi', 'cua', 'trong', 'ngoai', 'tren', 'duoi', 'gio',
    'hom', 'mai', 'di', 've', 'den', 'ra', 'vao', 'len', 'xuong', 'noi',
    'nghe', 'xem', 'biet', 'hieu', 'thich', 'yeu', 'vui', 'buon', 'met', 'ngu',
    'uong', 'choi', 'hoc', 'viec', 'tien', 'troi', 'oi', 'vcl', 'vl', 'dm',
    'uk', 'uh', 'ua', 'ha', 'ne', 'nua', 'luon', 'thoi', 'ke', 'tui',
    'mn', 'ae', 'dep', 'xau', 'nhanh', 'cham', 'dung', 'sai', 'tot', 'moi',
    'het', 'xong', 'chac', 'kieu', 'truoc', 'sau', 'ngay', 'dem', 'sang', 'trua',
    'chieu', 'toi', 'vi', 'nen', 'neu', 'hay', 'hoac', 'va', 'la', 'co',
    'k', 'cx', 'vs', 'trc', 'zay', 'ak', 'ngta', 'phai', 'muon', 'them',
    'cang', 'vua', 'nhat', 'hon', 'bang', 'tu', 'nhieu', 'bao', 'nao', 'dau',
    'gi', 'ai', 'de', 'kho', 'xin', 'chao', 'cam', 'loi', 'tuy', 'nhu',
    'thang', 'con', 'ba', 'bo', 'ong', 'chu', 'du', 'chay', 'ngoi', 'nhin',
    'thay', 'quen', 'nho', 'cuoi', 'khoc', 'ho', 'm', 't', 'ng', 'khum',
    'hk', 'j', 'z', 'vai', 'chut', 'xiu', 'biet', 'luon', 'hen', 'nhi',
    'nho', 'oi', 'nhe', 'nha', 'di', 'thui', 'roi', 'roi', 'qua', 'troi',
]);

// Note: 'the' is in both EN ('the') and VI ('thế'). Remove 'the' from VI_UNACCENTED_WORDS so English 'the' isn't mis-scored as VI.
VI_UNACCENTED_WORDS.delete('the');
// 'hay' is also common in VI ('hay quá' / 'hoặc'), keep in VI. 'con' is common in VI.

const NEUTRAL_LOANWORDS = new Set([
    'ok', 'okay', 'lol', 'lmao', 'wtf', 'bruh', 'bro', 'dude', 'man', 'guys',
    'gg', 'nice', 'cool', 'wait', 'check', 'test', 'fix', 'bug', 'lag', 'ping',
    'bot', 'vc', 'voice', 'audio', 'video', 'music', 'game', 'play', 'skip', 'stop',
    'server', 'discord', 'hi', 'hey', 'hello', 'bye', 'sorry', 'thanks', 'thank',
    'yes', 'yeah', 'yep', 'nope', 'no', 'good', 'great', 'real', 'chill', 'ready',
    'done', 'help', 'start', 'join', 'leave', 'code', 'rank', 'carry', 'feed', 'mid',
    'top', 'sp', 'ad', 'jg', 'mute', 'ban', 'kick', 'spam', 'clip', 'download',
    'link', 'file',
]);

const EN_WORDS = new Set([
    'the', 'be', 'to', 'of', 'and', 'a', 'in', 'that', 'have', 'it',
    'for', 'not', 'on', 'with', 'he', 'as', 'you', 'do', 'at', 'this',
    'but', 'his', 'by', 'from', 'they', 'we', 'say', 'her', 'she', 'or',
    'an', 'will', 'my', 'one', 'all', 'would', 'there', 'their', 'what', 'so',
    'up', 'out', 'if', 'about', 'who', 'get', 'which', 'go', 'me', 'when',
    'make', 'can', 'like', 'time', 'just', 'him', 'know', 'take', 'into',
    'year', 'your', 'some', 'could', 'them', 'see', 'other', 'than', 'then',
    'now', 'look', 'only', 'come', 'its', 'over', 'think', 'also', 'back', 'after',
    'use', 'two', 'how', 'our', 'work', 'first', 'well', 'way', 'even', 'new',
    'want', 'because', 'any', 'these', 'give', 'day', 'most', 'us', 'please',
    'awesome', 'really', 'very', 'much', 'more', 'less', 'here', 'where',
    'why', 'today', 'tomorrow', 'yesterday', 'morning', 'night', 'right',
    'left', 'maybe', 'sure', 'actually', 'literally', 'basically',
    'honestly', 'though', 'still', 'already', 'never', 'always', 'again', 'something', 'nothing', 'everything',
    'everyone', 'someone', 'anyone', 'people', 'friend', 'friends', 'need', 'should', 'must', 'might',
    'dont', 'cant', 'wont', 'im', 'youre', 'hes', 'shes', 'theyre', 'ive', 'weve',
    'thats', 'whats', 'lets', 'is', 'are', 'was', 'were', 'been', 'being', 'has',
    'had', 'did', 'does', 'am',
    'may', 'too', 'got', 'going', 'doing', 'trying', 'working', 'playing', 'watching', 'listening',
]);

for (const word of NEUTRAL_LOANWORDS) {
    EN_WORDS.delete(word);
}

/**
 * Sanitize Discord message text for TTS playback.
 * Resolves mentions, strips code blocks/URLs/custom emojis/markdown, and truncates cleanly.
 * @param {string} rawText
 * @param {import('discord.js').Message} [message]
 * @returns {string}
 */
function sanitizeTtsText(rawText, message = null) {
    if (!rawText || typeof rawText !== 'string') return '';

    let text = rawText;

    // 1. Remove fenced code blocks first
    text = text.replace(/```[\s\S]*?```/g, ' ');

    // 2. Resolve user mentions <@123> / <@!123>
    text = text.replace(/<@!?(\d+)>/g, (_, id) => {
        const member =
            message?.mentions?.members?.get?.(id) ||
            message?.guild?.members?.cache?.get?.(id);
        if (member) {
            return member.displayName || member.user?.username || 'someone';
        }
        const user = message?.mentions?.users?.get?.(id);
        if (user) {
            return user.globalName || user.username || 'someone';
        }
        return 'someone';
    });

    // 3. Resolve channel mentions <#123>
    text = text.replace(/<#(\d+)>/g, (_, id) => {
        const channel = message?.guild?.channels?.cache?.get?.(id);
        return channel?.name || 'channel';
    });

    // 4. Resolve role mentions <@&123>
    text = text.replace(/<@&(\d+)>/g, (_, id) => {
        const role = message?.guild?.roles?.cache?.get?.(id);
        return role?.name || 'role';
    });

    // 5. Remove inline URLs
    text = text.replace(/https?:\/\/\S+/gi, ' ');

    // 6. Remove custom Discord emojis <:name:id> or <a:name:id>
    text = text.replace(/<a?:\w+:\d+>/g, ' ');

    // 7. Strip Discord timestamps, subtext markers, and Unicode pictographic emojis
    text = text.replace(/<t:\d+(?::[tTdDfFR])?>/g, ' ');
    text = text.replace(/^\s*-#\s+/gm, '');
    text = text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ');

    // 8. Strip markdown formatting symbols (*, _, ~, `, ||, leading > quote markers)
    text = text.replace(/^\s*>+\s?/gm, '');
    text = text.replace(/\|\|/g, '');
    text = text.replace(/[*_~`]/g, '');

    // 9. Preserve paragraph/line breaks as gentle sentence pauses, then collapse whitespace and trim
    text = text
        .replace(/\r\n?/g, '\n')
        .replace(/([^\s.!?…,;:\-–—])\s*\n+\s*/g, '$1. ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!text || !/[\p{L}\p{N}]/u.test(text)) return '';

    // 10. Truncate cleanly at a word boundary to MAX_TTS_CHARS
    if (text.length > MAX_TTS_CHARS) {
        const slice = text.slice(0, MAX_TTS_CHARS);
        const lastSpace = slice.lastIndexOf(' ');
        if (lastSpace > Math.floor(MAX_TTS_CHARS * 0.6)) {
            text = slice.slice(0, lastSpace).trim();
        } else {
            text = slice.trim();
        }
    }

    return text;
}

/**
 * Detect whether a text string is Vietnamese ('vi') or English ('en') with confidence scoring.
 * @param {string} text
 * @returns {{ lang: 'vi' | 'en', confidence: 'high' | 'low', viScore: number, enScore: number }}
 */
function detectLanguageDetailed(text) {
    if (!text || typeof text !== 'string') {
        return { lang: 'vi', confidence: 'low', viScore: 0, enScore: 0 };
    }

    const words = text.match(/\p{L}+/gu);
    if (!words || words.length === 0) {
        return { lang: 'vi', confidence: 'low', viScore: 0, enScore: 0 };
    }

    let viScore = 0;
    let enScore = 0;
    let viDiacriticCount = 0;
    let viWordCount = 0;
    let enStrongCount = 0;

    for (const rawWord of words) {
        if (VI_DIACRITIC_REGEX.test(rawWord)) {
            viScore += 3.0;
            viDiacriticCount += 1;
            continue;
        }

        const lower = rawWord.toLowerCase();
        const isVi = VI_UNACCENTED_WORDS.has(lower);
        const isNeutral = NEUTRAL_LOANWORDS.has(lower);
        const isEn = !isNeutral && EN_WORDS.has(lower);

        if (isVi) {
            viScore += 1.5;
            viWordCount += 1;
        }
        if (isEn) {
            enScore += 1.3;
            enStrongCount += 1;
        } else if (isNeutral) {
            enScore += 0.35;
        }

        if (!isVi && !isNeutral) {
            if (EN_CHAR_REGEX.test(lower)) {
                enScore += 0.8;
            }
            if (lower.length >= 4 && EN_SUFFIX_REGEX.test(lower)) {
                enScore += 0.8;
                if (lower.length >= 5) {
                    enStrongCount += 1;
                }
            }
        }
    }

    if (viDiacriticCount > 0) {
        if (enStrongCount >= 4 && enScore >= viScore * 2.5) {
            return { lang: 'en', confidence: 'high', viScore, enScore };
        }
        return { lang: 'vi', confidence: 'high', viScore, enScore };
    }

    if (viScore >= 1.5 && viScore >= enScore) {
        return { lang: 'vi', confidence: 'high', viScore, enScore };
    }

    if (
        enScore > viScore &&
        (enStrongCount >= 2 || (enStrongCount >= 1 && words.length >= 3 && viScore === 0))
    ) {
        return { lang: 'en', confidence: 'high', viScore, enScore };
    }

    return { lang: 'vi', confidence: 'low', viScore, enScore };
}

/**
 * Detect whether a text string is Vietnamese ('vi') or English ('en').
 * Ties default to 'vi'.
 * @param {string} text
 * @returns {'vi' | 'en'}
 */
function detectLanguage(text) {
    return detectLanguageDetailed(text).lang;
}

module.exports = {
    sanitizeTtsText,
    detectLanguage,
    detectLanguageDetailed,
    MAX_TTS_CHARS,
};
