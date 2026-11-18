const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "ping",
    category: "Utility",
    description: "the classic ping pong command!",
    data: new SlashCommandBuilder()
        .setName('ping')
        .setDescription('pong'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const latency = Math.abs(Date.now() - messageOrInteraction.createdTimestamp);
        const replyText = `pong! ${latency}ms.`;

        if (isInteraction) {
            const ephemeral = isEphemeral(messageOrInteraction.user.id);
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ content: replyText, components, ephemeral });
        } else {
            await messageOrInteraction.reply(replyText);
        }
    }
};
