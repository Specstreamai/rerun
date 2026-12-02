'use client'

import { useTranslations } from 'next-intl'
import type { AppConnectionView, AppsOverview } from '@/app/api/_services/apps.service'
import { AccountsScreen, AccountsSkeleton, AppIcon, IntroScreen, SuccessScreen } from '@/components/apps/PaidAppViews'
import { SLACK_PRESENTATION, SlackAllowScreen, SlackPickScreen, SlackTokenScreen, type SlackCandidate } from '@/components/apps/SlackProViews'
import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { PanelDialogContent } from '@/components/dialogs/PanelDialogContent'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PanelSteps } from '@/components/ui/panel-steps'

export type SlackProScreen =
    | { kind: 'accounts' }
    | { kind: 'token' }
    | { kind: 'pick' }
    | { kind: 'allow'; connectionId: string; agentId: string; name: string; authorizeUrl: string }
    | { kind: 'success'; name: string }

const SCREEN_DEPTH: Record<SlackProScreen['kind'], number> = { accounts: 0, token: 1, pick: 1, allow: 2, success: 3 }

export type SlackProDialogViewProps = {
    open: boolean
    onOpenChange: (open: boolean) => void
    overview: AppsOverview | null
    teamName: string | null
    tokenReady: boolean
    candidates: SlackCandidate[]
    screen: SlackProScreen
    pending: string | null
    error: string | null
    onConnectStart: () => void
    onRenewToken: () => void
    onSubmitToken: (pasted: string) => void
    onPick: (agentId: string) => void
    onReconnect: (connection: AppConnectionView) => void
    onDisconnect: (connection: AppConnectionView) => void
    onAddSlot: () => void
    onRemoveSlot: () => void
    onBack: () => void
    onDone: () => void
}

export function SlackProDialogView(props: SlackProDialogViewProps) {
    const t = useTranslations('dialogs.slackPro')
    const { open, onOpenChange, overview, screen, pending, error } = props
    const intro = screen.kind === 'accounts' && overview !== null && overview.connections.length === 0
    const header =
        screen.kind === 'token'
            ? { title: t('token.title'), description: t('token.description'), onBack: props.onBack, backLabel: 'Slack Pro' }
            : screen.kind === 'pick'
              ? { title: t('pick.title'), description: t('pick.description'), onBack: props.onBack, backLabel: 'Slack Pro' }
              : screen.kind === 'allow'
                ? { title: t('allow.header'), description: t('allow.description'), onBack: props.onBack, backLabel: 'Slack Pro' }
                : screen.kind === 'accounts' && !intro
                  ? { title: 'Slack Pro', description: props.teamName ? t('connectedTo', { team: props.teamName }) : t('description') }
                  : null

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <PanelDialogContent className="sm:h-[min(42rem,88dvh)] sm:max-w-xl">
                {header ? (
                    <DialogHeaderBar icon={<AppIcon slug="slack" size="md" />} {...header} page={{ key: screen.kind, depth: SCREEN_DEPTH[screen.kind] }} />
                ) : (
                    <DialogHeader className="sr-only">
                        <DialogTitle>Slack Pro</DialogTitle>
                        <DialogDescription>{t('description')}</DialogDescription>
                    </DialogHeader>
                )}

                <div className="flex min-h-0 flex-1 flex-col">
                    <PanelSteps stepKey={screen.kind} depth={SCREEN_DEPTH[screen.kind]}>
                        {screen.kind === 'accounts' && (
                            <>
                                {error && <p className="px-4 pt-3 text-[11px] text-destructive">{error}</p>}
                                {!overview ? (
                                    <AccountsSkeleton />
                                ) : intro ? (
                                    <IntroScreen presentation={SLACK_PRESENTATION} overview={overview} pending={pending} onConnectStart={props.onConnectStart} onAddSlot={props.onAddSlot} onRemoveSlot={props.onRemoveSlot} />
                                ) : (
                                    <>
                                        {!props.tokenReady && (
                                            <Alert variant="warning" className="mx-4 mt-4 w-auto">
                                                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                                                    <span>{t('tokenMissing')}</span>
                                                    <Button size="sm" variant="outline" onClick={props.onRenewToken}>
                                                        {t('tokenRenew')}
                                                    </Button>
                                                </AlertDescription>
                                            </Alert>
                                        )}
                                        <AccountsScreen overview={overview} pending={pending} onConnectStart={props.onConnectStart} onReconnect={props.onReconnect} onDisconnect={props.onDisconnect} onAddSlot={props.onAddSlot} onRemoveSlot={props.onRemoveSlot} />
                                    </>
                                )}
                            </>
                        )}
                        {screen.kind === 'token' && <SlackTokenScreen pending={pending === 'token'} error={error} teamName={props.teamName} onSubmit={props.onSubmitToken} />}
                        {screen.kind === 'pick' && <SlackPickScreen candidates={props.candidates} pending={pending} error={error} onPick={props.onPick} />}
                        {screen.kind === 'allow' && <SlackAllowScreen agentId={screen.agentId} name={screen.name} authorizeUrl={screen.authorizeUrl} />}
                        {screen.kind === 'success' && <SuccessScreen slug="slack" label={screen.name} onDone={props.onDone} />}
                    </PanelSteps>
                </div>
            </PanelDialogContent>
        </Dialog>
    )
}
