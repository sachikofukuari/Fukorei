const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const moment = require('moment');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'serverinfo',
    aliases: ['serverinf', 'svinf'],
    category: 'Utility',
    description: 'shows some info about the server!',
    data: new SlashCommandBuilder()
        .setName('serverinfo')
        .setDescription('shows some info about the server!'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const guild = messageOrInteraction.guild;
        if (!guild) return;

        let botcount = 0;
        guild.members.cache.forEach(m => {
            if (m.user.bot) botcount++;
        });

        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const member = isInteraction ? messageOrInteraction.member : messageOrInteraction.member;

        const authorTag = author.discriminator && author.discriminator !== '0'
            ? `${author.username}#${author.discriminator}`
            : author.tag || author.username;

        const serverinf = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle(`server info for ${guild.name}`)
            .addFields(
                { name: "created at:", value: `${moment(guild.createdAt)}`, inline: true },
                { name: "you joined the server at:", value: `${moment(member?.joinedAt).format('ddd, DD/MM/YYYY')}`, inline: true },
                { name: "total members count:", value: `${guild.memberCount - botcount} (${botcount} bots)`, inline: false }
            )
            .setFooter({
                text: `requested by ${authorTag}`,
                iconURL: author.displayAvatarURL({ dynamic: true })
            });

        if (isInteraction) {
            const ephemeral = isEphemeral(author.id);
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ embeds: [serverinf], components, ephemeral });
        } else {
            messageOrInteraction.reply({ embeds: [serverinf] });
        }
    }
};
