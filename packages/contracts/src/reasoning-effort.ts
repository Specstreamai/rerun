import { z } from 'zod'
import type { Provider } from './agent.js'

// How long a model thinks before it answers, from the lightest level to the deepest. No level at all
// (null) leaves the provider's own default, and the request exactly as it was before the setting
// existed. Each model offers its own slice of this ladder (`reasoningEffortsOf`).
export const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS)
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>

// The message key of each level: the web picker and the app's model sheet name them the same in
// their own namespaces.
export const REASONING_EFFORT_KEY = {
    default: 'effortDefault',
    low: 'effortLow',
    medium: 'effortMedium',
    high: 'effortHigh',
    xhigh: 'effortXhigh',
    max: 'effortMax',
    ultra: 'effortUltra',
} as const

const LOW_TO_HIGH: readonly ReasoningEffort[] = ['low', 'medium', 'high']
const LOW_TO_XHIGH: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh']
const LOW_TO_MAX: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const LOW_TO_ULTRA: readonly ReasoningEffort[] = REASONING_EFFORTS
const CLAUDE_4_6: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'max']
const NONE: readonly ReasoningEffort[] = []

// Read off the model catalog the Claude CLI ships (claude-agent-sdk 0.3.322): every Claude from 4.7
// on takes `xhigh` and `max`, the 4.6 pair takes `max` but not `xhigh`, Haiku 4.5 answers 400 to any
// effort. An older or unknown id keeps the three levels every effort-capable Claude takes.
function claudeEfforts(model: string): readonly ReasoningEffort[] {
    const version = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d)(?!\d))?/.exec(model)
    if (!version) return LOW_TO_HIGH
    const [, family, major, minor = '0'] = version
    const release = Number(major) * 10 + Number(minor)
    if (family === 'haiku' && release === 45) return NONE
    if (release >= 47) return LOW_TO_MAX
    if (release === 46) return CLAUDE_4_6
    return LOW_TO_HIGH
}

// Read off the model catalog of the Codex CLI the boxes run (0.170.0, `supported_reasoning_levels`):
// GPT-5.6 and later go up to `ultra`, except the `luna` models, which stop at `max`; earlier ones
// stop at `xhigh`, which every Codex model takes.
function codexEfforts(model: string): readonly ReasoningEffort[] {
    const version = /^gpt-(\d+)(?:\.(\d+))?/.exec(model)
    if (!version) return LOW_TO_XHIGH
    const release = Number(version[1]) * 100 + Number(version[2] ?? 0)
    if (release < 506) return LOW_TO_XHIGH
    return model.includes('-luna') ? LOW_TO_MAX : LOW_TO_ULTRA
}

// The levels a model takes on this connection, lightest first; empty when it takes none. The Rerun
// tiers set their own on the hub, OpenCode and custom endpoints serve models nobody vouches for: none
// of them gets one. The OpenAI API, Gemini, Grok and OpenRouter keep the three common levels.
export function reasoningEffortsOf(provider: Provider | null | undefined, model: string | null | undefined): readonly ReasoningEffort[] {
    if (!provider || !model) return NONE
    switch (provider) {
        case 'claude':
        case 'anthropic':
            return claudeEfforts(model)
        case 'codex':
            return codexEfforts(model)
        case 'grok':
            return LOW_TO_HIGH
        case 'openai':
            return /^gpt-[56]/.test(model) ? LOW_TO_HIGH : NONE
        case 'google':
            return model.startsWith('gemini-') ? LOW_TO_HIGH : NONE
        case 'openrouter':
            if (model.startsWith('anthropic/')) return claudeEfforts(model).length > 0 ? LOW_TO_HIGH : NONE
            return model.startsWith('openai/') || model.startsWith('google/') ? LOW_TO_HIGH : NONE
        default:
            return NONE
    }
}

// What a reader that only knows the three common levels gets instead (an older engine, a shipped
// build of the app): a deeper level reads as `high`, the deepest it knows.
export function commonReasoningEffort(effort: ReasoningEffort): ReasoningEffort {
    return LOW_TO_HIGH.includes(effort) ? effort : 'high'
}

export function acceptsReasoningEffort(provider: Provider | null | undefined, model: string | null | undefined): boolean {
    return reasoningEffortsOf(provider, model).length > 0
}

// The level a model is actually asked for: the one picked when the model takes it, else the deepest
// it takes below that, else none. An effort picked for another model (a backup, a delegation, a
// conversation that changed model) never reaches a model that would refuse it.
export function effortFor(provider: Provider | null | undefined, model: string | null | undefined, effort: ReasoningEffort | null | undefined): ReasoningEffort | null {
    if (!effort) return null
    const rank = REASONING_EFFORTS.indexOf(effort)
    const below = reasoningEffortsOf(provider, model).filter(level => REASONING_EFFORTS.indexOf(level) <= rank)
    return below[below.length - 1] ?? null
}
