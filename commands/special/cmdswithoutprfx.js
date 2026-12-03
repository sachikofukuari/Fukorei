const { getTriggerResponse } = require('../../utils/triggerManager');
const { isCommandDisabled } = require('../../utils/adminManager');
const { extractDurationFromText } = require('../../utils/timeParser');

module.exports = {
    name: 'cmdswithoutprfx',
    category: 'Special',
    description: 'all the commands without prefix',
    run: async (client, message, args, ms, afks) => {
        if (!message || !message.content) return;

        const lowerContent = message.content.toLowerCase().trim();
        // Also strip common surrounding punctuation (e.g. "tao át!", "unikey?", "dmlg.")
        const cleanContent = lowerContent.replace(/^[\s.,!?:;~]+|[\s.,!?:;~]+$/g, '');
        const allowedId = [process.env.OWNER_ID || "732043268946133133", "732043268946133133"];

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

        // 3. Admin Voice / Timeout Command for Developer
        if (lowerContent.startsWith("khóa miệng thằng này cho bố")) {
            if (!allowedId.includes(message.author.id)) {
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

        // 4. "Con gái" response
        const congaioi = ["con gái", "con gái ơi", "con gái ui"];
        if (congaioi.includes(lowerContent) || congaioi.includes(cleanContent)) {
            if (allowedId.includes(message.author.id)) {
                return message.reply("dạ");
            }
        }

        // 5. Special lock/unlock alias without prefix
        if (lowerContent.startsWith("khóa kênh này hộ bố")) {
            const lockCmd = client.commands.get('lock');
            if (lockCmd) return lockCmd.run(client, message, args);
        }
        if (lowerContent.startsWith("mở kênh này hộ bố")) {
            const unlockCmd = client.commands.get('unlock');
            if (unlockCmd) return unlockCmd.run(client, message, args);
        }

        // 5.5. Natural AI Chat Summarize Trigger (e.g. "ê bot tóm tắt chat", "ê bot tóm tắt 3 tiếng vừa rồi")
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

        // 6. Dynamic Custom Trigger Check (Stored in MongoDB & Cache, manageable by Owner via /trigger)
        const customResponse = getTriggerResponse(lowerContent) || getTriggerResponse(cleanContent);
        if (customResponse) {
            return message.channel.send(customResponse);
        }

        // 7. Hardcoded Trigger Words & Copypastas
        const taoatce = ["tao át", "tao at", "tao ce", "t at", "t át", "t ce"];
        if (taoatce.includes(lowerContent) || taoatce.includes(cleanContent)) {
            return message.channel.send('https://cdn.discordapp.com/attachments/606112569622659072/952923148326694973/taoat.mp4');
        }

        const luonggiac = ["djt me luong giac", "dmlg", "dm luong giac", "đjt mẹ lượng giác", "đm lượng giác"];
        if (luonggiac.includes(lowerContent) || luonggiac.includes(cleanContent)) {
            const lgCmd = client.commands.get('luonggiac');
            if (lgCmd) return lgCmd.run(client, message, args);
        }

        if (lowerContent === 'nerd' || cleanContent === 'nerd') {
            return message.channel.send('https://cdn.discordapp.com/attachments/1301914339262988392/1358662265997492334/20250301_230844.jpg');
        }

        /* const ha = ["599952731351810048"];
        if (ha.includes(message.author.id)) {
            message.channel.send('<:sussssssssssss:1100427208348147853>').catch(() => {});
        } */

        const ghevs = ["ge v s", "ghe vay sao", "ghe v sao"];
        if (ghevs.includes(lowerContent) || ghevs.includes(cleanContent)) {
            return message.channel.send('🪑👗⭐🤨');
        }

        if (lowerContent === 'ge v dok' || cleanContent === 'ge v dok') {
            return message.channel.send("🪑👗🔴");
        }

        if (lowerContent === 'qua ghe gom' || cleanContent === 'qua ghe gom') {
            return message.channel.send('va day la pho lon ti lo!');
        }

        if (lowerContent === 'folontilo' || cleanContent === 'folontilo') {
            return message.channel.send(
                "Quá ghê gớm....🌚😳\nVà đây là Folontilô!😱😱\nFolontilô ui... 🥶🥶👿😳một tình huống múa phải nói là cực 👿gắt!!\n*music🤯\nThẹn thùng nhìn em quay gót đi mãi😞😞💔\nAnh đứng chết lặng trong mưa😭😭\nDù rằng bên😊😊 em đã có ai\nNhưng nơi đây anh 🤗🤗🥱vẫn còn chờ..."
            );
        }

        const urmom = ["your mom", "ur mom"];
        if (urmom.includes(lowerContent) || urmom.includes(cleanContent)) {
            return message.channel.send('<:yourmom:938793655781695498>');
        }

        if (lowerContent === 'kappa' || cleanContent === 'kappa') {
            return message.channel.send('<:kappa:938793655991418921>');
        }

        if (lowerContent === 'emotional damage' || cleanContent === 'emotional damage') {
            return message.channel.send("https://cdn.discordapp.com/attachments/939008225766948874/939008413382357122/Emotional_Damage.mp4");
        }

        if (lowerContent === 'i will send you to jesus' || cleanContent === 'i will send you to jesus') {
            return message.channel.send('https://cdn.discordapp.com/attachments/939008225766948874/939018214451593246/2.mp4');
        }

        if (lowerContent === 'sóng bắt đầu từ gió' || cleanContent === 'sóng bắt đầu từ gió') {
            return message.channel.send(
                'gió bắt đầu từ q\nkhi nào hasagi\nthì ta phải trăn trối\nnếu pha đó có lỗi\nphải tốc biến chạy ngay\nctrl 6 liền tay\nda xua thông thạo 7'
            );
        }

        if (lowerContent.startsWith("how much is")) {
            const mathArgs = args.slice(3);
            const mathCmd = client.commands.get('math');
            if (mathCmd) return mathCmd.run(client, message, mathArgs);
        }

        const sautettdi = ["sau tết t đi"];
        if (sautettdi.includes(lowerContent) || sautettdi.includes(cleanContent)) {
            return message.channel.send('https://cdn.discordapp.com/attachments/606112569622659076/941299164447383582/unknown.png');
        }

        const cappa = ["cappa", "cappalul"];
        if (cappa.includes(lowerContent) || cappa.includes(cleanContent)) {
            return message.channel.send('<:cappalul:944215825601146930>');
        }

        const dmthgle = ["stop doing meths", "djt me thg le"];
        if (dmthgle.includes(lowerContent) || dmthgle.includes(cleanContent)) {
            return message.channel.send('https://cdn.discordapp.com/attachments/606112569622659076/945941741347938314/unknown.png');
        }

        const unikey = ["dmm unikey", "unikey", "unikey đâu thằng lồn", "unikey đâu thg loz"];
        if (unikey.includes(lowerContent) || unikey.includes(cleanContent)) {
            for (let i = 0; i < 3; i++) {
                await message.channel.send("https://www.unikey.org/").catch(() => {});
            }
            return;
        }

        if (lowerContent === "trong trường hợp" || cleanContent === "trong trường hợp") {
            return message.channel.send('Trong trường hợp page này bị điều tra bởi các cơ quan trực thuộc bộ công an (hoặc các tổ chức chính trị tương tự phục vụ cho nhà nước CHXHCNVN), tôi khẳng định mình không liên quan tới page hoặc những cá nhân khác trong page này. Tôi không rõ tại sao mình lại có mặt ở đây vào thời điểm này, có lẽ tài khoản của tôi đã được thêm bởi một bên thứ ba.');
        }

        if (lowerContent === "trong trường hợp naku" || cleanContent === "trong trường hợp naku") {
            return message.channel.send('Trong trường hợp Group này bị điều tra bởi các cơ quan chức năng trực thuộc bộ công an (hoặc các tổ chức chính trị tương tự phục vụ cho nhà nước CHXHCNVN), tôi khẳng định mình không bán hay trồng cỏ Naku cho những cá nhân khác trong nhóm này bú. Có lẽ, cỏ Naku đã được cung cấp bởi một bên thứ ba.');
        }

        if (lowerContent === "trong trường hợp đá" || cleanContent === "trong trường hợp đá") {
            return message.channel.send('Trong trường hợp Group này bị điều tra bởi các cơ quan chức năng trực thuộc bộ công an (hoặc các tổ chức chính trị tương tự phục vụ cho nhà nước CHXHCNVN), tôi khẳng định mình không bán hay tàng trữ đá cho những cá nhân khác trong nhóm này bú. Có lẽ, số đá còn lại không được giấu ở đâu mà được cung cấp bởi một bên thứ ba.');
        }

        const badumtss = ["ba dum tss", "badum tss", "badumtss"];
        if (badumtss.includes(lowerContent) || badumtss.includes(cleanContent)) {
            return message.channel.send('https://cdn.discordapp.com/attachments/902548040399880243/902548399373553704/Ba_Dum_Tss_Sound_Effect.mp4');
        }

        if (lowerContent === "amogus" || cleanContent === "amogus") {
            const amogusChoices = ["sus", "ඞ"];
            return message.channel.send(amogusChoices[Math.floor(Math.random() * amogusChoices.length)]);
        }

        if (lowerContent === "sadge" || cleanContent === "sadge") {
            return message.channel.send('<:pepe_sadge:929713686615052298>');
        }

        if (lowerContent === "q1 rìa" || cleanContent === "q1 rìa") {
            return message.channel.send(
                'W NỐI Q2E ÁC CHƯA KÌA Q3 CHỈ THẲNG ĐẦU ĐÁNH TAY NỘI TAI THIÊU ĐỐT SÔ LÔ CIUUUUUUUUUUU <:LETSFUCKINGGO:1016321956968136826><:LETSFUCKINGGO:1016321956968136826><:LETSFUCKINGGO:1016321956968136826>\nhttps://cdn.discordapp.com/attachments/606112569622659076/1047801793855361044/FB_IMG_1667714523403.jpg'
            );
        }

        const phanung = ["phan ung cua t", "phan ung cua tao", "phan ung"];
        if (phanung.includes(lowerContent) || phanung.includes(cleanContent)) {
            return message.channel.send("https://cdn.discordapp.com/attachments/606112569622659076/1070369166449721344/323712471_1615327615591833_799687899885422790_n.mp4");
        }

        if (lowerContent === "where boost" || cleanContent === "where boost") {
            await message.channel.send(`<@571911807749324810>`).catch(() => {});
            await message.channel.send(`Where boost`).catch(() => {});
            return message.channel.send(`<:mikewhat:806372341629976586>`).catch(() => {});
        }

        const si = ["skill issue", "skill issie"];
        if (si.includes(lowerContent) || si.includes(cleanContent)) {
            return message.channel.send("https://cdn.discordapp.com/attachments/606112569622659076/1074185233882157197/qa3rwsedrft.mp4");
        }

        const huat = ["okay but", "who asked", "hu át", "hu at", "ai hỏi", "yea but", "ok but"];
        if (huat.includes(lowerContent) || huat.includes(cleanContent)) {
            return message.channel.send("https://cdn.discordapp.com/attachments/606112569622659076/1098287065654894682/caption.png");
        }

        const women = ["wâu mừn", "wau mừn", "wau mun"];
        if (women.includes(lowerContent) || women.includes(cleanContent)) {
            return message.channel.send("https://cdn.discordapp.com/attachments/606112569622659076/1102031700139184128/IMG_1646.mov");
        }

        const didyouknow = ["did you know", "did you know that", "dyk"];
        if (didyouknow.includes(lowerContent) || didyouknow.includes(cleanContent)) {
            return message.channel.send(
                "Did you know that in terms of sex, Kokomi is probably the most flexible unit you could go for? Not only is she Hydro, which would allow her to do all sorts of things with her saliva and your semen, but she is also a healer, which makes all sort of hardcore BDSM possible, because she can always heal herself. You can be as rough with her as you would like, and she can quickly recover both herself and you from fatigue so you can keep going for as long as possible. Not only that, but she is short and petite, so you can pick her up and do whatever you want with her. Kokomi is literally built for human dick. Also, for fun, you can have sex with her on top of water. Ungodly defense stat with high HP pool and healing means she can take cock all day, all shapes and sizes and still come back for more. <@840145281806368798>"
            );
        }

        const xl = ["xl", "xl agane", "xl agane oppa", "biết ông ai không"];
        if (xl.includes(lowerContent) || xl.includes(cleanContent)) {
            return message.channel.send(
                'I cannot take it anymore. I am sick of Xiangling. I try to play Diluc. My Xiangling deals more damage. I try to play Yoimiya. My Xiangling deals more damage. I try to play Cyno. My Xiangling deals more damage. I do not even try to play Dehya. I want to play Klee. Her best team has Xiangling. I want to play Raiden, Childe - they both want Xiangling. She grabs me by the throat. I fish for her. I cook for her. I give her the Catch. She is not satisfied. I pull Engulfing Lightning. "I do not need this much er" She tells me. "Give me more field time." She grabs Bennett and forces him to throw himself off enemies. "You just need to funnel me more. I can deal more damage with Homa." I cannot pull for Homa, I do not have enough primogems. She grabs my credit card. It declines. "Guess this is the end." She grabs Gouba. She says "Gouba, get them." There is no hint of sadness in her eyes. Nothing but pure, no icd pyro application. What a cruel world.'
            );
        }

        // 8. Convenient shortcuts for quick commands without prefix
        if (lowerContent === "hasagi" || cleanContent === "hasagi") {
            return message.channel.send('<:mastery7:676440941325713467>');
        }

        if (lowerContent === "sex" || cleanContent === "sex") {
            return message.channel.send('UUUUUUUUWWWWWWWWWWOOOOOOOOOOOOOOOOOOGAAAAAJHGASJDHGASJHGDSSSSSSSSSSSSSSSSEEEEEEEEEEEEEEEEEEEEEEEEEEEGGGGGGGGGGGGGGGGGGGGGGGSSSSSSSSSSSSSSSSSSS');
        }

        if (lowerContent === "đàm" || cleanContent === "đàm") {
            return message.channel.send('here lies an awesome sex dungeon waiting to be developed :D');
        }
    }
};
