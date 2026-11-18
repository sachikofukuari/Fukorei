const mongoose = require('mongoose');

const remindschema = new mongoose.Schema({
    userId: {
        type: String,
        required: true,
    }, 
    guildId: {
        type: String,
        required: true,
    },
    channelId: {
        type: String,
        required: true,
    },
    remindreason: {
        type: String,
        default: 'nhắc nhở!',
    }, 
    remindtime: {
        type: Date,
        required: true,
        index: true,
    },
}, { timestamps: true });

module.exports = mongoose.models.remind || mongoose.model("remind", remindschema);
