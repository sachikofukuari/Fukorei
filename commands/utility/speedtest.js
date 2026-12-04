const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
} = require('discord.js');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const moment = require('moment');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

function resolveSpeedtestBin() {
    const binDir = path.resolve(__dirname, '../../bin');
    let candidate = null;

    if (process.platform === 'darwin') {
        candidate = path.join(binDir, 'speedtest');
    } else if (process.platform === 'linux') {
        candidate = process.arch === 'arm64'
            ? path.join(binDir, 'speedtest-linux-arm64')
            : path.join(binDir, 'speedtest-linux-x64');
    }

    if (candidate && fs.existsSync(candidate)) {
        try {
            fs.chmodSync(candidate, 0o755);
        } catch {}
        return candidate;
    }

    return 'speedtest';
}

const SPEEDTEST_BIN = resolveSpeedtestBin();

// In-memory cache for nearby servers to avoid running blocking execSync repeatedly
let cachedServers = null;
let lastCacheTime = 0;

/**
 * Fetch top nearby speedtest servers in Vietnam for the dropdown (cached in RAM)
 */
function getNearbyServers() {
    const now = Date.now();
    if (cachedServers && cachedServers.length > 0 && (now - lastCacheTime < 6 * 3600 * 1000)) {
        return cachedServers;
    }

    try {
        const raw = execSync(`"${SPEEDTEST_BIN}" -L`, { encoding: 'utf8', timeout: 5000 });
        const lines = raw.split('\n');
        const servers = [];
        for (const line of lines) {
            const match = line.match(/^\s*(\d+)\s+(.+?)\s{2,}(.+?)\s{2,}(.+)$/);
            if (match) {
                servers.push({
                    id: match[1],
                    name: match[2].trim().slice(0, 45),
                    location: `${match[3].trim()}, ${match[4].trim()}`.slice(0, 45),
                });
                if (servers.length >= 10) break;
            }
        }
        if (servers.length > 0) {
            cachedServers = servers;
            lastCacheTime = now;
        }
        return servers;
    } catch (e) {
        console.error('Error listing speedtest servers:', e);
        return cachedServers || [];
    }
}

// Pre-warm server cache on module load
try {
    getNearbyServers();
} catch {}

/**
 * Creates the server selection dropdown row
 */
function createServerSelectRow(servers, selectedId = null, disabled = false) {
    if (!servers || !servers.length) return null;

    const options = [
        {
            label: 'Auto (Best Server in VN)',
            value: 'auto',
            description: 'Automatically select closest server based on ping',
            emoji: '⚡',
            default: selectedId === 'auto',
        },
        ...servers.map(s => ({
            label: s.name.slice(0, 100),
            value: String(s.id),
            description: s.location.slice(0, 100),
            emoji: '🖥️',
            default: String(selectedId) === String(s.id),
        })),
    ];

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId('speedtest_select_server')
        .setPlaceholder('🎯 Chọn server để speedtest...')
        .setDisabled(disabled)
        .addOptions(options.slice(0, 25));

    return new ActionRowBuilder().addComponents(selectMenu);
}

/**
 * Creates button row with Auto-start button
 */
function createStartButtonRow(disabled = false) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('speedtest_start_auto')
            .setLabel('Start (Auto Best Server)')
            .setEmoji('▶️')
            .setStyle(ButtonStyle.Success)
            .setDisabled(disabled)
    );
}

/**
 * Runs official Ookla speedtest with streaming JSON progress.
 * Throttles live UI updates to prevent hitting Discord rate limits (which previously caused huge delays).
 */
