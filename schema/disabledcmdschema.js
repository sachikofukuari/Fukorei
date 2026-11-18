const mongoose = require('mongoose');

const disabledcmdschema = new mongoose.Schema({
    commandName: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true,
    },
    disabledBy: {
        type: String,
        required: true,
    },
    reason: {
        type: String,
        default: 'disabled by owner',
    },
}, { timestamps: true });

module.exports = mongoose.models.disabledcommand || mongoose.model("disabledcommand", disabledcmdschema);
