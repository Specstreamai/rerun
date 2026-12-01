'use client'

import { vaultAccountLabel } from '@rerun/contracts'
import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'

import type { VaultEntryView, VaultListing } from '@/app/api/_services/vault.service'
import { AddButton } from '@/components/connections/AiProvidersPanel'
import { DialogHeaderBar } from '@/components/dialogs/DialogHeaderBar'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { PanelScroller } from '@/components/ui/panel-list'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSteps } from '@/components/ui/panel-steps'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useCatalogServices } from '@/hooks/useCatalogServices'
import { KeyIcon, LockKeyholeIcon, PlusIcon, SearchIcon, ServerIcon } from '@/lib/icons'
import { serviceIconProps } from '@/lib/services/icons'
import { Badge, ScrollFade } from '@rerun/ui/primitives'
import { ConnectionTestBadge, type ConnectionTestState } from '@/components/services/ConnectionTestSteps'
import type { VaultSetupState } from './vault-setup-driver'
import { VaultAddApp, VaultAppSetup, vaultAppTitle, type VaultAddKind } from './VaultAddApp'
import { VaultEmpty } from './VaultEmpty'
import { VaultEntryActions, VaultEntryDetail, VaultEntrySubtitle, type SignInAttempt } from './VaultEntryDetail'
import { AppIcon } from '@/components/apps/PaidAppViews'
import { PaidAccountStatusBadge, VaultPaidAccountActions, VaultPaidAccountDetail } from './VaultPaidAccountDetail'
import type { VaultPaidAccount } from '@/app/api/_services/vault-apps.service'
import type { VaultCatalogApp } from '@/app/api/_services/vault-install.service'
import { VaultAppTile } from './VaultAppTile'
import { VaultCoworkerFaces, type VaultUsage } from './VaultCoworkerFaces'
import { matchesVaultQuery, neverSignedIn, vaultGroupOf } from './vault-text'
import type { AppSlug } from '@/lib/apps/types'
import { usePaidAppsStore } from '@/stores/paid-apps.store'

// `setup` is the app being set up, with the entry its form's first submit created; `fromCatalog` when it
// was picked on the Add page, which back returns to.
type AppSetup = { app: VaultCatalogApp; state: VaultSetupState; fromCatalog: boolean }
type VaultPage = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'paid'; connectionId: string } | { kind: 'add'; addKind?: VaultAddKind; setup?: AppSetup }

const setUp = (app: VaultCatalogApp, fromCatalog: boolean): VaultPage => ({ kind: 'add', addKind: 'app', setup: { app, state: { itemId: null, agentIds: [], onItem: () => {} }, fromCatalog } })

// Past this many entries the list gets a search field: a handful is read at a glance.
const SEARCH_FROM = 8

type Props = {
    listing: VaultListing | null
    paid?: VaultPaidAccount[]
    error: string | null
    onChanged: () => Promise<void>
    // The lab has no session to read the catalog with.
    loadPopularApps?: () => Promise<VaultCatalogApp[]>
    // An entry or a paid account to open on, as list_vault names it.
    initialEntryId?: string
}

