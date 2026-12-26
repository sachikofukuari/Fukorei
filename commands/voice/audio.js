const {
    SlashCommandBuilder,
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js');
const {
    extractUrlFromText,
    getGuildUploadLimitBytes,
    downloadAudioForDiscord,
} = require('../../utils/ytdlpHelper');
const { isEphemeral } = require('../../utils/settingsManager');

async function resolveTargetUrl(messageOrInteraction, args, isInteraction) {
    if (isInteraction) {
        return extractUrlFromText(messageOrInteraction.options.getString('url') || '');
    }
    const argUrl = extractUrlFromText(args.join(' '));
    if (argUrl) return argUrl;

    if (messageOrInteraction.reference?.messageId) {
        try {
            const refMsg = await messageOrInteraction.fetchReference();
            const refUrl = extractUrlFromText(refMsg?.content || '');
            if (refUrl) return refUrl;
        } catch {}
    }
    return null;
}

module.exports = {
    name: 'audio',
    aliases: ['mp3', 'sound'],
    category: 'Voice',
    description: 'download audio (MP3) from a social media URL',
    data: new SlashCommandBuilder()
        .setName('audio')
        .setDescription('download audio (MP3) from a social media URL')
        .addStringOption(opt =>
            opt.setName('url')
                .setDescription('media URL to extract MP3 audio from')
                .setRequired(true)
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        const targetUrl = await resolveTargetUrl(messageOrInteraction, args, isInteraction);
        if (!targetUrl) {
            const msg = 'please provide a valid media url (or reply to a message containing one). usage: `f audio <url>`';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        let statusMsg = null;
        if (isInteraction) {
            await messageOrInteraction.deferReply({ ephemeral }).catch(() => {});
        } else {
            await messageOrInteraction.channel?.sendTyping?.().catch(() => {});
            statusMsg = await messageOrInteraction.reply('downloading audio...').catch(() => null);
        }

        let result = null;
        try {
            const maxBytes = getGuildUploadLimitBytes(guild);
            result = await downloadAudioForDiscord(targetUrl, maxBytes);

            const attachment = new AttachmentBuilder(result.filePath, { name: result.filename });
            const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(2);
            const content = `**${result.title.slice(0, 120)}** (${sizeMb} MB • MP3)`;

            const components = [];
            if (member?.voice?.channel) {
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
            } else if (statusMsg) {
                await statusMsg.edit({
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
            }
        } catch (err) {
            const errText = `failed to download audio: ${err?.message || 'unknown error'}`.slice(0, 1800);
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
