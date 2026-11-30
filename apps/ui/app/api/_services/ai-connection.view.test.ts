import { RERUN_BRAND, RERUN_CONNECTION_ID, RERUN_MODELS } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import type { BoxConnection } from '@/lib/engine/types'

type EngineClient = typeof import('@/lib/engine/client')

const engine = vi.hoisted(() => ({ listConnections: vi.fn(), supportsOpencode: vi.fn(async () => true), supportsGrok: vi.fn(async () => true), supportsCustomProvider: vi.fn(async () => true) }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/brand/server', () => ({ getBrand: async () => RERUN_BRAND }))
vi.mock('@/lib/i18n/recipient-locale', () => ({ recipientLocale: vi.fn(async () => 'en') }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ findWorkspaceEngine: vi.fn(async () => ({ conn: { host: 'box' } })), getWorkspaceConnection: vi.fn(), ensureWorkspaceEngine: vi.fn() }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<EngineClient>()), ...engine }))
// Rerun Cloud's credit, whatever the build resolves @rerun/cloud/billing to.
vi.mock('@rerun/cloud/billing', async () => ({
    ...(await vi.importActual<object>('@/cloud-oss/billing')),
    BILLING_ENABLED: true,
    rerunCreditTotalMicros: (await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')).rerunCreditTotalMicros,
}))

const { readAiConnectionsView } = await import('./ai-connection.service')

const source = (patch: Partial<BoxConnection>): BoxConnection => ({
    id: 'c1',
    name: 'Claude',
    provider: 'claude',
    models: ['claude-opus-5'],
    extraModels: [],
    createdAt: '2026-11-29T18:49:57.188Z',
    connected: true,
    credentialRejected: false,
    planLimits: null,
    cliModels: null,
    providerModels: null,
    discoveredModels: null,
    ...patch,
})

const rerun = source({ id: RERUN_CONNECTION_ID, name: 'Rerun', provider: 'rerun', models: [RERUN_MODELS.balanced] })
const contextOf = (workspace: object) => ({ userId: 'u1', supabase: {}, workspace: { id: 7, subscription_status: 'active', is_sandbox: false, organization_id: null, ...workspace } }) as unknown as WorkspaceContext

describe('the AI providers the app lists', () => {
    beforeEach(() => {
        engine.listConnections.mockReset().mockResolvedValue({ connections: [rerun, source({})], default: { connectionId: 'c1', model: 'claude-opus-5' }, backups: { backups: [], rerunCreditLastResort: false } })
    })

    // A build in the stores would read the Rerun row as "Credits used up" or as "Ready" (RER-498).
    it('leaves Rerun out for a plan that carries no Rerun credit', async () => {
        const view = await readAiConnectionsView(contextOf({ plan: 'lifetime', rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0 }))
        expect(view.connections.map(connection => connection.id)).toEqual(['c1'])
        expect(view.connections[0].status).toBe('connected')
    })

    it('lists Rerun first while the workspace holds some credit', async () => {
        const view = await readAiConnectionsView(contextOf({ rerun_budget_micros: 10_000_000, rerun_used_micros: 2_500_000, rerun_topup_micros: 0 }))
        expect(view.connections.map(connection => connection.id)).toEqual([RERUN_CONNECTION_ID, 'c1'])
        expect(view.connections[0]).toMatchObject({ status: 'connected', summary: "25% of this month's credits used" })
    })
})
