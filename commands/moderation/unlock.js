const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'unlock',
    category: 'Moderation',
    description: 'unlocks a channel',
    data: new SlashCommandBuilder()
        .setName('unlock')
        .setDescription('unlocks a channel')
        .addChannelOption(opt =>
            opt.setName('channel')
                .setDescription('channel to unlock')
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
            const noPerm = 'm tuổi gì mà đòi unlock?';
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
        if (currentPerms && currentPerms.has(PermissionFlagsBits.SendMessages) === true) {
            const alreadyOpen = `mở rồi con gà`;
            return isInteraction
                ? messageOrInteraction.reply({ content: alreadyOpen, ephemeral: true })
                : messageOrInteraction.reply(alreadyOpen);
        }

        try {
            await channel.permissionOverwrites.edit(role, { SendMessages: true });
            const unlockedMsg = `sủa đi mấy con gà con`;
            if (isInteraction) {
                const components = ephemeral ? [createShareRow()] : [];
                await messageOrInteraction.reply({ content: unlockedMsg, components, ephemeral });
            } else {
                await messageOrInteraction.reply(unlockedMsg);
            }
        } catch (error) {
            console.error('Error unlocking channel:', error);
        }
    }
};
