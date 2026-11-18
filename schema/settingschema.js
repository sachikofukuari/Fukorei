const mongoose = require('mongoose');

const settingschema = new mongoose.Schema({
    userId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    ephemeral: {
        type: Boolean,
        default: true, // Mặc định là true (chỉ hiện cho người dùng)
    },
}, { timestamps: true });

module.exports = mongoose.models.userpreference || mongoose.model("userpreference", settingschema);
