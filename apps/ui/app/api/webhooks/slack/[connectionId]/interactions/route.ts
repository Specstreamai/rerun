import { after } from 'next/server'
import { handleSlackInteraction, type SlackInteraction } from '@/app/api/_services/slack-inbound.service'
import { SLACK_APP_SLUG } from '@/lib/apps/slack/config-token'
import { verifySlackSignature } from '@/lib/apps/slack/signature'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// The clicks on one coworker's cards in Slack, signed like its events. Slack wants an answer within
// three seconds: the click is acknowledged, then answered after the response.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function POST(req: Request, { params }: { params: Promise<{ connectionId: string }> }): Promise<Response> {
    const { connectionId } = await params
    if (!UUID.test(connectionId)) return new Response('Not found', { status: 404 })
    const rawBody = await req.text()

    const supabase = createServiceRoleClient()
    const { data: connection } = await selectMaybeSingle(supabase, 'app_connections', ['id', 'workspace_id', 'status', 'pause_reason', 'provider_account_id', 'provider_member_id', 'provider_credentials', 'provider_webhook_secret', 'connected_by'] as const, { id: connectionId, app_slug: SLACK_APP_SLUG })
    if (!connection?.provider_webhook_secret) return new Response('Not found', { status: 404 })

    const verdict = verifySlackSignature({ signingSecret: connection.provider_webhook_secret, timestamp: req.headers.get('x-slack-request-timestamp'), signature: req.headers.get('x-slack-signature'), rawBody })
    if (verdict !== 'ok') return Response.json({ error: 'Invalid signature' }, { status: 401 })
    if (connection.status !== 'connected') return new Response(null, { status: 200 })

    let payload: SlackInteraction
    try {
        payload = JSON.parse(new URLSearchParams(rawBody).get('payload') ?? '')
    } catch {
        return Response.json({ error: 'Not a Slack interaction' }, { status: 400 })
    }
    after(() => handleSlackInteraction(supabase, connection, payload).catch(err => console.error('[webhooks:slack] a click failed', err)))
    return new Response(null, { status: 200 })
}
