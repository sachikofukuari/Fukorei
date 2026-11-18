const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'dev',
    aliases: ['developer'],
    category: 'Developer',
    description: 'developer commands',
    data: new SlashCommandBuilder()
        .setName('dev')
        .setDescription('developer commands')
        .addSubcommand(sub =>
            sub.setName('spam_everyone')
                .setDescription('spam everyone')
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const channel = messageOrInteraction.channel;
        const ownerId = process.env.OWNER_ID || "732043268946133133";
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        if (author.id !== ownerId && author.id !== "732043268946133133") {
            const noPerm = "you are not the bot dev!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noPerm, ephemeral: true })
                : messageOrInteraction.reply(noPerm);
        }

        let action = null;
        if (isInteraction) {
            action = messageOrInteraction.options.getSubcommand();
        } else {
            action = args[0]?.toLowerCase();
        }

        if (action === "spam_everyone" || action === "spam.everyone") {
            if (channel.id !== "921394718376611850") {
                const noChan = "no";
                return isInteraction
                    ? messageOrInteraction.reply({ content: noChan, ephemeral: true })
                    : messageOrInteraction.reply(noChan);
            }
            if (isInteraction) {
                await messageOrInteraction.reply({ content: 'done', components, ephemeral });
            }
            for (let i = 0; i < 5; i++) {
                await channel.send("@everyone");
            }
            return;
        }

        const missing = "missing arguments.";
        return isInteraction
            ? messageOrInteraction.reply({ content: missing, components, ephemeral: true })
            : messageOrInteraction.reply(missing);
    }
};
