const MAX_TTS_CHARS = 350;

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

const EN_WORDS = new Set([
    'the', 'be', 'to', 'of', 'and', 'a', 'in', 'that', 'have', 'it',
    'for', 'not', 'on', 'with', 'he', 'as', 'you', 'do', 'at', 'this',
    'but', 'his', 'by', 'from', 'they', 'we', 'say', 'her', 'she', 'or',
    'an', 'will', 'my', 'one', 'all', 'would', 'there', 'their', 'what', 'so',
    'up', 'out', 'if', 'about', 'who', 'get', 'which', 'go', 'me', 'when',
    'make', 'can', 'like', 'time', 'no', 'just', 'him', 'know', 'take', 'into',
    'year', 'your', 'good', 'some', 'could', 'them', 'see', 'other', 'than', 'then',
    'now', 'look', 'only', 'come', 'its', 'over', 'think', 'also', 'back', 'after',
    'use', 'two', 'how', 'our', 'work', 'first', 'well', 'way', 'even', 'new',
    'want', 'because', 'any', 'these', 'give', 'day', 'most', 'us', 'hello', 'hey',
    'hi', 'bro', 'dude', 'man', 'guys', 'please', 'thanks', 'thank', 'sorry', 'check',
    'play', 'stop', 'skip', 'start', 'join', 'leave', 'help', 'voice', 'audio', 'video',
    'music', 'game', 'server', 'discord', 'bot', 'fix', 'bug', 'code', 'test', 'nice',
    'cool', 'awesome', 'great', 'really', 'very', 'much', 'more', 'less', 'here', 'where',
    'why', 'today', 'tomorrow', 'yesterday', 'morning', 'night', 'wait', 'ready', 'done', 'right',
    'left', 'yes', 'yeah', 'yep', 'nope', 'maybe', 'sure', 'actually', 'literally', 'basically',
    'honestly', 'though', 'still', 'already', 'never', 'always', 'again', 'something', 'nothing', 'everything',
    'everyone', 'someone', 'anyone', 'people', 'friend', 'friends', 'need', 'should', 'must', 'might',
    'dont', 'cant', 'wont', 'im', 'youre', 'hes', 'shes', 'theyre', 'ive', 'weve',
    'thats', 'whats', 'lets', 'is', 'are', 'was', 'were', 'been', 'being', 'has',
    'had', 'did', 'does', 'am', 'wtf', 'lmao', 'lol', 'bruh', 'ok', 'okay',
    'may', 'too', 'got', 'going', 'doing', 'trying', 'working', 'playing', 'watching', 'listening',
]);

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

    // 9. Collapse whitespace and trim
    text = text.replace(/\s+/g, ' ').trim();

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
 * Detect whether a text string is Vietnamese ('vi') or English ('en').
 * Ties default to 'vi'.
 * @param {string} text
 * @returns {'vi' | 'en'}
 */
function detectLanguage(text) {
    if (!text || typeof text !== 'string') return 'vi';

    const words = text.match(/\p{L}+/gu);
    if (!words || words.length === 0) return 'vi';

    let viScore = 0;
    let enScore = 0;

    for (const rawWord of words) {
        if (VI_DIACRITIC_REGEX.test(rawWord)) {
            viScore += 2.5;
            continue;
        }

        const lower = rawWord.toLowerCase();
        const isVi = VI_UNACCENTED_WORDS.has(lower);
        const isEn = EN_WORDS.has(lower);

        if (isVi) {
            viScore += 1.5;
        }
        if (isEn) {
            enScore += 1.2;
        }

        if (!isVi) {
            if (EN_CHAR_REGEX.test(lower)) {
                enScore += 0.8;
            }
            if (lower.length >= 4 && EN_SUFFIX_REGEX.test(lower)) {
                enScore += 0.8;
            }
        }
    }

    return enScore > viScore ? 'en' : 'vi';
}

module.exports = {
    sanitizeTtsText,
    detectLanguage,
    MAX_TTS_CHARS,
};
