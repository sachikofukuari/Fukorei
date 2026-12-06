const { GoogleGenAI } = require('@google/genai');

const MODEL_COOLDOWN_MS = 60 * 1000;
const MODEL_TIMEOUT_MS = 20000;
const modelCooldowns = new Map();

/**
 * Checks whether an error from the Gemini API is transient (rate limit, high demand, timeout).
 * @param {any} err
 * @returns {boolean}
 */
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

/**
 * Builds multimodal & multi-turn input payloads for Interactions API and generateContent fallback.
 */
function buildGeminiInputs(prompt, images = [], historyTurns = []) {
    const validImages = Array.isArray(images)
        ? images.filter(img => img?.data && img?.mimeType)
        : [];
    const validHistory = Array.isArray(historyTurns)
        ? historyTurns.filter(t => t && t.text)
        : [];

    // Single-turn fast path
    if (validHistory.length === 0) {
        if (validImages.length === 0) {
            return {
                interactionInput: prompt,
                generateContentInput: prompt,
            };
        }

        const interactionInput = [{ type: 'text', text: prompt }];
        const parts = [{ text: prompt }];

        for (const img of validImages) {
            if (img.label) {
                interactionInput.push({ type: 'text', text: img.label });
                parts.push({ text: img.label });
            }
            interactionInput.push({
                type: 'image',
                data: img.data,
                mime_type: img.mimeType,
                ...(img.resolution ? { resolution: img.resolution } : {}),
            });
            parts.push({
                inlineData: {
                    data: img.data,
                    mimeType: img.mimeType,
                },
            });
        }

        return {
            interactionInput,
            generateContentInput: [{ role: 'user', parts }],
        };
    }

    // Multi-turn replay path (Step[] for Interactions API, Content[] for generateContent)
    const interactionSteps = [];
    const generateContents = [];

    for (const turn of validHistory) {
        const text = String(turn.text);
        interactionSteps.push({
            type: turn.role === 'model' ? 'model_output' : 'user_input',
            content: [{ type: 'text', text }],
        });
        generateContents.push({
            role: turn.role === 'model' ? 'model' : 'user',
            parts: [{ text }],
        });
    }

    const currentContent = [{ type: 'text', text: prompt }];
    const currentParts = [{ text: prompt }];
    for (const img of validImages) {
        if (img.label) {
            currentContent.push({ type: 'text', text: img.label });
            currentParts.push({ text: img.label });
        }
        currentContent.push({
            type: 'image',
            data: img.data,
            mime_type: img.mimeType,
            ...(img.resolution ? { resolution: img.resolution } : {}),
        });
        currentParts.push({
            inlineData: {
                data: img.data,
                mimeType: img.mimeType,
            },
        });
    }

    interactionSteps.push({ type: 'user_input', content: currentContent });
    generateContents.push({ role: 'user', parts: currentParts });

    return {
        interactionInput: interactionSteps,
        generateContentInput: generateContents,
    };
}

/**
 * Sends a prompt (with optional images & conversation continuity) to Gemini using fast failover.
 * @param {object} options
 * @param {string} options.prompt
 * @param {string} [options.systemInstruction]
 * @param {string[]} [options.models]
 * @param {number} [options.timeoutMs]
 * @param {Array<{ data: string, mimeType: string, label?: string, resolution?: string }>} [options.images]
 * @param {string|null} [options.previousInteractionId]
 * @param {string|null} [options.preferredModel]
 * @param {Array<{ role: 'user'|'model', text: string }>} [options.historyTurns]
 * @param {boolean} [options.store=true]
 * @returns {Promise<{ answer: string|null, usedModel: string|null, interactionId: string|null }>}
 */
async function askGemini({
    prompt,
    systemInstruction,
    models,
    timeoutMs = MODEL_TIMEOUT_MS,
    images = [],
    previousInteractionId = null,
    preferredModel = null,
    historyTurns = [],
    store = true,
}) {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
        return { answer: null, usedModel: null, interactionId: null };
    }

    try {
        const ai = new GoogleGenAI({
            apiKey: geminiKey,
            httpOptions: {
                timeout: timeoutMs,
                retryOptions: { attempts: 1 },
            },
        });

        const now = Date.now();

        // Step A: Try stateful previous_interaction_id first when same model is healthy
        if (previousInteractionId && preferredModel && store !== false && (modelCooldowns.get(preferredModel) || 0) <= now) {
            const { interactionInput: singleTurnInput } = buildGeminiInputs(prompt, images, []);
            try {
                const interaction = await ai.interactions.create(
                    {
                        model: preferredModel,
                        input: singleTurnInput,
                        previous_interaction_id: previousInteractionId,
                        ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
                    },
                    {
                        timeout_ms: timeoutMs,
                        retries: { strategy: 'none' },
                    }
                );
                if (interaction?.output_text) {
                    modelCooldowns.delete(preferredModel);
                    return {
                        answer: interaction.output_text.trim(),
                        usedModel: preferredModel,
                        interactionId: interaction.id || null,
                    };
                }
            } catch (err) {
                if (isTransientUnavailable(err)) {
                    modelCooldowns.set(preferredModel, Date.now() + MODEL_COOLDOWN_MS);
                }
                console.warn(`[ai] previous_interaction_id failed on ${preferredModel}, replaying local history...`);
            }
        }

        const allModels = [...new Set(
            (models && models.length > 0 ? models : [
                process.env.GEMINI_MODEL,
                'gemini-3.5-flash-lite',
                'gemini-3.1-flash-lite',
                'gemini-3.8-flash',
            ]).filter(Boolean)
        )];

        const readyModels = allModels.filter(m => (modelCooldowns.get(m) || 0) <= Date.now());
        const modelsToTry = readyModels.length > 0 ? readyModels : allModels;
        const { interactionInput, generateContentInput } = buildGeminiInputs(prompt, images, historyTurns);

        // Step B: Stateless / local history replay failover
        for (const model of modelsToTry) {
            try {
                const interaction = await ai.interactions.create(
                    {
                        model,
                        input: interactionInput,
                        ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
                        ...(store === false ? { store: false } : {}),
                    },
                    {
                        timeout_ms: timeoutMs,
                        retries: { strategy: 'none' },
                    }
                );
                if (interaction?.output_text) {
                    modelCooldowns.delete(model);
                    return {
                        answer: interaction.output_text.trim(),
                        usedModel: model,
                        interactionId: interaction.id || null,
                    };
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
                        contents: generateContentInput,
                        ...(systemInstruction ? { config: { systemInstruction } } : {}),
                    });
                    if (res?.text) {
                        modelCooldowns.delete(model);
                        return {
                            answer: res.text.trim(),
                            usedModel: model,
                            interactionId: null,
                        };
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

    return { answer: null, usedModel: null, interactionId: null };
}

module.exports = {
    askGemini,
    isTransientUnavailable,
    MODEL_COOLDOWN_MS,
    MODEL_TIMEOUT_MS,
};
