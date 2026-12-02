import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-mcp-auth-sealed-'))

const { randomBytes } = await import('node:crypto')
const { beforeAll, beforeEach, describe, expect, it } = await import('vitest')
const { mkdir, readFile, writeFile } = await import('node:fs/promises')
const { mcpDir, mcpPendingPath, mcpTokenPath } = await import('../config/paths.js')
const { loadPending, loadToken, saveToken } = await import('./mcp-auth.js')
const { resetKeyringForTests, setDataKeysForTests } = await import('../secrets/keyring.js')
const { SealedSecretError, sealContent } = await import('../secrets/seal.js')

const key = { id: '4444444444444444', key: randomBytes(32) }
const token = { accessToken: 'a', refreshToken: 'r', obtainedAt: 1 }

beforeAll(async () => {
    await mkdir(mcpDir('agent1'), { recursive: true })
    await writeFile(mcpTokenPath('agent1', 'linear'), sealContent(JSON.stringify(token), 'json', key))
    await writeFile(mcpPendingPath('agent1', 'linear'), sealContent(JSON.stringify({ deviceCode: 'd' }), 'json', key))
    await writeFile(mcpTokenPath('agent1', 'broken'), '{not json')
})

beforeEach(() => resetKeyringForTests())

describe('the OAuth tokens of a coworker', () => {
    it('are never read as missing while sealed without the key', async () => {
        await expect(loadToken('agent1', 'linear')).rejects.toBeInstanceOf(SealedSecretError)
        await expect(loadPending('agent1', 'linear')).rejects.toBeInstanceOf(SealedSecretError)
    })

    it('still read a damaged file in clear as a sign-in to make again, and a missing one as none', async () => {
        await setDataKeysForTests([key])
        await expect(loadToken('agent1', 'broken')).resolves.toBeNull()
        await expect(loadToken('agent1', 'absent')).resolves.toBeNull()
        await expect(loadToken('agent1', '../x')).resolves.toBeNull()
    })

    it('open with the key, and are written back readable', async () => {
        await setDataKeysForTests([key])
        await expect(loadToken('agent1', 'linear')).resolves.toEqual(token)
        await expect(loadPending('agent1', 'linear')).resolves.toEqual({ deviceCode: 'd' })
        await saveToken('agent1', 'linear', { ...token, accessToken: 'b' })
        expect(JSON.parse(await readFile(mcpTokenPath('agent1', 'linear'), 'utf8'))).toMatchObject({ accessToken: 'b' })
    })
})
