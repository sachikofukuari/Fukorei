const { SlashCommandBuilder } = require('discord.js');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: "changelogs",
    category: "Utility",
    description: "give access to changelog content",
    data: new SlashCommandBuilder()
        .setName('changelogs')
        .setDescription('give access to changelog content'),

    run: async (client, messageOrInteraction) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const guild = messageOrInteraction.guild;
        const member = messageOrInteraction.member;
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        if (!guild || !member) return;

        const role = guild.roles.cache.find(r => r.name === "segs changelog");
        if (!role) {
            const err = 'role "segs changelog" not found!';
            return isInteraction
                ? messageOrInteraction.reply({ content: err, ephemeral: true })
                : messageOrInteraction.reply(err);
        }

        if (member.roles.cache.has(role.id)) {
            const already = 'you already have access to the changelogs channel!';
            const components = (ephemeral && isInteraction) ? [createShareRow()] : [];
            return isInteraction
                ? messageOrInteraction.reply({ content: already, components, ephemeral })
                : messageOrInteraction.reply(already);
        }

        try {
            await member.roles.add(role);
            const ok = 'you now have access to changelogs channel!';
            const components = (ephemeral && isInteraction) ? [createShareRow()] : [];
            return isInteraction
                ? messageOrInteraction.reply({ content: ok, components, ephemeral })
                : messageOrInteraction.reply(ok);
        } catch (err) {
            console.error(err);
            const errPerm = 'failed to add role!';
            return isInteraction
                ? messageOrInteraction.reply({ content: errPerm, ephemeral: true })
                : messageOrInteraction.reply(errPerm);
        }
    }
};
