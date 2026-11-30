import { isWhiteLabel } from '@rerun/contracts'
import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { notFound, redirect } from 'next/navigation'

import { AuthorizationError } from '@/app/api/_auth/errors'
import { StartDoneScreen } from '@/ee/components/organization/start/StartScreens'
import { CONSOLE_HOME, START_PATH } from '@/ee/lib/organizations/console-routes'
import { readOrganizationCheckout } from '@/ee/services/organization-signup.service'
import { getBrand } from '@/lib/brand/server'
import { AppError } from '@/lib/i18n/action-error'
import { routes } from '@/lib/routes'
import { ORGANIZATIONS_ENABLED } from '@rerun/cloud/organizations'

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations('organization.startDone')
    return { title: t('title'), robots: { index: false, follow: false } }
}

// Where Stripe sends the agency once it paid. The organization is opened here when Stripe says the
// payment went through, so the console opens at once; the page keeps asking while it is not.
export default async function StartDonePage({ searchParams }: { searchParams: Promise<{ session_id?: string | string[] }> }) {
    if (!ORGANIZATIONS_ENABLED || isWhiteLabel(await getBrand())) notFound()
    const sessionId = (await searchParams).session_id
    if (typeof sessionId !== 'string') notFound()

    let outcome
    try {
        outcome = await readOrganizationCheckout(sessionId)
    } catch (err) {
        if (err instanceof AuthorizationError) redirect(`${routes.auth}?next=${encodeURIComponent(`${START_PATH}/done?session_id=${sessionId}`)}`)
        if (err instanceof AppError) notFound()
        throw err
    }
    if (outcome.state === 'ready') redirect(`${CONSOLE_HOME}?welcome=1`)
    const retryHref = outcome.state === 'canceled' && outcome.workspaces ? `${START_PATH}?workspaces=${outcome.workspaces}` : START_PATH
    return <StartDoneScreen sessionId={sessionId} initial={outcome.state} retryHref={retryHref} closeHref={routes.home} />
}
