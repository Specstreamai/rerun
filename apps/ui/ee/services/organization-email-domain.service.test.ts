import { beforeEach, describe, expect, it, vi } from 'vitest'

import { HAVRE, NORDLYS, organizationContext, organizationWorld, RIVAL, type OrganizationWorld } from '@/ee/test/organization-world'

type ResendStatus = 'pending' | 'verified' | 'failed' | 'temporary_failure' | 'not_started'

const mocks = vi.hoisted(() => ({ client: null as unknown, resend: null as unknown }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => mocks.client }))
vi.mock('@/lib/app-url', () => ({ APP_URL: 'https://app.rerun.build' }))
vi.mock('@rerun/cloud/organizations', () => ({ ORGANIZATIONS_ENABLED: true }))
vi.mock('@/lib/email/client', async importOriginal => ({ ...(await importOriginal<object>()), getResendDomainsClient: () => mocks.resend }))

const { checkOrganizationEmailDomain, checkOrganizationEmailDomains, nextEmailDomainState, readOrganizationEmailDomain, releaseOrganizationEmailDomain, removeOrganizationEmailDomain, setOrganizationEmailDomain } = await import('./organization-email-domain.service')
const { forgetOrganizationBrands, organizationBrandOfWorkspace } = await import('./organization-brand.service')
const { CLIENT } = await import('@/ee/test/organization-world')

const DOMAIN = 'mail.nordlys.no'
const RECORDS = [
    { record: 'DKIM', name: 'resend._domainkey.mail', value: 'p=MIGf', type: 'TXT', ttl: 'Auto', status: 'not_started' },
    { record: 'SPF', name: 'send.mail', value: 'feedback-smtp.eu-west-1.amazonses.com', type: 'MX', ttl: 'Auto', status: 'not_started', priority: 10 },
    { record: 'SPF', name: 'send.mail', value: 'v=spf1 include:amazonses.com ~all', type: 'TXT', ttl: 'Auto', status: 'not_started' },
]

let world: OrganizationWorld
let onResend: Map<string, { name: string; status: ResendStatus }>
let refuse: string | null

function fakeResend() {
    let next = 0
    return {
        domains: {
            create: vi.fn(async ({ name }: { name: string }) => {
                if (refuse) return { data: null, error: { name: 'validation_error', message: refuse } }
                const id = `rd-${++next}`
                onResend.set(id, { name, status: 'not_started' })
                return { data: { id, name, status: 'not_started', records: RECORDS }, error: null }
            }),
            get: vi.fn(async (id: string) => {
                const domain = onResend.get(id)
                return domain ? { data: { id, ...domain, records: RECORDS }, error: null } : { data: null, error: { name: 'not_found', message: 'Domain not found' } }
            }),
            verify: vi.fn(async (id: string) => ({ data: { id }, error: null })),
            remove: vi.fn(async (id: string) => (onResend.delete(id) ? { data: { id, deleted: true }, error: null } : { data: null, error: { name: 'not_found', message: 'Domain not found' } })),
        },
    }
}

const resend = () => mocks.resend as ReturnType<typeof fakeResend>
const ours = () => organizationContext(world)
const theirs = () => organizationContext(world, { organizationId: HAVRE, userId: RIVAL })
const row = () => world.rows('organization_email_domains').find(domain => domain.organization_id === NORDLYS) as Record<string, string>
const resendSays = (status: ResendStatus) => onResend.set(row().resend_domain_id, { name: DOMAIN, status })
const check = () => {
    row().last_checked_at = '2026-01-01T00:00:00Z'
    return checkOrganizationEmailDomain(ours())
}

beforeEach(() => {
    vi.stubEnv('ORGANIZATION_ROOT_DOMAIN', 'rerun.work')
    vi.stubEnv('PUBLISH_HOST', 'rerun.site')
    onResend = new Map()
    refuse = null
    mocks.resend = fakeResend()
    // The defaults of the table, which the fake database does not hold.
    world = organizationWorld({ organization_email_domains: [] }, (table, calls) => {
        const insert = calls.find(call => call.method === 'insert')
        if (table === 'organization_email_domains' && insert) Object.assign(insert.args[0] as object, { last_checked_at: null, verified_at: null, problem: null, created_at: new Date().toISOString() })
    })
    mocks.client = world.client
    forgetOrganizationBrands()
    return () => vi.unstubAllEnvs()
})

