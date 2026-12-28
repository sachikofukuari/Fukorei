const mongoose = require('mongoose');

const guildVoiceSchema = new mongoose.Schema({
    guildId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    volume: {
        type: Number,
        default: 100,
        min: 0,
        max: 200,
    },
    normalize: {
        type: Boolean,
        default: true,
    },
}, { timestamps: true });

module.exports = mongoose.models.guildvoiceconfig || mongoose.model('guildvoiceconfig', guildVoiceSchema);
