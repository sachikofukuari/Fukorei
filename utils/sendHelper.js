const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

/**
 * Creates the "Send to channel" button row for ephemeral messages
 */
function createShareRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('send_to_channel')
            .setLabel('Send to channel')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('📢')
    );
}

/**
 * Creates the disabled "Sent to channel" button row once sent
 */
function createSharedRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('send_to_channel_done')
            .setLabel('Sent to channel')
            .setStyle(ButtonStyle.Success)
            .setEmoji('✅')
            .setDisabled(true)
    );
}

module.exports = {
    createShareRow,
    createSharedRow,
};
