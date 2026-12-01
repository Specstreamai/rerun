import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { pkceChallenge } from '@/app/api/_services/desktop-auth.service'
import { registerClient } from '@/lib/mcp/oauth-server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, writeMethodOf, type FakeSupabase, type SupabaseCall } from '@/test/supabase-fake'

const mocks = vi.hoisted(() => ({ readSettledUser: vi.fn() }))

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/supabase/server', () => ({ createClient: vi.fn(async () => ({})) }))
vi.mock('@/lib/auth/two-step/gate', () => ({ readSettledUser: mocks.readSettledUser }))
vi.mock('@/lib/brand/workspace', async () => ({ workspaceBrand: async () => (await import('@rerun/contracts')).RERUN_BRAND }))
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))

const { approveMcpAuthorization } = await import('./actions')

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const WORKSPACE_ID = 7

type Workspace = { subscription_status: string | null; is_sandbox: boolean; organization_id: string | null }

function database(role: 'admin' | 'member' | null, workspace: Workspace = { subscription_status: 'active', is_sandbox: false, organization_id: null }): FakeSupabase {
    const db = fakeSupabase((table: string, calls: readonly SupabaseCall[]) => {
        if (table === 'workspace_members') return { data: role ? { role, organization_staff: false } : null }
        if (table === 'workspaces') return { data: { id: WORKSPACE_ID, ...workspace } }
        if (table === 'api_keys' && !writeMethodOf(calls)) return { count: 0 }
        return undefined
    })
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    return db
}

function authorization() {
    const registered = registerClient({ client_name: 'Claude', redirect_uris: [CALLBACK] })
    if (!registered.ok) throw new Error('registration refused')
    return { clientId: registered.registration.client_id as string, redirectUri: CALLBACK, state: 'xyz', codeChallenge: pkceChallenge('v'.repeat(43)) }
}

describe('approveMcpAuthorization', () => {
    beforeEach(() => {
        vi.stubEnv('MOBILE_OAUTH_TICKET_SECRET', 'test-secret')
        mocks.readSettledUser.mockResolvedValue({ id: 'user-1', email: 'me@acme.test', is_anonymous: false })
    })

    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('issues a pending key named after the client and sends the code back with the state', async () => {
        const db = database('admin')

        const result = await approveMcpAuthorization(authorization(), WORKSPACE_ID, { type: 'full' })
        if (!result.ok) throw new Error(result.error)

        const back = new URL(result.redirectTo)
        expect(`${back.origin}${back.pathname}`).toBe(CALLBACK)
        expect(back.searchParams.get('code')).toBeTruthy()
        expect(back.searchParams.get('state')).toBe('xyz')
        const [write] = db.writes('api_keys')
        expect(write.payload).toMatchObject({ workspace_id: WORKSPACE_ID, name: 'Claude', scope: 'account', created_by_user_id: 'user-1', created_by: 'me@acme.test' })
        expect(Date.parse((write.payload as { expires_at: string }).expires_at)).toBeGreaterThan(Date.now())
    })

    it('refuses a member who is not an admin of the workspace', async () => {
        const db = database('member')

        await expect(approveMcpAuthorization(authorization(), WORKSPACE_ID, { type: 'full' })).resolves.toMatchObject({ ok: false, code: 'adminOnlyApiKeys' })
        expect(db.writes('api_keys')).toEqual([])
    })

    it('refuses a workspace someone is not a member of', async () => {
        const db = database(null)

        await expect(approveMcpAuthorization(authorization(), WORKSPACE_ID, { type: 'full' })).resolves.toMatchObject({ ok: false, code: 'adminOnlyApiKeys' })
        expect(db.writes('api_keys')).toEqual([])
    })

    it('refuses a workspace whose plan has no API access', async () => {
        const db = database('admin', { subscription_status: 'canceled', is_sandbox: false, organization_id: null })

        await expect(approveMcpAuthorization(authorization(), WORKSPACE_ID, { type: 'full' })).resolves.toMatchObject({ ok: false, code: 'apiNeedsSubscription' })
        expect(db.writes('api_keys')).toEqual([])
    })

    it('refuses an address the client did not register, and a visitor who is signed out', async () => {
        database('admin')

        await expect(approveMcpAuthorization({ ...authorization(), redirectUri: 'https://evil.example/cb' }, WORKSPACE_ID, { type: 'full' })).resolves.toMatchObject({ ok: false, code: 'mcpAuthorizationInvalid' })
        mocks.readSettledUser.mockResolvedValue(null)
        await expect(approveMcpAuthorization(authorization(), WORKSPACE_ID, { type: 'full' })).resolves.toMatchObject({ ok: false, code: 'notAuthenticated' })
    })
})
