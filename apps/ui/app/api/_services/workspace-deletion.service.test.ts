import { beforeEach, describe, expect, it, vi } from 'vitest'

import { memberRow, organizationWorld, OWNER, workspaceRow, type OrganizationWorld } from '@/ee/test/organization-world'
import { writeMethodOf, type SupabaseCall } from '@/test/supabase-fake'

const mocks = vi.hoisted(() => ({
    stopBilling: vi.fn(async () => null as string | null),
    uninstallApps: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
    stillCharges: vi.fn(async () => false),
}))
vi.mock('@rerun/cloud/account', () => ({ destroyWorkspaceMachine: mocks.destroy, subscriptionStillCharges: mocks.stillCharges }))
vi.mock('@rerun/cloud/organizations.server', () => ({ leaveOrganizations: vi.fn() }))
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))
vi.mock('@/app/api/_services/remote-computers.service', () => ({ revokeMemberComputers: vi.fn(async () => {}) }))
vi.mock('@/lib/apps/lifecycle', () => ({ syncWorkspaceAppsSafely: mocks.uninstallApps }))
vi.mock('@/ee/lib/billing/stop-billing', () => ({ stopBilling: mocks.stopBilling }))

const { deletePersonalWorkspace, workspaceDeletionStatus } = await import('./workspace-deletion.service')

const STUDIO = 10
const CLIP = 11
const SANDBOX = 12
const FRIEND = '00000000-0000-4000-8000-0000000a0099'

let world: OrganizationWorld

// Eric Studio and clip work, both his; a friend was let into clip work only.
function open(overrides: Parameters<typeof organizationWorld>[0] = {}) {
    world = organizationWorld(
        {
            workspaces: [workspaceRow(STUDIO, { name: 'Eric Studio', organization_id: null, is_sandbox: false, plan: 'lifetime' }), workspaceRow(CLIP, { name: 'clip work', organization_id: null, is_sandbox: false, plan: 'base', stripe_customer_id: 'cus_clip' }), workspaceRow(SANDBOX, { name: 'Sandbox', organization_id: null, is_sandbox: true })],
            workspace_members: [memberRow(OWNER, STUDIO), memberRow(OWNER, CLIP), memberRow(FRIEND, CLIP, { role: 'member' })],
            users: [
                { id: OWNER, workspace_id: CLIP, locale: null },
                { id: FRIEND, workspace_id: CLIP, locale: 'fr' },
            ],
            agents: [{ id: 'clip-agent', workspace_id: CLIP }],
            spaces: [{ id: 'clip-box', workspace_id: CLIP }],
            sessions: [],
            ...overrides,
        },
        cascade,
    )
}

// `users.workspace_id` deletes the account along with its workspace.
function cascade(table: string, calls: readonly SupabaseCall[]) {
    if (table !== 'workspaces' || writeMethodOf(calls) !== 'delete') return
    const id = calls.find(call => call.method === 'eq' && call.args[0] === 'id')?.args[1]
    world.tables.users = world.rows('users').filter(row => row.workspace_id !== id)
}

const workspace = (id: number) => world.rows('workspaces').find(row => row.id === id)
const currentOf = (userId: string) => world.rows('users').find(row => row.id === userId)?.workspace_id
const ctx = (overrides: Partial<{ role: 'admin' | 'member'; userId: string; workspaceId: number }> = {}) => ({ supabase: world.client, userId: OWNER, role: 'admin' as const, workspaceId: CLIP, ...overrides })

beforeEach(() => {
    vi.clearAllMocks()
    mocks.stopBilling.mockResolvedValue(null)
    mocks.stillCharges.mockResolvedValue(false)
    open()
})

