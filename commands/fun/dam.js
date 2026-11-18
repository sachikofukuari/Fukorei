const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "dam",
    aliases: ["đàm"],
    category: "Fun",
    description: "testing",
    data: new SlashCommandBuilder()
        .setName('dam')
        .setDescription('testing'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];
        const text = 'here lies an awesome sex dungeon waiting to be developed :D';

        if (isInteraction) {
            await messageOrInteraction.reply({ content: text, components, ephemeral });
        } else {
            messageOrInteraction.channel.send(text);
        }
    }
};
