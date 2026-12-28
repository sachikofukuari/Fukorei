const { SlashCommandBuilder } = require('discord.js');
const { stop, canControlVoice } = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

function parseStopTarget(raw) {
    if (!raw) return 'all';
    const val = String(raw).trim().toLowerCase();
    if (['tts', 'voice'].includes(val)) return 'tts';
    if (['music', 'song', 'track', 'stream', 'audio'].includes(val)) return 'music';
    if (['all', 'both'].includes(val)) return 'all';
    return 'all';
}

module.exports = {
    name: 'stop',
    aliases: ['clear'],
    category: 'Voice',
    description: 'stop playback and clear the voice queue (all, music, or TTS)',
    data: new SlashCommandBuilder()
        .setName('stop')
        .setDescription('stop playback and clear the voice queue (all, music, or TTS)')
        .addStringOption(opt =>
            opt.setName('target')
                .setDescription('which channel to stop and clear (default: all)')
                .setRequired(false)
                .addChoices(
                    { name: 'All (music + TTS)', value: 'all' },
                    { name: 'Music / Stream', value: 'music' },
                    { name: 'TTS', value: 'tts' }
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
            ? parseStopTarget(messageOrInteraction.options.getString('target'))
            : parseStopTarget(args[0]);

        const res = stop(guild.id, target);
        let replyText;
        if (res.ok) {
            const label = target === 'tts'
                ? 'TTS playback'
                : (target === 'music' ? 'music playback' : 'playback');
            replyText = `stopped ${label}${res.clearedCount > 0 ? ` and cleared **${res.clearedCount}** queued item(s)` : ''}.`;
        } else if (target === 'tts') {
            replyText = 'nothing is currently speaking or queued in TTS.';
        } else if (target === 'music') {
            replyText = 'nothing is currently playing or queued on the music channel.';
        } else {
            replyText = 'nothing is currently playing or queued.';
        }

        if (isInteraction) {
            return messageOrInteraction.reply({ content: replyText, ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply(replyText).catch(() => {});
    },
};
