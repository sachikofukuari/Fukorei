const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "github",
    category: "Utility",
    description: "github commands",
    data: new SlashCommandBuilder()
        .setName('github')
        .setDescription('github commands')
        .addStringOption(opt =>
            opt.setName('section')
                .setDescription('section (commits, main, commands)')
                .setRequired(false)
                .addChoices(
                    { name: 'commits', value: 'commits' },
                    { name: 'main', value: 'main' },
                    { name: 'commands', value: 'commands' }
                )
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        let section = null;
        if (isInteraction) {
            section = messageOrInteraction.options.getString('section');
        } else if (args && args[0]) {
            section = args[0].toLowerCase();
        }

        let reply;
        switch (section) {
            case "commits":
                reply = 'here are the commits, basiclly whats changed in my code\n<https://github.com/arizl/Fukorei/commits/main>';
                break;
            case "main":
                reply = 'here is the main.js file:\n<https://github.com/arizl/Fukorei/blob/main/main.js>';
                break;
            case "commands":
                reply = 'here are the commands .js files:\n<https://github.com/arizl/Fukorei/tree/main/commands>';
                break;
            default:
                reply = 'the repository for fukorei: <https://github.com/arizl/Fukorei>';
                break;
        }

        if (isInteraction) {
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ content: reply, components, ephemeral });
        } else {
            await messageOrInteraction.reply(reply);
        }
    }
};
