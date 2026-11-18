const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');

module.exports = {
    name: "say",
    category: "Moderation",
    description: "say a message",
    data: new SlashCommandBuilder()
        .setName('say')
        .setDescription('say a message')
        .addStringOption(opt =>
            opt.setName('message')
                .setDescription('message to say')
                .setRequired(true)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const member = messageOrInteraction.member;
        const channel = messageOrInteraction.channel;

        if (!member?.permissionsIn(channel).has(PermissionFlagsBits.Administrator)) return;

        let content = null;
        if (isInteraction) {
            content = messageOrInteraction.options.getString('message');
        } else {
            content = args.join(" ");
        }

        if (!content) {
            const empty = "what do you want me to say <:mikewhat:806372341629976586>";
            return isInteraction
                ? messageOrInteraction.reply({ content: empty, ephemeral: true })
                : channel.send(empty);
        }

        if (isInteraction) {
            await messageOrInteraction.reply({ content: 'said!', ephemeral: true });
            await channel.send(content);
        } else {
            await messageOrInteraction.delete().catch(() => {});
            await channel.send(content);
        }
    }
};
