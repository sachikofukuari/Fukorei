const mongoose = require('mongoose');

const triggerschema = new mongoose.Schema({
    trigger: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true,
    },
    response: {
        type: String,
        required: true,
        trim: true,
    },
    addedBy: {
        type: String,
        required: true,
    },
}, { timestamps: true });

module.exports = mongoose.models.customtrigger || mongoose.model("customtrigger", triggerschema);
