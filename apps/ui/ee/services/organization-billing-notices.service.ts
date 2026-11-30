import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatAmount } from '@rerun/contracts'
import { longDate } from '@rerun/i18n/format'
import type { Locale } from '@rerun/i18n'

import { sendOrganizationBillingEmail } from '@/app/api/_services/email.service'
import type { Database } from '@/app/api/database.types'
import { deletionDayOf } from '@/ee/lib/billing/white-label'
import { CONSOLE_HOME } from '@/ee/lib/organizations/console-routes'
import { loadEmailRecipient } from '@/lib/email/recipient'
import { recipientLocale } from '@/lib/i18n/recipient-locale'
import { site } from '@/lib/site'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'

// What Rerun tells the owners of an organization about what it pays: in Rerun's name, on Rerun's
// address, since its clients never see any of it.

type Client = SupabaseClient<Database>

const APP_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL ?? site.url).replace(/\/$/, '')
const CONSOLE_URL = `${APP_ORIGIN}${CONSOLE_HOME}`
const BILLING_URL = `${CONSOLE_URL}/billing`

type Owner = { email: string; locale: Locale }

async function ownersOf(supabase: Client, organizationId: string): Promise<Owner[]> {
    const { data, error } = await selectAll(supabase, 'organization_members', ['user_id'] as const, { organization_id: organizationId, role: 'owner' })
    if (error) throw new Error(error.message)
    const owners = await Promise.all(
        data.map(async ({ user_id }) => {
            const recipient = await loadEmailRecipient(supabase, user_id)
            return recipient ? { email: recipient.email, locale: await recipientLocale(supabase, user_id, null) } : null
        }),
    )
    return owners.filter(owner => owner !== null)
}

async function organizationOf(supabase: Client, organizationId: string) {
    const { data, error } = await selectMaybeSingle(supabase, 'organizations', ['name', 'max_workspaces', 'ended_at', 'deletion_notice_at'] as const, { id: organizationId })
    if (error) throw new Error(error.message)
    return data
}

// False when it has owners and none was written to: that notice is tried again. With no owner left to
// tell, there is nothing to try again.
async function tellOwners(supabase: Client, organizationId: string, write: (owner: Owner) => Promise<{ ok: boolean }>): Promise<boolean> {
    const owners = await ownersOf(supabase, organizationId)
    if (owners.length === 0) return true
    const results = await Promise.allSettled(owners.map(write))
    return results.some(result => result.status === 'fulfilled' && result.value.ok)
}

// To the account that paid, in the language it paid in.
export async function welcomeOrganization(supabase: Client, organizationId: string, locale?: Locale): Promise<boolean> {
    const organization = await organizationOf(supabase, organizationId)
    if (!organization) return false
    return tellOwners(supabase, organizationId, owner =>
        sendOrganizationBillingEmail({ to: owner.email, kind: 'welcome', organizationName: organization.name, workspaces: organization.max_workspaces, actionUrl: CONSOLE_URL, locale: locale ?? owner.locale }),
    )
}

export async function noticeOrganizationPaymentFailed(supabase: Client, organizationId: string, invoice: { amountDueCents: number; currency: string; hostedUrl: string | null }): Promise<boolean> {
    const organization = await organizationOf(supabase, organizationId)
    if (!organization) return false
    const amountLabel = invoice.amountDueCents > 0 ? formatAmount(invoice.amountDueCents, invoice.currency) : undefined
    return tellOwners(supabase, organizationId, owner => sendOrganizationBillingEmail({ to: owner.email, kind: 'paymentFailed', organizationName: organization.name, amountLabel, actionUrl: invoice.hostedUrl ?? BILLING_URL, locale: owner.locale }))
}

async function noticeDeletion(supabase: Client, organizationId: string, kind: 'suspended' | 'deletion'): Promise<boolean> {
    const organization = await organizationOf(supabase, organizationId)
    if (!organization?.ended_at) return false
    const deletionDay = deletionDayOf(organization.ended_at, organization.deletion_notice_at)
    return tellOwners(supabase, organizationId, owner => sendOrganizationBillingEmail({ to: owner.email, kind, organizationName: organization.name, deletionLabel: longDate(deletionDay, owner.locale), actionUrl: BILLING_URL, locale: owner.locale }))
}

export function noticeOrganizationSuspended(supabase: Client, organizationId: string): Promise<boolean> {
    return noticeDeletion(supabase, organizationId, 'suspended')
}

export function noticeOrganizationDeletion(supabase: Client, organizationId: string): Promise<boolean> {
    return noticeDeletion(supabase, organizationId, 'deletion')
}
