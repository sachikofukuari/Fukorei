const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
} = require('discord.js');
const {
    getAllTriggers,
    setTriggerEnabled,
    toggleTrigger,
    addTrigger,
    deleteTrigger,
} = require('../../utils/triggerManager');
const { isOwner } = require('../../utils/adminManager');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

const PAGE_SIZE = 15;

/**
 * Formats one trigger line cleanly for the Embed description.
 */
function formatTriggerLine(trig) {
    const icon = trig.enabled ? '🟢' : '🔴';
    const tag = trig.specialAction
        ? 'special'
        : (trig.phrases.length > 1
            ? `${trig.phrases.length} phrases`
            : (trig.isBuiltin ? 'built-in' : 'custom'));

    const previewList = trig.phrases.slice(0, 3).map(p => `\`${p}\``).join(', ');
    const more = trig.phrases.length > 3 ? ` (+${trig.phrases.length - 3})` : '';
    const line = `${icon} \`${trig.name}\` *(${tag})* — ${previewList}${more}`;
    return line.length > 220 ? line.slice(0, 217) + '...' : line;
}

/**
 * Builds Embed + interactive controls for a given page of triggers.
 */
function buildTriggerPanelView(page = 0, statusBanner = null, includeShare = false, disabled = false) {
    const allTriggers = getAllTriggers();
    const totalPages = Math.max(1, Math.ceil(allTriggers.length / PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = allTriggers.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    let onCount = 0;
    for (const t of allTriggers) {
        if (t.enabled) onCount++;
    }
    const offCount = allTriggers.length - onCount;

    const lines = slice.map(formatTriggerLine);
    const bodyText = lines.length > 0 ? lines.join('\n') : '*chưa có trigger nào.*';
    const description = statusBanner ? `${statusBanner}\n\n${bodyText}` : bodyText;

    const embed = new EmbedBuilder()
        .setColor('#ddbec3')
        .setTitle(`⚡ Trigger Manager (🟢 ON: ${onCount} • 🔴 OFF: ${offCount} • Total: ${allTriggers.length})`)
        .setDescription(description.slice(0, 4096))
        .setFooter({ text: `Page ${safePage + 1}/${totalPages} • Chọn trigger để Bật/Tắt hoặc Xoá, hoặc bấm ➕ Tạo mới` })
        .setTimestamp();

    const components = [];

    if (slice.length > 0) {
        const toggleOptions = slice.slice(0, 25).map(t => {
            const stateHint = t.enabled ? 'ON -> TẮT' : 'OFF -> BẬT';
            const phraseSample = t.phrases.slice(0, 2).join(', ');
            return {
                label: t.name.slice(0, 100),
                value: t.name,
                description: `${stateHint} • ${phraseSample}`.slice(0, 100),
                emoji: t.enabled ? '🟢' : '🔴',
            };
        });

        components.push(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId('trig_toggle_select')
                    .setPlaceholder('🔀 Chọn 1 hoặc nhiều trigger để Bật/Tắt...')
                    .setMinValues(1)
                    .setMaxValues(toggleOptions.length)
                    .setDisabled(disabled)
                    .addOptions(toggleOptions)
            )
        );

        const deleteOptions = slice.slice(0, 25).map(t => {
            const phraseSample = t.phrases.slice(0, 2).join(', ');
            return {
                label: t.name.slice(0, 100),
                value: t.name,
                description: `Xoá: ${phraseSample}`.slice(0, 100),
                emoji: '🗑️',
            };
        });

        components.push(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId('trig_delete_select')
                    .setPlaceholder('🗑️ Chọn trigger để xoá...')
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setDisabled(disabled)
                    .addOptions(deleteOptions)
            )
        );
    }

    const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('trig_prev')
            .setLabel('◀')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || safePage === 0),
        new ButtonBuilder()
            .setCustomId('trig_page_info')
            .setLabel(`Page ${safePage + 1}/${totalPages}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId('trig_next')
            .setLabel('▶')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(disabled || safePage >= totalPages - 1),
        new ButtonBuilder()
            .setCustomId('trig_create_modal')
            .setLabel('Tạo mới')
            .setEmoji('➕')
            .setStyle(ButtonStyle.Success)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId('trig_refresh')
            .setLabel('Refresh')
            .setEmoji('🔄')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled)
    );
    components.push(buttonRow);

    if (includeShare) {
        components.push(createShareRow());
    }

    return { embed, components, totalPages, safePage };
}

/**
 * Displays the interactive Trigger Manager panel with toggle, delete, and create-modal controls.
 */
async function showTriggerPanel(messageOrInteraction, author, isInteraction, ephemeral) {
    let currentPage = 0;
    let lastBanner = null;
    const includeShare = Boolean(isInteraction && ephemeral);

    const initialView = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);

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

        if (compInt.customId === 'trig_prev') {
            currentPage = Math.max(0, currentPage - 1);
            lastBanner = null;
            const view = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);
            return compInt.update({ embeds: [view.embed], components: view.components });
        }

        if (compInt.customId === 'trig_next') {
            const totalPages = Math.max(1, Math.ceil(getAllTriggers().length / PAGE_SIZE));
            currentPage = Math.min(totalPages - 1, currentPage + 1);
            lastBanner = null;
            const view = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);
            return compInt.update({ embeds: [view.embed], components: view.components });
        }

        if (compInt.customId === 'trig_refresh') {
            lastBanner = '🔄 **Đã làm mới danh sách trigger.**';
            const view = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);
            currentPage = view.safePage;
            return compInt.update({ embeds: [view.embed], components: view.components });
        }

        if (compInt.isStringSelectMenu() && compInt.customId === 'trig_toggle_select') {
            await compInt.deferUpdate();
            try {
                const changes = [];
                for (const name of compInt.values) {
                    const res = await toggleTrigger(name);
                    if (res.success) {
                        changes.push(`${res.trigger.enabled ? '🟢' : '🔴'} \`${res.trigger.name}\` → **${res.trigger.enabled ? 'ON' : 'OFF'}**`);
                    }
                }
                lastBanner = changes.length ? `✅ **Đã cập nhật:** ${changes.join(' • ')}` : '⚠️ Không có thay đổi.';
            } catch (err) {
                console.error('Error toggling trigger in panel:', err);
                lastBanner = `❌ Lỗi khi cập nhật trigger: ${err.message}`;
            }
            const view = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);
            return compInt.editReply({ embeds: [view.embed], components: view.components }).catch(() => {});
        }

        if (compInt.isStringSelectMenu() && compInt.customId === 'trig_delete_select') {
            await compInt.deferUpdate();
            try {
                const targetName = compInt.values[0];
                const res = await deleteTrigger(targetName);
                lastBanner = res.success
                    ? `🗑️ **Đã xoá trigger:** \`${res.trigger.name}\``
                    : `❌ ${res.error}`;
            } catch (err) {
                console.error('Error deleting trigger in panel:', err);
                lastBanner = `❌ Lỗi khi xoá trigger: ${err.message}`;
            }

            const totalPagesAfter = Math.max(1, Math.ceil(getAllTriggers().length / PAGE_SIZE));
            currentPage = Math.min(currentPage, totalPagesAfter - 1);

            const view = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);
            return compInt.editReply({ embeds: [view.embed], components: view.components }).catch(() => {});
        }

        if (compInt.isButton() && compInt.customId === 'trig_create_modal') {
            const modalId = `trig_modal_${panelMessage.id}_${Date.now()}`;
            const modal = new ModalBuilder()
                .setCustomId(modalId)
                .setTitle('➕ Tạo Trigger Mới');

            const nameInput = new TextInputBuilder()
                .setCustomId('trig_name')
                .setLabel('Tên chung cho trigger (vd: chao_hoi)')
                .setPlaceholder('chao_hoi')
                .setStyle(TextInputStyle.Short)
                .setMaxLength(40)
                .setRequired(true);

            const phrasesInput = new TextInputBuilder()
                .setCustomId('trig_phrases')
                .setLabel('Các câu kích hoạt (cách nhau bởi dấu phẩy)')
                .setPlaceholder('chào bot, hi bot, alo bot')
                .setStyle(TextInputStyle.Short)
                .setMaxLength(300)
                .setRequired(true);

            const responseInput = new TextInputBuilder()
                .setCustomId('trig_response')
                .setLabel('Nội dung bot sẽ trả lời')
                .setPlaceholder('hello fen!')
                .setStyle(TextInputStyle.Paragraph)
                .setMaxLength(1800)
                .setRequired(true);

            modal.addComponents(
                new ActionRowBuilder().addComponents(nameInput),
                new ActionRowBuilder().addComponents(phrasesInput),
                new ActionRowBuilder().addComponents(responseInput)
            );

            await compInt.showModal(modal);

            try {
                const modalInt = await compInt.awaitModalSubmit({
                    filter: (m) => m.customId === modalId && m.user.id === author.id,
                    time: 120000,
                });

                const rawName = modalInt.fields.getTextInputValue('trig_name');
                const rawPhrases = modalInt.fields.getTextInputValue('trig_phrases');
                const rawResponse = modalInt.fields.getTextInputValue('trig_response');

                const addRes = await addTrigger(rawName, rawPhrases, rawResponse, author.username);
                if (!addRes.success) {
                    return modalInt.reply({ content: `❌ ${addRes.error}`, ephemeral: true });
                }

                await modalInt.reply({
                    content: `✅ Đã ${addRes.isNew ? 'tạo' : 'cập nhật'} trigger \`${addRes.trigger.name}\` (${addRes.trigger.phrases.length} phrase).`,
                    ephemeral: true,
                });

                lastBanner = `➕ **Đã ${addRes.isNew ? 'tạo' : 'cập nhật'}:** \`${addRes.trigger.name}\` (${addRes.trigger.phrases.map(p => `\`${p}\``).join(', ')})`;
                const view = buildTriggerPanelView(currentPage, lastBanner, includeShare, false);

                if (isInteraction) {
                    await messageOrInteraction.editReply({ embeds: [view.embed], components: view.components }).catch(() => {});
                } else {
                    await panelMessage.edit({ embeds: [view.embed], components: view.components }).catch(() => {});
                }
            } catch {
                // Modal timed out or cancelled
            }
        }
    });

    collector.on('end', async () => {
        try {
            const disabledView = buildTriggerPanelView(currentPage, lastBanner, includeShare, true);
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
    name: 'trigger',
    aliases: ['trig', 'customtrigger', 'triggers'],
    category: 'Developer',
    description: 'manage cmdswithoutprfx triggers (toggle, delete, create)',
    data: new SlashCommandBuilder()
        .setName('trigger')
        .setDescription('manage cmdswithoutprfx triggers')
        .addSubcommand(sub =>
            sub.setName('panel')
                .setDescription('open interactive trigger manager embed')
        )
        .addSubcommand(sub =>
            sub.setName('list')
                .setDescription('show all triggers with status and interactive controls')
        )
        .addSubcommand(sub =>
            sub.setName('add')
                .setDescription('add or update a grouped trigger')
                .addStringOption(opt =>
                    opt.setName('name')
                        .setDescription('common trigger name (ex: chao_hoi)')
                        .setRequired(true)
                )
                .addStringOption(opt =>
                    opt.setName('phrases')
                        .setDescription('trigger phrases separated by comma (ex: hi bot, alo bot)')
                        .setRequired(true)
                )
                .addStringOption(opt =>
                    opt.setName('response')
                        .setDescription('bot response')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('toggle')
                .setDescription('toggle a trigger ON/OFF by name')
                .addStringOption(opt =>
                    opt.setName('name')
                        .setDescription('trigger name')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('remove')
                .setDescription('delete a trigger by name')
                .addStringOption(opt =>
                    opt.setName('name')
                        .setDescription('trigger name or phrase')
                        .setRequired(true)
                )
        ),

    buildTriggerPanelView,
    formatTriggerLine,

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;
        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        if (!isOwner(author.id)) {
            const noPerm = "you are not the bot dev!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noPerm, ephemeral: true })
                : messageOrInteraction.reply(noPerm);
        }

        let sub = null;
        let name = null;
        let phrases = null;
        let response = null;
        let explicitState = null;

        if (isInteraction) {
            sub = messageOrInteraction.options.getSubcommand();
            name = messageOrInteraction.options.getString('name');
            phrases = messageOrInteraction.options.getString('phrases');
            response = messageOrInteraction.options.getString('response');
        } else {
            sub = args[0]?.toLowerCase() || 'panel';

            if (sub === 'add') {
                const restText = args.slice(1).join(' ');
                const parts = restText.split('|').map(p => p.trim());
                if (parts.length >= 3) {
                    name = parts[0];
                    phrases = parts[1];
                    response = parts.slice(2).join(' | ');
                } else if (parts.length === 2) {
                    // Backward-compatible 2-part syntax: f trigger add <word> | <response>
                    name = parts[0];
                    phrases = parts[0];
                    response = parts[1];
                }
            } else if (sub === 'toggle') {
                name = args.slice(1).join(' ');
            } else if (sub === 'on' || sub === 'enable') {
                sub = 'toggle';
                explicitState = true;
                name = args.slice(1).join(' ');
            } else if (sub === 'off' || sub === 'disable') {
                sub = 'toggle';
                explicitState = false;
                name = args.slice(1).join(' ');
            } else if (sub === 'remove' || sub === 'del' || sub === 'delete') {
                sub = 'remove';
                name = args.slice(1).join(' ');
            }
        }

        if (sub === 'panel' || sub === 'list') {
            return showTriggerPanel(messageOrInteraction, author, isInteraction, ephemeral);
        }

        if (sub === 'add') {
            if (!name || !phrases || !response) {
                const usage = "usage: `f trigger add <tên_chung> | <câu 1, câu 2> | <câu trả lời>` (hoặc `f trigger` để mở panel)";
                return isInteraction
                    ? messageOrInteraction.reply({ content: usage, components, ephemeral: true })
                    : messageOrInteraction.reply(usage);
            }

            try {
                const result = await addTrigger(name, phrases, response, author.username);
                if (!result.success) {
                    return isInteraction
                        ? messageOrInteraction.reply({ content: `❌ ${result.error}`, components, ephemeral: true })
                        : messageOrInteraction.reply(`❌ ${result.error}`);
                }

                const t = result.trigger;
                const replyText = result.isNew
                    ? `✅ created trigger \`${t.name}\` (${t.phrases.map(p => `\`${p}\``).join(', ')}) -> ${t.response}`
                    : `✅ updated trigger \`${t.name}\` (${t.phrases.map(p => `\`${p}\``).join(', ')}) -> ${t.response}`;

                return isInteraction
                    ? messageOrInteraction.reply({ content: replyText, components, ephemeral })
                    : messageOrInteraction.reply(replyText);
            } catch (err) {
                console.error(err);
                const errText = "error adding trigger: " + err.message;
                return isInteraction
                    ? messageOrInteraction.reply({ content: errText, ephemeral: true })
                    : messageOrInteraction.reply(errText);
            }
        }

        if (sub === 'toggle') {
            if (!name) {
                const usage = "missing trigger name! `ex: f trigger toggle who_asked`";
                return isInteraction
                    ? messageOrInteraction.reply({ content: usage, ephemeral: true })
                    : messageOrInteraction.reply(usage);
            }

            try {
                const res = explicitState === null
                    ? await toggleTrigger(name)
                    : await setTriggerEnabled(name, explicitState);

                if (!res.success) {
                    return isInteraction
                        ? messageOrInteraction.reply({ content: `❌ ${res.error}`, components, ephemeral: true })
                        : messageOrInteraction.reply(`❌ ${res.error}`);
                }

                const replyText = `${res.trigger.enabled ? '🟢' : '🔴'} trigger \`${res.trigger.name}\` is now **${res.trigger.enabled ? 'ON' : 'OFF'}**.`;
                return isInteraction
                    ? messageOrInteraction.reply({ content: replyText, components, ephemeral })
                    : messageOrInteraction.reply(replyText);
            } catch (err) {
                console.error(err);
                const errText = "error toggling trigger: " + err.message;
                return isInteraction
                    ? messageOrInteraction.reply({ content: errText, ephemeral: true })
                    : messageOrInteraction.reply(errText);
            }
        }

        if (sub === 'remove') {
            if (!name) {
                const usage = "missing trigger name! `ex: f trigger del <name>`";
                return isInteraction
                    ? messageOrInteraction.reply({ content: usage, ephemeral: true })
                    : messageOrInteraction.reply(usage);
            }

            try {
                const result = await deleteTrigger(name);
                if (result.success) {
                    const successText = `🗑️ deleted trigger: \`${result.trigger.name}\``;
                    return isInteraction
                        ? messageOrInteraction.reply({ content: successText, components, ephemeral })
                        : messageOrInteraction.reply(successText);
                } else {
                    const notFoundText = `❌ ${result.error}`;
                    return isInteraction
                        ? messageOrInteraction.reply({ content: notFoundText, ephemeral: true })
                        : messageOrInteraction.reply(notFoundText);
                }
            } catch (err) {
                console.error(err);
                const errText = "error deleting trigger: " + err.message;
                return isInteraction
                    ? messageOrInteraction.reply({ content: errText, ephemeral: true })
                    : messageOrInteraction.reply(errText);
            }
        }

        const guide = "usage: `f trigger` (mở panel), `f trigger add <name> | <phrases> | <response>`, `f trigger toggle <name>`, `f trigger del <name>`";
        return isInteraction
            ? messageOrInteraction.reply({ content: guide, components, ephemeral: true })
            : messageOrInteraction.reply(guide);
    }
};
