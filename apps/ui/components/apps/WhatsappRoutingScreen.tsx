'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import type { CountryCode } from 'libphonenumber-js/min'
import { useTranslations } from 'next-intl'
import type { RoutingCoworker, SenderRoute, SenderRoutingView, UnlistedRoute } from '@/app/api/_services/sender-routes.service'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PanelScroller } from '@/components/ui/panel-list'
import { PANEL_CARD } from '@/components/ui/panel-row'
import { PhoneNumberInput } from '@/components/ui/phone-number-input'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { AlertCircleIcon, ArrowRightIcon, PlusIcon, XIcon } from '@/lib/icons'
import { countryOfTyped, formatE164, toE164 } from '@/lib/phone/normalize'
import { cn } from '@/lib/utils'
import { AccountAvatar } from './PaidAppViews'

const MIN_DIGITS = 7
const EVERYONE = 'everyone'
const NOBODY = 'nobody'

export type NewSender = { number: string; name: string | null; agentId: string }

type WhatsappRoutingScreenProps = {
    routing: SenderRoutingView | null
    defaultCountry: CountryCode
    // The row being saved: a route's id, 'add' or 'unlisted'.
    pending: string | null
    error: string | null
    onAdd: (sender: NewSender) => Promise<boolean>
    onRouteAgent: (route: SenderRoute, agentId: string) => void
    onRemove: (route: SenderRoute) => void
    onUnlisted: (unlisted: UnlistedRoute) => void
}

// Who answers on a WhatsApp number the whole team shares: each sender listed wakes their coworker,
// anyone else the default one. Every choice is saved as it is made.
export function WhatsappRoutingScreen({ routing, defaultCountry, pending, error, onAdd, onRouteAgent, onRemove, onUnlisted }: WhatsappRoutingScreenProps) {
    const t = useTranslations('dialogs.whatsappPro.routing')
    if (!routing)
        return error ? (
            <div className="p-4">
                <RoutingError error={error} />
            </div>
        ) : (
            <RoutingSkeleton />
        )
    const { coworkers, unlisted } = routing

    return (
        <PanelScroller className="space-y-4 p-4">
            {error && <RoutingError error={error} />}
            <Field label={t('senders')}>
                <div className="space-y-1.5">
                    {routing.senders.map(route => {
                        const name = route.name ?? formatE164(route.number)
                        return (
                            <RoutingCard key={route.id} leading={<SenderLine name={name} number={route.name ? formatE164(route.number) : null} />}>
                                <CoworkerSelect label={t('coworkerOf', { name })} coworkers={coworkers} value={route.agentId} disabled={pending === route.id} onChange={agentId => onRouteAgent(route, agentId)} />
                                <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" aria-label={t('remove', { name })} disabled={pending === route.id} onClick={() => onRemove(route)}>
                                    <XIcon />
                                </Button>
                            </RoutingCard>
                        )
                    })}
                    {coworkers.length > 0 && <AddSender coworkers={coworkers} defaultCountry={defaultCountry} pending={pending === 'add'} onAdd={onAdd} />}
                </div>
            </Field>
            <Field label={t('anyoneElse')}>
                <RoutingCard
                    leading={
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="text-sm font-medium">{t('unlistedTitle')}</span>
                            <span className="text-xs text-muted-foreground">{t('unlistedHint')}</span>
                        </span>
                    }
                    fullWidthOnMobile
                >
                    <CoworkerSelect
                        label={t('unlistedTitle')}
                        coworkers={coworkers}
                        value={unlisted.kind === 'agent' ? unlisted.agentId : unlisted.kind}
                        disabled={pending === 'unlisted'}
                        onChange={value => onUnlisted(value === EVERYONE || value === NOBODY ? { kind: value } : { kind: 'agent', agentId: value })}
                        extra={
                            <>
                                <SelectSeparator />
                                <SelectItem value={EVERYONE}>{t('everyone')}</SelectItem>
                                <SelectItem value={NOBODY}>{t('nobody')}</SelectItem>
                            </>
                        }
                    />
                    <span className="size-8 shrink-0 max-sm:hidden" />
                </RoutingCard>
            </Field>
        </PanelScroller>
    )
}

function RoutingError({ error }: { error: string }) {
    return (
        <Alert variant="danger">
            <AlertCircleIcon />
            <AlertDescription>{error}</AlertDescription>
        </Alert>
    )
}

// What is routed on the left, the arrow, then who it goes to. On a phone the choice goes under it.
function RoutingCard({ leading, fullWidthOnMobile = false, children }: { leading: ReactNode; fullWidthOnMobile?: boolean; children: ReactNode }) {
    return (
        <div className={cn(PANEL_CARD, 'flex flex-col gap-2 p-3 sm:flex-row sm:items-center')}>
            <div className="flex min-w-0 flex-1">{leading}</div>
            <div className={cn('flex items-center gap-2', !fullWidthOnMobile && 'max-sm:ps-10.5')}>
                <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground max-sm:hidden rtl:rotate-180" />
                {children}
            </div>
        </div>
    )
}

