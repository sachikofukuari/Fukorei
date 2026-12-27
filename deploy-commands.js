require('dotenv/config');
const { REST, Routes } = require('discord.js');
const fs = require('fs');
const path = require('path');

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

const commandFiles = getAllCommandFiles();
const commands = [];

for (const filePath of commandFiles) {
    const command = require(filePath);
    if (command.data) {
        commands.push(command.data.toJSON());
    }
}

if (!process.env.DISCORD_BOT_TOKEN || !process.env.CLIENT_ID) {
    console.error('❌ Missing DISCORD_BOT_TOKEN or CLIENT_ID in environment variables.');
    process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_BOT_TOKEN);

(async () => {
    try {
        console.log(`🔄 Deploying ${commands.length} slash command(s)...`);

        const guildOnly = process.env.DEPLOY_GUILD_ONLY === 'true' && process.env.GUILD_ID;

        if (guildOnly) {
            // Clear global commands to prevent duplicate slash commands on Discord
            await rest.put(
                Routes.applicationCommands(process.env.CLIENT_ID),
                { body: [] },
            );

            await rest.put(
                Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
                { body: commands },
            );
            console.log('✅ Slash commands deployed successfully to GUILD!');
        } else {
            if (process.env.GUILD_ID) {
                try {
                    await rest.put(
                        Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
                        { body: [] },
                    );
                } catch (clearErr) {
                    console.warn('⚠️ Failed to clear stale guild slash commands:', clearErr?.message || clearErr);
                }
            }
            await rest.put(
                Routes.applicationCommands(process.env.CLIENT_ID),
                { body: commands },
            );
            console.log(`✅ Slash commands deployed GLOBAL (${commands.length} commands across all servers)!`);
        }
    } catch (error) {
        console.error('❌ Error deploying commands:', error);
    }
})();
