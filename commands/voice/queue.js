const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { getQueueState } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

function formatQueuePreview(items, maxItems) {
    const lines = [];
    for (let idx = 0; idx < Math.min(items.length, maxItems); idx++) {
        const item = items[idx];
        const line = `${idx + 1}. **${item.title || item.type}** — ${item.requestedBy || 'unknown'}`;
        if ((lines.join('\n').length + line.length + 1) > 950) break;
        lines.push(line);
    }
    if (items.length > lines.length) {
        lines.push(`*...and ${items.length - lines.length} more*`);
    }
    return lines.join('\n');
}

module.exports = {
    name: 'queue',
    aliases: ['q'],
    category: 'Voice',
    description: 'show the current voice playback queues (music + TTS)',
    data: new SlashCommandBuilder()
        .setName('queue')
        .setDescription('show the current voice playback queues (music + TTS)'),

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
        if (
            !state.connected &&
            !state.currentMusic &&
            !state.currentTts &&
            state.musicQueue.length === 0 &&
            state.ttsQueue.length === 0
        ) {
            const msg = 'the voice queue is currently empty.';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        const embed = new EmbedBuilder()
            .setColor('#ddbec3')
            .setTitle('Voice Queue');

        const channelInfo = state.channelId ? `<#${state.channelId}>` : 'not connected';
        const musicNow = state.currentMusic
            ? `**${state.currentMusic.title || state.currentMusic.type}** (by ${state.currentMusic.requestedBy || 'unknown'})`
            : 'nothing playing';
        const ttsNow = state.currentTts
            ? `**${state.currentTts.title || 'TTS'}** (by ${state.currentTts.requestedBy || 'unknown'})`
            : 'nothing speaking';

        embed.addFields(
            { name: 'Channel', value: channelInfo, inline: true },
            { name: 'Music — Now Playing', value: musicNow, inline: false }
        );

        if (state.musicQueue.length > 0) {
            embed.addFields({
                name: `Music Queue (${state.musicQueue.length})`,
                value: formatQueuePreview(state.musicQueue, 8),
                inline: false,
            });
        }

        embed.addFields({ name: 'TTS — Now Speaking', value: ttsNow, inline: false });

        if (state.ttsQueue.length > 0) {
            embed.addFields({
                name: `TTS Queue (${state.ttsQueue.length})`,
                value: formatQueuePreview(state.ttsQueue, 5),
                inline: false,
            });
        }

        if (isInteraction) {
            return messageOrInteraction.reply({ embeds: [embed], ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply({ embeds: [embed] }).catch(() => {});
    },
};
