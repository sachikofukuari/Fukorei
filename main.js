require("dotenv/config");

const fs = require('fs');
const path = require('path');
const ms = require('ms');
const moment = require('moment');
const mongoose = require('mongoose');
const afks = require('./schema/afkschema');
const { startReminderChecker } = require('./utils/reminderManager');
const { initTriggers } = require('./utils/triggerManager');
const { initSettings, isEphemeral } = require('./utils/settingsManager');
const { initAdminData, isBlacklisted, isCommandDisabled } = require('./utils/adminManager');
const { initAiMemory } = require('./utils/aiMemoryManager');
const { initTtsSettings, handleAutoTtsMessage } = require('./utils/ttsManager');
const { initVoiceEvents, initVoiceSettings, enqueueItem } = require('./utils/voiceManager');
const { extractPlayableAttachment } = require('./utils/ytdlpHelper');
const { warmupBinaries } = require('./utils/binaryResolver');
const {
    Client,
    GatewayIntentBits,
    Partials,
    Collection,
    Routes,
    REST,
    ActivityType,
    Events,
} = require('discord.js');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.DirectMessages,
    ],
    partials: [
        Partials.Channel,
        Partials.Message,
        Partials.User,
        Partials.GuildMember,
        Partials.Reaction,
    ],
});

const url = process.env.mongooseConnectionString;

// Command and alias collections
client.commands = new Collection();
client.aliases = new Collection();
client.snipes = new Map();

// Helper to recursively collect all .js command files
function getAllCommandFiles(dirPath = path.resolve(__dirname, 'commands')) {
    let files = [];
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.resolve(dirPath, entry.name);
        if (entry.isDirectory()) {
            files = files.concat(getAllCommandFiles(fullPath));
        } else if (entry.name.endsWith('.js')) {
            files.push(fullPath);
        }
    }
    return files;
}

// Load commands recursively
const commandFiles = getAllCommandFiles();
for (const filePath of commandFiles) {
    const command = require(filePath);
    if (command.name) {
        client.commands.set(command.name, command);
        if (command.aliases && Array.isArray(command.aliases)) {
            for (const alias of command.aliases) {
                client.aliases.set(alias, command.name);
            }
        }
    }
}

client.on(Events.ClientReady, async () => {
    console.log(`✅ Bot is online as ${client.user.tag}!`);
    console.log(`📁 Loaded ${client.commands.size} commands across categories.`);
    client.user.setActivity('your mom', { type: ActivityType.Custom });
    // Register voice state cleanup/auto-leave listener
    initVoiceEvents(client);
    console.log('🎚️ Audio mixer ready: dual-channel Opus PCM mixer (40ms buffer, music 100% + TTS 100%).');
    // Warm up yt-dlp / ffmpeg / ffprobe binaries asynchronously (auto-downloads yt-dlp if missing)
    warmupBinaries().catch(() => {});

    if (url) {
        try {
            await mongoose.connect(url);
            console.log('✅ Connected to MongoDB.');
            // Start persistent reminder service
            startReminderChecker(client);
            // Load custom triggers into in-memory cache
            await initTriggers();
            // Load user preferences into in-memory cache
            await initSettings();
            // Load admin data (blacklist & disabled commands) into in-memory cache
            await initAdminData();
            // Load AI memory caches (threads, user affinity profiles, server vibes)
            await initAiMemory();
            // Load TTS user settings and guild auto-TTS channels
            await initTtsSettings();
            // Load guild voice volume and loudness equalizer settings
            await initVoiceSettings();
        } catch (err) {
            console.error('❌ Database connection error:', err);
        }
    } else {
        console.warn('⚠️ No mongooseConnectionString found in .env. Database features will be disabled.');
    }

    // Deploy slash commands automatically on ready
    try {
        const commands = [];
        for (const filePath of commandFiles) {
            const command = require(filePath);
            if (command.data) {
                commands.push(command.data.toJSON());
            }
        }

        if (commands.length > 0 && process.env.DISCORD_BOT_TOKEN && process.env.CLIENT_ID) {
            const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_BOT_TOKEN);
            const guildOnly = process.env.DEPLOY_GUILD_ONLY === 'true' && process.env.GUILD_ID;

            if (guildOnly) {
                // Clear any leftover global commands to prevent duplicates on Discord
                await rest.put(
                    Routes.applicationCommands(process.env.CLIENT_ID),
                    { body: [] }
                );

                await rest.put(
                    Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
                    { body: commands }
                );
                console.log('✅ Slash commands deployed to GUILD!');
            } else {
                if (process.env.GUILD_ID) {
                    try {
                        await rest.put(
                            Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
                            { body: [] }
                        );
                    } catch (clearErr) {
                        console.warn('⚠️ Failed to clear stale guild slash commands:', clearErr?.message || clearErr);
                    }
                }
                await rest.put(
                    Routes.applicationCommands(process.env.CLIENT_ID),
                    { body: commands }
                );
                console.log(`✅ Slash commands deployed GLOBAL (${commands.length} commands across all servers)!`);
            }
        }
    } catch (error) {
        console.error('❌ Error deploying slash commands:', error);
    }
});

