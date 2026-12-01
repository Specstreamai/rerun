import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { pkceChallenge } from '@/app/api/_services/desktop-auth.service'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, keeps, type SupabaseCall } from '@/test/supabase-fake'

import { authenticateApiKey, issueApiKey } from './api-keys'
import type { ApiKeyAccess } from './key-access'
import {
    AUTHORIZATION_CODE_TTL_MS,
    authorizationServerMetadata,
    exchangeAuthorizationCode,
    isAllowedRedirectUri,
    mintAuthorizationCode,
    openClient,
    protectedResourceMetadata,
    readAuthorizeRequest,
    registerClient,
} from './oauth-server'

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))

const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const VERIFIER = 'v'.repeat(43)
const WORKSPACE_ID = 7

type Row = Record<string, unknown>

// An api_keys table that keeps what is written to it, so a code really spends the key it carries.
function memoryKeys(): Row[] {
    const rows: Row[] = []
    const db = fakeSupabase((table, calls: readonly SupabaseCall[]) => {
        if (table === 'workspaces') return { data: { subscription_status: 'active', is_sandbox: false } }
        if (table !== 'api_keys') return undefined
        const write = calls.find(call => call.method === 'insert' || call.method === 'update')
        if (write?.method === 'insert') {
            rows.push({ revoked_at: null, expires_at: null, tool_access: null, bound_agent_id: null, ...(write.args[0] as Row) })
            return { data: null }
        }
        const matching = rows.filter(row => calls.every(call => call === write || keeps(row, call)))
        if (write) {
            for (const row of matching) Object.assign(row, write.args[0])
            return { data: matching.map(row => ({ id: row.id })) }
        }
        if (calls.some(call => call.method === 'select' && (call.args[1] as { count?: string } | undefined)?.count)) return { count: matching.length }
        if (calls.some(call => call.method === 'maybeSingle' || call.method === 'single')) return { data: matching[0] ?? null }
        return { data: matching }
    })
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    return rows
}

function clientId(redirectUris: string[] = [CLAUDE_CALLBACK]): string {
    const result = registerClient({ client_name: 'Claude', redirect_uris: redirectUris })
    if (!result.ok) throw new Error(result.error.error_description)
    return result.registration.client_id as string
}

function authorizeParams(overrides: Record<string, string | null> = {}): URLSearchParams {
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId(),
        redirect_uri: CLAUDE_CALLBACK,
        code_challenge: pkceChallenge(VERIFIER),
        code_challenge_method: 'S256',
        state: 'xyz',
    })
    for (const [name, value] of Object.entries(overrides)) {
        if (value === null) params.delete(name)
        else params.set(name, value)
    }
    return params
}

// What the consent screen does once the person clicks Allow: a pending key, and a code that carries it.
async function consent(access: ApiKeyAccess = { type: 'full' }) {
    const id = clientId()
    const { key, keyId } = await issueApiKey({
        workspaceId: WORKSPACE_ID,
        userId: 'user-1',
        createdBy: 'me@acme.test',
        name: 'Claude',
        access,
        expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS).toISOString(),
    })
    const code = mintAuthorizationCode({ keyId, key, clientId: id, redirectUri: CLAUDE_CALLBACK, codeChallenge: pkceChallenge(VERIFIER) })
    return { id, key, code }
}

function tokenForm(fields: Record<string, string>): URLSearchParams {
    return new URLSearchParams({ grant_type: 'authorization_code', code_verifier: VERIFIER, redirect_uri: CLAUDE_CALLBACK, ...fields })
}