describe('setting the sending domain', () => {
    it('adds it on Resend and lists the records to publish, waiting', async () => {
        await setOrganizationEmailDomain(ours(), ' Mail.Nordlys.no. ')
        expect(resend().domains.create).toHaveBeenCalledExactlyOnceWith({ name: DOMAIN, region: 'eu-west-1' })
        expect(await readOrganizationEmailDomain(ours())).toEqual({
            domain: DOMAIN,
            address: `hey@${DOMAIN}`,
            status: 'pending',
            problem: null,
            records: [
                { type: 'TXT', name: 'resend._domainkey.mail', value: 'p=MIGf', priority: null },
                { type: 'MX', name: 'send.mail', value: 'feedback-smtp.eu-west-1.amazonses.com', priority: 10 },
                { type: 'TXT', name: 'send.mail', value: 'v=spf1 include:amazonses.com ~all', priority: null },
            ],
            lastCheckedAt: null,
        })
    })

    it.each([
        ['not a domain', 'domainInvalid'],
        ['mail.rerun.build', 'domainReserved'],
        ['nordlys.rerun.work', 'domainReserved'],
        ['pages.rerun.site', 'domainReserved'],
    ])('refuses %s', async (domain, code) => {
        await expect(setOrganizationEmailDomain(ours(), domain)).rejects.toMatchObject({ code })
        expect(resend().domains.create).not.toHaveBeenCalled()
    })

    it('keeps a single one per organization, and a domain to whoever set it first', async () => {
        await setOrganizationEmailDomain(ours(), DOMAIN)
        await expect(setOrganizationEmailDomain(ours(), DOMAIN)).rejects.toMatchObject({ code: 'domainAlreadyAdded' })
        await expect(setOrganizationEmailDomain(ours(), 'mail.other.no')).rejects.toMatchObject({ code: 'emailDomainAlreadySet' })
        await expect(setOrganizationEmailDomain(theirs(), DOMAIN)).rejects.toMatchObject({ code: 'domainTaken' })
        expect(resend().domains.create).toHaveBeenCalledOnce()
    })

    it('says a domain Resend already holds is taken, and fails on anything else Resend refuses', async () => {
        refuse = 'The domain mail.nordlys.no has been registered already.'
        await expect(setOrganizationEmailDomain(ours(), DOMAIN)).rejects.toMatchObject({ code: 'domainTaken' })
        refuse = 'Too many domains'
        await expect(setOrganizationEmailDomain(ours(), DOMAIN)).rejects.toThrow('Too many domains')
        expect(world.rows('organization_email_domains')).toHaveLength(0)
    })

    it('is not available without the key that adds domains', async () => {
        mocks.resend = null
        await expect(setOrganizationEmailDomain(ours(), DOMAIN)).rejects.toMatchObject({ code: 'emailDomainsUnavailable' })
    })
})

describe('checking it', () => {
    it('sends the emails of every workspace from it once Resend verified it, and no longer once it failed', async () => {
        await setOrganizationEmailDomain(ours(), DOMAIN)
        expect((await organizationBrandOfWorkspace(CLIENT))?.emailDomain).toBeNull()

        resendSays('verified')
        await check()
        expect(resend().domains.verify).toHaveBeenCalledOnce()
        expect(row()).toMatchObject({ status: 'verified', problem: null })
        expect((await organizationBrandOfWorkspace(CLIENT))?.emailDomain).toBe(DOMAIN)

        resendSays('failed')
        await check()
        expect(row()).toMatchObject({ status: 'error', problem: 'records' })
        expect((await organizationBrandOfWorkspace(CLIENT))?.emailDomain).toBeNull()
    })

    it('does not ask Resend again within seconds of the last check', async () => {
        await setOrganizationEmailDomain(ours(), DOMAIN)
        await check()
        await checkOrganizationEmailDomain(ours())
        expect(resend().domains.get).toHaveBeenCalledOnce()
    })

    it('answers like a missing domain for an organization that has none', async () => {
        await expect(checkOrganizationEmailDomain(ours())).rejects.toMatchObject({ code: 'domainNotFound' })
        expect(await readOrganizationEmailDomain(theirs())).toBeNull()
    })
})

describe('what Resend says', () => {
    it.each([
        ['pending', 'verified', 'verified', null],
        ['pending', 'failed', 'error', 'records'],
        ['pending', 'temporary_failure', 'pending', 'records'],
        ['verified', 'temporary_failure', 'verified', null],
        ['verified', 'pending', 'verified', null],
        ['error', 'pending', 'pending', null],
        ['verified', 'not_found', 'error', 'removed'],
    ] as const)('takes a %s domain Resend calls %s for %s', (status, resendStatus, next, problem) => {
        expect(nextEmailDomainState(status, resendStatus)).toEqual({ status: next, problem })
    })
})

describe('the hourly check', () => {
    it('follows the domains sent from and the recent ones waiting, without asking Resend to look again', async () => {
        await setOrganizationEmailDomain(ours(), DOMAIN)
        await setOrganizationEmailDomain(theirs(), 'mail.havre.fr')
        resendSays('verified')
        const sweep = await checkOrganizationEmailDomains(world.client as never)
        expect(sweep).toEqual({ checked: 2, verified: [DOMAIN], lost: [], failed: [] })
        expect(resend().domains.verify).not.toHaveBeenCalled()
    })

    it('does nothing without the key', async () => {
        mocks.resend = null
        expect(await checkOrganizationEmailDomains(world.client as never)).toEqual({ checked: 0, verified: [], lost: [], failed: [] })
    })
})

describe('removing it', () => {
    it('lets Resend forget it, and the emails go back to the shared address', async () => {
        await setOrganizationEmailDomain(ours(), DOMAIN)
        resendSays('verified')
        await check()
        await removeOrganizationEmailDomain(ours())
        expect(onResend.size).toBe(0)
        expect(world.rows('organization_email_domains')).toHaveLength(0)
        expect((await organizationBrandOfWorkspace(CLIENT))?.emailDomain).toBeNull()
    })

    it('leaves nothing on Resend when the organization goes', async () => {
        await setOrganizationEmailDomain(ours(), DOMAIN)
        await releaseOrganizationEmailDomain(world.client as never, NORDLYS)
        expect(onResend.size).toBe(0)
        await expect(releaseOrganizationEmailDomain(world.client as never, HAVRE)).resolves.toBeUndefined()
    })
})
