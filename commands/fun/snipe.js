const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "snipe",
    category: "Fun",
    description: "snipe",
    data: new SlashCommandBuilder()
        .setName('snipe')
        .setDescription('snipe'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const channelId = messageOrInteraction.channelId || messageOrInteraction.channel?.id;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        const msg = client.snipes.get(channelId);
        if (!msg) {
            const noMsg = 'no message deleted';
            return isInteraction
                ? messageOrInteraction.reply({ content: noMsg, ephemeral: true })
                : messageOrInteraction.channel.send(noMsg);
        }

        const embed = new EmbedBuilder()
            .setTitle(`${msg.author?.username || 'user'} sent:`)
            .setColor("#ddbec3")
            .setDescription(`${msg.message || ''}`)
            .setTimestamp(msg.created || new Date())
            .setFooter({
                text: `|`,
                iconURL: msg.author?.displayAvatarURL ? msg.author.displayAvatarURL() : null
            });

        if (msg.image) embed.setImage(msg.image);

        if (isInteraction) {
            await messageOrInteraction.reply({ embeds: [embed], components, ephemeral });
        } else {
            messageOrInteraction.channel.send({ embeds: [embed] });
        }
    }
};
