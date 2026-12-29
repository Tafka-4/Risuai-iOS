import { describe, expect, it } from 'vitest'

import {
    applyTokenUsageToGenerationInfo,
    formatCompactTokenUsage,
    parseTokenUsage,
} from './usage'

describe('token usage helpers', () => {
    it('parses OpenAI Chat Completions / Basalt usage with cached and reasoning tokens', () => {
        expect(parseTokenUsage({
            prompt_tokens: 1240,
            completion_tokens: 312,
            total_tokens: 1552,
            prompt_tokens_details: { cached_tokens: 1100 },
            completion_tokens_details: { reasoning_tokens: 165 },
        })).toEqual({
            promptTokens: 1240,
            completionTokens: 312,
            totalTokens: 1552,
            cachedTokens: 1100,
            reasoningTokens: 165,
        })
    })

    it('parses OpenAI Responses API usage', () => {
        expect(parseTokenUsage({
            input_tokens: 500,
            output_tokens: 120,
            input_tokens_details: { cached_tokens: 400 },
            output_tokens_details: { reasoning_tokens: 45 },
        })).toEqual({
            promptTokens: 500,
            completionTokens: 120,
            totalTokens: 620,
            cachedTokens: 400,
            reasoningTokens: 45,
        })
    })

    it('parses Google Gemini usageMetadata', () => {
        expect(parseTokenUsage({
            promptTokenCount: 200,
            candidatesTokenCount: 80,
            thoughtsTokenCount: 40,
            cachedContentTokenCount: 150,
            totalTokenCount: 320,
        })).toEqual({
            promptTokens: 200,
            completionTokens: 120,
            totalTokens: 320,
            cachedTokens: 150,
            reasoningTokens: 40,
        })
    })

    it('returns undefined for empty or invalid payloads', () => {
        expect(parseTokenUsage(null)).toBeUndefined()
        expect(parseTokenUsage({})).toBeUndefined()
        expect(parseTokenUsage({ prompt_tokens: -1 })).toBeUndefined()
    })

    it('updates generationInfo inputTokens/outputTokens from server usage', () => {
        const genInfo: any = {
            inputTokens: 100,
            outputTokens: 4096,
            maxContext: 262144,
        }
        applyTokenUsageToGenerationInfo(genInfo, {
            promptTokens: 132,
            completionTokens: 190,
            totalTokens: 322,
            cachedTokens: 64,
            reasoningTokens: 140,
        })
        expect(genInfo.inputTokens).toBe(132)
        expect(genInfo.outputTokens).toBe(190)
        expect(genInfo.tokenUsage).toEqual({
            promptTokens: 132,
            completionTokens: 190,
            totalTokens: 322,
            cachedTokens: 64,
            reasoningTokens: 140,
        })
    })

    it('formats compact usage for API-reported, streaming, and estimated messages', () => {
        expect(formatCompactTokenUsage({
            tokenUsage: {
                promptTokens: 1240,
                completionTokens: 312,
                totalTokens: 1552,
                cachedTokens: 1100,
                reasoningTokens: 165,
            },
        })).toBe('1,240 → 312 · CoT 165 · Cache 1,100')

        expect(formatCompactTokenUsage({
            tokenUsage: {
                promptTokens: 30,
                completionTokens: 50,
                cachedTokens: 0,
                reasoningTokens: 0,
            },
        })).toBe('30 → 50')

        expect(formatCompactTokenUsage(
            { inputTokens: 800, outputTokens: 4096 },
            { isStreaming: true }
        )).toBe('~800 → ...')

        expect(formatCompactTokenUsage(
            { inputTokens: 800, outputTokens: 210 },
            { isStreaming: false }
        )).toBe('~800 → ~210')
    })
})
