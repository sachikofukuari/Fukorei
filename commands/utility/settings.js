const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { isEphemeral, setEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'settings',
    aliases: ['setting', 'caidat'],
    category: 'Utility',
    description: 'toggle ephemeral replies (only visible to you)',
    data: new SlashCommandBuilder()
        .setName('settings')
        .setDescription('toggle ephemeral replies (only visible to you)')
        .addSubcommand(sub =>
            sub.setName('view')
                .setDescription('view your current setting')
        )
        .addSubcommand(sub =>
            sub.setName('ephemeral')
                .setDescription('toggle only you can see slash replies')
                .addBooleanOption(opt =>
                    opt.setName('enabled')
                        .setDescription('true = only you, false = public to channel')
                        .setRequired(true)
                )
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const currentSetting = isEphemeral(user.id);
        const components = isInteraction ? [createShareRow()] : [];

        let sub = null;
        let enabled = null;

        if (isInteraction) {
            sub = messageOrInteraction.options.getSubcommand();
            if (sub === 'ephemeral') {
                enabled = messageOrInteraction.options.getBoolean('enabled');
            }
        } else {
            sub = args[0]?.toLowerCase() || 'view';
            if (sub === 'ephemeral' || sub === 'an' || sub === 'hidden') {
                sub = 'ephemeral';
                const val = args[1]?.toLowerCase();
                if (val === 'on' || val === 'true' || val === '1') {
                    enabled = true;
                } else if (val === 'off' || val === 'false' || val === '0') {
                    enabled = false;
                } else {
                    enabled = !currentSetting;
                }
            }
        }

        if (sub === 'ephemeral' && enabled !== null) {
            await setEphemeral(user.id, enabled);
            const statusText = enabled ? 'only you can see (ephemeral)' : 'public to channel';
            const replyContent = `slash replies set to: **${statusText}**`;

            return isInteraction
                ? messageOrInteraction.reply({ content: replyContent, components, ephemeral: true })
                : messageOrInteraction.reply(replyContent);
        }

        // View current settings
        const statusDisplay = currentSetting ? 'only you can see (ephemeral)' : 'public to channel';
        const embed = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle(`settings for ${user.username}`)
            .setDescription(
                `slash command replies: **${statusDisplay}**\n\n` +
                `to change:\n` +
                `• \`/settings ephemeral enabled:true/false\`\n` +
                `• \`f settings ephemeral on/off\``
            );

        return isInteraction
            ? messageOrInteraction.reply({ embeds: [embed], components, ephemeral: true })
            : messageOrInteraction.reply({ embeds: [embed] });
    }
};
