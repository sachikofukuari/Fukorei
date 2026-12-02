const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { GoogleGenAI } = require('@google/genai');
const OpenAI = require('openai');
const axios = require('axios');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');

const SYSTEM_PROMPT =
    'Be concise, direct, and accurate. Get straight to the point without filler, fluff, or unnecessary disclaimers. ' +
    'Use short bullet points only when listing multiple items. ' +
    'Reply in the same language as the user. ' +
    'If you are unsure about a fact, say so briefly instead of guessing.';

module.exports = {
    name: 'ai',
    aliases: ['gpt', 'ask'],
    category: 'AI',
    description: 'ask ai a question',
    data: new SlashCommandBuilder()
        .setName('ai')
        .setDescription('ask ai a question')
        .addStringOption(option =>
            option.setName('prompt')
                .setDescription('your question')
                .setRequired(true)
        ),

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        let prompt;

        if (isInteraction) {
            prompt = messageOrInteraction.options.getString('prompt');
        } else {
            prompt = args.join(' ');
        }

        if (!prompt) {
            const noPrompt = 'no question??';
            return isInteraction
                ? messageOrInteraction.reply({ content: noPrompt, ephemeral: true })
                : messageOrInteraction.reply(noPrompt);
        }

        const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
        const ephemeral = isInteraction ? isEphemeral(author.id) : false;

        const geminiKey = process.env.GEMINI_API_KEY;
        const openAiKey = process.env.OPENAI_API_KEY;
        const hfToken = process.env.HF_TOKEN;

        if (!geminiKey && !openAiKey && !hfToken) {
            const missingKey = 'no api key found in .env bro';
            return isInteraction
                ? messageOrInteraction.reply({ content: missingKey, ephemeral: true })
                : messageOrInteraction.reply(missingKey);
        }

        if (isInteraction) {
            await messageOrInteraction.deferReply({ ephemeral });
        } else {
            await messageOrInteraction.channel.sendTyping().catch(() => {});
        }

        let answer = null;
        let usedModel = null;

        // 1. Google Gemini API
        if (geminiKey) {
            try {
                const ai = new GoogleGenAI({ apiKey: geminiKey });
                const modelsToTry = [...new Set([
                    process.env.GEMINI_MODEL,
                    'gemini-4-hydrogen',
                    'gemini-3.8-flash',
                    'gemini-3.5-flash-lite',
                    'gemini-3.1-flash-lite',
                ].filter(Boolean))];

                for (const model of modelsToTry) {
                    try {
                        const interaction = await ai.interactions.create({
                            model: model,
                            input: prompt,
                            system_instruction: SYSTEM_PROMPT,
                        });
                        if (interaction?.output_text) {
                            answer = interaction.output_text.trim();
                            usedModel = model;
                            break;
                        }
                    } catch {
                        try {
                            const res = await ai.models.generateContent({
                                model,
                                contents: prompt,
                                config: { systemInstruction: SYSTEM_PROMPT },
                            });
                            if (res?.text) {
                                answer = res.text.trim();
                                usedModel = model;
                                break;
                            }
                        } catch {}
                    }
                }
            } catch (err) {
                console.error('Gemini error:', err.message);
            }
        }

        // 2. OpenAI API
        if (!answer && openAiKey) {
            try {
                const openai = new OpenAI({ apiKey: openAiKey });
                const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
                const completion = await openai.chat.completions.create({
                    model,
                    messages: [
                        { role: 'system', content: SYSTEM_PROMPT },
                        { role: 'user', content: prompt },
                    ],
                    max_tokens: 1000,
                });
                answer = completion.choices?.[0]?.message?.content?.trim();
                if (answer) usedModel = model;
            } catch (err) {
                console.error('OpenAI error:', err.message);
            }
        }

        // 3. Hugging Face fallback
        if (!answer && hfToken) {
            try {
                const hfModels = ['EleutherAI/gpt-neo-1.3B', 'EleutherAI/gpt-j-6B', 'bigscience/bloom-560m'];
                for (const model of hfModels) {
                    try {
                        const hfRes = await axios.post(
                            `https://api-inference.huggingface.co/models/${model}`,
                            { inputs: prompt, parameters: { max_new_tokens: 300, temperature: 0.7 } },
                            { headers: { Authorization: `Bearer ${hfToken}` }, timeout: 20000 }
                        );
                        if (Array.isArray(hfRes.data) && hfRes.data[0]?.generated_text) {
                            answer = hfRes.data[0].generated_text.trim();
                            usedModel = model;
                            break;
                        }
                    } catch {}
                }
            } catch {}
        }

        if (!answer) {
            answer = "woopsies daisies some fuckery happened in the process sowwyyyyy.";
        }

        const embed = new EmbedBuilder()
            .setColor("#ddbec3")
            .setTitle(`thonking... [model: ${usedModel || 'unknown'}]`)
            .setDescription(`> ${prompt.length > 200 ? prompt.slice(0, 197) + '...' : prompt}\n\n${answer.slice(0, 3900)}`)
            .setFooter({
                text: `requested by ${author.username}`,
                iconURL: author.displayAvatarURL({ dynamic: true })
            });

        const components = (ephemeral && isInteraction) ? [createShareRow()] : [];

        if (isInteraction) {
            await messageOrInteraction.editReply({ embeds: [embed], components });
        } else {
            await messageOrInteraction.reply({ embeds: [embed] });
        }
    }
};
