'use client'

import { useTranslations } from 'next-intl'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

import { confirmOrganizationCreditCheckoutAction } from '@/ee/actions/organization.actions'
import { useErrorText } from '@/hooks/useErrorText'
import { clearSearchParams } from '@/lib/clear-search-params'

import { useConsole } from './ConsoleProvider'

// Back from Stripe: the purchase is confirmed here rather than left to the webhook, so the reserve
// already holds it when the page shows.
export function CreditCheckoutReturn() {
    const t = useTranslations('organization.credit.buy')
    const errorText = useErrorText()
    const searchParams = useSearchParams()
    const router = useRouter()
    const { reload } = useConsole()
    const started = useRef(false)

    useEffect(() => {
        const sessionId = searchParams.get('session_id')
        if (searchParams.get('credit') !== 'success' || !sessionId || started.current) return
        started.current = true
        clearSearchParams('credit', 'session_id')
        void (async () => {
            const result = await confirmOrganizationCreditCheckoutAction(sessionId)
            if (!result.ok) return void toast.error(errorText(result))
            await reload()
            router.refresh()
            toast.success(t('addedTitle'), { description: t('addedBody', { count: result.credits }) })
        })()
    }, [searchParams, reload, router, t, errorText])
    return null
}
