import type { UntrustedSourceOf } from './tool-sources.js'
import { untrusted, type UntrustedSource } from './untrusted.js'

// What a run does to a text written outside the workspace before its model reads it.
export type GuardText = (source: UntrustedSource, text: string) => Promise<string>

// Which tools of a run bring such text, and what is done to it.
export type UntrustedGuard = { sourceOf: UntrustedSourceOf; guard: GuardText }

export function guardText(): GuardText {
    return async (source, text) => untrusted(source, text)
}
