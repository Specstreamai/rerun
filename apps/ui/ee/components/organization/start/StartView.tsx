'use client'

import { formatAmount, PLAN_CURRENCY, WHITE_LABEL_MIN_WORKSPACES, WHITE_LABEL_SELF_SERVE_MAX, WHITE_LABEL_TIERS, whiteLabelMonthlyCents, whiteLabelWorkspaceCents } from '@rerun/contracts'
import { formatNumber } from '@rerun/i18n/format'
import { Logo } from '@rerun/ui/logo'
import { ScrollFade } from '@rerun/ui/primitives'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { isOrganizationName, ORGANIZATION_NAME_MAX } from '@/ee/lib/organizations/names'
import { suggestSlug } from '@/ee/lib/organizations/slugs'
import type { SlugAvailability } from '@/ee/services/organization-signup.service'
import { useErrorText } from '@/hooks/useErrorText'
import { CheckIcon, GlobeIcon, InfoIcon, LayoutGridIcon, UsersIcon, WalletIcon, XIcon } from '@/lib/icons'
import { landingUrl } from '@/lib/site'
import { cn } from '@/lib/utils'

import { CountStepper } from '../CountStepper'
import type { ConsoleResult } from '../types'

const FORM_ID = 'white-label-start'
const SLUG_CHECK_DELAY_MS = 350

export type StartValues = { name: string; slug: string; workspaces: number }

export type SlugCheck = 'idle' | 'checking' | SlugAvailability

type StartViewProps = {
    initial: StartValues
    // Back from a Checkout the agency left.
    canceled: boolean
    // `<slug>.<rootDomain>`, or the slug alone where organizations have no address of their own.
    rootDomain: string | null
    email: string | null
    closeHref: string
    onCheckSlug: (slug: string) => Promise<SlugAvailability | null>
    onStart: (values: StartValues) => Promise<ConsoleResult>
}

const clampWorkspaces = (count: number) => Math.min(WHITE_LABEL_SELF_SERVE_MAX, Math.max(WHITE_LABEL_MIN_WORKSPACES, Math.round(count) || WHITE_LABEL_MIN_WORKSPACES))

// The agency's own sign-up: a name, an address, how many client workspaces, the terms, then Stripe.
// The price follows the count as it is typed, and the slug is checked as it is typed too.
export function StartView({ initial, canceled, rootDomain, email, closeHref, onCheckSlug, onStart }: StartViewProps) {
    const t = useTranslations('organization.start')
    const errorText = useErrorText()
    const [name, setName] = useState(initial.name)
    const [slug, setSlug] = useState(initial.slug || suggestSlug(initial.name))
    const [slugEdited, setSlugEdited] = useState(!!initial.slug)
    const [workspaces, setWorkspaces] = useState(clampWorkspaces(initial.workspaces))
    const [accepted, setAccepted] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [starting, setStarting] = useState(false)
    const startingNow = useRef(false)
    const slugCheck = useSlugCheck(slug, onCheckSlug)

    const nameValid = isOrganizationName(name)
    const ready = nameValid && slugCheck === 'available' && accepted
    const reason = !nameValid ? t('missing.name') : slugCheck !== 'available' ? t('missing.slug') : !accepted ? t('missing.terms') : undefined

    const changeName = (value: string) => {
        setName(value)
        if (!slugEdited) setSlug(suggestSlug(value))
    }

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        if (!ready || startingNow.current) return
        startingNow.current = true
        setStarting(true)
        setError(null)
        const result = await onStart({ name: name.trim(), slug, workspaces })
        // On success the page is leaving for Stripe: the button stays busy until it is gone.
        if (!result.ok) {
            startingNow.current = false
            setStarting(false)
            setError(errorText(result))
        }
    }

    return (
        <div className="flex h-dvh flex-col bg-card text-foreground">
            <header className="shrink-0 border-b border-border pt-[env(safe-area-inset-top)]">
                <div className="flex h-14 items-center gap-3 px-3 sm:px-5">
                    <Link href={closeHref} aria-label={t('close')} className={buttonVariants({ variant: 'ghost', size: 'icon' })}>
                        <XIcon />
                    </Link>
                    <Logo aria-hidden className="size-6 shrink-0" />
                    <p className="min-w-0 flex-1 truncate text-sm font-medium">{t('title')}</p>
                    <TooltipDisabledReason reason={reason} className="max-sm:hidden">
                        <Button type="submit" form={FORM_ID} loading={starting} disabled={!ready}>
                            {t('submit')}
                        </Button>
                    </TooltipDisabledReason>
                </div>
            </header>
            <main className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <ScrollFade className="min-h-0">
                    <div className="mx-auto w-full max-w-md px-4 py-8 sm:py-14">
                        <form id={FORM_ID} onSubmit={submit} className="space-y-6">
                            <div className="space-y-2">
                                <h1 className="text-3xl font-medium tracking-tight text-balance">{t('question')}</h1>
                                <p className="text-sm text-muted-foreground text-pretty">{t('lead')}</p>
                            </div>
                            {canceled && (
                                <Alert variant="warning" animated={false} glow={false}>
                                    <InfoIcon />
                                    <AlertTitle>{t('canceled.title')}</AlertTitle>
                                    <AlertDescription>{t('canceled.description')}</AlertDescription>
                                </Alert>
                            )}
                            <Field label={t('name')} htmlFor="white-label-name" helperText={t('nameHelper')} error={name && !nameValid ? t('nameInvalid', { max: ORGANIZATION_NAME_MAX }) : undefined}>
                                <Input id="white-label-name" autoFocus required maxLength={ORGANIZATION_NAME_MAX + 10} placeholder={t('namePlaceholder')} value={name} onChange={event => changeName(event.target.value)} />
                            </Field>
                            <SlugField
                                slug={slug}
                                check={slugCheck}
                                rootDomain={rootDomain}
                                onChange={value => {
                                    setSlugEdited(true)
                                    setSlug(value.toLowerCase())
                                }}
                            />
                            <WorkspacesField workspaces={workspaces} onChange={setWorkspaces} />
                            <div className="lg:hidden">
                                <Summary workspaces={workspaces} />
                            </div>
                            <TermsField accepted={accepted} onChange={setAccepted} />
                            {error && <p className="text-sm text-destructive">{error}</p>}
                            <TooltipDisabledReason reason={reason} className="w-full sm:hidden">
                                <Button type="submit" className="w-full" loading={starting} disabled={!ready}>
                                    {t('submit')}
                                </Button>
                            </TooltipDisabledReason>
                            {email && <p className="text-xs text-muted-foreground">{t('signedInAs', { email })}</p>}
                        </form>
                    </div>
                </ScrollFade>
                <ScrollFade className="hidden min-h-0 bg-muted/60 lg:block">
                    <div className="mx-auto w-full max-w-md px-8 py-14">
                        <Summary workspaces={workspaces} />
                    </div>
                </ScrollFade>
            </main>
        </div>
    )
}

