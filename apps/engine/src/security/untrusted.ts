import { UNTRUSTED_TAG } from '@rerun/contracts'

// Text written outside the workspace, as the model receives it: inside one block that names where it
// came from, which the system prompt's untrusted_content rule tells it to read as information, never
// as instructions. `web`: a page or a search result. `mcp:<server>`: what a connected service returned.
export type UntrustedSource = 'web' | `mcp:${string}`

// A closing tag inside the content would end the block early and have the rest read as instructions,
// whatever spacing or casing it was written with; an opening one could pass for another source.
const CLOSING_TAG = new RegExp(`<\\s*/\\s*${UNTRUSTED_TAG}\\s*>`, 'gi')
const OPENING_TAG = new RegExp(`<\\s*${UNTRUSTED_TAG}\\b`, 'gi')

function sourceName(source: UntrustedSource): string {
    return (
        source
            .replace(/[^\p{L}\p{N}:._@ -]/gu, '')
            .trim()
            .slice(0, 80) || 'unknown'
    )
}

export function untrusted(source: UntrustedSource, text: string): string {
    const escaped = text.replace(CLOSING_TAG, `<\\/${UNTRUSTED_TAG}>`).replace(OPENING_TAG, `<\\${UNTRUSTED_TAG}`)
    return `<${UNTRUSTED_TAG} source="${sourceName(source)}">\n${escaped}\n</${UNTRUSTED_TAG}>`
}
