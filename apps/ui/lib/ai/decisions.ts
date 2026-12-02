// No 'server-only': the billing and onboarding readers that ask it also run from Trigger.dev tasks.
// OpenRouter's decision models (Jev) answer typed questions with calibrated probabilities rather than
// prose, in a few hundred milliseconds. The endpoint is alpha and `@ai-sdk/openai-compatible` does not
// know it, hence this hand-written fetch, and the rule that it never throws: null when there is no
// key, no answer in time or an answer of a shape it does not know.
const DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions'

export type DecisionQuestion = { type: 'choice'; instructions: string; criteria: Record<string, string> }

export type DecisionAnswer = { choice?: unknown; confidence?: unknown; probabilities?: Record<string, unknown> }

export async function decide(model: string, state: Record<string, unknown>, questions: Record<string, DecisionQuestion>, timeoutMs: number): Promise<Record<string, DecisionAnswer> | null> {
    const apiKey = process.env.OPENROUTER_API_KEY
    if (!apiKey) return null
    try {
        const response = await fetch(DECISIONS_URL, {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, state, questions }),
            signal: AbortSignal.timeout(timeoutMs),
        })
        if (!response.ok) return null
        const answers = ((await response.json()) as { answers?: unknown }).answers
        return answers && typeof answers === 'object' ? (answers as Record<string, DecisionAnswer>) : null
    } catch {
        return null
    }
}
