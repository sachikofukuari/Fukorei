const { SlashCommandBuilder } = require('discord.js');
const {
    extractUrlFromText,
    extractUrlFromMessage,
    resolveStreamForPlayback,
} = require('../../utils/ytdlpHelper');
const { enqueueItem, preJoinVoiceChannel } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: 'stream',
    aliases: ['live', 'radio'],
    category: 'Voice',
    description: 'stream audio directly from a URL or livestream into your voice channel',
    data: new SlashCommandBuilder()
        .setName('stream')
        .setDescription('stream audio directly from a URL or livestream into your voice channel')
        .addStringOption(opt =>
            opt.setName('url')
                .setDescription('audio, radio, or livestream URL to stream in VC')
                .setRequired(true)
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

        let targetUrl = null;
        if (isInteraction) {
            const rawUrl = messageOrInteraction.options.getString('url');
            targetUrl = extractUrlFromText(rawUrl || '');
        } else {
            targetUrl = extractUrlFromText(args.join(' '));
            if (!targetUrl && messageOrInteraction.reference?.messageId) {
                try {
                    const refMsg = await messageOrInteraction.fetchReference();
                    if (refMsg) {
                        targetUrl = extractUrlFromMessage(refMsg);
                    }
                } catch {}
            }
        }

        if (!targetUrl) {
            return replyQuick(
                'please provide an audio, radio, or livestream url (or reply to a message with a link). usage: `f stream <url>`'
            );
        }

        const preJoinPromise = preJoinVoiceChannel(guild, vc);
        const statusPromise = isInteraction
            ? messageOrInteraction.deferReply({ ephemeral }).catch(() => {})
            : (messageOrInteraction.channel?.sendTyping?.().catch(() => {}),
                messageOrInteraction.reply('resolving audio stream...').catch(() => null));
        const infoPromise = resolveStreamForPlayback(targetUrl);

        const sendFinal = async (text) => {
            if (isInteraction) {
                await statusPromise;
                return messageOrInteraction.editReply({ content: text }).catch(() => {});
            }
            const statusMsg = await statusPromise;
            if (statusMsg) {
                return statusMsg.edit({ content: text }).catch(() => {});
            }
            return messageOrInteraction.reply(text).catch(() => {});
        };

        try {
            const info = await infoPromise;
            const preJoin = await preJoinPromise;
            if (!preJoin.ok) {
                return sendFinal(preJoin.error || 'failed to join voice channel.');
            }

            const displayTitle = info.isLive ? `[LIVE] ${info.title}` : info.title;
            const res = await enqueueItem(guild, vc, {
                type: 'stream',
                title: displayTitle,
                streamUrl: info.streamUrl,
                originalUrl: info.originalUrl,
                isLive: info.isLive,
                headers: info.headers,
                cached: Boolean(info.cached),
                requestedBy: user.tag || user.username,
            });

            if (!res.ok) {
                return sendFinal(res.error || 'failed to start stream.');
            }

            const msgText = res.nowPlaying
                ? `now streaming **${displayTitle}** in **${vc.name}**.`
                : `queued stream **${displayTitle}** at position **#${res.position}**.`;

            return sendFinal(msgText);
        } catch (err) {
            const errText = `failed to stream url: ${err?.message || 'unknown error'}`.slice(0, 1800);
            return sendFinal(errText);
        }
    },
};
