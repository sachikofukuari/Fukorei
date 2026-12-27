const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { VI_VOICES, EN_VOICES } = require('../../utils/ttsManager');
const { isEphemeral } = require('../../utils/settingsManager');

function formatVoiceSection(voices) {
    const fast = voices.filter(v => v.engine === 'fast');
    const edge = voices.filter(v => v.engine !== 'fast');
    const lines = [];
    if (fast.length > 0) {
        lines.push('**Instant Voices (`fast` ~0.2s, default):**');
        for (const v of fast) {
            lines.push(`• \`${v.alias}\` — **${v.label}** (\`${v.name}\`)`);
        }
    }
    if (edge.length > 0) {
        if (lines.length > 0) lines.push('');
        lines.push('**Edge Neural Voices (`edge`):**');
        for (const v of edge) {
            lines.push(`• \`${v.alias}\` — **${v.label}** (\`${v.name}\`)`);
        }
    }
    return lines.join('\n');
}

module.exports = {
    name: 'voices',
    aliases: ['ttsvoices'],
    category: 'Voice',
    description: 'list available instant and Edge neural EN/VI TTS voices',
    data: new SlashCommandBuilder()
        .setName('voices')
        .setDescription('list available instant and Edge neural EN/VI TTS voices')
        .addStringOption(opt =>
            opt.setName('language')
                .setDescription('filter voices by language')
                .setRequired(false)
                .addChoices(
                    { name: 'All (VI + EN)', value: 'all' },
                    { name: 'Vietnamese (vi)', value: 'vi' },
                    { name: 'English (en)', value: 'en' }
                )
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        let filter = 'all';
        if (isInteraction) {
            filter = messageOrInteraction.options.getString('language') || 'all';
        } else if (args[0] && ['vi', 'en', 'all'].includes(args[0].toLowerCase())) {
            filter = args[0].toLowerCase();
        }

        const embed = new EmbedBuilder()
            .setColor('#ddbec3')
            .setTitle('Available TTS Voices')
            .setDescription('use `f tts voice <vi|en> <alias>` or `/tts voice` to switch your voice, or `f tts engine fast/edge` to switch engines.');

        if (filter === 'all' || filter === 'vi') {
            embed.addFields({
                name: 'Vietnamese (vi)',
                value: formatVoiceSection(Object.values(VI_VOICES)),
                inline: false,
            });
        }

        if (filter === 'all' || filter === 'en') {
            embed.addFields({
                name: 'English (en)',
                value: formatVoiceSection(Object.values(EN_VOICES)),
                inline: false,
            });
        }

        embed.addFields({
            name: 'Examples',
            value: '`f tts engine fast` • `f tts engine edge`\n`f tts voice vi google` • `f tts voice vi namminh`\n`f tts voice en google-uk` • `f tts voice en guy`\n`f tts speed 1.25` • `f tts lang auto`',
            inline: false,
        });

        if (isInteraction) {
            return messageOrInteraction.reply({ embeds: [embed], ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply({ embeds: [embed] }).catch(() => {});
    },
};
