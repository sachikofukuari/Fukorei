const { SlashCommandBuilder } = require('discord.js');

module.exports = {
    name: "spam",
    category: "Fun",
    description: "spam a user",
    data: new SlashCommandBuilder()
        .setName('spam')
        .setDescription('spam a user')
        .addUserOption(opt =>
            opt.setName('target')
                .setDescription('user to spam')
                .setRequired(true)
        )
        .addIntegerOption(opt =>
            opt.setName('amount')
                .setDescription('amount of times to ping')
                .setRequired(true)
                .setMinValue(1)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        let pingUser = null;
        let count = 0;

        if (isInteraction) {
            pingUser = messageOrInteraction.options.getUser('target');
            count = messageOrInteraction.options.getInteger('amount');
        } else {
            pingUser = messageOrInteraction.mentions.users.first();
            // In original: args[0] was the amount, or if args[0] is user mention then args[1]
            if (!isNaN(+args[0])) {
                count = +args[0];
            } else if (args[1] && !isNaN(+args[1])) {
                count = +args[1];
            } else {
                count = NaN;
            }
        }

        if (!pingUser) {
            const err = 'please mention a user to spam';
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.channel.send(err);
        }

        if (isNaN(count)) {
            const err = 'that is not a valid amount of times to ping!';
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        if (count > 100) {
            const err = 'listen man im hosted on heroku stop tf is wrong with you <:mikewhat:806372341629976586> ';
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        if (isInteraction) {
            await messageOrInteraction.reply({ content: `spamming <@${pingUser.id}> ${count} times`, ephemeral: true });
        }

        const channel = messageOrInteraction.channel;
        for (let i = 0; i < count; i++) {
            await channel.send(`<@${pingUser.id}>`);
        }
    }
};
