const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

const symbols = ["+", "-", "*", "/", ":", "x"];

module.exports = {
    name: 'math',
    aliases: ['maths'],
    category: 'Utility',
    description: 'do some math',
    data: new SlashCommandBuilder()
        .setName('math')
        .setDescription('do some math')
        .addStringOption(opt =>
            opt.setName('expression')
                .setDescription('ex: 1 + 1 or 10 * 2')
                .setRequired(true)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        let tokens = [];
        if (isInteraction) {
            const expr = messageOrInteraction.options.getString('expression');
            tokens = expr.trim().split(/ +/g);
        } else {
            tokens = args;
        }

        if (!tokens.length || !tokens[0]) {
            const err = 'missing arguments! (remember to seperate your numbers and symbols! ex: 1 + 1)';
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        if (Number.isNaN(+tokens[0])) {
            const err = 'wrong arguments! (must be a number)';
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        let total = 0;
        let cSymbol = "+";

        tokens.forEach(index => {
            if (!isNaN(index)) {
                switch (cSymbol) {
                    case "x":
                    case "*":
                        total *= Number(index);
                        break;
                    case "+":
                        total += Number(index);
                        break;
                    case "-":
                        total -= Number(index);
                        break;
                    case "/":
                    case ":":
                        total /= Number(index);
                        break;
                }
            }
            if (symbols.includes(index)) cSymbol = index;
        });

        const reply = `${total}`;
        if (isInteraction) {
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ content: reply, components, ephemeral });
        } else {
            await messageOrInteraction.reply(reply);
        }
    }
};
