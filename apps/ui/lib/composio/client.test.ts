import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ComposioApiError, getAuthConfigScopes, getConnectedAccount, googleAccountEmail, uploadComposioFile } from './client'

describe('uploadComposioFile', () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 media kit')

    beforeEach(() => {
        vi.stubEnv('COMPOSIO_API_KEY', 'composio-key')
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        vi.unstubAllGlobals()
    })

    it('asks Composio where to put the file, puts it there and returns its key', async () => {
        const fetchMock = vi.fn(async (url: string) => (url.endsWith('/files/upload/request') ? Response.json({ key: 'project/files/kit.pdf', new_presigned_url: 'https://bucket.test/kit.pdf?sig=1' }) : new Response(null, { status: 200 })))
        vi.stubGlobal('fetch', fetchMock)

        const key = await uploadComposioFile('GMAIL_SEND_EMAIL', 'gmail', { name: 'kit.pdf', mimetype: 'application/pdf', bytes })

        expect(key).toBe('project/files/kit.pdf')
        const [requestUrl, requestInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
        expect(requestUrl).toBe('https://backend.composio.dev/api/v3.1/files/upload/request')
        expect(JSON.parse(requestInit.body as string)).toEqual({
            filename: 'kit.pdf',
            mimetype: 'application/pdf',
            md5: createHash('md5').update(bytes).digest('hex'),
            tool_slug: 'GMAIL_SEND_EMAIL',
            toolkit_slug: 'gmail',
        })
        const [putUrl, putInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
        expect(putUrl).toBe('https://bucket.test/kit.pdf?sig=1')
        expect(putInit).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'application/pdf' } })
        expect(putInit).not.toHaveProperty('headers.x-api-key')
    })

    it('fails when the bucket refuses the file', async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/files/upload/request') ? Response.json({ key: 'k', new_presigned_url: 'https://bucket.test/k' }) : new Response('denied', { status: 403 }))))

        await expect(uploadComposioFile('GMAIL_SEND_EMAIL', 'gmail', { name: 'kit.pdf', mimetype: 'application/pdf', bytes })).rejects.toBeInstanceOf(ComposioApiError)
    })
})

describe('what Composio says an account was granted', () => {
    beforeEach(() => {
        vi.stubEnv('COMPOSIO_API_KEY', 'composio-key')
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        vi.unstubAllGlobals()
    })

    it('reads the scopes Google granted off the account state', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'ca_1', user_id: 'u', status: 'ACTIVE', auth_config: { id: 'ac_1' }, toolkit: { slug: 'googleslides' }, state: { val: { scope: 'https://www.googleapis.com/auth/userinfo.email openid' } } })))

        const account = await getConnectedAccount('ca_1')

        expect(account.grantedScopes).toEqual(['https://www.googleapis.com/auth/userinfo.email', 'openid'])
    })

    it('leaves the grant unknown when Composio does not report it', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'ca_1', user_id: 'u', status: 'ACTIVE', auth_config: { id: 'ac_1' }, toolkit: { slug: 'gmail' }, state: { val: {} } })))

        expect(await getConnectedAccount('ca_1')).not.toHaveProperty('grantedScopes')
    })

    it('reads the scopes an auth config asks for once, then serves them from the cache', async () => {
        const fetchMock = vi.fn(async () => Response.json({ id: 'ac_cached', credentials: { scopes: ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/presentations'] } }))
        vi.stubGlobal('fetch', fetchMock)

        expect(await getAuthConfigScopes('ac_cached')).toEqual(['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/presentations'])
        expect(await getAuthConfigScopes('ac_cached')).toEqual(['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/presentations'])
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(fetchMock.mock.calls[0]).toEqual(['https://backend.composio.dev/api/v3.1/auth_configs/ac_cached', expect.anything()])
    })
})

describe('googleAccountEmail', () => {
    beforeEach(() => {
        vi.stubEnv('COMPOSIO_API_KEY', 'composio-key')
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        vi.unstubAllGlobals()
    })

    it("asks Google, through Composio's proxy, which account the connection signed in to", async () => {
        const fetchMock = vi.fn(async () => Response.json({ data: { email: 'mgandhi@example.com', verified_email: true, scope: 'https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/userinfo.email' }, status: 200, headers: {} }))
        vi.stubGlobal('fetch', fetchMock)

        expect(await googleAccountEmail('ca_tasks')).toBe('mgandhi@example.com')
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
        expect(url).toBe('https://backend.composio.dev/api/v3.1/tools/execute/proxy')
        expect(JSON.parse(String(init.body))).toEqual({ connected_account_id: 'ca_tasks', endpoint: 'https://www.googleapis.com/oauth2/v1/tokeninfo', method: 'GET' })
    })

    it('says nothing when Google does not tell who the account is', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { scope: 'https://www.googleapis.com/auth/tasks', expires_in: 3599 }, status: 200, headers: {} })))

        expect(await googleAccountEmail('ca_tasks')).toBeUndefined()
    })

    it('fails like every other Composio call when the account is unknown', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: 'Connected account not found' } }, { status: 404 })))

        await expect(googleAccountEmail('ca_gone')).rejects.toBeInstanceOf(ComposioApiError)
    })
})
