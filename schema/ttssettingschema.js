const mongoose = require('mongoose');

const ttsSettingSchema = new mongoose.Schema({
    userId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    viVoice: {
        type: String,
        default: 'vi-VN-HoaiMyNeural',
    },
    enVoice: {
        type: String,
        default: 'en-US-AriaNeural',
    },
    speed: {
        type: Number,
        default: 1.0,
        min: 0.5,
        max: 2.0,
    },
    langMode: {
        type: String,
        enum: ['auto', 'vi', 'en'],
        default: 'auto',
    },
    engine: {
        type: String,
        enum: ['fast', 'edge'],
        default: 'fast',
    },
}, { timestamps: true });

module.exports = mongoose.models.ttssetting || mongoose.model('ttssetting', ttsSettingSchema);
