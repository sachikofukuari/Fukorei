const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'hasagi',
    category: 'Fun',
    description: 'hasagi',
    data: new SlashCommandBuilder()
        .setName('hasagi')
        .setDescription('hasagi'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];
        const emoji = '<:mastery7:676440941325713467>';

        if (isInteraction) {
            await messageOrInteraction.reply({ content: emoji, components, ephemeral });
        } else {
            messageOrInteraction.channel.send(emoji);
        }
    }
};
