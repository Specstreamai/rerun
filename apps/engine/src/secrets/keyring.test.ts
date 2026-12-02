import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-keyring-'))
process.env.RERUN_API_KEY = 'box-key'
process.env.RERUN_HUB_BASE_URL = 'https://hub.example'

const { randomBytes } = await import('node:crypto')
const { afterEach, beforeEach, describe, expect, it, vi } = await import('vitest')
const { mkdir, rm, writeFile } = await import('node:fs/promises')
const { agentDir, agentsDir } = await import('../config/paths.js')
const { setEnv } = await import('../config/env.js')
const keyring = await import('./keyring.js')
const { SealedSecretError, sealContent } = await import('./seal.js')

const raw = randomBytes(32)
const key = { id: 'dddddddddddddddd', key: raw }
const answer = (status: number, body?: unknown) => new Response(body === undefined ? 'nope' : JSON.stringify(body), { status })
const ring = { keys: [{ id: key.id, key: raw.toString('base64') }], callerMatches: true }

async function sealOne(id = key.id): Promise<void> {
    await mkdir(agentDir('a1'), { recursive: true })
    await writeFile(resolve(agentDir('a1'), '.env'), sealContent('A=1', 'env', { id, key: raw }))
}

beforeEach(async () => {
    keyring.resetKeyringForTests()
    await rm(agentsDir(), { recursive: true, force: true })
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    setEnv({ RERUN_API_KEY: 'box-key', RERUN_HUB_BASE_URL: 'https://hub.example' })
})

describe('the keyring', () => {
    it('is plain with nothing sealed and no key', () => {
        expect(keyring.secretsState()).toBe('plain')
        expect(() => keyring.assertSecretsOpen()).not.toThrow()
        expect(keyring.secretsHealth()).toEqual({ state: 'plain', sealedFiles: 0, callerMatches: null, reason: null })
    })

    it('is locked with a sealed file and no key, and refuses every secret', async () => {
        await sealOne()
        keyring.scanSealedFiles()
        expect(keyring.secretsState()).toBe('locked')
        expect(() => keyring.assertSecretsOpen()).toThrow(SealedSecretError)
    })

    it('takes the key of the hub, opens, and runs once what the boot held back', async () => {
        await sealOne()
        keyring.scanSealedFiles()
        const held = vi.fn()
        keyring.onSecretsUnlocked(held)
        keyring.onSecretsUnlocked(() => {
            throw new Error('one failing step does not stop the others')
        })
        const fetch = vi.fn(async () => answer(200, ring))
        vi.stubGlobal('fetch', fetch)
        await expect(keyring.fetchDataKeys(1000)).resolves.toBe(true)
        expect(fetch).toHaveBeenCalledWith('https://hub.example/api/engines/data-key', expect.objectContaining({ headers: { Authorization: 'Bearer box-key' } }))
        expect(keyring.secretsHealth()).toEqual({ state: 'ready', sealedFiles: 1, callerMatches: true, reason: null })
        expect(held).toHaveBeenCalledTimes(1)
        await keyring.setDataKeysForTests([key])
        expect(held).toHaveBeenCalledTimes(1)
    })

    it('stays plain, and says why, on every answer that hands no key', async () => {
        const cases: Array<[Response | Error, string]> = [
            [answer(200, { keys: [], callerMatches: false }), 'no-key'],
            [answer(401), 'unlinked'],
            [answer(403), 'refused'],
            [answer(404), 'no-key'],
            [answer(502), 'unreachable'],
            [answer(200, { nonsense: true }), 'unreachable'],
            [new Error('timeout'), 'unreachable'],
        ]
        for (const [result, reason] of cases) {
            vi.stubGlobal('fetch', vi.fn(async () => (result instanceof Error ? Promise.reject(result) : result)))
            await expect(keyring.fetchDataKeys(1000)).resolves.toBe(false)
            expect(keyring.secretsHealth()).toMatchObject({ state: 'plain', reason })
        }
        expect(keyring.secretsHealth().callerMatches).toBe(false)
    })

    it('asks nothing without a hub', async () => {
        setEnv({ RERUN_HUB_BASE_URL: '' })
        const fetch = vi.fn()
        vi.stubGlobal('fetch', fetch)
        await expect(keyring.fetchDataKeys(1000)).resolves.toBe(false)
        expect(fetch).not.toHaveBeenCalled()
        expect(keyring.secretsHealth().reason).toBe('no-hub')
    })

    it('stays locked with a key that does not open what is sealed', async () => {
        await sealOne('eeeeeeeeeeeeeeee')
        vi.stubGlobal('fetch', vi.fn(async () => answer(200, ring)))
        await keyring.fetchDataKeys(1000)
        expect(keyring.secretsHealth()).toMatchObject({ state: 'locked', reason: 'unknown-key' })
    })

    it('asks again until the hub hands the key, then stops', async () => {
        vi.useFakeTimers()
        await sealOne()
        keyring.scanSealedFiles()
        const fetch = vi.fn().mockResolvedValueOnce(answer(401)).mockResolvedValueOnce(answer(200, ring))
        vi.stubGlobal('fetch', fetch)
        const stop = keyring.keepAskingForDataKeys()
        await vi.advanceTimersByTimeAsync(5_000)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(keyring.secretsState()).toBe('locked')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(keyring.secretsState()).toBe('ready')
        await vi.advanceTimersByTimeAsync(120_000)
        expect(fetch).toHaveBeenCalledTimes(2)
        stop()
    })

    it('asks a plain engine every minute, until stopped', async () => {
        vi.useFakeTimers()
        const fetch = vi.fn(async () => answer(401))
        vi.stubGlobal('fetch', fetch)
        const stop = keyring.keepAskingForDataKeys()
        await vi.advanceTimersByTimeAsync(59_000)
        expect(fetch).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fetch).toHaveBeenCalledTimes(1)
        stop()
        await vi.advanceTimersByTimeAsync(300_000)
        expect(fetch).toHaveBeenCalledTimes(1)
    })
})
