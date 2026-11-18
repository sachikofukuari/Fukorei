const mongoose = require('mongoose');
const remindSchema = require('../schema/remindschema');

let isChecking = false;

/**
 * Checks MongoDB for due reminders and dispatches them via Discord.
 * @param {import('discord.js').Client} client
 */
async function checkDueReminders(client) {
    if (isChecking) return;
    if (mongoose.connection.readyState !== 1) return; // Wait until MongoDB is connected

    isChecking = true;
    try {
        const now = new Date();
        const dueReminders = await remindSchema.find({
            remindtime: { $lte: now },
        }).limit(50);

        for (const reminder of dueReminders) {
            try {
                const channel = client.channels.cache.get(reminder.channelId)
                    || await client.channels.fetch(reminder.channelId).catch(() => null);

                let sent = false;
                if (channel && channel.isTextBased()) {
                    try {
                        await channel.send({
                            content: `⏰ <@${reminder.userId}> your reminder for ${reminder.remindreason}!`,
                        });
                        sent = true;
                    } catch {}
                }

                if (!sent) {
                    try {
                        const user = await client.users.fetch(reminder.userId).catch(() => null);
                        if (user) {
                            await user.send(`⏰ your reminder for ${reminder.remindreason}!`);
                        }
                    } catch {}
                }
            } catch (err) {
                console.error(`Failed to send reminder [ID: ${reminder._id}]:`, err.message);
            } finally {
                // Delete once processed so it is never duplicated
                await remindSchema.findByIdAndDelete(reminder._id);
            }
        }
    } catch (error) {
        console.error('Error during reminder check:', error);
    } finally {
        isChecking = false;
    }
}

/**
 * Starts the persistent reminder checker daemon.
 * @param {import('discord.js').Client} client
 * @param {number} [intervalMs=10000] - Polling interval in ms (default 10s)
 */
function startReminderChecker(client, intervalMs = 10000) {
    console.log('⏰ Reminder service started.');
    // Run initial check right away
    checkDueReminders(client);

    // Schedule regular polling
    return setInterval(() => {
        checkDueReminders(client);
    }, intervalMs);
}

module.exports = {
    checkDueReminders,
    startReminderChecker,
};
