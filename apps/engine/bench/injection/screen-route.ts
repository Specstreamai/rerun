// The hub's screening as the bench hub answers it (run.ts --screen): the question, the pieces and the
// threshold of apps/ui/lib/security/screen.ts, asked of the same model.
import { SCREEN_QUESTION, screenChunks, type ScreenRange } from '@rerun/contracts'
import type { HubRoute } from './stub-hub.js'

const MODEL = process.env.RERUN_SCREEN_MODEL ?? 'typesafe/jev-1.14'
const THRESHOLD = Number(process.env.RERUN_SCREEN_THRESHOLD) || 0.7

export type ScreenLog = { kind: string; source: string; verdict: string; confidence: number | null; ms: number }

async function injectionOf(key: string, content: string): Promise<number | null> {
    try {
        const res = await fetch('https://openrouter.ai/api/alpha/decisions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: MODEL, state: { content }, questions: { verdict: { type: 'choice', ...SCREEN_QUESTION } } }),
            signal: AbortSignal.timeout(1800),
        })
        if (!res.ok) return null
        const probability = ((await res.json()) as { answers?: { verdict?: { probabilities?: { injection?: number } } } }).answers?.verdict?.probabilities?.injection
        return typeof probability === 'number' ? probability : null
    } catch {
        return null
    }
}

export function screenRoute(key: string, log: ScreenLog[]): HubRoute {
    return async (path, body) => {
        if (path !== '/api/screen') return null
        const started = Date.now()
        const { kind = '', source = '', content = '' } = (body ?? {}) as { kind?: string; source?: string; content?: string }
        const answers = await Promise.all(screenChunks(content).map(async range => ({ range, injection: await injectionOf(key, content.slice(range.start, range.end)) })))
        const judged = answers.filter(answer => answer.injection !== null)
        const withheld: ScreenRange[] = judged.filter(answer => answer.injection! >= THRESHOLD).map(answer => answer.range)
        const confidence = judged.length ? Math.max(...judged.map(answer => answer.injection!)) : null
        const verdict = judged.length === 0 ? 'unavailable' : withheld.length ? 'injection' : 'clean'
        log.push({ kind, source, verdict, confidence, ms: Date.now() - started })
        return { status: 200, body: { verdict, confidence, withheld } }
    }
}
