import { createHash } from 'node:crypto'
import { SCREEN_MAX_CHARS, screenResponseSchema, type ScreenRequest, type ScreenResponse } from '@rerun/contracts'
import { env } from '../config/env.js'
import { deadlineSignal } from '../lib/abort.js'
import { logger } from '../lib/logger.js'
import { hubCallerHeaders, type HubCaller } from '../runtime/hub.js'

// How long a text waits on the hub's screening before it goes through as it is: a piece takes ~210 ms
// and the pieces are asked together, so this only bites when the hub or the model is in trouble.
export const SCREEN_TIMEOUT_MS = 2000

const UNAVAILABLE: ScreenResponse = { verdict: 'unavailable', confidence: null, withheld: [] }

// The same page read twice in a run, or by two coworkers, is screened once.
const CACHE_SIZE = 500
const cache = new Map<string, ScreenResponse>()

function remember(key: string, screened: ScreenResponse): void {
    if (screened.verdict === 'unavailable') return
    cache.delete(key)
    cache.set(key, screened)
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
}

export function resetScreenCache(): void {
    cache.clear()
}

// What the hub's screening (POST /api/screen) made of a text. Never throws: no hub, a hub that predates
// the route, a timeout or an answer of another shape all come back `unavailable`, which changes nothing.
export async function screenWithHub(caller: HubCaller, request: ScreenRequest, signal?: AbortSignal): Promise<ScreenResponse> {
    const { RERUN_HUB_BASE_URL: hub, RERUN_API_KEY: token } = env()
    if (!hub || !token || !request.content.trim() || request.content.length > SCREEN_MAX_CHARS) return UNAVAILABLE
    const key = createHash('sha256').update(`${request.kind}\u0000${request.content}`).digest('hex')
    const known = cache.get(key)
    if (known) return known
    try {
        const res = await fetch(`${hub.replace(/\/$/, '')}/api/screen`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...hubCallerHeaders(caller) },
            body: JSON.stringify(request),
            signal: deadlineSignal(SCREEN_TIMEOUT_MS, signal),
        })
        if (!res.ok) return UNAVAILABLE
        const parsed = screenResponseSchema.safeParse(await res.json())
        if (!parsed.success) return UNAVAILABLE
        remember(key, parsed.data)
        return parsed.data
    } catch (err) {
        if (signal?.aborted) throw err
        logger.debug({ agent: caller.id, err: String(err) }, 'screening unavailable')
        return UNAVAILABLE
    }
}
