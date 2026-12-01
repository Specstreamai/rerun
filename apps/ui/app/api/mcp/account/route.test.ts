import { beforeEach, describe, expect, it, vi } from 'vitest'

import { dispatchAccountTool } from '@/app/api/_services/mcp-account.service'
import { executeDb, getAgent } from '@/lib/engine/client'
import { hashApiKey } from '@/lib/mcp/api-keys'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, type FakeSupabase, type SupabaseCall } from '@/test/supabase-fake'

import { POST as POST_KEY_IN_URL } from './[key]/route'
import { POST } from './route'

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/lib/engine/client')
vi.mock('@/app/api/_services/mcp-account.service', async importOriginal => {
    const actual = await importOriginal<typeof import('@/app/api/_services/mcp-account.service')>()
    return { ...actual, dispatchAccountTool: vi.fn(actual.dispatchAccountTool) }
})
vi.mock('@/app/api/_services/workspace-engine.service', () => ({
    findWorkspaceEngine: vi.fn(),
    getConnectionForAgent: vi.fn(),
    getWorkspaceConnection: vi.fn().mockResolvedValue({ baseUrl: 'https://engine.test', apiKey: 'engine-key' }),
}))
vi.mock('@/app/api/_services/agent.service', () => ({ changeAgentHandle: vi.fn(), createAgent: vi.fn(), deleteAgent: vi.fn(), moveAgentToBox: vi.fn(), renameAgent: vi.fn() }))
vi.mock('@/app/api/_services/agent-setup.service', () => ({ installServiceSlugs: vi.fn() }))
vi.mock('@/app/api/_services/services.service', () => ({ listCatalogServices: vi.fn(), listInstalledServices: vi.fn(), searchCatalogServices: vi.fn(), uninstallService: vi.fn() }))
vi.mock('@/app/api/_services/mcp-vault.service', () => ({ dispatchVaultTool: vi.fn() }))

const WORKSPACE_ID = 7
const FOREIGN_WORKSPACE_ID = 99
const LIVE_KEY = 'rk_live-key'
const REVOKED_KEY = 'rk_revoked-key'
const MEMBER_KEY = 'rk_member-key'
const ORPHAN_KEY = 'rk_orphan-key'
const READ_ONLY_KEY = 'rk_read-only-key'
const CUSTOM_KEY = 'rk_custom-key'
const MEMBER_ID = 'user-member'
const GONE_ID = 'user-gone'

type KeyRow = { id: string; workspace_id: number; revoked_at: string | null; created_by_user_id: string | null; scope: string; tool_access?: unknown }

const API_KEYS: Record<string, KeyRow> = {
    [hashApiKey(LIVE_KEY)]: { id: 'key-1', workspace_id: WORKSPACE_ID, revoked_at: null, created_by_user_id: null, scope: 'account' },
    [hashApiKey(REVOKED_KEY)]: { id: 'key-2', workspace_id: WORKSPACE_ID, revoked_at: '2026-09-01T00:00:00Z', created_by_user_id: null, scope: 'account' },
    [hashApiKey(MEMBER_KEY)]: { id: 'key-3', workspace_id: WORKSPACE_ID, revoked_at: null, created_by_user_id: MEMBER_ID, scope: 'account' },
    [hashApiKey(ORPHAN_KEY)]: { id: 'key-4', workspace_id: WORKSPACE_ID, revoked_at: null, created_by_user_id: GONE_ID, scope: 'account' },
    [hashApiKey(READ_ONLY_KEY)]: { id: 'key-5', workspace_id: WORKSPACE_ID, revoked_at: null, created_by_user_id: null, scope: 'read_only' },
    [hashApiKey(CUSTOM_KEY)]: { id: 'key-6', workspace_id: WORKSPACE_ID, revoked_at: null, created_by_user_id: null, scope: 'custom', tool_access: { databases: 'write', coworkers: 'read' } },
}

const MEMBERS: Record<string, { role: 'admin' | 'member'; box_scope: 'all' | 'assigned' }> = {
    [`${MEMBER_ID}:${WORKSPACE_ID}`]: { role: 'member', box_scope: 'assigned' },
}

const AGENTS: Record<string, { workspace_id: number }> = {
    'agent-foreign': { workspace_id: FOREIGN_WORKSPACE_ID },
}

const SPACES: Record<string, { workspace_id: number }> = {
    'box-foreign': { workspace_id: FOREIGN_WORKSPACE_ID },
}

function eqValue(calls: readonly SupabaseCall[], column: string): unknown {
    return calls.find(call => call.method === 'eq' && call.args[0] === column)?.args[1]
}