describe('deleting a workspace of a personal account', () => {
    it('deletes that one and leaves the account and the other workspace as they were', async () => {
        const studioBefore = structuredClone(workspace(STUDIO))

        await deletePersonalWorkspace(ctx(), 'clip work')

        expect(workspace(CLIP)).toBeUndefined()
        expect(workspace(STUDIO)).toEqual(studioBefore)
        expect(currentOf(OWNER)).toBe(STUDIO)
        expect(world.rows('workspace_members').filter(row => row.user_id === OWNER).map(row => row.workspace_id)).toEqual([STUDIO])
        expect(world.rows('agents').some(row => row.workspace_id === CLIP)).toBe(false)
        expect(world.rows('spaces').some(row => row.workspace_id === CLIP)).toBe(false)
        expect(mocks.stopBilling).toHaveBeenCalledExactlyOnceWith('cus_clip')
        expect(mocks.destroy).toHaveBeenCalledExactlyOnceWith(CLIP)
    })

    it('lands them on their other workspace, not on a sandbox they joined before it', async () => {
        open({ workspace_members: [memberRow(OWNER, SANDBOX, { created_at: '2026-01-01T00:00:00.000Z' }), memberRow(OWNER, STUDIO), memberRow(OWNER, CLIP)] })
        await deletePersonalWorkspace(ctx(), 'clip work')
        expect(currentOf(OWNER)).toBe(STUDIO)
    })

    it('gives a member with nowhere else to go a workspace of their own', async () => {
        await deletePersonalWorkspace(ctx(), 'clip work')
        const home = currentOf(FRIEND) as number
        expect(home).not.toBe(CLIP)
        expect(workspace(home)).toMatchObject({ organization_id: null, locale: 'fr' })
    })

    it('stops what costs before it touches the rows, and a machine that resists stops it there', async () => {
        mocks.destroy.mockRejectedValueOnce(new Error('host down'))
        await expect(deletePersonalWorkspace(ctx(), 'clip work')).rejects.toThrow('host down')
        expect(workspace(CLIP)).toMatchObject({ subscription_status: 'canceled' })
        expect(currentOf(OWNER)).toBe(CLIP)
        expect(world.rows('workspace_members')).toHaveLength(3)
    })

    it('deletes nothing until the name is typed', async () => {
        await expect(deletePersonalWorkspace(ctx(), 'clip')).rejects.toMatchObject({ code: 'typeToConfirm' })
        expect(workspace(CLIP)).toBeDefined()
        expect(mocks.stopBilling).not.toHaveBeenCalled()
    })

    it('refuses again on the server what the screen showed as blocked', async () => {
        await expect(deletePersonalWorkspace(ctx({ role: 'member' }), 'clip work')).rejects.toMatchObject({ code: 'adminOnly' })
        mocks.stillCharges.mockResolvedValue(true)
        workspace(CLIP)!.stripe_subscription_id = 'sub_clip'
        await expect(deletePersonalWorkspace(ctx(), 'clip work')).rejects.toMatchObject({ code: 'workspaceDeletionRenews' })
        expect(workspace(CLIP)).toMatchObject({ subscription_status: 'active' })
        expect(mocks.destroy).not.toHaveBeenCalled()
    })
})

describe('what keeps a workspace from being deleted', () => {
    it('nothing, for one of two workspaces with nothing running', async () => {
        expect(await workspaceDeletionStatus(ctx())).toEqual({ blocked: null, lifetime: false })
    })

    it('says the lifetime plan goes with it', async () => {
        world.rows('users').find(row => row.id === OWNER)!.workspace_id = STUDIO
        expect(await workspaceDeletionStatus(ctx({ workspaceId: STUDIO }))).toEqual({ blocked: null, lifetime: true })
    })

    it('the only workspace of the account, the sandbox aside', async () => {
        open({ workspace_members: [memberRow(OWNER, CLIP), memberRow(OWNER, SANDBOX)] })
        expect((await workspaceDeletionStatus(ctx())).blocked).toBe('only')
    })

    it('a member who is not its admin', async () => {
        expect((await workspaceDeletionStatus(ctx({ role: 'member' }))).blocked).toBe('member')
    })

    it("an organization's workspace, which its console deletes", async () => {
        workspace(CLIP)!.organization_id = '00000000-0000-4000-8000-0000000e0001'
        expect((await workspaceDeletionStatus(ctx())).blocked).toBe('organization')
    })

    it('a subscription that still renews, and not one that ends on its own', async () => {
        workspace(CLIP)!.stripe_subscription_id = 'sub_clip'
        expect((await workspaceDeletionStatus(ctx())).blocked).toBe(null)
        mocks.stillCharges.mockResolvedValue(true)
        expect((await workspaceDeletionStatus(ctx())).blocked).toBe('renews')
        expect(mocks.stillCharges).toHaveBeenLastCalledWith('sub_clip')
    })

    it('a coworker still running, or a machine being archived', async () => {
        world.rows('sessions').push({ id: 's1', agent_id: 'clip-agent', status: 'working' })
        expect((await workspaceDeletionStatus(ctx())).blocked).toBe('busy')
        world.tables.sessions = []
        world.rows('workspace_archives').push({ workspace_id: CLIP, status: 'archiving' })
        expect((await workspaceDeletionStatus(ctx())).blocked).toBe('busy')
    })
})
