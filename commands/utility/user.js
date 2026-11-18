const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const moment = require('moment');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "user",
    aliases: ["userinfo", "userinf"],
    category: "Utility",
    description: "shows some info about the user!",
    data: new SlashCommandBuilder()
        .setName('user')
        .setDescription('shows some info about the user!')
        .addUserOption(opt =>
            opt.setName('target')
                .setDescription('user to view info')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        let targetUser;

        if (isInteraction) {
            targetUser = messageOrInteraction.options.getUser('target') || messageOrInteraction.user;
        } else {
            targetUser = messageOrInteraction.mentions.users.first() || messageOrInteraction.author;
        }

        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;

        const userTag = targetUser.discriminator && targetUser.discriminator !== '0'
            ? `${targetUser.username}#${targetUser.discriminator}`
            : targetUser.tag || targetUser.username;

        const authorTag = author.discriminator && author.discriminator !== '0'
            ? `${author.username}#${author.discriminator}`
            : author.tag || author.username;

        const userinfo = new EmbedBuilder()
            .setColor("#ddbec3")
            .addFields(
                { name: "Username:", value: userTag, inline: true },
                { name: "User ID:", value: targetUser.id, inline: true },
                { name: "Created At:", value: moment(targetUser.createdAt).format('ddd, DD/MM/YYYY'), inline: false }
            )
            .setFooter({
                text: `requested by ${authorTag}`,
                iconURL: author.displayAvatarURL({ dynamic: true })
            });

        if (isInteraction) {
            const ephemeral = isEphemeral(author.id);
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ embeds: [userinfo], components, ephemeral });
        } else {
            messageOrInteraction.reply({ embeds: [userinfo] });
        }
    }
};
