import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-conn-sealed-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_HUB_BASE_URL = ''

const { randomBytes } = await import('node:crypto')
const { beforeAll, beforeEach, describe, expect, it } = await import('vitest')
const { readFile, writeFile } = await import('node:fs/promises')
const { connectionEnvPath } = await import('../config/paths.js')
const { createConnection, updateConnectionKeys } = await import('./store.js')
const { findConnection, getConnection, listConnections, unloadConnection } = await import('./registry.js')
const { readConnectionConfig } = await import('./loader.js')
const { switchOnModels } = await import('./migrate.js')
const { resetKeyringForTests, setDataKeysForTests } = await import('../secrets/keyring.js')
const { SealedSecretError, sealContent } = await import('../secrets/seal.js')

const key = { id: '2222222222222222', key: randomBytes(32) }
let id = ''

beforeAll(async () => {
    id = (await createConnection({ name: 'Anthropic', provider: 'anthropic', models: ['claude-sonnet-4-5'], extraModels: [], keys: {} })).id
    await writeFile(connectionEnvPath(id), sealContent('ANTHROPIC_API_KEY=sk-ant-secret', 'env', key))
})

beforeEach(() => {
    resetKeyringForTests()
    unloadConnection(id)
})

describe('a connection whose keys are sealed', () => {
    it('is never left out without its key: a run never moves to another connection on its own', async () => {
        await expect(getConnection(id)).rejects.toBeInstanceOf(SealedSecretError)
        await expect(findConnection(id)).rejects.toBeInstanceOf(SealedSecretError)
        await expect(listConnections()).rejects.toBeInstanceOf(SealedSecretError)
    })

    it('keeps its file byte for byte when its keys are changed without the key', async () => {
        const before = await readFile(connectionEnvPath(id), 'utf8')
        await expect(updateConnectionKeys(id, { set: { ANTHROPIC_API_KEY: 'new' }, remove: [] })).rejects.toBeInstanceOf(SealedSecretError)
        expect(await readFile(connectionEnvPath(id), 'utf8')).toBe(before)
    })

    it('still says what it is, and switches models on, without its key', async () => {
        await expect(readConnectionConfig(id)).resolves.toMatchObject({ provider: 'anthropic' })
        await switchOnModels({ anthropic: ['claude-opus-4-8'] })
        await expect(readConnectionConfig(id)).resolves.toMatchObject({ models: ['claude-sonnet-4-5'] })
    })

    it('opens with the key', async () => {
        await setDataKeysForTests([key])
        expect((await getConnection(id)).env).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-secret' })
        expect(await updateConnectionKeys(id, { set: { EXTRA: '1' }, remove: [] })).toEqual(['ANTHROPIC_API_KEY', 'EXTRA'])
        expect((await getConnection(id)).env).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-secret', EXTRA: '1' })
    })
})
