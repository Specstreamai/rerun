import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/app/api/database.types'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { deleteAgent as deleteEngineAgent } from '@/lib/engine/client'
import { forgetMachine } from '@/lib/engine/engine-memory'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>

// No billing in this build: nothing charges, nothing has to be stopped before an account goes.
export async function subscriptionStillCharges(_subscriptionId: string): Promise<boolean> {
    return false
}

export async function stopWorkspaceCharges(_admin: Client, _workspace: { id: number; name: string; isSandbox: boolean; stripeCustomerId: string | null }): Promise<void> {}

// The server of a self-hosted install is its operator's: it stays, without the coworkers of the
// workspace that goes, and its row goes, or it could never be paired or claimed again (its key is
// unique). A server that does not answer keeps its coworkers but no longer blocks the deletion.
export async function destroyWorkspaceMachine(workspaceId: number): Promise<void> {
    const engine = await findWorkspaceEngine(workspaceId)
    if (!engine) return
    const supabase = createServiceRoleClient()
    const { data: agents, error } = await selectAll(supabase, 'agents', ['engine_agent_id'] as const, { workspace_id: workspaceId, engine_agent_id: { notNull: true } })
    if (error) throw new Error(error.message)
    for (const { engine_agent_id: engineAgentId } of agents) {
        if (engineAgentId) await deleteEngineAgent(engine.conn, engineAgentId).catch(err => console.warn('[workspace] a coworker stayed on its server', engineAgentId, err))
    }
    const { error: poolError } = await supabase.from('engine_pool').delete().eq('id', engine.instanceId)
    if (poolError) throw new Error(poolError.message)
    forgetMachine(workspaceId)
}

export async function uninstallWorkspaceApps(_admin: Client, _workspaceId: number): Promise<void> {}
