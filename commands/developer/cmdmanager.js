const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js');
const {
    isOwner,
    isCommandDisabled,
    disableCommand,
    enableCommand,
    PROTECTED_COMMANDS,
} = require('../../utils/adminManager');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

const PAGE_SIZE = 20;

/**
 * Collects unique user-facing commands sorted by category and name.
 * @param {import('discord.js').Client} client
 */
function getManageableCommands(client) {
    const seen = new Set();
    const list = [];
    for (const cmd of client.commands.values()) {
        if (!cmd || !cmd.name) continue;
        if (cmd.name === 'cmdswithoutprfx' || cmd.name === 'cmds') continue;
        if (seen.has(cmd.name)) continue;
        seen.add(cmd.name);
        list.push(cmd);
    }

    return list.sort((a, b) => {
        const catA = String(a.category || 'Other');
        const catB = String(b.category || 'Other');
        if (catA !== catB) return catA.localeCompare(catB);
        return a.name.localeCompare(b.name);
    });
}

/**
 * Builds the Embed + Component rows for a given page of commands.
 */
function buildCommandPanelView(client, page = 0, statusBanner = null, includeShare = false, disabled = false) {
    const allCommands = getManageableCommands(client);
    const totalPages = Math.max(1, Math.ceil(allCommands.length / PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = allCommands.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    let offCount = 0;
    for (const c of allCommands) {
        if (!PROTECTED_COMMANDS.has(c.name) && isCommandDisabled(c.name)) {
            offCount++;
        }
    }
    const onCount = allCommands.length - offCount;

    const lines = slice.map((c) => {
        const cat = c.category || 'other';
        if (PROTECTED_COMMANDS.has(c.name)) {
            return `\`[locked]\` \`${c.name}\` (${cat})`;
        }
        if (isCommandDisabled(c.name)) {
            return `\`[off]\` \`${c.name}\` (${cat})`;
        }
        return `\`[on]\` \`${c.name}\` (${cat})`;
    });

    const body = statusBanner
        ? `${statusBanner}\n\n${lines.join('\n')}`
        : lines.join('\n');

    const embed = new EmbedBuilder()
        .setColor('#ddbec3')
        .setTitle(`commands (${onCount} on, ${offCount} off)`)
        .setDescription(body.slice(0, 4096) || 'no commands loaded.')
        .setFooter({ text: `page ${safePage + 1}/${totalPages} • pick commands below to toggle` })
        .setTimestamp();

    const components = [];
    const toggleableOnPage = slice.filter(c => !PROTECTED_COMMANDS.has(c.name));

    if (toggleableOnPage.length > 0) {
        const selectOptions = toggleableOnPage.slice(0, 25).map(c => {
            const isOff = isCommandDisabled(c.name);
            const actionHint = isOff ? 'off -> on' : 'on -> off';
            const desc = `${actionHint} • ${c.description || ''}`.slice(0, 100);
            return {
                label: c.name.slice(0, 100),
                value: c.name,
                description: desc,
            };
        });

        const selectMenu = new StringSelectMenuBuilder()
            .setCustomId('cmd_toggle_select')
            .setPlaceholder('select commands to toggle')
            .setMinValues(1)
            .setMaxValues(selectOptions.length)
            .setDisabled(disabled)
            .addOptions(selectOptions);

        components.push(new ActionRowBuilder().addComponents(selectMenu));
    }

    const navRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('cmd_prev')
            .setLabel('prev')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || safePage === 0),
        new ButtonBuilder()
            .setCustomId('cmd_page_info')
            .setLabel(`${safePage + 1}/${totalPages}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId('cmd_next')
            .setLabel('next')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || safePage >= totalPages - 1),
        new ButtonBuilder()
            .setCustomId('cmd_refresh')
            .setLabel('refresh')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled)
    );
    components.push(navRow);

    if (includeShare) {
        components.push(createShareRow());
    }

    return { embed, components, totalPages, safePage };
}

/**
 * Displays the interactive command manager panel and attaches a 3-minute collector.
 */
async function showCommandPanel(client, messageOrInteraction, author, isInteraction, ephemeral) {
    let currentPage = 0;
    let lastBanner = null;
    const includeShare = Boolean(isInteraction && ephemeral);

    const initialView = buildCommandPanelView(client, currentPage, lastBanner, includeShare, false);

    let panelMessage;
    if (isInteraction) {
        panelMessage = await messageOrInteraction.reply({
            embeds: [initialView.embed],
            components: initialView.components,
            ephemeral,
            fetchReply: true,
        });
    } else {
        panelMessage = await messageOrInteraction.reply({
            embeds: [initialView.embed],
            components: initialView.components,
        });
    }

    if (!panelMessage || !panelMessage.createMessageComponentCollector) return panelMessage;

    const collector = panelMessage.createMessageComponentCollector({
        time: 180000,
    });

    collector.on('collect', async (compInt) => {
        if (compInt.customId === 'send_to_channel' || compInt.customId === 'sent_to_channel_done') {
            return;
        }

        if (!isOwner(compInt.user.id)) {
            return compInt.reply({ content: 'you are not the bot dev!', ephemeral: true });
        }

        if (compInt.customId === 'cmd_prev') {
            currentPage = Math.max(0, currentPage - 1);
            lastBanner = null;
            const view = buildCommandPanelView(client, currentPage, lastBanner, includeShare, false);
            return compInt.update({ embeds: [view.embed], components: view.components });
        }

        if (compInt.customId === 'cmd_next') {
            const totalPages = Math.max(1, Math.ceil(getManageableCommands(client).length / PAGE_SIZE));
            currentPage = Math.min(totalPages - 1, currentPage + 1);
            lastBanner = null;
            const view = buildCommandPanelView(client, currentPage, lastBanner, includeShare, false);
            return compInt.update({ embeds: [view.embed], components: view.components });
        }

        if (compInt.customId === 'cmd_refresh') {
            lastBanner = 'refreshed.';
            const view = buildCommandPanelView(client, currentPage, lastBanner, includeShare, false);
            currentPage = view.safePage;
            return compInt.update({ embeds: [view.embed], components: view.components });
        }

        if (compInt.isStringSelectMenu() && compInt.customId === 'cmd_toggle_select') {
            await compInt.deferUpdate();
            try {
                const toggledResults = [];
                for (const cmdName of compInt.values) {
                    if (isCommandDisabled(cmdName)) {
                        const res = await enableCommand(cmdName);
                        if (res.success) toggledResults.push(`\`${cmdName}\` -> on`);
                    } else {
                        const res = await disableCommand(cmdName, author.username, 'toggled off in panel');
                        if (res.success) toggledResults.push(`\`${cmdName}\` -> off`);
                    }
                }

                lastBanner = toggledResults.length
                    ? `toggled: ${toggledResults.join(', ')}`
                    : 'no changes.';
            } catch (err) {
                console.error('Error toggling command in panel:', err);
                lastBanner = `failed: ${err.message}`;
            }

            const view = buildCommandPanelView(client, currentPage, lastBanner, includeShare, false);
            return compInt.editReply({ embeds: [view.embed], components: view.components }).catch(() => {});
        }
    });

    collector.on('end', async () => {
        try {
            const disabledView = buildCommandPanelView(client, currentPage, lastBanner, includeShare, true);
            if (isInteraction) {
                await messageOrInteraction.editReply({ embeds: [disabledView.embed], components: disabledView.components }).catch(() => {});
            } else {
                await panelMessage.edit({ embeds: [disabledView.embed], components: disabledView.components }).catch(() => {});
            }
        } catch {}
    });

    return panelMessage;
}

