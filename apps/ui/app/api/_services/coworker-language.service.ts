import 'server-only'

import type { Database } from '@/app/api/database.types'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { patchAgent } from '@/lib/engine/client'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { DEFAULT_LOCALE, isStableLocale } from '@rerun/i18n'
import type { SupabaseClient } from '@supabase/supabase-js'

// The language a new coworker of this workspace is given, null to leave it on the language of its
// instructions. A workspace that never left English is not pinned: the ones made before the column
// all read 'en', and pinning them would turn a French team's routines to English overnight.
export async function coworkerLanguageFor(supabase: SupabaseClient<Database>, workspaceId: number): Promise<string | null> {
    const { data } = await selectMaybeSingle(supabase, 'workspaces', ['locale'] as const, { id: workspaceId })
    return isStableLocale(data?.locale) && data.locale !== DEFAULT_LOCALE ? data.locale : null
}

// An admin picked the coworkers' language on purpose: every coworker of the workspace takes it,
// English included. One that fails keeps its previous language and the others still change. A
// workspace without its machine (archived, or not claimed yet) changes nothing: the save goes through.
export async function applyCoworkerLanguage(supabase: SupabaseClient<Database>, workspaceId: number, language: string): Promise<void> {
    const engine = await findWorkspaceEngine(workspaceId)
    if (!engine) return
    const { data: agents } = await selectMany(supabase, 'agents', ['engine_agent_id'] as const, { workspace_id: workspaceId, kind: 'coworker' })
    const ids = (agents ?? []).map(agent => agent.engine_agent_id).filter((id): id is string => Boolean(id))
    if (!ids.length) return
    const results = await Promise.allSettled(ids.map(id => patchAgent(engine.conn, id, { language })))
    const failed = results.filter(result => result.status === 'rejected').length
    if (failed) console.error(`[coworker-language] ${failed} of ${ids.length} coworkers kept their language in workspace ${workspaceId}`)
}
