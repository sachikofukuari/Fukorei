const { SlashCommandBuilder } = require('discord.js');
const remindSchema = require('../../schema/remindschema');
const { parseDuration, extractTimeAndReason } = require('../../utils/timeParser');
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
                .setDescription('amount of time (ex: 10m, 1h, 1h30m)')
                .setRequired(true)
        )
        .addStringOption(option =>
            option.setName('reason')
                .setDescription('reason for reminder')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        let timeInput = null;
        let duration = null;
        let reason = null;

        if (isInteraction) {
            timeInput = messageOrInteraction.options.getString('time');
            reason = messageOrInteraction.options.getString('reason');
            duration = parseDuration(timeInput);
        } else {
            const extracted = extractTimeAndReason(args);
            timeInput = extracted.timeStr;
            duration = extracted.duration;
            reason = extracted.reason;
        }

        if (!timeInput) {
            const noTime = "add an amount of time!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noTime, ephemeral: true })
                : messageOrInteraction.reply(noTime);
        }

        if (!duration || isNaN(duration)) {
            const invalid = "add a valid amount of time! (ex: 10m, 1h, 1h30m)";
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
