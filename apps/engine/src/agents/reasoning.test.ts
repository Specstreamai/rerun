import { describe, expect, it } from 'vitest'
import { acceptsReasoningEffort, agentConfigSchema, effortFor, reasoningEffortsOf } from '@rerun/contracts'
import { applyCaching } from './caching.js'
import { effortProviderOptions, mergeProviderOptions, reasoningProviderOptions, runEffort } from './reasoning.js'

describe('reasoning provider options on OpenCode', () => {
    it('asks the way the format asks, and nothing on the chat format', () => {
        expect(reasoningProviderOptions('opencode', 'go/claude-haiku-5-5')).toEqual(reasoningProviderOptions('anthropic'))
        expect(reasoningProviderOptions('opencode', 'go/gpt-6-luna')).toEqual(reasoningProviderOptions('openai'))
        expect(reasoningProviderOptions('opencode', 'go/gemini-4-argon')).toEqual(reasoningProviderOptions('google'))
        expect(reasoningProviderOptions('opencode', 'go/deepseek-v4-pro')).toBeUndefined()
        expect(reasoningProviderOptions('opencode', 'go/unknown')).toBeUndefined()
    })

    it.each(['console/claude-haiku-4-5', 'console/claude-sonnet-4-5', 'console/claude-opus-4-5'])('asks no thinking of %s', model => {
        expect(reasoningProviderOptions('opencode', model)).toBeUndefined()
    })

    it.each(['console/claude-opus-4-6', 'console/claude-sonnet-4-6', 'console/claude-opus-5-5', 'go/qwen3.8-max'])('still asks %s', model => {
        expect(reasoningProviderOptions('opencode', model)).toEqual(reasoningProviderOptions('anthropic'))
    })
})

describe('reasoning provider options', () => {
    it('asks each API provider for its reasoning in its own dialect', () => {
        expect(reasoningProviderOptions('anthropic')).toEqual({ anthropic: { thinking: { type: 'adaptive', display: 'summarized' } } })
        expect(reasoningProviderOptions('openai')).toEqual({ openai: { reasoningSummary: 'auto' } })
        expect(reasoningProviderOptions('google')).toEqual({ google: { thinkingConfig: { includeThoughts: true } } })
    })

    it.each(['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-5-20250929', 'claude-opus-4-5-20251101'])('asks no thinking of %s, which refuses adaptive', model => {
        expect(reasoningProviderOptions('anthropic', model)).toBeUndefined()
    })

    it.each(['claude-sonnet-4-6', 'claude-opus-4-8', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'])('asks %s for adaptive thinking', model => {
        expect(reasoningProviderOptions('anthropic', model)).toEqual({ anthropic: { thinking: { type: 'adaptive', display: 'summarized' } } })
    })

    it('leaves the providers that are configured elsewhere alone', () => {
        // The two CLIs take it through `defaultSettings`, the two OpenRouter ones through the body.
        expect(reasoningProviderOptions('claude')).toBeUndefined()
        expect(reasoningProviderOptions('codex')).toBeUndefined()
        expect(reasoningProviderOptions('rerun')).toBeUndefined()
        expect(reasoningProviderOptions('openrouter')).toBeUndefined()
    })

    it('keeps the prompt cache key when both write under the same provider', () => {
        const cached = applyCaching('openai', { system: { stable: 'be useful', volatile: '' }, messages: [], sessionId: 'session-1' })

        expect(mergeProviderOptions(cached.providerOptions, { openai: { reasoningSummary: 'auto' } })).toEqual({
            openai: { promptCacheKey: 'session-1', reasoningSummary: 'auto' },
        })
    })

    it('merges when either side is missing', () => {
        expect(mergeProviderOptions(undefined, { openai: { reasoningSummary: 'auto' } })).toEqual({ openai: { reasoningSummary: 'auto' } })
        expect(mergeProviderOptions({ openai: { promptCacheKey: 'session-1' } }, undefined)).toEqual({ openai: { promptCacheKey: 'session-1' } })
        expect(mergeProviderOptions(undefined, undefined)).toBeUndefined()
    })

    it('does not touch the anthropic cache breakpoints, which may never land on a thinking block', () => {
        const cached = applyCaching('anthropic', { system: { stable: 'be useful', volatile: '' }, messages: [{ role: 'user', content: 'hi' }], sessionId: 'session-1' })
        const merged = mergeProviderOptions(cached.providerOptions, reasoningProviderOptions('anthropic'))

        expect(merged).toEqual({ anthropic: { thinking: { type: 'adaptive', display: 'summarized' } } })
        expect(cached.messages.filter(m => m.providerOptions?.anthropic)).toHaveLength(1)
        expect(cached.messages.at(-1)?.role).toBe('user')
    })
})