function useSlugCheck(slug: string, check: (slug: string) => Promise<SlugAvailability | null>): SlugCheck {
    const [state, setState] = useState<{ slug: string; result: SlugCheck }>({ slug: '', result: 'idle' })
    const latest = useRef(check)
    useEffect(() => {
        latest.current = check
    })
    useEffect(() => {
        if (!slug) return
        let left = false
        const timer = setTimeout(async () => {
            const answer = await latest.current(slug).catch(() => null)
            if (!left) setState({ slug, result: answer ?? 'idle' })
        }, SLUG_CHECK_DELAY_MS)
        return () => {
            left = true
            clearTimeout(timer)
        }
    }, [slug])
    if (!slug) return 'idle'
    return state.slug === slug ? state.result : 'checking'
}

function SlugField({ slug, check, rootDomain, onChange }: { slug: string; check: SlugCheck; rootDomain: string | null; onChange: (slug: string) => void }) {
    const t = useTranslations('organization.start')
    const problem = check === 'taken' || check === 'reserved' || check === 'invalid' ? t(`slugStates.${check}`) : undefined
    const helper = check === 'available' ? t('slugStates.available') : check === 'checking' ? t('slugStates.checking') : t('slugHelper')
    return (
        <Field label={t('slug')} htmlFor="white-label-slug" error={problem} helperText={problem ? undefined : helper}>
            <div className={cn('flex h-10 items-center overflow-hidden rounded-lg border border-input bg-background focus-within:ring-2 focus-within:ring-ring/40', problem && 'border-destructive')}>
                <input
                    id="white-label-slug"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="url"
                    maxLength={40}
                    value={slug}
                    aria-invalid={!!problem}
                    onChange={event => onChange(event.target.value)}
                    className="h-full min-w-0 flex-1 bg-transparent ps-3 text-sm outline-none"
                />
                {rootDomain && <span className="shrink-0 pe-3 text-sm text-muted-foreground">.{rootDomain}</span>}
                {check === 'available' && <CheckIcon aria-hidden className="me-3 size-4 shrink-0 text-emerald-500" />}
            </div>
        </Field>
    )
}