client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot || !message.guild) return;

    // Check blacklist before anything else
    const isUserBlacklisted = isBlacklisted(message.author.id);

    const trimmedStart = message.content.trimStart();
    const prefixes = ["f ", "fuko "];
    const prefix = prefixes.find(p => trimmedStart.toLowerCase().startsWith(p));
    if (!prefix) {
        if (isUserBlacklisted) return; // Silently ignore triggers for blacklisted users
        await handleAutoTtsMessage(client, message).catch(err => console.error('Auto-TTS error:', err));
        const args = message.content.trim().split(/ +/g);
        const cmd = client.commands.get('cmdswithoutprfx');
        if (cmd) {
            try {
                await cmd.run(client, message, args, ms, afks);
            } catch (err) {
                console.error('Error running cmdswithoutprfx:', err);
            }
        }
        return;
    }

    if (isUserBlacklisted) {
        return message.reply("you are blacklisted from using this bot.").catch(() => {});
    }

    const args = trimmedStart.slice(prefix.length).trim().split(/ +/g);
    const commandName = args.shift().toLowerCase();
    const command = client.commands.get(commandName) || client.commands.get(client.aliases.get(commandName));

    if (!command) return;

    // Check if command is disabled
    if (isCommandDisabled(command.name)) {
        return message.reply(`command \`${command.name}\` is currently disabled.`).catch(() => {});
    }

    try {
        await command.run(client, message, args, prefix, ms, commandName, moment, url);
    } catch (error) {
        console.error(`Error running command "${commandName}":`, error);
        message.reply('something went wrong running this command.').catch(() => {});
    }
});

client.on(Events.InteractionCreate, async (interaction) => {
    // Check blacklist for all interactions
    if (isBlacklisted(interaction.user.id)) {
        if (interaction.isChatInputCommand() || interaction.isButton()) {
            return interaction.reply({
                content: 'you are blacklisted from using this bot.',
                ephemeral: true,
            }).catch(() => {});
        }
        return;
    }

    if (interaction.isAutocomplete()) {
        const cmd = client.commands.get(interaction.commandName);
        if (cmd && typeof cmd.autocomplete === 'function') {
            await cmd.autocomplete(interaction).catch(() => {});
        }
        return;
    }

    // Handle "Send to channel" button clicks from ephemeral messages
    if (interaction.isButton() && interaction.customId === 'send_to_channel') {
        try {
            const embeds = interaction.message.embeds;
            const content = interaction.message.content;
            if (content || (embeds && embeds.length)) {
                await interaction.channel.send({
                    content: content || undefined,
                    embeds: embeds || [],
                });
            }
            const { createSharedRow } = require('./utils/sendHelper');
            await interaction.update({ components: [createSharedRow()] }).catch(() => {});
        } catch (err) {
            console.error('Error sharing message to channel:', err);
        }
        return;
    }

    // Handle "Play in VC" button clicks on downloaded media attachments
    if (interaction.isButton() && interaction.customId === 'play_vc_attachment') {
        const vc = interaction.member?.voice?.channel;
        if (!interaction.guild || !vc) {
            return interaction.reply({
                content: 'you need to join a voice channel first.',
                ephemeral: true,
            }).catch(() => {});
        }

        const att = extractPlayableAttachment(interaction.message);
        if (!att) {
            return interaction.reply({
                content: 'no playable audio/video attachment found on this message.',
                ephemeral: true,
            }).catch(() => {});
        }

        await interaction.deferReply({ ephemeral: true }).catch(() => {});
        const title = att.name || 'media audio';
        const res = await enqueueItem(interaction.guild, vc, {
            type: 'media',
            title,
            requestedBy: interaction.user.tag || interaction.user.username,
            sourceUrl: att.url,
        });

        const replyText = !res.ok
            ? (res.error || 'failed to play attachment in voice channel.')
            : (res.nowPlaying
                ? `now playing **${title}** in **${vc.name}**.`
                : `queued **${title}** at position **#${res.position}**.`);

        return interaction.editReply({ content: replyText }).catch(() => {});
    }

    if (!interaction.isChatInputCommand()) return;

    const command = client.commands.get(interaction.commandName);
    if (!command) {
        return interaction.reply({
            content: 'command not found or not updated yet.',
            ephemeral: true,
        }).catch(() => {});
    }

    // Check if command is disabled
    if (isCommandDisabled(command.name)) {
        return interaction.reply({
            content: `command \`${command.name}\` is currently disabled.`,
            ephemeral: true,
        }).catch(() => {});
    }

    const ephemeral = isEphemeral(interaction.user.id);

    try {
        await command.run(client, interaction, [], null, null, interaction.commandName, moment, url, ephemeral);
    } catch (error) {
        console.error(`Error handling interaction "${interaction.commandName}":`, error);
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp({ content: 'something went wrong running this command.', ephemeral: true }).catch(() => {});
        } else {
            await interaction.reply({ content: 'something went wrong running this command.', ephemeral: true }).catch(() => {});
        }
    }
});

client.on(Events.MessageDelete, (message) => {
    if (!message.guild) return;
    client.snipes.set(message.channel.id, {
        message: message.content || null,
        author: message.author || null,
        created: message.createdAt || new Date(),
        image: message.attachments?.first() ? (message.attachments.first().proxyURL || message.attachments.first().url) : null,
    });
});

client.login(process.env.DISCORD_BOT_TOKEN);