describe('which models take an effort', () => {
    it('lets the API and subscription models pick one, never the Rerun tiers nor OpenCode', () => {
        expect(acceptsReasoningEffort('claude', 'claude-opus-5-5')).toBe(true)
        expect(acceptsReasoningEffort('anthropic', 'claude-sonnet-5-5')).toBe(true)
        expect(acceptsReasoningEffort('claude', 'claude-haiku-4-5')).toBe(false)
        expect(acceptsReasoningEffort('anthropic', 'claude-haiku-4-5-20251001')).toBe(false)
        expect(acceptsReasoningEffort('codex', 'gpt-6-sol')).toBe(true)
        expect(acceptsReasoningEffort('openai', 'gpt-6.2-astra')).toBe(true)
        expect(acceptsReasoningEffort('google', 'gemini-4-argon')).toBe(true)
        expect(acceptsReasoningEffort('openrouter', 'anthropic/claude-opus-5.5')).toBe(true)
        expect(acceptsReasoningEffort('openrouter', 'moonshotai/kimi-k3.1-pro')).toBe(false)
        expect(acceptsReasoningEffort('rerun', 'rerun-fast')).toBe(false)
        expect(acceptsReasoningEffort('opencode', 'go/kimi-k3')).toBe(false)
        expect(acceptsReasoningEffort('custom', 'gpt-6-sol')).toBe(false)
    })
})

describe('the levels each model takes', () => {
    const LOW_TO_HIGH = ['low', 'medium', 'high']
    const LOW_TO_XHIGH = [...LOW_TO_HIGH, 'xhigh']
    const LOW_TO_MAX = [...LOW_TO_XHIGH, 'max']
    const LOW_TO_ULTRA = [...LOW_TO_MAX, 'ultra']

    it.each([
        ['claude-opus-5-5', LOW_TO_MAX],
        ['claude-fable-5-2', LOW_TO_MAX],
        ['claude-sonnet-5[1m]', LOW_TO_MAX],
        ['claude-haiku-5-5', LOW_TO_MAX],
        ['claude-opus-4-8[1m]', LOW_TO_MAX],
        ['claude-opus-4-7[1m]', LOW_TO_MAX],
        ['claude-opus-4-6[1m]', ['low', 'medium', 'high', 'max']],
        ['claude-sonnet-4-6', ['low', 'medium', 'high', 'max']],
        ['claude-opus-4-5-20251101', LOW_TO_HIGH],
        ['claude-haiku-4-5', []],
        ['claude-haiku-4-5-20251001', []],
    ])('offers Claude %s its native levels', (model, levels) => {
        expect(reasoningEffortsOf('claude', model)).toEqual(levels)
        expect(reasoningEffortsOf('anthropic', model)).toEqual(levels)
    })

    it.each([
        ['gpt-6.2-sol', LOW_TO_ULTRA],
        ['gpt-6.2-astra', LOW_TO_ULTRA],
        ['gpt-6.1-terra', LOW_TO_ULTRA],
        ['gpt-6-sol', LOW_TO_ULTRA],
        ['gpt-5.6-terra', LOW_TO_ULTRA],
        ['gpt-6-luna', LOW_TO_MAX],
        ['gpt-5.6-luna', LOW_TO_MAX],
        ['gpt-5.5', LOW_TO_XHIGH],
        ['gpt-5.4-mini', LOW_TO_XHIGH],
        ['codex-auto-review', LOW_TO_XHIGH],
    ])('offers Codex %s its native levels', (model, levels) => {
        expect(reasoningEffortsOf('codex', model)).toEqual(levels)
    })

    it('keeps the three common levels on the other providers', () => {
        expect(reasoningEffortsOf('openai', 'gpt-6.2-sol')).toEqual(LOW_TO_HIGH)
        expect(reasoningEffortsOf('google', 'gemini-4-argon')).toEqual(LOW_TO_HIGH)
        expect(reasoningEffortsOf('grok', 'grok-4.7')).toEqual(LOW_TO_HIGH)
        expect(reasoningEffortsOf('openrouter', 'anthropic/claude-opus-5.5')).toEqual(LOW_TO_HIGH)
        expect(reasoningEffortsOf('openrouter', 'anthropic/claude-haiku-4.5')).toEqual([])
    })

    it('brings a level a model does not take down to the deepest it does', () => {
        expect(effortFor('codex', 'gpt-6-luna', 'ultra')).toBe('max')
        expect(effortFor('claude', 'claude-sonnet-4-6', 'xhigh')).toBe('high')
        expect(effortFor('anthropic', 'claude-opus-5-5', 'ultra')).toBe('max')
        expect(effortFor('openai', 'gpt-6-sol', 'max')).toBe('high')
        expect(effortFor('codex', 'gpt-6-sol', 'ultra')).toBe('ultra')
        expect(effortFor('claude', 'claude-haiku-4-5', 'low')).toBeNull()
        expect(effortFor('claude', 'claude-opus-5-5', null)).toBeNull()
    })
})

