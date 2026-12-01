import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET as authorizationServer } from '@/app/.well-known/oauth-authorization-server/route'
import { GET as resourceAtPath } from '@/app/.well-known/oauth-protected-resource/api/mcp/account/route'
import { GET as resourceAtRoot } from '@/app/.well-known/oauth-protected-resource/route'

import { OPTIONS as registerPreflight, POST as register } from './register/route'
import { POST as token } from './token/route'

function get(host: string): Request {
    return new Request(`https://${host}/.well-known/oauth-authorization-server`, { headers: { host } })
}

describe('the OAuth routes of the account MCP', () => {
    beforeEach(() => {
        vi.stubEnv('MOBILE_OAUTH_TICKET_SECRET', 'test-secret')
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
    })

    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('names the host the client asked on as the issuer, an organization address included', async () => {
        const metadata = await (await authorizationServer(get('acme.example.com'))).json()

        expect(metadata).toMatchObject({ issuer: 'https://acme.example.com', registration_endpoint: 'https://acme.example.com/api/mcp/account/oauth/register' })
    })

    it('answers the protected resource at the root and under the path of the server', async () => {
        const atPath = await (await resourceAtPath(get('app.rerun.build'))).json()
        const atRoot = await (await resourceAtRoot(get('app.rerun.build'))).json()

        expect(atPath).toEqual(atRoot)
        expect(atPath).toMatchObject({ resource: 'https://app.rerun.build/api/mcp/account', authorization_servers: ['https://app.rerun.build'] })
    })

    it('lets a browser client read the metadata and register', async () => {
        const response = await authorizationServer(get('app.rerun.build'))

        expect(response.headers.get('access-control-allow-origin')).toBe('*')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(registerPreflight().status).toBe(204)
    })

    it('registers a client with 201 and refuses a bad redirect URI with 400', async () => {
        const post = (body: unknown) => register(new Request('https://app.rerun.build/api/mcp/account/oauth/register', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))

        const created = await post({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })
        expect(created.status).toBe(201)
        expect(await created.json()).toMatchObject({ client_id: expect.any(String), token_endpoint_auth_method: 'none' })

        const refused = await post({ redirect_uris: ['http://evil.example/cb'] })
        expect(refused.status).toBe(400)
        expect(await refused.json()).toMatchObject({ error: 'invalid_redirect_uri' })
    })

    it('says sign-in is unavailable when the server has no ticket secret', async () => {
        vi.stubEnv('MOBILE_OAUTH_TICKET_SECRET', '')

        const response = await register(new Request('https://app.rerun.build/api/mcp/account/oauth/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://claude.ai/cb'] }) }))

        expect(response.status).toBe(503)
        expect(await response.json()).toMatchObject({ error: 'temporarily_unavailable' })
    })

    it('reads a form-encoded or JSON token request and answers an OAuth error', async () => {
        const form = await token(new Request('https://app.rerun.build/api/mcp/account/oauth/token', { method: 'POST', body: 'grant_type=authorization_code&code=nope&client_id=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } }))
        const json = await token(new Request('https://app.rerun.build/api/mcp/account/oauth/token', { method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token' }), headers: { 'content-type': 'application/json' } }))

        expect(form.status).toBe(400)
        expect(await form.json()).toMatchObject({ error: 'invalid_grant' })
        expect(await json.json()).toMatchObject({ error: 'unsupported_grant_type' })
    })
})
