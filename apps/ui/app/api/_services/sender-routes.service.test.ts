import { beforeEach, describe, expect, it, vi } from 'vitest'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'
import { setAgentWakeEvents } from './apps.service'
import { addSenderRoute, removeSenderRoute, setSenderRouteAgent, setUnlistedRoute } from './sender-routes.service'
import { attachVaultPaidAccount } from './vault-apps.service'

vi.mock('server-only', () => ({}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/app/api/_auth/ownership', () => ({
    AuthorizationError: class AuthorizationError extends Error {},
    requireWorkspaceContext: vi.fn(),
}))
vi.mock('./apps.service', () => ({
    AppActionError: class AppActionError extends Error {
        constructor(
            readonly kind: string,
            readonly code: string,
        ) {
            super(code)
        }
    },
    setAgentWakeEvents: vi.fn(),
}))
vi.mock('./vault-apps.service', () => ({ attachVaultPaidAccount: vi.fn() }))
vi.mock('@/lib/foreman/agent-row', () => ({ ensureForemanAgentRow: vi.fn(async () => 'chief') }))

const WORKSPACE = 7
const NUMBER = 'conn-team'

const AGENTS = [
    { id: 'chief', name: 'Chief of Staff', kind: 'foreman', space_id: null, disabled_at: null, workspace_id: WORKSPACE, created_at: '1' },
    { id: 'sales', name: 'Sales', kind: 'coworker', space_id: 'box', disabled_at: null, workspace_id: WORKSPACE, created_at: '2' },
    { id: 'front', name: 'Front desk', kind: 'coworker', space_id: 'box', disabled_at: null, workspace_id: WORKSPACE, created_at: '3' },
    { id: 'retired', name: 'Retired', kind: 'coworker', space_id: 'box', disabled_at: '2026-11-01T00:00:00Z', workspace_id: WORKSPACE, created_at: '4' },
]

const CONNECTIONS = [
    { id: NUMBER, workspace_id: WORKSPACE, app_slug: 'whatsapp', label: 'Le Comptoir', status: 'connected', unlisted_agent_id: null, ignore_unlisted: false },
    { id: 'conn-elsewhere', workspace_id: 99, app_slug: 'whatsapp', label: 'Not ours', status: 'connected', unlisted_agent_id: null, ignore_unlisted: false },
]

let supabase: FakeSupabase

function seed(tables: { bindings?: object[]; routes?: object[] } = {}) {
    supabase = fakeSupabase(tableResolver({ agents: AGENTS, app_connections: CONNECTIONS, app_connection_agents: tables.bindings ?? [], app_connection_routes: tables.routes ?? [] }))
    vi.mocked(createServiceRoleClient).mockReturnValue(supabase.client)
    vi.mocked(requireWorkspaceContext).mockResolvedValue({ workspace: { id: WORKSPACE }, supabase: supabase.client } as never)
}

beforeEach(() => {
    vi.clearAllMocks()
    seed()
})