describe('the effort of a run', () => {
    const agent = { config: agentConfigSchema.parse({ name: 'ada', provider: 'claude', model: 'claude-opus-5-5', effort: 'high' }) }

    it('takes the conversation pick first, null included', () => {
        expect(runEffort(agent, { model: 'claude-opus-5-5', effort: 'low' }, 'claude', 'claude-opus-5-5')).toBe('low')
        expect(runEffort(agent, { model: 'claude-opus-5-5', effort: null }, 'claude', 'claude-opus-5-5')).toBeNull()
    })

    it("falls back to the agent's effort only on the model it was picked for", () => {
        expect(runEffort(agent, undefined, 'claude', 'claude-opus-5-5')).toBe('high')
        expect(runEffort(agent, { model: 'claude-opus-5-5' }, 'claude', 'claude-opus-5-5')).toBe('high')
        // A backup or a routine pinned elsewhere runs on its own model's default.
        expect(runEffort(agent, { model: 'gpt-6-sol' }, 'codex', 'gpt-6-sol')).toBeNull()
    })

    it('asks a model for the deepest level it takes when the pick goes beyond', () => {
        expect(runEffort(agent, { model: 'claude-sonnet-4-6', effort: 'xhigh' }, 'claude', 'claude-sonnet-4-6')).toBe('high')
        expect(runEffort(agent, { model: 'gpt-6-luna', effort: 'ultra' }, 'codex', 'gpt-6-luna')).toBe('max')
    })

    it('never sends one to a model that takes none', () => {
        expect(runEffort(agent, { model: 'rerun-fast', effort: 'high' }, 'rerun', 'rerun-fast')).toBeNull()
    })
})

describe('effort provider options', () => {
    it('asks each API in its own words', () => {
        expect(effortProviderOptions('anthropic', 'high')).toEqual({ anthropic: { effort: 'high' } })
        expect(effortProviderOptions('openai', 'low')).toEqual({ openai: { reasoningEffort: 'low', forceReasoning: true } })
        expect(effortProviderOptions('google', 'medium')).toEqual({ google: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'medium' } } })
        expect(effortProviderOptions('codex', 'high')).toEqual({ 'codex-app-server': { effort: 'high' } })
        expect(effortProviderOptions('anthropic', 'max')).toEqual({ anthropic: { effort: 'max' } })
        expect(effortProviderOptions('codex', 'ultra')).toEqual({ 'codex-app-server': { effort: 'ultra' } })
    })

    it('adds nothing on Default, so the request stays the one sent before', () => {
        for (const provider of ['anthropic', 'openai', 'google', 'codex', 'claude', 'openrouter', 'rerun'] as const) {
            expect(effortProviderOptions(provider, null)).toBeUndefined()
            const today = reasoningProviderOptions(provider)
            expect(mergeProviderOptions(today, effortProviderOptions(provider, null))).toEqual(today)
        }
    })

    it('keeps the reasoning summary and the Codex thread beside the effort', () => {
        const google = mergeProviderOptions(reasoningProviderOptions('google'), effortProviderOptions('google', 'high'))
        expect(google).toEqual({ google: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'high' } } })
        const codex = mergeProviderOptions(effortProviderOptions('codex', 'low'), { 'codex-app-server': { threadId: 't-1' } })
        expect(codex).toEqual({ 'codex-app-server': { effort: 'low', threadId: 't-1' } })
    })
})
