const ms = require('ms');
const { SlashCommandBuilder } = require('discord.js');
const remindSchema = require('../../schema/remindschema');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'remind',
    category: 'Utility',
    description: 'to remind you about something!',
    data: new SlashCommandBuilder()
        .setName('remind')
        .setDescription('to remind you about something!')
        .addStringOption(option =>
            option.setName('time')
                .setDescription('amount of time (ex: 10m, 1h)')
                .setRequired(true)
        )
        .addStringOption(option =>
            option.setName('reason')
                .setDescription('reason for reminder')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        let timeInput;
        let reason;

        if (isInteraction) {
            timeInput = messageOrInteraction.options.getString('time');
            reason = messageOrInteraction.options.getString('reason');
        } else {
            timeInput = args[0];
            reason = args.slice(1).join(" ");
        }

        if (!timeInput) {
            const noTime = "add an amount of time!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noTime, ephemeral: true })
                : messageOrInteraction.reply(noTime);
        }

        const duration = ms(timeInput);
        if (!duration || isNaN(duration)) {
            const invalid = "add a valid amount of time! (ex: 10m, 2h)";
            return isInteraction
                ? messageOrInteraction.reply({ content: invalid, ephemeral: true })
                : messageOrInteraction.reply(invalid);
        }

        const targetDate = new Date(Date.now() + duration);
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const guildId = messageOrInteraction.guildId;
        const channelId = messageOrInteraction.channelId;

        try {
            await remindSchema.create({
                userId: user.id,
                guildId,
                channelId,
                remindreason: reason || 'something',
                remindtime: targetDate,
            });
        } catch (err) {
            console.error('remind db error:', err);
        }

        const replyText = reason
            ? `i will remind you in ${timeInput}: ${reason}!`
            : `i will remind you in ${timeInput}!`;

        if (isInteraction) {
            const ephemeral = isEphemeral(user.id);
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ content: replyText, components, ephemeral });
        } else {
            await messageOrInteraction.reply(replyText);
        }
    }
};
