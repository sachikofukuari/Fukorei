const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');

/**
 * Fisher-Yates array shuffle
 */
function shuffleArray(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/**
 * Parses input string or args into clean player names
 */
function parsePlayers(rawText, args) {
    if (!rawText && (!args || !args.length)) return [];
    const text = rawText || args.join(" ");

    let list = [];
    if (text.includes(",") && !text.includes("\n")) {
        list = text.split(",").map(p => p.trim()).filter(Boolean);
    } else if (text.includes("\n")) {
        list = text.split("\n").map(p => p.trim()).filter(Boolean);
    } else {
        list = text.split(/\s+/).map(p => p.trim()).filter(Boolean);
    }
    return list;
}

/**
 * Generates the team embed
 */
function buildTeamEmbed(shuffledList, author) {
    const mid = Math.ceil(shuffledList.length / 2);
    const team1 = shuffledList.slice(0, mid);
    const team2 = shuffledList.slice(mid);

    const team1List = team1.map((p, idx) => `**${idx + 1}.** ${p}`).join('\n') || '*empty*';
    const team2List = team2.map((p, idx) => `**${idx + 1}.** ${p}`).join('\n') || '*empty*';

    const embed = new EmbedBuilder()
        .setColor("#ddbec3")
        .setTitle(`🎲 Custom Teams (${shuffledList.length} players)`)
        .addFields(
            { name: `🔵 Team 1 (${team1.length})`, value: team1List, inline: true },
            { name: `🔴 Team 2 (${team2.length})`, value: team2List, inline: true }
        )
        .setFooter({
            text: `requested by ${author.username} • click reshuffle to reroll`,
            iconURL: author.displayAvatarURL ? author.displayAvatarURL() : null
        })
        .setTimestamp();

    if (team1.length !== team2.length) {
        embed.setDescription(`⚠️ Note: Teams are uneven (${team1.length} vs ${team2.length})`);
    }

    return embed;
}

module.exports = {
    name: 'shuffle',
    aliases: ['team', 'teams', 'custom', '5v5', 'chia-team'],
    category: 'Fun',
    description: 'shuffle players into 2 teams',
    data: new SlashCommandBuilder()
        .setName('shuffle')
        .setDescription('shuffle players into 2 teams')
        .addStringOption(opt =>
            opt.setName('players')
                .setDescription('names separated by space (ex: p1 p2 p3 ... p10)')
                .setRequired(true)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        const rawText = isInteraction ? messageOrInteraction.options.getString('players') : null;
        const players = parsePlayers(rawText, args);

        if (!players || players.length < 2) {
            const err = "missing arguments! need at least 2 players to shuffle. ```ex: f shuffle player1 player2 ... player10```";
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        let currentShuffled = shuffleArray(players);
        let currentEmbed = buildTeamEmbed(currentShuffled, author);

        const getRow = (disabled = false) => {
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('reshuffle_teams')
                    .setLabel('Reshuffle')
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji('🔀')
                    .setDisabled(disabled)
            );

            if (isInteraction && ephemeral) {
                row.addComponents(
                    new ButtonBuilder()
                        .setCustomId('send_to_channel')
                        .setLabel('Send to channel')
                        .setStyle(ButtonStyle.Secondary)
                        .setEmoji('📢')
                        .setDisabled(disabled)
                );
            }

            return row;
        };

        let replyHandle;
        if (isInteraction) {
            replyHandle = await messageOrInteraction.reply({
                embeds: [currentEmbed],
                components: [getRow()],
                ephemeral,
                fetchReply: true,
            });
        } else {
            replyHandle = await messageOrInteraction.reply({
                embeds: [currentEmbed],
                components: [getRow()],
            });
        }

        // Reshuffle interactive component collector (active for 2 minutes)
        const collector = replyHandle.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 120000,
        });

        collector.on('collect', async (btnInt) => {
            // "send_to_channel" is handled globally by main.js
            if (btnInt.customId === 'send_to_channel' || btnInt.customId === 'sent_to_channel_done') {
                return;
            }

            if (btnInt.user.id !== author.id) {
                return btnInt.reply({
                    content: 'this button is not for you!',
                    ephemeral: true,
                });
            }

            if (btnInt.customId === 'reshuffle_teams') {
                currentShuffled = shuffleArray(players);
                currentEmbed = buildTeamEmbed(currentShuffled, author);
                await btnInt.update({
                    embeds: [currentEmbed],
                    components: [getRow()],
                }).catch(() => {});
            }
        });

        collector.on('end', async () => {
            // Disable buttons after 2 minutes
            try {
                if (isInteraction) {
                    await messageOrInteraction.editReply({ components: [getRow(true)] }).catch(() => {});
                } else {
                    await replyHandle.edit({ components: [getRow(true)] }).catch(() => {});
                }
            } catch {
                // Ignore if message was deleted
            }
        });
    }
};