function runStreamSpeedtest(serverId = null, onProgress = () => {}) {
    return new Promise((resolve) => {
        const args = ['--format=jsonl', '--progress=yes', '--accept-license', '--accept-gdpr'];
        if (serverId && serverId !== 'auto') {
            args.push('-s', String(serverId));
        }

        const child = spawn(SPEEDTEST_BIN, args);
        let isp = 'Viettel Group';
        let server = 'Auto';
        let ping = '...';
        let download = '...';
        let upload = '...';
        let shareUrl = null;
        let lastResult = null;

        let lastNotificationTime = 0;
        const THROTTLE_MS = 2800; // Update Discord at most once every ~2.8s

        const notify = (data, force = false) => {
            const now = Date.now();
            if (force || (now - lastNotificationTime >= THROTTLE_MS)) {
                lastNotificationTime = now;
                onProgress(data);
            }
        };

        let buffer = '';
        child.stdout.on('data', (chunk) => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop();

            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const evt = JSON.parse(line);
                    if (evt.type === 'servers' && evt.servers?.length) {
                        server = `${evt.servers[0].name} (${evt.servers[0].location})`;
                    }
                    if (evt.type === 'ping' && evt.ping) {
                        ping = `${evt.ping.latency.toFixed(1)} ms`;
                        if (evt.server) server = `${evt.server.name} (${evt.server.location})`;
                        if (evt.ping.progress === 1) {
                            notify({ stage: 'ping_done', server, ping, download, upload }, true);
                        }
                    }
                    if (evt.type === 'download' && evt.download) {
                        const mbps = (evt.download.bandwidth * 8 / 1000000).toFixed(2);
                        download = `${mbps} Mbps`;
                        const pct = Math.round((evt.download.progress || 0) * 100);
                        notify({ stage: 'dl_progress', server, ping, download, upload, pct });
                    }
                    if (evt.type === 'upload' && evt.upload) {
                        const mbps = (evt.upload.bandwidth * 8 / 1000000).toFixed(2);
                        upload = `${mbps} Mbps`;
                        const pct = Math.round((evt.upload.progress || 0) * 100);
                        notify({ stage: 'ul_progress', server, ping, download, upload, pct });
                    }
                    if (evt.type === 'result') {
                        lastResult = evt;
                        if (evt.isp) isp = evt.isp;
                        if (evt.server) server = `${evt.server.name} (${evt.server.location})`;
                        if (evt.ping) ping = `${evt.ping.latency.toFixed(1)} ms`;
                        if (evt.download) download = `${(evt.download.bandwidth * 8 / 1000000).toFixed(2)} Mbps`;
                        if (evt.upload) upload = `${(evt.upload.bandwidth * 8 / 1000000).toFixed(2)} Mbps`;
                        if (evt.result?.url) {
                            shareUrl = `${evt.result.url}.png`;
                        }
                    }
                } catch {
                    // Ignore non-json lines
                }
            }
        });

        child.on('close', (code) => {
            resolve({
                success: code === 0 || !!lastResult,
                isp,
                server,
                ping,
                download,
                upload,
                shareUrl,
                resultUrl: lastResult?.result?.url || null,
            });
        });

        child.on('error', (err) => {
            console.error('Speedtest process error:', err);
            resolve({ success: false, isp, server, ping, download, upload, shareUrl: null });
        });
    });
}

