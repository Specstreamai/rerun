'use client'

import { FOREMAN_AGENT_ID, FOREMAN_DISPLAY_NAME, VAULT_ACCOUNT_LABEL_MAX, vaultAccountLabel } from '@rerun/contracts'
import { useRenameField } from '@rerun/ui/forms'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { startKickoffAction } from '@/app/api/_actions/chat.actions'
import { attachVaultEntryAction, deleteVaultEntryAction, detachVaultEntryAction, markVaultEntryAuthorizedAction, renameVaultEntryAction, shareVaultEntryAction, vaultCatalogAction, vaultEntryUsageAction } from '@/app/api/_actions/vault.actions'
import type { VaultEntryView, VaultListing } from '@/app/api/_services/vault.service'
import { McpOAuthAuthorize } from '@/components/agent/McpOAuthAuthorize'
import { Group } from '@/components/connections/AiProvidersPanel'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { ComposioConnect } from '@/components/services/ComposioConnect'
import { ManagedConnect } from '@/components/services/ManagedConnect'
import { ServiceConfigForm } from '@/components/services/ServiceConfigForm'
import { ConnectionTestBadge, type ConnectionTestState } from '@/components/services/ConnectionTestSteps'
import { ServiceSetupDriverProvider } from '@/components/services/service-setup-driver'
import { openPendingSignInPopup } from '@/components/services/sign-in-popup'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { PanelScroller } from '@/components/ui/panel-list'
import { Spinner } from '@/components/ui/spinner'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { ChevronLeftIcon, PencilIcon, Trash2Icon } from '@/lib/icons'
import type { AuthMethodSummary } from '@/lib/services/types'
import { useBoardStore } from '@/stores/board.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { VaultCoworkersGroup } from './VaultCoworkersGroup'
import { VaultStatusBadge } from './VaultPanel'
import { vaultSetupDriver } from './vault-setup-driver'
import { neverSignedIn } from './vault-text'

type Props = { entry: VaultEntryView; listing: VaultListing; icon: ReactNode; onBack: () => void; onChanged: () => Promise<void> }

// One entry of the Vault: where its sign-in stands, who uses it, and the way out.
export function VaultEntryDetail({ entry, listing, icon, onBack, onChanged }: Props) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [busy, setBusy] = useState(false)
    const [signIn, setSignIn] = useState<SignInAttempt | null>(null)
    const [test, setTest] = useState<ConnectionTestState | null>(null)

    const run = async (action: () => Promise<{ ok: true } | { ok: false; error: string; code?: string }>) => {
        setBusy(true)
        const res = await action()
        if (!res.ok) toast.error(errorText(res as never, t('errors.changeFailed')))
        await onChanged()
        setBusy(false)
    }

    const signInKind = signInKindOf(entry)
    const everyoneReason = !listing.isAdmin ? t('reasons.adminOnly') : entry.app ? t('reasons.paidAppEveryone') : undefined

    return (
        <div className="flex h-full flex-col">
            <div className="flex items-center gap-3 border-b px-3 py-2.5">
                <Button aria-label={t('detail.back')} variant="ghost" size="icon-sm" className="shrink-0" onClick={onBack}>
                    <ChevronLeftIcon className="size-4" />
                </Button>
                {icon}
                {entry.kind === 'service' ? (
                    <AccountName entry={entry} listing={listing} test={test} onChanged={onChanged} />
                ) : (
                    <div className="flex min-w-0 flex-1 flex-col">
                        <EntryNameWithStatus entry={entry} test={test} />
                        {entry.label && <span className="truncate text-[11px] text-muted-foreground">{entry.label}</span>}
                    </div>
                )}
                {signInKind && entry.status !== 'needs_auth' && !signIn && <ReconnectButton entry={entry} kind={signInKind} canAdd={listing.canAdd} onSignIn={setSignIn} />}
            </div>

            <PanelScroller className="space-y-6 p-4">
                <SignInSection entry={entry} kind={signInKind} canAdd={listing.canAdd} signIn={signIn} onSignIn={setSignIn} onChanged={onChanged} onTestChange={setTest} />

                <VaultCoworkersGroup
                    coworkers={listing.coworkers}
                    isOn={coworker => entry.sharedWithAll || entry.agentIds.includes(coworker.engineAgentId)}
                    onToggle={(coworker, on) => void run(() => (on ? attachVaultEntryAction(entry.id, coworker.id) : detachVaultEntryAction(entry.id, coworker.id)))}
                    everyone={entry.sharedWithAll}
                    everyoneReason={everyoneReason}
                    onEveryone={on => void run(() => shareVaultEntryAction(entry.id, on))}
                    hiddenCoworkers={entry.hiddenCoworkers}
                    busy={busy}
                />

                {entry.envKeys.length > 0 && (
                    <Group title={t('detail.variables')}>
                        <div className="flex flex-wrap gap-1.5">
                            {entry.envKeys.map(key => (
                                <code key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                                    {key}
                                </code>
                            ))}
                        </div>
                    </Group>
                )}

                <DeleteEntry entry={entry} isAdmin={listing.isAdmin} onDeleted={async () => {
                    onBack()
                    await onChanged()
                }} />
            </PanelScroller>
        </div>
    )
}

