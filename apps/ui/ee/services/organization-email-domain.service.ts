// No 'server-only': the hourly check is a Trigger.dev task.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { GetDomainResponseSuccess, Resend } from 'resend'

import type { Database, Json } from '@/app/api/database.types'
import { isReservedHostname, normalizeHostname } from '@/ee/lib/organizations/hostname'
import { forgetOrganizationBrands } from '@/ee/services/organization-brand.service'
import type { OrganizationContext } from '@/ee/services/organization-context.service'
import { canonicalHostname } from '@/lib/brand/host'
import { organizationRootDomain } from '@/lib/brand/root-domain'
import { getResendDomainsClient } from '@/lib/email/client'
import { addressOnDomain, organizationSenderAddress } from '@/lib/email/sender'
import { AppError } from '@/lib/i18n/action-error'
import { publishHostname } from '@/lib/published/host'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'

type Client = SupabaseClient<Database>
type EmailDomainInsert = Database['public']['Tables']['organization_email_domains']['Insert']
type EmailDomainUpdate = Database['public']['Tables']['organization_email_domains']['Update']

const EMAIL_DOMAIN_COLUMNS = ['id', 'organization_id', 'domain', 'resend_domain_id', 'records', 'status', 'problem', 'verified_at', 'last_checked_at', 'created_at'] as const

type EmailDomainRow = Pick<Database['public']['Tables']['organization_email_domains']['Row'], (typeof EMAIL_DOMAIN_COLUMNS)[number]>

const UNIQUE_VIOLATION = '23505'
// A click does not ask Resend again this soon.
const CHECK_PACE_MS = 5_000
// Resend gives up on a domain whose records never showed after three days; so does the hourly check.
const PENDING_CHECKED_FOR_MS = 7 * 24 * 60 * 60 * 1000

export type EmailDomainStatus = 'pending' | 'verified' | 'error'
export const EMAIL_DOMAIN_PROBLEMS = ['records', 'removed'] as const
export type EmailDomainProblem = (typeof EMAIL_DOMAIN_PROBLEMS)[number]
export type EmailDomainRecord = { type: 'MX' | 'TXT' | 'CNAME'; name: string; value: string; priority: number | null }
export type OrganizationEmailDomain = { domain: string; address: string; status: EmailDomainStatus; problem: EmailDomainProblem | null; records: EmailDomainRecord[]; lastCheckedAt: string | null }

function toStatus(value: string): EmailDomainStatus {
    return value === 'verified' || value === 'error' ? value : 'pending'
}

function toProblem(value: string | null): EmailDomainProblem | null {
    return EMAIL_DOMAIN_PROBLEMS.find(problem => problem === value) ?? null
}

function recordsOf(value: Json): EmailDomainRecord[] {
    if (!Array.isArray(value)) return []
    return value.flatMap(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const { type, name, value: content, priority } = item
        if ((type !== 'MX' && type !== 'TXT' && type !== 'CNAME') || typeof name !== 'string' || typeof content !== 'string') return []
        return [{ type, name, value: content, priority: typeof priority === 'number' ? priority : null }]
    })
}

function viewOf(row: EmailDomainRow): OrganizationEmailDomain {
    return { domain: row.domain, address: addressOnDomain(row.domain), status: toStatus(row.status), problem: toProblem(row.problem), records: recordsOf(row.records), lastCheckedAt: row.last_checked_at }
}

function resendRecords(records: GetDomainResponseSuccess['records']): EmailDomainRecord[] {
    return records.map(record => ({ type: record.type, name: record.name, value: record.value, priority: record.priority ?? null }))
}

function requireResend(): Resend {
    const resend = getResendDomainsClient()
    if (!resend) throw new AppError('emailDomainsUnavailable')
    return resend
}

export async function readOrganizationEmailDomain({ supabase, organization }: OrganizationContext): Promise<OrganizationEmailDomain | null> {
    const { data, error } = await selectMaybeSingle(supabase, 'organization_email_domains', EMAIL_DOMAIN_COLUMNS, { organization_id: organization.id })
    if (error) throw new Error(error.message)
    return data && viewOf(data)
}

