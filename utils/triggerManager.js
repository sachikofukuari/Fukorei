const mongoose = require('mongoose');
const ManagedTrigger = require('../schema/triggerschema');

/**
 * Built-in triggers from cmdswithoutprfx, grouped under clean common names
 * so they can be toggled ON/OFF, deleted, or inspected uniformly.
 */
const BUILTIN_TRIGGERS = [
    // --- Special / Dynamic Triggers ---
    {
        name: 'timeout_me',
        phrases: ['khóa miệng thằng này cho mẹ'],
        response: '[timeout mentioned user 5m]',
        specialAction: 'timeout_me',
        ownerOnly: true,
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'con_gai',
        phrases: ['con gái', 'con gái ơi', 'con gái ui'],
        response: 'dạ',
        specialAction: 'con_gai',
        ownerOnly: true,
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'lock_channel',
        phrases: ['khóa kênh này hộ mẹ'],
        response: '[runs lock cmd]',
        specialAction: 'lock_channel',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'unlock_channel',
        phrases: ['mở kênh này hộ mẹ'],
        response: '[runs unlock cmd]',
        specialAction: 'unlock_channel',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'summarize_natural',
        phrases: ['ê bot tóm tắt ...'],
        response: '[ai chat summary]',
        specialAction: 'summarize_natural',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'ai_natural',
        phrases: ['ê bot <question>'],
        response: '[ask ai without prefix]',
        specialAction: 'ai_natural',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'luong_giac',
        phrases: ['djt me luong giac', 'dmlg', 'dm luong giac', 'đjt mẹ lượng giác', 'đm lượng giác'],
        response: '[runs luonggiac cmd]',
        specialAction: 'luong_giac',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'how_much_is',
        phrases: ['how much is ...'],
        response: '[runs math cmd]',
        specialAction: 'how_much_is',
        enabled: true,
        isBuiltin: true,
    },

    // --- Grouped Static / Multi-Phrase Triggers ---
    {
        name: 'tao_at',
        phrases: ['tao át', 'tao at', 'tao ce', 't at', 't át', 't ce'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659072/952923148326694973/taoat.mp4',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'nerd',
        phrases: ['nerd'],
        response: 'https://cdn.discordapp.com/attachments/1301914339262988392/1358662265997492334/20250301_230844.jpg',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'ghe_v_s',
        phrases: ['ge v s', 'ghe vay sao', 'ghe v sao'],
        response: '🪑👗⭐🤨',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'ge_v_dok',
        phrases: ['ge v dok'],
        response: '🪑👗🔴',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'qua_ghe_gom',
        phrases: ['qua ghe gom'],
        response: 'va day la pho lon ti lo!',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'folontilo',
        phrases: ['folontilo'],
        response:
            'Quá ghê gớm....🌚😳\nVà đây là Folontilô!😱😱\nFolontilô ui... 🥶🥶👿😳một tình huống múa phải nói là cực 👿gắt!!\n*music🤯\nThẹn thùng nhìn em quay gót đi mãi😞😞💔\nAnh đứng chết lặng trong mưa😭😭\nDù rằng bên😊😊 em đã có ai\nNhưng nơi đây anh 🤗🤗🥱vẫn còn chờ...',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'ur_mom',
        phrases: ['your mom', 'ur mom'],
        response: '<:yourmom:938793655781695498>',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'kappa',
        phrases: ['kappa'],
        response: '<:kappa:938793655991418921>',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'emotional_damage',
        phrases: ['emotional damage'],
        response: 'https://cdn.discordapp.com/attachments/939008225766948874/939008413382357122/Emotional_Damage.mp4',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'send_to_jesus',
        phrases: ['i will send you to jesus'],
        response: 'https://cdn.discordapp.com/attachments/939008225766948874/939018214451593246/2.mp4',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'song_yasuo',
        phrases: ['sóng bắt đầu từ gió'],
        response:
            'gió bắt đầu từ q\nkhi nào hasagi\nthì ta phải trăn trối\nnếu pha đó có lỗi\nphải tốc biến chạy ngay\nctrl 6 liền tay\nda xua thông thạo 7',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'sau_tet_di',
        phrases: ['sau tết t đi'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659076/941299164447383582/unknown.png',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'cappa',
        phrases: ['cappa', 'cappalul'],
        response: '<:cappalul:944215825601146930>',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'stop_meths',
        phrases: ['stop doing meths', 'djt me thg le'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659076/945941741347938314/unknown.png',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'unikey',
        phrases: ['dmm unikey', 'unikey', 'unikey đâu thằng lồn', 'unikey đâu thg loz'],
        response: 'https://www.unikey.org/',
        repeat: 3,
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'trong_truong_hop',
        phrases: ['trong trường hợp'],
        response:
            'Trong trường hợp page này bị điều tra bởi các cơ quan trực thuộc bộ công an (hoặc các tổ chức chính trị tương tự phục vụ cho nhà nước CHXHCNVN), tôi khẳng định mình không liên quan tới page hoặc những cá nhân khác trong page này. Tôi không rõ tại sao mình lại có mặt ở đây vào thời điểm này, có lẽ tài khoản của tôi đã được thêm bởi một bên thứ ba.',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'trong_truong_hop_naku',
        phrases: ['trong trường hợp naku'],
        response:
            'Trong trường hợp Group này bị điều tra bởi các cơ quan chức năng trực thuộc bộ công an (hoặc các tổ chức chính trị tương tự phục vụ cho nhà nước CHXHCNVN), tôi khẳng định mình không bán hay trồng cỏ Naku cho những cá nhân khác trong nhóm này bú. Có lẽ, cỏ Naku đã được cung cấp bởi một bên thứ ba.',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'trong_truong_hop_da',
        phrases: ['trong trường hợp đá'],
        response:
            'Trong trường hợp Group này bị điều tra bởi các cơ quan chức năng trực thuộc bộ công an (hoặc các tổ chức chính trị tương tự phục vụ cho nhà nước CHXHCNVN), tôi khẳng định mình không bán hay tàng trữ đá cho những cá nhân khác trong nhóm này bú. Có lẽ, số đá còn lại không được giấu ở đâu mà được cung cấp bởi một bên thứ ba.',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'ba_dum_tss',
        phrases: ['ba dum tss', 'badum tss', 'badumtss'],
        response: 'https://cdn.discordapp.com/attachments/902548040399880243/902548399373553704/Ba_Dum_Tss_Sound_Effect.mp4',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'amogus',
        phrases: ['amogus'],
        response: 'sus / ඞ',
        randomChoices: ['sus', 'ඞ'],
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'sadge',
        phrases: ['sadge'],
        response: '<:pepe_sadge:929713686615052298>',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'q1_ria',
        phrases: ['q1 rìa'],
        response:
            'W NỐI Q2E ÁC CHƯA KÌA Q3 CHỈ THẲNG ĐẦU ĐÁNH TAY NỘI TAI THIÊU ĐỐT SÔ LÔ CIUUUUUUUUUUU <:LETSFUCKINGGO:1016321956968136826><:LETSFUCKINGGO:1016321956968136826><:LETSFUCKINGGO:1016321956968136826>\nhttps://cdn.discordapp.com/attachments/606112569622659076/1047801793855361044/FB_IMG_1667714523403.jpg',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'phan_ung',
        phrases: ['phan ung cua t', 'phan ung cua tao', 'phan ung'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659076/1070369166449721344/323712471_1615327615591833_799687899885422790_n.mp4',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'where_boost',
        phrases: ['where boost'],
        response: 'Where boost (3 msgs)',
        messages: ['<@571911807749324810>', 'Where boost', '<:mikewhat:806372341629976586>'],
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'skill_issue',
        phrases: ['skill issue', 'skill issie'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659076/1074185233882157197/qa3rwsedrft.mp4',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'who_asked',
        phrases: ['okay but', 'who asked', 'hu át', 'hu at', 'ai hỏi', 'yea but', 'ok but'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659076/1098287065654894682/caption.png',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'women',
        phrases: ['wâu mừn', 'wau mừn', 'wau mun'],
        response: 'https://cdn.discordapp.com/attachments/606112569622659076/1102031700139184128/IMG_1646.mov',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'kokomi',
        phrases: ['did you know', 'did you know that', 'dyk'],
        response:
            'Did you know that in terms of sex, Kokomi is probably the most flexible unit you could go for? Not only is she Hydro, which would allow her to do all sorts of things with her saliva and your semen, but she is also a healer, which makes all sort of hardcore BDSM possible, because she can always heal herself. You can be as rough with her as you would like, and she can quickly recover both herself and you from fatigue so you can keep going for as long as possible. Not only that, but she is short and petite, so you can pick her up and do whatever you want with her. Kokomi is literally built for human dick. Also, for fun, you can have sex with her on top of water. Ungodly defense stat with high HP pool and healing means she can take cock all day, all shapes and sizes and still come back for more. ',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'xiangling',
        phrases: ['xl', 'xl agane', 'xl agane oppa', 'biết ông ai không'],
        response:
            'I cannot take it anymore. I am sick of Xiangling. I try to play Diluc. My Xiangling deals more damage. I try to play Yoimiya. My Xiangling deals more damage. I try to play Cyno. My Xiangling deals more damage. I do not even try to play Dehya. I want to play Klee. Her best team has Xiangling. I want to play Raiden, Childe - they both want Xiangling. She grabs me by the throat. I fish for her. I cook for her. I give her the Catch. She is not satisfied. I pull Engulfing Lightning. "I do not need this much er" She tells me. "Give me more field time." She grabs Bennett and forces him to throw himself off enemies. "You just need to funnel me more. I can deal more damage with Homa." I cannot pull for Homa, I do not have enough primogems. She grabs my credit card. It declines. "Guess this is the end." She grabs Gouba. She says "Gouba, get them." There is no hint of sadness in her eyes. Nothing but pure, no icd pyro application. What a cruel world.',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'hasagi',
        phrases: ['hasagi'],
        response: '<:mastery7:676440941325713467>',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'sex',
        phrases: ['sex'],
        response:
            'UUUUUUUUWWWWWWWWWWOOOOOOOOOOOOOOOOOOGAAAAAJHGASJDHGASJHGDSSSSSSSSSSSSSSSSEEEEEEEEEEEEEEEEEEEEEEEEEEEGGGGGGGGGGGGGGGGGGGGGGGSSSSSSSSSSSSSSSSSSS',
        enabled: true,
        isBuiltin: true,
    },
    {
        name: 'dam',
        phrases: ['đàm'],
        response: 'here lies an awesome sex dungeon waiting to be developed :D',
        enabled: false,
        isBuiltin: true,
    },
];

const BUILTIN_BY_NAME = new Map(BUILTIN_TRIGGERS.map(t => [t.name, t]));

// Map<triggerName, triggerObj>
const triggerMap = new Map();
// Map<phraseLower, triggerName> for O(1) static trigger matching
const phraseIndex = new Map();

/**
 * Normalizes a trigger group name into safe snake_case (max 40 chars).
 */
function normalizeTriggerName(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_\p{L}-]/gu, '')
        .slice(0, 40);
}

/**
 * Splits a comma/semicolon-separated string or array into unique normalized phrases.
 */
function parsePhrases(input) {
    const rawList = Array.isArray(input) ? input : String(input || '').split(/[,;\n]+/);
    const seen = new Set();
    const result = [];
    for (const item of rawList) {
        const clean = String(item || '').toLowerCase().trim();
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            result.push(clean);
        }
    }
    return result;
}

/**
 * Rebuilds the fast O(1) phrase lookup index from enabled non-special triggers.
 */
function rebuildPhraseIndex() {
    phraseIndex.clear();
    for (const trig of triggerMap.values()) {
        if (!trig.enabled || trig.specialAction) continue;
        for (const p of trig.phrases) {
            const norm = p.toLowerCase().trim();
            if (norm) phraseIndex.set(norm, trig.name);
        }
    }
}

/**
 * Populates triggerMap synchronously with built-in defaults on module load.
 */
function loadBuiltinDefaults() {
    triggerMap.clear();
    for (const b of BUILTIN_TRIGGERS) {
        triggerMap.set(b.name, {
            ...b,
            phrases: [...b.phrases],
        });
    }
    rebuildPhraseIndex();
}

loadBuiltinDefaults();

/**
 * Synchronizes triggerMap with MongoDB (overrides built-ins, honors tombstones, loads custom triggers).
 */
async function initTriggers() {
    loadBuiltinDefaults();

    if (mongoose.connection.readyState !== 1) {
        console.warn('⚠️ MongoDB not connected yet, running with built-in trigger defaults.');
        return;
    }

    try {
        const docs = await ManagedTrigger.find({});
        const seenNames = new Set(docs.map(d => normalizeTriggerName(d.name)).filter(Boolean));

        for (const doc of docs) {
            let name = normalizeTriggerName(doc.name);
            if (!name) continue;

            // Migrate legacy built-in 'timeout_bo' -> 'timeout_me' without creating ghost triggers
            if (name === 'timeout_bo' && doc.isBuiltin) {
                if (seenNames.has('timeout_me')) continue;
                name = 'timeout_me';
            }

            if (doc.deleted) {
                triggerMap.delete(name);
                continue;
            }

            const builtin = BUILTIN_BY_NAME.get(name);
            if (builtin) {
                const legacyReplacedPhrases =
                    (name === 'timeout_me' && doc.phrases?.length === 1 && doc.phrases[0] === 'khóa miệng thằng này cho bố') ||
                    (name === 'lock_channel' && doc.phrases?.length === 1 && doc.phrases[0] === 'khóa kênh này hộ bố') ||
                    (name === 'unlock_channel' && doc.phrases?.length === 1 && doc.phrases[0] === 'mở kênh này hộ bố');

                triggerMap.set(name, {
                    ...builtin,
                    phrases: (!legacyReplacedPhrases && doc.phrases && doc.phrases.length > 0) ? parsePhrases(doc.phrases) : [...builtin.phrases],
                    response: doc.response ? doc.response : builtin.response,
                    enabled: doc.enabled,
                    isBuiltin: true,
                    addedBy: doc.addedBy || 'system',
                });
            } else {
                triggerMap.set(name, {
                    name,
                    phrases: parsePhrases(doc.phrases),
                    response: doc.response || '',
                    enabled: doc.enabled !== false,
                    isBuiltin: false,
                    addedBy: doc.addedBy || 'owner',
                });
            }
        }
        rebuildPhraseIndex();
        console.log(`✅ Loaded ${triggerMap.size} trigger group(s) into cache.`);
    } catch (err) {
        console.error('❌ Failed to load triggers from MongoDB:', err.message);
    }
}

/**
 * Returns all active triggers sorted alphabetically (custom & special/static).
 */
function getAllTriggers() {
    return Array.from(triggerMap.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function getTriggerByName(name) {
    if (!name) return null;
    const norm = normalizeTriggerName(name);
    return triggerMap.get(norm) || null;
}

function isTriggerEnabled(name) {
    const trig = triggerMap.get(normalizeTriggerName(name));
    return Boolean(trig && trig.enabled);
}

/**
 * Finds the matching enabled static trigger for incoming message content.
 */
function findMatchingTrigger(lowerContent, cleanContent) {
    const tName = phraseIndex.get(lowerContent) || phraseIndex.get(cleanContent);
    if (!tName) return null;
    const trig = triggerMap.get(tName);
    if (!trig || !trig.enabled || trig.specialAction) return null;
    return trig;
}

/**
 * Backward-compatible helper returning static response text.
 */
function getTriggerResponse(content) {
    if (!content) return null;
    const lower = content.toLowerCase().trim();
    const clean = lower.replace(/^[\s.,!?:;~]+|[\s.,!?:;~]+$/g, '');
    const matched = findMatchingTrigger(lower, clean);
    if (!matched) return null;
    if (matched.randomChoices && matched.randomChoices.length) {
        return matched.randomChoices[Math.floor(Math.random() * matched.randomChoices.length)];
    }
    return matched.response || null;
}

/**
 * Sets enabled state for a trigger group in both cache and MongoDB.
 */
async function setTriggerEnabled(name, enabled) {
    const norm = normalizeTriggerName(name);
    const trig = triggerMap.get(norm);
    if (!trig) {
        return { success: false, error: `trigger \`${name}\` not found!` };
    }

    const boolVal = Boolean(enabled);
    trig.enabled = boolVal;
    rebuildPhraseIndex();

    if (mongoose.connection.readyState === 1) {
        await ManagedTrigger.findOneAndUpdate(
            { name: norm },
            {
                name: norm,
                phrases: trig.phrases,
                response: trig.response || '',
                enabled: boolVal,
                deleted: false,
                isBuiltin: Boolean(trig.isBuiltin),
                addedBy: trig.addedBy || 'owner',
            },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { success: true, trigger: trig };
}

/**
 * Toggles a trigger group ON <-> OFF.
 */
async function toggleTrigger(name) {
    const norm = normalizeTriggerName(name);
    const trig = triggerMap.get(norm);
    if (!trig) {
        return { success: false, error: `trigger \`${name}\` not found!` };
    }
    return setTriggerEnabled(norm, !trig.enabled);
}

/**
 * Adds or updates a grouped trigger (supporting multiple trigger phrases).
 */
async function addTrigger(name, phrasesInput, response, addedBy = 'owner') {
    const normName = normalizeTriggerName(name);
    if (!normName) {
        return { success: false, error: 'invalid trigger name!' };
    }

    const phrases = parsePhrases(phrasesInput);
    if (phrases.length === 0) {
        return { success: false, error: 'need at least 1 trigger phrase!' };
    }

    const cleanResponse = String(response || '').trim();
    if (!cleanResponse) {
        return { success: false, error: 'response cannot be empty!' };
    }

    const existing = triggerMap.get(normName);
    const isNew = !existing;
    const isBuiltin = existing ? Boolean(existing.isBuiltin) : false;

    const entry = {
        name: normName,
        phrases,
        response: cleanResponse,
        enabled: true,
        isBuiltin,
        addedBy,
        ...(existing?.specialAction ? { specialAction: existing.specialAction, ownerOnly: existing.ownerOnly } : {}),
    };

    triggerMap.set(normName, entry);
    rebuildPhraseIndex();

    if (mongoose.connection.readyState === 1) {
        await ManagedTrigger.findOneAndUpdate(
            { name: normName },
            {
                name: normName,
                phrases,
                response: cleanResponse,
                enabled: true,
                deleted: false,
                isBuiltin,
                addedBy,
            },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { success: true, trigger: entry, isNew };
}

/**
 * Deletes a trigger group by name (or by matching phrase).
 * Built-ins receive a deleted tombstone in MongoDB so they stay deleted after restart.
 */
async function deleteTrigger(nameOrPhrase) {
    const raw = String(nameOrPhrase || '').trim();
    const norm = normalizeTriggerName(raw);
    let target = triggerMap.get(norm);

    if (!target) {
        const phraseMatchName = phraseIndex.get(raw.toLowerCase());
        if (phraseMatchName) target = triggerMap.get(phraseMatchName);
    }

    if (!target) {
        // Fallback: scan disabled triggers' phrases too
        const lowerRaw = raw.toLowerCase();
        for (const trig of triggerMap.values()) {
            if (trig.phrases.includes(lowerRaw)) {
                target = trig;
                break;
            }
        }
    }

    if (!target) {
        return { success: false, error: `trigger \`${raw}\` not found!` };
    }

    const wasBuiltin = Boolean(target.isBuiltin || BUILTIN_BY_NAME.has(target.name));
    triggerMap.delete(target.name);
    rebuildPhraseIndex();

    if (mongoose.connection.readyState === 1) {
        if (wasBuiltin) {
            await ManagedTrigger.findOneAndUpdate(
                { name: target.name },
                {
                    name: target.name,
                    phrases: target.phrases,
                    response: target.response || '',
                    enabled: false,
                    deleted: true,
                    isBuiltin: true,
                    addedBy: target.addedBy || 'system',
                },
                { upsert: true, returnDocument: 'after' }
            );
        } else {
            await ManagedTrigger.deleteOne({ name: target.name });
        }
    }

    return { success: true, trigger: target };
}

module.exports = {
    BUILTIN_TRIGGERS,
    normalizeTriggerName,
    parsePhrases,
    initTriggers,
    getAllTriggers,
    getTriggerByName,
    isTriggerEnabled,
    findMatchingTrigger,
    getTriggerResponse,
    setTriggerEnabled,
    toggleTrigger,
    addTrigger,
    deleteTrigger,
};