module.exports = {
    name: 'cmd',
    aliases: ['command', 'cmds', 'commands'],
    category: 'Developer',
    description: 'enable or disable commands',
    data: new SlashCommandBuilder()
        .setName('cmd')
        .setDescription('enable or disable commands')
        .addSubcommand(sub =>
            sub.setName('panel')
                .setDescription('open command toggle panel')
        )
        .addSubcommand(sub =>
            sub.setName('disable')
                .setDescription('disable a command')
                .addStringOption(opt =>
                    opt.setName('command')
                        .setDescription('command name')
                        .setRequired(true)
                )
                .addStringOption(opt =>
                    opt.setName('reason')
                        .setDescription('reason')
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub.setName('enable')
                .setDescription('enable a command')
                .addStringOption(opt =>
                    opt.setName('command')
                        .setDescription('command name')
                        .setRequired(true)
                )
        ),

    buildCommandPanelView,
    getManageableCommands,

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        if (!isOwner(author.id)) {
            const noPerm = 'you are not the bot dev!';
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
            action = args[0]?.toLowerCase() || 'panel';
            cmdName = args[1]?.toLowerCase().trim();
            reason = args.slice(2).join(' ');

            if (action === 'off') action = 'disable';
            if (action === 'on') action = 'enable';
        }

        if (action === 'panel') {
            return showCommandPanel(client, messageOrInteraction, author, isInteraction, ephemeral);
        }

        if (action !== 'disable' && action !== 'enable') {
            const usage = 'usage: `f cmd` (panel), `f cmd disable <name> [reason]`, `f cmd enable <name>`';
            return isInteraction
                ? messageOrInteraction.reply({ content: usage, components, ephemeral: true })
                : messageOrInteraction.reply(usage);
        }

        if (!cmdName) {
            const missing = 'missing command name!';
            return isInteraction
                ? messageOrInteraction.reply({ content: missing, components, ephemeral: true })
                : messageOrInteraction.reply(missing);
        }

        const targetCmd = client.commands.get(cmdName) || client.commands.get(client.aliases.get(cmdName));
        const resolvedName = targetCmd ? targetCmd.name : cmdName;

        if (action === 'disable') {
            const result = await disableCommand(resolvedName, author.username, reason || 'disabled by owner');
            if (!result.success) {
                return isInteraction
                    ? messageOrInteraction.reply({ content: `${result.error}`, components, ephemeral: true })
                    : messageOrInteraction.reply(`${result.error}`);
            }

            const msg = `disabled \`${resolvedName}\`.`;
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, components, ephemeral })
                : messageOrInteraction.reply(msg);
        }

        if (action === 'enable') {
            const result = await enableCommand(resolvedName);
            if (!result.success) {
                return isInteraction
                    ? messageOrInteraction.reply({ content: `${result.error}`, components, ephemeral: true })
                    : messageOrInteraction.reply(`${result.error}`);
            }

            const msg = `enabled \`${resolvedName}\`.`;
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, components, ephemeral })
                : messageOrInteraction.reply(msg);
        }
    }
};
