import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-secret-files-'))

const { randomBytes } = await import('node:crypto')
const { beforeEach, describe, expect, it } = await import('vitest')
const { mkdir, readFile, readdir, stat, writeFile } = await import('node:fs/promises')
const { agentDir, connectionDir, vaultItemDir } = await import('../config/paths.js')
const { readSecretFile, readSecretFileSync, writeSecretFile } = await import('./files.js')
const { resetKeyringForTests, setDataKeysForTests } = await import('./keyring.js')
const { listSecretFiles } = await import('./paths.js')
const { SealedSecretError, sealContent } = await import('./seal.js')

const key = { id: 'cccccccccccccccc', key: randomBytes(32) }

beforeEach(() => resetKeyringForTests())

describe('secret files', () => {
    it('read a file in clear, and null for a file that is not there', async () => {
        const path = resolve(process.env.RERUN_DATA_DIR!, 'plain.env')
        await writeFile(path, 'A=1')
        await expect(readSecretFile(path)).resolves.toBe('A=1')
        expect(readSecretFileSync(path)).toBe('A=1')
        await expect(readSecretFile(`${path}.missing`)).resolves.toBeNull()
        expect(readSecretFileSync(`${path}.missing`)).toBeNull()
    })

    it('open a sealed file with the key, and throw without it rather than read it empty', async () => {
        const path = resolve(process.env.RERUN_DATA_DIR!, 'token.json')
        await writeFile(path, sealContent('{"accessToken":"t"}', 'json', key))
        await expect(readSecretFile(path)).rejects.toBeInstanceOf(SealedSecretError)
        expect(() => readSecretFileSync(path)).toThrow(SealedSecretError)
        await setDataKeysForTests([key])
        await expect(readSecretFile(path)).resolves.toBe('{"accessToken":"t"}')
        expect(readSecretFileSync(path)).toBe('{"accessToken":"t"}')
    })

    it('write whole, for the engine uid only, and in clear in this release', async () => {
        await setDataKeysForTests([key])
        const dir = resolve(process.env.RERUN_DATA_DIR!, 'written')
        await mkdir(dir)
        const path = resolve(dir, '.env')
        await writeSecretFile(path, 'A=1')
        expect(await readFile(path, 'utf8')).toBe('A=1')
        expect((await stat(path)).mode & 0o777).toBe(0o600)
        expect(await readdir(dir)).toEqual(['.env'])
    })
})

describe('listSecretFiles', () => {
    it('lists the credentials the engine reads itself, and nothing another program reads', async () => {
        const conn = connectionDir('c1')
        const item = vaultItemDir('v1')
        const agent = agentDir('a1')
        await mkdir(resolve(conn, '.codex'), { recursive: true })
        await mkdir(resolve(item, 'tokens'), { recursive: true })
        await mkdir(resolve(agent, 'mcp'), { recursive: true })
        await mkdir(resolve(agent, 'browser-profile'), { recursive: true })
        for (const path of [
            resolve(conn, '.env'),
            resolve(conn, 'connection.json'),
            resolve(conn, '.codex', 'auth.json'),
            resolve(item, '.env'),
            resolve(item, 'item.json'),
            resolve(item, 'tokens', 'notion.json'),
            resolve(item, 'tokens', 'notion.json.abc.tmp'),
            resolve(agent, '.env'),
            resolve(agent, 'config.json'),
            resolve(agent, 'mcp', 'linear.json'),
            resolve(agent, 'browser-profile', 'Cookies.json'),
        ])
            await writeFile(path, 'x')
        expect(listSecretFiles()).toEqual(
            [resolve(agent, '.env'), resolve(agent, 'mcp', 'linear.json'), resolve(conn, '.env'), resolve(item, '.env'), resolve(item, 'tokens', 'notion.json')].sort(),
        )
    })
})
