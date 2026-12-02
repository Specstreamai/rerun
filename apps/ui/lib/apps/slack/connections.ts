import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/app/api/database.types'
import { openSecret, sealSecret } from '@/lib/auth/two-step/seal'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany } from '@/supabase/supabase-helpers'
import { SlackApiError, deleteApp, revokeToken } from './client'
import { SLACK_APP_SLUG, freshConfigToken } from './config-token'

type Client = SupabaseClient<Database>
type ConnectionUpdate = Database['public']['Tables']['app_connections']['Update']

// What a coworker's Slack app holds besides its signing secret (provider_webhook_secret): the client
// pair Slack gave at creation, and the bot token once someone allowed the app. Sealed in
// app_connections.provider_credentials. A row marked deleted that still holds them still has its app
// in Slack: the daily task deletes it there and clears them.
export type SlackAppSecrets = { clientId: string; clientSecret: string; botToken?: string }

export function sealAppSecrets(secrets: SlackAppSecrets): string {
    return sealSecret(JSON.stringify(secrets))
}

export function openAppSecrets(sealed: string | null): SlackAppSecrets | null {
    return sealed ? (JSON.parse(openSecret(sealed)) as SlackAppSecrets) : null
}

// Slack's answers for an app or a token already gone: the deletion it asked for is done.
const ALREADY_GONE = ['app_not_found', 'invalid_app_id', 'invalid_auth', 'account_inactive', 'token_revoked', 'not_authed']

function alreadyGone(err: unknown): boolean {
    return err instanceof SlackApiError && ALREADY_GONE.includes(err.code)
}

type AppRow = { id: string; workspace_id: number; provider_account_id: string | null; provider_credentials: string | null }

/**
 * Takes a coworker's app out of the customer's Slack: its bot token revoked first (deleting an app is
 * not documented to revoke it), then the app deleted with the workspace's configuration token. Clears
 * the secrets once Slack no longer holds the app. Throws when the app is still there, the
 * configuration token missing or dead included, for the daily task to try again.
 */
export async function removeSlackApp(supabase: Client, row: AppRow): Promise<void> {
    const secrets = openAppSecrets(row.provider_credentials)
    if (secrets?.botToken) {
        await revokeToken(secrets.botToken).catch(err => {
            if (!alreadyGone(err)) throw err
        })
    }
    if (row.provider_account_id) {
        const token = await freshConfigToken(supabase, row.workspace_id)
        await deleteApp(token, row.provider_account_id).catch(err => {
            if (!alreadyGone(err)) throw err
        })
    }
    const { error } = await supabase.from('app_connections').update<ConnectionUpdate>({ provider_credentials: null, updated_at: new Date().toISOString() }).eq('id', row.id)
    if (error) throw new Error(error.message)
}

// The registry's entry point, shared with the Linkup apps: the id is the Slack app's.
export async function deleteSlackApp(appId: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data } = await selectMany(supabase, 'app_connections', ['id', 'workspace_id', 'provider_account_id', 'provider_credentials'] as const, { app_slug: SLACK_APP_SLUG, provider_account_id: appId }, { column: 'created_at', ascending: false }, 1)
    const row = data?.[0]
    if (row) await removeSlackApp(supabase, row)
}

// A coworker deleted from the workspace leaves Slack with it. Its binding goes with the agent row, so
// this runs before, while the connection can still be found from the coworker.
export async function removeCoworkerSlackApps(supabase: Client, workspaceId: number, agentId: string): Promise<void> {
    const { data: bindings } = await selectMany(supabase, 'app_connection_agents', ['connection_id'] as const, { agent_id: agentId, app_slug: SLACK_APP_SLUG })
    if (!bindings?.length) return
    const { data: rows } = await selectMany(supabase, 'app_connections', ['id', 'workspace_id', 'provider_account_id', 'provider_credentials'] as const, { id: bindings.map(binding => binding.connection_id), workspace_id: workspaceId, status: { neq: 'deleted' } })
    for (const row of rows ?? []) {
        const { error } = await supabase.from('app_connections').update<ConnectionUpdate>({ status: 'deleted', pause_reason: null, paused_until: null, updated_at: new Date().toISOString() }).eq('id', row.id)
        if (error) throw new Error(error.message)
        await removeSlackApp(supabase, row).catch(err => console.warn('[apps:slack] the app stays in Slack until the daily task', err instanceof Error ? err.message : err))
    }
}