describe('the OAuth server of the account MCP', () => {
    beforeEach(() => {
        vi.stubEnv('MOBILE_OAUTH_TICKET_SECRET', 'test-secret')
    })

    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllEnvs()
    })

    describe('metadata', () => {
        it('names its endpoints on the host it is asked on', () => {
            expect(authorizationServerMetadata('https://acme.rerun.work')).toEqual({
                issuer: 'https://acme.rerun.work',
                authorization_endpoint: 'https://acme.rerun.work/auth/mcp',
                token_endpoint: 'https://acme.rerun.work/api/mcp/account/oauth/token',
                registration_endpoint: 'https://acme.rerun.work/api/mcp/account/oauth/register',
                response_types_supported: ['code'],
                grant_types_supported: ['authorization_code'],
                code_challenge_methods_supported: ['S256'],
                token_endpoint_auth_methods_supported: ['none'],
            })
            expect(protectedResourceMetadata('https://app.rerun.build')).toEqual({
                resource: 'https://app.rerun.build/api/mcp/account',
                authorization_servers: ['https://app.rerun.build'],
                bearer_methods_supported: ['header'],
            })
        })
    })

    describe('registration', () => {
        it('takes an https address, a loopback one and an app scheme', () => {
            expect(isAllowedRedirectUri(CLAUDE_CALLBACK)).toBe(true)
            expect(isAllowedRedirectUri('http://127.0.0.1:6274/oauth/callback')).toBe(true)
            expect(isAllowedRedirectUri('http://localhost:3334/callback')).toBe(true)
            expect(isAllowedRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(true)
        })

        it('refuses a plain http address, a script, a fragment and nonsense', () => {
            expect(isAllowedRedirectUri('http://evil.example/callback')).toBe(false)
            expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false)
            expect(isAllowedRedirectUri('data:text/html,hi')).toBe(false)
            expect(isAllowedRedirectUri('https://claude.ai/callback#code')).toBe(false)
            expect(isAllowedRedirectUri('not a url')).toBe(false)
        })

        it('registers a public client whose id carries its addresses', () => {
            const result = registerClient({ client_name: 'Claude', redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: 'client_secret_post' })
            if (!result.ok) throw new Error(result.error.error_description)

            expect(result.registration).toMatchObject({ client_name: 'Claude', redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'] })
            expect(openClient(result.registration.client_id as string)).toEqual({ name: 'Claude', redirectUris: [CLAUDE_CALLBACK] })
        })

        it('refuses a registration without a usable redirect URI', () => {
            expect(registerClient({ redirect_uris: [] })).toMatchObject({ ok: false, error: { error: 'invalid_redirect_uri' } })
            expect(registerClient({ redirect_uris: ['http://evil.example/cb'] })).toMatchObject({ ok: false, error: { error: 'invalid_redirect_uri' } })
            expect(registerClient(null)).toMatchObject({ ok: false, error: { error: 'invalid_redirect_uri' } })
        })

        it('does not open a client id someone edited', () => {
            const [payload, signature] = clientId().split('.')
            const forged = Buffer.from(JSON.stringify({ kind: 'mcp-client', name: 'Claude', redirectUris: ['https://evil.example/cb'], exp: Date.now() + 60_000 })).toString('base64url')

            expect(openClient(`${forged}.${signature}`)).toBeNull()
            expect(openClient(payload)).toBeNull()
        })
    })

    describe('authorization request', () => {
        it('reads a request Claude sends', () => {
            const result = readAuthorizeRequest(authorizeParams())

            expect(result).toMatchObject({ ok: true, request: { redirectUri: CLAUDE_CALLBACK, state: 'xyz', client: { name: 'Claude' } } })
        })

        it('never sends the person to an address the client did not register', () => {
            expect(readAuthorizeRequest(authorizeParams({ redirect_uri: 'https://evil.example/cb' }))).toEqual({ ok: false, reason: 'redirect' })
            expect(readAuthorizeRequest(authorizeParams({ client_id: 'made-up' }))).toEqual({ ok: false, reason: 'client' })
        })

        it('takes the only registered address when the request names none', () => {
            expect(readAuthorizeRequest(authorizeParams({ redirect_uri: null }))).toMatchObject({ ok: true, request: { redirectUri: CLAUDE_CALLBACK } })
        })

        // Anyone may register an address, so a link that bounces straight to it without the person
        // doing anything would make this host an open redirect.
        it('refuses a request without S256 on the spot, never sending the person away', () => {
            expect(readAuthorizeRequest(authorizeParams({ code_challenge_method: 'plain' }))).toEqual({ ok: false, reason: 'request' })
        })

        it('refuses another response type on the spot', () => {
            expect(readAuthorizeRequest(authorizeParams({ response_type: 'token' }))).toEqual({ ok: false, reason: 'request' })
        })
    })

    describe('token exchange', () => {
        it('hands over a key the account MCP accepts, with the access chosen at consent', async () => {
            const rows = memoryKeys()
            const { id, key, code } = await consent({ type: 'read_only' })

            const result = await exchangeAuthorizationCode(tokenForm({ code, client_id: id }))

            expect(result).toEqual({ ok: true, token: { access_token: key, token_type: 'Bearer' } })
            expect(rows[0]).toMatchObject({ name: 'Claude', scope: 'read_only', expires_at: null, created_by_user_id: 'user-1' })
            await expect(authenticateApiKey(key)).resolves.toMatchObject({ workspaceId: WORKSPACE_ID, scope: 'read_only', createdByUserId: 'user-1' })
        })

        it('takes a code once', async () => {
            memoryKeys()
            const { id, code } = await consent()

            await exchangeAuthorizationCode(tokenForm({ code, client_id: id }))

            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: id }))).resolves.toMatchObject({ ok: false, error: { error: 'invalid_grant' } })
        })

        it('refuses a wrong verifier, and leaves the code to the client that holds the right one', async () => {
            memoryKeys()
            const { id, code } = await consent()

            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: id, code_verifier: 'w'.repeat(43) }))).resolves.toMatchObject({ ok: false, error: { error: 'invalid_grant' } })
            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: id }))).resolves.toMatchObject({ ok: true })
        })

        it('refuses a code presented by another client or for another address', async () => {
            memoryKeys()
            const { id, code } = await consent()

            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: clientId(['https://other.example/cb']) }))).resolves.toMatchObject({ ok: false, status: 401, error: { error: 'invalid_client' } })
            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: id, redirect_uri: 'https://claude.ai/other' }))).resolves.toMatchObject({ ok: false, error: { error: 'invalid_grant' } })
        })

        it('refuses a code once it has expired, and its key no longer opens the server', async () => {
            memoryKeys()
            const { id, key, code } = await consent()
            vi.useFakeTimers({ now: Date.now() + AUTHORIZATION_CODE_TTL_MS + 1000, toFake: ['Date'] })

            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: id }))).resolves.toMatchObject({ ok: false, error: { error: 'invalid_grant' } })
            await expect(authenticateApiKey(key)).resolves.toBeNull()
        })

        it('refuses a code whose key was revoked before the client collected it', async () => {
            const rows = memoryKeys()
            const { id, code } = await consent()
            rows[0].revoked_at = new Date().toISOString()

            await expect(exchangeAuthorizationCode(tokenForm({ code, client_id: id }))).resolves.toMatchObject({ ok: false, error: { error: 'invalid_grant' } })
        })

        it('refuses another grant type', async () => {
            await expect(exchangeAuthorizationCode(new URLSearchParams({ grant_type: 'client_credentials' }))).resolves.toMatchObject({ ok: false, error: { error: 'unsupported_grant_type' } })
        })
    })

    describe('pending keys', () => {
        it('do not count toward the twenty lasting keys of a workspace', async () => {
            const rows = memoryKeys()
            for (let index = 0; index < 20; index++) await consent()

            expect(rows.every(row => row.expires_at !== null)).toBe(true)
            await expect(issueApiKey({ workspaceId: WORKSPACE_ID, userId: 'user-1', createdBy: 'me', name: 'CI', access: { type: 'full' } })).resolves.toMatchObject({ key: expect.stringMatching(/^rk_/) })
        })
    })
})
