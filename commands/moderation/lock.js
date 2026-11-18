const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'lock',
    category: 'Moderation',
    description: 'Locks the specified channel!',
    data: new SlashCommandBuilder()
        .setName('lock')
        .setDescription('Locks the specified channel!')
        .addChannelOption(opt =>
            opt.setName('channel')
                .setDescription('channel to lock')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(false)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        if (!guild || !member) return;

        if (!member.permissionsIn(messageOrInteraction.channel).has(PermissionFlagsBits.Administrator)) {
            const noPerm = 'm tuổi gì mà đòi lock?';
            return isInteraction
                ? messageOrInteraction.reply({ content: noPerm, ephemeral: true })
                : messageOrInteraction.reply(noPerm);
        }

        const role = guild.roles.everyone;
        let channel;
        if (isInteraction) {
            channel = messageOrInteraction.options.getChannel('channel') || messageOrInteraction.channel;
        } else {
            channel = messageOrInteraction.mentions.channels.first() || guild.channels.cache.get(args?.[0]) || messageOrInteraction.channel;
        }

        const currentPerms = channel.permissionsFor(guild.id);
        if (currentPerms && currentPerms.has(PermissionFlagsBits.SendMessages) === false) {
            const alreadyLocked = `${channel} is already locked!`;
            return isInteraction
                ? messageOrInteraction.reply({ content: alreadyLocked, ephemeral: true })
                : messageOrInteraction.reply(alreadyLocked);
        }

        try {
            await channel.permissionOverwrites.edit(role, { SendMessages: false });
            const lockedMsg = `djt me chúng mày im tất hộ bố`;
            if (isInteraction) {
                const components = ephemeral ? [createShareRow()] : [];
                await messageOrInteraction.reply({ content: lockedMsg, components, ephemeral });
            } else {
                await messageOrInteraction.reply(lockedMsg);
            }
        } catch (error) {
            console.error('Error locking channel:', error);
        }
    }
};
