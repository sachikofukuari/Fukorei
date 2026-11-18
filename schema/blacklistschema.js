const mongoose = require('mongoose');

const blacklistschema = new mongoose.Schema({
    userId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    username: {
        type: String,
        default: 'unknown',
    },
    reason: {
        type: String,
        default: 'none',
    },
    addedBy: {
        type: String,
        required: true,
    },
}, { timestamps: true });

module.exports = mongoose.models.blacklist || mongoose.model("blacklist", blacklistschema);