// `address` is what the emails leave from today, `available` whether a domain of their own may be added here.
export type OrganizationEmailSending = { domain: OrganizationEmailDomain | null; address: string; available: boolean }

export async function readOrganizationEmailSending(ctx: OrganizationContext): Promise<OrganizationEmailSending> {
    const domain = await readOrganizationEmailDomain(ctx)
    return { domain, address: organizationSenderAddress(domain?.status === 'verified' ? domain.domain : null), available: getResendDomainsClient() !== null }
}

// One domain per organization: changing it is removing the one it has first.
export async function setOrganizationEmailDomain({ supabase, organization }: OrganizationContext, rawDomain: string): Promise<void> {
    const resend = requireResend()
    const domain = normalizeHostname(rawDomain)
    if (!domain) throw new AppError('domainInvalid')
    if (isReservedHostname(domain, [organizationRootDomain(), publishHostname(), canonicalHostname()])) throw new AppError('domainReserved')

    const { data: existing, error: existingError } = await selectMaybeSingle(supabase, 'organization_email_domains', ['organization_id'] as const, { domain })
    if (existingError) throw new Error(existingError.message)
    if (existing) throw new AppError(existing.organization_id === organization.id ? 'domainAlreadyAdded' : 'domainTaken')
    const { data: own, error: ownError } = await selectMaybeSingle(supabase, 'organization_email_domains', ['id'] as const, { organization_id: organization.id })
    if (ownError) throw new Error(ownError.message)
    if (own) throw new AppError('emailDomainAlreadySet')

    const { data: created, error: createError } = await resend.domains.create({ name: domain, region: 'eu-west-1' })
    if (createError && /already/i.test(createError.message)) throw new AppError('domainTaken')
    if (createError || !created) throw new Error(`Resend refused domain ${domain}: ${createError?.message ?? 'no answer'}`)

    const { error } = await supabase.from('organization_email_domains').insert<EmailDomainInsert>({
        organization_id: organization.id,
        domain,
        resend_domain_id: created.id,
        records: resendRecords(created.records),
        status: 'pending',
    })
    if (error) {
        await resend.domains.remove(created.id)
        if (error.code === UNIQUE_VIOLATION) throw new AppError('emailDomainAlreadySet')
        throw new Error(error.message)
    }
}

async function requireEmailDomain({ supabase, organization }: OrganizationContext): Promise<EmailDomainRow> {
    const { data, error } = await selectMaybeSingle(supabase, 'organization_email_domains', EMAIL_DOMAIN_COLUMNS, { organization_id: organization.id })
    if (error) throw new Error(error.message)
    if (!data) throw new AppError('domainNotFound')
    return data
}

export async function removeOrganizationEmailDomain(ctx: OrganizationContext): Promise<void> {
    const row = await requireEmailDomain(ctx)
    await forgetOnResend(requireResend(), row.resend_domain_id)
    const { error } = await ctx.supabase.from('organization_email_domains').delete().eq('id', row.id)
    if (error) throw new Error(error.message)
    forgetOrganizationBrands()
}

// Before an organization goes: its row leaves with it, the domain Resend keeps for it would not.
export async function releaseOrganizationEmailDomain(supabase: Client, organizationId: string): Promise<void> {
    const { data, error } = await selectMaybeSingle(supabase, 'organization_email_domains', ['resend_domain_id'] as const, { organization_id: organizationId })
    if (error) throw new Error(error.message)
    const resend = getResendDomainsClient()
    if (data && resend) await forgetOnResend(resend, data.resend_domain_id)
}

async function forgetOnResend(resend: Resend, resendDomainId: string): Promise<void> {
    const { error } = await resend.domains.remove(resendDomainId)
    if (error && error.name !== 'not_found') throw new Error(`Resend kept domain ${resendDomainId}: ${error.message}`)
}

