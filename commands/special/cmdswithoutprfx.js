const {
    getTriggerByName,
    isTriggerEnabled,
    findMatchingTrigger,
} = require('../../utils/triggerManager');
const { isOwner, isCommandDisabled } = require('../../utils/adminManager');
const { extractDurationFromText } = require('../../utils/timeParser');

module.exports = {
    name: 'cmdswithoutprfx',
    category: 'Special',
    description: 'all the commands without prefix',
    run: async (client, message, args, ms, afks) => {
        if (!message || !message.content) return;

        const lowerContent = message.content.toLowerCase().trim();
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
        if (isTriggerEnabled('timeout_bo') && lowerContent.startsWith("khóa miệng thằng này cho bố")) {
            if (!senderIsOwner) {
                return message.reply('chỉ bố tao mới được ra lệnh cho tao nhé thằng ngu!');
            }

            const targetUser = message.mentions?.members?.first();
            if (!targetUser) {
                return message.reply('nhớ ping thằng bố muốn mute =))');
            }

            try {
                await targetUser.timeout(ms('5m'), 'Theo lệnh của bố');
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
        if (isTriggerEnabled('lock_channel') && lowerContent.startsWith("khóa kênh này hộ bố")) {
            if (isCommandDisabled('lock')) return;
            const lockCmd = client.commands.get('lock');
            if (lockCmd) return lockCmd.run(client, message, args);
        }
        if (isTriggerEnabled('unlock_channel') && lowerContent.startsWith("mở kênh này hộ bố")) {
            if (isCommandDisabled('unlock')) return;
            const unlockCmd = client.commands.get('unlock');
            if (unlockCmd) return unlockCmd.run(client, message, args);
        }

        // 6. Special Trigger: Natural AI Chat Summarize (e.g. "ê bot tóm tắt chat", "ê bot tóm tắt 3 tiếng vừa rồi")
        if (isTriggerEnabled('summarize_natural')) {
            const mentionsBot = client.user && message.mentions?.users?.has(client.user.id);
            const addressesBot = /(?:^|[\s,])(?:(?:ê|e|này|nay|alo|hey|yo|ơi|oi)\s+)?(?:bot|fuko|lunakin)(?:[\s,!?.:]|$)/iu.test(lowerContent);
            const wantsSummary = /(?:tóm\s*tắt|tom\s*tat|tóm\s*gọn|tom\s*gon|tldr|tl;dr|summarize|summary)/iu.test(lowerContent);

            if ((mentionsBot || addressesBot) && wantsSummary) {
                if (isCommandDisabled('summarize')) {
                    return message.reply('command `summarize` is currently disabled.').catch(() => {});
                }

                const summarizeCmd = client.commands.get('summarize');
                if (summarizeCmd && typeof summarizeCmd.executeSummarize === 'function') {
                    const extracted = extractDurationFromText(lowerContent);
                    let messageCount = null;
                    if (!extracted) {
                        const countMatch = lowerContent.match(/(\d+)\s*(?:tin\s*nhắn|tin\s*nhan|tin|messages?|msgs?)(?![a-zA-Z\p{L}])/iu);
                        if (countMatch) {
                            messageCount = parseInt(countMatch[1], 10);
                        }
                    }

                    const targetUser = message.mentions?.users?.find(u => !client.user || u.id !== client.user.id) || null;

                    let focus = null;
                    const focusMatch = message.content.match(/(?:về|ve|xem)\s+(.+)$/iu);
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
