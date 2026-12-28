const {
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits,
    ChannelType,
} = require('discord.js');
const { sanitizeTtsText } = require('../../utils/ttsLangDetect');
const {
    VI_VOICES,
    EN_VOICES,
    resolveVoiceInput,
    resolveAutoLanguage,
    getUserTtsSettings,
    updateUserTtsSettings,
    getAutoTtsChannels,
    addAutoTtsChannel,
    removeAutoTtsChannel,
    clearAutoTtsChannels,
} = require('../../utils/ttsManager');
const { enqueueItem } = require('../../utils/voiceManager');
const { isOwner } = require('../../utils/adminManager');
const { isEphemeral } = require('../../utils/settingsManager');

function hasChannelManagePerm(member, userId) {
    if (isOwner(userId)) return true;
    return Boolean(member?.permissions?.has?.(PermissionFlagsBits.ManageChannels));
}

function parseChannelId(arg, message) {
    if (!arg) return message?.channel?.id || null;
    const mention = arg.match(/^<#(\d{17,20})>$/);
    if (mention) return mention[1];
    if (/^\d{17,20}$/.test(arg)) return arg;
    return null;
}

module.exports = {
    name: 'tts',
    aliases: ['speak', 'saytts'],
    category: 'Voice',
    description: 'text-to-speech in voice channel with instant Google & Edge neural voices',
    data: new SlashCommandBuilder()
        .setName('tts')
        .setDescription('text-to-speech in voice channel')
        .addSubcommand(sub =>
            sub.setName('speak')
                .setDescription('speak text in your current voice channel')
                .addStringOption(opt =>
                    opt.setName('text')
                        .setDescription('text to speak')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('engine')
                .setDescription('switch between fast Google Instant (~0.2s) and Edge Neural TTS')
                .addStringOption(opt =>
                    opt.setName('mode')
                        .setDescription('TTS engine mode')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Fast — Google Instant (~0.2s, stable)', value: 'fast' },
                            { name: 'Edge Neural (rich voices, higher latency)', value: 'edge' }
                        )
                )
        )
        .addSubcommand(sub =>
            sub.setName('voice')
                .setDescription('set your preferred VI or EN voice')
                .addStringOption(opt =>
                    opt.setName('language')
                        .setDescription('language to configure')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Vietnamese (vi)', value: 'vi' },
                            { name: 'English (en)', value: 'en' }
                        )
                )
                .addStringOption(opt =>
                    opt.setName('voice')
                        .setDescription('voice alias or name (see /voices)')
                        .setRequired(true)
                        .setAutocomplete(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('speed')
                .setDescription('set your TTS playback speed (0.5 to 2.0)')
                .addNumberOption(opt =>
                    opt.setName('value')
                        .setDescription('playback speed multiplier (0.5 - 2.0)')
                        .setMinValue(0.5)
                        .setMaxValue(2.0)
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('lang')
                .setDescription('set your TTS language detection mode')
                .addStringOption(opt =>
                    opt.setName('mode')
                        .setDescription('auto-detect or force VI / EN')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Auto (EN/VI)', value: 'auto' },
                            { name: 'Vietnamese (vi)', value: 'vi' },
                            { name: 'English (en)', value: 'en' }
                        )
                )
        )
        .addSubcommand(sub =>
            sub.setName('channel')
                .setDescription('manage auto-TTS text channels for this server')
                .addStringOption(opt =>
                    opt.setName('action')
                        .setDescription('action to perform')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Add channel', value: 'add' },
                            { name: 'Remove channel', value: 'remove' },
                            { name: 'List channels', value: 'list' },
                            { name: 'Clear all channels', value: 'clear' }
                        )
                )
                .addChannelOption(opt =>
                    opt.setName('channel')
                        .setDescription('target text channel (defaults to current channel)')
                        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice)
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub.setName('settings')
                .setDescription('view your current TTS settings and server auto-TTS channels')
        ),

    autocomplete: async (interaction) => {
        try {
            const lang = interaction.options.getString('language');
            const focused = String(interaction.options.getFocused() || '').toLowerCase();
            const pool = lang === 'en'
                ? Object.values(EN_VOICES)
                : lang === 'vi'
                    ? Object.values(VI_VOICES)
                    : [...Object.values(VI_VOICES), ...Object.values(EN_VOICES)];

            const filtered = pool.filter(v =>
                v.alias.toLowerCase().includes(focused) ||
                v.label.toLowerCase().includes(focused) ||
                v.name.toLowerCase().includes(focused)
            );

            await interaction.respond(
                filtered.slice(0, 25).map(v => ({
                    name: `${v.label} (${v.alias})`.slice(0, 100),
                    value: v.alias,
                }))
            );
        } catch {
            await interaction.respond([]).catch(() => {});
        }
    },

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const user = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;
        const ephemeral = isInteraction ? isEphemeral(user.id) : false;

        const reply = async (payload, forceEphemeral = null) => {
            const opts = typeof payload === 'string' ? { content: payload } : { ...payload };
            if (isInteraction) {
                const useEph = forceEphemeral !== null ? forceEphemeral : ephemeral;
                if (messageOrInteraction.deferred || messageOrInteraction.replied) {
                    return messageOrInteraction.editReply(opts).catch(() => {});
                }
                return messageOrInteraction.reply({ ...opts, ephemeral: useEph }).catch(() => {});
            }
            return messageOrInteraction.reply(opts).catch(() => {});
        };

        if (!guild) {
            return reply('this command can only be used in a server.', true);
        }

        let subcommand = null;
        let prefixSpeakFromSlice = false;
        if (isInteraction) {
            subcommand = messageOrInteraction.options.getSubcommand();
        } else {
            const first = (args[0] || '').toLowerCase();
            if (['engine', 'voice', 'speed', 'lang', 'channel', 'settings'].includes(first)) {
                subcommand = first;
            } else if (first === 'speak') {
                subcommand = 'speak';
                prefixSpeakFromSlice = true;
            } else {
                subcommand = 'speak';
            }
        }

        // --- ENGINE ---
        if (subcommand === 'engine') {
            const mode = isInteraction
                ? messageOrInteraction.options.getString('mode')
                : (args[1] || '').toLowerCase();

            if (!['fast', 'edge'].includes(mode)) {
                return reply('engine mode must be `fast` or `edge`. usage: `f tts engine fast`', true);
            }

            await updateUserTtsSettings(user.id, { engine: mode });
            const desc = mode === 'fast'
                ? '**fast** (Google Instant ~0.2s, stable)'
                : '**edge** (Edge Neural, rich voices, higher latency)';
            return reply(`updated your TTS engine to ${desc}.`);
        }

        // --- SETTINGS ---
        if (subcommand === 'settings') {
            const settings = getUserTtsSettings(user.id);
            const autoChannels = getAutoTtsChannels(guild.id);
            const channelText = autoChannels.length > 0
                ? autoChannels.map(id => `<#${id}>`).join(', ')
                : 'none configured';
            const engineLabel = settings.engine === 'edge'
                ? 'edge (neural)'
                : 'fast (instant ~0.2s)';

            const embed = new EmbedBuilder()
                .setColor('#ddbec3')
                .setTitle(`TTS settings for ${user.username}`)
                .addFields(
                    { name: 'Engine', value: `\`${engineLabel}\``, inline: true },
                    { name: 'Vietnamese Voice', value: `\`${settings.viVoice}\``, inline: true },
                    { name: 'English Voice', value: `\`${settings.enVoice}\``, inline: true },
                    { name: 'Speed', value: `\`${settings.speed}x\``, inline: true },
                    { name: 'Language Mode', value: `\`${settings.langMode}\``, inline: true },
                    { name: 'Server Auto-TTS Channels', value: channelText, inline: false }
                )
                .setFooter({ text: 'use f voices (or /voices) to see all available voices' });

            return reply({ embeds: [embed] });
        }

        // --- VOICE ---
        if (subcommand === 'voice') {
            let langArg;
            let voiceArg;

            if (isInteraction) {
                langArg = messageOrInteraction.options.getString('language');
                voiceArg = messageOrInteraction.options.getString('voice');
            } else {
                const arg1 = (args[1] || '').toLowerCase();
                if (['vi', 'en'].includes(arg1)) {
                    langArg = arg1;
                    voiceArg = args.slice(2).join(' ').trim();
                } else {
                    langArg = null;
                    voiceArg = args.slice(1).join(' ').trim();
                }
            }

            if (!voiceArg) {
                return reply('usage: `f tts voice [vi|en] <voice>` (see `f voices` for options).', true);
            }

            const resolved = langArg
                ? resolveVoiceInput(voiceArg, langArg)
                : resolveVoiceInput(voiceArg);
            if (!resolved) {
                const langHint = langArg ? ` ${langArg.toUpperCase()}` : '';
                return reply(`unknown${langHint} voice \`${voiceArg}\`. run \`f voices\` to see available voices.`, true);
            }

            const targetLang = langArg || resolved.lang;
            const patch = targetLang === 'en'
                ? { enVoice: resolved.voice.name }
                : { viVoice: resolved.voice.name };
            patch.engine = resolved.voice.engine === 'edge' ? 'edge' : 'fast';
            await updateUserTtsSettings(user.id, patch);

            const edgeNote = patch.engine === 'edge'
                ? ' *(use `f tts engine fast` for ~0.2s instant mode)*'
                : '';
            return reply(`updated your **${targetLang.toUpperCase()}** TTS voice to **${resolved.voice.label}** (\`${resolved.voice.name}\`).${edgeNote}`);
        }

        // --- SPEED ---
        if (subcommand === 'speed') {
            const rawVal = isInteraction
                ? messageOrInteraction.options.getNumber('value')
                : Number(args[1]);

            if (!Number.isFinite(rawVal) || rawVal < 0.5 || rawVal > 2.0) {
                return reply('speed must be a number between `0.5` and `2.0`. usage: `f tts speed 1.25`', true);
            }

            const updated = await updateUserTtsSettings(user.id, { speed: rawVal });
            return reply(`updated your TTS speed to **${updated.speed}x**.`);
        }

        // --- LANG ---
        if (subcommand === 'lang') {
            const mode = isInteraction
                ? messageOrInteraction.options.getString('mode')
                : (args[1] || '').toLowerCase();

            if (!['auto', 'vi', 'en'].includes(mode)) {
                return reply('language mode must be `auto`, `vi`, or `en`. usage: `f tts lang auto`', true);
            }

            await updateUserTtsSettings(user.id, { langMode: mode });
            return reply(`updated your TTS language mode to **${mode}**.`);
        }

        // --- CHANNEL (Auto-TTS) ---
        if (subcommand === 'channel') {
            let action = 'list';
            let targetChannelId = messageOrInteraction.channel?.id || null;

            if (isInteraction) {
                action = messageOrInteraction.options.getString('action');
                const optCh = messageOrInteraction.options.getChannel('channel');
                if (optCh) targetChannelId = optCh.id;
            } else {
                const arg1 = (args[1] || '').toLowerCase();
                const arg2 = args[2];
                if (!arg1 || arg1 === 'list') {
                    action = 'list';
                } else if (arg1 === 'clear') {
                    action = 'clear';
                } else if (arg1 === 'on' || arg1 === 'add') {
                    action = 'add';
                    targetChannelId = parseChannelId(arg2, messageOrInteraction) || messageOrInteraction.channel?.id;
                } else if (arg1 === 'off') {
                    if (arg2) {
                        const parsedId = parseChannelId(arg2, messageOrInteraction);
                        if (!parsedId) {
                            return reply('usage: `f tts channel off [#channel]`', true);
                        }
                        action = 'remove';
                        targetChannelId = parsedId;
                    } else {
                        const currentId = messageOrInteraction.channel?.id;
                        const activeChannels = getAutoTtsChannels(guild.id);
                        if (currentId && activeChannels.includes(currentId)) {
                            action = 'remove';
                            targetChannelId = currentId;
                        } else {
                            action = 'clear';
                        }
                    }
                } else if (arg1 === 'remove' || arg1 === 'rm' || arg1 === 'del') {
                    action = 'remove';
                    targetChannelId = parseChannelId(arg2, messageOrInteraction) || messageOrInteraction.channel?.id;
                } else {
                    const parsedId = parseChannelId(args[1], messageOrInteraction);
                    if (parsedId) {
                        action = 'add';
                        targetChannelId = parsedId;
                    } else {
                        return reply('usage: `f tts channel [on/add #channel | off/remove #channel | list | clear]`', true);
                    }
                }
            }

            if (action === 'list') {
                const channels = getAutoTtsChannels(guild.id);
                if (channels.length === 0) {
                    return reply('no auto-TTS channels configured in this server. use `f tts channel add #channel` to add one.');
                }
                return reply(`auto-TTS channels in this server: ${channels.map(id => `<#${id}>`).join(', ')}\n*(tip: start a message with \`.\` or \`//\` to skip auto-TTS)*`);
            }

            if (!hasChannelManagePerm(member, user.id)) {
                return reply('you need the **Manage Channels** permission to configure auto-TTS channels.', true);
            }

            if (action === 'clear') {
                await clearAutoTtsChannels(guild.id);
                return reply('cleared all auto-TTS channels for this server.');
            }

            if (!targetChannelId) {
                return reply('could not determine target channel.', true);
            }

            if (action === 'add') {
                await addAutoTtsChannel(guild.id, targetChannelId);
                return reply(`enabled auto-TTS in <#${targetChannelId}>. messages sent there while you are in VC will be spoken automatically (prefix with \`.\` or \`//\` to ignore).`);
            }

            if (action === 'remove') {
                await removeAutoTtsChannel(guild.id, targetChannelId);
                return reply(`disabled auto-TTS in <#${targetChannelId}>.`);
            }
        }

        // --- SPEAK ---
        const rawText = isInteraction
            ? messageOrInteraction.options.getString('text')
            : (prefixSpeakFromSlice ? args.slice(1) : args).join(' ').trim();

        if (!rawText) {
            return reply('please provide text to speak. usage: `f tts <text>` (or `f tts settings`)', true);
        }

        const vc = member?.voice?.channel;
        if (!vc) {
            return reply('you need to join a voice channel first.', true);
        }

        const cleanText = sanitizeTtsText(rawText, isInteraction ? null : messageOrInteraction);
        if (!cleanText) {
            return reply('nothing speakable left after removing links/emojis/formatting.', true);
        }

        const settings = getUserTtsSettings(user.id);
        const lang = settings.langMode === 'auto'
            ? resolveAutoLanguage(guild.id, user.id, cleanText)
            : settings.langMode;
        const voice = lang === 'en' ? settings.enVoice : settings.viVoice;

        if (isInteraction) {
            await messageOrInteraction.deferReply({ ephemeral: true }).catch(() => {});
        }

        const res = await enqueueItem(guild, vc, {
            type: 'tts',
            text: cleanText,
            voice,
            lang,
            speed: settings.speed,
            engine: settings.engine,
            requestedBy: user.tag || user.username,
            message: isInteraction ? null : messageOrInteraction,
            title: `TTS: ${cleanText.slice(0, 40)}`,
        });

        if (!res.ok) {
            return reply(res.error || 'failed to queue TTS.', true);
        }

        if (isInteraction) {
            const statusText = res.nowPlaying
                ? `speaking in **${vc.name}** (\`${lang.toUpperCase()}\`, \`${settings.speed}x\`)...`
                : `queued TTS at position **#${res.position}** (\`${lang.toUpperCase()}\`, \`${settings.speed}x\`).`;
            return messageOrInteraction.editReply({ content: statusText }).catch(() => {});
        }
        // Prefix mode: voiceManager handles 🗣️ / 🤐 reactions on the message directly without spamming chat.
    },
};
