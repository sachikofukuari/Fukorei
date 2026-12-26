const { SlashCommandBuilder } = require('discord.js');
const { stop, canControlVoice } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: 'stop',
    aliases: ['clear'],
    category: 'Voice',
    description: 'stop playback and clear the voice queue',
    data: new SlashCommandBuilder()
        .setName('stop')
        .setDescription('stop playback and clear the voice queue'),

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

        const perm = canControlVoice(guild, messageOrInteraction.member, user.id);
        if (!perm.ok) {
            return isInteraction
                ? messageOrInteraction.reply({ content: perm.error, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(perm.error).catch(() => {});
        }

        const res = stop(guild.id);
        const replyText = res.ok
            ? `stopped playback${res.clearedCount > 0 ? ` and cleared **${res.clearedCount}** queued item(s)` : ''}.`
            : 'nothing is currently playing or queued.';

        if (isInteraction) {
            return messageOrInteraction.reply({ content: replyText, ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply(replyText).catch(() => {});
    },
};
