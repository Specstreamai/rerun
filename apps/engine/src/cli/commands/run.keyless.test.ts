import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const BIN = fileURLToPath(new URL('../bin.ts', import.meta.url))
const ENGINE_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const LISTENING = 'rerun-engine listening'

function freePort(): Promise<number> {
    return new Promise((done, failed) => {
        const server = createServer().listen(0, '127.0.0.1', () => {
            const { port } = server.address() as { port: number }
            server.close(() => done(port))
        })
        server.on('error', failed)
    })
}

type Outcome = { code: number | null; output: string; stillRunning: boolean; dataDir: string }

// Stops the engine as soon as its output says `until`, or after `graceMs`.
async function startEngine(env: Record<string, string>, { graceMs, until }: { graceMs: number; until?: string }): Promise<Outcome> {
    const inherited = { ...process.env }
    delete inherited.RERUN_API_KEY
    delete inherited.RERUN_PAIR_TOKEN
    delete inherited.RERUN_HUB_URL
    const dataDir = mkdtempSync(resolve(tmpdir(), 'rerun-keyless-'))
    const child = spawn(process.execPath, ['--import', 'tsx', BIN, 'run'], {
        cwd: ENGINE_ROOT,
        env: {
            ...inherited,
            RERUN_DATA_DIR: dataDir,
            RERUN_PORT: String(await freePort()),
            RERUN_HUB_BASE_URL: '',
            RERUN_DESKTOP: 'off',
            RERUN_REMOTE_COMPUTERS: 'off',
            ...env,
        },
    })
    let output = ''
    return new Promise(done => {
        const stop = () => {
            clearTimeout(guard)
            child.kill('SIGKILL')
            done({ code: null, output, stillRunning: true, dataDir })
        }
        const guard = setTimeout(stop, graceMs)
        const read = (chunk: Buffer) => {
            output += chunk
            if (until && output.includes(until)) stop()
        }
        child.stdout.on('data', read)
        child.stderr.on('data', read)
        child.on('exit', code => {
            clearTimeout(guard)
            done({ code, output, stillRunning: false, dataDir })
        })
    })
}

describe('rerun run without a key', () => {
    it('refuses to start on every interface, and says how to fix it', async () => {
        const outcome = await startEngine({ RERUN_HOST: '0.0.0.0' }, { graceMs: 20_000 })
        expect(outcome.stillRunning).toBe(false)
        expect(outcome.code).toBe(1)
        expect(outcome.output).toContain('RERUN_API_KEY')
        expect(outcome.output).toContain('RERUN_HOST=127.0.0.1')
        expect(outcome.output).not.toContain(LISTENING)
    }, 30_000)

    it('starts on this machine only, open', async () => {
        const outcome = await startEngine({ RERUN_HOST: '127.0.0.1' }, { graceMs: 40_000, until: LISTENING })
        expect(outcome.output).toContain(LISTENING)
        expect(outcome.output).toContain('"authenticated":false')
    }, 50_000)

    it('starts on every interface with a pairing token, under the key it makes up', async () => {
        const outcome = await startEngine({ RERUN_HOST: '0.0.0.0', RERUN_PAIR_TOKEN: 'rrn_pair_test', RERUN_HUB_URL: 'http://127.0.0.1:9' }, { graceMs: 40_000, until: LISTENING })
        expect(outcome.output).toContain(LISTENING)
        expect(outcome.output).toContain('"authenticated":true')
        expect(existsSync(resolve(outcome.dataDir, 'engine.key'))).toBe(true)
    }, 50_000)
})
