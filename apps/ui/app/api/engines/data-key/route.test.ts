import { engineDataKeyringSchema } from '@rerun/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/api/_services/workspace-engine.service', () => ({ authenticateEngineToken: vi.fn() }))
vi.mock('@rerun/cloud/engines', () => ({ dataKeyCallerMatches: vi.fn() }))

const { authenticateEngineToken } = await import('@/app/api/_services/workspace-engine.service')
const { dataKeyCallerMatches } = await import('@rerun/cloud/engines')
const { GET } = await import('./route')

const ask = (token?: string) =>
    GET(new Request('https://app.example/api/engines/data-key', { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-real-ip': '203.0.113.9' } }))

describe('GET /api/engines/data-key', () => {
    beforeEach(() => {
        vi.stubEnv('ENGINE_DATA_SEAL_KEY', 'master-one')
        vi.mocked(authenticateEngineToken).mockImplementation(async token => (token === 'box-key' ? { workspaceId: 7, isSandbox: false } : null))
        vi.mocked(dataKeyCallerMatches).mockResolvedValue(true)
    })

    afterEach(() => vi.unstubAllEnvs())

    it('refuses a key of no machine, a box linked to no workspace included', async () => {
        for (const res of [await ask(), await ask('other')]) {
            expect(res.status).toBe(401)
            expect(res.headers.get('cache-control')).toBe('no-store')
        }
        expect(dataKeyCallerMatches).not.toHaveBeenCalled()
    })

    it('hands the keys of the workspace of the box, never cached', async () => {
        const res = await ask('box-key')
        expect(res.status).toBe(200)
        expect(res.headers.get('cache-control')).toBe('no-store')
        const body = engineDataKeyringSchema.parse(await res.json())
        expect(body.keys).toHaveLength(1)
        expect(body.callerMatches).toBe(true)
        expect(dataKeyCallerMatches).toHaveBeenCalledWith(7, '203.0.113.9')
    })

    it('still answers a caller from elsewhere than the box, and says so', async () => {
        vi.mocked(dataKeyCallerMatches).mockResolvedValue(false)
        const body = engineDataKeyringSchema.parse(await (await ask('box-key')).json())
        expect(body.keys).toHaveLength(1)
        expect(body.callerMatches).toBe(false)
    })

    it('hands an empty keyring while the hub has no master key', async () => {
        vi.stubEnv('ENGINE_DATA_SEAL_KEY', '')
        expect(await (await ask('box-key')).json()).toEqual({ keys: [], callerMatches: true })
    })
})