module.exports = {
    name: 'speedtest',
    aliases: ['speed', 'st'],
    category: 'Utility',
    description: 'tests host speed',
    data: new SlashCommandBuilder()
        .setName('speedtest')
        .setDescription('tests host speed')
        .addStringOption(opt =>
            opt.setName('server')
                .setDescription('optional server ID to test directly (ex: 9903, 17757)')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        // Fetch nearby servers in Vietnam (from cache)
        const servers = getNearbyServers();

        // Check if user passed a server argument directly (e.g. `f speedtest 9903` or `/speedtest server:9903`)
        let directServer = null;
        if (isInteraction) {
            directServer = messageOrInteraction.options.getString('server')?.trim();
        } else if (args && args[0]) {
            directServer = args[0].trim();
        }

        // Shared function to run test and update UI
        const startTesting = async (targetServerId, interactionToAcknowledge = null, replyHandle = null) => {
            const serverObj = servers.find(s => s.id === targetServerId);
            const serverName = targetServerId === 'auto' || !targetServerId
                ? 'Auto (Best Server in VN)'
                : (serverObj ? `${serverObj.name} (${serverObj.location})` : targetServerId);

            const liveEmbed = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle('🚀 Speedtest Host')
                .setDescription(`🖥️ **Server:** ${serverName}\n⏳ **[1/3]** Connecting & measuring ping...`)
                .setFooter({ text: `Requested by ${author.username}` })
                .setTimestamp();

            if (interactionToAcknowledge) {
                await interactionToAcknowledge.update({ embeds: [liveEmbed], components: [] });
            } else if (replyHandle) {
                if (isInteraction) {
                    await messageOrInteraction.editReply({ embeds: [liveEmbed], components: [] });
                } else {
                    await replyHandle.edit({ embeds: [liveEmbed], components: [] });
                }
            } else {
                if (isInteraction) {
                    replyHandle = await messageOrInteraction.reply({
                        embeds: [liveEmbed],
                        ephemeral,
                        fetchReply: true,
                    });
                } else {
                    replyHandle = await messageOrInteraction.reply({ embeds: [liveEmbed] });
                }
            }

            // Concurrency guard for Discord message edits to avoid queue backlog
            let isEditing = false;

            const updateUI = async (data) => {
                if (isEditing) return; // Drop frame if previous edit still sending
                isEditing = true;

                let desc = '';
                if (data.stage === 'ping_done') {
                    desc = `📡 **Ping:** \`${data.ping}\`\n🖥️ **Server:** ${data.server}\n⏳ **[2/3]** Testing download speed...`;
                } else if (data.stage === 'dl_progress') {
                    desc = `📡 **Ping:** \`${data.ping}\`\n⬇️ **Download:** \`${data.download}\` (${data.pct || 0}%)\n⏳ **[2/3]** Testing download speed...`;
                } else if (data.stage === 'ul_progress') {
                    desc = `📡 **Ping:** \`${data.ping}\`\n⬇️ **Download:** \`${data.download}\`\n⬆️ **Upload:** \`${data.upload}\` (${data.pct || 0}%)\n⏳ **[3/3]** Testing upload speed...`;
                }

                liveEmbed.setDescription(desc);
                try {
                    if (isInteraction) {
                        await messageOrInteraction.editReply({ embeds: [liveEmbed] });
                    } else if (replyHandle) {
                        await replyHandle.edit({ embeds: [liveEmbed] });
                    }
                } catch {
                    // Ignore Discord rate limits safely
                } finally {
                    isEditing = false;
                }
            };

            const result = await runStreamSpeedtest(targetServerId, updateUI);

            const finalEmbed = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle('🚀 Speedtest Host')
                .addFields(
                    { name: 'Ping:', value: `\`${result.ping}\``, inline: true },
                    { name: 'Download:', value: `\`${result.download}\``, inline: true },
                    { name: 'Upload:', value: `\`${result.upload}\``, inline: true },
                    { name: 'ISP:', value: result.isp, inline: false },
                    { name: 'Server:', value: result.server, inline: false }
                )
                .setFooter({
                    text: `speedtest (Ookla) • ${moment().format('HH:mm:ss')}`,
                    iconURL: author.displayAvatarURL ? author.displayAvatarURL({ dynamic: true }) : null,
                })
                .setTimestamp();

            if (result.shareUrl) {
                finalEmbed.setImage(result.shareUrl);
            }

            const components = [];
            const selectRow = createServerSelectRow(servers, targetServerId);
            if (selectRow) components.push(selectRow);

            if (ephemeral && isInteraction) {
                components.push(createShareRow());
            }

            let finalMessage;
            if (isInteraction) {
                finalMessage = await messageOrInteraction.editReply({ embeds: [finalEmbed], components });
            } else if (replyHandle) {
                finalMessage = await replyHandle.edit({ embeds: [finalEmbed], components });
            }

            // Allow re-testing with a different server from the final result menu
            const targetMessage = finalMessage || replyHandle;
            if (targetMessage && targetMessage.createMessageComponentCollector) {
                const retestCollector = targetMessage.createMessageComponentCollector({
                    componentType: ComponentType.StringSelect,
                    time: 90000,
                });

                retestCollector.on('collect', async (selectInt) => {
                    if (selectInt.user.id !== author.id) {
                        return selectInt.reply({ content: 'this menu is not for you!', ephemeral: true });
                    }
                    const chosen = selectInt.values[0];
                    await startTesting(chosen, selectInt, replyHandle);
                });
            }
        };

        // If user already specified a server directly, start test immediately
        if (directServer) {
            return await startTesting(directServer);
        }

        // Otherwise: Show server selection menu FIRST
        const initialEmbed = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle('🚀 Speedtest Host')
            .setDescription(
                'chọn server bên dưới để bắt đầu speedtest (hoặc bấm **Start** để tự động chọn server tốt nhất):'
            )
            .setFooter({ text: `Requested by ${author.username}` })
            .setTimestamp();

        const initialComponents = [];
        const btnRow = createStartButtonRow();
        const selectRow = createServerSelectRow(servers);

        if (btnRow) initialComponents.push(btnRow);
        if (selectRow) initialComponents.push(selectRow);
        if (ephemeral && isInteraction) {
            initialComponents.push(createShareRow());
        }

        let menuMessage;
        if (isInteraction) {
            menuMessage = await messageOrInteraction.reply({
                embeds: [initialEmbed],
                components: initialComponents,
                ephemeral,
                fetchReply: true,
            });
        } else {
            menuMessage = await messageOrInteraction.reply({
                embeds: [initialEmbed],
                components: initialComponents,
            });
        }

        // Component collector to wait for user to pick a server or click Start
        const menuCollector = menuMessage.createMessageComponentCollector({
            time: 60000,
        });

        let testStarted = false;

        menuCollector.on('collect', async (componentInt) => {
            // Ignore global send_to_channel button (handled by main.js)
            if (componentInt.customId === 'send_to_channel' || componentInt.customId === 'sent_to_channel_done') {
                return;
            }

            if (componentInt.user.id !== author.id) {
                return componentInt.reply({ content: 'this menu is not for you!', ephemeral: true });
            }

            testStarted = true;
            menuCollector.stop('started');

            let chosenServer = 'auto';
            if (componentInt.isStringSelectMenu()) {
                chosenServer = componentInt.values[0];
            } else if (componentInt.isButton() && componentInt.customId === 'speedtest_start_auto') {
                chosenServer = 'auto';
            }

            await startTesting(chosenServer, componentInt, menuMessage);
        });

        menuCollector.on('end', async (_, reason) => {
            if (!testStarted && reason === 'time') {
                const timeoutEmbed = new EmbedBuilder()
                    .setColor("#ddbec3")
                    .setTitle('🚀 Speedtest Host')
                    .setDescription('⏰ Speedtest selection timed out.');

                try {
                    if (isInteraction) {
                        await messageOrInteraction.editReply({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
                    } else {
                        await menuMessage.edit({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
                    }
                } catch {}
            }
        });
    }
};
