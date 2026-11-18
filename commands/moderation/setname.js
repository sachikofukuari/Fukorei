const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "setname",
    category: "Moderation",
    description: "change voice or text channel name",
    data: new SlashCommandBuilder()
        .setName('setname')
        .setDescription('change voice or text channel name')
        .addSubcommand(sub =>
            sub.setName('text')
                .setDescription('change text channel name')
                .addStringOption(opt =>
                    opt.setName('name')
                        .setDescription('new name')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('vc')
                .setDescription('change voice channel name')
                .addStringOption(opt =>
                    opt.setName('name')
                        .setDescription('new name')
                        .setRequired(true)
                )
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const member = messageOrInteraction.member;
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const channel = messageOrInteraction.channel;

        if (!member?.permissionsIn(channel).has(PermissionFlagsBits.Administrator)) return;

        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        let type = null;
        let newname = null;

        if (isInteraction) {
            type = messageOrInteraction.options.getSubcommand();
            newname = messageOrInteraction.options.getString('name');
        } else {
            type = args[0]?.toLowerCase();
            newname = args.slice(1).join(" ");
        }

        if (type === "voice" || type === "vc") {
            const vcChannel = member.voice?.channel;
            if (!vcChannel) {
                const err = "you need to be in a voice channel!";
                return isInteraction
                    ? messageOrInteraction.reply({ content: err, ephemeral: true })
                    : messageOrInteraction.reply(err);
            }
            if (!newname) {
                const err = "you need to specify a new name!";
                return isInteraction
                    ? messageOrInteraction.reply({ content: err, ephemeral: true })
                    : messageOrInteraction.reply(err);
            }

            try {
                await vcChannel.setName(newname);
                const replyMsg = `channel name changed to ${newname}`;
                return isInteraction
                    ? messageOrInteraction.reply({ content: replyMsg, components, ephemeral })
                    : messageOrInteraction.reply(replyMsg);
            } catch (err) {
                console.error(err);
                const fail = "failed to change channel name!";
                return isInteraction
                    ? messageOrInteraction.reply({ content: fail, ephemeral: true })
                    : messageOrInteraction.reply(fail);
            }
        }

        if (type === "text") {
            if (!newname) {
                const err = "you need to specify a new name!";
                return isInteraction
                    ? messageOrInteraction.reply({ content: err, ephemeral: true })
                    : messageOrInteraction.reply(err);
            }

            try {
                await channel.setName(newname);
                const replyMsg = `channel name changed to ${newname}`;
                return isInteraction
                    ? messageOrInteraction.reply({ content: replyMsg, components, ephemeral })
                    : messageOrInteraction.reply(replyMsg);
            } catch (err) {
                console.error(err);
                const fail = "failed to change channel name!";
                return isInteraction
                    ? messageOrInteraction.reply({ content: fail, ephemeral: true })
                    : messageOrInteraction.reply(fail);
            }
        }

        if (!type) {
            const err = "you need to specify a channel type (vc/text)!";
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        const missing = "missing arguments! ```ex: f setname vc/text```";
        return isInteraction
            ? messageOrInteraction.reply({ content: missing, ephemeral: true })
            : messageOrInteraction.reply(missing);
    }
};
