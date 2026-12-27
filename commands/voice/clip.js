const path = require('path');
const {
    SlashCommandBuilder,
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js');
const {
    extractUrlFromText,
    extractUrlFromMessage,
    extractPlayableAttachment,
    getGuildUploadLimitBytes,
    parseTimestampToSeconds,
    formatSecondsToTimestamp,
    parseClipRangeArgs,
    clipAudioFromAttachment,
    clipAudioFromUrl,
} = require('../../utils/ytdlpHelper');
const { isEphemeral } = require('../../utils/settingsManager');

const PLAYABLE_EXTENSIONS = new Set([
    '.mp3',
    '.wav',
    '.ogg',
    '.m4a',
    '.flac',
    '.aac',
    '.opus',
    '.webm',
    '.mp4',
    '.mov',
    '.mkv',
]);

function isPlayableAttachment(att) {
    if (!att) return false;
    const ct = (att.contentType || '').toLowerCase();
    if (ct.startsWith('audio/') || ct.startsWith('video/')) {
        return true;
    }
    const ext = path.extname((att.name || '').toLowerCase());
    return Boolean(ext && PLAYABLE_EXTENSIONS.has(ext));
}

async function resolveClipSource(messageOrInteraction, remainingText, isInteraction) {
    if (isInteraction) {
        const fileOpt = messageOrInteraction.options.getAttachment('file');
        if (fileOpt) {
            if (!isPlayableAttachment(fileOpt)) {
                return { error: 'please attach a valid audio or video file.' };
            }
            return { type: 'attachment', attachment: fileOpt };
        }

        const urlOpt = extractUrlFromText(messageOrInteraction.options.getString('url') || '');
        if (urlOpt) {
            return { type: 'url', url: urlOpt };
        }
        return null;
    }

    // 1. Attachment on command message
    const ownAttachment = extractPlayableAttachment(messageOrInteraction);
    if (ownAttachment) {
        return { type: 'attachment', attachment: ownAttachment };
    }

    // Fetch replied message once if present
    let refMsg = null;
    if (messageOrInteraction.reference?.messageId) {
        try {
            refMsg = await messageOrInteraction.fetchReference();
        } catch {}
    }

    // 2. Replied message attachment
    if (refMsg) {
        const refAttachment = extractPlayableAttachment(refMsg);
        if (refAttachment) {
            return { type: 'attachment', attachment: refAttachment };
        }
    }

    // 3. URL in command text
    const argUrl = extractUrlFromText(remainingText || '');
    if (argUrl) {
        return { type: 'url', url: argUrl };
    }

    // 4. URL in replied message
    if (refMsg) {
        const refUrl = extractUrlFromMessage(refMsg);
        if (refUrl) {
            return { type: 'url', url: refUrl };
        }
    }

    return null;
}

module.exports = {
    name: 'clip',
    aliases: ['cut', 'trim'],
    category: 'Voice',
    description: 'clip an audio segment from a URL or audio/video file',
    data: new SlashCommandBuilder()
        .setName('clip')
        .setDescription('clip an audio segment from a URL or audio/video file')
        .addStringOption(opt =>
            opt.setName('start')
                .setDescription('start time e.g. 0:15 or 1:05')
                .setRequired(true)
        )
        .addStringOption(opt =>
            opt.setName('end')
                .setDescription('end time e.g. 0:45 or 1:30')
                .setRequired(true)
        )
        .addStringOption(opt =>
            opt.setName('url')
                .setDescription('media URL to clip audio from')
                .setRequired(false)
        )
        .addAttachmentOption(opt =>
            opt.setName('file')
                .setDescription('audio or video file to clip')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        let startSec;
        let endSec;
        let remainingText = '';

        if (isInteraction) {
            const rawStart = messageOrInteraction.options.getString('start');
            const rawEnd = messageOrInteraction.options.getString('end');
            startSec = parseTimestampToSeconds(rawStart);
            endSec = parseTimestampToSeconds(rawEnd);

            if (startSec === null || endSec === null) {
                return messageOrInteraction.reply({
                    content: 'invalid timestamp format. use `ss`, `mm:ss`, or `hh:mm:ss` (e.g. `0:15`, `1:05`).',
                    ephemeral: true,
                }).catch(() => {});
            }
            if (endSec <= startSec) {
                return messageOrInteraction.reply({
                    content: 'end time must be after start time.',
                    ephemeral: true,
                }).catch(() => {});
            }
        } else {
            const range = parseClipRangeArgs(args);
            if (!range.ok) {
                return messageOrInteraction.reply(range.error).catch(() => {});
            }
            startSec = range.startSec;
            endSec = range.endSec;
            remainingText = range.remainingText;
        }

        const source = await resolveClipSource(messageOrInteraction, remainingText, isInteraction);
        if (source?.error) {
            return isInteraction
                ? messageOrInteraction.reply({ content: source.error, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(source.error).catch(() => {});
        }
        if (!source) {
            const msg = 'please provide a media url, attach an audio/video file, or reply to a message containing one. usage: `f clip <start> <end> [url]`';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        let statusMsg = null;
        if (isInteraction) {
            await messageOrInteraction.deferReply({ ephemeral }).catch(() => {});
        } else {
            await messageOrInteraction.channel?.sendTyping?.().catch(() => {});
            statusMsg = await messageOrInteraction.reply('clipping audio...').catch(() => null);
        }

        let result = null;
        try {
            const maxBytes = getGuildUploadLimitBytes(guild);
            result = source.type === 'attachment'
                ? await clipAudioFromAttachment(source.attachment, startSec, endSec, maxBytes)
                : await clipAudioFromUrl(source.url, startSec, endSec, maxBytes);

            const attachment = new AttachmentBuilder(result.filePath, { name: result.filename });
            const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(2);
            const content = `**${result.title.slice(0, 110)}** (\`${formatSecondsToTimestamp(result.startSec)}\` -> \`${formatSecondsToTimestamp(result.endSec)}\` • ${sizeMb} MB • MP3)`;

            const components = [];
            if (guild && member?.voice?.channel) {
                components.push(
                    new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId('play_vc_attachment')
                            .setLabel('Play in VC')
                            .setEmoji('🔊')
                            .setStyle(ButtonStyle.Primary)
                    )
                );
            }

            if (isInteraction) {
                await messageOrInteraction.editReply({
                    content,
                    files: [attachment],
                    components,
                });
            } else {
                await messageOrInteraction.reply({
                    content,
                    files: [attachment],
                    components,
                });
                await statusMsg?.delete().catch(() => {});
            }
        } catch (err) {
            const errText = `failed to clip audio: ${err?.message || 'unknown error'}`.slice(0, 1800);
            if (isInteraction) {
                await messageOrInteraction.editReply({ content: errText }).catch(() => {});
            } else if (statusMsg) {
                await statusMsg.edit({ content: errText }).catch(() => {});
            } else {
                await messageOrInteraction.reply(errText).catch(() => {});
            }
        } finally {
            if (result?.cleanup) {
                await result.cleanup().catch(() => {});
            }
        }
    },
};