export function VaultPanel({ listing, paid = [], error, onChanged, loadPopularApps, initialEntryId }: Props) {
    const t = useTranslations('vault')
    const [page, setPage] = useState<VaultPage>(initialEntryId ? { kind: 'detail', id: initialEntryId } : { kind: 'list' })
    const [query, setQuery] = useState('')
    // Kept here rather than in the empty state, which unmounts on every trip to the Add page.
    const [popularApps, setPopularApps] = useState<VaultCatalogApp[] | null>(null)
    const openPaidApp = usePaidAppsStore(s => s.openApp)
    // A paid app picked on the Add page connects in its own window: the account it adds opens here once the Vault lists it.
    const [awaitingPaid, setAwaitingPaid] = useState<{ slug: AppSlug; known: string[] } | null>(null)
    const landedPaid = awaitingPaid ? paid.find(account => account.slug === awaitingPaid.slug && !awaitingPaid.known.includes(account.connectionId)) : undefined
    if (landedPaid) {
        setAwaitingPaid(null)
        setPage({ kind: 'paid', connectionId: landedPaid.connectionId })
    }

    // Derived rather than synced: an entry deleted here, or gone on a reload, drops the panel back to the list.
    const selected = page.kind === 'detail' ? listing?.entries.find(entry => entry.id === page.id) : undefined
    const selectedPaid = page.kind === 'paid' || page.kind === 'detail' ? paid.find(account => account.connectionId === (page.kind === 'paid' ? page.connectionId : page.id)) : undefined
    const setup = page.kind === 'add' ? page.setup : undefined
    const stepKey = page.kind === 'add' ? (setup ? `add:${setup.app.slug}` : 'add') : (selected?.id ?? selectedPaid?.connectionId ?? 'list')
    const depth = stepKey === 'list' ? 0 : setup?.fromCatalog ? 2 : 1
    const back = () => setPage({ kind: 'list' })
    // What the page under the header is doing, kept here because the header shows it: the key a form
    // is testing, the sign-in under way. Each belongs to the page it was started on.
    const [test, setTest] = useState<{ step: string; state: ConnectionTestState } | null>(null)
    const [signIn, setSignIn] = useState<{ step: string; attempt: SignInAttempt } | null>(null)
    const testHere = test?.step === stepKey ? test.state : null
    const signInHere = signIn?.step === stepKey ? signIn.attempt : null
    const reportTest = (state: ConnectionTestState | null) => setTest(state ? { step: stepKey, state } : null)
    const reportSignIn = (attempt: SignInAttempt | null) => setSignIn(attempt ? { step: stepKey, attempt } : null)
    // An entry the form already stored (kept through an outage) opens on the way back, so it is never added twice.
    const leaveSetup = () => {
        if (setup?.state.itemId) return void addedThenOpen(setup.state.itemId)
        setPage(setup?.fromCatalog ? { kind: 'add', addKind: 'app' } : { kind: 'list' })
    }
    const addedThenOpen = async (id: string) => {
        await onChanged()
        setPage({ kind: 'detail', id })
    }

    const slugs = useMemo(() => [...new Set((listing?.entries ?? []).flatMap(entry => (entry.slug ? [entry.slug] : [])))], [listing])
    const { resolved: catalog } = useCatalogServices(slugs)
    const iconOf = (entry: VaultEntryView, size: 'sm' | 'md' = 'sm') => {
        const row = entry.slug ? catalog.get(entry.slug) : undefined
        if (row) return <Icon {...serviceIconProps(row.icon, row.category)} size={size} />
        return <Icon icon={entry.kind === 'secret' ? KeyIcon : ServerIcon} size={size} />
    }

    const addReason = listing && !listing.canAdd ? t('reasons.manageAny') : undefined
    const empty = listing?.entries.length === 0 && paid.length === 0

    const toBack = { backLabel: t('title') }
    const header =
        setup && listing
            ? {
                  icon: <Icon {...serviceIconProps(setup.app.icon, setup.app.category)} size="md" />,
                  title: vaultAppTitle(setup.app, listing),
                  description: setup.app.summary,
                  actions: testHere && <ConnectionTestBadge state={testHere} />,
                  onBack: leaveSetup,
                  backLabel: setup.fromCatalog ? t('addPage.title') : t('title'),
              }
            : page.kind === 'add'
              ? { icon: PlusIcon, title: t('addPage.title'), description: t('description'), onBack: back, ...toBack }
              : selectedPaid && listing
                ? { icon: <AppIcon slug={selectedPaid.slug} size="md" />, title: selectedPaid.name, description: selectedPaid.label, actions: <VaultPaidAccountActions account={selectedPaid} listing={listing} />, onBack: back, ...toBack }
                : selected && listing
                  ? {
                        icon: iconOf(selected, 'md'),
                        title: selected.name,
                        description: <VaultEntrySubtitle key={selected.id} entry={selected} listing={listing} onChanged={onChanged} />,
                        actions: <VaultEntryActions entry={selected} listing={listing} test={testHere} signIn={signInHere} onSignIn={reportSignIn} />,
                        onBack: back,
                        ...toBack,
                    }
                  : {
                        icon: LockKeyholeIcon,
                        title: t('title'),
                        description: t('description'),
                        actions: listing && !empty && (
                            <TooltipDisabledReason reason={addReason}>
                                <AddButton label={t('add')} disabled={!!addReason} onClick={() => setPage({ kind: 'add' })} />
                            </TooltipDisabledReason>
                        ),
                    }

    return (
        <>
            <DialogHeaderBar {...header} page={{ key: stepKey, depth }} />
            <div className="flex min-h-0 flex-1 flex-col">
                <PanelSteps stepKey={stepKey} depth={depth}>
                    {setup && listing ? (
                        <VaultAppSetup app={setup.app} setup={setup.state} onAdded={addedThenOpen} onTestChange={reportTest} />
                    ) : page.kind === 'add' && listing ? (
                        <VaultAddApp
                            kind={page.addKind ?? 'app'}
                            onKind={addKind => setPage({ kind: 'add', addKind })}
                            onPick={app => setPage(setUp(app, true))}
                            onChanged={onChanged}
                            onPaidApp={slug => {
                                setAwaitingPaid({ slug, known: paid.map(account => account.connectionId) })
                                back()
                                openPaidApp(slug)
                            }}
                            onAdded={addedThenOpen}
                        />
                    ) : selectedPaid && listing ? (
                        <VaultPaidAccountDetail account={selectedPaid} listing={listing} onBack={back} onChanged={onChanged} />
                    ) : selected && listing ? (
                        <VaultEntryDetail entry={selected} listing={listing} signIn={signInHere} onSignIn={reportSignIn} onTestChange={reportTest} onBack={back} onChanged={onChanged} />
                    ) : !listing ? (
                        error ? <p className="p-4 text-sm text-muted-foreground">{error}</p> : <VaultSkeleton />
                    ) : empty ? (
                        <PanelScroller className="flex flex-col p-4">
                            <VaultEmpty addReason={addReason} apps={popularApps} onApps={setPopularApps} loadApps={loadPopularApps} onPick={app => setPage(setUp(app, false))} onAdd={addKind => setPage({ kind: 'add', addKind })} />
                        </PanelScroller>
                    ) : (
                        <ScrollFade className="min-h-0 flex-1 p-4">
                            <div className="space-y-4">
                                {listing.entries.length >= SEARCH_FROM && (
                                    <div className="relative">
                                        <SearchIcon className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                                        <Input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('search')} className="ps-8" aria-label={t('search')} />
                                    </div>
                                )}
                                <VaultGroups listing={listing} paid={paid} query={query} iconOf={iconOf} onOpen={id => setPage({ kind: 'detail', id })} onOpenPaid={connectionId => setPage({ kind: 'paid', connectionId })} />
                            </div>
                        </ScrollFade>
                    )}
                </PanelSteps>
            </div>
        </>
    )
}

