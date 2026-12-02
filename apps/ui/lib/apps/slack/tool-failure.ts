import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/app/api/database.types'
import { markNeedsReconnect } from '../connections'
import { SlackApiError, isDeadToken } from './client'

type FailedCall = { toolName: string; connection: { id: string; workspace_id: number; label: string | null } }

// What the coworker reads when a Slack call fails for a reason its tool did not explain: a bot token
// Slack no longer takes signs the coworker out of Slack until someone allows its app again.
export async function slackToolFailure(supabase: SupabaseClient<Database>, err: unknown, { toolName, connection }: FailedCall): Promise<string> {
    if (isDeadToken(err)) {
        await markNeedsReconnect(supabase, connection, 'slack', 'token_revoked')
        return 'Your Slack app was removed or its access revoked. The admins have been asked to allow it again. Nothing was sent.'
    }
    console.error(`[apps:slack] ${toolName} failed`, err instanceof SlackApiError ? err.code : err)
    return 'Slack is unavailable right now. Nothing was sent. Try again in a few minutes.'
}
