const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'sex',
    category: 'Fun',
    description: 'uwoogh',
    data: new SlashCommandBuilder()
        .setName('sex')
        .setDescription('uwoogh'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];
        const text = 'UUUUUUUUWWWWWWWWWWOOOOOOOOOOOOOOOOOOGAAAAAJHGASJDHGASJHGDSSSSSSSSSSSSSSSSEEEEEEEEEEEEEEEEEEEEEEEEEEEGGGGGGGGGGGGGGGGGGGGGGGSSSSSSSSSSSSSSSSSSS';

        if (isInteraction) {
            await messageOrInteraction.reply({ content: text, components, ephemeral });
        } else {
            messageOrInteraction.channel.send(text);
        }
    }
};
