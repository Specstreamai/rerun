import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeSupabase, writeMethodOf, type FakeSupabase } from '@/test/supabase-fake'
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))

const { createServiceRoleClient } = await import('@/supabase/serviceRole')
const { authenticateApiKey, bindImportKey, generateApiKey, hashApiKey } = await import('./api-keys')
const { forgetStamps } = await import('@/lib/server/stamp-memory')

const LIVE = { keyId: 'k1', workspaceId: 5, createdByUserId: 'u1', scope: 'account', boundAgentId: null, toolAccess: null }

let db: FakeSupabase
let keyRow: unknown
let workspaceRow: unknown

beforeEach(() => {
    keyRow = { id: 'k1', workspace_id: 5, revoked_at: null, created_by_user_id: 'u1', expires_at: null, scope: 'account', bound_agent_id: null }
    workspaceRow = { subscription_status: 'active', is_sandbox: false, api_access: true }
    db = fakeSupabase((table, calls) => {
        if (writeMethodOf(calls)) return undefined
        if (table === 'api_keys') return { data: keyRow }
        if (table === 'workspaces') return { data: workspaceRow }
        return undefined
    })
    vi.mocked(createServiceRoleClient).mockReset().mockReturnValue(db.client)
    forgetStamps()
})

describe('authenticateApiKey', () => {
    it('answers the workspace of a live key, and the member it acts for', async () => {
        const key = generateApiKey()
        await expect(authenticateApiKey(key)).resolves.toEqual(LIVE)
    })

    it('looks the key up by its hash, never by the raw key', async () => {
        const key = generateApiKey()
        await authenticateApiKey(key)
        const lookup = db.chainsOn('api_keys')[0]
        const filters = lookup.filter(call => call.method === 'eq').map(call => call.args)
        expect(filters).toEqual([['key_hash', hashApiKey(key)]])
        expect(JSON.stringify(lookup)).not.toContain(key)
    })

    it('refuses a token without the rk_ prefix without touching the database', async () => {
        await expect(authenticateApiKey('sk_live_whatever')).resolves.toBeNull()
        await expect(authenticateApiKey('')).resolves.toBeNull()
        expect(db.calls).toHaveLength(0)
    })

    it('refuses a revoked key', async () => {
        keyRow = { id: 'k1', workspace_id: 5, revoked_at: '2026-09-01T00:00:00Z' }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
        expect(db.writes('api_keys')).toEqual([])
    })

    it('refuses an unknown key', async () => {
        keyRow = null
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
    })

    it('marks the key as used on its own row', async () => {
        await authenticateApiKey(generateApiKey())
        const [write] = db.writes('api_keys')
        expect(write.method).toBe('update')
        expect(write.payload).toEqual({ last_used_at: expect.any(String) })
        expect(write.filters.map(call => call.args)).toEqual([['id', 'k1']])
    })

    it('marks a key used again and again only once every five minutes', async () => {
        await authenticateApiKey(generateApiKey())
        await authenticateApiKey(generateApiKey())
        expect(db.writes('api_keys')).toHaveLength(1)
    })

    it('stamps the activity of a sandbox, at most once an hour', async () => {
        workspaceRow = { subscription_status: 'active', is_sandbox: true, api_access: true }
        await authenticateApiKey(generateApiKey())
        await authenticateApiKey(generateApiKey())
        await Promise.resolve()
        const writes = db.writes('workspaces')
        expect(writes).toHaveLength(1)
        expect(writes[0].payload).toEqual({ last_active_at: expect.any(String) })
        expect(writes[0].filters.map(call => call.args)).toEqual([['id', 5], ['is_sandbox', true], [expect.stringMatching(/^last_active_at\.is\.null,last_active_at\.lt\./)]])
    })

    it('stamps no activity for a workspace that is not a sandbox', async () => {
        await authenticateApiKey(generateApiKey())
        await Promise.resolve()
        expect(db.writes('workspaces')).toEqual([])
    })

    it('still authenticates when the last_used_at update fails', async () => {
        const rejectingUpdate = { eq: () => Promise.reject(new Error('write failed')) }
        const client = {
            from: (table: string) => {
                const builder = db.client.from(table as 'api_keys')
                return new Proxy(builder, { get: (target, prop) => (prop === 'update' && table === 'api_keys' ? () => rejectingUpdate : Reflect.get(target, prop)) })
            },
        }
        vi.mocked(createServiceRoleClient).mockReturnValue(client as unknown as typeof db.client)
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual(LIVE)
    })

    it('refuses a key once the workspace plan is cancelled', async () => {
        workspaceRow = { subscription_status: 'canceled', is_sandbox: false, api_access: true }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
        const lookup = db.chainsOn('workspaces')[0]
        expect(lookup.filter(call => call.method === 'eq').map(call => call.args)).toEqual([['id', 5]])
        expect(db.writes('api_keys')).toEqual([])
    })

    it('accepts a key on a workspace still in its trial', async () => {
        workspaceRow = { subscription_status: 'trialing', is_sandbox: false, api_access: true }
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual(LIVE)
    })

    it('refuses a key whose workspace is gone', async () => {
        workspaceRow = null
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
    })

    it('keeps accepting the key of a sandbox, whatever its plan says', async () => {
        workspaceRow = { subscription_status: 'canceled', is_sandbox: true, api_access: true }
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual(LIVE)
    })

    it('refuses every key of a workspace whose tier leaves the API out, import keys included', async () => {
        workspaceRow = { subscription_status: 'active', is_sandbox: false, api_access: false }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
        keyRow = { ...(keyRow as object), scope: 'agent_import', bound_agent_id: 'agent-1' }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
        expect(db.writes('api_keys')).toEqual([])
    })

    it('refuses a key past its expiry, and keeps one that has time left', async () => {
        keyRow = { ...(keyRow as object), expires_at: new Date(Date.now() - 1000).toISOString() }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
        expect(db.writes('api_keys')).toEqual([])

        keyRow = { ...(keyRow as object), expires_at: new Date(Date.now() + 60_000).toISOString() }
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual(LIVE)
    })

    it('answers the scope of an import key and the coworker it is bound to', async () => {
        keyRow = { ...(keyRow as object), scope: 'agent_import', bound_agent_id: 'agent-1' }
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual({ ...LIVE, scope: 'agent_import', boundAgentId: 'agent-1' })
    })

    it('answers a read only key, and a custom key with the level of each tool group', async () => {
        keyRow = { ...(keyRow as object), scope: 'read_only' }
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual({ ...LIVE, scope: 'read_only' })

        keyRow = { ...(keyRow as object), scope: 'custom', tool_access: { databases: 'write', coworkers: 'read' } }
        await expect(authenticateApiKey(generateApiKey())).resolves.toEqual({
            ...LIVE,
            scope: 'custom',
            toolAccess: { coworkers: 'read', conversations: 'none', memory: 'none', databases: 'write', automations: 'none', vault: 'none' },
        })
    })

    it('never lets an unknown scope or an unreadable custom key act with full rights', async () => {
        keyRow = { ...(keyRow as object), scope: 'admin' }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()

        keyRow = { ...(keyRow as object), scope: 'custom', tool_access: null }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()

        keyRow = { ...(keyRow as object), scope: 'custom', tool_access: { databases: 'admin' } }
        await expect(authenticateApiKey(generateApiKey())).resolves.toBeNull()
    })
})

describe('bindImportKey', () => {
    it('binds only an unbound import key, and says whether it won', async () => {
        db = fakeSupabase(table => (table === 'api_keys' ? { data: [{ id: 'k1' }] } : undefined))
        vi.mocked(createServiceRoleClient).mockReturnValue(db.client)

        await expect(bindImportKey('k1', 'agent-1')).resolves.toBe(true)
        const [write] = db.writes('api_keys')
        expect(write.payload).toEqual({ bound_agent_id: 'agent-1' })
        expect(write.filters.filter(call => call.method !== 'select').map(call => [call.method, ...call.args])).toEqual([
            ['eq', 'id', 'k1'],
            ['eq', 'scope', 'agent_import'],
            ['is', 'bound_agent_id', null],
        ])
    })

    it('loses to a key another call already bound', async () => {
        db = fakeSupabase(table => (table === 'api_keys' ? { data: [] } : undefined))
        vi.mocked(createServiceRoleClient).mockReturnValue(db.client)

        await expect(bindImportKey('k1', 'agent-2')).resolves.toBe(false)
    })
})
