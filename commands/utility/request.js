const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'request',
    category: 'Utility',
    description: 'send a request to the bot dev',
    data: new SlashCommandBuilder()
        .setName('request')
        .setDescription('send a request to the bot dev')
        .addStringOption(opt =>
            opt.setName('content')
                .setDescription('request content')
                .setRequired(true)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        let content = null;
        if (isInteraction) {
            content = messageOrInteraction.options.getString('content');
        } else {
            content = args.join(" ");
        }

        if (!content) {
            const err = "you need to specify what to request!";
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        const ownerId = process.env.OWNER_ID || '732043268946133133';

        try {
            const devUser = await client.users.fetch(ownerId);
            if (devUser) {
                await devUser.send(`user ${author.username} with id: ${author.id} requested:\n${content}`);
            }
        } catch (err) {
            console.error('Request send error:', err);
        }

        const reply = "your request has been sent to the bot dev. thank you.";
        if (isInteraction) {
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ content: reply, components, ephemeral });
        } else {
            messageOrInteraction.reply(reply);
        }
    }
};
