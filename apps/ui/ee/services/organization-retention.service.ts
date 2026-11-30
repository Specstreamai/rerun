import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { WHITE_LABEL_DELETION_NOTICE_DAYS } from '@rerun/contracts'

import type { Database } from '@/app/api/database.types'
import { deletionDayOf, noticeOrganizationDeletion } from '@/ee/services/organization-billing-notices.service'
import { readOrganization, type OrganizationContext } from '@/ee/services/organization-context.service'
import { deleteOrganizationWorkspace } from '@/ee/services/organization-workspaces.service'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'

// What becomes of an organization whose subscription ended (White Label Partner Terms, section 12):
// its owners are told 14 days ahead, and 90 days after the end the organization, its workspaces, their
// machines and their archives are deleted. Only for an organization that paid on its own: one billed by
// Rerun's team by hand is never deleted by a clock.

type Client = SupabaseClient<Database>
type OrganizationUpdate = Database['public']['Tables']['organizations']['Update']

const DAY_MS = 86_400_000

export type RetentionOutcome = { noticed: string[]; deleted: string[]; failed: string[] }

export async function sweepEndedOrganizations(supabase: Client, { now = new Date(), dryRun = false }: { now?: Date; dryRun?: boolean } = {}): Promise<RetentionOutcome> {
    const { data, error } = await selectAll(supabase, 'organizations', ['id', 'ended_at', 'deletion_notice_at'] as const, { billing: 'stripe', status: 'suspended', ended_at: { notNull: true } }, { column: 'ended_at', ascending: true })
    if (error) throw new Error(error.message)

    const outcome: RetentionOutcome = { noticed: [], deleted: [], failed: [] }
    for (const organization of data) {
        const deletionDay = deletionDayOf(organization.ended_at!)
        try {
            if (now >= deletionDay) {
                if (!dryRun) await deleteEndedOrganization(supabase, organization.id)
                outcome.deleted.push(organization.id)
            } else if (!organization.deletion_notice_at && now.getTime() >= deletionDay.getTime() - WHITE_LABEL_DELETION_NOTICE_DAYS * DAY_MS) {
                if (!dryRun && !(await sendDeletionNotice(supabase, organization.id))) continue
                outcome.noticed.push(organization.id)
            }
        } catch (err) {
            console.error('[organizations] the retention of an ended organization failed, tomorrow tries again', organization.id, err)
            outcome.failed.push(organization.id)
        }
    }
    return outcome
}

// Taken before anyone is written to, so two sweeps never send it twice; given back when nobody got it.
async function sendDeletionNotice(supabase: Client, organizationId: string): Promise<boolean> {
    const { data: claimed, error } = await supabase.from('organizations').update<OrganizationUpdate>({ deletion_notice_at: new Date().toISOString() }).eq('id', organizationId).is('deletion_notice_at', null).select('id')
    if (error) throw new Error(error.message)
    if (!claimed?.length) return false
    const reached = await noticeOrganizationDeletion(supabase, organizationId).catch(err => {
        console.error('[organizations] the deletion notice did not leave', organizationId, err)
        return false
    })
    if (reached) return true
    await supabase.from('organizations').update<OrganizationUpdate>({ deletion_notice_at: null }).eq('id', organizationId)
    return false
}

// Read again right before: a subscription paid meanwhile brought it back, and nothing goes. The ledger
// of its reserve goes first, so no workspace hands its credit back to a reserve about to vanish; then
// each workspace with its machine and its archives, then the organization, its team, its invitations
// and its domains with it. A workspace that resists stops the deletion there, to be tried tomorrow.
export async function deleteEndedOrganization(supabase: Client, organizationId: string): Promise<void> {
    const { data: organization, error } = await readOrganization(supabase, organizationId)
    if (error) throw new Error(error.message)
    if (!organization || organization.status === 'active') return
    const { data: row } = await selectMaybeSingle(supabase, 'organizations', ['ended_at', 'billing'] as const, { id: organizationId })
    if (row?.billing !== 'stripe' || !row.ended_at || deletionDayOf(row.ended_at) > new Date()) return

    const { error: ledgerError } = await supabase.from('organization_credit_movements').delete().eq('organization_id', organizationId)
    if (ledgerError) throw new Error(ledgerError.message)

    // Nobody acts: with the ledger gone, nothing below writes who did it.
    const ctx: OrganizationContext = { organization, role: 'owner', userId: '', userEmail: null, supabase }
    const { data: workspaces, error: workspacesError } = await selectAll(supabase, 'workspaces', ['id'] as const, { organization_id: organizationId })
    if (workspacesError) throw new Error(workspacesError.message)
    for (const { id } of workspaces) await deleteOrganizationWorkspace(ctx, id)

    const { error: deleteError } = await supabase.from('organizations').delete().eq('id', organizationId).eq('status', 'suspended')
    if (deleteError) throw new Error(deleteError.message)
}
