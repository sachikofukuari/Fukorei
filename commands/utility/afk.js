const { SlashCommandBuilder } = require('discord.js');
const schema = require('../../schema/afkschema');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'afk',
    category: 'Utility',
    description: 'makes you afk!',
    data: new SlashCommandBuilder()
        .setName('afk')
        .setDescription('makes you afk!')
        .addStringOption(opt =>
            opt.setName('reason')
                .setDescription('reason for being afk')
                .setRequired(false)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const member = messageOrInteraction.member;
        const guild = messageOrInteraction.guild;
        if (!guild || !member) return;

        let reason;
        if (isInteraction) {
            reason = messageOrInteraction.options.getString('reason') || 'no reason!';
        } else {
            reason = args.join(" ") || 'no reason!';
        }

        const afknick = '[AFK] ';
        const nickbfr = member.displayName;

        let data;
        try {
            data = await schema.findOne({ userId: author.id, guildId: guild.id });
            if (!data) {
                data = await schema.create({ userId: author.id, guildId: guild.id });
            }
        } catch (e) {
            console.error('AFK DB Error:', e);
        }

        const replyMsg = `<@${author.id}> i set your afk: ${reason}`;

        if (guild.ownerId !== author.id) {
            try {
                if (!nickbfr.startsWith('[AFK]')) {
                    await member.setNickname(`${afknick}${nickbfr.slice(0, 26)}`);
                }
            } catch {}
        }

        if (data) {
            data.afk = true;
            data.afkreason = reason;
            data.nickbefore = nickbfr;
            await data.save();
        }

        if (isInteraction) {
            const ephemeral = isEphemeral(author.id);
            const components = ephemeral ? [createShareRow()] : [];
            await messageOrInteraction.reply({ content: replyMsg, components, ephemeral });
        } else {
            await messageOrInteraction.channel.send(replyMsg);
        }
    }
};
