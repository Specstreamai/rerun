import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/app/api/database.types'
import { workspaceBrand } from '@/lib/brand/workspace'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { updateApp } from './client'
import { SLACK_APP_SLUG, freshConfigToken } from './config-token'
import { requestSlackIcon } from './icon-request'
import { coworkerManifest, hubPublicUrl } from './manifest'

type Client = SupabaseClient<Database>
type ConnectionUpdate = Database['public']['Tables']['app_connections']['Update']

async function slackApps(supabase: Client, agentId: string) {
    const { data: bindings } = await selectMany(supabase, 'app_connection_agents', ['connection_id'] as const, { agent_id: agentId, app_slug: SLACK_APP_SLUG })
    if (!bindings?.length) return []
    const { data: rows } = await selectMany(supabase, 'app_connections', ['id', 'workspace_id', 'provider_account_id'] as const, { id: bindings.map(binding => binding.connection_id), status: { neq: 'deleted' } })
    return (rows ?? []).filter(row => row.provider_account_id)
}

/**
 * Brings the coworker's Slack app in line with the coworker after it changed in Rerun: its name and
 * role through the manifest, its face through the icon task. Throws when Slack cannot be reached, the
 * configuration token gone included; the next change, or a new token, brings it in line.
 */
export async function followCoworkerInSlack(supabase: Client, agentId: string, changed: { profile?: boolean; look?: boolean }): Promise<void> {
    const apps = await slackApps(supabase, agentId)
    if (!apps.length) return
    if (changed.look) {
        for (const app of apps) await requestSlackIcon(app.id)
    }
    if (!changed.profile) return
    const { data: coworker } = await selectMaybeSingle(supabase, 'agents', ['name', 'description'] as const, { id: agentId })
    if (!coworker) return
    for (const app of apps) {
        const brandName = (await workspaceBrand(app.workspace_id)).name
        await updateApp(await freshConfigToken(supabase, app.workspace_id), app.provider_account_id as string, coworkerManifest({ connectionId: app.id, name: coworker.name, role: coworker.description, brandName, hubUrl: hubPublicUrl() }))
        const { error } = await supabase.from('app_connections').update<ConnectionUpdate>({ label: coworker.name, updated_at: new Date().toISOString() }).eq('id', app.id)
        if (error) throw new Error(error.message)
    }
}
