const mongoose = require('mongoose');
const UserPreference = require('../schema/settingschema');

// In-memory cache for user preferences
// Map<userId, boolean>
const ephemeralCache = new Map();

/**
 * Preload all user preferences from MongoDB into memory.
 */
async function initSettings() {
    if (mongoose.connection.readyState !== 1) return;

    try {
        const records = await UserPreference.find({});
        ephemeralCache.clear();
        for (const item of records) {
            ephemeralCache.set(item.userId, item.ephemeral);
        }
        console.log(`✅ Loaded ${ephemeralCache.size} user setting(s) into cache.`);
    } catch (err) {
        console.error('❌ Failed to load user settings:', err.message);
    }
}

/**
 * Get the ephemeral setting for a user.
 * Defaults to true (only user can see) if not configured.
 * @param {string} userId
 * @returns {boolean}
 */
function isEphemeral(userId) {
    if (!userId) return true;
    if (ephemeralCache.has(userId)) {
        return ephemeralCache.get(userId);
    }
    return true; // Default: Only visible to the user
}

/**
 * Update the ephemeral setting for a user.
 * @param {string} userId
 * @param {boolean} value
 */
async function setEphemeral(userId, value) {
    const boolValue = Boolean(value);
    ephemeralCache.set(userId, boolValue);

    if (mongoose.connection.readyState === 1) {
        await UserPreference.findOneAndUpdate(
            { userId },
            { userId, ephemeral: boolValue },
            { upsert: true, returnDocument: 'after' }
        );
    }
    return boolValue;
}

module.exports = {
    initSettings,
    isEphemeral,
    setEphemeral,
};
