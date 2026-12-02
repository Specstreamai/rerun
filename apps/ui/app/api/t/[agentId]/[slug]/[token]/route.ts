import { after } from 'next/server'

import { resolveAgentTargetForTrigger } from '@/app/api/_services/chat.service'
import { fireTrigger } from '@/lib/engine/client'
import type { EngineTriggerMethod } from '@/lib/engine/types'
import { isPassiveVisit } from '@/lib/triggers/passive-visit'
import { MAX_TRIGGER_BODY_BYTES, readBodyCapped } from '@/lib/triggers/webhook'
import { emitCoworkerEvent } from '@/lib/webhooks/hub-events'
import { conversationUrl } from '@/lib/webhooks/payload'

// Public webhook endpoint. It is the front door of a trigger: it resolves the agent, forwards the
// caller's payload to the space's engine, and answers immediately with the run id. The engine owns
// the trigger definition and is what actually verifies the token, so nothing here is authoritative.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const FIRE_TIMEOUT_MS = 15_000

type Params = { params: Promise<{ agentId: string; slug: string; token: string }> }

function notFound(): Response {
    return Response.json({ error: 'Not found' }, { status: 404 })
}

async function handle(req: Request, ctx: Params): Promise<Response> {
    const { agentId, slug, token } = await ctx.params
    if (!SLUG_RE.test(slug) || !token) return notFound()

    // Link previews, prefetches and tabs only ever GET.
    if (req.method === 'GET' && isPassiveVisit(req.headers)) {
        console.info(`[trigger] ${agentId}/${slug} not fired: passive visit from "${req.headers.get('user-agent') ?? 'unknown'}"`)
        return new Response(null, { status: 204 })
    }

    const raw = await readBodyCapped(req, MAX_TRIGGER_BODY_BYTES)
    if (raw === null) return Response.json({ error: 'Payload too large' }, { status: 413 })
    const bodyBytes = Buffer.byteLength(raw, 'utf8')

    const target = await resolveAgentTargetForTrigger(agentId)
    if (!target) return notFound()

    const url = new URL(req.url)
    try {
        const outcome = await fireTrigger(
            target.conn,
            target.engineAgentId,
            slug,
            {
                token,
                method: req.method as EngineTriggerMethod,
                query: url.search.replace(/^\?/, ''),
                contentType: req.headers.get('content-type') ?? '',
                body: raw,
                bodyBytes,
            },
            AbortSignal.timeout(FIRE_TIMEOUT_MS),
        )
        if (!outcome.fired) {
            // A held message answers like any accepted one, without the ids of its conversation.
            if (outcome.held) return Response.json({ trigger: slug }, { status: 200 })
            if (outcome.status !== 405) return notFound()
            const allow = outcome.allow ?? []
            return Response.json({ error: 'Method not allowed' }, { status: 405, headers: allow.length ? { Allow: allow.join(', ') } : undefined })
        }
        const { runId, sessionId } = outcome
        const { workspaceId } = target.conn
        // Once fired: the engine verified the token, so this call really reached the trigger.
        if (workspaceId)
            after(() =>
                emitCoworkerEvent(
                    { workspaceId, engineAgentId: target.engineAgentId },
                    {
                        type: 'trigger.received',
                        dedupKey: `trig:${runId}`,
                        data: (origin, rowId) => ({ trigger: { slug, method: req.method, body_bytes: bodyBytes, run_id: runId, conversation_id: sessionId ?? null, url: sessionId ? conversationUrl(origin, rowId, sessionId) : null } }),
                    },
                ),
            )
        return Response.json({ runId: outcome.runId, sessionId: outcome.sessionId, trigger: slug }, { status: 200 })
    } catch (err) {
        console.error(`[trigger] ${agentId}/${slug} failed:`, err instanceof Error ? err.message : err)
        return notFound()
    }
}

export const GET = handle
export const POST = handle
export const PUT = handle
export const PATCH = handle
export const DELETE = handle

// Link scanners and preflight clients probe a URL before calling it. Answering them must never
// start a run, whatever methods the trigger accepts.
export function HEAD(): Response {
    return new Response(null, { status: 200 })
}

export function OPTIONS(): Response {
    return new Response(null, { status: 204 })
}
