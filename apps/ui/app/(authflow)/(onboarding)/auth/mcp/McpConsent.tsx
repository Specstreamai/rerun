'use client'

import { accessOf, CUSTOM_KEY_START, grantsNothing, KeyAccessPicker, type KeyAccessType } from '@/components/dialogs/KeyAccessPicker'
import { OnboardingHeading, OnboardingPage, OnboardingStepLayout } from '@/components/onboarding/OnboardingPage'
import { LazyShowcase } from '@/components/onboarding/panels/LazyPanels'
import { Button } from '@/components/ui/button'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { writeAuthReturnCookie } from '@/lib/auth/auth-return'
import type { ToolAccess } from '@/lib/mcp/key-access'
import { cn } from '@/lib/utils'
import { createClient } from '@/supabase/client'
import { BorderBeam } from '@rerun/ui'
import { ScrollFade, Skeleton } from '@rerun/ui/primitives'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { approveMcpAuthorization, type McpAuthorization } from './actions'

export type ConsentWorkspace = { id: number; name: string | null; entitled: boolean }

type Props = { authorization: McpAuthorization; client: string; host: string; denyUrl: string; account: string | null; workspaces: ConsentWorkspace[] }

function hereRoute(): string {
    return `${window.location.pathname}${window.location.search}`
}

function isWebAddress(url: string): boolean {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:'
}

function useSignInFirst(signedIn: boolean) {
    useEffect(() => {
        if (signedIn) return
        const back = hereRoute()
        writeAuthReturnCookie(back)
        window.location.replace(`/auth?next=${encodeURIComponent(back)}`)
    }, [signedIn])
}

export function McpConsent({ authorization, client, host, denyUrl, account, workspaces }: Props) {
    const t = useTranslations('auth.mcpConsent')
    const errorText = useErrorText()
    const [workspaceId, setWorkspaceId] = useState<number | null>(workspaces.find(workspace => workspace.entitled)?.id ?? null)
    const [type, setType] = useState<KeyAccessType>('full')
    const [levels, setLevels] = useState<ToolAccess>(CUSTOM_KEY_START)
    const [status, setStatus] = useState<'idle' | 'approving' | 'leaving' | 'done'>('idle')
    const [error, setError] = useState<string | null>(null)
    useSignInFirst(account !== null)

    if (account === null) {
        return (
            <OnboardingPage stepKey="signed-out" panel={<LazyShowcase />}>
                <OnboardingStepLayout
                    heading={
                        <div className="flex w-full max-w-sm flex-col items-center gap-3">
                            <h1 className="sr-only">{t('title', { client })}</h1>
                            <Skeleton className="h-9 w-2/3" />
                            <Skeleton className="h-5 w-full" />
                        </div>
                    }
                >
                    <Skeleton className="h-10 w-full" />
                </OnboardingStepLayout>
            </OnboardingPage>
        )
    }

    // An app's own scheme (cursor://…) opens the app and leaves this tab where it is.
    const leave = (url: string) => {
        window.location.href = url
        setStatus(isWebAddress(url) ? 'leaving' : 'done')
    }

    if (status === 'done') {
        return (
            <OnboardingPage stepKey="done" panel={<LazyShowcase />}>
                <OnboardingStepLayout heading={<OnboardingHeading title={t('doneTitle', { client })} subtitle={t('doneBody', { client })} />} />
            </OnboardingPage>
        )
    }

    const switchAccount = async () => {
        setStatus('leaving')
        await createClient().auth.signOut({ scope: 'local' })
        window.location.href = `/auth?next=${encodeURIComponent(hereRoute())}`
    }

    const secondary = (
        <div className="flex flex-col gap-1">
            <Button variant="ghost" className="w-full text-muted-foreground" onClick={() => leave(denyUrl)} disabled={status !== 'idle'}>
                {t('deny')}
            </Button>
            <Button variant="ghost" className="w-full text-muted-foreground" onClick={() => void switchAccount()} disabled={status !== 'idle'}>
                {t('switchAccount')}
            </Button>
        </div>
    )

    if (workspaces.length === 0) {
        return (
            <OnboardingPage stepKey="no-workspace" panel={<LazyShowcase />}>
                <OnboardingStepLayout heading={<OnboardingHeading title={t('noWorkspaceTitle')} subtitle={t('noWorkspaceBody')} />}>
                    {secondary}
                </OnboardingStepLayout>
            </OnboardingPage>
        )
    }

    const blockedReason = workspaceId === null ? t('notEntitled') : grantsNothing(type, levels) ? t('grantsNothing') : undefined

    const allow = async () => {
        if (workspaceId === null || blockedReason) return
        setStatus('approving')
        setError(null)
        const approval = await approveMcpAuthorization(authorization, workspaceId, accessOf(type, levels))
        if (!approval.ok) {
            setError(errorText(approval))
            setStatus('idle')
            return
        }
        leave(approval.redirectTo)
    }

    return (
        <OnboardingPage stepKey="consent" panel={<LazyShowcase />}>
            <OnboardingStepLayout size="question" heading={<OnboardingHeading title={t('title', { client })} subtitle={<span className="break-words">{t('body', { client, account })}</span>} />}>
                <div className="space-y-5">
                    <div role="radiogroup" aria-label={t('workspace')} className="space-y-2">
                        <span className="block px-1 text-sm font-medium">{t('workspace')}</span>
                        <ScrollFade className="-mx-1 max-h-48 px-1 py-1">
                            <div className="grid gap-2">
                                {workspaces.map(workspace => {
                                    const selected = workspace.id === workspaceId
                                    return (
                                        <TooltipDisabledReason key={workspace.id} reason={workspace.entitled ? undefined : t('notEntitled')} className="flex w-full">
                                            <button
                                                type="button"
                                                role="radio"
                                                aria-checked={selected}
                                                disabled={!workspace.entitled}
                                                onClick={() => setWorkspaceId(workspace.id)}
                                                className={cn(
                                                    'relative w-full rounded-lg px-3 py-2.5 text-start ring-1 ring-border transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                                                    selected ? 'bg-brand/5' : 'enabled:hover:ring-foreground/20',
                                                )}
                                            >
                                                {selected && <BorderBeam animated pattern="arcs" tone="brand" glow width={1} duration={7} />}
                                                <span className="block truncate text-sm font-medium">{workspace.name || t('unnamedWorkspace', { id: workspace.id })}</span>
                                                {!workspace.entitled && <span className="block text-xs text-muted-foreground">{t('notEntitled')}</span>}
                                            </button>
                                        </TooltipDisabledReason>
                                    )
                                })}
                            </div>
                        </ScrollFade>
                    </div>

                    <KeyAccessPicker type={type} onTypeChange={setType} levels={levels} onLevelsChange={setLevels} />

                    <div className="space-y-1 px-1 text-xs text-muted-foreground">
                        <p className="break-words">{t('revokeLater', { client })}</p>
                        <p className="break-all">{t('redirectsTo', { host })}</p>
                    </div>

                    {error && <p className="text-center text-sm text-destructive">{error}</p>}

                    <div className="flex flex-col gap-1">
                        <TooltipDisabledReason reason={blockedReason} className="flex w-full">
                            <Button size="lg" className="w-full" onClick={() => void allow()} disabled={!!blockedReason || status === 'leaving'} loading={status === 'approving'}>
                                {t('allow')}
                            </Button>
                        </TooltipDisabledReason>
                        {secondary}
                    </div>
                </div>
            </OnboardingStepLayout>
        </OnboardingPage>
    )
}
