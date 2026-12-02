'use client'

import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import type { CountryCode } from 'libphonenumber-js/min'
import type { AppConnectionView, AppsOverview } from '@/app/api/_services/apps.service'
import type { SenderRoute, SenderRoutingView, UnlistedRoute } from '@/app/api/_services/sender-routes.service'
import { AccountsScreen, AccountsSkeleton, AppIcon, IntroScreen, SuccessScreen, connectHint } from '@/components/apps/PaidAppViews'
import { WhatsappRoutingScreen, type NewSender } from '@/components/apps/WhatsappRoutingScreen'
import { WHATSAPP_PRESENTATION, WhatsappConnectScreen, WhatsappLinkScreen, type WhatsappConnectInput, type WhatsappLinkMethod } from '@/components/apps/WhatsappProViews'
import { PanelDialogContent } from '@/components/dialogs/PanelDialogContent'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PanelSteps } from '@/components/ui/panel-steps'
import { useTranslations } from 'next-intl'
import type { LinkupLinkCode } from '@/lib/apps/linkup/client'

export type WhatsappProScreen =
    | { kind: 'accounts' }
    | { kind: 'connect'; reconnect: { id: string; label: string | null } | null }
    | { kind: 'link'; connectionId: string; method: WhatsappLinkMethod; phoneNumber: string; link: LinkupLinkCode | null; expired: boolean }
    | { kind: 'success'; label: string | null }
    | { kind: 'routing'; connectionId: string; label: string | null }

const SCREEN_DEPTH: Record<WhatsappProScreen['kind'], number> = { accounts: 0, connect: 1, routing: 1, link: 2, success: 3 }

export type WhatsappProDialogViewProps = {
    open: boolean
    onOpenChange: (open: boolean) => void
    overview: AppsOverview | null
    screen: WhatsappProScreen
    pending: string | null
    error: string | null
    defaultCountry: CountryCode
    defaultMethod: WhatsappLinkMethod
    onConnectStart: () => void
    onReconnect: (connection: AppConnectionView) => void
    onDisconnect: (connection: AppConnectionView) => void
    onAddSlot: () => void
    onRemoveSlot: () => void
    onBack: () => void
    onSubmitNumber: (input: WhatsappConnectInput) => void
    onNewCode: () => void
    onSwitchMethod: () => void
    onDone: () => void
    // Who answers on each number. Without it, the accounts open nothing more.
    senderRouting?: SenderRoutingProps
}

export type SenderRoutingProps = {
    view: SenderRoutingView | null
    onOpen: (connection: AppConnectionView) => void
    onAdd: (sender: NewSender) => Promise<boolean>
    onRouteAgent: (route: SenderRoute, agentId: string) => void
    onRemove: (route: SenderRoute) => void
    onUnlisted: (unlisted: UnlistedRoute) => void
}

// The number a reconnect links again, read back from its label: "Jane (+33612345678)" or the bare number.
function numberInLabel(label: string | null | undefined): string {
    return label?.match(/\+\d{7,15}/)?.[0] ?? ''
}

// The name a number goes by, without the number its label ends with: "Jane (+33612345678)" reads "Jane".
function nameInLabel(label: string | null): string {
    return label?.replace(/\s*\(\+\d{7,15}\)$/, '') || label || 'WhatsApp'
}

export function WhatsappProDialogView(props: WhatsappProDialogViewProps) {
    const t = useTranslations('dialogs.whatsappPro')
    const { open, onOpenChange, overview, screen, pending, error } = props
    const intro = screen.kind === 'accounts' && overview !== null && overview.connections.length === 0
    // The intro and the success screen are shown whole, without the header; every other screen goes
    // back from it.
    const header =
        screen.kind === 'connect'
            ? { title: screen.reconnect ? t('connect.reconnectTitle') : t('connect.title'), description: connectHint(overview, screen.reconnect?.label), onBack: props.onBack, backLabel: 'WhatsApp Pro' }
            : screen.kind === 'link'
              ? { title: t('link.title'), description: t('link.hint'), onBack: props.onBack, backLabel: t('connect.title') }
              : screen.kind === 'routing'
                ? { title: t('routing.title'), description: t('routing.description', { account: nameInLabel(screen.label) }), onBack: props.onBack, backLabel: 'WhatsApp Pro' }
                : screen.kind === 'accounts' && !intro
                ? { title: 'WhatsApp Pro', description: t('description') }
                : null

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <PanelDialogContent className="sm:h-[min(42rem,88dvh)] sm:max-w-xl">
                {header ? (
                    <DialogHeaderBar icon={<AppIcon slug="whatsapp" size="md" />} {...header} page={{ key: screen.kind, depth: SCREEN_DEPTH[screen.kind] }} />
                ) : (
                    <DialogHeader className="sr-only">
                        <DialogTitle>WhatsApp Pro</DialogTitle>
                        <DialogDescription>{t('connectDescription')}</DialogDescription>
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
                                    <IntroScreen presentation={WHATSAPP_PRESENTATION} overview={overview} pending={pending} onConnectStart={props.onConnectStart} onAddSlot={props.onAddSlot} onRemoveSlot={props.onRemoveSlot} />
                                ) : (
                                    <AccountsScreen
                                        overview={overview}
                                        pending={pending}
                                        onConnectStart={props.onConnectStart}
                                        onReconnect={props.onReconnect}
                                        onDisconnect={props.onDisconnect}
                                        onAddSlot={props.onAddSlot}
                                        onRemoveSlot={props.onRemoveSlot}
                                        onRouting={props.senderRouting?.onOpen}
                                    />
                                )}
                            </>
                        )}
                        {screen.kind === 'connect' && (
                            <WhatsappConnectScreen
                                defaultCountry={props.defaultCountry}
                                defaultMethod={props.defaultMethod}
                                initialPhone={numberInLabel(screen.reconnect?.label)}
                                pending={pending === 'connect'}
                                error={error}
                                onSubmit={props.onSubmitNumber}
                            />
                        )}
                        {screen.kind === 'link' && (
                            <WhatsappLinkScreen
                                method={screen.method}
                                phoneNumber={screen.phoneNumber}
                                link={screen.link}
                                expired={screen.expired}
                                pending={pending === 'connect'}
                                error={error}
                                onNewCode={props.onNewCode}
                                onSwitchMethod={props.onSwitchMethod}
                            />
                        )}
                        {screen.kind === 'routing' && props.senderRouting && (
                            <WhatsappRoutingScreen
                                routing={props.senderRouting.view?.connectionId === screen.connectionId ? props.senderRouting.view : null}
                                defaultCountry={props.defaultCountry}
                                pending={pending}
                                error={error}
                                onAdd={props.senderRouting.onAdd}
                                onRouteAgent={props.senderRouting.onRouteAgent}
                                onRemove={props.senderRouting.onRemove}
                                onUnlisted={props.senderRouting.onUnlisted}
                            />
                        )}
                        {screen.kind === 'success' && <SuccessScreen slug="whatsapp" label={screen.label} onDone={props.onDone} />}
                    </PanelSteps>
                </div>
            </PanelDialogContent>
        </Dialog>
    )
}
