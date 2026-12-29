import type { MessageGenerationInfo, MessageTokenUsage } from "../../storage/database.svelte"

function toNonNegativeInt(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return undefined
    }
    return Math.round(value)
}

/**
 * Normalizes token usage payloads from OpenAI Chat Completions,
 * OpenAI Responses API, and Google Gemini `usageMetadata`.
 */
export function parseTokenUsage(raw: unknown): MessageTokenUsage | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined
    }
    const obj = raw as Record<string, any>

    // OpenAI Chat Completions / OpenRouter / Basalt / vLLM / DeepSeek
    let promptTokens = toNonNegativeInt(obj.prompt_tokens)
    let completionTokens = toNonNegativeInt(obj.completion_tokens)
    let totalTokens = toNonNegativeInt(obj.total_tokens)
    let cachedTokens = toNonNegativeInt(
        obj.prompt_tokens_details?.cached_tokens ?? obj.prompt_cache_hit_tokens
    )
    let reasoningTokens = toNonNegativeInt(
        obj.completion_tokens_details?.reasoning_tokens
    )

    // OpenAI Responses API
    if (promptTokens === undefined) {
        promptTokens = toNonNegativeInt(obj.input_tokens)
    }
    if (completionTokens === undefined) {
        completionTokens = toNonNegativeInt(obj.output_tokens)
    }
    if (cachedTokens === undefined) {
        cachedTokens = toNonNegativeInt(obj.input_tokens_details?.cached_tokens)
    }
    if (reasoningTokens === undefined) {
        reasoningTokens = toNonNegativeInt(obj.output_tokens_details?.reasoning_tokens)
    }

    // Google Gemini usageMetadata
    if (promptTokens === undefined) {
        promptTokens = toNonNegativeInt(obj.promptTokenCount)
    }
    if (reasoningTokens === undefined) {
        reasoningTokens = toNonNegativeInt(obj.thoughtsTokenCount)
    }
    if (completionTokens === undefined) {
        const candidates = toNonNegativeInt(obj.candidatesTokenCount)
        if (candidates !== undefined) {
            completionTokens = candidates + (reasoningTokens ?? 0)
        }
    }
    if (totalTokens === undefined) {
        totalTokens = toNonNegativeInt(obj.totalTokenCount)
    }
    if (cachedTokens === undefined) {
        cachedTokens = toNonNegativeInt(obj.cachedContentTokenCount)
    }

    if (totalTokens === undefined && promptTokens !== undefined && completionTokens !== undefined) {
        totalTokens = promptTokens + completionTokens
    }

    if (
        promptTokens === undefined &&
        completionTokens === undefined &&
        totalTokens === undefined &&
        cachedTokens === undefined &&
        reasoningTokens === undefined
    ) {
        return undefined
    }

    const usage: MessageTokenUsage = {}
    if (promptTokens !== undefined) usage.promptTokens = promptTokens
    if (completionTokens !== undefined) usage.completionTokens = completionTokens
    if (totalTokens !== undefined) usage.totalTokens = totalTokens
    if (cachedTokens !== undefined) usage.cachedTokens = cachedTokens
    if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens
    return usage
}

export function applyTokenUsageToGenerationInfo(
    genInfo: MessageGenerationInfo,
    usage: MessageTokenUsage
): void {
    genInfo.tokenUsage = usage
    if (usage.promptTokens !== undefined) {
        genInfo.inputTokens = usage.promptTokens
    }
    if (usage.completionTokens !== undefined) {
        genInfo.outputTokens = usage.completionTokens
    }
}

export function formatCompactTokenUsage(
    genInfo?: MessageGenerationInfo | null,
    options: { isStreaming?: boolean } = {}
): string {
    if (!genInfo) {
        return ''
    }
    const usage = genInfo.tokenUsage
    if (usage) {
        const parts: string[] = []
        if (usage.promptTokens !== undefined && usage.completionTokens !== undefined) {
            parts.push(`${usage.promptTokens.toLocaleString()} → ${usage.completionTokens.toLocaleString()}`)
        } else if (usage.totalTokens !== undefined) {
            parts.push(`${usage.totalTokens.toLocaleString()} tok`)
        } else if (usage.promptTokens !== undefined) {
            parts.push(`In ${usage.promptTokens.toLocaleString()}`)
        } else if (usage.completionTokens !== undefined) {
            parts.push(`Out ${usage.completionTokens.toLocaleString()}`)
        }

        if (usage.reasoningTokens && usage.reasoningTokens > 0) {
            parts.push(`CoT ${usage.reasoningTokens.toLocaleString()}`)
        }
        if (usage.cachedTokens && usage.cachedTokens > 0) {
            parts.push(`Cache ${usage.cachedTokens.toLocaleString()}`)
        }
        return parts.join(' · ')
    }

    if (options.isStreaming) {
        if (typeof genInfo.inputTokens === 'number') {
            return `~${genInfo.inputTokens.toLocaleString()} → ...`
        }
        return ''
    }

    if (typeof genInfo.inputTokens === 'number' && typeof genInfo.outputTokens === 'number') {
        return `~${genInfo.inputTokens.toLocaleString()} → ~${genInfo.outputTokens.toLocaleString()}`
    }
    if (typeof genInfo.inputTokens === 'number') {
        return `~${genInfo.inputTokens.toLocaleString()}`
    }
    return ''
}
