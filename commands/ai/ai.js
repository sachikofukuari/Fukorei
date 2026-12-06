const { SlashCommandBuilder } = require('discord.js');
const OpenAI = require('openai');
const axios = require('axios');
const { isEphemeral } = require('../../utils/settingsManager');
const { createShareRow } = require('../../utils/sendHelper');
const { askGemini } = require('../../utils/geminiHelper');
const { isOwner } = require('../../utils/adminManager');
const { extractDiscordImageCandidates, fetchDiscordImages } = require('../../utils/mediaHelper');
const { fetchActiveChannelContext } = require('../../utils/channelContextHelper');
const {
    buildAiSystemPrompt,
    buildInitialTurnPrompt,
    buildFollowUpPrompt,
} = require('../../utils/aiPersona');
const {
    getThreadByMessageId,
    saveThreadTurn,
    getUserProfile,
    recordUserInteraction,
    getServerVibe,
    maybeUpdateServerVibe,
} = require('../../utils/aiMemoryManager');

const AI_COOLDOWN_MS = 5000;
const aiCooldowns = new Map();
const FALLBACK_ERROR_TEXT = "ủa tự nhiên đơ rồi, thử hỏi lại sau nha (；一_一)";

/**
 * Splits a plain-text AI answer cleanly under Discord's 2000-char limit.
 * @param {string} text
 * @param {number} [maxLen=1950]
 * @returns {string[]}
 */
function splitDiscordMessage(text, maxLen = 1950) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];

    const chunks = [];
    let remaining = clean;

    while (remaining.length > maxLen) {
        let splitIdx = remaining.lastIndexOf('\n\n', maxLen);
        if (splitIdx < Math.floor(maxLen * 0.4)) {
            splitIdx = remaining.lastIndexOf('\n', maxLen);
        }
        if (splitIdx < Math.floor(maxLen * 0.4)) {
            splitIdx = remaining.lastIndexOf(' ', maxLen);
        }
        if (splitIdx < Math.floor(maxLen * 0.4)) {
            splitIdx = maxLen;
        }

        const part = remaining.slice(0, splitIdx).trim();
        if (part) chunks.push(part);
        remaining = remaining.slice(splitIdx).trim();
    }

    if (remaining) chunks.push(remaining);
    return chunks.length > 0 ? chunks : [clean.slice(0, maxLen)];
}

/**
 * Shared AI execution flow used by /ai, `f ai`, `ê bot ...`, and reply continuity.
 * Always sends plain text (no embeds) with natural little-sister kusogaki persona.
 */
