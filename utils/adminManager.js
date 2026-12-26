const mongoose = require('mongoose');
const Blacklist = require('../schema/blacklistschema');
const DisabledCommand = require('../schema/disabledcmdschema');

const OWNER_ID = process.env.OWNER_ID || '732043268946133133';

// In-memory caches for fast O(1) synchronous lookups on every message/interaction
// Map<userId, { userId, username, reason, addedBy, createdAt }>
const blacklistCache = new Map();
// Map<commandName, { commandName, disabledBy, reason, createdAt }>
const disabledCommandsCache = new Map();

// Protected commands that can never be disabled to prevent owner lockout
const PROTECTED_COMMANDS = new Set([
    'cmd',
    'command',
    'cmds',
    'commands',
    'dev',
    'developer',
    'blacklist',
    'bl',
    'block',
    'trigger',
    'trig',
    'customtrigger',
    'triggers',
    'aimem',
    'memory',
    'vibe',
]);

/**
 * Check if a user is the bot owner.
 * @param {string} userId
 * @returns {boolean}
 */
function isOwner(userId) {
    if (!userId) return false;
    const currentOwner = process.env.OWNER_ID || OWNER_ID;
    return userId === currentOwner || userId === '732043268946133133';
}

/**
 * Initialize blacklist and disabled command caches from MongoDB.
 */
async function initAdminData() {
    if (mongoose.connection.readyState !== 1) {
        console.warn('⚠️ MongoDB not ready, skipping admin cache initialization.');
        return;
    }

    try {
        // 1. Blacklist
        const blRecords = await Blacklist.find({});
        blacklistCache.clear();
        for (const item of blRecords) {
            blacklistCache.set(item.userId, {
                userId: item.userId,
                username: item.username,
                reason: item.reason,
                addedBy: item.addedBy,
                createdAt: item.createdAt,
            });
        }
        console.log(`✅ Loaded ${blacklistCache.size} blacklisted user(s) into cache.`);

        // 2. Disabled Commands
        const disabledRecords = await DisabledCommand.find({});
        disabledCommandsCache.clear();
        for (const item of disabledRecords) {
            disabledCommandsCache.set(item.commandName.toLowerCase(), {
                commandName: item.commandName.toLowerCase(),
                disabledBy: item.disabledBy,
                reason: item.reason,
                createdAt: item.createdAt,
            });
        }
        console.log(`✅ Loaded ${disabledCommandsCache.size} disabled command(s) into cache.`);
    } catch (err) {
        console.error('❌ Failed to load admin data from MongoDB:', err.message);
    }
}

/**
 * Check if a user ID is blacklisted.
 * @param {string} userId
 * @returns {boolean}
 */
function isBlacklisted(userId) {
    if (!userId) return false;
    return blacklistCache.has(userId);
}

/**
 * Add a user to the blacklist.
 * @param {string} userId
 * @param {string} username
 * @param {string} reason
 * @param {string} addedBy
 */
