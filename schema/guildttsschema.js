const mongoose = require('mongoose');

const guildTtsSchema = new mongoose.Schema({
    guildId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    channelIds: {
        type: [String],
        default: [],
    },
}, { timestamps: true });

module.exports = mongoose.models.guildttsconfig || mongoose.model('guildttsconfig', guildTtsSchema);
