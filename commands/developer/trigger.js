const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { addTrigger, deleteTrigger, listTriggers } = require('../../utils/triggerManager');
const { createShareRow } = require('../../utils/sendHelper');

module.exports = {
    name: 'trigger',
    aliases: ['trig', 'customtrigger'],
    category: 'Developer',
    description: 'add or remove custom triggers for cmdswithoutprfx',
    data: new SlashCommandBuilder()
        .setName('trigger')
        .setDescription('custom triggers for cmdswithoutprfx')
        .addSubcommand(sub =>
            sub.setName('add')
                .setDescription('add a trigger word')
                .addStringOption(opt =>
                    opt.setName('word')
                        .setDescription('trigger word')
                        .setRequired(true)
                )
                .addStringOption(opt =>
                    opt.setName('response')
                        .setDescription('bot response')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('remove')
                .setDescription('remove a trigger word')
                .addStringOption(opt =>
                    opt.setName('word')
                        .setDescription('trigger word')
                        .setRequired(true)
                )
        )
        .addSubcommand(sub =>
            sub.setName('list')
                .setDescription('list triggers')
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ownerId = process.env.OWNER_ID || "732043268946133133";
        const components = isInteraction ? [createShareRow()] : [];

        if (author.id !== ownerId && author.id !== "732043268946133133") {
            const noPerm = "you are not the bot dev!";
            return isInteraction
                ? messageOrInteraction.reply({ content: noPerm, ephemeral: true })
                : messageOrInteraction.reply(noPerm);
        }

        let sub = null;
        let word = null;
        let response = null;

        if (isInteraction) {
            sub = messageOrInteraction.options.getSubcommand();
            word = messageOrInteraction.options.getString('word');
            response = messageOrInteraction.options.getString('response');
        } else {
            sub = args[0]?.toLowerCase();
            if (sub === 'add') {
                const restText = args.slice(1).join(" ");
                if (restText.includes("|")) {
                    const parts = restText.split("|");
                    word = parts[0]?.trim();
                    response = parts.slice(1).join("|").trim();
                } else {
                    word = args[1];
                    response = args.slice(2).join(" ");
                }
            } else if (sub === 'remove' || sub === 'del' || sub === 'delete') {
                sub = 'remove';
                word = args.slice(1).join(" ");
            } else if (sub === 'list') {
                sub = 'list';
            }
        }

        if (sub === 'add') {
            if (!word || !response) {
                const usage = "missing arguments! ```ex: f trigger add <word> | <response>```";
                return isInteraction
                    ? messageOrInteraction.reply({ content: usage, ephemeral: true })
                    : messageOrInteraction.reply(usage);
            }

            try {
                const result = await addTrigger(word, response, author.id);
                const replyText = result.isNew
                    ? `added trigger: \`${result.trigger}\` -> ${result.response}`
                    : `updated trigger: \`${result.trigger}\` -> ${result.response}`;

                return isInteraction
                    ? messageOrInteraction.reply({ content: replyText, components, ephemeral: true })
                    : messageOrInteraction.reply(replyText);
            } catch (err) {
                console.error(err);
                const errText = "error adding trigger: " + err.message;
                return isInteraction
                    ? messageOrInteraction.reply({ content: errText, ephemeral: true })
                    : messageOrInteraction.reply(errText);
            }
        }

        if (sub === 'remove') {
            if (!word) {
                const usage = "missing word! ```ex: f trigger del <word>```";
                return isInteraction
                    ? messageOrInteraction.reply({ content: usage, ephemeral: true })
                    : messageOrInteraction.reply(usage);
            }

            try {
                const result = await deleteTrigger(word);
                if (result.success) {
                    const successText = `deleted trigger: \`${word.toLowerCase().trim()}\``;
                    return isInteraction
                        ? messageOrInteraction.reply({ content: successText, components, ephemeral: true })
                        : messageOrInteraction.reply(successText);
                } else {
                    const notFoundText = `trigger not found: \`${word}\``;
                    return isInteraction
                        ? messageOrInteraction.reply({ content: notFoundText, ephemeral: true })
                        : messageOrInteraction.reply(notFoundText);
                }
            } catch (err) {
                console.error(err);
                const errText = "error deleting trigger: " + err.message;
                return isInteraction
                    ? messageOrInteraction.reply({ content: errText, ephemeral: true })
                    : messageOrInteraction.reply(errText);
            }
        }

        if (sub === 'list') {
            try {
                const allTriggers = await listTriggers();
                if (!allTriggers.length) {
                    const emptyText = "no triggers found!";
                    return isInteraction
                        ? messageOrInteraction.reply({ content: emptyText, ephemeral: true })
                        : messageOrInteraction.reply(emptyText);
                }

                const lines = allTriggers.map((t, idx) => {
                    const preview = t.response.length > 50 ? t.response.slice(0, 47) + '...' : t.response;
                    return `**${idx + 1}.** \`${t.trigger}\` -> ${preview}`;
                });

                const embed = new EmbedBuilder()
                    .setColor("#ddbec3")
                    .setTitle(`triggers (${allTriggers.length})`)
                    .setDescription(lines.slice(0, 25).join("\n"));

                return isInteraction
                    ? messageOrInteraction.reply({ embeds: [embed], components, ephemeral: true })
                    : messageOrInteraction.reply({ embeds: [embed] });
            } catch (err) {
                console.error(err);
                const errText = "error getting triggers: " + err.message;
                return isInteraction
                    ? messageOrInteraction.reply({ content: errText, ephemeral: true })
                    : messageOrInteraction.reply(errText);
            }
        }

        const guide = "usage: `f trigger add <word> | <response>` or `f trigger del <word>` or `f trigger list`";
        return isInteraction
            ? messageOrInteraction.reply({ content: guide, ephemeral: true })
            : messageOrInteraction.reply(guide);
    }
};
