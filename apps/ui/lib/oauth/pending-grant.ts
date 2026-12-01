import 'server-only'
import type { Database, Json } from '@/app/api/database.types'
import type { McpTokenBundle } from '@/lib/engine/client'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { randomBytes } from 'node:crypto'
import { GRANT_TTL_MS, type CallbackGrant, type ConnectTicket } from './mobile-ticket'

type PendingInsert = Database['public']['Tables']['oauth_pending_grants']['Insert']
type PendingUpdate = Database['public']['Tables']['oauth_pending_grants']['Update']

// What the callback leaves for the app to finish with: the engine never hears from the callback itself.
// A managed token carries no client secret, nor does an MCP token for a pre-registered client: the
// claim reads the provider's from the environment again. `mcpUrl` names that client, rows parked by
// a hub predating it have none.
export type ParkedSignIn =
    | { kind: 'mcp'; serverName: string; mcpUrl?: string; token: McpTokenBundle }
    | { kind: 'managed'; key: string; provider: string; serverName: string; token: Pick<McpTokenBundle, 'accessToken' | 'refreshToken' | 'expiresAt' | 'scope'>; email?: string }
    | { kind: 'composio'; key: string; connectedAccountId: string; accountLabel?: string }

const PENDING_COLUMNS = ['jti', 'agent_id', 'workspace_id', 'user_id', 'payload', 'expires_at'] as const

const HOST_CLAIM_TTL_MS = 120_000

export const SIGN_IN_ALREADY_USED = 'This sign-in link was already used, please retry'
export const SIGN_IN_EXPIRED = 'Sign-in expired, please retry'

// The Composio account of a Vault entry whose sign-in nobody can finish any more.
export type AbandonedVaultAccount = { workspaceId: number; itemId: string; connectedAccountId: string }

export class SignInClaimError extends Error {
    constructor(
        message: string,
        readonly abandoned: AbandonedVaultAccount | null = null,
    ) {
        super(message)
    }
}

// A row parked for a Vault entry names no coworker, and its `key` is the entry's id.
function vaultAccountOf(row: { agent_id: string; workspace_id: number; payload: Json | null }): AbandonedVaultAccount | null {
    const parked = row.payload as unknown as ParkedSignIn | null
    if (row.agent_id !== '' || parked?.kind !== 'composio') return null
    return { workspaceId: row.workspace_id, itemId: parked.key, connectedAccountId: parked.connectedAccountId }
}

export async function purgeExpiredGrants(): Promise<AbandonedVaultAccount[]> {
    const { data, error } = await createServiceRoleClient().from('oauth_pending_grants').delete().lt('expires_at', new Date().toISOString()).select('agent_id, workspace_id, payload')
    if (error) throw new Error(error.message)
    return data.flatMap(row => vaultAccountOf(row) ?? [])
}

// The ticket is spent as the sign-in starts: a second start on the same ticket finds its row.
export async function openPendingGrant(ticket: ConnectTicket): Promise<void> {
    const { error } = await createServiceRoleClient()
        .from('oauth_pending_grants')
        .insert<PendingInsert>({ jti: ticket.jti, agent_id: ticket.agentId, workspace_id: ticket.workspaceId, user_id: ticket.userId, expires_at: new Date(Date.now() + GRANT_TTL_MS).toISOString() })
    if (error?.code === '23505') throw new Error(SIGN_IN_ALREADY_USED)
    if (error) throw new Error(error.message)
}

// Only the row the start opened, still empty and still alive, takes what the provider handed over.
export async function parkSignIn(grant: CallbackGrant, parked: ParkedSignIn): Promise<void> {
    const { data, error } = await createServiceRoleClient()
        .from('oauth_pending_grants')
        .update<PendingUpdate>({ kind: parked.kind, payload: parked as unknown as Json })
        .eq('jti', grant.jti)
        .eq('agent_id', grant.agentId)
        .is('payload', null)
        .gt('expires_at', new Date().toISOString())
        .select('jti')
    if (error) throw new Error(error.message)
    if (!data?.length) throw new Error(SIGN_IN_EXPIRED)
}

export async function holdsParkedSignIn(jti: string): Promise<boolean> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'oauth_pending_grants', ['payload'] as const, { jti })
    return Boolean(data?.payload)
}

// For a sign-in that comes back to another host: the claim is drawn here, once the provider answered,
// and names a row nobody could have known of before.
export async function parkForHost(owner: { agentId: string; workspaceId: number; userId: string }, parked: ParkedSignIn): Promise<string> {
    const claim = randomBytes(32).toString('base64url')
    const { error } = await createServiceRoleClient()
        .from('oauth_pending_grants')
        .insert<PendingInsert>({ jti: claim, agent_id: owner.agentId, workspace_id: owner.workspaceId, user_id: owner.userId, kind: parked.kind, payload: parked as unknown as Json, expires_at: new Date(Date.now() + HOST_CLAIM_TTL_MS).toISOString() })
    if (error) throw new Error(error.message)
    return claim
}

// The app claims with the bearer of the person who started the sign-in, in the workspace the ticket
// named. The row is spent either way: a claim by anyone else burns it.
export async function claimSignIn(jti: string, claimant: { agentId: string; workspaceId: number; userId: string }): Promise<ParkedSignIn> {
    const supabase = createServiceRoleClient()
    const { data: row, error } = await selectMaybeSingle(supabase, 'oauth_pending_grants', PENDING_COLUMNS, { jti })
    if (error) throw new Error(error.message)
    if (!row) throw new SignInClaimError(SIGN_IN_EXPIRED)
    await supabase.from('oauth_pending_grants').delete().eq('jti', jti)
    const theirs = row.agent_id === claimant.agentId && row.workspace_id === claimant.workspaceId && row.user_id === claimant.userId
    if (!theirs || row.payload === null || new Date(row.expires_at).getTime() < Date.now()) throw new SignInClaimError(SIGN_IN_EXPIRED, vaultAccountOf(row))
    return row.payload as unknown as ParkedSignIn
}
