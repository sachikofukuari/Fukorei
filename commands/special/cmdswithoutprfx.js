const {
    getTriggerByName,
    isTriggerEnabled,
    findMatchingTrigger,
} = require('../../utils/triggerManager');
const { isOwner, isCommandDisabled } = require('../../utils/adminManager');
const { extractDurationFromText } = require('../../utils/timeParser');
const { extractDiscordImageCandidates } = require('../../utils/mediaHelper');
const { getThreadByMessageId } = require('../../utils/aiMemoryManager');

const LEADING_WAKE_RE = /^(?:(?:ê|e|này|nay|alo|hey|yo)\s+(?:bot|fuko|lunakin)(?:\s+(?:ơi|oi|à|a|nhé|nhe|nha))?)(?:[\s,!?.:~-]+|$)([\s\S]*)$/iu;
const LEADING_SUMMARIZE_RE = /^(?:(?:(?:hãy|hay|làm\s*ơn|lam\s*on|vào|vao|giúp|giup|hộ|ho|cho)(?:\s+(?:tao|tớ|to|mình|minh|em|anh|chị|bạn|t|m))?|đọc\s*(?:rồi|roi|và|va)?|doc\s*(?:roi|va)?)\s+)*(?:tóm\s*tắt|tom\s*tat|tóm\s*gọn|tom\s*gon|tldr|tl;dr|summarize|summary)(?:[\s,!?.:]|$)/iu;
const SUMMARY_KEYWORD_RE = /(?:tóm\s*tắt|tom\s*tat|tóm\s*gọn|tom\s*gon|tldr|tl;dr|summarize|summary)/iu;
const CHAT_OR_TIME_CUE_RE = /(?:chat|kênh|kenh|channel|tin\s*nhắn|tin\s*nhan|vừa\s*rồi|vua\s*roi|nãy\s*giờ|nay\s*gio|gần\s*đây|gan\s*day|tiếng|tieng|phút|phut|giờ|gio)/iu;
const TRIVIAL_LAUGH_OR_REACT_RE = /^(?:(?:ha)+h?|(?:he)+h?|(?:hi)+h?|(?:ja)+j?|k{2,}|l+o+l+|l+m+a+o+|l+m+f+a+o+|ok+|oke+|okay+|ừ+m?|uh+m?|ờ+|à+|ồ+|bruh|vcl|vl|vãi|vai|hay|nice|cool|real|chuẩn|chuan|gg|rip|wtf|wth|omg|ủa|ua|hả|ha|thôi|thoi|kệ|ke|cc|dm|đm)$/iu;

const BARE_WAKE_ONLY_RE = /^(?:(?:ê|e|này|nay|alo|hey|yo)\s+(?:bot|fuko|lunakin)(?:\s+(?:ơi|oi|à|a|nhé|nhe|nha))?)$/iu;

/**
 * Checks whether a reply is just a reaction/emoji/laugh/mention/punctuation so the bot won't spam AI on it.
 * @param {string} content
 * @param {boolean} [hasImages=false]
 * @returns {boolean}
 */
