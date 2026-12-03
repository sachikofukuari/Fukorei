const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { pagination } = require('../../utils/pagination');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: "help",
    category: "Utility",
    description: "help menu",
    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('help menu')
        .addStringOption(opt =>
            opt.setName('secret')
                .setDescription('secret help menu')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        let secretArg = null;
        if (isInteraction) {
            secretArg = messageOrInteraction.options.getString('secret')?.toLowerCase();
        } else if (args && args[0]) {
            secretArg = args[0].toLowerCase();
        }

        if (secretArg === "airlines") {
            if (!guild || guild.id !== '606112569622659072') {
                const noAccess = "you shall not have access to enter the secret commands of me!";
                return isInteraction
                    ? messageOrInteraction.reply({ content: noAccess, ephemeral: true })
                    : messageOrInteraction.reply(noAccess);
            }

            const help1 = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle("help menu idk man")
                .addFields(
                    { name: "f sex (or /sex)", value: "AWOOOOOOOOOOOOGA SEGGGGGGGGGGS" },
                    { name: "f ping (or /ping)", value: "this literally exists to lmk that my bot isnt ded" },
                    { name: "f user (or /user)", value: "shows user info" },
                    { name: "f spam (or /spam)", value: "pinging intesifies" },
                    { name: "f sadge", value: "sadge" },
                    { name: "f hasagi (or /hasagi)", value: "yasuo thong thao 7" }
                );

            const help2 = new EmbedBuilder()
                .setColor("#ddbec3")
                .setTitle("help menu idk man")
                .addFields(
                    { name: "f changelogs (or /changelogs)", value: "get access to the changelogs channel" },
                    { name: "f le (or /fischl)", value: 'A very helpful command to make the bot send pictures of the amazing character "Fischl" from the game "Genshit Impact"!' },
                    { name: "No-prefix triggers:", value: "`ghe v s`, `ghe v dok`, `qua ghe gom`, `folontilo`, `emotional damage`, `kappa`, `ur mom`, `i will send you to jesus`, `who asked`" }
                );

            return pagination({
                embeds: [help1, help2],
                channel: messageOrInteraction.channel,
                interaction: isInteraction ? messageOrInteraction : null,
                author,
                ephemeral,
                time: 45000,
            });
        }

        const helpMain = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle("Help menu")
            .addFields(
                { name: "f ping (or /ping)", value: "the classic ping pong command!" },
                { name: "f serverinfo/svinf (or /serverinfo)", value: "shows some info about the server!" },
                { name: "f user (or /user)", value: "shows some info about the user!" },
                { name: "f lock & f unlock", value: "locks and unlocks a channel!" },
                { name: "f remind (or /remind)", value: "to remind you about something!" },
                { name: "f afk (or /afk)", value: "makes you afk!" },
                { name: "f ai (or /ai)", value: "ask ai a question" },
                { name: "f sum / tldr (or /summarize)", value: "tóm tắt chat (mặc định 1 tiếng, hoặc gọi 'ê bot tóm tắt ...')" },
                { name: "f speedtest (or /speedtest)", value: "tests host speed with live UI & server selector" },
                { name: "f math (or /math)", value: "do some math" },
                { name: "f pick (or /pick)", value: "picks between options" },
                { name: "f luonggiac (or /luonggiac)", value: "công thức lượng giác" },
                { name: "f settings (or /settings)", value: "toggle ephemeral replies (only you see)" }
            );

        await pagination({
            embeds: [helpMain],
            channel: messageOrInteraction.channel,
            interaction: isInteraction ? messageOrInteraction : null,
            author,
            ephemeral,
            time: 60000,
        });
    }
};
