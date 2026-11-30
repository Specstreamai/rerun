import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { notFound } from 'next/navigation'

import { BillingScreen } from '@/ee/components/organization/BillingScreen'
import { openConsole } from '@/ee/lib/organizations/console.server'
import { loadOrganizationBilling } from '@/ee/services/organization-billing.service'

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations('organization.billing')
    return { title: t('title') }
}

// What the organization pays Rerun is its owners' business: an admin has no tab for it.
export default async function BillingPage() {
    const ctx = await openConsole()
    if (ctx.role !== 'owner') notFound()
    return <BillingScreen initial={{ billing: await loadOrganizationBilling(ctx) }} />
}
