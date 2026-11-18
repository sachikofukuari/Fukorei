const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'pick',
    category: 'Fun',
    description: 'pick',
    data: new SlashCommandBuilder()
        .setName('pick')
        .setDescription('pick')
        .addStringOption(opt =>
            opt.setName('choices')
                .setDescription('choices seperated by | or comma')
                .setRequired(true)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        let rawText = null;
        if (isInteraction) {
            rawText = messageOrInteraction.options.getString('choices');
        } else if (args && args.length) {
            rawText = args.join(" ");
        }

        if (!rawText) {
            const err = "you must provide arguments!";
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        let choices = [];
        if (rawText.includes("|")) {
            choices = rawText.split("|").map(s => s.trim()).filter(Boolean);
        } else if (rawText.includes(",")) {
            choices = rawText.split(",").map(s => s.trim()).filter(Boolean);
        } else {
            choices = rawText.split(/ +/g).filter(Boolean);
        }

        if (!choices.length) {
            const err = "you must provide arguments!";
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        const picked = choices[Math.floor(Math.random() * choices.length)];
        const reply = `i choose ${picked}`;

        if (isInteraction) {
            await messageOrInteraction.reply({ content: reply, components, ephemeral });
        } else {
            await messageOrInteraction.reply({ content: reply });
        }
    }
};