// The status rides on the name's line, so the account under it keeps the width the pencil and Reconnect
// leave; when a long Reconnect label leaves too little, the status wraps under the name instead of eating it.
// While the form under it tests a key, the pill follows the test instead of the stored status.
function EntryNameWithStatus({ entry, test }: { entry: VaultEntryView; test: ConnectionTestState | null }) {
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="truncate text-sm font-medium">{entry.name}</span>
            {test ? <ConnectionTestBadge state={test} /> : <VaultStatusBadge entry={entry} />}
        </span>
    )
}

// The app's name over the account's, and the pencil that renames the account in place. An emptied
// field gives it back the name its connection reported.
function AccountName({ entry, listing, test, onChanged }: { entry: VaultEntryView; listing: VaultListing; test: ConnectionTestState | null; onChanged: () => Promise<void> }) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [editing, setEditing] = useState(false)
    const [saving, setSaving] = useState(false)
    const label = vaultAccountLabel(entry)
    const reason = !listing.canRename ? t('reasons.updateBox') : !entry.canChange ? (entry.sharedWithAll ? t('reasons.adminOnly') : t('reasons.manageBox')) : undefined

    const save = async (name: string) => {
        if (!name && !entry.customLabel) {
            setEditing(false)
            return
        }
        setSaving(true)
        const res = await renameVaultEntryAction(entry.id, name || null)
        if (!res.ok) toast.error(errorText(res as never, t('errors.changeFailed')))
        await onChanged()
        setSaving(false)
        setEditing(false)
    }

    return (
        <>
            <div className="flex min-w-0 flex-1 flex-col">
                <EntryNameWithStatus entry={entry} test={test} />
                {editing ? (
                    <AccountNameField name={label ?? ''} placeholder={entry.label ?? t('detail.namePlaceholder')} busy={saving} onSubmit={name => void save(name)} onCancel={() => setEditing(false)} />
                ) : (
                    label && <span className="truncate text-[11px] text-muted-foreground">{label}</span>
                )}
            </div>
            {!editing && (
                <TooltipDisabledReason reason={reason} className="shrink-0">
                    <Button aria-label={t('detail.rename')} title={reason ? undefined : t('detail.rename')} variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" disabled={!!reason} onClick={() => setEditing(true)}>
                        <PencilIcon className="size-3.5" />
                    </Button>
                </TooltipDisabledReason>
            )}
        </>
    )
}

function AccountNameField({ name, placeholder, busy, onSubmit, onCancel }: { name: string; placeholder: string; busy: boolean; onSubmit: (name: string) => void; onCancel: () => void }) {
    const t = useTranslations('vault')
    const { inputProps } = useRenameField({ name, onSubmit, onCancel, busy, allowEmpty: true })
    return (
        <div className="mt-0.5 flex h-6 items-center gap-1 rounded-md bg-background pe-1.5 ps-1.5 text-[11px] ring-1 ring-primary ring-inset">
            <input {...inputProps} data-vault-account-name aria-label={t('detail.accountName')} placeholder={placeholder} maxLength={VAULT_ACCOUNT_LABEL_MAX} readOnly={busy} className="min-w-0 flex-1 bg-transparent outline-none selection:bg-foreground/20 read-only:opacity-60" />
            {busy && <Spinner className="size-3 text-muted-foreground" />}
        </div>
    )
}

