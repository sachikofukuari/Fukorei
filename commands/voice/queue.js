const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getQueueState } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: 'queue',
    aliases: ['q'],
    category: 'Voice',
    description: 'show the current voice playback queue',
    data: new SlashCommandBuilder()
        .setName('queue')
        .setDescription('show the current voice playback queue'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        if (!guild) {
            const msg = 'this command can only be used in a server.';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        const state = getQueueState(guild.id);
        if (!state.connected && !state.current && state.queue.length === 0) {
            const msg = 'the voice queue is currently empty.';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        const embed = new EmbedBuilder()
            .setColor('#ddbec3')
            .setTitle('Voice Queue');

        const channelInfo = state.channelId ? `<#${state.channelId}>` : 'not connected';
        const nowPlayingText = state.current
            ? `**${state.current.title || state.current.type}** (by ${state.current.requestedBy || 'unknown'})`
            : 'nothing currently playing';

        embed.addFields(
            { name: 'Channel', value: channelInfo, inline: true },
            { name: 'Now Playing', value: nowPlayingText, inline: false }
        );

        if (state.queue.length > 0) {
            const preview = state.queue.slice(0, 10).map((item, idx) =>
                `${idx + 1}. **${item.title || item.type}** — ${item.requestedBy || 'unknown'}`
            );
            if (state.queue.length > 10) {
                preview.push(`*...and ${state.queue.length - 10} more*`);
            }
            embed.addFields({
                name: `Up Next (${state.queue.length})`,
                value: preview.join('\n'),
                inline: false,
            });
        } else {
            embed.addFields({
                name: 'Up Next',
                value: 'queue is empty',
                inline: false,
            });
        }

        if (isInteraction) {
            return messageOrInteraction.reply({ embeds: [embed], ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply({ embeds: [embed] }).catch(() => {});
    },
};