function resolveRow(table: string, calls: readonly SupabaseCall[]) {
    if (table === 'api_keys') return { data: API_KEYS[eqValue(calls, 'key_hash') as string] ?? null }
    if (table === 'agents') {
        const row = AGENTS[eqValue(calls, 'id') as string]
        return { data: row ? { ...row, engine_agent_id: 'engine-agent', template_id: null, disabled_at: null, disabled_reason: null, workspaces: { subscription_status: 'active', is_sandbox: false } } : null }
    }
    if (table === 'spaces') return { data: SPACES[eqValue(calls, 'id') as string] ?? null }
    if (table === 'workspace_members') return { data: MEMBERS[`${eqValue(calls, 'user_id')}:${eqValue(calls, 'workspace_id')}`] ?? null }
    if (table === 'workspaces') return { data: { subscription_status: 'active', is_sandbox: false } }
    return undefined
}

function mcpRequest(token: string | null, body: unknown) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', host: 'rerun.test' }
    if (token !== null) headers.authorization = `Bearer ${token}`
    return new Request('https://rerun.test/api/mcp/account', { method: 'POST', headers, body: JSON.stringify(body) })
}

function toolCall(name: string, args: Record<string, unknown>) {
    return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
}

async function callTool(name: string, args: Record<string, unknown>) {
    const response = await POST(mcpRequest(LIVE_KEY, toolCall(name, args)))
    return (await response.json()) as { result: { isError?: boolean; content: { text: string }[] } }
}