type VaultGroupsProps = {
    listing: VaultListing
    paid: VaultPaidAccount[]
    onOpenPaid: (connectionId: string) => void
    query: string
    iconOf: (entry: VaultEntryView, size?: 'sm' | 'md') => React.ReactNode
    onOpen: (id: string) => void
}

// The apps as tiles, recognised by their logo; the MCP servers and the secrets, which have none, as rows below.
function VaultGroups({ listing, paid, query, iconOf, onOpen, onOpenPaid }: VaultGroupsProps) {
    const t = useTranslations('vault')
    const shown = listing.entries.filter(entry => matchesVaultQuery(entry, query))
    const shownPaid = paid.filter(account => [account.name, account.label ?? ''].some(text => text.toLowerCase().includes(query.trim().toLowerCase())))
    const coworkerName = new Map(listing.coworkers.map(coworker => [coworker.id, coworker.name]))
    if (shown.length === 0 && shownPaid.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{t('noMatch')}</p>

    const apps = shown.filter(entry => vaultGroupOf(entry) === 'apps')
    const others = shown.filter(entry => vaultGroupOf(entry) !== 'apps')

    return (
        <>
            {(apps.length > 0 || shownPaid.length > 0) && (
                <div className="@container">
                    <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">
                        {apps.map(entry => (
                            <VaultAppTile key={entry.id} icon={iconOf(entry, 'md')} name={entry.name} label={vaultAccountLabel(entry)} badges={<VaultStatusBadge entry={entry} />} usage={entry} onClick={() => onOpen(entry.id)} />
                        ))}
                        {shownPaid.map(account => (
                            <VaultAppTile
                                key={account.connectionId}
                                icon={<AppIcon slug={account.slug} size="md" />}
                                name={account.name}
                                label={account.label}
                                badges={<PaidAccountStatusBadge account={account} />}
                                usage={paidUsage(account, coworkerName)}
                                onClick={() => onOpenPaid(account.connectionId)}
                            />
                        ))}
                    </div>
                </div>
            )}
            {others.length > 0 && (
                <div className="space-y-1.5">
                    {others.map(entry => (
                        <PanelRow
                            key={entry.id}
                            onClick={() => onOpen(entry.id)}
                            leading={iconOf(entry)}
                            title={entry.label ? `${entry.name} · ${entry.label}` : entry.name}
                            description={entry.kind === 'mcp' ? t('addPage.mcp') : t('addPage.secret')}
                            actions={
                                <>
                                    <VaultStatusBadge entry={entry} />
                                    <VaultCoworkerFaces usage={entry} />
                                </>
                            }
                        />
                    ))}
                </div>
            )}
        </>
    )
}

// A paid account names its coworkers by their hub id; the ones the reader cannot see are only counted.
function paidUsage(account: VaultPaidAccount, coworkerName: Map<string, string>): VaultUsage {
    const seen = account.agentIds.filter(id => coworkerName.has(id))
    return {
        sharedWithAll: false,
        coworkers: seen.map(id => ({ id, engineAgentId: id, name: coworkerName.get(id) as string, spaceId: '' })),
        hiddenCoworkers: account.hiddenAgents + account.agentIds.length - seen.length,
    }
}

// A secret has no connection to report, so a working one carries no badge.
export function VaultStatusBadge({ entry }: { entry: Pick<VaultEntryView, 'status' | 'kind' | 'oauth' | 'tokens'> }) {
    const t = useTranslations('vault')
    if (entry.status === 'active')
        return entry.kind === 'secret' ? null : (
            <Badge size="xs" tone="green" glow={false}>
                {t('status.connected')}
            </Badge>
        )
    if (entry.status === 'needs_auth')
        return (
            <Badge size="xs" tone="orange" glow={false}>
                {neverSignedIn(entry) ? t('status.signInRequired') : t('status.needsAuth')}
            </Badge>
        )
    if (entry.status === 'needs_config')
        return (
            <Badge size="xs" tone="neutral" glow={false}>
                {t('status.needsConfig')}
            </Badge>
        )
    return null
}

function VaultSkeleton() {
    return (
        <div className="space-y-4 p-4">
            <div className="@container">
                <div className="grid grid-cols-2 gap-2 @md:grid-cols-3">
                    {Array.from({ length: 6 }, (_, i) => (
                        <div key={i} className="flex flex-col gap-3 rounded-md border p-3">
                            <Skeleton className="size-10 rounded-lg" />
                            <div className="space-y-1.5">
                                <Skeleton className="h-3.5 w-20" />
                                <Skeleton className="h-2.5 w-28 max-w-full" />
                            </div>
                            <Skeleton className="h-6 w-14" />
                        </div>
                    ))}
                </div>
            </div>
            <div className="flex items-center gap-3 rounded-md border p-3">
                <Skeleton className="size-8 rounded-md" />
                <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-28" />
                    <Skeleton className="h-2.5 w-20" />
                </div>
            </div>
        </div>
    )
}
