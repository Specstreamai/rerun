import type { TriggerFireInput } from '@rerun/contracts'
import type { Trigger } from './loader.js'

// The payload is persisted with the run transcript and sent to the model on every step, so a
// multi-megabyte body would blow up both the context and the SQLite row.
export const MAX_PAYLOAD_BYTES = 65_536

function attr(value: string): string {
    return value.replace(/"/g, '&quot;').slice(0, 200)
}

function pretty(body: string, contentType: string): string {
    if (!contentType.includes('json')) return body
    try {
        return JSON.stringify(JSON.parse(body), null, 2)
    } catch {
        return body
    }
}

function truncate(text: string, totalBytes: number): { text: string; truncated: boolean } {
    if (Buffer.byteLength(text, 'utf8') <= MAX_PAYLOAD_BYTES) return { text, truncated: false }
    const cut = Buffer.from(text, 'utf8').subarray(0, MAX_PAYLOAD_BYTES).toString('utf8')
    return { text: `${cut}\n… [truncated, ${totalBytes} bytes total]`, truncated: true }
}

function decodedQuery(query: string): string {
    try {
        return decodeURIComponent(query.replace(/\+/g, ' '))
    } catch {
        return query
    }
}

// What the caller wrote and the model reads, for the screening: the query, which a GET call carries
// its whole payload in, then the body.
export function callerText(fire: TriggerFireInput): string {
    return [decodedQuery(fire.query), fire.body].filter(part => part.trim()).join('\n')
}

export function buildTriggerMessage(trigger: Trigger, fire: TriggerFireInput, receivedAt: string): string {
    const attrs = [
        `trigger="${attr(trigger.slug)}"`,
        `method="${attr(fire.method)}"`,
        `received="${attr(receivedAt)}"`,
    ]
    if (fire.query) attrs.push(`query="${attr(fire.query)}"`)
    if (fire.contentType) attrs.push(`content-type="${attr(fire.contentType)}"`)
    attrs.push(`bytes="${fire.bodyBytes}"`)

    const raw = fire.body.trim()
    if (!raw) return `${trigger.body.trim()}\n\n<trigger_payload ${attrs.join(' ')}>(no payload)</trigger_payload>`

    // A payload that contains the closing tag would otherwise let a caller end the block early
    // and have the rest of its body read as instructions.
    const escaped = pretty(raw, fire.contentType).replaceAll('</trigger_payload>', '<\\/trigger_payload>')
    const { text, truncated } = truncate(escaped, fire.bodyBytes)
    if (truncated) attrs.push('truncated="true"')

    return `${trigger.body.trim()}\n\n<trigger_payload ${attrs.join(' ')}>\n${text}\n</trigger_payload>`
}
