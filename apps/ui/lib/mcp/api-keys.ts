import 'server-only'

import type { Database } from '@/app/api/database.types'
import { isWorkspaceApiEntitled } from '@rerun/cloud/billing'
import { shouldStamp } from '@/lib/server/stamp-memory'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { AppError } from '@/lib/i18n/action-error'
import { selectCount, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { parseToolAccess, scopeOfAccess, type ApiKeyAccess, type ToolAccess } from './key-access'

const KEY_PREFIX = 'rk_'
const KEY_BYTES = 30
const DISPLAY_PREFIX_LENGTH = 12
const ACTIVITY_STAMP_INTERVAL_MS = 60 * 60_000
const LAST_USED_STAMP_INTERVAL_MS = 5 * 60_000

const API_KEY_AUTH_COLUMNS = ['id', 'workspace_id', 'revoked_at', 'created_by_user_id', 'expires_at', 'scope', 'bound_agent_id', 'tool_access'] as const

export type ApiKeyScope = 'account' | 'agent_import' | 'read_only' | 'custom'

const API_KEY_SCOPES: readonly ApiKeyScope[] = ['account', 'agent_import', 'read_only', 'custom']

// `createdByUserId` is the member the key acts for: the key carries its creator's access (role and
// Boxes), and signs what goes through it, who sent a message, who wrote a schedule. Null for a key
// from before it was recorded, or one the back-office created: that key acts as the workspace.
// `boundAgentId` is the coworker an import key has created, and the only one it may touch after.
// `toolAccess` is the level of each tool group of a custom key, null for every other scope.
export type AuthenticatedApiKey = {
    keyId: string
    workspaceId: number
    createdByUserId: string | null
    scope: ApiKeyScope
    boundAgentId: string | null
    toolAccess: ToolAccess | null
}

// Base64url over random bytes: URL-safe, header-safe, no ambiguity about encoding.
export function generateApiKey(): string {
    return KEY_PREFIX + randomBytes(KEY_BYTES).toString('base64url')
}

// Only the hash is stored, so a database dump never yields a usable key.
export function hashApiKey(key: string): string {
    return createHash('sha256').update(key).digest('hex')
}

// The fragment kept in clear so the admin list can tell two keys apart.
export function apiKeyPrefix(key: string): string {
    return key.slice(0, DISPLAY_PREFIX_LENGTH)
}

// A key in use is a human at work, which is what keeps a sandbox from being archived as idle.
// Throttled to one write an hour, like the heartbeat's, and as best-effort as the marker above.
async function stampSandboxActivity(workspaceId: number): Promise<void> {
    try {
        const staleBefore = new Date(Date.now() - ACTIVITY_STAMP_INTERVAL_MS).toISOString()
        await createServiceRoleClient()
            .from('workspaces')
            .update<Database['public']['Tables']['workspaces']['Update']>({ last_active_at: new Date().toISOString() })
            .eq('id', workspaceId)
            .eq('is_sandbox', true)
            .or(`last_active_at.is.null,last_active_at.lt.${staleBefore}`)
    } catch {}
}

export async function authenticateApiKey(token: string): Promise<AuthenticatedApiKey | null> {
    if (!token.startsWith(KEY_PREFIX)) return null

    const supabase = createServiceRoleClient()
    const { data } = await selectMaybeSingle(supabase, 'api_keys', API_KEY_AUTH_COLUMNS, { key_hash: hashApiKey(token) })
    if (!data || data.revoked_at) return null
    if (data.expires_at && Date.parse(data.expires_at) <= Date.now()) return null

    // A scope this code does not know, or a custom key whose groups do not read, never falls back
    // to the full rights of an account key.
    const scope = API_KEY_SCOPES.find(known => known === data.scope)
    if (!scope) return null
    const toolAccess = scope === 'custom' ? parseToolAccess(data.tool_access) : null
    if (scope === 'custom' && !toolAccess) return null

    const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['subscription_status', 'is_sandbox'] as const, { id: data.workspace_id })
    if (!workspace || !isWorkspaceApiEntitled(workspace)) return null

    // Best-effort freshness marker: never let it fail or slow down the call it authenticates. Every
    // MCP request authenticates, so it is written once every few minutes rather than on each one.
    if (shouldStamp(`api-key:${data.id}`, LAST_USED_STAMP_INTERVAL_MS)) {
        supabase
            .from('api_keys')
            .update<Database['public']['Tables']['api_keys']['Update']>({ last_used_at: new Date().toISOString() })
            .eq('id', data.id)
            .then(
                () => undefined,
                () => undefined,
            )
    }

    if (workspace.is_sandbox && shouldStamp(`sandbox-activity:${data.workspace_id}`, ACTIVITY_STAMP_INTERVAL_MS)) void stampSandboxActivity(data.workspace_id)

    return {
        keyId: data.id,
        workspaceId: data.workspace_id,
        createdByUserId: data.created_by_user_id,
        scope,
        boundAgentId: data.bound_agent_id,
        toolAccess,
    }
}