async function executeAi(client, messageOrInteraction, opts = {}) {
    const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
    const prompt = String(opts.prompt || '').trim();
    const replyContext = opts.replyContext || null;
    const rawImages = Array.isArray(opts.images) ? opts.images : [];
    const imageCandidates = Array.isArray(opts.imageCandidates) ? opts.imageCandidates : [];
    const thread = opts.thread || null;
    const isFollowUp = Boolean(opts.isFollowUp || thread);

    const author = isInteraction ? messageOrInteraction.user : messageOrInteraction.author;
    const member = messageOrInteraction.member;
    const guild = messageOrInteraction.guild;
    const channel = messageOrInteraction.channel;
    const ephemeral = isInteraction ? isEphemeral(author.id) : false;
    const isOwnerUser = isOwner(author.id);
    const authorName = member?.displayName || author.globalName || author.username || 'unknown';

    if (!prompt && rawImages.length === 0 && imageCandidates.length === 0) {
        const noPrompt = 'hỏi gì thì nói đi chứ, kêu không vậy trời (¬_¬)';
        return isInteraction
            ? messageOrInteraction.reply({ content: noPrompt, ephemeral: true })
            : messageOrInteraction.reply({ content: noPrompt, allowedMentions: { parse: [], repliedUser: true } });
    }

    if (!isOwnerUser) {
        const lastUsed = aiCooldowns.get(author.id) || 0;
        const remainingMs = AI_COOLDOWN_MS - (Date.now() - lastUsed);
        if (remainingMs > 0) {
            const waitSec = Math.ceil(remainingMs / 1000);
            const cooldownMsg = `từ từ thôi nào, đợi ${waitSec}s nữa nhé~`;
            return isInteraction
                ? messageOrInteraction.reply({ content: cooldownMsg, ephemeral: true })
                : messageOrInteraction.reply({ content: cooldownMsg, allowedMentions: { parse: [], repliedUser: true } });
        }
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    const openAiKey = process.env.OPENAI_API_KEY;
    const hfToken = process.env.HF_TOKEN;

    if (!geminiKey && !openAiKey && !hfToken) {
        const missingKey = 'no api key found in .env bro';
        return isInteraction
            ? messageOrInteraction.reply({ content: missingKey, ephemeral: true })
            : messageOrInteraction.reply({ content: missingKey, allowedMentions: { parse: [], repliedUser: true } });
    }

    aiCooldowns.set(author.id, Date.now());

    let deferred = false;
    if (isInteraction) {
        await messageOrInteraction.deferReply({ ephemeral });
        deferred = true;
    } else if (channel?.sendTyping) {
        await channel.sendTyping().catch(() => {});
    }

    let resolvedImages = rawImages;
    if (resolvedImages.length === 0 && imageCandidates.length > 0) {
        const loaded = await fetchDiscordImages(imageCandidates, { maxCount: 3 });
        resolvedImages = loaded.map(img => ({
            data: img.base64,
            mimeType: img.mimeType,
            resolution: 'medium',
        }));
    }

    const geminiImages = resolvedImages
        .map(img => ({
            data: img.data || img.base64,
            mimeType: img.mimeType,
            resolution: img.resolution || 'medium',
            ...(img.label ? { label: img.label } : {}),
        }))
        .filter(img => img.data && img.mimeType);

    const effectivePrompt = prompt || 'xem ảnh này đi';
    const guildId = guild?.id || null;

    // Fetch affinity profile, server vibe, and (on new threads only) active 1h/30m-gap channel context
    const [userProfile, serverVibe, channelCtx] = await Promise.all([
        getUserProfile(guildId, author.id, author.username),
        getServerVibe(guildId),
        (!isFollowUp && channel)
            ? fetchActiveChannelContext(channel, {
                excludeMessageId: !isInteraction ? messageOrInteraction.id : null,
                botUserId: client.user?.id || null,
            })
            : Promise.resolve({ transcript: '', count: 0 }),
    ]);

    if (!isFollowUp && guildId && channelCtx.count >= 8) {
        maybeUpdateServerVibe(guildId, channelCtx.transcript, channelCtx.count).catch(() => {});
    }

    const systemInstruction = buildAiSystemPrompt({
        isOwnerUser,
        userProfile,
        serverVibe,
    });

    const userPrompt = isFollowUp
        ? buildFollowUpPrompt({ prompt: effectivePrompt, authorName, isOwnerUser })
        : buildInitialTurnPrompt({
            prompt: effectivePrompt,
            authorName,
            isOwnerUser,
            channelContext: channelCtx.transcript,
            replyContext,
        });

    let answer = null;
    let usedModel = null;
    let interactionId = null;

    // 1. Google Gemini API (with previous_interaction_id + local history replay fallback)
    if (geminiKey) {
        const geminiRes = await askGemini({
            prompt: userPrompt,
            systemInstruction,
            images: geminiImages,
            timeoutMs: geminiImages.length > 0 ? 30000 : undefined,
            previousInteractionId: thread?.interactionId || null,
            preferredModel: thread?.model || null,
            historyTurns: thread?.turns || [],
        });
        answer = geminiRes.answer;
        usedModel = geminiRes.usedModel;
        interactionId = geminiRes.interactionId || null;

        if (!answer && geminiImages.length > 0) {
            console.warn('[ai] Multimodal Gemini call returned no answer, retrying text-only...');
            const textOnlyRes = await askGemini({
                prompt: userPrompt,
                systemInstruction,
                previousInteractionId: thread?.interactionId || null,
                preferredModel: thread?.model || null,
                historyTurns: thread?.turns || [],
            });
            answer = textOnlyRes.answer;
            usedModel = textOnlyRes.usedModel;
            interactionId = textOnlyRes.interactionId || null;
        }
    }

    // 2. OpenAI API fallback
    if (!answer && openAiKey) {
        try {
            const openai = new OpenAI({ apiKey: openAiKey });
            const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
            const messages = [{ role: 'system', content: systemInstruction }];
            if (Array.isArray(thread?.turns)) {
                for (const t of thread.turns) {
                    if (t?.text) {
                        messages.push({
                            role: t.role === 'model' ? 'assistant' : 'user',
                            content: t.text,
                        });
                    }
                }
            }
            messages.push({ role: 'user', content: userPrompt });

            const completion = await openai.chat.completions.create({
                model,
                messages,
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
                        { inputs: userPrompt, parameters: { max_new_tokens: 300, temperature: 0.7 } },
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

    const succeeded = Boolean(answer);
    const finalText = answer || FALLBACK_ERROR_TEXT;
    const chunks = splitDiscordMessage(finalText, 1950);
    const sentMessages = [];

    if (isInteraction) {
        for (let i = 0; i < chunks.length; i++) {
            const isLast = i === chunks.length - 1;
            const components = (ephemeral && isLast) ? [createShareRow()] : [];
            const payload = {
                content: chunks[i],
                components,
                allowedMentions: { parse: [] },
            };
            const sent = i === 0
                ? await (deferred || messageOrInteraction.deferred || messageOrInteraction.replied
                    ? messageOrInteraction.editReply(payload)
                    : messageOrInteraction.reply({ ...payload, ephemeral }))
                : await messageOrInteraction.followUp({ ...payload, ephemeral });
            if (sent) sentMessages.push(sent);
        }
    } else {
        for (let i = 0; i < chunks.length; i++) {
            const sent = i === 0
                ? await messageOrInteraction.reply({
                    content: chunks[i],
                    allowedMentions: { parse: [], repliedUser: true },
                })
                : await channel.send({
                    content: chunks[i],
                    allowedMentions: { parse: [] },
                });
            if (sent) sentMessages.push(sent);
        }
    }

    const botMessageIds = sentMessages.map(m => m?.id).filter(Boolean);
    if (succeeded && botMessageIds.length > 0 && !ephemeral && channel?.id) {
        const storedUserTurn = (!isFollowUp && replyContext?.content)
            ? buildFollowUpPrompt({
                prompt: `[trích ${replyContext.author || 'unknown'}: "${replyContext.content.slice(0, 180)}"] ${effectivePrompt}`,
                authorName,
                isOwnerUser,
            })
            : buildFollowUpPrompt({ prompt: effectivePrompt, authorName, isOwnerUser });

        saveThreadTurn({
            botMessageIds,
            parentBotMessageId: thread?.botMessageId || null,
            channelId: channel.id,
            guildId,
            interactionId,
            model: usedModel,
            sourceType: 'ai',
            previousTurns: thread?.turns || [],
            userTurn: {
                authorName,
                authorId: author.id,
                text: storedUserTurn,
            },
            modelTurn: {
                text: finalText,
            },
        }).catch(() => {});
    }

    if (succeeded) {
        recordUserInteraction({
            guildId,
            userId: author.id,
            username: author.username,
            userText: effectivePrompt,
            isOwnerUser,
        }).catch(() => {});
    }

    return sentMessages[0] || null;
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

    executeAi,
    splitDiscordMessage,

    run: async (client, messageOrInteraction, args) => {
        const isInteraction = messageOrInteraction.isChatInputCommand?.() || messageOrInteraction.isCommand?.();
        const prompt = isInteraction
            ? (messageOrInteraction.options.getString('prompt') || '').trim()
            : args.join(' ').trim();

        const imageCandidates = (!isInteraction && messageOrInteraction.attachments?.size > 0)
            ? extractDiscordImageCandidates(messageOrInteraction).imageCandidates
            : [];

        let thread = null;
        let replyContext = null;
        if (!isInteraction && messageOrInteraction.reference?.messageId) {
            thread = await getThreadByMessageId(messageOrInteraction.reference.messageId);
            if (!thread) {
                const refMsg = await messageOrInteraction.fetchReference?.().catch(() => null);
                if (refMsg) {
                    const refText = (refMsg.cleanContent || refMsg.content || '').trim();
                    if (refText) {
                        replyContext = {
                            author: refMsg.member?.displayName || refMsg.author?.globalName || refMsg.author?.username || 'unknown',
                            content: refText.slice(0, 600),
                        };
                    }
                    if (imageCandidates.length === 0) {
                        imageCandidates.push(...extractDiscordImageCandidates(refMsg).imageCandidates);
                    }
                }
            }
        }

        return executeAi(client, messageOrInteraction, {
            prompt,
            replyContext,
            imageCandidates,
            thread,
            isFollowUp: Boolean(thread),
        });
    },
};
