const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { VI_VOICES, EN_VOICES } = require('../../utils/ttsManager');
const { isEphemeral } = require('../../utils/settingsManager');

module.exports = {
    name: 'voices',
    aliases: ['ttsvoices'],
    category: 'Voice',
    description: 'list available free EN/VI neural TTS voices',
    data: new SlashCommandBuilder()
        .setName('voices')
        .setDescription('list available free EN/VI neural TTS voices')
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
            .setTitle('Available Free Neural TTS Voices')
            .setDescription('use `f tts voice <vi|en> <alias>` or `/tts voice` to switch your voice.');

        if (filter === 'all' || filter === 'vi') {
            const viLines = Object.values(VI_VOICES).map(
                v => `• \`${v.alias}\` — **${v.label}** (\`${v.name}\`)`
            );
            embed.addFields({
                name: 'Vietnamese (vi)',
                value: viLines.join('\n'),
                inline: false,
            });
        }

        if (filter === 'all' || filter === 'en') {
            const enLines = Object.values(EN_VOICES).map(
                v => `• \`${v.alias}\` — **${v.label}** (\`${v.name}\`)`
            );
            embed.addFields({
                name: 'English (en)',
                value: enLines.join('\n'),
                inline: false,
            });
        }

        embed.addFields({
            name: 'Examples',
            value: '`f tts voice vi namminh`\n`f tts voice en guy`\n`f tts speed 1.25` • `f tts lang auto`',
            inline: false,
        });

        if (isInteraction) {
            return messageOrInteraction.reply({ embeds: [embed], ephemeral }).catch(() => {});
        }
        return messageOrInteraction.reply({ embeds: [embed] }).catch(() => {});
    },
};
