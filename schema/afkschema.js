const mongoose = require('mongoose');

const afkschema = new mongoose.Schema({
    userId: {
        type: String,
        required: true,
    }, 
    guildId: {
        type: String,
        required: true,
    },
    afk: {
        type: Boolean,
        default: false,
    },
    afkreason: {
        type: String,
        default: null,
    }, 
    nickbefore: {
        type: String,
        default: null,
    },
}, { timestamps: true });

module.exports = mongoose.models.afk || mongoose.model("afk", afkschema);
