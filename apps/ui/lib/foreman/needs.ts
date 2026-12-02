import { asString } from '@/lib/mcp/args'
import type { ForemanNeed } from './phase'

// A need without its job cannot be handed to an agent, and one without its pain is only the job
// again: both are dropped rather than written half empty.
export function readNeeds(raw: unknown): ForemanNeed[] {
    if (!Array.isArray(raw)) return []
    return raw.flatMap(entry => {
        const value = (entry ?? {}) as Record<string, unknown>
        const job = asString(value.job)?.trim()
        const pain = asString(value.pain)?.trim()
        if (!job || !pain) return []
        const today = asString(value.today)?.trim()
        return [today ? { job, pain, today } : { job, pain }]
    })
}

export function describeNeed({ job, pain, today }: ForemanNeed): string {
    return `${job}: ${pain}${today ? ` (today: ${today})` : ''}`
}