function isTrivialReactionMessage(content, hasImages = false) {
    if (hasImages) return false;
    const raw = String(content || '').trim();
    if (!raw) return true;

    const stripped = raw
        .replace(/<@!?\d+>/g, ' ')
        .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, ' ')
        .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
        .replace(/(?:^|\s)(?:[:;=8xX]-?[)D(PpOo3/\\*|vV]+|\^\^|\._\.|-_-|t_t|>_<|<3)(?=\s|$)/gi, ' ')
        .replace(/[\s.,!?;:~`"'()\[\]{}<>+\-_=*/\\|]+/g, ' ')
        .trim();

    if (!stripped) return true;
    if (BARE_WAKE_ONLY_RE.test(stripped)) return true;
    return TRIVIAL_LAUGH_OR_REACT_RE.test(stripped);
}

/**
 * Checks whether a Discord reply message should continue an existing AI conversation thread:
 * requires Reply ping ON (`mentions.users` includes bot), no third-party mentions, and non-trivial content.
 * @param {import('discord.js').Message} message
 * @param {string|null} botUserId
 * @param {boolean} [hasImages=false]
 * @returns {boolean}
 */
function shouldContinueAiReply(message, botUserId, hasImages = false) {
    if (!message || !botUserId || !message.reference?.messageId) return false;

    const mentionedUsers = message.mentions?.users;
    if (!mentionedUsers || !mentionedUsers.has(botUserId)) return false;

    for (const user of mentionedUsers.values()) {
        if (user?.id && user.id !== botUserId) {
            return false;
        }
    }

    if (isTrivialReactionMessage(message.content, hasImages)) {
        return false;
    }

    return true;
}

/**
 * Classifies natural wake messages ("ê bot ...", "@bot ...") strictly when they start at the beginning of the message.
 * Mid-sentence or trailing mentions never trigger either summarize or AI.
 * @param {string} content
 * @param {string|null} [botUserId]
 * @returns {{ route: 'summarize'|'ai', remainder?: string, prompt?: string }|null}
 */
function parseBotWakeMessage(content, botUserId = null) {
    const trimmed = String(content || '').trim();
    if (!trimmed) return null;

    let wakeMatch = null;
    if (botUserId) {
        const escapedId = String(botUserId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const leadingMentionRe = new RegExp(`^<@!?${escapedId}>(?:[\\s,!?.:~-]+|$)([\\s\\S]*)$`);
        wakeMatch = trimmed.match(leadingMentionRe);
    }

    if (!wakeMatch) {
        wakeMatch = trimmed.match(LEADING_WAKE_RE);
    }

    if (!wakeMatch) {
        return null;
    }

    const remainder = (wakeMatch[1] || '').replace(/^[\s,!?.:~-]+/, '').trim();
    if (!remainder) return null;

    if (
        LEADING_SUMMARIZE_RE.test(remainder) ||
        (SUMMARY_KEYWORD_RE.test(remainder) && CHAT_OR_TIME_CUE_RE.test(remainder))
    ) {
        return { route: 'summarize', remainder };
    }

    return { route: 'ai', prompt: remainder };
}

module.exports = {
    name: 'cmdswithoutprfx',
    category: 'Special',
    description: 'all the commands without prefix',
    parseBotWakeMessage,
    isTrivialReactionMessage,
    shouldContinueAiReply,
    run: async (client, message, args, ms, afks) => {
        if (!message || (!message.content && !(message.attachments?.size > 0))) return;

        const rawContent = message.content || '';
        const lowerContent = rawContent.toLowerCase().trim();
        // Strip common surrounding punctuation (e.g. "tao át!", "unikey?", "dmlg.")
        const cleanContent = lowerContent.replace(/^[\s.,!?:;~]+|[\s.,!?:;~]+$/g, '');
        const senderIsOwner = isOwner(message.author?.id);

        // 1. AFK: Check if the message sender was previously AFK
        if (afks) {
            try {
                let senderAfkData = await afks.findOne({
                    userId: message.author.id,
                    guildId: message.guild.id,
                });

                if (senderAfkData && senderAfkData.afk === true) {
                    const prevReason = senderAfkData.afkreason || 'no reason!';
                    message.reply(`oh, you're back, removed ur afk! you were previously afk for: ${prevReason}`).catch(() => {});

                    senderAfkData.afk = false;
                    senderAfkData.afkreason = null;
                    await senderAfkData.save();

                    if (message.author.id !== message.guild?.ownerId && message.member) {
                        const currentNick = message.member.displayName;
                        const cleanedNick = currentNick.replace(/^\[AFK\]\s*/i, '');
                        if (cleanedNick !== currentNick) {
                            await message.member.setNickname(cleanedNick).catch(() => {});
                        }
                    }
                }
            } catch (error) {
                console.error('AFK Sender check error:', error);
            }

            // 2. AFK: Check if any mentioned member is currently AFK
            const firstMention = message.mentions?.members?.first();
            if (firstMention && firstMention.user && !firstMention.user.bot) {
                try {
                    const mentionedAfkData = await afks.findOne({
                        userId: firstMention.id,
                        guildId: message.guild.id,
                    });

                    if (mentionedAfkData && mentionedAfkData.afk === true) {
                        message.reply(`${firstMention.displayName} is currently afk: ${mentionedAfkData.afkreason || 'no reason!'} `).catch(() => {});
                    }
                } catch (error) {
                    console.error('AFK Mention check error:', error);
                }
            }
        }

        // 3. Special Trigger: Owner Timeout Command
        if (isTriggerEnabled('timeout_me') && lowerContent.startsWith("khóa miệng thằng này cho mẹ")) {
            if (!senderIsOwner) {
                return message.reply('chỉ mẹ tao mới được ra lệnh cho tao nhé thằng ngu!');
            }

            const targetUser = message.mentions?.members?.first();
            if (!targetUser) {
                return message.reply('nhớ ping thằng mẹ muốn mute =))');
            }

            try {
                await targetUser.timeout(ms('5m'), 'Theo lệnh của mẹ');
                return message.reply(`con đã timeout ${targetUser} trong 5 phút ạ!`);
            } catch (err) {
                console.error('Timeout error:', err);
                return message.reply('Không thể timeout người này (có thể do quyền của họ cao hơn bot)!');
            }
        }

        // 4. Special Trigger: "Con gái" response (Owner only)
        const conGaiTrig = getTriggerByName('con_gai');
        if (conGaiTrig && conGaiTrig.enabled) {
            if (conGaiTrig.phrases.includes(lowerContent) || conGaiTrig.phrases.includes(cleanContent)) {
                if (senderIsOwner) {
                    return message.reply(conGaiTrig.response || "dạ");
                }
            }
        }

        // 5. Special Triggers: Lock / Unlock without prefix
        if (isTriggerEnabled('lock_channel') && lowerContent.startsWith("khóa kênh này hộ mẹ")) {
            if (isCommandDisabled('lock')) return;
            const lockCmd = client.commands.get('lock');
            if (lockCmd) return lockCmd.run(client, message, args);
        }
        if (isTriggerEnabled('unlock_channel') && lowerContent.startsWith("mở kênh này hộ mẹ")) {
            if (isCommandDisabled('unlock')) return;
            const unlockCmd = client.commands.get('unlock');
            if (unlockCmd) return unlockCmd.run(client, message, args);
        }

        // 6. Special Trigger: Natural Wake Routing ("ê bot tóm tắt ..." vs "ê bot <question>")
        const wakeIntent = parseBotWakeMessage(rawContent, client.user?.id);

        if (wakeIntent?.route === 'summarize') {
            if (!isTriggerEnabled('summarize_natural')) return;
            if (isCommandDisabled('summarize')) {
                return message.reply('command `summarize` is currently disabled.').catch(() => {});
            }

            const summarizeCmd = client.commands.get('summarize');
            if (summarizeCmd && typeof summarizeCmd.executeSummarize === 'function') {
                const targetText = wakeIntent.remainder || rawContent;
                const targetLower = targetText.toLowerCase();
                const extracted = extractDurationFromText(targetLower);
                let messageCount = null;
                if (!extracted) {
                    const countMatch = targetLower.match(/(\d+)\s*(?:tin\s*nhắn|tin\s*nhan|tin|messages?|msgs?)(?![a-zA-Z\p{L}])/iu);
                    if (countMatch) {
                        messageCount = parseInt(countMatch[1], 10);
                    }
                }

                const targetUser = message.mentions?.users?.find(u => !client.user || u.id !== client.user.id) || null;

                let focus = null;
                const focusMatch = targetText.match(/(?:về|ve|xem)\s+(.+)$/iu);
                if (focusMatch) {
                    const candidateFocus = focusMatch[1].replace(/[.,!?;:~]+$/g, '').trim();
                    if (
                        candidateFocus &&
                        !/^(?:vừa\s*rồi|vua\s*roi|gần\s*đây|gan\s*day|vừa\s*qua|vua\s*qua|trước\s*đó|truoc\s*do|chat|lại|lai|đi|di|nào|nao|với|voi)$/iu.test(candidateFocus)
                    ) {
                        focus = candidateFocus;
                    }
                }

                return summarizeCmd.executeSummarize(client, message, {
                    durationMs: extracted?.durationMs || null,
                    messageCount,
                    focus,
                    targetUser,
                    targetChannel: message.channel,
                    excludeMessageId: message.id,
                });
            }
        }

        if (wakeIntent?.route === 'ai') {
            if (!isTriggerEnabled('ai_natural')) return;
            if (isCommandDisabled('ai')) {
                return message.reply('command `ai` is currently disabled.').catch(() => {});
            }

            const aiCmd = client.commands.get('ai');
            if (aiCmd && typeof aiCmd.executeAi === 'function') {
                const imageCandidates = extractDiscordImageCandidates(message).imageCandidates;
                let thread = null;
                let replyContext = null;

                if (message.reference?.messageId) {
                    thread = await getThreadByMessageId(message.reference.messageId);
                    if (!thread) {
                        const refMsg = await message.fetchReference?.().catch(() => null);
                        if (refMsg) {
                            const refText = (refMsg.cleanContent || refMsg.content || '').trim();
                            if (refText) {
                                replyContext = {
                                    author: refMsg.member?.displayName || refMsg.author?.globalName || refMsg.author?.username || 'unknown',
                                    content: refText.slice(0, 600),
                                };
                            }
                            if (imageCandidates.length === 0) {
                                imageCandidates.push(...extractDiscordImageCandidates(refMsg).imageCandidates);
                            }
                        }
                    }
                }

                return aiCmd.executeAi(client, message, {
                    prompt: wakeIntent.prompt,
                    replyContext,
                    imageCandidates,
                    thread,
                    isFollowUp: Boolean(thread),
                });
            }
        }

        // 6b. Reply Continuity: Continue AI thread when user replies with @ ON to bot AI/summarize message
        if (!wakeIntent && message.reference?.messageId && client.user?.id) {
            const imageCandidates = extractDiscordImageCandidates(message).imageCandidates;
            if (shouldContinueAiReply(message, client.user.id, imageCandidates.length > 0)) {
                const thread = await getThreadByMessageId(message.reference.messageId);
                if (thread) {
                    if (!isTriggerEnabled('ai_natural') || isCommandDisabled('ai')) {
                        return;
                    }
                    const aiCmd = client.commands.get('ai');
                    if (aiCmd && typeof aiCmd.executeAi === 'function') {
                        return aiCmd.executeAi(client, message, {
                            prompt: rawContent.trim() || 'xem ảnh này đi',
                            imageCandidates,
                            thread,
                            isFollowUp: true,
                        });
                    }
                }
            }
        }

        // 7. Special Trigger: Luong Giac & Math shortcuts
        const lgTrig = getTriggerByName('luong_giac');
        if (lgTrig && lgTrig.enabled) {
            if (lgTrig.phrases.includes(lowerContent) || lgTrig.phrases.includes(cleanContent)) {
                if (isCommandDisabled('luonggiac')) return;
                const lgCmd = client.commands.get('luonggiac');
                if (lgCmd) return lgCmd.run(client, message, args);
            }
        }

        if (isTriggerEnabled('how_much_is') && lowerContent.startsWith("how much is")) {
            if (isCommandDisabled('math')) return;
            const mathArgs = args.slice(3);
            const mathCmd = client.commands.get('math');
            if (mathCmd) return mathCmd.run(client, message, mathArgs);
        }

        // 8. Unified Grouped Static & Custom Triggers (Manageable via /trigger)
        const matched = findMatchingTrigger(lowerContent, cleanContent);
        if (!matched) return;
        if (matched.ownerOnly && !senderIsOwner) return;

        if (matched.randomChoices && matched.randomChoices.length > 0) {
            const pick = matched.randomChoices[Math.floor(Math.random() * matched.randomChoices.length)];
            return message.channel.send(pick).catch(() => {});
        }

        if (matched.messages && matched.messages.length > 0) {
            for (const part of matched.messages) {
                await message.channel.send(part).catch(() => {});
            }
            return;
        }

        if (matched.repeat && matched.repeat > 1) {
            for (let i = 0; i < matched.repeat; i++) {
                await message.channel.send(matched.response).catch(() => {});
            }
            return;
        }

        if (matched.response) {
            return message.channel.send(matched.response).catch(() => {});
        }
    }
};
