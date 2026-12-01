'use client'

import { TextShimmer } from '@rerun/ui'
import { Badge, IconBadge, Stripes } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'

import { AlertTriangleIcon, CheckIcon, XIcon } from '@/lib/icons'
import { CONNECTION_STEPS, PROBLEM_STEP, type ConnectionProblem, type ConnectionStep } from '@/lib/services/connection-test'
import { cn } from '@/lib/utils'

// `step`: the index of the step under way. `params` fills the reason of a failure ({name}, {host}…).
export type ConnectionTestState = { phase: 'testing'; step: number } | { phase: 'done'; problem: ConnectionProblem | null; host: string | null; toolCount: number | null; params: Record<string, string> }

type Tone = 'neutral' | 'success' | 'danger' | 'warning'

const STRIPE: Record<Tone, string> = {
    neutral: 'var(--stripes-ink)',
    success: 'rgb(52 211 153 / 0.1)',
    danger: 'rgb(248 113 113 / 0.1)',
    warning: 'rgb(245 158 11 / 0.12)',
}

const TITLE_COLOR: Record<Tone, string> = { neutral: 'text-muted-foreground', success: 'text-emerald-500', danger: 'text-destructive', warning: 'text-amber-500' }

const STAGGER_MS = 160

function reachedOf(state: ConnectionTestState): number {
    if (state.phase === 'testing') return state.step
    return state.problem ? CONNECTION_STEPS.indexOf(PROBLEM_STEP[state.problem]) : CONNECTION_STEPS.length
}

function toneOf(state: ConnectionTestState): Tone {
    if (state.phase === 'testing') return 'neutral'
    if (!state.problem) return 'success'
    return state.problem === 'outage' ? 'warning' : 'danger'
}

// The field a failure points at: the key, or the address of a custom server nobody answers at.
export function faultyFieldOf(state: ConnectionTestState | null): 'secret' | 'url' | null {
    if (state?.phase !== 'done' || !state.problem) return null
    if (state.problem === 'unreachable') return 'url'
    return state.problem === 'outage' ? null : 'secret'
}

type StepState = 'passed' | 'failed' | 'warning' | 'running'

function StepBadge({ state, className }: { state: StepState; className?: string }) {
    if (state === 'running') return <IconBadge tone="neutral" animated className={className} />
    if (state === 'passed') return <IconBadge tone="green" icon={CheckIcon} className={className} />
    if (state === 'failed') return <IconBadge tone="red" icon={XIcon} className={className} />
    return <IconBadge tone="yellow" icon={AlertTriangleIcon} className={className} />
}

// Key, then server, then tools: the rows come in as the test reaches them and stop at the one that
// failed, so the person sees where it broke.
export function ConnectionTestSteps({ state }: { state: ConnectionTestState }) {
    const t = useTranslations('services.connectionTest')
    const done = state.phase === 'done'
    const problem = done ? state.problem : null
    const reached = reachedOf(state)
    const shown = Math.min(done ? reached + 1 : state.step + 1, CONNECTION_STEPS.length)
    const tone = toneOf(state)
    const failedStep = problem ? PROBLEM_STEP[problem] : null
    const params = done ? state.params : {}

    const valueOf = (step: ConnectionStep): string => {
        if (!done) return step === 'key' ? t('value.key') : ''
        if (step === 'key') return t('value.key')
        if (step === 'server') return state.host ?? ''
        return state.toolCount === null ? '' : String(state.toolCount)
    }
    const runningStep = CONNECTION_STEPS[Math.min(reached, CONNECTION_STEPS.length - 1)]
    const status = !done ? t(`running.${runningStep}`) : problem ? `${t(`problem.${problem}.title`, params)} ${t(`problem.${problem}.detail`, params)}` : t('passed')

    return (
        <div className="overflow-hidden rounded-lg border border-border">
            <p className="sr-only" role="status" aria-live="polite">
                {status}
            </p>
            <div className="relative flex items-center gap-2 overflow-hidden px-3 py-2 text-xs" aria-hidden>
                <Stripes color={STRIPE[tone]} band={6} period={12} />
                {tone === 'neutral' ? <TextShimmer className="relative font-medium">{t('title.testing')}</TextShimmer> : <span className={cn('relative font-medium', TITLE_COLOR[tone])}>{t(`title.${tone}`)}</span>}
                <span className="relative ms-auto text-muted-foreground tabular-nums">
                    {reached}/{CONNECTION_STEPS.length}
                </span>
            </div>
            <ul className="divide-y divide-border border-t border-border">
                {CONNECTION_STEPS.slice(0, shown).map((step, index) => {
                    const failed = step === failedStep
                    const passed = index < reached
                    const warning = failed && problem === 'outage'
                    const value = passed ? valueOf(step) : ''
                    return (
                        // A row plays its entrance once, at mount: those already on screen stay put, those the answer adds come in one after the other.
                        <li key={step} className="animate-in px-3 py-2 text-sm duration-300 fill-mode-both fade-in slide-in-from-top-1" style={{ animationDelay: `${index * STAGGER_MS}ms` }}>
                            <div className="flex min-w-0 items-center gap-2.5">
                                <StepBadge state={failed ? (warning ? 'warning' : 'failed') : passed ? 'passed' : 'running'} />
                                {failed || passed ? <span className="flex-1">{t(`step.${step}`)}</span> : <TextShimmer className="flex-1">{t(`running.${step}`)}</TextShimmer>}
                                {value && <span className="min-w-0 truncate text-xs text-muted-foreground">{value}</span>}
                            </div>
                            {failed && problem && (
                                <p className={cn('mt-0.5 ps-7.5 text-xs break-words', warning ? 'text-amber-500' : 'text-destructive')}>
                                    <span className="font-medium">{t(`problem.${problem}.title`, params)}</span> <span className="opacity-80">{t(`problem.${problem}.detail`, params)}</span>
                                </p>
                            )}
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}

export function ConnectionPassed({ name, toolCount }: { name: string; toolCount: number | null }) {
    const t = useTranslations('services.connectionTest')
    return (
        <div className="animate-in space-y-0.5 duration-300 fill-mode-both fade-in slide-in-from-top-1" style={{ animationDelay: `${CONNECTION_STEPS.length * STAGGER_MS}ms` }}>
            <p className="flex items-center gap-2.5 text-sm font-medium">
                <StepBadge state="passed" />
                {t('connected', { name })}
            </p>
            {toolCount !== null && <p className="ps-7.5 text-xs text-muted-foreground">{t('tools', { count: toolCount })}</p>}
        </div>
    )
}

// The status pill of the header a form sits under, while and after the test.
export function ConnectionTestBadge({ state }: { state: ConnectionTestState }) {
    const t = useTranslations('services.connectionTest.badge')
    if (state.phase === 'testing')
        return (
            <Badge size="xs" tone="neutral" shimmer>
                {t('testing')}
            </Badge>
        )
    if (!state.problem)
        return (
            <Badge size="xs" tone="green">
                {t('connected')}
            </Badge>
        )
    if (state.problem === 'outage')
        return (
            <Badge size="xs" tone="yellow">
                {t('notTested')}
            </Badge>
        )
    return (
        <Badge size="xs" tone="red">
            {t('notConnected')}
        </Badge>
    )
}

// How long the rows the answer adds take to come in, so a caller waits for them before moving on.
export const CONNECTION_REVEAL_MS = (CONNECTION_STEPS.length + 2) * STAGGER_MS + 300
