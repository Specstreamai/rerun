import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-secrets-locked-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_HUB_BASE_URL = ''

const { randomBytes } = await import('node:crypto')
const { beforeAll, describe, expect, it } = await import('vitest')
const { readFile, writeFile } = await import('node:fs/promises')
const { connectionEnvPath, vaultItemEnvPath } = await import('../config/paths.js')
const { createServer } = await import('./server.js')
const { prepareDataDir } = await import('../datadir/ladder.js')
const { runDataDirChecks } = await import('../datadir/checks.js')
const { createConnection } = await import('../connections/store.js')
const { createVaultItem, forgetVaultCache } = await import('../vault/store.js')
const { forgetConnectionCache } = await import('../connections/registry.js')
const { onSecretsUnlocked, resetKeyringForTests, scanSealedFiles, setDataKeysForTests } = await import('../secrets/keyring.js')
const { sealContent } = await import('../secrets/seal.js')

const key = { id: '5555555555555555', key: randomBytes(32) }
const app = createServer()
let connectionId = ''
let agentId = ''

beforeAll(async () => {
    await prepareDataDir()
    connectionId = (await createConnection({ name: 'OpenAI', provider: 'openai', models: ['gpt-5'], extraModels: [], keys: {} })).id
    const itemId = (await createVaultItem({ kind: 'secret', name: 'Stripe', env: {}, agentIds: [], createdBy: null })).id
    const res = await app.request('/agents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config: { name: 'locked' } }) })
    agentId = ((await res.json()) as { id: string }).id
    await writeFile(connectionEnvPath(connectionId), sealContent('OPENAI_API_KEY=sk-secret', 'env', key))
    await writeFile(vaultItemEnvPath(itemId), sealContent('STRIPE_KEY=sk-live', 'env', key))
    resetKeyringForTests()
    forgetVaultCache()
    forgetConnectionCache()
    scanSealedFiles()
})

describe('an engine whose credentials are sealed and that holds no key', () => {
    it('stays up: /health answers 200 and says it is locked', async () => {
        const res = await app.request('/health')
        expect(res.status).toBe(200)
        expect(((await res.json()) as { secrets: unknown }).secrets).toEqual({ state: 'locked', sealedFiles: 2, callerMatches: null, reason: null })
    })

    it('answers 503 secrets_locked on every route that needs a credential', async () => {
        for (const path of ['/connections', '/vault', `/agents/${agentId}`]) {
            const res = await app.request(path)
            expect(res.status, path).toBe(503)
            expect(await res.json(), path).toMatchObject({ code: 'secrets_locked' })
        }
    })

    it('prepares its data-dir, and doctor passes, without writing over what it cannot open', async () => {
        const before = await readFile(connectionEnvPath(connectionId), 'utf8')
        await prepareDataDir()
        expect(await readFile(connectionEnvPath(connectionId), 'utf8')).toBe(before)
        const report = await runDataDirChecks()
        expect(report.checks.filter(check => !check.ok)).toEqual([])
        expect(report.checks.find(check => check.name === 'secrets')?.detail).toBe('locked, 2 sealed file(s)')
        expect(report.checks.find(check => check.name === 'vault')?.detail).toMatch(/sealed/)
    })

    it('opens once the key comes, runs what it held back, and serves the credentials', async () => {
        let ran = 0
        onSecretsUnlocked(() => {
            ran += 1
        })
        await setDataKeysForTests([key])
        expect(ran).toBe(1)
        const res = await app.request('/connections')
        expect(res.status).toBe(200)
        expect(((await res.json()) as { connections: Array<{ id: string; connected: boolean }> }).connections.find(connection => connection.id === connectionId)?.connected).toBe(true)
        expect((await app.request('/vault')).status).toBe(200)
        expect(((await (await app.request('/health')).json()) as { secrets: { state: string } }).secrets.state).toBe('ready')
    })

    it('fails doctor on a key that opens nothing sealed here', async () => {
        resetKeyringForTests()
        await setDataKeysForTests([{ id: '6666666666666666', key: randomBytes(32) }])
        const report = await runDataDirChecks()
        expect(report.checks.find(check => check.name === 'secrets')).toMatchObject({ ok: false })
    })
})
