import { SESSION_LINK_PARAM, type WebhookEnvelope } from '@rerun/contracts'

import { APP_URL } from '@/lib/app-url'
import { appOriginOf } from '@/lib/app-origin'

// A run's answer or error can be a whole report: past this, a receiver gets the start and the link.
const MAX_TEXT_CHARS = 16_000

export function clipText(value: unknown): string | null {
    if (typeof value !== 'string' || !value) return null
    return value.length > MAX_TEXT_CHARS ? `${value.slice(0, MAX_TEXT_CHARS)}…` : value
}

// Outside a request (a task, the engine's callback after its response) there are no headers to read
// the dev port from: the configured origin is the right one there.
export async function webhookOrigin(workspaceId: number): Promise<string> {
    try {
        return await appOriginOf(workspaceId)
    } catch {
        return APP_URL.replace(/\/$/, '')
    }
}

export function conversationUrl(origin: string, agentId: string, engineSessionId: string): string {
    return `${origin}/?${new URLSearchParams({ agent: agentId, [SESSION_LINK_PARAM]: engineSessionId }).toString()}`
}

export function coworkerUrl(origin: string, agentId: string): string {
    return `${origin}/?${new URLSearchParams({ agent: agentId }).toString()}`
}

export function buildEnvelope({ id, type, createdAt, workspace, coworker, data }: { id: string; type: WebhookEnvelope['type']; createdAt: string; workspace: WebhookEnvelope['workspace']; coworker: WebhookEnvelope['coworker']; data: Record<string, unknown> }): WebhookEnvelope {
    // The envelope first, as a receiver reads it. A coworker event adds its own details to the
    // coworker every event names.
    const { coworker: details, ...rest } = data
    const extra = typeof details === 'object' && details !== null ? details : {}
    return { id, type, created_at: createdAt, workspace, coworker: coworker ? { ...coworker, ...extra } : null, ...rest }
}
