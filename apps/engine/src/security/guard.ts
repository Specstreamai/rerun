import type { ScreenRange } from '@rerun/contracts'
import { productText } from '../brand/brand.js'
import type { HubCaller } from '../runtime/hub.js'
import { screenWithHub } from './screen.js'
import type { UntrustedSourceOf } from './tool-sources.js'
import { untrusted, type UntrustedSource } from './untrusted.js'

// What a run does to a text written outside the workspace before its model reads it.
export type GuardText = (source: UntrustedSource, text: string) => Promise<string>

// Which tools of a run bring such text, and what is done to it.
export type UntrustedGuard = { sourceOf: UntrustedSourceOf; guard: GuardText }

const withheldNote = (chars: number): string => productText(`[Rerun withheld ${chars} characters here: they read as orders planted for you, not as content.]`)

// The passages the screening flagged give way to a note saying how much went; the rest stays as it was.
export function withhold(text: string, ranges: ScreenRange[]): string {
    let kept = ''
    let at = 0
    for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
        if (end <= at) continue
        kept += `${text.slice(at, Math.max(at, start))}${withheldNote(Math.min(end, text.length) - Math.max(at, start))}`
        at = end
    }
    return kept + text.slice(at)
}

// With `screenAs`, the hub's screening goes first and what it flagged is withheld; without, the text
// is only marked. Either way the model reads it inside an untrusted block.
export function guardText(screenAs?: { caller: HubCaller; signal?: AbortSignal }): GuardText {
    return async (source, text) => {
        if (!screenAs) return untrusted(source, text)
        const screened = await screenWithHub(screenAs.caller, { kind: 'tool', source, content: text }, screenAs.signal)
        return untrusted(source, screened.verdict === 'injection' ? withhold(text, screened.withheld) : text)
    }
}
