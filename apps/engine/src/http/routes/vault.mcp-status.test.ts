import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-vault-mcp-status-'))

type Probe = { ok: boolean; transport: 'stdio' | 'sse' | 'http'; toolNames: string[]; error?: string }
type Dialed = { name: string; vaultItemId?: string; env: Record<string, string> }

const mocks = vi.hoisted(() => ({ probes: new Map<string, Probe>(), dialed: [] as Dialed[] }))

vi.mock('../../tools/mcp.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../tools/mcp.js')>()),
    probeMcp: async (_agentId: string, server: { name: string; vaultItemId?: string }, env: Record<string, string>) => {
        mocks.dialed.push({ name: server.name, vaultItemId: server.vaultItemId, env })
        return mocks.probes.get(server.name) ?? { ok: true, transport: 'http', toolNames: [] }
    },
}))

const { beforeEach, describe, expect, it } = await import('vitest')
const { vaultRoutes } = await import('./vault.js')

async function createMcpItem(): Promise<string> {
    const res = await vaultRoutes.request('/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            kind: 'mcp',
            name: 'Acme CRM',
            mcpServers: [
                { name: 'acme', url: 'https://mcp.acme.example/mcp', headers: { Authorization: '${ACME_AUTHORIZATION}' } },
                { name: 'local', command: 'node', args: ['srv.js'] },
            ],
            env: { ACME_AUTHORIZATION: 'Bearer k' },
        }),
    })
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
}

beforeEach(() => {
    mocks.probes.clear()
    mocks.dialed.length = 0
})

describe('GET /vault/:id/mcp-servers/status', () => {
    it('dials the remote servers of an item nobody holds yet, with its own variables', async () => {
        const id = await createMcpItem()
        mocks.probes.set('acme', { ok: false, transport: 'http', toolNames: [], error: 'Streamable HTTP error: Error POSTing to endpoint: forbidden (HTTP 403)' })

        const res = await vaultRoutes.request(`/${id}/mcp-servers/status`)

        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ servers: [{ name: 'acme', status: 'error', transport: 'http', toolCount: 0, error: 'Streamable HTTP error: Error POSTing to endpoint: forbidden (HTTP 403)' }] })
        expect(mocks.dialed).toEqual([{ name: 'acme', vaultItemId: id, env: { ACME_AUTHORIZATION: 'Bearer k' } }])
    })

    it('only dials the servers it is asked for', async () => {
        const id = await createMcpItem()
        const res = await vaultRoutes.request(`/${id}/mcp-servers/status?name=other`)
        expect(await res.json()).toEqual({ servers: [] })
        expect(mocks.dialed).toEqual([])
    })

    it('answers 404 for an unknown item', async () => {
        expect((await vaultRoutes.request('/nothing/mcp-servers/status')).status).toBe(404)
    })
})