export async function checkOrganizationEmailDomain(ctx: OrganizationContext): Promise<void> {
    const row = await requireEmailDomain(ctx)
    if (row.last_checked_at && Date.now() - Date.parse(row.last_checked_at) < CHECK_PACE_MS) return
    await checkEmailDomain(ctx.supabase, requireResend(), row, { askAgain: true })
}

// What Resend says of a domain. A verified one Resend only fails to reach for a while keeps sending.
export function nextEmailDomainState(status: EmailDomainStatus, resendStatus: GetDomainResponseSuccess['status'] | 'not_found'): { status: EmailDomainStatus; problem: EmailDomainProblem | null } {
    if (resendStatus === 'not_found') return { status: 'error', problem: 'removed' }
    if (resendStatus === 'verified') return { status: 'verified', problem: null }
    if (resendStatus === 'failed') return { status: 'error', problem: 'records' }
    if (resendStatus === 'temporary_failure') return status === 'verified' ? { status, problem: null } : { status: 'pending', problem: 'records' }
    return { status: status === 'verified' ? status : 'pending', problem: null }
}

// Written only over the state that was read: of two checks at once, the later one decides nothing on
// what the first just changed. `askAgain` has Resend look at the DNS now rather than on its own pace.
async function checkEmailDomain(supabase: Client, resend: Resend, row: EmailDomainRow, { askAgain }: { askAgain: boolean }): Promise<EmailDomainStatus> {
    const status = toStatus(row.status)
    if (askAgain && status !== 'verified') await resend.domains.verify(row.resend_domain_id)
    const { data, error } = await resend.domains.get(row.resend_domain_id)
    if (error && error.name !== 'not_found') throw new Error(`Resend could not read domain ${row.domain}: ${error.message}`)

    const now = new Date().toISOString()
    const next = nextEmailDomainState(status, data?.status ?? 'not_found')
    const update: EmailDomainUpdate = { ...next, last_checked_at: now, ...(data ? { records: resendRecords(data.records) } : {}), ...(next.status === 'verified' && status !== 'verified' ? { verified_at: now } : {}) }
    const { error: writeError } = await supabase.from('organization_email_domains').update<EmailDomainUpdate>(update).eq('id', row.id).eq('status', row.status)
    if (writeError) throw new Error(writeError.message)
    if (next.status !== status) forgetOrganizationBrands()
    return next.status
}

export type EmailDomainSweep = { checked: number; verified: string[]; lost: string[]; failed: string[] }

// Every domain sent from, and the recent ones still waiting for their records.
export async function checkOrganizationEmailDomains(supabase: Client): Promise<EmailDomainSweep> {
    const sweep: EmailDomainSweep = { checked: 0, verified: [], lost: [], failed: [] }
    const resend = getResendDomainsClient()
    if (!resend) return sweep

    const since = new Date(Date.now() - PENDING_CHECKED_FOR_MS).toISOString()
    const [sent, waiting] = await Promise.all([
        selectAll(supabase, 'organization_email_domains', EMAIL_DOMAIN_COLUMNS, { status: 'verified' }, { column: 'created_at', ascending: true }),
        selectAll(supabase, 'organization_email_domains', EMAIL_DOMAIN_COLUMNS, { status: ['pending', 'error'], created_at: { gte: since } }, { column: 'created_at', ascending: true }),
    ])
    const error = sent.error ?? waiting.error
    if (error) throw new Error(error.message)

    for (const row of [...(sent.data ?? []), ...(waiting.data ?? [])]) {
        try {
            const status = await checkEmailDomain(supabase, resend, row, { askAgain: false })
            sweep.checked++
            if (status === 'verified' && row.status !== 'verified') sweep.verified.push(row.domain)
            if (status !== 'verified' && row.status === 'verified') sweep.lost.push(row.domain)
        } catch (err) {
            sweep.failed.push(`${row.domain}: ${err instanceof Error ? err.message : String(err)}`)
        }
    }
    return sweep
}
