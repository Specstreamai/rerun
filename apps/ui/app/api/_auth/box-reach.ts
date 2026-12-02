import type { SupabaseClient } from '@supabase/supabase-js'

import { boxAccessOf, toAccessLevel } from '@/app/api/_auth/access'
import { toBoxScope } from '@/app/api/_auth/box-scope'
import type { Database } from '@/app/api/database.types'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

type Membership = { user_id: string; role: Database['public']['Enums']['workspace_role']; box_scope: string }

// The members who reach a Box, with the same rule as everywhere else: who a notification from it goes
// to, and who a conversation of its coworkers can mention. The Box and its grants are read once for
// the whole list. A Box that is gone keeps the admins.
export async function membersReachingBox<M extends Membership>(supabase: SupabaseClient<Database>, workspaceId: number, spaceId: string | null, memberships: M[]): Promise<M[]> {
    if (!spaceId) return memberships
    const [{ data: space }, { data: grants }] = await Promise.all([
        selectMaybeSingle(supabase, 'spaces', ['workspace_id', 'visibility'] as const, { id: spaceId }),
        selectMany(supabase, 'space_members', ['user_id', 'access'] as const, { space_id: spaceId }),
    ])
    const box = space ?? { workspace_id: workspaceId, visibility: 'restricted' }
    const grantOf = new Map((grants ?? []).map(grant => [grant.user_id, toAccessLevel(grant.access)]))
    return memberships.filter(m => boxAccessOf({ kind: 'user', userId: m.user_id, workspaceId, role: m.role, boxScope: toBoxScope(m.box_scope) }, box, grantOf.get(m.user_id) ?? null) !== 'none')
}
