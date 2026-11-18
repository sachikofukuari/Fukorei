module.exports = {
    name: "cmds",
    aliases: ["hasagi", "sex", "prefix"],
    description: "Các lệnh nhanh hoặc lệnh phụ",
    run: async (client, message, args, prefix, ms, command) => {
        const blacklistArray = ["606409312411058176"];
        if (blacklistArray.includes(message.author.id)) return;

        if (command === 'hasagi') {
            return message.channel.send('<:mastery7:676440941325713467>');
        }

        if (command === 'sex') {
            return message.channel.send('UUUUUUUUWWWWWWWWWWOOOOOOOOOOOOOOOOOOGAAAAAJHGASJDHGASJHGDSSSSSSSSSSSSSSSSEEEEEEEEEEEEEEEEEEEEEEEEEEEGGGGGGGGGGGGGGGGGGGGGGGSSSSSSSSSSSSSSSSSSS');
        }

        if (command === 'prefix') {
            return message.channel.send(`"${prefix}" is my current prefix`);
        }

        // If invoked directly as 'f cmds'
        const helpCommand = client.commands.get('help');
        if (helpCommand) {
            return helpCommand.run(client, message, args);
        }
    }
};
