const { SlashCommandBuilder } = require('discord.js');
const { leave, canControlVoice } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: 'leave',
    aliases: ['dc', 'disconnect'],
    category: 'Voice',
    description: 'disconnect the bot from the voice channel',
    data: new SlashCommandBuilder()
        .setName('leave')
        .setDescription('disconnect the bot from the voice channel'),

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

        const res = leave(guild.id);
        const replyText = res.ok
            ? 'disconnected from the voice channel.'
            : 'i am not connected to a voice channel.';

        if (isInteraction) {
            return messageOrInteraction.reply({ content: replyText, ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply(replyText).catch(() => {});
    },
};
