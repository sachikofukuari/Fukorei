const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const {
    isOwner,
    isCommandDisabled,
    disableCommand,
    enableCommand,
    getDisabledCommands,
    PROTECTED_COMMANDS,
} = require('../../utils/adminManager');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'cmd',
    aliases: ['command', 'cmds', 'commands'],
    category: 'Developer',
    description: 'enable or disable bot commands',
    data: new SlashCommandBuilder()
        .setName('cmd')
        .setDescription('enable or disable bot commands')
        .addSubcommand(sub =>
            sub.setName('disable')
                .setDescription('disable a command')
                .addStringOption(opt =>
                    opt.setName('command')
                        .setDescription('command name to disable')
                        .setRequired(true)
                )
                .addStringOption(opt =>
                    opt.setName('reason')
                        .setDescription('reason for disabling')
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub.setName('enable')
                .setDescription('enable a command')
                .addStringOption(opt =>
                    opt.setName('command')
                        .setDescription('command name to enable')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('list')
                .setDescription('list all disabled commands')
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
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
        let cmdName = null;
        let reason = null;

        if (isInteraction) {
            action = messageOrInteraction.options.getSubcommand();
            cmdName = messageOrInteraction.options.getString('command')?.toLowerCase().trim();
            reason = messageOrInteraction.options.getString('reason');
        } else {
            action = args[0]?.toLowerCase();
            cmdName = args[1]?.toLowerCase().trim();
            reason = args.slice(2).join(" ");

            // Aliases for subcommands
            if (action === 'off') action = 'disable';
            if (action === 'on') action = 'enable';
        }

        if (!action || (action !== 'disable' && action !== 'enable' && action !== 'list')) {
            const usage = "usage: `f cmd disable <name> [reason]`, `f cmd enable <name>`, `f cmd list`";
            return isInteraction
                ? messageOrInteraction.reply({ content: usage, components, ephemeral: true })
                : messageOrInteraction.reply(usage);
        }

        // List disabled commands
        if (action === 'list') {
            const disabledList = getDisabledCommands();
            if (!disabledList.length) {
                const empty = "all commands are currently enabled.";
                return isInteraction
                    ? messageOrInteraction.reply({ content: empty, components, ephemeral: true })
                    : messageOrInteraction.reply(empty);
            }

            const embed = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle(`🛑 Disabled Commands (${disabledList.length})`)
                .setDescription(
                    disabledList.map((c, i) =>
                        `**${i + 1}.** \`${c.commandName}\`\n└ Reason: *${c.reason}* (disabled by: ${c.disabledBy})`
                    ).join('\n\n')
                )
                .setTimestamp();

            return isInteraction
                ? messageOrInteraction.reply({ embeds: [embed], components, ephemeral })
                : messageOrInteraction.reply({ embeds: [embed] });
        }

        // Enable / Disable requires command name
        if (!cmdName) {
            const missing = "please specify the command name!";
            return isInteraction
                ? messageOrInteraction.reply({ content: missing, components, ephemeral: true })
                : messageOrInteraction.reply(missing);
        }

        // Check if command actually exists in client.commands
        const targetCmd = client.commands.get(cmdName) || client.commands.get(client.aliases.get(cmdName));
        const resolvedName = targetCmd ? targetCmd.name : cmdName;

        if (action === 'disable') {
            const result = await disableCommand(resolvedName, author.username, reason || 'disabled by owner');
            if (!result.success) {
                return isInteraction
                    ? messageOrInteraction.reply({ content: `❌ ${result.error}`, components, ephemeral: true })
                    : messageOrInteraction.reply(`❌ ${result.error}`);
            }

            const msg = `✅ command \`${resolvedName}\` has been **disabled**. users will not be able to use it.`;
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, components, ephemeral })
                : messageOrInteraction.reply(msg);
        }

        if (action === 'enable') {
            const result = await enableCommand(resolvedName);
            if (!result.success) {
                return isInteraction
                    ? messageOrInteraction.reply({ content: `❌ ${result.error}`, components, ephemeral: true })
                    : messageOrInteraction.reply(`❌ ${result.error}`);
            }

            const msg = `✅ command \`${resolvedName}\` has been **enabled**. everyone can use it again.`;
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, components, ephemeral })
                : messageOrInteraction.reply(msg);
        }
    }
};
