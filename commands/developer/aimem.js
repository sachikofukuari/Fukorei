const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { isOwner } = require('../../utils/adminManager');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');
const {
    VALID_VIBES,
    getUserProfile,
    setUserProfile,
    resetUserProfile,
    listUserProfiles,
    getServerVibe,
    setServerVibeCustom,
    resetServerVibe,
} = require('../../utils/aiMemoryManager');

function replyTarget(messageOrInteraction, isInteraction, payload, ephemeral) {
    if (isInteraction) {
        return messageOrInteraction.reply({ ...payload, ephemeral });
    }
    return messageOrInteraction.reply(payload);
}

function formatProfileSummary(p) {
    const noteText = p.notes ? p.notes : 'none';
    return `<@${p.userId}> (\`${p.username || 'unknown'}\`) • affinity \`${p.affinity}\` • vibe \`${p.vibe}\` • msgs \`${p.interactionCount || 0}\`\nnotes: ${noteText}`;
}

module.exports = {
    name: 'aimem',
    aliases: ['memory', 'vibe'],
    category: 'Developer',
    description: 'manage ai memory and server vibe',
    data: new SlashCommandBuilder()
        .setName('aimem')
        .setDescription('manage ai memory and server vibe')
        .addSubcommand(sub =>
            sub.setName('view')
                .setDescription('view user affinity profiles')
                .addUserOption(opt =>
                    opt.setName('user')
                        .setDescription('specific user to inspect')
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub.setName('set')
                .setDescription('update a user affinity profile')
                .addUserOption(opt =>
                    opt.setName('user')
                        .setDescription('target user')
                        .setRequired(true)
                )
                .addNumberOption(opt =>
                    opt.setName('affinity')
                        .setDescription('affinity score (-10 to 10)')
                        .setMinValue(-10)
                        .setMaxValue(10)
                        .setRequired(false)
                )
                .addStringOption(opt =>
                    opt.setName('vibe')
                        .setDescription('relationship vibe')
                        .addChoices(
                            { name: 'polite', value: 'polite' },
                            { name: 'friendly', value: 'friendly' },
                            { name: 'neutral', value: 'neutral' },
                            { name: 'teasing', value: 'teasing' },
                            { name: 'bratty', value: 'bratty' },
                            { name: 'hostile', value: 'hostile' }
                        )
                        .setRequired(false)
                )
                .addStringOption(opt =>
                    opt.setName('notes')
                        .setDescription('short note on how they talk to the bot')
                        .setRequired(false)
                )
        )
        .addSubcommand(sub =>
            sub.setName('reset')
                .setDescription('reset a user affinity profile')
                .addUserOption(opt =>
                    opt.setName('user')
                        .setDescription('target user')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('server')
                .setDescription('view or edit learned server vibe')
                .addStringOption(opt =>
                    opt.setName('notes')
                        .setDescription('custom owner note about server slang/vibe')
                        .setRequired(false)
                )
                .addBooleanOption(opt =>
                    opt.setName('reset')
                        .setDescription('clear learned and custom server vibe')
                        .setRequired(false)
                )
        ),

    run: async (client, messageOrInteraction, args = []) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        if (!isOwner(author.id)) {
            return replyTarget(
                messageOrInteraction,
                isInteraction,
                { content: 'only the bot owner can use this command.' },
                true
            );
        }

        const guildId = messageOrInteraction.guild?.id || null;
        if (!guildId) {
            return replyTarget(
                messageOrInteraction,
                isInteraction,
                { content: 'this command only works inside a server.' },
                true
            );
        }

        let subcommand = 'view';
        let targetUser = null;
        let affinityOpt = null;
        let vibeOpt = null;
        let notesOpt = null;
        let resetOpt = false;

        if (isInteraction) {
            subcommand = messageOrInteraction.options.getSubcommand();
            targetUser = messageOrInteraction.options.getUser('user');
            affinityOpt = messageOrInteraction.options.getNumber('affinity');
            vibeOpt = messageOrInteraction.options.getString('vibe');
            notesOpt = messageOrInteraction.options.getString('notes');
            resetOpt = Boolean(messageOrInteraction.options.getBoolean('reset'));
        } else {
            const first = (args[0] || 'view').toLowerCase();
            if (['view', 'set', 'reset', 'server'].includes(first)) {
                subcommand = first;
                args = args.slice(1);
            }
            targetUser = messageOrInteraction.mentions?.users?.first() || null;

            if (subcommand === 'server') {
                const joined = args.join(' ').trim();
                if (joined.toLowerCase() === 'reset') {
                    resetOpt = true;
                } else if (joined) {
                    notesOpt = joined;
                }
            } else if (subcommand === 'set') {
                const cleanParts = args.filter(a => !/^<@!?[^>]+>$/.test(a));
                if (cleanParts[0] !== undefined && !Number.isNaN(Number(cleanParts[0]))) {
                    affinityOpt = Number(cleanParts.shift());
                }
                if (cleanParts[0] && VALID_VIBES.has(cleanParts[0].toLowerCase())) {
                    vibeOpt = cleanParts.shift().toLowerCase();
                }
                if (cleanParts.length > 0) {
                    notesOpt = cleanParts.join(' ');
                }
            }
        }

        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        if (subcommand === 'view') {
            if (targetUser) {
                const profile = await getUserProfile(guildId, targetUser.id, targetUser.username);
                const embed = new EmbedBuilder()
                    .setColor('#ddbec3')
                    .setTitle(`ai profile: ${targetUser.username}`)
                    .setDescription(formatProfileSummary(profile))
                    .setFooter({ text: `owner: ${author.username}` })
                    .setTimestamp();
                return replyTarget(messageOrInteraction, isInteraction, { embeds: [embed], components }, ephemeral);
            }

            const profiles = await listUserProfiles(guildId, 15);
            const lines = profiles.length > 0
                ? profiles.map(formatProfileSummary).join('\n\n')
                : 'no user profiles tracked in this server yet.';

            const embed = new EmbedBuilder()
                .setColor('#ddbec3')
                .setTitle(`ai profiles (${profiles.length})`)
                .setDescription(lines.slice(0, 4096))
                .setFooter({ text: 'use /aimem view user:<user> for details' })
                .setTimestamp();
            return replyTarget(messageOrInteraction, isInteraction, { embeds: [embed], components }, ephemeral);
        }

        if (subcommand === 'set') {
            if (!targetUser) {
                return replyTarget(messageOrInteraction, isInteraction, { content: 'mention or pick a user first.' }, true);
            }
            if (affinityOpt === null && !vibeOpt && notesOpt === null) {
                return replyTarget(messageOrInteraction, isInteraction, { content: 'provide at least one of affinity, vibe, or notes.' }, true);
            }

            const updated = await setUserProfile(guildId, targetUser.id, {
                username: targetUser.username,
                affinity: affinityOpt,
                vibe: vibeOpt,
                notes: notesOpt,
            });
            return replyTarget(
                messageOrInteraction,
                isInteraction,
                { content: `updated \`${targetUser.username}\`: affinity \`${updated.affinity}\`, vibe \`${updated.vibe}\`, notes: ${updated.notes || 'none'}` },
                ephemeral
            );
        }

        if (subcommand === 'reset') {
            if (!targetUser) {
                return replyTarget(messageOrInteraction, isInteraction, { content: 'mention or pick a user first.' }, true);
            }
            await resetUserProfile(guildId, targetUser.id);
            return replyTarget(
                messageOrInteraction,
                isInteraction,
                { content: `reset ai profile for \`${targetUser.username}\`.` },
                ephemeral
            );
        }

        if (subcommand === 'server') {
            if (resetOpt) {
                await resetServerVibe(guildId);
                return replyTarget(
                    messageOrInteraction,
                    isInteraction,
                    { content: 'cleared server vibe memory.' },
                    ephemeral
                );
            }
            if (notesOpt !== null && notesOpt !== undefined) {
                await setServerVibeCustom(guildId, notesOpt);
            }

            const current = await getServerVibe(guildId);
            const embed = new EmbedBuilder()
                .setColor('#ddbec3')
                .setTitle('server vibe')
                .setDescription([
                    `**custom notes:** ${current.customNotes || 'none'}`,
                    `**learned slang:** ${current.slangNotes || 'none'}`,
                    `**updates:** \`${current.sampleCount || 0}\``,
                ].join('\n'))
                .setTimestamp();
            return replyTarget(messageOrInteraction, isInteraction, { embeds: [embed], components }, ephemeral);
        }
    },
};
