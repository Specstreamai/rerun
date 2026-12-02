import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-dup-sealed-'))

const { randomBytes } = await import('node:crypto')
const { beforeAll, beforeEach, describe, expect, it } = await import('vitest')
const { existsSync } = await import('node:fs')
const { mkdir, readFile, writeFile } = await import('node:fs/promises')
const { agentConfigSchema } = await import('./types.js')
const { duplicateAgent } = await import('./duplicate.js')
const { readAgentEnv } = await import('./env.js')
const { migrate } = await import('../db/migrate.js')
const { agentDir, agentsDir } = await import('../config/paths.js')
const { loadToken } = await import('../tools/mcp-auth.js')
const { resetKeyringForTests, setDataKeysForTests } = await import('../secrets/keyring.js')
const { SealedSecretError, sealContent } = await import('../secrets/seal.js')

const SOURCE = 'sealedsource'
const key = { id: '1111111111111111', key: randomBytes(32) }

beforeAll(async () => {
    await migrate()
    const root = agentDir(SOURCE)
    await mkdir(resolve(root, 'mcp'), { recursive: true })
    await writeFile(resolve(root, 'config.json'), JSON.stringify(agentConfigSchema.parse({ name: 'source', displayName: 'Source' })))
    await writeFile(resolve(root, 'SOUL.md'), 'You are the source.')
    await writeFile(resolve(root, '.env'), sealContent('FAL_KEY=fal-secret\nOTHER=2', 'env', key))
    await writeFile(resolve(root, 'mcp/linear.json'), sealContent(JSON.stringify({ accessToken: 'linear-token', obtainedAt: 1 }), 'json', key))
})

beforeEach(() => resetKeyringForTests())

describe('duplicating a coworker whose keys are sealed', () => {
    it('refuses without the key, and leaves no copy behind', async () => {
        const before = await readFile(resolve(agentDir(SOURCE), '.env'), 'utf8')
        await expect(duplicateAgent(SOURCE, { name: 'copy-locked' })).rejects.toBeInstanceOf(SealedSecretError)
        expect(await readFile(resolve(agentDir(SOURCE), '.env'), 'utf8')).toBe(before)
        const { readdir } = await import('node:fs/promises')
        expect((await readdir(agentsDir())).filter(name => name !== SOURCE && !name.startsWith('.'))).toEqual([])
    })

    it('copies the same variables and tokens that still open, with the key', async () => {
        await setDataKeysForTests([key])
        const result = await duplicateAgent(SOURCE, { name: 'copy-open' })
        expect(await readAgentEnv(result.id)).toEqual({ FAL_KEY: 'fal-secret', OTHER: '2' })
        expect(await loadToken(result.id, 'linear')).toEqual({ accessToken: 'linear-token', obtainedAt: 1 })
        expect(existsSync(resolve(agentDir(result.id), '.env'))).toBe(true)
    })
})
