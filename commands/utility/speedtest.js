const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js');
const { spawn, exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const moment = require('moment');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

const execAsync = promisify(exec);

const GLOBAL_HUB_QUERIES = [
    'Singapore',
    'Ho Chi Minh',
    'Ha Noi',
    'Hong Kong',
    'Tokyo',
    'Seoul',
    'Sydney',
    'Frankfurt',
    'London',
    'New York',
    'Los Angeles',
];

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

// In-memory cache for available servers (6 hours)
const CACHE_TTL_MS = 6 * 3600 * 1000;
let cachedServers = null;
let lastCacheTime = 0;

/**
 * Fetch nearest + global Ookla speedtest servers (deduplicated, cached in RAM)
 * @returns {Promise<Array<{ id: string, name: string, location: string }>>}
 */
async function getAvailableServers() {
    const now = Date.now();
    if (cachedServers && cachedServers.length > 0 && (now - lastCacheTime < CACHE_TTL_MS)) {
        return cachedServers;
    }

    const makeServerEntry = (id, name, location) => {
        const sid = String(id || '').trim();
        if (!sid) return null;
        const cleanName = String(name || `Server ${sid}`).trim().slice(0, 90) || `Server ${sid}`;
        const cleanLocation = String(location || 'Unknown location').trim().slice(0, 95) || 'Unknown location';
        return {
            id: sid,
            name: cleanName,
            location: cleanLocation,
        };
    };

    const localCliServers = [];
    const nearestApiServers = [];
    const hubResults = GLOBAL_HUB_QUERIES.map(() => []);

    const localCliPromise = execAsync(`"${SPEEDTEST_BIN}" -L`, { encoding: 'utf8', timeout: 6000 })
        .then(({ stdout }) => {
            const lines = (stdout || '').split('\n');
            for (const line of lines) {
                const match = line.match(/^\s*(\d+)\s+(.+?)\s{2,}(.+?)\s{2,}(.+)$/);
                if (match) {
                    const entry = makeServerEntry(match[1], match[2], `${match[3].trim()}, ${match[4].trim()}`);
                    if (entry) localCliServers.push(entry);
                }
            }
        })
        .catch((err) => {
            console.warn('Local speedtest -L skipped:', err.message);
        });

    const nearestApiPromise = axios
        .get('https://www.speedtest.net/api/js/servers?engine=js&https_functional=true&limit=25', { timeout: 4000 })
        .then((res) => {
            if (Array.isArray(res.data)) {
                for (const s of res.data) {
                    const entry = makeServerEntry(s.id, s.sponsor || s.name, [s.name, s.country].filter(Boolean).join(', '));
                    if (entry) nearestApiServers.push(entry);
                }
            }
        })
        .catch(() => {});

    const hubPromises = GLOBAL_HUB_QUERIES.map((q, idx) =>
        axios
            .get(`https://www.speedtest.net/api/js/servers?engine=js&https_functional=true&search=${encodeURIComponent(q)}&limit=5`, { timeout: 4000 })
            .then((res) => {
                if (Array.isArray(res.data)) {
                    for (const s of res.data) {
                        const entry = makeServerEntry(s.id, s.sponsor || s.name, [s.name, s.country].filter(Boolean).join(', '));
                        if (entry) hubResults[idx].push(entry);
                    }
                }
            })
            .catch(() => {})
    );

    await Promise.allSettled([localCliPromise, nearestApiPromise, ...hubPromises]);

    // Merge deterministically: regional hubs in priority order first, then local CLI, then nearest API
    // (prevents race-condition ordering or GeoIP quirks from flooding page 1 with distant cities)
    const serverMap = new Map();
    const addEntry = (entry) => {
        if (!entry || serverMap.has(entry.id)) return;
        serverMap.set(entry.id, entry);
    };

    for (const group of hubResults) {
        for (const entry of group) addEntry(entry);
    }
    for (const entry of localCliServers) addEntry(entry);
    for (const entry of nearestApiServers) addEntry(entry);

    const servers = Array.from(serverMap.values());
    if (servers.length > 0) {
        cachedServers = servers;
        lastCacheTime = now;
        return servers;
    }

    return cachedServers || [];
}

// Non-blocking pre-warm server cache on module load
getAvailableServers().catch(() => {});

/**
 * Computes total pages for Discord's 25-option select menu.
 * Page 0 holds "Auto (Best Server)" + up to 24 servers; subsequent pages hold 25 servers each.
 */
function getTotalServerPages(servers) {
    if (!servers || servers.length <= 24) return 1;
    return 1 + Math.ceil((servers.length - 24) / 25);
}

/**
 * Creates the server selection dropdown row for a specific page
 */
function createServerSelectRow(servers, page = 0, selectedId = null, disabled = false) {
    const totalPages = getTotalServerPages(servers);
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const list = Array.isArray(servers) ? servers : [];

    let pageServers;
    const options = [];

    if (safePage === 0) {
        options.push({
            label: 'auto (best server)',
            value: 'auto',
            description: 'auto pick closest server',
            default: selectedId === 'auto',
        });
        pageServers = list.slice(0, 24);
    } else {
        const start = 24 + (safePage - 1) * 25;
        pageServers = list.slice(start, start + 25);
    }

    for (const s of pageServers) {
        options.push({
            label: (s.name || `Server ${s.id}`).slice(0, 100),
            value: String(s.id),
            description: (s.location || 'Unknown').slice(0, 100),
            default: String(selectedId) === String(s.id),
        });
    }

    if (options.length === 0) return null;

    const placeholder = totalPages > 1
        ? `pick a server (page ${safePage + 1}/${totalPages})`
        : 'pick a server';

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId('speedtest_select_server')
        .setPlaceholder(placeholder.slice(0, 150))
        .setDisabled(disabled)
        .addOptions(options.slice(0, 25));

    return new ActionRowBuilder().addComponents(selectMenu);
}

/**
 * Creates button row with Auto-start button + server list pagination controls
 */
function createServerNavRow(page = 0, totalPages = 1, disabled = false, includeStart = true) {
    const row = new ActionRowBuilder();

    if (includeStart) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId('speedtest_start_auto')
                .setLabel('start (auto)')
                .setStyle(ButtonStyle.Success)
                .setDisabled(disabled)
        );
    }

    if (totalPages > 1) {
        const safePage = Math.max(0, Math.min(page, totalPages - 1));
        row.addComponents(
            new ButtonBuilder()
                .setCustomId('speedtest_srv_prev')
                .setLabel('prev')
                .setStyle(ButtonStyle.Primary)
                .setDisabled(disabled || safePage === 0),
            new ButtonBuilder()
                .setCustomId('speedtest_srv_page')
                .setLabel(`${safePage + 1}/${totalPages}`)
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(true),
            new ButtonBuilder()
                .setCustomId('speedtest_srv_next')
                .setLabel('next')
                .setStyle(ButtonStyle.Primary)
                .setDisabled(disabled || safePage >= totalPages - 1)
        );
    }

    return row.components.length > 0 ? row : null;
}