function WorkspacesField({ workspaces, onChange }: { workspaces: number; onChange: (count: number) => void }) {
    const t = useTranslations('organization.start')
    const locale = useLocale()
    return (
        <Field label={t('workspaces')} htmlFor="white-label-workspaces" helperText={t('workspacesHelper', { min: WHITE_LABEL_MIN_WORKSPACES, max: WHITE_LABEL_SELF_SERVE_MAX })}>
            <div className="space-y-3">
                <CountStepper id="white-label-workspaces" value={workspaces} min={WHITE_LABEL_MIN_WORKSPACES} max={WHITE_LABEL_SELF_SERVE_MAX} labels={{ fewer: t('fewer'), more: t('more') }} onChange={onChange} />
                <div role="group" aria-label={t('stops')} className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
                    {WHITE_LABEL_TIERS.map(tier => (
                        <button
                            key={tier.from}
                            type="button"
                            aria-pressed={tier.from === workspaces}
                            onClick={() => onChange(tier.from)}
                            className={cn('h-9 rounded-md border text-sm tabular-nums transition-colors', tier.from === workspaces ? 'border-foreground bg-foreground font-medium text-background' : 'border-input text-muted-foreground hover:bg-muted hover:text-foreground')}
                        >
                            {formatNumber(tier.from, locale)}
                        </button>
                    ))}
                </div>
                <p className="text-xs text-muted-foreground">
                    {t.rich('moreThanMax', {
                        max: WHITE_LABEL_SELF_SERVE_MAX,
                        call: chunks => (
                            <a href={landingUrl('/white-label')} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
                                {chunks}
                            </a>
                        ),
                    })}
                </p>
            </div>
        </Field>
    )
}

function TermsField({ accepted, onChange }: { accepted: boolean; onChange: (accepted: boolean) => void }) {
    const t = useTranslations('organization.start')
    return (
        <label className="flex cursor-pointer items-start gap-3 text-sm text-muted-foreground">
            <Checkbox size="sm" checked={accepted} onCheckedChange={value => onChange(value === true)} className="mt-0.5 shrink-0" />
            <span>{t.rich('terms', { terms: chunks => <TermsLink href={landingUrl('/terms')}>{chunks}</TermsLink>, partner: chunks => <TermsLink href={landingUrl('/white-label-terms')}>{chunks}</TermsLink> })}</span>
        </label>
    )
}

function TermsLink({ href, children }: { href: string; children: ReactNode }) {
    return (
        <a href={href} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
            {children}
        </a>
    )
}

const INCLUDED = [
    { id: 'brand', icon: GlobeIcon },
    { id: 'clients', icon: LayoutGridIcon },
    { id: 'team', icon: UsersIcon },
    { id: 'credit', icon: WalletIcon },
] as const

// What the count costs, every workspace at the price the total reaches.
export function Summary({ workspaces }: { workspaces: number }) {
    const t = useTranslations('organization.start.summary')
    const locale = useLocale()
    const workspaceCents = whiteLabelWorkspaceCents(workspaces)
    const totalCents = whiteLabelMonthlyCents(workspaces)
    const money = (cents: number) => formatAmount(cents, PLAN_CURRENCY, locale)
    const saving = Math.round((1 - workspaceCents / WHITE_LABEL_TIERS[0]!.cents) * 100)
    return (
        <section aria-label={t('title')} className="space-y-6 rounded-xl border border-border bg-card p-5 sm:p-6">
            <div className="space-y-1">
                <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('perWorkspace')}</p>
                    {saving > 0 && <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{t('save', { percent: formatNumber(saving / 100, locale, { style: 'percent' }) })}</span>}
                </div>
                <p className="flex items-baseline gap-1.5">
                    <span className="text-4xl font-medium tracking-tight tabular-nums">{money(workspaceCents)}</span>
                    <span className="text-sm text-muted-foreground">{t('perMonth')}</span>
                </p>
            </div>
            <dl className="space-y-2 border-t border-border pt-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted-foreground">{t('line', { count: workspaces, price: money(workspaceCents) })}</dt>
                    <dd className="font-medium tabular-nums">{money(totalCents)}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                    <dt className="font-medium">{t('total')}</dt>
                    <dd className="text-lg font-medium tabular-nums">{money(totalCents)}</dd>
                </div>
            </dl>
            <p className="text-xs text-muted-foreground text-pretty">{t('terms')}</p>
            <ul className="space-y-3 border-t border-border pt-4">
                {INCLUDED.map(({ id, icon: Icon }) => (
                    <li key={id} className="flex items-start gap-3 text-sm">
                        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <span>{t(`included.${id}`)}</span>
                    </li>
                ))}
            </ul>
        </section>
    )
}
