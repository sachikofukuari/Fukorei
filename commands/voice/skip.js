const { SlashCommandBuilder } = require('discord.js');
const { skip, canControlVoice } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: 'skip',
    aliases: ['s', 'next'],
    category: 'Voice',
    description: 'skip the currently playing TTS or audio track',
    data: new SlashCommandBuilder()
        .setName('skip')
        .setDescription('skip the currently playing TTS or audio track'),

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

        const res = skip(guild.id);
        const replyText = res.ok
            ? `skipped **${res.skippedTitle}**.`
            : 'nothing is currently playing.';

        if (isInteraction) {
            return messageOrInteraction.reply({ content: replyText, ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply(replyText).catch(() => {});
    },
};
