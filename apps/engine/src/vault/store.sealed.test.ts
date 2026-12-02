import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-vault-sealed-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_HUB_BASE_URL = ''

const { randomBytes } = await import('node:crypto')
const { beforeAll, beforeEach, describe, expect, it } = await import('vitest')
const { readFile, writeFile } = await import('node:fs/promises')
const { vaultItemEnvPath, vaultTokenPath } = await import('../config/paths.js')
const { migrate } = await import('../db/migrate.js')
const { createVaultItem, forgetVaultCache, getVaultItem, listVaultItemsSync, updateVaultItemEnv } = await import('./store.js')
const { copyVaultTokens, loadVaultToken, saveVaultToken } = await import('./tokens.js')
const { resetKeyringForTests, setDataKeysForTests } = await import('../secrets/keyring.js')
const { SealedSecretError, sealContent } = await import('../secrets/seal.js')

const key = { id: '3333333333333333', key: randomBytes(32) }
const token = { accessToken: 'notion-token', obtainedAt: 1 }
let id = ''

beforeAll(async () => {
    await migrate()
    id = (await createVaultItem({ kind: 'secret', name: 'Stripe', env: {}, agentIds: [], createdBy: null })).id
    await saveVaultToken(id, 'notion', token)
    await writeFile(vaultItemEnvPath(id), sealContent('STRIPE_KEY=sk-live', 'env', key))
    await writeFile(vaultTokenPath(id, 'notion'), sealContent(JSON.stringify(token), 'json', key))
})

beforeEach(() => {
    resetKeyringForTests()
    forgetVaultCache()
})

describe('a Vault whose secrets are sealed', () => {
    it('is closed as a whole without the key, never listed without the sealed item', async () => {
        expect(() => listVaultItemsSync()).toThrow(SealedSecretError)
        await expect(getVaultItem(id)).rejects.toBeInstanceOf(SealedSecretError)
        await expect(loadVaultToken(id, 'notion')).rejects.toBeInstanceOf(SealedSecretError)
    })

    it('keeps its files byte for byte when written to without the key', async () => {
        const env = await readFile(vaultItemEnvPath(id), 'utf8')
        await expect(updateVaultItemEnv(id, { set: { OTHER: '1' }, remove: [] })).rejects.toBeInstanceOf(SealedSecretError)
        await expect(copyVaultTokens(id, { notion: 'notion2' })).rejects.toBeInstanceOf(SealedSecretError)
        expect(await readFile(vaultItemEnvPath(id), 'utf8')).toBe(env)
    })

    it('opens with the key, synchronously as a run reads it', async () => {
        await setDataKeysForTests([key])
        expect(listVaultItemsSync().find(item => item.id === id)?.env).toEqual({ STRIPE_KEY: 'sk-live' })
        await expect(loadVaultToken(id, 'notion')).resolves.toEqual(token)
        await copyVaultTokens(id, { notion: 'notion2' })
        await expect(loadVaultToken(id, 'notion2')).resolves.toEqual(token)
        expect((await updateVaultItemEnv(id, { set: { OTHER: '1' }, remove: [] })).env).toEqual({ STRIPE_KEY: 'sk-live', OTHER: '1' })
    })
})
