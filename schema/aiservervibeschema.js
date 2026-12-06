const mongoose = require('mongoose');

const aiServerVibeSchema = new mongoose.Schema({
    guildId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    slangNotes: {
        type: String,
        default: '',
    },
    customNotes: {
        type: String,
        default: '',
    },
    sampleCount: {
        type: Number,
        default: 0,
    },
    lastUpdatedAt: {
        type: Date,
        default: Date.now,
    },
}, { timestamps: true });

module.exports = mongoose.models.aiservervibe || mongoose.model('aiservervibe', aiServerVibeSchema);