type SignInKind = 'oauth' | 'brokered'
// The sign-in under way, and the window its click opened when Rerun brokers it.
type SignInAttempt = { popup: Window | null }

const isNotSetUp = (entry: VaultEntryView) => entry.status === 'needs_config' && !!entry.slug

function signInKindOf(entry: VaultEntryView): SignInKind | null {
    if (isNotSetUp(entry)) return null
    if (entry.oauth) return 'oauth'
    return entry.managed || entry.composio ? 'brokered' : null
}

// A browser only lets the click itself open a window: a brokered sign-in opens its own here.
function ReconnectButton({ entry, kind, canAdd, onSignIn }: { entry: VaultEntryView; kind: SignInKind; canAdd: boolean; onSignIn: (attempt: SignInAttempt) => void }) {
    const t = useTranslations('vault')
    const tServices = useTranslations('services')
    const reason = kind === 'brokered' && !canAdd ? t('reasons.manageAny') : undefined
    return (
        <TooltipDisabledReason reason={reason} className="shrink-0">
            <Button
                size="xs"
                variant="outline"
                className="shrink-0"
                disabled={!!reason}
                onClick={() => onSignIn({ popup: kind === 'brokered' ? openPendingSignInPopup(entry.name, tServices('signInPopup.connecting', { name: entry.name })) : null })}
            >
                {t('detail.reconnect')}
            </Button>
        </TooltipDisabledReason>
    )
}

type SignInSectionProps = { entry: VaultEntryView; kind: SignInKind | null; canAdd: boolean; signIn: SignInAttempt | null; onSignIn: (attempt: SignInAttempt | null) => void; onChanged: () => Promise<void>; onTestChange: (state: ConnectionTestState | null) => void }

function SignInSection({ entry, kind, canAdd, signIn, onSignIn, onChanged, onTestChange }: SignInSectionProps) {
    const t = useTranslations('vault')
    const errorText = useErrorText()

    // The one coworker that uses the entry, or else the Chief of Staff, picks the app up in its browser.
    const coworkers = entry.coworkers.filter(coworker => coworker.id !== FOREMAN_AGENT_ID)
    const helper = coworkers.length === 1 ? coworkers[0] : null
    const askHelper = async (prompt: string) => {
        if (!helper) {
            useWorkspaceSettingsStore.getState().setPanel(null)
            useForemanStore.getState().askForeman(prompt)
            return
        }
        const res = await startKickoffAction(helper.id, { kickoff: prompt })
        if (!res.ok) {
            toast.error(errorText(res))
            return
        }
        useWorkspaceSettingsStore.getState().setPanel(null)
        const board = useBoardStore.getState()
        board.openAgentChat(helper.id)
        board.setPendingOpenSession({ agentId: helper.id, sessionId: res.sessionId, runId: res.runId })
    }

    if (isNotSetUp(entry)) {
        return (
            <Alert>
                <AlertDescription className="space-y-3">
                    <p>{t('detail.notSetUp', { name: entry.name })}</p>
                    <SetupForm entry={entry} onDone={onChanged} onTestChange={onTestChange} />
                </AlertDescription>
            </Alert>
        )
    }

    const signedOut = entry.status === 'needs_auth'
    if (!kind || (!signedOut && !signIn)) return null
    if (kind === 'brokered' && signIn) return <BrokeredSignIn entry={entry} popup={signIn.popup} onSignIn={onSignIn} onChanged={onChanged} />
    return (
        <Alert variant={signedOut ? 'warning' : 'default'}>
            <AlertDescription className="space-y-3">
                {signedOut && <p>{neverSignedIn(entry) ? t('detail.signInRequired', { name: entry.name }) : t('detail.signedOut', { name: entry.name })}</p>}
                {kind === 'oauth' && entry.oauth ? (
                    <McpOAuthAuthorize
                        url={entry.oauth.url}
                        agentId=""
                        vaultItemId={entry.id}
                        serverName={entry.oauth.serverName}
                        askCoworker={{ app: entry.name, name: helper?.name ?? FOREMAN_DISPLAY_NAME, send: prompt => void askHelper(prompt) }}
                        onAuthorized={async () => {
                            await markVaultEntryAuthorizedAction(entry.id)
                            onSignIn(null)
                            await onChanged()
                        }}
                    />
                ) : (
                    <ReconnectButton entry={entry} kind={kind} canAdd={canAdd} onSignIn={onSignIn} />
                )}
            </AlertDescription>
        </Alert>
    )
}