export const MAX_ACTIVE_KEYS = 20
export const MAX_KEY_NAME_LENGTH = 60

// The scopes a member creates for good, from the dialog or an OAuth consent, and that count toward
// MAX_ACTIVE_KEYS. Import keys live a day and stay off the count.
const LASTING_SCOPES = ['account', 'read_only', 'custom']

// A lasting key issued on behalf of `userId`, whom the caller has already checked is an admin of an
// entitled workspace. `expiresAt` is for the key an OAuth consent hands over: it lives a few minutes
// until the client exchanges its code, which makes it lasting. The full key exists here and in the
// result, never again: the database only keeps its hash.
export async function issueApiKey(input: {
    workspaceId: number
    userId: string | null
    createdBy: string | null
    name: string
    access: ApiKeyAccess
    expiresAt?: string
}): Promise<{ key: string; keyId: string }> {
    const name = input.name.trim()
    if (!name) throw new AppError('keyNameRequired')
    if (name.length > MAX_KEY_NAME_LENGTH) throw new AppError('nameTooLongDot', { max: MAX_KEY_NAME_LENGTH })
    const scope = scopeOfAccess(input.access)
    if (!scope) throw new AppError('keyNeedsAccess')

    const supabase = createServiceRoleClient()
    const { data: activeCount } = await selectCount(supabase, 'api_keys', {
        workspace_id: input.workspaceId,
        revoked_at: { isNull: true },
        expires_at: { isNull: true },
        scope: LASTING_SCOPES,
    })
    if ((activeCount ?? 0) >= MAX_ACTIVE_KEYS) throw new AppError('tooManyActiveKeys', { max: MAX_ACTIVE_KEYS })

    const key = generateApiKey()
    const keyId = randomUUID()
    const { error } = await supabase
        .from('api_keys')
        .insert<Database['public']['Tables']['api_keys']['Insert']>({
            id: keyId,
            workspace_id: input.workspaceId,
            name,
            key_prefix: apiKeyPrefix(key),
            key_hash: hashApiKey(key),
            created_by: input.createdBy,
            created_by_user_id: input.userId,
            ...scope,
            ...(input.expiresAt ? { expires_at: input.expiresAt } : {}),
        })
    if (error) throw new Error(error.message)
    return { key, keyId }
}

// Makes the key an OAuth consent issued lasting, once: of two exchanges of the same code, only the
// first finds it still pending.
export async function settlePendingApiKey(keyId: string): Promise<boolean> {
    const { data, error } = await createServiceRoleClient()
        .from('api_keys')
        .update<Database['public']['Tables']['api_keys']['Update']>({ expires_at: null })
        .eq('id', keyId)
        .not('expires_at', 'is', null)
        .gt('expires_at', new Date().toISOString())
        .is('revoked_at', null)
        .select('id')
    if (error) throw new Error(error.message)
    return (data ?? []).length > 0
}

// Conditional on the key still being unbound, so of two create_agent racing on one import key
// only the first is kept: false tells the loser to undo the coworker it just created.
export async function bindImportKey(keyId: string, agentId: string): Promise<boolean> {
    const { data, error } = await createServiceRoleClient()
        .from('api_keys')
        .update<Database['public']['Tables']['api_keys']['Update']>({ bound_agent_id: agentId })
        .eq('id', keyId)
        .eq('scope', 'agent_import')
        .is('bound_agent_id', null)
        .select('id')
    if (error) throw new Error(error.message)
    return (data ?? []).length > 0
}
