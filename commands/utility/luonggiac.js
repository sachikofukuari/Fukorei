const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { pagination } = require('../../utils/pagination');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'luonggiac',
    aliases: ['dmlg'],
    category: 'Utility',
    description: 'công thức lượng giác',
    data: new SlashCommandBuilder()
        .setName('luonggiac')
        .setDescription('dmlg')
        .addIntegerOption(opt =>
            opt.setName('page')
                .setDescription('page number (1, 2, 3)')
                .setRequired(false)
                .setMinValue(1)
                .setMaxValue(3)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        const lg1 = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle("cơ bản")
            .setImage("https://media.discordapp.net/attachments/606112569622659072/963798180548476938/dmlg2..PNG?width=427&height=130");

        const lg2 = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle("cos đối - sin bù - phụ chéo - khác pi tan")
            .setDescription("• cos đối: cos(-x) = cos(x), sin(-x) = -sin(x)\n• sin bù: sin(π - x) = sin(x), cos(π - x) = -cos(x)\n• phụ chéo: sin(π/2 - x) = cos(x), cos(π/2 - x) = sin(x)\n• khác pi tan: tan(x + π) = tan(x), cot(x + π) = cot(x)");

        const lg3 = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle("công thức tổng hiệu")
            .setDescription("sin tổng = sincos+cossin\nsin hiệu = sincos-cossin\ncos tổng = coscos-sinsin\ncos hiệu = coscos+sinsin\ntan tổng = tổng tan/1 - tích tan\ntan hiệu = hiệu tan/1 + tích tan");

        const pages = [lg1, lg2, lg3];

        let targetPage = null;
        if (isInteraction) {
            targetPage = messageOrInteraction.options.getInteger('page');
        } else if (args && args[0]) {
            targetPage = parseInt(args[0], 10);
        }

        const components = (isInteraction && ephemeral) ? [createShareRow()] : [];

        if (targetPage === 1) {
            return isInteraction
                ? messageOrInteraction.reply({ embeds: [lg1], components, ephemeral })
                : messageOrInteraction.reply({ embeds: [lg1] });
        }
        if (targetPage === 2) {
            return isInteraction
                ? messageOrInteraction.reply({ embeds: [lg2], components, ephemeral })
                : messageOrInteraction.reply({ embeds: [lg2] });
        }
        if (targetPage === 3) {
            return isInteraction
                ? messageOrInteraction.reply({ embeds: [lg3], components, ephemeral })
                : messageOrInteraction.reply({ embeds: [lg3] });
        }

        await pagination({
            embeds: pages,
            channel: messageOrInteraction.channel,
            interaction: isInteraction ? messageOrInteraction : null,
            author,
            ephemeral,
            time: 60000,
        });
    }
};