// A managed or Composio account signed in again, once for every coworker using it. The click opened the
// window and this starts the sign-in, whose callback turns the entry active.
function BrokeredSignIn({ entry, popup, onSignIn, onChanged }: { entry: VaultEntryView; popup: Window | null; onSignIn: (attempt: SignInAttempt | null) => void; onChanged: () => Promise<void> }) {
    const connect = {
        agentId: '',
        vaultItemId: entry.id,
        instanceKey: entry.id,
        name: entry.name,
        autoStart: true,
        pendingPopup: popup,
        onAuthorized: async () => {
            await onChanged()
            onSignIn(null)
        },
    }
    return entry.managed ? <ManagedConnect {...connect} provider={entry.managed.provider} serverName={entry.managed.serverName} /> : <ComposioConnect {...connect} />
}

// The install form of the entry's app, filled in again: its sign-in methods come from the catalog.
function SetupForm({ entry, onDone, onTestChange }: { entry: VaultEntryView; onDone: () => Promise<void>; onTestChange: (state: ConnectionTestState | null) => void }) {
    const [methods, setMethods] = useState<AuthMethodSummary[] | null>(null)
    const driver = useMemo(() => vaultSetupDriver({ itemId: entry.id, agentIds: [], onItem: () => {} }, entry.name), [entry.id, entry.name])

    useEffect(() => {
        let cancelled = false
        void vaultCatalogAction(entry.slug ?? '').then(res => {
            if (!cancelled) setMethods(res.ok ? (res.result.find(app => app.slug === entry.slug)?.authMethods ?? []) : [])
        })
        return () => {
            cancelled = true
        }
    }, [entry.slug])

    if (!methods || methods.length === 0) return null
    return (
        <ServiceSetupDriverProvider value={driver}>
            <ServiceConfigForm vault agentId="" slug={entry.slug ?? ''} instanceKey={entry.id} name={entry.name} authMethods={methods} initialMethodId={entry.authMethodId} onTestChange={onTestChange} onInstalled={() => void onDone()} />
        </ServiceSetupDriverProvider>
    )
}

function DeleteEntry({ entry, isAdmin, onDeleted }: { entry: VaultEntryView; isAdmin: boolean; onDeleted: () => Promise<void> }) {
    const t = useTranslations('vault')
    const errorText = useErrorText()
    const [open, setOpen] = useState(false)
    const [loses, setLoses] = useState<string | null>(null)
    const [pending, setPending] = useState(false)

    const ask = async () => {
        setOpen(true)
        setLoses(null)
        const res = await vaultEntryUsageAction(entry.id)
        if (!res.ok) return setLoses('')
        const names = res.result.coworkers.map(c => c.name)
        if (res.result.hidden > 0) names.push(t('detail.hiddenCoworkers', { count: res.result.hidden }))
        setLoses(names.length > 0 ? t('delete.loses', { names: names.join(', ') }) : t('delete.nobody'))
    }

    return (
        <div className="flex justify-end">
            <TooltipDisabledReason reason={isAdmin ? undefined : t('reasons.adminOnly')}>
                <Button size="xs" variant="ghost" className="text-destructive" disabled={!isAdmin} onClick={() => void ask()}>
                    <Trash2Icon className="size-3.5" />
                    {t('delete.button')}
                </Button>
            </TooltipDisabledReason>
            <ConfirmDialog
                open={open}
                onOpenChange={setOpen}
                title={t('delete.title', { name: entry.name })}
                description={loses ?? '…'}
                confirmLabel={t('delete.confirm')}
                confirmVariant="destructive"
                pending={pending || loses === null}
                onConfirm={async () => {
                    setPending(true)
                    const res = await deleteVaultEntryAction(entry.id)
                    setPending(false)
                    setOpen(false)
                    if (!res.ok) return void toast.error(errorText(res))
                    toast.success(t('delete.deleted', { name: entry.name }))
                    await onDeleted()
                }}
            />
        </div>
    )
}
