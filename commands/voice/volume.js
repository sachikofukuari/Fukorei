const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const {
    getGuildVoiceSettings,
    setGuildVolume,
    setGuildNormalize,
    canControlVoice,
} = require('../../utils/voiceManager');
const { isEphemeral } = require('../../utils/settingsManager');

function parseToggle(raw) {
    if (raw === undefined || raw === null) return null;
    const val = String(raw).trim().toLowerCase();
    if (['on', 'true', '1', 'enable', 'enabled', 'yes'].includes(val)) return true;
    if (['off', 'false', '0', 'disable', 'disabled', 'no'].includes(val)) return false;
    return null;
}

function buildStatusEmbed(guildId) {
    const { volume, normalize } = getGuildVoiceSettings(guildId);
    return new EmbedBuilder()
        .setColor('#ddbec3')
        .setTitle('Voice Audio Settings')
        .addFields(
            { name: 'Volume', value: `**${volume}%**`, inline: true },
            { name: 'Loudness Equalizer', value: `**${normalize ? 'ON' : 'OFF'}**`, inline: true },
            {
                name: 'Usage',
                value: '`f vol 80` — set volume live (0–200%)\n`f vol eq on/off` — toggle loudness equalizer\n`f vol reset` — reset volume to 100% & equalizer to ON',
                inline: false,
            }
        );
}

module.exports = {
    name: 'volume',
    aliases: ['vol', 'v'],
    category: 'Voice',
    description: 'view or adjust VC playback volume (0-200%) and loudness equalizer',
    data: new SlashCommandBuilder()
        .setName('volume')
        .setDescription('view or adjust VC playback volume (0-200%) and loudness equalizer')
        .addIntegerOption(opt =>
            opt.setName('level')
                .setDescription('volume percentage (0-200, default 100)')
                .setMinValue(0)
                .setMaxValue(200)
                .setRequired(false)
        )
        .addBooleanOption(opt =>
            opt.setName('equalize')
                .setDescription('toggle real-time volume equalization for all videos/streams/TTS')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const guild = messageOrInteraction.guild;
        const member = messageOrInteraction.member;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        const reply = (contentOrPayload, forceEphemeral = false) => {
            if (typeof contentOrPayload === 'string') {
                return isInteraction
                    ? messageOrInteraction.reply({ content: contentOrPayload, ephemeral: forceEphemeral || ephemeral }).catch(() => {})
                    : messageOrInteraction.reply(contentOrPayload).catch(() => {});
            }
            return isInteraction
                ? messageOrInteraction.reply({ ...contentOrPayload, ephemeral: forceEphemeral || ephemeral }).catch(() => {})
                : messageOrInteraction.reply(contentOrPayload).catch(() => {});
        };

        if (!guild) {
            return reply('this command can only be used in a server.', true);
        }

        if (isInteraction) {
            const level = messageOrInteraction.options.getInteger('level');
            const equalize = messageOrInteraction.options.getBoolean('equalize');

            if (level === null && equalize === null) {
                return reply({ embeds: [buildStatusEmbed(guild.id)] });
            }

            const perm = canControlVoice(guild, member, user.id);
            if (!perm.ok) {
                return reply(perm.error, true);
            }

            const parts = [];
            if (level !== null) {
                const res = await setGuildVolume(guild.id, level);
                parts.push(
                    `volume set to **${res.volume}%**${res.appliedLive ? ' *(applied live)*' : ''}`
                );
            }
            if (equalize !== null) {
                const res = await setGuildNormalize(guild.id, equalize);
                parts.push(
                    `loudness equalizer set to **${res.normalize ? 'ON' : 'OFF'}** *(takes effect on next track/message)*`
                );
            }
            return reply(parts.join('\n'));
        }

        // Prefix handling
        const first = args[0]?.toLowerCase();
        if (!first) {
            return reply({ embeds: [buildStatusEmbed(guild.id)] });
        }

        const perm = canControlVoice(guild, member, user.id);
        if (!perm.ok) {
            return reply(perm.error, true);
        }

        if (first === 'reset') {
            const volRes = await setGuildVolume(guild.id, 100);
            const eqRes = await setGuildNormalize(guild.id, true);
            return reply(
                `reset volume to **${volRes.volume}%**${volRes.appliedLive ? ' *(applied live)*' : ''} and loudness equalizer to **${eqRes.normalize ? 'ON' : 'OFF'}** *(takes effect on next track/message)*`
            );
        }

        if (['eq', 'normalize', 'equalize'].includes(first)) {
            const toggle = parseToggle(args[1]);
            if (toggle === null) {
                return reply('usage: `f vol eq <on|off>` (accepts `on`, `off`, `true`, `false`, `1`, `0`).', true);
            }
            const res = await setGuildNormalize(guild.id, toggle);
            return reply(
                `loudness equalizer set to **${res.normalize ? 'ON' : 'OFF'}** *(takes effect on next track/message)*`
            );
        }

        const cleaned = first.endsWith('%') ? first.slice(0, -1) : first;
        if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
            return reply('invalid volume value. use `f vol <0-200>`, `f vol eq <on|off>`, or `f vol reset`.', true);
        }

        const parsed = Number(cleaned);
        if (!Number.isFinite(parsed)) {
            return reply('invalid volume value. use `f vol <0-200>`.', true);
        }

        const res = await setGuildVolume(guild.id, parsed);
        return reply(
            `volume set to **${res.volume}%**${res.appliedLive ? ' *(applied live)*' : ''}`
        );
    },
};
