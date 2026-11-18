const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const {
    isOwner,
    isBlacklisted,
    addBlacklist,
    removeBlacklist,
    getBlacklist,
    resolveUser,
} = require('../../utils/adminManager');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'blacklist',
    aliases: ['bl', 'block'],
    category: 'Developer',
    description: 'blacklist or unblacklist a user from using the bot',
    data: new SlashCommandBuilder()
        .setName('blacklist')
        .setDescription('blacklist or unblacklist a user from using the bot')
        .addSubcommand(sub =>
            sub.setName('add')
                .setDescription('blacklist a user')
                .addStringOption(opt =>
                    opt.setName('user')
                        .setDescription('mention, user ID, or username')
                        .setRequired(true)
                )
                .addStringOption(opt =>
                    opt.setName('reason')
                        .setDescription('reason for blacklist')
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub.setName('remove')
                .setDescription('unblacklist a user')
                .addStringOption(opt =>
                    opt.setName('user')
                        .setDescription('mention, user ID, or username')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('list')
                .setDescription('list all blacklisted users')
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        // Strictly verify owner
        if (!isOwner(author.id)) {
            const noPerm = "you are not the bot dev!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noPerm, ephemeral: true })
                : messageOrInteraction.reply(noPerm);
        }

        let action = null;
        let userInput = null;
        let reason = null;

        if (isInteraction) {
            action = messageOrInteraction.options.getSubcommand();
            userInput = messageOrInteraction.options.getString('user');
            reason = messageOrInteraction.options.getString('reason');
        } else {
            action = args[0]?.toLowerCase();
            userInput = args[1];
            reason = args.slice(2).join(" ");
        }

        if (!action || (action !== 'add' && action !== 'remove' && action !== 'list')) {
            const usage = "usage: `f blacklist add <mention/id/name> [reason]`, `f blacklist remove <mention/id/name>`, `f blacklist list`";
            return isInteraction
                ? messageOrInteraction.reply({ content: usage, components, ephemeral: true })
                : messageOrInteraction.reply(usage);
        }

        // List blacklisted users
        if (action === 'list') {
            const list = getBlacklist();
            if (!list.length) {
                const empty = "no users are currently blacklisted.";
                return isInteraction
                    ? messageOrInteraction.reply({ content: empty, components, ephemeral: true })
                    : messageOrInteraction.reply(empty);
            }

            const embed = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle(`🚫 Blacklisted Users (${list.length})`)
                .setDescription(
                    list.map((u, i) =>
                        `**${i + 1}.** <@${u.userId}> (\`${u.username || u.userId}\` | \`${u.userId}\`)\n└ Reason: *${u.reason}*`
                    ).join('\n\n')
                )
                .setTimestamp();

            return isInteraction
                ? messageOrInteraction.reply({ embeds: [embed], components, ephemeral })
                : messageOrInteraction.reply({ embeds: [embed] });
        }

        // Add or Remove requires a target user
        if (!userInput) {
            const missing = "please specify a user to " + action + " (mention, ID, or username)!";
            return isInteraction
                ? messageOrInteraction.reply({ content: missing, components, ephemeral: true })
                : messageOrInteraction.reply(missing);
        }

        const resolved = await resolveUser(client, guild, userInput);
        if (!resolved) {
            const notFound = `could not find user \`${userInput}\`. please provide a valid mention, ID, or username!`;
            return isInteraction
                ? messageOrInteraction.reply({ content: notFound, components, ephemeral: true })
                : messageOrInteraction.reply(notFound);
        }

        if (action === 'add') {
            const result = await addBlacklist(resolved.id, resolved.username, reason || 'none', author.username);
            if (!result.success) {
                return isInteraction
                    ? messageOrInteraction.reply({ content: `❌ ${result.error}`, components, ephemeral: true })
                    : messageOrInteraction.reply(`❌ ${result.error}`);
            }

            const msg = `✅ blacklisted **${resolved.username}** (\`${resolved.id}\`) from using the bot. (reason: *${reason || 'none'}*)`;
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, components, ephemeral })
                : messageOrInteraction.reply(msg);
        }

        if (action === 'remove') {
            const result = await removeBlacklist(resolved.id);
            if (!result.success) {
                return isInteraction
                    ? messageOrInteraction.reply({ content: `❌ ${result.error}`, components, ephemeral: true })
                    : messageOrInteraction.reply(`❌ ${result.error}`);
            }

            const msg = `✅ unblacklisted **${resolved.username}** (\`${resolved.id}\`). they can now use the bot again.`;
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, components, ephemeral })
                : messageOrInteraction.reply(msg);
        }
    }
};
