'use client'

import { Logo } from '@rerun/ui/logo'
import { useTranslations } from 'next-intl'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { checkOrganizationSlugAction, readOrganizationCheckoutAction, startOrganizationAction } from '@/ee/actions/organization-billing.actions'
import { CONSOLE_HOME } from '@/ee/lib/organizations/console-routes'
import { ClockIcon, InfoIcon, XIcon } from '@/lib/icons'

import { StartView, type StartValues } from './StartView'

type StartScreenProps = { initial: StartValues; canceled: boolean; rootDomain: string | null; email: string | null; closeHref: string }

export function StartScreen(props: StartScreenProps) {
    return (
        <StartView
            {...props}
            onCheckSlug={async slug => {
                const result = await checkOrganizationSlugAction(slug)
                return result.ok ? result.availability : null
            }}
            onStart={async values => {
                const result = await startOrganizationAction(values)
                if (result.ok) window.location.assign(result.url)
                return result
            }}
        />
    )
}

// A page of the sign-up that is not the form: one message and what to do next, centered.
function StartFrame({ closeHref, children }: { closeHref: string; children: ReactNode }) {
    const t = useTranslations('organization.start')
    return (
        <div className="flex h-dvh flex-col bg-card text-foreground">
            <header className="shrink-0 border-b border-border pt-[env(safe-area-inset-top)]">
                <div className="flex h-14 items-center gap-3 px-3 sm:px-5">
                    <Button variant="ghost" size="icon" asChild>
                        <Link href={closeHref} aria-label={t('close')}>
                            <XIcon />
                        </Link>
                    </Button>
                    <Logo aria-hidden className="size-6 shrink-0" />
                    <p className="min-w-0 flex-1 truncate text-sm font-medium">{t('title')}</p>
                </div>
            </header>
            <main className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-4 py-10 sm:items-center sm:py-14">
                <div className="w-full max-w-md space-y-6">{children}</div>
            </main>
        </div>
    )
}

export function OwnedView({ name, closeHref }: { name: string; closeHref: string }) {
    const t = useTranslations('organization.start.owned')
    return (
        <StartFrame closeHref={closeHref}>
            <h1 className="text-3xl font-medium tracking-tight text-balance break-words">{t('title', { name })}</h1>
            <p className="text-sm text-muted-foreground text-pretty">{t('description')}</p>
            <Button asChild>
                <Link href={CONSOLE_HOME}>{t('open')}</Link>
            </Button>
        </StartFrame>
    )
}

export type StartDoneState = 'pending' | 'slow' | 'canceled' | 'failed'

// Back from Stripe. `pending` while the organization is being opened, `slow` past the time it
// normally takes, `canceled` for a payment left, `failed` for a check that keeps failing.
export function StartDoneView({ state, retryHref, closeHref }: { state: StartDoneState; retryHref: string; closeHref: string }) {
    const t = useTranslations('organization.startDone')
    if (state === 'canceled')
        return (
            <StartFrame closeHref={closeHref}>
                <h1 className="text-3xl font-medium tracking-tight text-balance">{t('canceled.title')}</h1>
                <p className="text-sm text-muted-foreground">{t('canceled.description')}</p>
                <Button asChild>
                    <Link href={retryHref}>{t('canceled.back')}</Link>
                </Button>
            </StartFrame>
        )
    return (
        <StartFrame closeHref={closeHref}>
            <div className="space-y-2">
                <h1 className="text-3xl font-medium tracking-tight text-balance">{t('title')}</h1>
                <p className="text-sm text-muted-foreground text-pretty">{t('pending')}</p>
            </div>
            <div aria-hidden className="space-y-3 rounded-xl border border-border p-5">
                <div className="flex items-center gap-3">
                    <Skeleton className="size-10 rounded-lg" />
                    <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-2/3" />
                        <Skeleton className="h-3 w-1/2" />
                    </div>
                </div>
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-5/6" />
            </div>
            {(state === 'slow' || state === 'failed') && (
                <Alert variant="info" animated={false} glow={false}>
                    {state === 'slow' ? <ClockIcon /> : <InfoIcon />}
                    <AlertTitle>{t(`${state}.title`)}</AlertTitle>
                    <AlertDescription>
                        {t.rich(`${state}.description`, {
                            contact: chunks => (
                                <a href="mailto:help@rerun.build" className="underline underline-offset-4">
                                    {chunks}
                                </a>
                            ),
                        })}
                    </AlertDescription>
                </Alert>
            )}
        </StartFrame>
    )
}

const POLL_MS = 2_000
const SLOW_POLL_MS = 10_000
const SLOW_AFTER_MS = 30_000
const MAX_FAILURES = 5

// Asks the server every two seconds, then every ten once it is slow; the server opens the organization
// itself as soon as Stripe says the payment went through, without waiting for the webhook. A check that
// keeps failing stops asking: the page says to reload.
export function StartDoneScreen({ sessionId, initial, retryHref, closeHref }: { sessionId: string; initial: 'pending' | 'canceled'; retryHref: string; closeHref: string }) {
    const [state, setState] = useState<StartDoneState>(initial)
    useEffect(() => {
        if (initial !== 'pending') return
        const startedAt = Date.now()
        let failures = 0
        let stopped = false
        let timer: ReturnType<typeof setTimeout>
        const poll = async () => {
            const result = await readOrganizationCheckoutAction(sessionId).catch(() => null)
            if (stopped) return
            if (result?.ok && result.state === 'ready') return window.location.assign(CONSOLE_HOME)
            if (result?.ok && result.state === 'canceled') return setState('canceled')
            failures = result?.ok ? 0 : failures + 1
            if (failures >= MAX_FAILURES) return setState('failed')
            const slow = Date.now() - startedAt > SLOW_AFTER_MS
            setState(slow ? 'slow' : 'pending')
            timer = setTimeout(poll, slow ? SLOW_POLL_MS : POLL_MS)
        }
        timer = setTimeout(poll, POLL_MS)
        return () => {
            stopped = true
            clearTimeout(timer)
        }
    }, [initial, sessionId])
    return <StartDoneView state={state} retryHref={retryHref} closeHref={closeHref} />
}
