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
    downloadVideoForDiscord,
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
    name: 'download',
    aliases: ['dl', 'video'],
    category: 'Voice',
    description: 'download a video from social media (auto-compressed for Discord)',
    data: new SlashCommandBuilder()
        .setName('download')
        .setDescription('download a video from a social media URL')
        .addStringOption(opt =>
            opt.setName('url')
                .setDescription('video URL (YouTube, TikTok, Instagram, X, Facebook, etc.)')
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
            const msg = 'please provide a valid video url (or reply to a message containing one). usage: `f download <url>`';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        let statusMsg = null;
        if (isInteraction) {
            await messageOrInteraction.deferReply({ ephemeral }).catch(() => {});
        } else {
            await messageOrInteraction.channel?.sendTyping?.().catch(() => {});
            statusMsg = await messageOrInteraction.reply('downloading video...').catch(() => null);
        }

        let result = null;
        try {
            const maxBytes = getGuildUploadLimitBytes(guild);
            result = await downloadVideoForDiscord(targetUrl, maxBytes);

            const attachment = new AttachmentBuilder(result.filePath, { name: result.filename });
            const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(2);
            const compressedTag = result.compressed ? ' • compressed' : '';
            const content = `**${result.title.slice(0, 120)}** (${sizeMb} MB${compressedTag})`;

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
            const errText = `failed to download video: ${err?.message || 'unknown error'}`.slice(0, 1800);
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
