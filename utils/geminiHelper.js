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
 * Builds multimodal input payloads for Interactions API and generateContent fallback.
 * Keeps plain string format when no images are attached.
 */
function buildGeminiInputs(prompt, images = []) {
    const validImages = Array.isArray(images)
        ? images.filter(img => img?.data && img?.mimeType)
        : [];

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

/**
 * Sends a prompt (and optional images) to Gemini using fast failover and per-model transient cooldowns.
 * @param {object} options
 * @param {string} options.prompt
 * @param {string} [options.systemInstruction]
 * @param {string[]} [options.models]
 * @param {number} [options.timeoutMs]
 * @param {Array<{ data: string, mimeType: string, label?: string, resolution?: string }>} [options.images]
 * @returns {Promise<{ answer: string|null, usedModel: string|null }>}
 */
async function askGemini({ prompt, systemInstruction, models, timeoutMs = MODEL_TIMEOUT_MS, images = [] }) {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
        return { answer: null, usedModel: null };
    }

    try {
        const ai = new GoogleGenAI({
            apiKey: geminiKey,
            httpOptions: {
                timeout: timeoutMs,
                retryOptions: { attempts: 1 },
            },
        });

        const allModels = [...new Set(
            (models && models.length > 0 ? models : [
                process.env.GEMINI_MODEL,
                'gemini-4-hydrogen',
                'gemini-3.8-flash',
                'gemini-3.5-flash-lite',
                'gemini-3.1-flash-lite',
            ]).filter(Boolean)
        )];

        const now = Date.now();
        const readyModels = allModels.filter(m => (modelCooldowns.get(m) || 0) <= now);
        const modelsToTry = readyModels.length > 0 ? readyModels : allModels;
        const { interactionInput, generateContentInput } = buildGeminiInputs(prompt, images);

        for (const model of modelsToTry) {
            try {
                const interaction = await ai.interactions.create(
                    {
                        model,
                        input: interactionInput,
                        ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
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

    return { answer: null, usedModel: null };
}

module.exports = {
    askGemini,
    isTransientUnavailable,
    MODEL_COOLDOWN_MS,
    MODEL_TIMEOUT_MS,
};
