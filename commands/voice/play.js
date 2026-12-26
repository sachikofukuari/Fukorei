const path = require('path');
const { SlashCommandBuilder } = require('discord.js');
const {
    extractUrlFromText,
    extractUrlFromMessage,
    extractPlayableAttachment,
    downloadAudioForPlayback,
} = require('../../utils/ytdlpHelper');
const { enqueueItem } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

const PLAYABLE_EXTS = new Set([
    '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.opus', '.webm', '.mp4', '.mov', '.mkv',
]);

function isPlayableAttachment(att) {
    if (!att) return false;
    const ct = (att.contentType || '').toLowerCase();
    if (ct.startsWith('audio/') || ct.startsWith('video/')) return true;
    const ext = path.extname((att.name || '').toLowerCase());
    return Boolean(ext && PLAYABLE_EXTS.has(ext));
}

module.exports = {
    name: 'play',
    aliases: ['p'],
    category: 'Voice',
    description: 'play audio from a URL or audio/video attachment in your voice channel',
    data: new SlashCommandBuilder()
        .setName('play')
        .setDescription('play audio from a URL or file in your voice channel')
        .addStringOption(opt =>
            opt.setName('url')
                .setDescription('media URL to play in voice channel')
                .setRequired(false)
        )
        .addAttachmentOption(opt =>
            opt.setName('file')
                .setDescription('audio or video file to play in voice channel')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        const replyQuick = async (text, forceEph = true) => {
            if (isInteraction) {
                return messageOrInteraction.reply({ content: text, ephemeral: forceEph }).catch(() => {});
            }
            return messageOrInteraction.reply(text).catch(() => {});
        };

        if (!guild) {
            return replyQuick('this command can only be used in a server.');
        }

        const vc = member?.voice?.channel;
        if (!vc) {
            return replyQuick('you need to join a voice channel first.');
        }

        // Resolve input by priority:
        // 1. Direct attachment / slash file option
        // 2. Replied message attachment
        // 3. Direct URL arg / slash url option
        // 4. URL in replied message
        let chosenAttachment = null;
        let chosenUrl = null;

        if (isInteraction) {
            const slashFile = messageOrInteraction.options.getAttachment('file');
            if (slashFile) {
                if (!isPlayableAttachment(slashFile)) {
                    return replyQuick('that attachment is not a supported audio or video file.');
                }
                chosenAttachment = slashFile;
            } else {
                const rawUrl = messageOrInteraction.options.getString('url');
                chosenUrl = extractUrlFromText(rawUrl || '');
            }
        } else {
            chosenAttachment = extractPlayableAttachment(messageOrInteraction);

            let refMsg = null;
            if (!chosenAttachment && messageOrInteraction.reference?.messageId) {
                try {
                    refMsg = await messageOrInteraction.fetchReference();
                } catch {}
                if (refMsg) {
                    chosenAttachment = extractPlayableAttachment(refMsg);
                }
            }

            if (!chosenAttachment) {
                chosenUrl = extractUrlFromText(args.join(' '));
            }
            if (!chosenAttachment && !chosenUrl && refMsg) {
                chosenUrl = extractUrlFromMessage(refMsg);
            }
        }

        if (!chosenAttachment && !chosenUrl) {
            return replyQuick(
                'please provide a media url, attach an audio/video file, or reply to a message with audio/video/url. usage: `f play <url>`'
            );
        }

        // Case A: Direct attachment playback (stream URL directly via ffmpeg)
        if (chosenAttachment) {
            if (isInteraction) {
                await messageOrInteraction.deferReply({ ephemeral }).catch(() => {});
            }

            const title = chosenAttachment.name || 'attachment audio';
            const res = await enqueueItem(guild, vc, {
                type: 'media',
                title,
                requestedBy: user.tag || user.username,
                sourceUrl: chosenAttachment.url,
            });

            const msgText = !res.ok
                ? (res.error || 'failed to play attachment.')
                : (res.nowPlaying
                    ? `now playing **${title}** in **${vc.name}**.`
                    : `queued **${title}** at position **#${res.position}**.`);

            if (isInteraction) {
                return messageOrInteraction.editReply({ content: msgText }).catch(() => {});
            }
            return messageOrInteraction.reply(msgText).catch(() => {});
        }

        // Case B: URL playback via yt-dlp
        let statusMsg = null;
        if (isInteraction) {
            await messageOrInteraction.deferReply({ ephemeral }).catch(() => {});
        } else {
            await messageOrInteraction.channel?.sendTyping?.().catch(() => {});
            statusMsg = await messageOrInteraction.reply('fetching audio for voice playback...').catch(() => null);
        }

        let dl = null;
        try {
            dl = await downloadAudioForPlayback(chosenUrl);
            const res = await enqueueItem(guild, vc, {
                type: 'media',
                title: dl.title,
                requestedBy: user.tag || user.username,
                filePath: dl.filePath,
                cleanup: dl.cleanup,
            });

            if (!res.ok) {
                await dl.cleanup().catch(() => {});
                const errMsg = res.error || 'failed to enqueue audio.';
                if (isInteraction) {
                    return messageOrInteraction.editReply({ content: errMsg }).catch(() => {});
                }
                return statusMsg
                    ? statusMsg.edit({ content: errMsg }).catch(() => {})
                    : messageOrInteraction.reply(errMsg).catch(() => {});
            }

            const msgText = res.nowPlaying
                ? `now playing **${dl.title}** in **${vc.name}**.`
                : `queued **${dl.title}** at position **#${res.position}**.`;

            if (isInteraction) {
                await messageOrInteraction.editReply({ content: msgText }).catch(() => {});
            } else if (statusMsg) {
                await statusMsg.edit({ content: msgText }).catch(() => {});
            } else {
                await messageOrInteraction.reply(msgText).catch(() => {});
            }
        } catch (err) {
            if (dl?.cleanup) {
                await dl.cleanup().catch(() => {});
            }
            const errText = `failed to play url: ${err?.message || 'unknown error'}`.slice(0, 1800);
            if (isInteraction) {
                await messageOrInteraction.editReply({ content: errText }).catch(() => {});
            } else if (statusMsg) {
                await statusMsg.edit({ content: errText }).catch(() => {});
            } else {
                await messageOrInteraction.reply(errText).catch(() => {});
            }
        }
    },
};
