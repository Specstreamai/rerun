'use client'

import { useState, type FormEvent } from 'react'
import { useTranslations } from 'next-intl'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { PanelScroller } from '@/components/ui/panel-list'
import { Textarea } from '@/components/ui/textarea'
import { ArrowRightIcon, ExternalLinkIcon, MessageSquareIcon, SendIcon, UserCheck } from '@/lib/icons'
import { StepHero, type AppPresentation } from './PaidAppViews'

export const SLACK_PRESENTATION: AppPresentation = {
    slug: 'slack',
    capabilities: [
        { icon: UserCheck, key: 'slackProfile' },
        { icon: MessageSquareIcon, key: 'slackThreads' },
        { icon: SendIcon, key: 'slackApprovals' },
    ],
}

const SLACK_APPS_PAGE = 'https://api.slack.com/apps'

// The configuration token is an admin's own, generated once per Slack on api.slack.com/apps.
export function SlackTokenScreen({ pending, error, teamName, onSubmit }: { pending: boolean; error: string | null; teamName: string | null; onSubmit: (pasted: string) => void }) {
    const t = useTranslations('dialogs.slackPro.token')
    const [pasted, setPasted] = useState('')
    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (pasted.trim()) onSubmit(pasted)
    }
    return (
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
            <PanelScroller className="space-y-4 p-4">
                {teamName && (
                    <Alert variant="info">
                        <AlertDescription>{t('renew', { team: teamName })}</AlertDescription>
                    </Alert>
                )}
                <ol className="space-y-3 text-sm">
                    <li className="flex gap-3">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums">1</span>
                        <span className="min-w-0 space-y-1.5">
                            <span className="block">{t('stepOpen')}</span>
                            <Button asChild size="sm" variant="outline">
                                <a href={SLACK_APPS_PAGE} target="_blank" rel="noreferrer">
                                    api.slack.com/apps
                                    <ExternalLinkIcon />
                                </a>
                            </Button>
                        </span>
                    </li>
                    <li className="flex gap-3">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums">2</span>
                        <span className="min-w-0">{t('stepGenerate')}</span>
                    </li>
                    <li className="flex gap-3">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums">3</span>
                        <span className="min-w-0">{t('stepPaste')}</span>
                    </li>
                </ol>
                <Field label={t('label')} htmlFor="slack-config-token" helperText={t('helper')}>
                    <Textarea id="slack-config-token" value={pasted} onChange={event => setPasted(event.target.value)} rows={3} autoComplete="off" spellCheck={false} className="font-mono text-xs break-all" placeholder="xoxe-1-…" />
                </Field>
                {error && <p className="text-xs text-destructive">{error}</p>}
                <p className="text-xs text-pretty text-muted-foreground">{t('freePlan')}</p>
            </PanelScroller>
            <footer className="flex justify-end border-t px-4 py-3">
                <Button type="submit" loading={pending} disabled={!pasted.trim()} className="max-sm:w-full">
                    {t('save')}
                </Button>
            </footer>
        </form>
    )
}

export type SlackCandidate = { id: string; name: string }

// The coworkers of the workspace not in Slack yet: one click creates the coworker's own app there.
export function SlackPickScreen({ candidates, pending, error, onPick }: { candidates: SlackCandidate[]; pending: string | null; error: string | null; onPick: (agentId: string) => void }) {
    const t = useTranslations('dialogs.slackPro.pick')
    return (
        <PanelScroller className="space-y-3 p-4">
            {error && <p className="text-xs text-destructive">{error}</p>}
            {candidates.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">{t('empty')}</p>
            ) : (
                <ul className="space-y-1.5">
                    {candidates.map(candidate => (
                        <li key={candidate.id}>
                            <button
                                type="button"
                                disabled={!!pending}
                                onClick={() => onPick(candidate.id)}
                                className="flex w-full items-center gap-3 rounded-md border p-3 text-start transition-colors hover:bg-accent/30 disabled:opacity-60"
                            >
                                <AgentBuddy agentId={candidate.id} size={32} animated={false} facing="right" />
                                <span className="min-w-0 flex-1 truncate text-sm font-medium">{candidate.name}</span>
                                {pending === candidate.id ? <span className="text-xs text-muted-foreground">{t('creating')}</span> : <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <p className="text-xs text-pretty text-muted-foreground">{t('freePlan')}</p>
        </PanelScroller>
    )
}

// The coworker's app exists in Slack: someone has to allow it there, which Slack does on its own page.
export function SlackAllowScreen({ agentId, name, authorizeUrl }: { agentId: string; name: string; authorizeUrl: string }) {
    const t = useTranslations('dialogs.slackPro.allow')
    return (
        <PanelScroller className="px-5 pb-6 sm:px-8">
            <StepHero visual={<AgentBuddy agentId={agentId} size={72} animated={false} />} title={t('title', { name })}>
                <p>{t('hint', { name })}</p>
                <Button asChild className="mt-4 max-sm:w-full">
                    <a href={authorizeUrl} target="_blank" rel="noreferrer">
                        {t('open', { name })}
                        <ExternalLinkIcon />
                    </a>
                </Button>
                <p className="mt-3 text-xs">{t('waiting', { name })}</p>
            </StepHero>
        </PanelScroller>
    )
}
