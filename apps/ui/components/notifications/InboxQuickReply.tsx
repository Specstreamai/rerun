'use client'

import { CoworkerFace } from '@rerun/ui/inbox'
import { usePrefersReducedMotion } from '@rerun/ui/motion'
import { Button, GlassCheck } from '@rerun/ui/primitives'
import { shortRelativeTime } from '@rerun/ui/time'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

import { PeekScrollArea, useRoomToGrow } from '@/components/notifications/InboxPeekCard'
import { isAnswerable, PeekReceipt, PeekRequest, PeekSkeleton, usePeekAnswer } from '@/components/notifications/PendingRequestPeekBody'
import type { InboxItem } from '@/hooks/useInboxItems'
import { useInboxPeek } from '@/hooks/useInboxPeek'
import { useQuickReplyPass, type QuickReplyOutcome, type QuickReplyPass } from '@/hooks/useQuickReplyPass'
import { PEEK_STATUSES } from '@/lib/chat/pending-request-peek'
import { ArrowLeftIcon, ArrowRight, XIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { isTypingTarget } from '@/lib/typing-target'
import { useBoardStore } from '@/stores/board.store'

// Long enough to read who got what, short enough that the next request is the next thing on screen.
const RECEIPT_MS = 1000
const SLIDE_EASE = [0.22, 1, 0.36, 1] as const

type InboxQuickReplyProps = {
    /** The inbox as it is now: what was answered elsewhere drops out of the pass. */
    items: InboxItem[]
    anchor: 'bottom' | 'top'
    onBack: () => void
    onClose: () => void
    onOpenConversation: (item: InboxItem) => void
}

/** Every request that needs the reader, one after the other in the inbox's card: answer it, skip it, or open its conversation. */
export function InboxQuickReply({ items, anchor, onBack, onClose, onOpenConversation }: InboxQuickReplyProps) {
    const t = useTranslations('notifications.inbox.quickReply')
    const tPeek = useTranslations('notifications.inbox.peek')
    const pass = useQuickReplyPass(items)
    const maxHeight = useRoomToGrow(anchor)
    const reducedMotion = usePrefersReducedMotion()
    const frameRef = useRef<HTMLDivElement | null>(null)
    const setFrame = useCallback(
        (element: HTMLDivElement | null) => {
            frameRef.current = element
            maxHeight.ref(element)
        },
        [maxHeight]
    )
    // The keys of the pass work from the start, without a click into the card first, and still once a
    // request has slid out: a click on Skip left the focus on a button that went with it. Never taken from
    // a field: the pass moves on by itself, and what is typed in the chat must not turn into its keys.
    const reclaimFocus = useCallback(() => {
        const frame = frameRef.current
        const active = document.activeElement
        if (!frame || frame.contains(active) || isTypingTarget(active)) return
        frame.focus({ preventScroll: true })
    }, [])
    useEffect(reclaimFocus, [reclaimFocus])
    const busyRef = useRef(false)
    const setBusy = useCallback((busy: boolean) => {
        busyRef.current = busy
    }, [])
    const skip = useCallback(
        (id: string) => {
            if (!busyRef.current) pass.advance(id, 'skipped')
        },
        [pass]
    )
    const onKeyDown = useQuickReplyKeys(pass, skip)

    const { current } = pass
    const slide = reducedMotion ? { enter: { opacity: 0 }, center: { opacity: 1 }, exit: { opacity: 0 } } : { enter: { opacity: 0, x: 24 }, center: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -24 } }

    return (
        <div ref={setFrame} tabIndex={-1} onKeyDown={onKeyDown} style={{ maxHeight: maxHeight.value }} className="flex flex-col outline-none">
            <div className="flex shrink-0 items-center gap-2 p-3 pb-2">
                <Button size="icon-sm" variant="ghost" aria-label={t('backToInbox')} onClick={onBack}>
                    <ArrowLeftIcon className="size-3.5" />
                </Button>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{t('title')}</span>
                {!pass.done && (
                    <span aria-label={t('progressLabel', { position: pass.position + 1, total: pass.queue.length })} className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {t('progress', { position: pass.position + 1, total: pass.queue.length })}
                    </span>
                )}
                <Button size="icon-sm" variant="ghost" aria-label={tPeek('close')} onClick={onClose}>
                    <XIcon className="size-3.5" />
                </Button>
            </div>

            <AnimatePresence mode="wait" initial={false}>
                {pass.done || !current ? (
                    <motion.div key={`done:${pass.round}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="min-h-0 overflow-y-auto overscroll-contain">
                        <QuickReplyDone pass={pass} onBack={onBack} onOpenConversation={onOpenConversation} />
                    </motion.div>
                ) : (
                    <QuickReplySlide key={`${pass.round}:${current.id}`} id={current.id} variants={slide}>
                        <QuickReplyStep
                            item={current}
                            waits={pass.currentWaits}
                            onAdvance={pass.advance}
                            onBusyChange={setBusy}
                            onShown={reclaimFocus}
                            onOpenConversation={() => onOpenConversation(current)}
                            footer={busy => (
                                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
                                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => skip(current.id)} data-quick-reply="skip">
                                        {t('skip')}
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={() => onOpenConversation(current)}>
                                        {tPeek('openConversation')}
                                        <ArrowRight className="size-3.5" />
                                    </Button>
                                </div>
                            )}
                        />
                    </QuickReplySlide>
                )}
            </AnimatePresence>
        </div>
    )
}

type SlideVariants = Record<'enter' | 'center' | 'exit', { opacity: number; x?: number }>

// A request sliding out keeps its buttons on screen for a moment: inert, it takes no click, and the keys
// of the pass look only at the step that is not.
function QuickReplySlide({ id, variants, children }: { id: string; variants: SlideVariants; children: ReactNode }) {
    const present = useIsPresent()
    return (
        <motion.div data-quick-reply-step={id} inert={!present} variants={variants} initial="enter" animate="center" exit="exit" transition={{ duration: 0.22, ease: SLIDE_EASE }} className="relative flex min-h-0 flex-1 flex-col">
            {children}
        </motion.div>
    )
}

type QuickReplyStepProps = {
    item: InboxItem
    /** False once the request stopped waiting on its own: answered in another tab, by a teammate, or cancelled. */
    waits: boolean
    onAdvance: (id: string, outcome: QuickReplyOutcome) => void
    onBusyChange: (busy: boolean) => void
    /** Once on screen, the one before it gone. */
    onShown: () => void
    onOpenConversation: () => void
    footer: (busy: boolean) => ReactNode
}

// One request of the pass, read the way the inbox's card reads it, its answer sent the same way.
function QuickReplyStep({ item, waits, onAdvance, onBusyChange, onShown, onOpenConversation, footer }: QuickReplyStepProps) {
    const t = useTranslations('notifications.inbox.quickReply')
    const inForm = PEEK_STATUSES.has(item.status)
    const { peek, answer, decide } = useInboxPeek({ agentId: item.agentId, sessionId: item.id, engineSessionId: item.engineSessionId }, inForm)
    // Read when a timer fires: the pass hands a new callback whenever the inbox changes, which must not restart it.
    const advanceRef = useRef(onAdvance)
    useEffect(() => {
        advanceRef.current = onAdvance
    })
    const { phase, notice, attempt, submit, submitDecision } = usePeekAnswer({ answer, decide }, () => advanceRef.current(item.id, 'answered'), RECEIPT_MS)

    const pending = peek.state === 'ready' ? peek.peek.pending : null
    const readyWithNothing = peek.state === 'ready' && !pending && !peek.peek.proposal
    // Gone before it was answered here: it says so for a moment, sends nothing, and the pass moves on.
    const gone = phase.step === 'stale' || (phase.step === 'asking' && (!waits || readyWithNothing))
    const sent = phase.step === 'sent' || phase.step === 'decided'
    const busy = phase.step === 'sending' || sent || gone

    useEffect(() => onBusyChange(busy), [busy, onBusyChange])
    useEffect(onShown, [onShown])
    useEffect(() => {
        if (!gone) return
        const timer = setTimeout(() => advanceRef.current(item.id, 'gone'), RECEIPT_MS)
        return () => clearTimeout(timer)
    }, [gone, item.id])

    const waiting = pending && isAnswerable(pending) && phase.step === 'asking' && !gone ? pending : null

    return (
        <>
            {sent ? (
                <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="flex min-h-0 flex-col gap-3 overflow-y-auto px-3 pb-3">
                    <CoworkerLine item={item} />
                    <div className="flex flex-col gap-2">
                        <PeekReceipt phase={phase} pending={pending} agentId={item.agentId} agentName={item.agentName} />
                    </div>
                </motion.div>
            ) : (
                <div className="relative flex min-h-0 flex-1 flex-col">
                    <PeekScrollArea waiting={waiting}>
                        {widgetRef => (
                            <>
                                <CoworkerLine item={item} />
                                {!inForm ? (
                                    <WaitingInConversation item={item} label={t('waitingInConversation', { agent: item.agentName })} onOpenConversation={onOpenConversation} />
                                ) : peek.state === 'loading' ? (
                                    <PeekSkeleton />
                                ) : (
                                    <PeekRequest
                                        peek={peek}
                                        phase={gone ? { step: 'stale' } : phase}
                                        notice={notice}
                                        attempt={attempt}
                                        agentId={item.agentId}
                                        agentName={item.agentName}
                                        widgetRef={widgetRef}
                                        skippable={false}
                                        onSubmit={text => void submit(text)}
                                        onDecide={(id, decision) => void submitDecision(id, decision)}
                                        onDismiss={() => onAdvance(item.id, 'skipped')}
                                        onOpenConversation={onOpenConversation}
                                    />
                                )}
                            </>
                        )}
                    </PeekScrollArea>
                </div>
            )}
            {footer(busy)}
        </>
    )
}

// A pause that is no form (an update to read, a message to answer in words): its line, and the way to it.
function WaitingInConversation({ item, label, onOpenConversation }: { item: InboxItem; label: string; onOpenConversation: () => void }) {
    const tPeek = useTranslations('notifications.inbox.peek')
    return (
        <>
            {item.message && <p className="line-clamp-3 rounded-lg bg-muted/40 p-2.5 text-sm text-foreground/80">{item.message}</p>}
            <div className="flex flex-col items-start gap-3 rounded-lg border border-border p-3">
                <p className="text-sm text-muted-foreground">{label}</p>
                <Button size="sm" variant="outline" onClick={onOpenConversation}>
                    {tPeek('openConversation')}
                    <ArrowRight className="size-3.5" />
                </Button>
            </div>
        </>
    )
}

/** Who asks, from which Box, and how long ago. */
function CoworkerLine({ item, size = 32, className }: { item: InboxItem; size?: number; className?: string }) {
    const locale = useLocale()
    const box = useBoardStore(state => {
        const spaceId = state.agents.find(agent => agent.id === item.agentId)?.spaceId
        return spaceId ? (state.spaces.find(space => space.id === spaceId)?.name ?? null) : null
    })
    const details = [box, item.title, item.updatedAt && shortRelativeTime(item.updatedAt, locale)].filter(Boolean).join(' · ')
    return (
        <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
            <CoworkerFace agentId={item.agentId} size={size} />
            <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium text-foreground">{item.agentName}</span>
                {details && <span className="truncate text-xs text-muted-foreground">{details}</span>}
            </div>
        </div>
    )
}

/** The end of a pass: what was answered, and what still waits because it was skipped. */
function QuickReplyDone({ pass, onBack, onOpenConversation }: { pass: QuickReplyPass; onBack: () => void; onOpenConversation: (item: InboxItem) => void }) {
    const t = useTranslations('notifications.inbox.quickReply')
    const { answered, skipped, stillWaiting } = pass
    const which = answered > 0 && skipped > 0 ? 'both' : answered > 0 ? 'answered' : skipped > 0 ? 'skipped' : 'none'
    return (
        <div className="flex flex-col items-center gap-3 px-4 py-6 text-center">
            <GlassCheck size={56} />
            <div className="flex flex-col gap-1">
                <p className="text-base font-semibold text-foreground">{stillWaiting.length > 0 ? t('passDone') : t('allCaughtUp')}</p>
                {which !== 'none' && <p className="text-sm text-muted-foreground">{t('summary', { which, answered, skipped })}</p>}
            </div>
            {stillWaiting.length > 0 && (
                <div className="flex w-full max-w-sm flex-col gap-1 text-start">
                    <p className="px-1 text-xs text-muted-foreground">{t('stillWaiting')}</p>
                    {stillWaiting.map(item => (
                        <button key={item.id} type="button" onClick={() => onOpenConversation(item)} className="flex items-center gap-2 rounded-lg px-1 py-1.5 text-start transition-colors hover:bg-muted/60">
                            <CoworkerLine item={item} size={24} className="flex-1" />
                        </button>
                    ))}
                </div>
            )}
            <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" onClick={onBack}>
                    {t('backToInbox')}
                </Button>
                {stillWaiting.length > 0 && (
                    <Button size="sm" onClick={pass.goThroughStillWaiting}>
                        {t('goThroughSkipped')}
                    </Button>
                )}
            </div>
        </div>
    )
}

/**
 * The keys of a pass, on the card that holds it: a digit picks an option (Approve and Decline on an
 * approval), Enter sends, S skips. A field being typed in keeps its keys, and so does a focused button.
 * They act on the request on screen only, never on the one sliding out, and a held key acts once.
 */
function useQuickReplyKeys(pass: QuickReplyPass, skip: (id: string) => void) {
    return (event: KeyboardEvent<HTMLElement>) => {
        if (pass.done || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
        const target = event.target as HTMLElement
        if (isTypingTarget(target)) return
        const step = event.currentTarget.querySelector<HTMLElement>('[data-quick-reply-step]:not([inert])')
        const id = step?.dataset.quickReplyStep
        if (!step || !id) return
        const click = (selector: string) => {
            const element = step.querySelector<HTMLElement>(selector)
            if (!element || element.matches(':disabled')) return
            event.preventDefault()
            element.click()
        }
        if (event.key === 's' || event.key === 'S') {
            event.preventDefault()
            return skip(id)
        }
        if (event.key === 'Enter') {
            if (target.closest('button, a, [role=button]')) return
            return click('[data-hitl=next]')
        }
        const digit = Number(event.key)
        if (!Number.isInteger(digit) || digit < 1 || digit > 9) return
        if (step.querySelector('[data-hitl=approve]')) {
            if (digit === 1) click('[data-hitl=approve]')
            if (digit === 2) click('[data-hitl=decline]')
            return
        }
        click(`[data-hitl=option-${digit - 1}]`)
    }
}
