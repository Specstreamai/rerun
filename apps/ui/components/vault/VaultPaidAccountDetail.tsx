'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Badge } from '@rerun/ui/primitives'

import { disconnectAppConnectionAction } from '@/app/api/_actions/apps.actions'
import { attachVaultPaidAccountAction, detachVaultPaidAccountAction } from '@/app/api/_actions/vault.actions'
import type { VaultPaidAccount } from '@/app/api/_services/vault-apps.service'
import type { VaultListing } from '@/app/api/_services/vault.service'
import { AppIcon } from '@/components/apps/PaidAppViews'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { PanelScroller } from '@/components/ui/panel-list'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { appInfo } from '@/lib/apps/catalog'
import { ChevronLeftIcon, LogOutIcon } from '@/lib/icons'
import { usePaidAppsStore } from '@/stores/paid-apps.store'
import { VaultCoworkersGroup } from './VaultCoworkersGroup'

type Props = { account: VaultPaidAccount; listing: VaultListing; onBack: () => void; onChanged: () => Promise<void> }

// An account of a paid app, seen from the Vault: who acts with it, a way to sign it in again and to
// disconnect it. The sign-in itself, its slot and its bill stay in the app's own window.
export function VaultPaidAccountDetail({ account, listing, onBack, onChanged }: Props) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const openApp = usePaidAppsStore(s => s.openApp)
    const [busy, setBusy] = useState(false)
    const adminOnly = listing.isAdmin ? undefined : t('reasons.adminOnly')

    const toggle = async (agentId: string, on: boolean) => {
        setBusy(true)
        const res = on ? await attachVaultPaidAccountAction(account.slug, account.connectionId, agentId) : await detachVaultPaidAccountAction(account.slug, account.connectionId, agentId)
        if (!res.ok) toast.error(errorText(res, t('errors.changeFailed')))
        await onChanged()
        setBusy(false)
    }

    return (
        <div className="flex h-full flex-col">
            <div className="flex items-center gap-3 border-b px-3 py-2.5">
                <Button aria-label={t('detail.back')} variant="ghost" size="icon-sm" className="shrink-0" onClick={onBack}>
                    <ChevronLeftIcon className="size-4" />
                </Button>
                <AppIcon slug={account.slug} />
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <div className="flex min-w-0 flex-col">
                        <span className="truncate text-sm font-medium">{account.name}</span>
                        {account.label && <span className="truncate text-[11px] text-muted-foreground">{account.label}</span>}
                    </div>
                    <PaidAccountStatusBadge account={account} />
                </div>
                {account.status === 'needs_reconnect' && (
                    <TooltipDisabledReason reason={adminOnly} className="shrink-0">
                        <Button size="xs" variant="outline" className="shrink-0" disabled={!!adminOnly} onClick={() => openApp(account.slug, account.connectionId)}>
                            {t('detail.reconnect')}
                        </Button>
                    </TooltipDisabledReason>
                )}
            </div>

            <PanelScroller className="space-y-6 p-4">
                <p className="text-xs text-muted-foreground">{t('paid.managedInApp', { provider: appInfo(account.slug).providerLabel })}</p>

                <VaultCoworkersGroup
                    coworkers={listing.coworkers}
                    isOn={coworker => account.agentIds.includes(coworker.id)}
                    onToggle={(coworker, on) => void toggle(coworker.id, on)}
                    everyone={false}
                    everyoneReason={t('reasons.paidAppEveryone')}
                    hiddenCoworkers={account.hiddenAgents}
                    busy={busy}
                />

                <DisconnectAccount account={account} adminOnly={adminOnly} onBack={onBack} />
            </PanelScroller>
        </div>
    )
}

function DisconnectAccount({ account, adminOnly, onBack }: { account: VaultPaidAccount; adminOnly: string | undefined; onBack: () => void }) {
    const t = useTranslations('vault')
    const tApps = useTranslations('apps')
    const errorText = useErrorText()
    const bumpRevision = usePaidAppsStore(s => s.bumpRevision)
    const [open, setOpen] = useState(false)
    const [pending, setPending] = useState(false)
    const { providerLabel } = appInfo(account.slug)
    const name = account.label ?? tApps('accounts.defaultName', { provider: providerLabel })

    const disconnect = async () => {
        setPending(true)
        const res = await disconnectAppConnectionAction(account.slug, account.connectionId)
        setPending(false)
        setOpen(false)
        if (!res.ok) return void toast.error(errorText(res))
        toast.success(t('paid.disconnected', { name }))
        onBack()
        // Reloads the Vault (useVault) and the Apps menu counts (WorkspaceSwitcher) at once.
        bumpRevision()
    }

    return (
        <div className="flex justify-end">
            <TooltipDisabledReason reason={adminOnly}>
                <Button size="xs" variant="ghost" className="text-destructive" disabled={!!adminOnly} onClick={() => setOpen(true)}>
                    <LogOutIcon className="size-3.5" />
                    {tApps('accounts.disconnect')}
                </Button>
            </TooltipDisabledReason>
            <ConfirmDialog
                open={open}
                onOpenChange={next => !pending && setOpen(next)}
                title={tApps('accounts.disconnectTitle', { name })}
                description={t('paid.disconnectDescription', { provider: providerLabel })}
                confirmLabel={tApps('accounts.disconnect')}
                confirmVariant="destructive"
                pending={pending}
                onConfirm={event => {
                    event.preventDefault()
                    void disconnect()
                }}
            />
        </div>
    )
}

export function PaidAccountStatusBadge({ account }: { account: Pick<VaultPaidAccount, 'status'> }) {
    const t = useTranslations('vault')
    if (account.status === 'connected') {
        return (
            <Badge size="xs" tone="green" glow={false}>
                {t('status.connected')}
            </Badge>
        )
    }
    if (account.status === 'needs_reconnect') {
        return (
            <Badge size="xs" tone="orange" glow={false}>
                {t('status.needsAuth')}
            </Badge>
        )
    }
    if (account.status === 'paused' || account.status === 'connecting') {
        return (
            <Badge size="xs" tone="neutral" glow={false}>
                {t(account.status === 'paused' ? 'paid.paused' : 'paid.connecting')}
            </Badge>
        )
    }
    return null
}
