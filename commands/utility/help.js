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
                { name: "f sum / tldr (or /summarize)", value: "summarize recent chat (default 1h, or say 'ê bot tóm tắt ...')" },
                { name: "f speedtest (or /speedtest)", value: "tests the speed of the host" },
                { name: "f math (or /math)", value: "do some math" },
                { name: "f pick (or /pick)", value: "picks between options" },
                { name: "f luonggiac (or /luonggiac)", value: "công thức lượng giác" },
                { name: "f settings (or /settings)", value: "toggle ephemeral replies (only you see)" }
            );

        const helpVoiceMedia = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle("Voice, TTS & Media Commands")
            .addFields(
                { name: "f tts (or /tts)", value: "speak text in VC (plays over music at full 100% volume), switch engine (`f tts engine fast/edge`), set voice (`f tts voice <alias>`)/speed/lang, or toggle auto-TTS (`f tts channel on/off`; `.` or `//` skips auto-TTS)" },
                { name: "f voices (or /voices)", value: "list available free EN/VI neural TTS voices" },
                { name: "f download / dl (or /download)", value: "download a social media video and reply with the MP4" },
                { name: "f audio / mp3 (or /audio)", value: "extract and reply with the MP3 audio file" },
                { name: "f clip / cut (or /clip)", value: "clip an audio segment (`f clip mm:ss mm:ss [url]` or reply to audio/video/link)" },
                { name: "f play / p (or /play)", value: "stream audio directly from a URL or audio/video/voice attachment in your VC" },
                { name: "f stream / live / radio (or /stream)", value: "stream audio directly from a URL, livestream, or radio link into VC" },
                { name: "f volume / vol / v (or /volume)", value: "adjust playback volume (0-200%) live or toggle real-time loudness equalizer (`f vol eq on/off`)" },
                { name: "f skip / s [music|tts|all] (or /skip)", value: "skip the current track (default: music first, else TTS) or a specific channel" },
                { name: "f stop / clear [all|music|tts] (or /stop)", value: "stop playback and clear queues (default: all, or target music/TTS only)" },
                { name: "f leave / dc (or /leave)", value: "disconnect the bot from the voice channel" },
                { name: "f queue / q (or /queue)", value: "view the current voice playback queue" }
            );

        await pagination({
            embeds: [helpMain, helpVoiceMedia],
            channel: messageOrInteraction.channel,
            interaction: isInteraction ? messageOrInteraction : null,
            author,
            ephemeral,
            time: 60000,
        });
    }
};
