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

const MODEL_COOLDOWN_MS = 60 * 1000;
const MODEL_TIMEOUT_MS = 20000;
const modelCooldowns = new Map();

function isTransientUnavailable(err) {
    const status = err?.status || err?.statusCode || err?.code;
    if (status === 429 || status === 503 || status === 504 || status === 408) return true;
    const msg = String(err?.message || '').toLowerCase();
    return (
        msg.includes('503') ||
        msg.includes('429') ||
        msg.includes('high demand') ||
        msg.includes('unavailable') ||
        msg.includes('resource_exhausted') ||
        msg.includes('rate limit') ||
        msg.includes('timeout') ||
        msg.includes('aborted')
    );
}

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
                const ai = new GoogleGenAI({
                    apiKey: geminiKey,
                    httpOptions: {
                        timeout: MODEL_TIMEOUT_MS,
                        retryOptions: { attempts: 1 },
                    },
                });
                const allModels = [...new Set([
                    process.env.GEMINI_MODEL,
                    'gemini-4-hydrogen',
                    'gemini-3.8-flash',
                    'gemini-3.5-flash-lite',
                    'gemini-3.1-flash-lite',
                ].filter(Boolean))];

                const now = Date.now();
                const readyModels = allModels.filter(m => (modelCooldowns.get(m) || 0) <= now);
                const modelsToTry = readyModels.length > 0 ? readyModels : allModels;

                for (const model of modelsToTry) {
                    try {
                        const interaction = await ai.interactions.create(
                            {
                                model,
                                input: prompt,
                                system_instruction: SYSTEM_PROMPT,
                            },
                            {
                                timeout_ms: MODEL_TIMEOUT_MS,
                                retries: { strategy: 'none' },
                            }
                        );
                        if (interaction?.output_text) {
                            answer = interaction.output_text.trim();
                            usedModel = model;
                            modelCooldowns.delete(model);
                            break;
                        }
                    } catch (err) {
                        if (isTransientUnavailable(err)) {
                            modelCooldowns.set(model, Date.now() + MODEL_COOLDOWN_MS);
                            console.warn(`[ai] ${model} unavailable (${err?.status || err?.statusCode || 'transient'}), trying next model...`);
                            continue;
                        }
                        // Only fall back to generateContent on the same model for non-transient API mismatches
                        try {
                            const res = await ai.models.generateContent({
                                model,
                                contents: prompt,
                                config: { systemInstruction: SYSTEM_PROMPT },
                            });
                            if (res?.text) {
                                answer = res.text.trim();
                                usedModel = model;
                                modelCooldowns.delete(model);
                                break;
                            }
                        } catch (err2) {
                            if (isTransientUnavailable(err2)) {
                                modelCooldowns.set(model, Date.now() + MODEL_COOLDOWN_MS);
                            }
                            console.warn(`[ai] ${model} failed:`, err2?.message || err2);
                        }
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
