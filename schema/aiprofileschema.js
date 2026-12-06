const mongoose = require('mongoose');

const sampleSchema = new mongoose.Schema({
    text: {
        type: String,
        default: '',
    },
    at: {
        type: Date,
        default: Date.now,
    },
}, { _id: false });

const aiProfileSchema = new mongoose.Schema({
    guildId: {
        type: String,
        required: true,
    },
    userId: {
        type: String,
        required: true,
    },
    username: {
        type: String,
        default: 'unknown',
    },
    affinity: {
        type: Number,
        default: 0,
        min: -10,
        max: 10,
    },
    vibe: {
        type: String,
        enum: ['polite', 'friendly', 'neutral', 'teasing', 'bratty', 'hostile'],
        default: 'neutral',
    },
    notes: {
        type: String,
        default: '',
    },
    interactionCount: {
        type: Number,
        default: 0,
    },
    pendingReflections: {
        type: Number,
        default: 0,
    },
    recentSamples: {
        type: [sampleSchema],
        default: [],
    },
    lastSeenAt: {
        type: Date,
        default: Date.now,
    },
}, { timestamps: true });

aiProfileSchema.index({ guildId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.models.aiprofile || mongoose.model('aiprofile', aiProfileSchema);