async function addBlacklist(userId, username = 'unknown', reason = 'none', addedBy = 'owner') {
    if (isOwner(userId)) {
        return { success: false, error: 'cannot blacklist the owner!' };
    }

    const data = {
        userId,
        username,
        reason: reason || 'none',
        addedBy,
        createdAt: new Date(),
    };

    blacklistCache.set(userId, data);

    if (mongoose.connection.readyState === 1) {
        await Blacklist.findOneAndUpdate(
            { userId },
            { userId, username, reason: data.reason, addedBy },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { success: true, user: data };
}

/**
 * Remove a user from the blacklist.
 * @param {string} userId
 */
async function removeBlacklist(userId) {
    if (!blacklistCache.has(userId)) {
        return { success: false, error: 'user is not blacklisted!' };
    }

    const removed = blacklistCache.get(userId);
    blacklistCache.delete(userId);

    if (mongoose.connection.readyState === 1) {
        await Blacklist.deleteOne({ userId });
    }

    return { success: true, user: removed };
}

/**
 * Get all blacklisted users.
 * @returns {Array}
 */
function getBlacklist() {
    return Array.from(blacklistCache.values());
}

/**
 * Check if a command is disabled.
 * @param {string} commandName
 * @returns {boolean}
 */
function isCommandDisabled(commandName) {
    if (!commandName) return false;
    return disabledCommandsCache.has(commandName.toLowerCase());
}

/**
 * Disable a command.
 * @param {string} commandName
 * @param {string} disabledBy
 * @param {string} reason
 */
async function disableCommand(commandName, disabledBy = 'owner', reason = 'disabled by owner') {
    const name = commandName.toLowerCase().trim();

    if (PROTECTED_COMMANDS.has(name)) {
        return { success: false, error: `command "${name}" is protected and cannot be disabled!` };
    }

    const data = {
        commandName: name,
        disabledBy,
        reason: reason || 'disabled by owner',
        createdAt: new Date(),
    };

    disabledCommandsCache.set(name, data);

    if (mongoose.connection.readyState === 1) {
        await DisabledCommand.findOneAndUpdate(
            { commandName: name },
            { commandName: name, disabledBy, reason: data.reason },
            { upsert: true, returnDocument: 'after' }
        );
    }

    return { success: true, command: data };
}

/**
 * Enable a command.
 * @param {string} commandName
 */
async function enableCommand(commandName) {
    const name = commandName.toLowerCase().trim();

    if (!disabledCommandsCache.has(name)) {
        return { success: false, error: `command "${name}" is not currently disabled!` };
    }

    const enabled = disabledCommandsCache.get(name);
    disabledCommandsCache.delete(name);

    if (mongoose.connection.readyState === 1) {
        await DisabledCommand.deleteOne({ commandName: name });
    }

    return { success: true, command: enabled };
}

/**
 * Get all disabled commands.
 * @returns {Array}
 */
function getDisabledCommands() {
    return Array.from(disabledCommandsCache.values());
}

/**
 * Resolve a user from a mention (<@id>), numeric user ID, or username/tag/nickname in guild.
 * @param {import('discord.js').Client} client
 * @param {import('discord.js').Guild} guild
 * @param {string} input
 * @returns {Promise<{ id: string, username: string, tag: string }|null>}
 */
async function resolveUser(client, guild, input) {
    if (!input || typeof input !== 'string') return null;
    const clean = input.trim();

    // 1. Check for mention (<@123456789> or <@!123456789>)
    const mentionMatch = clean.match(/^<@!?(\d{17,20})>$/);
    // 2. Check for raw numeric ID
    const rawIdMatch = clean.match(/^(\d{17,20})$/);
    const userId = mentionMatch ? mentionMatch[1] : (rawIdMatch ? rawIdMatch[1] : null);

    if (userId) {
        try {
            const fetched = await client.users.fetch(userId);
            if (fetched) {
                return {
                    id: fetched.id,
                    username: fetched.username,
                    tag: fetched.tag || fetched.username,
                    userObj: fetched,
                };
            }
        } catch {}
        // Return minimal object if fetch fails
        return {
            id: userId,
            username: `User (${userId})`,
            tag: `User (${userId})`,
            userObj: null,
        };
    }

    const lower = clean.toLowerCase();

    // 3. Search members in the current guild
    if (guild && guild.members) {
        // Cache search
        const cachedMember = guild.members.cache.find(m =>
            m.user.username.toLowerCase() === lower ||
            (m.user.tag && m.user.tag.toLowerCase() === lower) ||
            (m.nickname && m.nickname.toLowerCase() === lower) ||
            (m.displayName && m.displayName.toLowerCase() === lower)
        );
        if (cachedMember) {
            return {
                id: cachedMember.user.id,
                username: cachedMember.user.username,
                tag: cachedMember.user.tag || cachedMember.user.username,
                userObj: cachedMember.user,
            };
        }

        // Discord guild search query
        try {
            const results = await guild.members.search({ query: clean, limit: 5 });
            if (results && results.size > 0) {
                const match = results.find(m =>
                    m.user.username.toLowerCase() === lower ||
                    (m.user.tag && m.user.tag.toLowerCase() === lower) ||
                    (m.nickname && m.nickname.toLowerCase() === lower) ||
                    (m.displayName && m.displayName.toLowerCase() === lower)
                ) || results.first();

                return {
                    id: match.user.id,
                    username: match.user.username,
                    tag: match.user.tag || match.user.username,
                    userObj: match.user,
                };
            }
        } catch {}
    }

    // 4. Global client users cache
    if (client && client.users) {
        const cachedUser = client.users.cache.find(u =>
            u.username.toLowerCase() === lower ||
            (u.tag && u.tag.toLowerCase() === lower)
        );
        if (cachedUser) {
            return {
                id: cachedUser.id,
                username: cachedUser.username,
                tag: cachedUser.tag || cachedUser.username,
                userObj: cachedUser,
            };
        }
    }

    return null;
}

module.exports = {
    isOwner,
    initAdminData,
    isBlacklisted,
    addBlacklist,
    removeBlacklist,
    getBlacklist,
    isCommandDisabled,
    disableCommand,
    enableCommand,
    getDisabledCommands,
    resolveUser,
    PROTECTED_COMMANDS,
};
