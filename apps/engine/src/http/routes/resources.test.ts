import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-resources-'))
process.env.RERUN_API_KEY = 'secret'

const { describe, expect, it, vi } = await import('vitest')

const sample = {
    sampledAt: '2026-11-30T12:00:00.000Z',
    isolated: true,
    memory: { state: 'full', usedMb: 6700, limitMb: 6912, availableMb: 300, pressure: 30, oomKills: 1 },
    cpu: { state: 'ok', pressure: 10 },
    disk: { state: 'ok', freeMb: 9000, totalMb: 19000 },
    top: [{ agentId: 'ada', memoryMb: 1220, processes: 9, browserProcesses: 7 }],
}

vi.doMock('../../runtime/resources/monitor.js', async importOriginal => ({ ...(await importOriginal<typeof import('../../runtime/resources/monitor.js')>()), machineResources: () => sample }))
const { createServer } = await import('../server.js')

const app = createServer()

// /health asks for no key: what the machine has left is said there, whose processes hold it is not.
describe('the sample of the machine', () => {
    it('leaves the coworkers out of /health', async () => {
        const res = await app.request('/health')
        expect(res.status).toBe(200)
        const { top: _top, ...measures } = sample
        expect(((await res.json()) as { resources: unknown }).resources).toEqual(measures)
    })

    it('names them on /resources, behind the API key', async () => {
        expect((await app.request('/resources')).status).toBe(401)
        const res = await app.request('/resources', { headers: { authorization: 'Bearer secret' } })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ resources: sample })
    })
})
