const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');

module.exports = {
    name: 'announce',
    category: 'Moderation',
    description: 'announce in the announcements channel',
    data: new SlashCommandBuilder()
        .setName('announce')
        .setDescription('announce in the announcements channel')
        .addStringOption(opt =>
            opt.setName('message')
                .setDescription('message to announce')
                .setRequired(true)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;

        if (!guild || !member) return;
        if (!member.permissionsIn(messageOrInteraction.channel).has(PermissionFlagsBits.Administrator)) return;

        const announceChannel = guild.channels.cache.find(c => c.name === "announcements");
        if (!announceChannel) {
            const noChan = "no announcements channel found!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noChan, ephemeral: true })
                : messageOrInteraction.reply(noChan);
        }

        let content = null;
        if (isInteraction) {
            content = messageOrInteraction.options.getString('message');
        } else {
            content = args.join(" ");
        }

        if (!content) {
            const noContent = "what do you want me to announce <:mikewhat:806372341629976586>";
            return isInteraction
                ? messageOrInteraction.reply({ content: noContent, ephemeral: true })
                : messageOrInteraction.reply(noContent);
        }

        await announceChannel.send(content);

        if (isInteraction) {
            await messageOrInteraction.reply({ content: 'announced!', ephemeral: true });
        } else {
            await messageOrInteraction.delete().catch(() => {});
        }
    }
};
