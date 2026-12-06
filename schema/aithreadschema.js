const mongoose = require('mongoose');

const aiTurnSchema = new mongoose.Schema({
    role: {
        type: String,
        enum: ['user', 'model'],
        required: true,
    },
    authorName: {
        type: String,
        default: 'unknown',
    },
    authorId: {
        type: String,
        default: null,
    },
    text: {
        type: String,
        default: '',
    },
    timestamp: {
        type: Date,
        default: Date.now,
    },
}, { _id: false });

const aiThreadSchema = new mongoose.Schema({
    botMessageId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    parentBotMessageId: {
        type: String,
        default: null,
    },
    channelId: {
        type: String,
        required: true,
        index: true,
    },
    guildId: {
        type: String,
        default: null,
    },
    interactionId: {
        type: String,
        default: null,
    },
    model: {
        type: String,
        default: null,
    },
    sourceType: {
        type: String,
        enum: ['ai', 'summarize'],
        default: 'ai',
    },
    turns: {
        type: [aiTurnSchema],
        default: [],
    },
    updatedAt: {
        type: Date,
        default: Date.now,
        expires: 86400, // Auto-expire after 24 hours
    },
});

module.exports = mongoose.models.aithread || mongoose.model('aithread', aiThreadSchema);
