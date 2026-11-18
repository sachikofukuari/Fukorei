const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'hello',
    aliases: ['hi', 'chao', 'xin-chao'],
    category: 'Fun',
    description: 'say hi',
    data: new SlashCommandBuilder()
        .setName('hello')
        .setDescription('say hi'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        const greetings = [
            `hi ${user}`,
            `yo ${user}`,
            `sup ${user}`,
            `chào con gà ${user}`
        ];

        const greeting = greetings[Math.floor(Math.random() * greetings.length)];

        if (isInteraction) {
            await messageOrInteraction.reply({ content: greeting, components, ephemeral });
        } else {
            await messageOrInteraction.reply(greeting);
        }
    }
};
