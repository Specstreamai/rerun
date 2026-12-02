import type { BuddyLook } from '@rerun/ui/iso-grid'
import { task } from '@trigger.dev/sdk/v3'
import { setAppIcon } from '@/lib/apps/slack/client'
import { SLACK_APP_SLUG, freshConfigToken } from '@/lib/apps/slack/config-token'
import { buddyIconPng } from '@/lib/apps/slack/icon'
import type { SlackIconPayload } from '@/lib/apps/slack/icon-request'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { slackQueue } from './slack-pro'

// Drawn here rather than in the request that adds the coworker: the buddy is a React drawing
// rendered with react-dom/server and sharp a native module, which the Next bundle must never load.
// The app asks for it by id only (lib/apps/slack/icon-request.ts).
export const slackIconTask = task({
    id: 'slack-pro-icon',
    queue: slackQueue,
    maxDuration: 120,
    retry: { maxAttempts: 4, factor: 2, minTimeoutInMs: 5_000, maxTimeoutInMs: 60_000 },
    run: async ({ connectionId }: SlackIconPayload) => {
        const supabase = createServiceRoleClient()
        const { data: connection } = await selectMaybeSingle(supabase, 'app_connections', ['workspace_id', 'provider_account_id', 'status'] as const, { id: connectionId, app_slug: SLACK_APP_SLUG })
        if (!connection?.provider_account_id || connection.status === 'deleted') return { skipped: 'gone' }
        const { data: binding } = await selectMaybeSingle(supabase, 'app_connection_agents', ['agent_id'] as const, { connection_id: connectionId })
        if (!binding) return { skipped: 'no coworker' }
        const { data: agent } = await selectMaybeSingle(supabase, 'agents', ['id', 'look'] as const, { id: binding.agent_id })
        if (!agent) return { skipped: 'no coworker' }
        const png = await buddyIconPng(agent.id, (agent.look ?? undefined) as BuddyLook | undefined)
        await setAppIcon(await freshConfigToken(supabase, connection.workspace_id), connection.provider_account_id, png)
        return { set: true }
    },
})
