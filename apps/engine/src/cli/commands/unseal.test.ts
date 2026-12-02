import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-unseal-'))
process.env.RERUN_API_KEY = 'box-key'
process.env.RERUN_HUB_BASE_URL = 'https://hub.example'
process.env.RERUN_PORT = '39871'

const { randomBytes } = await import('node:crypto')
const { afterEach, beforeEach, describe, expect, it, vi } = await import('vitest')
const { createServer } = await import('node:http')
const { mkdir, readFile, rm, writeFile } = await import('node:fs/promises')
const { existsSync } = await import('node:fs')
const { agentDir, agentsDir, mcpTokenPath } = await import('../../config/paths.js')
const { resetKeyringForTests } = await import('../../secrets/keyring.js')
const { sealContent } = await import('../../secrets/seal.js')
const { unsealCommand } = await import('./unseal.js')

const raw = randomBytes(32)
const key = { id: '7777777777777777', key: raw }
const foreign = { id: '8888888888888888', key: randomBytes(32) }
const envPath = () => resolve(agentDir('a1'), '.env')

let out = ''
let err = ''

function hubHands(keys: Array<{ id: string; key: Buffer }>) {
    hubAnswers(async () => new Response(JSON.stringify({ keys: keys.map(k => ({ id: k.id, key: k.key.toString('base64') })), callerMatches: true }), { status: 200 }))
}

function hubAnswers(answer: () => Promise<Response>) {
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
            if (url.startsWith('http://127.0.0.1')) throw new Error('connection refused')
            return answer()
        }),
    )
}

async function expectNothingGivenUp(why: RegExp) {
    await unsealCommand(['--forget'])
    expect((await readFile(envPath(), 'utf8')).startsWith('RERUN_SEALED_V1=')).toBe(true)
    expect(existsSync(mcpTokenPath('a1', 'linear'))).toBe(true)
    expect(existsSync(mcpTokenPath('a1', 'notion'))).toBe(true)
    expect(out).toMatch(/0 file\(s\) put back in clear\./)
    expect(err).toMatch(why)
    expect(err).not.toMatch(/--forget/)
    expect(process.exitCode).toBe(1)
}

beforeEach(async () => {
    resetKeyringForTests()
    process.exitCode = undefined
    out = ''
    err = ''
    vi.spyOn(process.stdout, 'write').mockImplementation(chunk => ((out += String(chunk)), true))
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => ((err += String(chunk)), true))
    await rm(agentsDir(), { recursive: true, force: true })
    await mkdir(resolve(agentDir('a1'), 'mcp'), { recursive: true })
    await writeFile(envPath(), `${sealContent('A=1', 'env', key)}B=clear\n`)
    await writeFile(mcpTokenPath('a1', 'linear'), sealContent('{"accessToken":"t"}', 'json', key))
    await writeFile(mcpTokenPath('a1', 'notion'), sealContent('{"accessToken":"n"}', 'json', foreign))
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    process.exitCode = undefined
})

describe('rerun unseal', () => {
    it('refuses while the engine answers beside it', async () => {
        const server = createServer((_req, res) => res.end('{}')).listen(39871)
        await new Promise(resolve => server.once('listening', resolve))
        try {
            await unsealCommand([])
        } finally {
            server.close()
        }
        expect(process.exitCode).toBe(1)
        expect(err).toMatch(/stop it first/)
        expect((await readFile(envPath(), 'utf8')).startsWith('RERUN_SEALED_V1=')).toBe(true)
    })

    it('puts back in clear what its key opens, and names what none opens', async () => {
        hubHands([key])
        await unsealCommand([])
        expect(await readFile(envPath(), 'utf8')).toBe('A=1\nB=clear')
        expect(await readFile(mcpTokenPath('a1', 'linear'), 'utf8')).toBe('{"accessToken":"t"}')
        expect((await readFile(mcpTokenPath('a1', 'notion'), 'utf8')).startsWith('rerun-sealed:v1:')).toBe(true)
        expect(out).toMatch(/2 file\(s\) put back in clear/)
        expect(err).toMatch(/notion\.json/)
        expect(process.exitCode).toBe(1)
    })

    it('gives up with --forget what no key opens, keeping the lines in clear', async () => {
        hubHands([])
        await unsealCommand(['--forget'])
        expect(await readFile(envPath(), 'utf8')).toBe('B=clear')
        expect(existsSync(mcpTokenPath('a1', 'linear'))).toBe(false)
        expect(existsSync(mcpTokenPath('a1', 'notion'))).toBe(false)
        expect(out).toMatch(/0 file\(s\) put back in clear, 3 given up/)
        expect(process.exitCode).toBeUndefined()
    })

    it('gives up nothing with --forget while the app does not answer', async () => {
        hubAnswers(async () => {
            throw new Error('fetch failed')
        })
        await expectNothingGivenUp(/the app did not answer/)
    })

    it('gives up nothing with --forget on an engine the app links to no workspace yet', async () => {
        hubAnswers(async () => new Response('Unauthorized', { status: 401 }))
        await expectNothingGivenUp(/links this engine to no workspace yet/)
    })
})