function SenderLine({ name, number }: { name: string; number: string | null }) {
    return (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <AccountAvatar name={name} />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{name}</span>
                {number && (
                    <span className="truncate text-xs text-muted-foreground tabular-nums" dir="ltr">
                        {number}
                    </span>
                )}
            </span>
        </div>
    )
}

type CoworkerSelectProps = { label: string; coworkers: RoutingCoworker[]; value: string; placeholder?: string; disabled?: boolean; onChange: (value: string) => void; extra?: ReactNode; className?: string }

function CoworkerSelect({ label, coworkers, value, placeholder, disabled, onChange, extra, className }: CoworkerSelectProps) {
    return (
        <Select value={value} onValueChange={onChange} disabled={disabled}>
            <SelectTrigger size="sm" className={cn('w-full min-w-0 sm:w-48', className)} aria-label={label}>
                <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
                {coworkers.map(coworker => (
                    <SelectItem key={coworker.id} value={coworker.id}>
                        <span className="flex min-w-0 items-center gap-2">
                            <AgentBuddy agentId={coworker.id} size={18} animated={false} facing="right" />
                            <span className="truncate">{coworker.name}</span>
                        </span>
                    </SelectItem>
                ))}
                {extra}
            </SelectContent>
        </Select>
    )
}

// A number to add, with the name the team knows its sender by and the coworker who answers them. The
// coworker is never guessed: picking one gives it the number, so only the admin's choice may.
function AddSender({ coworkers, defaultCountry, pending, onAdd }: { coworkers: RoutingCoworker[]; defaultCountry: CountryCode; pending: boolean; onAdd: (sender: NewSender) => Promise<boolean> }) {
    const t = useTranslations('dialogs.whatsappPro.routing')
    const [open, setOpen] = useState(false)
    const [number, setNumber] = useState('')
    const [name, setName] = useState('')
    const [agentId, setAgentId] = useState('')
    const [country, setCountry] = useState<CountryCode>(defaultCountry)
    const [invalid, setInvalid] = useState(false)
    const [coworkerMissing, setCoworkerMissing] = useState(false)

    if (!open) {
        return (
            <button
                type="button"
                onClick={() => setOpen(true)}
                className="flex w-full items-center gap-2.5 rounded-md border border-dashed px-3 py-2 text-start text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
            >
                <PlusIcon className="size-4" />
                {t('addSender')}
            </button>
        )
    }

    const reset = () => {
        setNumber('')
        setName('')
        setAgentId('')
        setInvalid(false)
        setCoworkerMissing(false)
        setOpen(false)
    }

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        if (pending) return
        const e164 = toE164(number, countryOfTyped(number, country))
        setInvalid(!e164)
        setCoworkerMissing(!agentId)
        if (e164 && agentId && (await onAdd({ number: e164, name: name.trim() || null, agentId }))) reset()
    }

    return (
        <form onSubmit={submit} className="space-y-2 rounded-md border p-3">
            <PhoneNumberInput
                label={t('number')}
                autoFocus
                value={number}
                onChange={value => {
                    setInvalid(false)
                    setNumber(value)
                }}
                country={country}
                onCountryChange={setCountry}
            />
            {invalid && <p className="text-[11px] text-destructive">{t('invalidNumber')}</p>}
            <Field label={t('name')}>
                <Input value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder={t('namePlaceholder')} />
            </Field>
            <Field label={t('answeredBy')}>
                <CoworkerSelect
                    label={t('answeredBy')}
                    coworkers={coworkers}
                    value={agentId}
                    placeholder={t('pickCoworker')}
                    className="sm:w-full"
                    onChange={value => {
                        setCoworkerMissing(false)
                        setAgentId(value)
                    }}
                />
            </Field>
            {coworkerMissing && <p className="text-[11px] text-destructive">{t('coworkerMissing')}</p>}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={reset}>
                    {t('cancel')}
                </Button>
                <Button type="submit" size="sm" loading={pending} disabled={number.replace(/\D/g, '').length < MIN_DIGITS}>
                    {t('add')}
                </Button>
            </div>
        </form>
    )
}

function RoutingSkeleton() {
    return (
        <div className="space-y-4 p-4">
            <div className="space-y-1.5">
                <Skeleton className="h-3 w-16" />
                {[0, 1].map(index => (
                    <div key={index} className="flex items-center gap-3 rounded-md border p-3">
                        <Skeleton className="size-8 rounded-full" />
                        <div className="flex-1 space-y-1.5">
                            <Skeleton className="h-3.5 w-24" />
                            <Skeleton className="h-2.5 w-32" />
                        </div>
                        <Skeleton className="h-8 w-48 max-sm:hidden" />
                    </div>
                ))}
            </div>
        </div>
    )
}
