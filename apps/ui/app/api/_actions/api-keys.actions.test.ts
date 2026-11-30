import { beforeEach, describe, expect, it, vi } from 'vitest'

import { hashApiKey } from '@/lib/mcp/api-keys'
import { fakeSupabase, writeMethodOf, type FakeSupabase, type SupabaseCall } from '@/test/supabase-fake'
import { sessionWithMembership } from '@/test/session-membership'
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))

const mocks = vi.hoisted(() => ({ getServerSession: vi.fn() }))

vi.mock('@/supabase/session/getServerSession', () => ({ getServerSession: mocks.getServerSession, getSessionWorkspace: mocks.getServerSession }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/lib/brand/workspace', async () => ({ workspaceBrand: async () => ({ ...(await import('@rerun/contracts')).RERUN_BRAND, name: 'Nordlys' }) }))
vi.mock('@/lib/app-origin', () => ({ appOriginOf: async () => 'https://app.rerun.build' }))
vi.mock('@/app/api/_auth/access', async importOriginal => ({ ...(await importOriginal<object>()), manageableSpaceIds: vi.fn(async () => 'all') }))

const { createServiceRoleClient } = await import('@/supabase/serviceRole')
const { createApiKeyAction, createImportKeyAction, listApiKeysAction, revokeApiKeyAction } = await import('./api-keys.actions')
const { manageableSpaceIds } = await import('@/app/api/_auth/access')

const WORKSPACE_ID = 7
const READ_ONLY = { type: 'read_only' } as const
const NOTHING = { coworkers: 'none', conversations: 'none', memory: 'none', databases: 'none', automations: 'none', vault: 'none' } as const

function database(resolve: (table: string, calls: readonly SupabaseCall[]) => { data?: unknown; count?: number } | undefined = () => undefined, role: 'admin' | 'member' = 'admin'): FakeSupabase {
    const db = fakeSupabase((table, calls) => (table === 'workspace_members' ? { data: { user_id: 'user-1', role } } : resolve(table, calls)))
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    return db
}

function signedIn(workspace: { subscription_status: string | null; is_sandbox: boolean; api_access?: boolean }) {
    mocks.getServerSession.mockImplementation(
        sessionWithMembership({
            user: { id: 'user-1', workspace_id: WORKSPACE_ID },
            workspace: { id: WORKSPACE_ID, name: 'Acme', api_access: true, ...workspace },
            session: { id: 'user-1', email: 'me@acme.test' },
            workspaceRefused: false,
        }),
    )
}

beforeEach(() => {
    vi.clearAllMocks()
    signedIn({ subscription_status: 'active', is_sandbox: false })
})

describe('createApiKeyAction', () => {
    it('refuses a member who is not an admin', async () => {
        const db = database(() => ({ count: 0 }), 'member')

        await expect(createApiKeyAction('CI', READ_ONLY)).resolves.toEqual({ ok: false, error: 'Only an admin can manage API keys', code: 'adminOnlyApiKeys' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('refuses a workspace whose subscription is over', async () => {
        signedIn({ subscription_status: 'canceled', is_sandbox: false })
        const db = database()

        const result = await createApiKeyAction('CI', READ_ONLY)

        expect(result.ok).toBe(false)
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('refuses a workspace whose tier leaves the API out, without asking it to subscribe', async () => {
        signedIn({ subscription_status: 'active', is_sandbox: false, api_access: false })
        const db = database()

        await expect(createApiKeyAction('CI', READ_ONLY)).resolves.toMatchObject({ ok: false, code: 'apiNotIncluded' })
        await expect(createImportKeyAction('openclaw')).resolves.toMatchObject({ ok: false, code: 'importNotIncluded' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('lets a workspace on trial create a key', async () => {
        signedIn({ subscription_status: 'trialing', is_sandbox: false })
        database(() => ({ count: 0 }))

        await expect(createApiKeyAction('CI', READ_ONLY)).resolves.toMatchObject({ ok: true })
    })

    it('lets a sandbox create a key without a subscription', async () => {
        signedIn({ subscription_status: null, is_sandbox: true })
        database(() => ({ count: 0 }))

        await expect(createApiKeyAction('CI', READ_ONLY)).resolves.toMatchObject({ ok: true })
    })

    it('names the brand on a key the team of the organization creates', async () => {
        const db = fakeSupabase((table, calls) => (table === 'workspace_members' ? { data: { user_id: 'user-1', role: 'admin', organization_staff: true } } : writeMethodOf(calls) ? undefined : { data: [{ id: 'box-1' }], count: 0 }))
        vi.mocked(createServiceRoleClient).mockReturnValue(db.client)

        await createApiKeyAction('CI', READ_ONLY)
        await createImportKeyAction('openclaw')

        expect(db.writes('api_keys').map(write => (write.payload as { created_by: string }).created_by)).toEqual(['Nordlys', 'Nordlys'])
    })

    it('refuses a twenty-first active key', async () => {
        const db = database((table, calls) => (table === 'api_keys' && !writeMethodOf(calls) ? { count: 20 } : undefined))

        await expect(createApiKeyAction('CI', READ_ONLY)).resolves.toEqual({ ok: false, error: 'This workspace already has 20 active keys. Revoke one to create another.', code: 'tooManyActiveKeys', params: { max: 20 } })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('counts only the unrevoked keys of this workspace', async () => {
        const db = database(() => ({ count: 3 }))

        await createApiKeyAction('CI', READ_ONLY)

        const count = db.chainsOn('api_keys').find(chain => !writeMethodOf(chain))!
        expect(count.filter(call => call.method !== 'from' && call.method !== 'select').map(call => [call.method, ...call.args])).toEqual([
            ['eq', 'workspace_id', WORKSPACE_ID],
            ['is', 'revoked_at', null],
            ['in', 'scope', ['account', 'read_only', 'custom']],
        ])
    })

    it('stores only the hash and the display prefix, and hands the raw key back once', async () => {
        const db = database(() => ({ count: 0 }))

        const result = await createApiKeyAction('  CI  ', READ_ONLY)
        if (!result.ok) throw new Error(result.error)

        const [write] = db.writes('api_keys')
        expect(write.payload).toEqual({ workspace_id: WORKSPACE_ID, name: 'CI', key_prefix: result.key.slice(0, 12), key_hash: hashApiKey(result.key), created_by: 'me@acme.test', created_by_user_id: 'user-1', scope: 'read_only', tool_access: null })
        expect(JSON.stringify(write.payload)).not.toContain(result.key)
    })

    it('writes the access chosen: full access as an account key, custom with its levels', async () => {
        const db = database(() => ({ count: 0 }))

        await createApiKeyAction('Laptop', { type: 'full' })
        await createApiKeyAction('Sales dashboard', { type: 'custom', levels: { ...NOTHING, databases: 'write', coworkers: 'read' } })

        expect(db.writes('api_keys').map(write => write.payload)).toMatchObject([
            { scope: 'account', tool_access: null },
            { scope: 'custom', tool_access: { ...NOTHING, databases: 'write', coworkers: 'read' } },
        ])
    })

    it('refuses a custom key that reaches nothing, or levels it does not know', async () => {
        const db = database(() => ({ count: 0 }))

        await expect(createApiKeyAction('Nothing', { type: 'custom', levels: NOTHING })).resolves.toMatchObject({ ok: false, code: 'keyNeedsAccess' })
        await expect(createApiKeyAction('Admin', { type: 'custom', levels: { ...NOTHING, databases: 'admin' } as never })).resolves.toMatchObject({ ok: false, code: 'keyNeedsAccess' })
        await expect(createApiKeyAction('Unknown', { type: 'owner' } as never)).resolves.toMatchObject({ ok: false, code: 'keyNeedsAccess' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('refuses an empty name and a name past sixty characters', async () => {
        database(() => ({ count: 0 }))

        await expect(createApiKeyAction('   ', READ_ONLY)).resolves.toMatchObject({ ok: false })
        await expect(createApiKeyAction('x'.repeat(61), READ_ONLY)).resolves.toEqual({ ok: false, error: 'Keep the name under 60 characters.', code: 'nameTooLongDot', params: { max: 60 } })
    })
})

describe('revokeApiKeyAction', () => {
    it('refuses a member who is not an admin', async () => {
        const db = database(() => ({ data: { workspace_id: WORKSPACE_ID } }), 'member')

        await expect(revokeApiKeyAction('key-1')).resolves.toEqual({ ok: false, error: 'Only an admin can manage API keys', code: 'adminOnlyApiKeys' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('answers Key not found for a key of another workspace and writes nothing', async () => {
        const db = database(table => (table === 'api_keys' ? { data: { workspace_id: 99 } } : undefined))

        await expect(revokeApiKeyAction('key-1')).resolves.toEqual({ ok: false, error: 'Key not found', code: 'keyNotFound' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('answers Key not found for a key that does not exist', async () => {
        const db = database()

        await expect(revokeApiKeyAction('key-1')).resolves.toEqual({ ok: false, error: 'Key not found', code: 'keyNotFound' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('stamps revoked_at on a key of the workspace', async () => {
        const db = database((table, calls) => (table === 'api_keys' && !writeMethodOf(calls) ? { data: { workspace_id: WORKSPACE_ID } } : undefined))

        await expect(revokeApiKeyAction('key-1')).resolves.toEqual({ ok: true })
        const [write] = db.writes('api_keys')
        expect(write.payload).toEqual({ revoked_at: expect.any(String) })
        expect(write.filters.map(call => call.args)).toEqual([['id', 'key-1']])
    })
})

describe('createImportKeyAction', () => {
    const spaces = (rows: { id: string }[]) => (table: string) => (table === 'spaces' ? { data: rows } : undefined)

    it('stores an import key that expires in a day, and puts it in the connector URL and the prompt', async () => {
        const db = database(spaces([{ id: 'box-1' }]), 'member')
        const before = Date.now()

        const result = await createImportKeyAction('openclaw')
        if (!result.ok) throw new Error(result.error)

        const [write] = db.writes('api_keys')
        const payload = write.payload as Record<string, unknown>
        expect(payload).toMatchObject({ workspace_id: WORKSPACE_ID, name: 'Import · OpenClaw', scope: 'agent_import', created_by_user_id: 'user-1' })
        const ttl = Date.parse(payload.expires_at as string) - before
        expect(ttl).toBeGreaterThan(23.9 * 3600_000)
        expect(ttl).toBeLessThanOrEqual(24 * 3600_000 + 1000)

        const key = result.connectorUrl.split('/').pop()!
        expect(result.connectorUrl).toBe(`https://app.rerun.build/api/mcp/account/${key}`)
        expect(payload.key_hash).toBe(hashApiKey(key))
        expect(JSON.stringify(payload)).not.toContain(key)
        expect(result.prompt).toContain(result.connectorUrl)
        expect(result.prompt).toContain('spaceId "box-1"')
    })

    it('lands in the Box asked for when the member manages it, otherwise in the first one they manage', async () => {
        database(spaces([{ id: 'box-1' }, { id: 'box-2' }]), 'member')
        vi.mocked(manageableSpaceIds).mockResolvedValueOnce(new Set(['box-2']))
        const managed = await createImportKeyAction('hermes', 'box-1')
        expect(managed.ok && managed.prompt).toContain('spaceId "box-2"')

        const asked = await createImportKeyAction('hermes', 'box-2')
        expect(asked.ok && asked.prompt).toContain('spaceId "box-2"')
    })

    it('refuses a member who manages no Box, and an unknown source', async () => {
        const db = database(spaces([{ id: 'box-1' }]), 'member')
        vi.mocked(manageableSpaceIds).mockResolvedValueOnce(new Set())

        await expect(createImportKeyAction('grok')).resolves.toEqual({ ok: false, error: 'You manage no Box in this workspace yet. Create one first.', code: 'noManagedBox' })
        await expect(createImportKeyAction('nope' as 'grok')).resolves.toEqual({ ok: false, error: 'Unknown source', code: 'unknownSource' })
        expect(db.writes('api_keys')).toHaveLength(0)
    })

    it('refuses a workspace whose subscription is over', async () => {
        signedIn({ subscription_status: 'canceled', is_sandbox: false })
        const db = database(spaces([{ id: 'box-1' }]))

        await expect(createImportKeyAction('openclaw')).resolves.toMatchObject({ ok: false })
        expect(db.writes('api_keys')).toHaveLength(0)
    })
})

describe('listApiKeysAction', () => {
    it('leaves out a key past its expiry', async () => {
        const past = new Date(Date.now() - 1000).toISOString()
        const future = new Date(Date.now() + 60_000).toISOString()
        database(table =>
            table === 'api_keys'
                ? {
                      data: [
                          { id: 'a', name: 'Live', key_prefix: 'rk_a', created_by: null, last_used_at: null, created_at: past, expires_at: null },
                          { id: 'b', name: 'Import · Grok', key_prefix: 'rk_b', created_by: null, last_used_at: null, created_at: past, expires_at: future },
                          { id: 'c', name: 'Import · OpenClaw', key_prefix: 'rk_c', created_by: null, last_used_at: null, created_at: past, expires_at: past },
                      ],
                  }
                : undefined,
        )

        const result = await listApiKeysAction()
        if (!result.ok) throw new Error(result.error)
        expect(result.keys.map(key => key.id)).toEqual(['a', 'b'])
    })

    it('tells each key its type', async () => {
        const at = new Date().toISOString()
        const row = (id: string, scope: string) => ({ id, name: id, key_prefix: `rk_${id}`, created_by: null, last_used_at: null, created_at: at, expires_at: null, scope })
        database(table => (table === 'api_keys' ? { data: [row('a', 'account'), row('b', 'read_only'), row('c', 'custom'), row('d', 'agent_import')] } : undefined))

        const result = await listApiKeysAction()
        if (!result.ok) throw new Error(result.error)
        expect(result.keys.map(key => key.type)).toEqual(['full', 'read_only', 'custom', 'import'])
    })
})