/**
 * Runs official Ookla speedtest with streaming JSON progress.
 * Throttles live UI updates to prevent hitting Discord rate limits.
 */
function runStreamSpeedtest(serverId = null, onProgress = () => {}) {
    return new Promise((resolve) => {
        const args = ['--format=jsonl', '--progress=yes', '--accept-license', '--accept-gdpr'];
        if (serverId && serverId !== 'auto') {
            args.push('-s', String(serverId));
        }

        const child = spawn(SPEEDTEST_BIN, args);
        let isp = 'Unknown';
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
    description: 'tests the speed of the host',
    data: new SlashCommandBuilder()
        .setName('speedtest')
        .setDescription('tests the speed of the host')
        .addStringOption(opt =>
            opt.setName('server')
                .setDescription('optional server ID to test directly')
                .setRequired(false)
        ),

    getAvailableServers,
    getTotalServerPages,
    createServerSelectRow,
    createServerNavRow,

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        let directServer = null;
        if (isInteraction) {
            directServer = messageOrInteraction.options.getString('server')?.trim();
        } else if (args && args[0]) {
            directServer = args[0].trim();
        }

        // Defer early if server cache isn't warm or has expired so Discord 3s interaction deadline isn't exceeded
        const cacheFresh = cachedServers && cachedServers.length > 0 && (Date.now() - lastCacheTime < CACHE_TTL_MS);
        let interactionDeferred = false;
        if (isInteraction && !cacheFresh) {
            await messageOrInteraction.deferReply({ ephemeral });
            interactionDeferred = true;
        }

        const servers = await getAvailableServers();
        const totalPages = getTotalServerPages(servers);

        const buildMenuComponents = (page, selectedId = null, disabled = false, includeStart = true) => {
            const rows = [];
            const navRow = createServerNavRow(page, totalPages, disabled, includeStart);
            const selectRow = createServerSelectRow(servers, page, selectedId, disabled);
            if (navRow) rows.push(navRow);
            if (selectRow) rows.push(selectRow);
            if (ephemeral && isInteraction) rows.push(createShareRow());
            return rows;
        };

        // Shared function to run test and update UI
        const startTesting = async (targetServerId, interactionToAcknowledge = null, replyHandle = null, currentPage = 0) => {
            const serverObj = servers.find(s => s.id === targetServerId);
            const serverName = targetServerId === 'auto' || !targetServerId
                ? 'auto (best server)'
                : (serverObj ? `${serverObj.name} (${serverObj.location})` : targetServerId);

            const liveEmbed = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle('speedtest')
                .setDescription(`server: ${serverName}\n[1/3] measuring ping...`)
                .setFooter({ text: `requested by ${author.username}` })
                .setTimestamp();

            if (interactionToAcknowledge) {
                await interactionToAcknowledge.update({ embeds: [liveEmbed], components: [] });
            } else if (replyHandle) {
                if (isInteraction) {
                    await messageOrInteraction.editReply({ embeds: [liveEmbed], components: [] });
                } else {
                    await replyHandle.edit({ embeds: [liveEmbed], components: [] });
                }
            } else if (interactionDeferred) {
                replyHandle = await messageOrInteraction.editReply({ embeds: [liveEmbed], components: [] });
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

            let isEditing = false;
            const updateUI = async (data) => {
                if (isEditing) return;
                isEditing = true;

                let desc = '';
                if (data.stage === 'ping_done') {
                    desc = `ping: \`${data.ping}\`\nserver: ${data.server}\n[2/3] testing download...`;
                } else if (data.stage === 'dl_progress') {
                    desc = `ping: \`${data.ping}\`\ndownload: \`${data.download}\` (${data.pct || 0}%)\n[2/3] testing download...`;
                } else if (data.stage === 'ul_progress') {
                    desc = `ping: \`${data.ping}\`\ndownload: \`${data.download}\`\nupload: \`${data.upload}\` (${data.pct || 0}%)\n[3/3] testing upload...`;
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
                .setTitle('speedtest')
                .addFields(
                    { name: 'ping', value: `\`${result.ping}\``, inline: true },
                    { name: 'download', value: `\`${result.download}\``, inline: true },
                    { name: 'upload', value: `\`${result.upload}\``, inline: true },
                    { name: 'isp', value: result.isp, inline: false },
                    { name: 'server', value: result.server, inline: false }
                )
                .setFooter({
                    text: `speedtest • ${servers.length} servers • ${moment().format('HH:mm:ss')}`,
                    iconURL: author.displayAvatarURL ? author.displayAvatarURL({ dynamic: true }) : null,
                })
                .setTimestamp();

            if (result.shareUrl) {
                finalEmbed.setImage(result.shareUrl);
            }

            let viewPage = currentPage;
            const finalComponents = buildMenuComponents(viewPage, targetServerId, false, false);

            let finalMessage;
            if (isInteraction) {
                finalMessage = await messageOrInteraction.editReply({ embeds: [finalEmbed], components: finalComponents });
            } else if (replyHandle) {
                finalMessage = await replyHandle.edit({ embeds: [finalEmbed], components: finalComponents });
            }

            const targetMessage = finalMessage || replyHandle;
            if (targetMessage && targetMessage.createMessageComponentCollector) {
                const retestCollector = targetMessage.createMessageComponentCollector({
                    time: 120000,
                });

                retestCollector.on('collect', async (compInt) => {
                    if (compInt.customId === 'send_to_channel' || compInt.customId === 'sent_to_channel_done') {
                        return;
                    }
                    if (compInt.user.id !== author.id) {
                        return compInt.reply({ content: 'this menu is not for you!', ephemeral: true });
                    }

                    if (compInt.customId === 'speedtest_srv_prev' || compInt.customId === 'speedtest_srv_next') {
                        if (compInt.customId === 'speedtest_srv_prev' && viewPage > 0) {
                            viewPage--;
                        } else if (compInt.customId === 'speedtest_srv_next' && viewPage < totalPages - 1) {
                            viewPage++;
                        }
                        return compInt.update({
                            embeds: [finalEmbed],
                            components: buildMenuComponents(viewPage, targetServerId, false, false),
                        });
                    }

                    if (compInt.isStringSelectMenu() && compInt.customId === 'speedtest_select_server') {
                        retestCollector.stop('retest');
                        const chosen = compInt.values[0];
                        await startTesting(chosen, compInt, replyHandle, viewPage);
                    }
                });

                retestCollector.on('end', async (_, reason) => {
                    if (reason !== 'retest') {
                        try {
                            const disabledComponents = buildMenuComponents(viewPage, targetServerId, true, false);
                            if (isInteraction) {
                                await messageOrInteraction.editReply({ embeds: [finalEmbed], components: disabledComponents }).catch(() => {});
                            } else if (replyHandle) {
                                await replyHandle.edit({ embeds: [finalEmbed], components: disabledComponents }).catch(() => {});
                            }
                        } catch {}
                    }
                });
            }
        };

        // If user already specified a server directly, start test immediately
        if (directServer) {
            return await startTesting(directServer);
        }

        // Otherwise: Show server selection menu FIRST
        let menuPage = 0;
        const buildInitialEmbed = () => new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle('speedtest')
            .setDescription(
                `pick a server (${servers.length} available) or click start for auto`
            )
            .setFooter({ text: `requested by ${author.username} • page ${menuPage + 1}/${totalPages}` })
            .setTimestamp();

        const initialComponents = buildMenuComponents(menuPage, null, false, true);

        let menuMessage;
        if (isInteraction) {
            if (interactionDeferred) {
                menuMessage = await messageOrInteraction.editReply({
                    embeds: [buildInitialEmbed()],
                    components: initialComponents,
                });
            } else {
                menuMessage = await messageOrInteraction.reply({
                    embeds: [buildInitialEmbed()],
                    components: initialComponents,
                    ephemeral,
                    fetchReply: true,
                });
            }
        } else {
            menuMessage = await messageOrInteraction.reply({
                embeds: [buildInitialEmbed()],
                components: initialComponents,
            });
        }

        const menuCollector = menuMessage.createMessageComponentCollector({
            time: 90000,
        });

        let testStarted = false;

        menuCollector.on('collect', async (componentInt) => {
            if (componentInt.customId === 'send_to_channel' || componentInt.customId === 'sent_to_channel_done') {
                return;
            }

            if (componentInt.user.id !== author.id) {
                return componentInt.reply({ content: 'this menu is not for you!', ephemeral: true });
            }

            if (componentInt.customId === 'speedtest_srv_prev' || componentInt.customId === 'speedtest_srv_next') {
                if (componentInt.customId === 'speedtest_srv_prev' && menuPage > 0) {
                    menuPage--;
                } else if (componentInt.customId === 'speedtest_srv_next' && menuPage < totalPages - 1) {
                    menuPage++;
                }
                return componentInt.update({
                    embeds: [buildInitialEmbed()],
                    components: buildMenuComponents(menuPage, null, false, true),
                });
            }

            if (componentInt.customId === 'speedtest_start_auto') {
                testStarted = true;
                menuCollector.stop('started');
                return await startTesting('auto', componentInt, menuMessage, menuPage);
            }

            if (componentInt.isStringSelectMenu() && componentInt.customId === 'speedtest_select_server') {
                testStarted = true;
                menuCollector.stop('started');
                return await startTesting(componentInt.values[0], componentInt, menuMessage, menuPage);
            }
        });

        menuCollector.on('end', async (_, reason) => {
            if (!testStarted && reason === 'time') {
                const timeoutEmbed = new EmbedBuilder()
                    .setColor("#ddbec3")
                    .setTitle('speedtest')
                    .setDescription('timed out.');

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
