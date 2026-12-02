// The Chief of Staff speaks first once the welcome page hands over, and a turn only starts from a
// user message. So the browser sends one the user never wrote: a marker, hidden from the stack the
// way an attachment marker is, and kept out of the conversation title. The older markers that
// carried what the user arrived with are still read, for the transcripts that hold them.

import { FOREMAN_KICKOFF_MARKER } from '@rerun/contracts'

import { readHeroAgentApps, readHeroAgentName } from '@/lib/onboarding/hero-handoff'

export const KICKOFF_MARKER = FOREMAN_KICKOFF_MARKER

// A prompt comes with what the landing composer read in it, when it read anything: the name it gave
// the agent and the catalogue slugs of its apps.
export type PromptIntent = { kind: 'prompt'; text: string; name?: string; apps?: string[] }

export type KickoffIntent = { kind: 'template'; slug: string } | { kind: 'share'; token: string } | PromptIntent

const OPEN = '[[foreman:start'
const CLOSE = ']]'

const PROMPT_FIELD = ':prompt'

// The line written in the composer under the welcome card, by someone who already knows the coworker
// they want. It is not an arriving intent: they came in with nothing, and the starter pack step reads
// the line as the one coworker it builds instead of the cards it would have offered (scripted.ts).
const OWN_FIELD = ':own'

// Read back through the same bounds as the landing link they came from: the transcript is sent by
// the browser, so the marker is no more trusted than the URL was.
function readPromptExtras(field: string): Pick<PromptIntent, 'name' | 'apps'> {
    const query = new URLSearchParams(field.slice(PROMPT_FIELD.length + 1))
    const name = readHeroAgentName(query)
    const apps = readHeroAgentApps(query)
    return { ...(name ? { name } : {}), ...(apps.length ? { apps } : {}) }
}

// `null` means "not a kickoff at all"; an intent of `null` inside means "a kickoff with nothing
// attached", which is the ordinary first arrival.
export function parseKickoff(text: string): { intent: KickoffIntent | null } | null {
    const [head, ...rest] = text.trim().split('\n')
    const line = head.trim()
    if (!line.startsWith(OPEN) || !line.endsWith(CLOSE)) return null

    const field = line.slice(OPEN.length, -CLOSE.length)
    if (!field) return { intent: null }
    if (field === PROMPT_FIELD || field.startsWith(`${PROMPT_FIELD}:`)) {
        const body = rest.join('\n').trim()
        return { intent: body ? { kind: 'prompt', text: body, ...readPromptExtras(field) } : null }
    }

    const [, kind, ...value] = field.split(':')
    const payload = value.join(':').trim()
    if (!payload) return { intent: null }
    if (kind === 'template') return { intent: { kind: 'template', slug: payload } }
    if (kind === 'share') return { intent: { kind: 'share', token: payload } }
    return { intent: null }
}

export function readOwnAsk(text: string): string | null {
    const [head, ...rest] = text.trim().split('\n')
    if (head.trim() !== `${OPEN}${OWN_FIELD}${CLOSE}`) return null
    return rest.join('\n').trim() || null
}

export function isKickoffText(text: string): boolean {
    return parseKickoff(text) !== null
}

// What is left of a kickoff message once the marker is taken out: empty for a bare start, and the
// user's own words for a prompt arriving from the landing or a line written under the welcome card,
// which must stay readable in the stack.
export function stripKickoff(text: string): string {
    const parsed = parseKickoff(text)
    if (!parsed) return text
    return parsed.intent?.kind === 'prompt' ? parsed.intent.text : (readOwnAsk(text) ?? '')
}
