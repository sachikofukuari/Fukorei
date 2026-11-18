const mongoose = require('mongoose');
const Trigger = require('../schema/triggerschema');

// In-memory cache for fast O(1) lookups on every message
const triggerCache = new Map();

/**
 * Load all triggers from MongoDB into memory cache.
 */
async function initTriggers() {
    if (mongoose.connection.readyState !== 1) {
        console.warn('⚠️ MongoDB not connected yet, skipping initial trigger cache loading.');
        return;
    }

    try {
        const triggers = await Trigger.find({});
        triggerCache.clear();
        for (const item of triggers) {
            triggerCache.set(item.trigger.toLowerCase(), item.response);
        }
        console.log(`✅ Loaded ${triggerCache.size} custom trigger(s) into cache.`);
    } catch (err) {
        console.error('❌ Failed to load custom triggers:', err.message);
    }
}

/**
 * Check if a message matches any custom trigger.
 * @param {string} content
 * @returns {string|null} The response text or null if no match
 */
function getTriggerResponse(content) {
    if (!content) return null;
    const normalized = content.toLowerCase().trim();
    return triggerCache.get(normalized) || null;
}

/**
 * Add or update a custom trigger in DB and cache.
 * @param {string} trigger
 * @param {string} response
 * @param {string} addedBy
 */
async function addTrigger(trigger, response, addedBy) {
    const normalizedTrigger = trigger.toLowerCase().trim();
    const cleanResponse = response.trim();

    const existing = await Trigger.findOne({ trigger: normalizedTrigger });
    const isNew = !existing;

    await Trigger.findOneAndUpdate(
        { trigger: normalizedTrigger },
        { trigger: normalizedTrigger, response: cleanResponse, addedBy },
        { upsert: true, new: true }
    );

    triggerCache.set(normalizedTrigger, cleanResponse);
    return { success: true, trigger: normalizedTrigger, response: cleanResponse, isNew };
}

/**
 * Delete a custom trigger from DB and cache.
 * @param {string} trigger
 */
async function deleteTrigger(trigger) {
    const normalizedTrigger = trigger.toLowerCase().trim();
    const result = await Trigger.findOneAndDelete({ trigger: normalizedTrigger });
    const removed = triggerCache.delete(normalizedTrigger);
    return { success: !!result || removed };
}

/**
 * Get all custom triggers with details.
 */
async function listTriggers() {
    return await Trigger.find({}).sort({ createdAt: -1 });
}

module.exports = {
    triggerCache,
    initTriggers,
    getTriggerResponse,
    addTrigger,
    deleteTrigger,
    listTriggers,
};
