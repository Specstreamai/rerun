'use client'

import { isWhiteLabel } from '@rerun/contracts'
import { useBrand } from '@/components/brand/BrandProvider'
import { useErrorText } from '@/hooks/useErrorText'
import { enterSandboxAction } from '@/app/api/_actions/workspace.actions'
import { AccountDialog } from '@/components/dialogs/AccountDialog'
import { AiProvidersDialog } from '@/components/dialogs/AiProvidersDialog'
import { ApiKeysDialog } from '@/components/dialogs/ApiKeysDialog'
import { WebhooksDialog } from '@/components/dialogs/webhooks/WebhooksDialog'
import { ServersDialog } from '@/components/dialogs/ServersDialog'
import { ADMIN_URL } from '@rerun/cloud/admin'
import { RERUN_CLOUD } from '@rerun/cloud/edition'
import { SERVERS_ENABLED } from '@rerun/cloud/servers'
import { CreateWorkspaceDialog } from '@/components/dialogs/CreateWorkspaceDialog'
import { useWorkspaceManager } from '@/components/brand/useWorkspaceManager'
import { CreditMeter, UpgradePill } from '@rerun/cloud/billing.client'
import { OrganizationMenuItem } from '@rerun/cloud/organizations.client'
import { ExpertProfileDialog } from '@/components/dialogs/ExpertProfileDialog'
import { KnowledgeBaseDialog } from '@/components/dialogs/KnowledgeBaseDialog'
import { UsageDialog } from '@/components/usage/UsageDialog'
import { PaidAppDialogs, usePaidAppsStore, AppsMenuSection } from '@rerun/cloud/apps.client'
import { useEnabledPaidApps } from '@/components/layout/FeatureFlagsProvider'
import { ComputersDialog } from '@/components/computers/ComputersDialog'
import { VaultDialog } from '@/components/vault/VaultDialog'
import { vaultSignedOutCountAction } from '@/app/api/_actions/vault.actions'
import { WorkspaceMembersDialog } from '@/components/dialogs/WorkspaceMembersDialog'
import { WorkspaceSettingsDialog } from '@/components/dialogs/WorkspaceSettingsDialog'
import { ThemeMenuRow } from '@/components/layout/ThemeMenuRow'
import { ViewMenuRow } from '@/components/workspace-view/ViewMenuRow'
import { LanguageMenuRow } from '@/components/layout/LanguageMenuRow'
import { HelpButton } from '@/components/layout/HelpButton'
import { WhatsNewMenuItem } from '@/components/layout/ToolbarActions'
import { WorkspacePowerDialog, WorkspacePowerMenuItems, type PowerAction } from '@/components/layout/WorkspacePowerControl'
import { WorkspaceLogoImage, WorkspacePill } from '@rerun/ui/chrome'
import { PRICING_ICONS, switchableWorkspaces, WorkspaceSwitchItems } from '@/components/layout/WorkspaceSwitchItems'
import { Badge, Stripes, useIsMobile } from '@rerun/ui/primitives'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useNeedsPlanToConnect } from '@/components/connections/NoPlanNotice'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { activeAgentLimitFor, BILLING_ENABLED, isLifetimePlan, isWorkspaceApiEntitled } from '@rerun/cloud/billing'
import { useBrainProposalCount } from '@/hooks/useBrainProposalCount'
import { useIsAdmin } from '@/hooks/useIsAdmin'
import { useIsTemplateAuthor } from '@/hooks/useIsTemplateAuthor'
import { useRerunCredit } from '@/hooks/useRerunCredit'
import { useAccountStore } from '@/stores/account.store'
import { useBillingStore } from '@/stores/billing.store'
import { useCreatorStore } from '@/stores/creator.store'
import { useBrainStore } from '@/stores/brain.store'
import { useNotificationsStore } from '@/stores/notifications.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { useIsWorkspaceAdmin, useSession } from '@/supabase/session/SessionProvider'
import { BadgeCheck, BarChart3Icon, BellIcon, BrainIcon, ChevronDownIcon, ChevronsUpDownIcon, CreditCardIcon, ExternalLinkIcon, FlaskConical, GaugeIcon, GridIcon, IdCardIcon, KeyIcon, LayersIcon, Loader2Icon, LockIcon, LockKeyholeIcon, LogOutIcon, MonitorIcon, PlusIcon, ServerIcon, SettingsIcon, ShieldCheckIcon, UserPlus, UserRoundIcon, UsersIcon, WebhookIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { abortWorkspaceSwitch, beginWorkspaceSwitch, enterActiveWorkspace } from '@/lib/workspace/workspace-switch'
import Link from 'next/link'
import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { useTranslations } from 'next-intl'

type SessionWorkspace = NonNullable<ReturnType<typeof useSession>['workspace']>

// A menu entry the caller cannot use yet (a member, or a workspace with no plan): shown disabled, with the reason on hover.
function DisabledWithReason({ allowed, reason, className = 'flex w-full', children }: { allowed: boolean; reason: string; className?: string; children: ReactNode }) {
    if (allowed) return <>{children}</>
    return (
        <TooltipDisabledReason reason={reason} side="right" className={className}>
            {children}
        </TooltipDisabledReason>
    )
}

type WorkspaceMenuTranslator = ReturnType<typeof useTranslations<'layout.workspaceMenu'>>

function workspaceSummary(workspace: SessionWorkspace, t: WorkspaceMenuTranslator): string {
    if (workspace.is_sandbox) return t('summary.sandbox')
    const trialing = workspace.subscription_status === 'trialing'
    const agents = trialing ? activeAgentLimitFor(workspace.max_agents, workspace.subscription_status) : workspace.max_agents
    const seats = workspace.max_seats == null ? t('summary.unlimitedSeats') : t('summary.seats', { count: workspace.max_seats })
    const limits = agents == null ? t('summary.limitsUnlimited', { seats }) : t('summary.limits', { agents, seats })
    if (trialing) return t('summary.trial', { limits })
    return isLifetimePlan(workspace) ? t('summary.lifetime', { limits }) : limits
}

// `column`: at the top of the Simple view's list, in the flow, alone: help and the offer sit at its foot.
export function WorkspaceSwitcher({ placement = 'corner' }: { placement?: 'corner' | 'column' }) {
    const whiteLabel = isWhiteLabel(useBrand())
    const manager = useWorkspaceManager()
    const managed = manager !== null
    const tManaged = useTranslations('managed.paused')
    const t = useTranslations('layout.workspaceMenu')
    const errorText = useErrorText()
    const { user, workspace, workspaces, signOut } = useSession()
    const openBilling = useBillingStore(s => s.openBilling)
    const paidApps = useEnabledPaidApps()
    const openApp = usePaidAppsStore(s => s.openApp)
    const appAccounts = usePaidAppsStore(s => s.accountCounts)
    const appsRevision = usePaidAppsStore(s => s.revision)
    const refreshAppAccounts = usePaidAppsStore(s => s.refreshAccountCount)
    const openAccount = useAccountStore(s => s.openAccount)
    const isAdmin = useIsAdmin()
    const workspaceAdmin = useIsWorkspaceAdmin()
    const isTemplateAuthor = useIsTemplateAuthor()
    // In a store rather than here: the return from Stripe's hosted onboarding lands on the home
    // page and has to reopen this panel on its payouts pane.
    const openCreator = useCreatorStore(s => s.openCreator)
    const setCreateTemplateOpen = useCreatorStore(s => s.setCreateOpen)
    // Held in a store rather than here: the foreman opens these three panels too, from a chat that
    // does not own this menu.
    const panel = useWorkspaceSettingsStore(s => s.panel)
    const openWorkspacePanel = useWorkspaceSettingsStore(s => s.openWorkspacePanel)
    const setPanel = useWorkspaceSettingsStore(s => s.setPanel)
    const [serversOpen, setServersOpen] = useState(false)
    const [entering, setEntering] = useState(false)
    const [createOpen, setCreateOpen] = useState(false)
    // The team invite email links straight to this dialog. Read rather than mirrored into state, and
    // closing drops the param so a refresh does not reopen it.
    const searchParams = useSearchParams()
    const router = useRouter()
    const pathname = usePathname()
    const membersLinked = searchParams.get('members') === '1'
    const [profileOpen, setProfileOpen] = useState(false)
    // The confirmation cannot live inside the menu: closing the menu would unmount it before it
    // ever opens.
    const [powerAction, setPowerAction] = useState<PowerAction | null>(null)
    const refreshBrainProposals = useBrainStore(s => s.refreshProposalCount)
    const brainProposals = useBrainProposalCount(Boolean(workspace))
    // Brain, AI providers and the Vault all live on the workspace's machine, and a workspace gets one
    // only once it is on a plan.
    const needsPlan = useNeedsPlanToConnect()
    // Entries of the Vault waiting on a sign-in: read on mount and each time the menu opens.
    const [vaultSignedOut, setVaultSignedOut] = useState(0)
    const refreshVaultSignedOut = useCallback(() => {
        void vaultSignedOutCountAction().then(setVaultSignedOut)
    }, [])
    useEffect(refreshVaultSignedOut, [refreshVaultSignedOut])
    const credit = useRerunCredit()
    // A list beside the menu has no room on a phone: there the header unfolds it in place instead.
    const isMobile = useIsMobile()
    const [switching, setSwitching] = useState(false)

    // An app joins the Apps section of the menu with its first account: counted on mount and again
    // each time a dialog connects or removes one.
    const sandbox = workspace?.is_sandbox ?? true
    useEffect(() => {
        if (sandbox) return
        for (const slug of paidApps) refreshAppAccounts(slug).catch(() => {})
    }, [paidApps, sandbox, appsRevision, refreshAppAccounts])
    const appsInMenu = paidApps.filter(slug => (appAccounts[slug] ?? 0) > 0)

    if (!workspace) return null

    const isExpert = user?.account_role === 'expert'
    const apiEntitled = isWorkspaceApiEntitled(workspace)
    const apiPaused = managed && !apiEntitled
    const needsPlanReason = manager ? tManaged('reason', { manager: manager.name }) : t('needsPlan')
    const sorted = switchableWorkspaces(workspaces)
    const activeIndex = Math.max(0, sorted.findIndex(w => w.id === workspace.id))
    const activeIcon = PRICING_ICONS[activeIndex % PRICING_ICONS.length]

    // Toujours par enterSandboxAction, jamais un simple switch même quand le sandbox existe déjà :
    // l'action est un get-or-create qui réattribue aussi un engine au sandbox qui n'en a pas. Si le
    // pool est vide, elle échoue sans basculer — on reste sur le workspace courant.
    async function handleEnterSandbox() {
        if (entering) return
        setEntering(true)
        beginWorkspaceSwitch()
        const result = await enterSandboxAction()
        if (result.ok) return enterActiveWorkspace()
        abortWorkspaceSwitch()
        toast.error(errorText(result))
        setEntering(false)
    }

    const listInPlace = isMobile && switching
    const trialing = workspace.subscription_status === 'trialing'
    // Refer a friend lives in the plan dialog, which only a paying Stripe subscriber gets.
    const canRefer = !whiteLabel && !managed && BILLING_ENABLED && !workspace.is_sandbox && workspace.subscription_status === 'active' && !!workspace.stripe_customer_id && !isLifetimePlan(workspace)
    const showCredit = !workspace.is_sandbox && !credit.none && (credit.budgetMicros > 0 || managed) && workspace.subscription_status !== 'past_due'

    const apiKeysItem = (
        <DisabledWithReason allowed={workspaceAdmin && !apiPaused} reason={workspaceAdmin ? needsPlanReason : t('adminOnly.apiKeys')}>
            <DropdownMenuItem
                disabled={!workspaceAdmin || apiPaused}
                onSelect={() => (apiEntitled ? openWorkspacePanel('api_keys') : openBilling(undefined, 'api_keys'))}
                className="w-full gap-2 text-muted-foreground"
            >
                <KeyIcon className="size-4" />
                {t('apiKeys')}
                {!apiEntitled && !managed && (
                    <Badge size="xs" tone="brand" glow={false} className="ms-auto font-medium">
                        PRO
                    </Badge>
                )}
            </DropdownMenuItem>
        </DisabledWithReason>
    )

    const webhooksItem = (
        <DisabledWithReason allowed={workspaceAdmin && !apiPaused} reason={workspaceAdmin ? needsPlanReason : t('adminOnly.webhooks')}>
            <DropdownMenuItem
                disabled={!workspaceAdmin || apiPaused}
                onSelect={() => (apiEntitled ? openWorkspacePanel('webhooks') : openBilling(undefined, 'webhooks'))}
                className="w-full gap-2 text-muted-foreground"
            >
                <WebhookIcon className="size-4" />
                {t('webhooks')}
                {!apiEntitled && !managed && (
                    <Badge size="xs" tone="brand" glow={false} className="ms-auto font-medium">
                        PRO
                    </Badge>
                )}
            </DropdownMenuItem>
        </DisabledWithReason>
    )

    const workspacesSection = (
        <>
            <WorkspaceSwitchItems />
            {!managed && (
                <DropdownMenuItem onSelect={() => setCreateOpen(true)} className="gap-2 text-muted-foreground">
                    <PlusIcon className="size-4" />
                    {t('newWorkspace')}
                </DropdownMenuItem>
            )}
        </>
    )

    const identity = (
        <div className="flex min-w-0 flex-1 items-center gap-2.5 text-start">
            <WorkspaceLogoImage src={workspace.icon_url || activeIcon} fallbackSrc={activeIcon} className="size-8 shrink-0 rounded-full object-cover" />
            <div className="min-w-0">
                <div className="truncate text-sm font-medium text-foreground">{workspace.name || t('defaultName')}</div>
                <div className="truncate text-xs text-muted-foreground">{workspaceSummary(workspace, t)}</div>
            </div>
        </div>
    )

    const identityTrigger = isMobile ? (
        <DropdownMenuItem
            aria-expanded={switching}
            onSelect={event => {
                event.preventDefault()
                setSwitching(value => !value)
            }}
            className={cn('p-1', switching && 'bg-accent')}
        >
            {identity}
            <ChevronsUpDownIcon className="size-4 text-muted-foreground" />
        </DropdownMenuItem>
    ) : (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger className="p-1 [&>svg:last-child]:text-muted-foreground">{identity}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-60 max-h-[calc(100dvh-5rem)] overflow-y-auto">{workspacesSection}</DropdownMenuSubContent>
        </DropdownMenuSub>
    )

    // A sandbox has no settings, members nor billing of its own, but it runs on a machine of its own,
    // so it keeps its providers, its knowledge base and the API key the template tools require.
    const headerSection = (
        <div className="flex flex-col gap-2.5 p-0.5">
            {identityTrigger}
            {!listInPlace && (showCredit || !workspace.is_sandbox) && (
                <div className="flex flex-col gap-2.5 px-1 pb-1">
                    {showCredit && (
                        <CreditMeter
                            usedMicros={credit.usedMicros}
                            wholeMicros={credit.budgetMicros}
                            trial={trialing}
                            onOpen={() => (workspaceAdmin ? openBilling(undefined, 'workspace_menu') : undefined)}
                            manager={manager}
                            onAdd={workspaceAdmin && !managed ? () => openBilling(trialing ? undefined : 'credit_pack', 'workspace_menu') : undefined}
                        />
                    )}
                    {!workspace.is_sandbox && (
                        <div className="flex gap-1.5">
                            <DisabledWithReason allowed={workspaceAdmin} reason={t('adminOnly.settings')} className="flex flex-1">
                                <DropdownMenuItem disabled={!workspaceAdmin} onSelect={() => openWorkspacePanel('workspace')} className="h-7 flex-1 justify-center gap-1.5 rounded-md border border-border text-xs text-foreground">
                                    <SettingsIcon className="size-3.5" />
                                    {t('settings')}
                                </DropdownMenuItem>
                            </DisabledWithReason>
                            <DropdownMenuItem onSelect={() => openWorkspacePanel('members')} className="h-7 flex-1 justify-center gap-1.5 rounded-md border border-border text-xs text-foreground">
                                <UsersIcon className="size-3.5" />
                                {t('members')}
                            </DropdownMenuItem>
                        </div>
                    )}
                </div>
            )}
        </div>
    )

    const workspaceItemsSection = (
        <>
            <DisabledWithReason allowed={!needsPlan} reason={needsPlanReason}>
                <DropdownMenuItem disabled={needsPlan} onSelect={() => openWorkspacePanel('knowledge_base')} className="gap-2 text-muted-foreground">
                    <BrainIcon className="size-4" />
                    {t('brain')}
                    {brainProposals > 0 && (
                        <span className="ms-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] text-white tabular-nums" aria-label={t('brainProposals', { count: brainProposals })}>
                            {brainProposals}
                        </span>
                    )}
                </DropdownMenuItem>
            </DisabledWithReason>
            <DisabledWithReason allowed={!needsPlan} reason={needsPlanReason}>
                <DropdownMenuItem disabled={needsPlan} onSelect={() => openWorkspacePanel('ai_providers')} className="gap-2 text-muted-foreground">
                    <LockKeyholeIcon className="size-4" />
                    {t('aiProviders')}
                </DropdownMenuItem>
            </DisabledWithReason>
            <DisabledWithReason allowed={!needsPlan} reason={needsPlanReason}>
                <DropdownMenuItem disabled={needsPlan} onSelect={() => openWorkspacePanel('vault')} className="gap-2 text-muted-foreground">
                    <LockIcon className="size-4" />
                    {t('vault')}
                    {vaultSignedOut > 0 && <span className="ms-auto size-2 rounded-full bg-attention" aria-label={t('vaultSignedOut')} />}
                </DropdownMenuItem>
            </DisabledWithReason>
            {!whiteLabel && (
                <DisabledWithReason allowed={!needsPlan} reason={needsPlanReason}>
                    <DropdownMenuItem disabled={needsPlan} onSelect={() => openWorkspacePanel('computers')} className="gap-2 text-muted-foreground">
                        <MonitorIcon className="size-4" />
                        {t('computers')}
                    </DropdownMenuItem>
                </DisabledWithReason>
            )}
            <DisabledWithReason allowed={!needsPlan} reason={needsPlanReason}>
                <DropdownMenuItem disabled={needsPlan} onSelect={() => openWorkspacePanel('usage')} className="gap-2 text-muted-foreground">
                    <BarChart3Icon className="size-4" />
                    {t('usage')}
                </DropdownMenuItem>
            </DisabledWithReason>
            {apiKeysItem}
            {webhooksItem}
            {SERVERS_ENABLED && (
                <DisabledWithReason allowed={workspaceAdmin} reason={t('adminOnly.servers')}>
                    <DropdownMenuItem disabled={!workspaceAdmin} onSelect={() => setServersOpen(true)} className="gap-2 text-muted-foreground">
                        <ServerIcon className="size-4" />
                        {t('servers')}
                    </DropdownMenuItem>
                </DisabledWithReason>
            )}
            {BILLING_ENABLED && !managed && !workspace.is_sandbox && (
                <DisabledWithReason allowed={workspaceAdmin} reason={t('adminOnly.billing')}>
                    <DropdownMenuItem disabled={!workspaceAdmin} onSelect={() => openBilling()} className="gap-2 text-muted-foreground">
                        <CreditCardIcon className="size-4" />
                        {t('billing')}
                    </DropdownMenuItem>
                </DisabledWithReason>
            )}
            {manager?.billingUrl && (
                <DisabledWithReason allowed={workspaceAdmin} reason={t('adminOnly.billing')}>
                    <DropdownMenuItem asChild disabled={!workspaceAdmin} className="w-full gap-2 text-muted-foreground">
                        <a href={workspaceAdmin ? manager.billingUrl : undefined} target="_blank" rel="noopener noreferrer">
                            <CreditCardIcon className="size-4" />
                            {t('billing')}
                            <ExternalLinkIcon className="ms-auto size-3.5" />
                        </a>
                    </DropdownMenuItem>
                </DisabledWithReason>
            )}
            {canRefer && (
                <DisabledWithReason allowed={workspaceAdmin} reason={t('adminOnly.billing')}>
                    <DropdownMenuItem disabled={!workspaceAdmin} onSelect={() => openBilling('referrals', 'invite_friends')} className="gap-2 text-muted-foreground">
                        <UserPlus className="size-4" />
                        {t('inviteFriends')}
                        <Badge size="xs" tone="green" className="ms-auto">
                            {t('freeMonth')}
                        </Badge>
                    </DropdownMenuItem>
                </DisabledWithReason>
            )}
            <WhatsNewMenuItem />
            {!workspace.is_sandbox && appsInMenu.length > 0 && <AppsMenuSection apps={appsInMenu} onOpen={slug => openApp(slug)} />}
            <OrganizationMenuItem offer={!managed && !workspace.is_sandbox} />
        </>
    )

    const templatesMenu = isTemplateAuthor && !managed && (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2 text-muted-foreground">
                <LayersIcon className="size-4" />
                {t('templates')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-48">
                <DropdownMenuItem onSelect={() => openCreator()} className="gap-2 text-muted-foreground">
                    <GridIcon className="size-4" />
                    {t('myTemplates')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setCreateTemplateOpen(true)} className="gap-2 text-muted-foreground">
                    <PlusIcon className="size-4" />
                    {t('newTemplate')}
                </DropdownMenuItem>
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    )

    const expertMenu = isExpert && !managed && (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger className={cn('gap-2', workspace.is_sandbox ? 'text-primary' : 'text-muted-foreground')}>
                <BadgeCheck className="size-4" />
                {t('expert')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-48">
                <DropdownMenuItem
                    disabled={entering || workspace.is_sandbox}
                    onSelect={() => handleEnterSandbox()}
                    className={cn('gap-2', workspace.is_sandbox ? 'text-primary' : 'text-primary/90 focus:text-primary')}
                >
                    {entering ? <Loader2Icon className="size-4 animate-spin" /> : <FlaskConical className="size-4" />}
                    <span className="flex-1">{entering ? t('preparingSandbox') : t('sandbox')}</span>
                </DropdownMenuItem>
                {user?.expert_profile_id && (
                    <DropdownMenuItem onSelect={() => setProfileOpen(true)} className="gap-2 text-muted-foreground">
                        <IdCardIcon className="size-4" />
                        {t('publicProfile')}
                    </DropdownMenuItem>
                )}
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    )

    // The admin panel and the machine controls belong to Rerun Cloud; a self-hosted install has neither.
    const adminMenu = RERUN_CLOUD && isAdmin && (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2 text-muted-foreground">
                <ShieldCheckIcon className="size-4" />
                {t('admin')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-48">
                <DropdownMenuItem asChild className="gap-2 text-muted-foreground">
                    <Link href={`${ADMIN_URL}/admin`}>
                        <GaugeIcon className="size-4" />
                        {t('adminPanel')}
                    </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <WorkspacePowerMenuItems onPick={setPowerAction} />
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    )

    const rolesSection = (templatesMenu || expertMenu || adminMenu) && (
        <>
            {templatesMenu}
            {expertMenu}
            {adminMenu}
        </>
    )

    const footerSection = (
        <>
            <ThemeMenuRow />
            <ViewMenuRow />
            <LanguageMenuRow />
            <DropdownMenuItem onSelect={() => useNotificationsStore.getState().openNotifications()} className="gap-2 text-muted-foreground">
                <BellIcon className="size-4" />
                {t('notifications')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openAccount()} className="gap-2 text-muted-foreground">
                <UserRoundIcon className="size-4" />
                {t('account')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={signOut} className="gap-2 text-muted-foreground">
                <LogOutIcon className="size-4" />
                {t('signOut')}
            </DropdownMenuItem>
        </>
    )

    // From the workspace and what runs on it to the person using it. The other workspaces hang off the header.
    const sections = (listInPlace ? [headerSection, workspacesSection] : [headerSection, workspaceItemsSection, rolesSection, footerSection]).filter(Boolean)

    return (
        // Leaves room for the view controls in the top-right corner: on a phone the workspace name
        // truncates rather than pushing the row under them.
        <div className={cn('flex items-center gap-2', placement === 'column' ? 'min-w-0' : 'absolute top-(--chrome-top) start-4 z-40 max-w-[calc(100%-2*var(--chrome-edge)-var(--chrome-size)-var(--chrome-gap))]')}>
            <DropdownMenu
                modal={false}
                onOpenChange={open => {
                    if (!open) return setSwitching(false)
                    void refreshBrainProposals()
                    refreshVaultSignedOut()
                    if (!workspace.is_sandbox) for (const slug of paidApps) refreshAppAccounts(slug).catch(() => {})
                }}
            >
                {placement === 'column' ? (
                    <DropdownMenuTrigger asChild>
                        <button type="button" className="relative flex h-8 max-w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent">
                            {workspace.is_sandbox && <Stripes className="rounded-md" color="color-mix(in oklab, var(--foreground) 6%, transparent)" />}
                            <span className="relative shrink-0">
                                <WorkspaceLogoImage src={workspace.icon_url || activeIcon} fallbackSrc={activeIcon} className="size-6 rounded-md object-cover" />
                                {brainProposals > 0 && <span className="pointer-events-none absolute -top-0.5 -end-0.5 size-2 rounded-full bg-destructive ring-2 ring-sidebar" />}
                            </span>
                            <span dir="auto" className="relative truncate">{workspace.name || t('defaultName')}</span>
                            <ChevronDownIcon className="relative size-3.5 shrink-0 text-muted-foreground" />
                        </button>
                    </DropdownMenuTrigger>
                ) : (
                    <div className="relative min-w-0">
                        <DropdownMenuTrigger asChild>
                            <WorkspacePill className="max-w-full shrink" name={workspace.name || t('defaultName')} iconUrl={workspace.icon_url || activeIcon} fallbackIconUrl={activeIcon} stripes={workspace.is_sandbox} />
                        </DropdownMenuTrigger>
                        {brainProposals > 0 && <span className="pointer-events-none absolute top-0.5 end-0.5 size-2 rounded-full bg-destructive ring-2 ring-card" />}
                    </div>
                )}
                <DropdownMenuContent
                    align="start"
                    side="bottom"
                    className="w-64 max-h-[calc(100dvh-5rem)] overflow-y-auto"
                >
                    {sections.map((section, index) => (
                        <Fragment key={index}>
                            {index > 0 && <DropdownMenuSeparator />}
                            {section}
                        </Fragment>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
            {/* The Simple view's list keeps them at its foot, out of the way of the workspace's name. */}
            {placement === 'corner' && (
                <>
                    <HelpButton />
                    <UpgradePill />
                </>
            )}

            <AccountDialog />
            <CreateWorkspaceDialog open={createOpen} onOpenChange={setCreateOpen} />
            <WorkspaceSettingsDialog open={panel === 'workspace'} onOpenChange={open => setPanel(open ? 'workspace' : null)} fallbackIconUrl={activeIcon} />
            <WorkspaceMembersDialog
                open={panel === 'members' || membersLinked}
                onOpenChange={open => {
                    setPanel(open ? 'members' : null)
                    if (!open && membersLinked) router.replace(pathname, { scroll: false })
                }}
            />
            <ApiKeysDialog open={panel === 'api_keys'} onOpenChange={open => setPanel(open ? 'api_keys' : null)} />
            <WebhooksDialog open={panel === 'webhooks'} onOpenChange={open => setPanel(open ? 'webhooks' : null)} />
            {SERVERS_ENABLED && <ServersDialog open={serversOpen} onOpenChange={setServersOpen} />}
            <AiProvidersDialog open={panel === 'ai_providers'} onOpenChange={open => setPanel(open ? 'ai_providers' : null)} />
            <VaultDialog
                open={panel === 'vault'}
                onOpenChange={open => {
                    setPanel(open ? 'vault' : null)
                    if (!open) refreshVaultSignedOut()
                }}
            />
            <ComputersDialog open={panel === 'computers'} onOpenChange={open => setPanel(open ? 'computers' : null)} />
            <UsageDialog open={panel === 'usage'} onOpenChange={open => setPanel(open ? 'usage' : null)} />
            <KnowledgeBaseDialog open={panel === 'knowledge_base'} onOpenChange={open => setPanel(open ? 'knowledge_base' : null)} />
            <PaidAppDialogs apps={paidApps} />
            <WorkspacePowerDialog action={powerAction} onOpenChange={open => setPowerAction(open ? powerAction : null)} />
            {isExpert && <ExpertProfileDialog open={profileOpen} onOpenChange={setProfileOpen} />}
        </div>
    )
}
