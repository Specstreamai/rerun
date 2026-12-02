import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { stillCharges } from '@/app/api/_services/account-deletion.service'
import { moveToOtherWorkspace } from '@/app/api/_services/default-workspace.service'
import type { Database } from '@/app/api/database.types'
import { isLifetimePlan } from '@/ee/lib/billing/plans'
import { stopBilling } from '@/ee/lib/billing/stop-billing'
import { syncWorkspaceAppsSafely } from '@/lib/apps/lifecycle'
import { AppError, type ErrorCode } from '@/lib/i18n/action-error'
import { DEFAULT_WORKSPACE_NAME } from '@/lib/naming/workspace-name'
import { selectAll, selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { destroyWorkspaceMachine } from '@rerun/cloud/account'

type Client = SupabaseClient<Database>
type WorkspaceUpdate = Database['public']['Tables']['workspaces']['Update']
type UserUpdate = Database['public']['Tables']['users']['Update']

const IN_FLIGHT_STATUSES = ['archiving', 'restoring'] as const
// Keeps each IN list under PostgREST's URL limit.
const AGENTS_PER_READ = 200

export async function assertMachineIdle(supabase: Client, workspaceId: number): Promise<void> {
    if (await machineBusy(supabase, workspaceId)) throw new AppError('workspaceMachineBusy')
}

async function machineBusy(supabase: Client, workspaceId: number): Promise<boolean> {
    const { data, error } = await selectCount(supabase, 'workspace_archives', { workspace_id: workspaceId, status: [...IN_FLIGHT_STATUSES] })
    if (error) throw new Error(error.message)
    return !!data
}

// What bills and what costs, before what is only rows: a machine that resists stops the deletion
// there, with the workspace still in place to be deleted again.
export async function shutDownWorkspace(supabase: Client, workspace: { id: number; stripe_customer_id: string | null }): Promise<void> {
    const billingError = await stopBilling(workspace.stripe_customer_id)
    if (billingError) throw new Error(billingError)
    await syncWorkspaceAppsSafely(supabase, workspace.id, { uninstall: true })
    await destroyWorkspaceMachine(workspace.id)
}

// The people, then the rows. An organization's workspace is only deleted by its organization, a
// person's only while it belongs to none.
export async function removeWorkspaceRows(supabase: Client, workspaceId: number, organizationId: string | null): Promise<void> {
    await removeEveryone(supabase, workspaceId)
    for (const table of ['agents', 'spaces'] as const) {
        const { error } = await supabase.from(table).delete().eq('workspace_id', workspaceId)
        if (error) throw new Error(error.message)
    }
    // Someone whose acceptance was already under way when the doors closed.
    await moveEveryoneOut(supabase, workspaceId)
    const deletion = supabase.from('workspaces').delete().eq('id', workspaceId)
    const { error } = await (organizationId ? deletion.eq('organization_id', organizationId) : deletion.is('organization_id', null))
    if (error) throw new Error(error.message)
}

// The accounts pointing at the workspace would go with it. Its doors are closed first, so that nobody
// opens it, or joins it, after the last of them was moved.
async function removeEveryone(supabase: Client, workspaceId: number): Promise<void> {
    const { error: inviteError } = await supabase.from('workspace_invitations').delete().eq('workspace_id', workspaceId)
    if (inviteError) throw new Error(inviteError.message)
    const { error: memberError } = await supabase.from('workspace_members').delete().eq('workspace_id', workspaceId)
    if (memberError) throw new Error(memberError.message)
    await moveEveryoneOut(supabase, workspaceId)
}

async function moveEveryoneOut(supabase: Client, workspaceId: number): Promise<void> {
    const { data: users, error } = await selectAll(supabase, 'users', ['id'] as const, { workspace_id: workspaceId })
    if (error) throw new Error(error.message)
    for (const user of users) await moveToOtherWorkspace(supabase, user.id, workspaceId, { openOne: true })
}

export type WorkspaceDeletionBlocker = 'organization' | 'member' | 'only' | 'renews' | 'busy'
export type WorkspaceDeletionStatus = { blocked: WorkspaceDeletionBlocker | null; lifetime: boolean }

const DELETION_COLUMNS = ['id', 'name', 'plan', 'is_sandbox', 'organization_id', 'stripe_customer_id', 'stripe_subscription_id', 'subscription_status'] as const

async function readDeletable(supabase: Client, workspaceId: number) {
    const { data, error } = await selectMaybeSingle(supabase, 'workspaces', DELETION_COLUMNS, { id: workspaceId })
    if (error) throw new Error(error.message)
    if (!data) throw new AppError('workspaceNotFound')
    return data
}

// Where the person deleting it lands, their own workspaces before the ones they run for an
// organization. The sandbox is not one: someone left with only it would have no workspace of their own.
async function anotherWorkspaceOf(supabase: Client, userId: string, workspaceId: number): Promise<number | null> {
    const { data: memberships, error } = await selectMany(supabase, 'workspace_members', ['workspace_id', 'organization_staff'] as const, { user_id: userId, workspace_id: { neq: workspaceId } }, { column: 'created_at' })
    if (error) throw new Error(error.message)
    if (!memberships?.length) return null
    const { data: others, error: othersError } = await selectAll(supabase, 'workspaces', ['id'] as const, { id: memberships.map(membership => membership.workspace_id), is_sandbox: false })
    if (othersError) throw new Error(othersError.message)
    const kept = new Set(others.map(other => other.id))
    const candidates = memberships.filter(membership => kept.has(membership.workspace_id))
    return (candidates.find(membership => !membership.organization_staff) ?? candidates[0])?.workspace_id ?? null
}

async function coworkerRunning(supabase: Client, workspaceId: number): Promise<boolean> {
    const { data: agents, error } = await selectAll(supabase, 'agents', ['id'] as const, { workspace_id: workspaceId })
    if (error) throw new Error(error.message)
    const ids = agents.map(agent => agent.id)
    for (let start = 0; start < ids.length; start += AGENTS_PER_READ) {
        const { data, error: sessionsError } = await selectCount(supabase, 'sessions', { agent_id: ids.slice(start, start + AGENTS_PER_READ), status: 'working' })
        if (sessionsError) throw new Error(sessionsError.message)
        if (data) return true
    }
    return false
}

const BLOCKER_ERRORS = {
    organization: 'workspaceDeletionOrganization',
    member: 'adminOnly',
    only: 'workspaceDeletionOnly',
    renews: 'workspaceDeletionRenews',
    busy: 'workspaceDeletionBusy',
} as const satisfies Record<WorkspaceDeletionBlocker, ErrorCode>

async function blockerOf(ctx: Pick<WorkspaceContext, 'supabase' | 'userId' | 'role'>, workspace: Awaited<ReturnType<typeof readDeletable>>): Promise<WorkspaceDeletionBlocker | null> {
    const { supabase, userId, role } = ctx
    if (workspace.organization_id) return 'organization'
    if (role !== 'admin') return 'member'
    if ((await anotherWorkspaceOf(supabase, userId, workspace.id)) === null) return 'only'
    if (await stillCharges({ stripeSubscriptionId: workspace.stripe_subscription_id, subscriptionStatus: workspace.subscription_status })) return 'renews'
    if ((await machineBusy(supabase, workspace.id)) || (await coworkerRunning(supabase, workspace.id))) return 'busy'
    return null
}

export async function workspaceDeletionStatus(ctx: Pick<WorkspaceContext, 'supabase' | 'userId' | 'role'> & { workspaceId: number }): Promise<WorkspaceDeletionStatus> {
    const workspace = await readDeletable(ctx.supabase, ctx.workspaceId)
    return { blocked: await blockerOf(ctx, workspace), lifetime: isLifetimePlan(workspace) }
}

// A person's own workspace, one of several: the account and the others stay. Everyone in it lands on
// another workspace of theirs.
export async function deletePersonalWorkspace(ctx: Pick<WorkspaceContext, 'supabase' | 'userId' | 'role'> & { workspaceId: number }, confirmation: string): Promise<void> {
    const { supabase } = ctx
    const workspace = await readDeletable(supabase, ctx.workspaceId)
    if (workspace.is_sandbox) throw new AppError('workspaceNotFound')
    const name = workspace.name ?? DEFAULT_WORKSPACE_NAME
    if (confirmation.trim() !== name.trim()) throw new AppError('typeToConfirm', { word: name })
    const blocked = await blockerOf(ctx, workspace)
    if (blocked) throw new AppError(BLOCKER_ERRORS[blocked])
    const landing = await anotherWorkspaceOf(supabase, ctx.userId, workspace.id)
    if (landing === null) throw new AppError(BLOCKER_ERRORS.only)

    const { error } = await supabase.from('workspaces').update<WorkspaceUpdate>({ subscription_status: 'canceled' }).eq('id', workspace.id)
    if (error) throw new Error(error.message)
    await shutDownWorkspace(supabase, workspace)
    // Before everyone else is moved, who could otherwise land them on their sandbox.
    const { error: landingError } = await supabase.from('users').update<UserUpdate>({ workspace_id: landing }).eq('id', ctx.userId).eq('workspace_id', workspace.id)
    if (landingError) throw new Error(landingError.message)
    await removeWorkspaceRows(supabase, workspace.id, null)
}
