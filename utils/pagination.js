const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');

/**
 * Modern discord.js v14 pagination utility supporting both prefix messages and ephemeral slash commands.
 */
async function pagination({ embeds, channel, interaction, author, ephemeral = true, time = 60000 }) {
    if (!embeds || !embeds.length) return;

    const getButtons = (page) => {
        const prevBtn = new ButtonBuilder()
            .setCustomId('pag_prev')
            .setLabel('◀')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(page === 0);

        const pageIndicator = new ButtonBuilder()
            .setCustomId('pag_indicator')
            .setLabel(`${page + 1}/${embeds.length}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true);

        const nextBtn = new ButtonBuilder()
            .setCustomId('pag_next')
            .setLabel('▶')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(page === embeds.length - 1);

        const row = new ActionRowBuilder().addComponents(prevBtn, pageIndicator, nextBtn);

        // Add "Send to channel" button for ephemeral slash command view
        if (ephemeral && interaction) {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('send_to_channel')
                    .setLabel('Send to channel')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('📢')
            );
        }

        return row;
    };

    if (embeds.length === 1) {
        const singleRow = ephemeral && interaction
            ? [new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('send_to_channel')
                    .setLabel('Send to channel')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('📢')
            )]
            : [];

        if (interaction) {
            if (interaction.deferred || interaction.replied) {
                return interaction.editReply({ embeds: [embeds[0]], components: singleRow });
            }
            return interaction.reply({ embeds: [embeds[0]], components: singleRow, ephemeral });
        }
        return channel.send({ embeds: [embeds[0]] });
    }

    let currentPage = 0;
    let curMessage;

    if (interaction) {
        if (interaction.deferred || interaction.replied) {
            curMessage = await interaction.editReply({
                embeds: [embeds[currentPage]],
                components: [getButtons(currentPage)],
            });
        } else {
            curMessage = await interaction.reply({
                embeds: [embeds[currentPage]],
                components: [getButtons(currentPage)],
                ephemeral,
                fetchReply: true,
            });
        }
    } else {
        curMessage = await channel.send({
            embeds: [embeds[currentPage]],
            components: [getButtons(currentPage)],
        });
    }

    const collector = curMessage.createMessageComponentCollector({
        componentType: ComponentType.Button,
        time,
    });

    collector.on('collect', async (btnInteraction) => {
        // "send_to_channel" is handled globally by main.js
        if (btnInteraction.customId === 'send_to_channel' || btnInteraction.customId === 'sent_to_channel_done') {
            return;
        }

        if (author && btnInteraction.user.id !== author.id) {
            return btnInteraction.reply({
                content: 'this button is not for you!',
                ephemeral: true,
            });
        }

        if (btnInteraction.customId === 'pag_prev') {
            if (currentPage > 0) currentPage--;
        } else if (btnInteraction.customId === 'pag_next') {
            if (currentPage < embeds.length - 1) currentPage++;
        }

        await btnInteraction.update({
            embeds: [embeds[currentPage]],
            components: [getButtons(currentPage)],
        });
    });

    collector.on('end', async () => {
        const disabledRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('pag_prev').setLabel('◀').setStyle(ButtonStyle.Primary).setDisabled(true),
            new ButtonBuilder().setCustomId('pag_indicator').setLabel(`${currentPage + 1}/${embeds.length}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
            new ButtonBuilder().setCustomId('pag_next').setLabel('▶').setStyle(ButtonStyle.Primary).setDisabled(true)
        );

        try {
            if (interaction) {
                await interaction.editReply({ components: [disabledRow] }).catch(() => {});
            } else {
                await curMessage.edit({ components: [disabledRow] }).catch(() => {});
            }
        } catch {
            // Ignore if deleted
        }
    });

    return curMessage;
}

module.exports = { pagination };
