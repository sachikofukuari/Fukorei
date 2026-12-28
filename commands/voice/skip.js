const { SlashCommandBuilder } = require('discord.js');
const { skip, canControlVoice } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

function parseSkipTarget(raw) {
    if (!raw) return 'auto';
    const val = String(raw).trim().toLowerCase();
    if (['tts', 'voice'].includes(val)) return 'tts';
    if (['music', 'song', 'track', 'stream', 'audio'].includes(val)) return 'music';
    if (['all', 'both'].includes(val)) return 'all';
    return 'auto';
}

module.exports = {
    name: 'skip',
    aliases: ['s', 'next'],
    category: 'Voice',
    description: 'skip the currently playing music, TTS, or both',
    data: new SlashCommandBuilder()
        .setName('skip')
        .setDescription('skip the currently playing music, TTS, or both')
        .addStringOption(opt =>
            opt.setName('target')
                .setDescription('which channel to skip (default: auto — music first, else TTS)')
                .setRequired(false)
                .addChoices(
                    { name: 'Auto (music first, else TTS)', value: 'auto' },
                    { name: 'Music / Stream', value: 'music' },
                    { name: 'TTS', value: 'tts' },
                    { name: 'All (music + TTS)', value: 'all' }
                )
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        if (!guild) {
            const msg = 'this command can only be used in a server.';
            return isInteraction
                ? messageOrInteraction.reply({ content: msg, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(msg).catch(() => {});
        }

        const perm = canControlVoice(guild, messageOrInteraction.member, user.id);
        if (!perm.ok) {
            return isInteraction
                ? messageOrInteraction.reply({ content: perm.error, ephemeral: true }).catch(() => {})
                : messageOrInteraction.reply(perm.error).catch(() => {});
        }

        const target = isInteraction
            ? parseSkipTarget(messageOrInteraction.options.getString('target'))
            : parseSkipTarget(args[0]);

        const res = skip(guild.id, target);
        let replyText;
        if (res.ok) {
            if (Array.isArray(res.skippedItems) && res.skippedItems.length > 1) {
                const labels = res.skippedItems.map(item => `**${item.title}**`).join(' and ');
                replyText = `skipped ${labels}.`;
            } else {
                replyText = `skipped **${res.skippedTitle}**.`;
            }
        } else if (target === 'tts') {
            replyText = 'nothing is currently speaking in TTS.';
        } else if (target === 'music') {
            replyText = 'nothing is currently playing on the music channel.';
        } else {
            replyText = 'nothing is currently playing.';
        }

        if (isInteraction) {
            return messageOrInteraction.reply({ content: replyText, ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply(replyText).catch(() => {});
    },
};
