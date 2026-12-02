import { after } from 'next/server'
import { handleSlackEvent, type SlackEnvelope } from '@/app/api/_services/slack-inbound.service'
import { claimDelivery, claimNewDelivery, markDeliveryProcessed, releaseDelivery } from '@/lib/apps/inbound'
import { SLACK_APP_SLUG } from '@/lib/apps/slack/config-token'
import { verifySlackSignature } from '@/lib/apps/slack/signature'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// The events of one coworker's Slack app. The connection in the URL names the signing secret that
// verifies them: Slack's URL check names no app. Slack wants an answer within three seconds and
// retries otherwise, so the event is claimed, answered, then handled after the response.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function POST(req: Request, { params }: { params: Promise<{ connectionId: string }> }): Promise<Response> {
    const { connectionId } = await params
    if (!UUID.test(connectionId)) return new Response('Not found', { status: 404 })
    const rawBody = await req.text()

    const supabase = createServiceRoleClient()
    const { data: connection } = await selectMaybeSingle(supabase, 'app_connections', ['id', 'workspace_id', 'status', 'pause_reason', 'provider_account_id', 'provider_member_id', 'provider_credentials', 'provider_webhook_secret'] as const, { id: connectionId, app_slug: SLACK_APP_SLUG })
    if (!connection?.provider_webhook_secret) return new Response('Not found', { status: 404 })

    const verdict = verifySlackSignature({ signingSecret: connection.provider_webhook_secret, timestamp: req.headers.get('x-slack-request-timestamp'), signature: req.headers.get('x-slack-signature'), rawBody })
    if (verdict !== 'ok') return Response.json({ error: 'Invalid signature' }, { status: 401 })

    let payload: SlackEnvelope & { type?: string; challenge?: string }
    try {
        payload = JSON.parse(rawBody)
    } catch {
        return Response.json({ error: 'Not a Slack event' }, { status: 400 })
    }
    if (payload.type === 'url_verification') return Response.json({ challenge: payload.challenge })
    if (payload.type !== 'event_callback' || !payload.event_id || connection.status === 'deleted') return Response.json({ ok: true })

    // Per connection: two coworkers in the same channel may receive the same event. A retry arrives
    // while the first delivery may still be handled after its answer: it is never run twice.
    const deliveryId = `slack:${connection.id}:${payload.event_id}`
    const claimed = req.headers.get('x-slack-retry-num') ? await claimNewDelivery(supabase, deliveryId, 'slack') : await claimDelivery(supabase, deliveryId, 'slack')
    if (!claimed) return Response.json({ duplicate: true })

    after(async () => {
        try {
            await handleSlackEvent(supabase, connection, payload)
            await markDeliveryProcessed(supabase, deliveryId)
        } catch (err) {
            console.error(`[webhooks:slack] ${deliveryId} failed`, err)
            await releaseDelivery(supabase, deliveryId)
        }
    })
    return Response.json({ ok: true })
}
