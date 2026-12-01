import 'server-only'

import type { Database } from '@/app/api/database.types'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { patchAgent } from '@/lib/engine/client'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { validTimeZone } from '@rerun/contracts'
import type { SupabaseClient } from '@supabase/supabase-js'

// The time zone a new agent of this workspace is given, null to keep it in UTC.
export async function workspaceTimezoneFor(supabase: SupabaseClient<Database>, workspaceId: number): Promise<string | null> {
    const { data } = await selectMaybeSingle(supabase, 'workspaces', ['timezone'] as const, { id: workspaceId })
    return validTimeZone(data?.timezone) ?? null
}

// An admin picked the workspace's time zone: every coworker and the Chief of Staff take it, since
// both give hours and create routines. Routines already scheduled keep their own zone. One agent
// that fails keeps its previous zone and the others still change. A workspace without its machine yet
// (the Chief of Staff's row exists from the start) changes nothing here: the end of the onboarding
// hands the zone over once the machine answers.
export async function applyAgentTimezone(supabase: SupabaseClient<Database>, workspaceId: number, timezone: string): Promise<void> {
    const engine = await findWorkspaceEngine(workspaceId)
    if (!engine) return
    const { data: agents } = await selectMany(supabase, 'agents', ['engine_agent_id'] as const, { workspace_id: workspaceId, kind: ['coworker', 'foreman'] })
    const ids = (agents ?? []).map(agent => agent.engine_agent_id).filter((id): id is string => Boolean(id))
    if (!ids.length) return
    const results = await Promise.allSettled(ids.map(id => patchAgent(engine.conn, id, { timezone })))
    const failed = results.filter(result => result.status === 'rejected').length
    if (failed) console.error(`[agent-timezone] ${failed} of ${ids.length} agents kept their time zone in workspace ${workspaceId}`)
}