describe('addSenderRoute', () => {
    it('gives a coworker without the number WhatsApp Pro, the number and its wake-up, then lists the sender', async () => {
        await addSenderRoute(NUMBER, { number: '+905330002207', name: 'Deniz', agentId: 'sales' })
        expect(attachVaultPaidAccount).toHaveBeenCalledTimes(1)
        expect(attachVaultPaidAccount).toHaveBeenCalledWith('whatsapp', NUMBER, 'sales')
        expect(setAgentWakeEvents).toHaveBeenCalledWith('whatsapp', 'sales', NUMBER, ['message_received'])
        expect(supabase.writes('app_connection_routes')).toEqual([expect.objectContaining({ method: 'insert', payload: { connection_id: NUMBER, agent_id: 'sales', sender_number: '+905330002207', sender_name: 'Deniz' } })])
    })

    it('installs nothing for a coworker already woken by the number', async () => {
        seed({ bindings: [{ agent_id: 'sales', connection_id: NUMBER, wake_on_events: ['message_received'], trigger_slug: 'whatsapp-messages' }] })
        await addSenderRoute(NUMBER, { number: '+905330002207', name: null, agentId: 'sales' })
        expect(attachVaultPaidAccount).not.toHaveBeenCalled()
        expect(setAgentWakeEvents).not.toHaveBeenCalled()
        expect(supabase.writes('app_connection_routes')).toHaveLength(1)
    })

    it('only turns the wake-up on for a coworker that holds the number without it', async () => {
        seed({ bindings: [{ agent_id: 'sales', connection_id: NUMBER, wake_on_events: [], trigger_slug: null }] })
        await addSenderRoute(NUMBER, { number: '+905330002207', name: null, agentId: 'sales' })
        expect(attachVaultPaidAccount).not.toHaveBeenCalled()
        expect(setAgentWakeEvents).toHaveBeenCalledWith('whatsapp', 'sales', NUMBER, ['message_received'])
    })

    it('refuses a number already listed, without touching any coworker', async () => {
        seed({ routes: [{ id: 'r1', connection_id: NUMBER, sender_number: '+905330002207', sender_name: 'Deniz', agent_id: 'front', created_at: '1' }] })
        await expect(addSenderRoute(NUMBER, { number: '+905330002207', name: 'Deniz', agentId: 'sales' })).rejects.toMatchObject({ code: 'senderAlreadyListed' })
        expect(attachVaultPaidAccount).not.toHaveBeenCalled()
        expect(supabase.writes('app_connection_routes')).toEqual([])
    })

    it('refuses a coworker that is switched off', async () => {
        await expect(addSenderRoute(NUMBER, { number: '+905330002207', name: null, agentId: 'retired' })).rejects.toThrow('coworkerNotFound')
        expect(attachVaultPaidAccount).not.toHaveBeenCalled()
        expect(supabase.writes('app_connection_routes')).toEqual([])
    })

    it('refuses the number of another workspace', async () => {
        await expect(addSenderRoute('conn-elsewhere', { number: '+905330002207', name: null, agentId: 'sales' })).rejects.toThrow('accountNotFound')
        expect(supabase.writes('app_connection_routes')).toEqual([])
    })
})

describe('a route of another workspace', () => {
    beforeEach(() => seed({ routes: [{ id: 'r-other', connection_id: 'conn-elsewhere', sender_number: '+905330002207', sender_name: null, agent_id: 'x', created_at: '1' }] }))

    it('cannot be moved to another coworker', async () => {
        await expect(setSenderRouteAgent('r-other', 'sales')).rejects.toThrow('accountNotFound')
        expect(attachVaultPaidAccount).not.toHaveBeenCalled()
        expect(supabase.writes('app_connection_routes')).toEqual([])
    })

    it('cannot be removed', async () => {
        await expect(removeSenderRoute('r-other')).rejects.toThrow('accountNotFound')
        expect(supabase.writes('app_connection_routes')).toEqual([])
    })
})

describe('setUnlistedRoute', () => {
    it('ignores anyone not listed without waking or installing anything', async () => {
        await setUnlistedRoute(NUMBER, { kind: 'nobody' })
        expect(attachVaultPaidAccount).not.toHaveBeenCalled()
        expect(supabase.writes('app_connections')).toEqual([expect.objectContaining({ method: 'update', payload: { unlisted_agent_id: null, ignore_unlisted: true } })])
    })

    it('gives the default coworker the number before naming it', async () => {
        await setUnlistedRoute(NUMBER, { kind: 'agent', agentId: 'front' })
        expect(attachVaultPaidAccount).toHaveBeenCalledWith('whatsapp', NUMBER, 'front')
        expect(supabase.writes('app_connections')).toEqual([expect.objectContaining({ payload: { unlisted_agent_id: 'front', ignore_unlisted: false } })])
    })
})
