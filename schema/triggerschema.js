const mongoose = require('mongoose');

const triggerschema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true,
    },
    phrases: {
        type: [String],
        default: [],
    },
    response: {
        type: String,
        default: '',
    },
    enabled: {
        type: Boolean,
        default: true,
    },
    deleted: {
        type: Boolean,
        default: false,
    },
    isBuiltin: {
        type: Boolean,
        default: false,
    },
    addedBy: {
        type: String,
        default: 'system',
    },
}, { timestamps: true });

// Use 'managedtrigger' collection to avoid any legacy unique-index conflict on old schemas
module.exports = mongoose.models.managedtrigger || mongoose.model("managedtrigger", triggerschema);