describe('POST /api/mcp/account', () => {
    let db: FakeSupabase

    beforeEach(() => {
        vi.clearAllMocks()
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        db = fakeSupabase(resolveRow)
        vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    })

    it('refuses a request without a key', async () => {
        const response = await POST(mcpRequest(null, toolCall('list_agents', {})))

        expect(response.status).toBe(401)
    })

    // Claude and the ChatGPT app take a URL and nothing else: the 401 is where they learn to sign in.
    it('points a request without a key to the OAuth metadata of the server', async () => {
        const response = await POST(mcpRequest(null, toolCall('list_agents', {})))

        expect(response.status).toBe(401)
        expect(response.headers.get('www-authenticate')).toBe('Bearer resource_metadata="https://rerun.test/.well-known/oauth-protected-resource/api/mcp/account"')
    })

    it('keeps the key-in-the-URL door out of the OAuth sign-in', async () => {
        const response = await POST_KEY_IN_URL(mcpRequest(null, toolCall('list_agents', {})), { params: Promise.resolve({ key: LIVE_KEY }) })

        expect(response.status).toBe(401)
        expect(response.headers.get('www-authenticate')).toBeNull()
    })

    it('refuses an sk_ key without looking it up', async () => {
        const response = await POST(mcpRequest('sk_live_whatever', toolCall('list_agents', {})))

        expect(response.status).toBe(401)
        expect(db.calls).toHaveLength(0)
    })

    it('refuses a key it does not know', async () => {
        const response = await POST(mcpRequest('rk_unknown', toolCall('list_agents', {})))

        expect(response.status).toBe(401)
    })

    it('refuses a revoked key', async () => {
        const response = await POST(mcpRequest(REVOKED_KEY, toolCall('list_agents', {})))

        expect(response.status).toBe(401)
        expect(eqValue(db.chainsOn('api_keys')[0], 'key_hash')).toBe(hashApiKey(REVOKED_KEY))
        expect(db.writes('api_keys')).toEqual([])
    })

    it('acts as the workspace for a key without a recorded creator', async () => {
        await POST(mcpRequest(LIVE_KEY, toolCall('list_agents', {})))

        expect(dispatchAccountTool).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: WORKSPACE_ID }, 'list_agents', {}, { actorUserId: null })
    })

    it('acts with the access of the member who created the key', async () => {
        await POST(mcpRequest(MEMBER_KEY, toolCall('list_agents', {})))

        expect(dispatchAccountTool).toHaveBeenCalledWith({ kind: 'user', userId: MEMBER_ID, workspaceId: WORKSPACE_ID, role: 'member', boxScope: 'assigned' }, 'list_agents', {}, { actorUserId: MEMBER_ID })
    })

    it('refuses a key whose creator has left the workspace, without running the tool', async () => {
        const response = await POST(mcpRequest(ORPHAN_KEY, toolCall('list_agents', {})))

        expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'The member who created this key has left the workspace' } })
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('scopes a call to the workspace of the key, not one named in the arguments', async () => {
        const response = await POST(mcpRequest(LIVE_KEY, toolCall('list_agents', { workspaceId: FOREIGN_WORKSPACE_ID })))

        expect(response.status).toBe(200)
        expect(eqValue(db.chainsOn('agents')[0], 'workspace_id')).toBe(WORKSPACE_ID)
    })

    it('answers get_agent on an agent of another workspace with a tool error', async () => {
        const { result } = await callTool('get_agent', { agentId: 'agent-foreign' })

        expect(result.isError).toBe(true)
        expect(JSON.parse(result.content[0].text)).toEqual({ error: 'Coworker not found' })
        expect(getAgent).not.toHaveBeenCalled()
    })

    it('answers db_execute on an agent of another workspace with a tool error', async () => {
        const { result } = await callTool('db_execute', { agentId: 'agent-foreign', sql: 'DELETE FROM notes' })

        expect(result.isError).toBe(true)
        expect(JSON.parse(result.content[0].text)).toEqual({ error: 'Coworker not found' })
        expect(executeDb).not.toHaveBeenCalled()
    })

    it('answers space_db_execute on a Box of another workspace with a tool error', async () => {
        const { result } = await callTool('space_db_execute', { spaceId: 'box-foreign', sql: 'DROP TABLE leads' })

        expect(result.isError).toBe(true)
        expect(JSON.parse(result.content[0].text)).toEqual({ error: 'Box not found' })
        expect(executeDb).not.toHaveBeenCalled()
    })

    it('lists only the tools that read to a read only key', async () => {
        const response = await POST(mcpRequest(READ_ONLY_KEY, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))
        const names = ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)

        expect(names).toContain('list_agents')
        expect(names).toContain('db_query')
        expect(names).not.toContain('delete_agent')
        expect(names).not.toContain('space_db_execute')
        expect(names).not.toContain('delete_vault_entry')
        expect(names).not.toContain('upsert_trigger')
    })

    it('refuses a change to a read only key with a JSON-RPC error, without running the tool', async () => {
        const response = await POST(mcpRequest(READ_ONLY_KEY, toolCall('delete_agent', { agentId: 'agent-1' })))

        expect(await response.json()).toEqual({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32002, message: 'This key is read only: "delete_agent" makes a change. Ask an admin for a key with Write on Coworkers.' },
        })
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('lets a custom key write where it may, and refuses a group it has no access to', async () => {
        await POST(mcpRequest(CUSTOM_KEY, toolCall('db_execute', { agentId: 'agent-foreign', sql: 'DELETE FROM notes' })))
        expect(dispatchAccountTool).toHaveBeenCalledWith(expect.anything(), 'db_execute', expect.anything(), expect.anything())

        vi.mocked(dispatchAccountTool).mockClear()
        const refused = await POST(mcpRequest(CUSTOM_KEY, toolCall('list_vault', {})))
        expect(((await refused.json()) as { error: { code: number; message: string } }).error).toEqual({ code: -32002, message: 'This key has no access to Vault and apps, so "list_vault" is refused.' })
        expect(dispatchAccountTool).not.toHaveBeenCalled()
    })

    it('hands a key that may not change automations its triggers without their URL', async () => {
        vi.mocked(dispatchAccountTool).mockResolvedValueOnce({ triggers: [{ slug: 'inbound', url: 'https://rerun.test/api/hooks/secret' }] })
        const response = await POST(mcpRequest(READ_ONLY_KEY, toolCall('list_triggers', { agentId: 'agent-1' })))

        const { result } = (await response.json()) as { result: { structuredContent: unknown } }
        expect(result.structuredContent).toEqual({ triggers: [{ slug: 'inbound', url: null }] })
    })

    it('hands a key that may not change coworkers its share links without their URL', async () => {
        vi.mocked(dispatchAccountTool).mockResolvedValueOnce({ shares: [{ shareId: 'share-1', url: 'https://rerun.test/s/secret', include: { memories: true, database: true, files: true } }], activeCount: 1 })
        const response = await POST(mcpRequest(CUSTOM_KEY, toolCall('list_agent_shares', {})))

        const { result } = (await response.json()) as { result: { structuredContent: { shares: { url: unknown }[] } } }
        expect(result.structuredContent.shares[0].url).toBeNull()
    })

    it('answers space_db_execute on a Box that does not exist with the same tool error', async () => {
        const { result } = await callTool('space_db_execute', { spaceId: 'box-missing', sql: 'DROP TABLE leads' })

        expect(result.isError).toBe(true)
        expect(JSON.parse(result.content[0].text)).toEqual({ error: 'Box not found' })
        expect(executeDb).not.toHaveBeenCalled()
    })
})
