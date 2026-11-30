'use client'

import { isAdminEmail } from '@/lib/auth/admin-emails'
import { Database } from '@/app/api/database.types'
import { routes } from '@/lib/routes'
import { resetCrisp } from '@/lib/crisp'
import { isSubscriptionEntitled, TRIAL_CARD_PROPERTY, trialArm } from '@rerun/cloud/billing'
import { createClient } from '@/supabase/client'
import { useBoardStore } from '@/stores/board.store'
import { useForemanStore } from '@/stores/foreman.store'
import { usePresenceHeartbeat } from '@/hooks/usePresenceHeartbeat'
import { useRealtimeSubscription } from '@/supabase/useRealtimeSubscription'
import { enterActiveWorkspace, isWorkspaceSwitchInFlight } from '@/lib/workspace/workspace-switch'
import { opensOnHost, pickHostWorkspace, type HostMembership, type HostScope } from '@/lib/workspace/host-workspace'
import { clearTabWorkspace, installWorkspaceHeader, pinTabWorkspace, readLastHostWorkspace, readTabWorkspace, readUrlWorkspace, rememberHostWorkspace } from '@/lib/workspace/tab-workspace'
import { PHONE_STATUS_COLUMNS, phoneStatusOf, type PhoneStatus } from '@rerun/cloud/phone'
import { awaitSignupStamp } from '@/supabase/session/signup-stamp'
import { Session } from '@supabase/supabase-js'
import { track, readAttribution, getCookie, identifyPerson, setSharedCookie, deleteSharedCookie } from '@rerun/analytics/client'
import { experimentProperties, readExperimentCookie, STALE_EXPERIMENT_PROPERTIES } from '@rerun/analytics/experiments'
import { SIGNUP_INTENT_COOKIE, type SignupMethod } from '@rerun/analytics'
import { clearSessionHintCookie, reportAdConversion, reportAffiliateSignup } from '@rerun/contracts'
import posthog from 'posthog-js'
import { useRouter } from 'next/navigation'
import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { selectMany, selectMaybeSingle, selectSingle } from '../supabase-helpers'
import { SESSION_USER_COLUMNS, SESSION_WORKSPACE_COLUMNS } from './session-columns'

type Workspace = Pick<
    Database['public']['Tables']['workspaces']['Row'],
    | 'id'
    | 'name'
    | 'icon_url'
    | 'plan'
    | 'stripe_customer_id'
    | 'max_agents'
    | 'max_seats'
    | 'model_access'
    | 'custom_integrations'
    | 'api_access'
    | 'lifetime_tier'
    | 'subscription_status'
    | 'current_period_end'
    | 'trial_ends_at'
    | 'rerun_used_micros'
    | 'rerun_budget_micros'
    | 'rerun_topup_micros'
    | 'rerun_period_anchor'
    | 'rerun_credit_paused_at'
    | 'is_sandbox'
    | 'onboarded_at'
    | 'boxes_archived_at'
    | 'locale'
    | 'organization_id'
>
type User = Pick<Database['public']['Tables']['users']['Row'], 'id' | 'created_at' | 'workspace_id' | 'email_notification_prefs' | 'account_role' | 'expert_profile_id' | 'signed_up_at' | 'locale'>
type WorkspaceAnswers = Database['public']['Tables']['workspace_onboarding']['Row']['answers']
export type WorkspaceRole = Database['public']['Enums']['workspace_role']
export type BoxScope = 'all' | 'assigned'

function toBoxScope(value: string | null | undefined): BoxScope {
    return value === 'assigned' ? 'assigned' : 'all'
}

const FRESH_SIGNUP_MS = 60 * 60 * 1000

installWorkspaceHeader()

// Whether a verified phone number stands between this account and the app. `unknown` is the gap
// between an account being born and its signup reaching this tab: nothing may start on its own
// until it is settled, or the foreman would open the conversation under the wall about to rise.
export type PhoneStep = 'unknown' | 'pending' | 'clear'

export type SessionContextValue = {
    user: User | null
    workspace: Workspace | null
    // What the workspace's onboarding learned about the company (industry, tools…). Read once per
    // workspace and again when it is stamped onboarded, rather than streamed: it is only ever read
    // to pre-filter suggestions.
    workspaceAnswers: WorkspaceAnswers | null
    // The caller's role in the tab's workspace, `null` until it is read.
    role: WorkspaceRole | null
    // Whether the caller uses every Box open to the workspace or only the ones named to them,
    // `null` until it is read. Meaningless for an admin, who reaches every Box.
    boxScope: BoxScope | null
    // Here for the organization that runs the workspace, and invisible to its members. `undefined`
    // until it is read.
    organizationStaff?: boolean
    workspaces: Workspace[]
    session: Session | null
    phoneStep: PhoneStep
    // `null` until it is read, like `unknown` for the wall.
    phoneStatus: PhoneStatus | null
    refreshPhoneStep: () => Promise<void>
    loading: boolean
    signOut: () => Promise<void>
    // On-demand re-read of the workspace row, for a caller that just changed it server-side and
    // cannot wait on the realtime channel.
    refreshWorkspace: () => Promise<void>
    // Same for the `users` row: the signup form calls it once the server has stamped the signup.
    refreshUser: () => Promise<void>
}

const SessionContext = createContext<SessionContextValue | null>(null)

// What the server already read for the page it renders, so the board does not wait for the browser
// to read it again.
export type InitialSession = { user: User; workspace: Workspace; role: WorkspaceRole; boxScope: string; organizationStaff: boolean }

// `hostScope` is which workspaces the host opens, as the server said: the two pick by the same rule.
export function SessionProvider({ children, initial = null, hostScope = null }: PropsWithChildren<{ initial?: InitialSession | null; hostScope?: HostScope | null }>) {
    const [user, setUser] = useState<User | null>(null)
    const [workspace, setWorkspace] = useState<Workspace | null>(null)
    const [loadedAnswers, setLoadedAnswers] = useState<{ workspaceId: number; answers: WorkspaceAnswers | null } | null>(null)
    const [loadedRole, setLoadedRole] = useState<{ workspaceId: number; role: WorkspaceRole; boxScope: BoxScope; organizationStaff: boolean } | null>(null)
    const [roleReads, setRoleReads] = useState(0)
    const [workspaces, setWorkspaces] = useState<Workspace[]>([])
    const [session, setSession] = useState<Session | null>(null)
    const [phoneRead, setPhoneRead] = useState<{ userId: string; status: PhoneStatus } | null>(null)
    const [userLoading, setUserLoading] = useState(true)
    const [workspaceLoading, setWorkspaceLoading] = useState(true)
    const supabase = createClient()
    const router = useRouter()
    const sessionUserId = useRef<string | null>(null)
    const loadedUserIdRef = useRef<string | null>(null)
    const userReadSeq = useRef(0)
    const loadedWorkspaceRef = useRef<{ userId: string; workspaceId: number } | null>(null)
    const storedWorkspaceIdRef = useRef<number | null>(null)
    const initialRef = useRef(initial)

    // The `users` row is read from the auth events alone: INITIAL_SESSION fires as soon as the
    // listener is attached, so a read on mount on top of it fetched the same row twice.
    useEffect(() => {
        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            // Signing into another account swaps the account under the app: the `users` row and the
            // workspace still in hand belong to the one being left behind, and the fetch that
            // replaces them is asynchronous. Dropping them here, loading flags included, is what
            // keeps everything reading the session from deciding on that stale identity in between.
            const nextUserId = session?.user?.id ?? null
            const previousUserId = sessionUserId.current
            const switchedAccount = event !== 'INITIAL_SESSION' && event !== 'SIGNED_OUT' && nextUserId !== previousUserId
            sessionUserId.current = nextUserId
            if (switchedAccount) {
                if (previousUserId) resetCrisp()
                setUser(null)
                setUserLoading(true)
                setWorkspace(null)
                setWorkspaceLoading(true)
                useBoardStore.getState().reset()
                useForemanStore.getState().reset()
                clearTabWorkspace()
                // Every event until the new workspace loads would otherwise carry the one left behind.
                posthog.unregister('workspace_id')
            }

            if (event === 'SIGNED_OUT') {
                useBoardStore.getState().reset()
                clearTabWorkspace()
                posthog.reset()
                resetCrisp()
                // The middleware clears it too, but the navigation that follows a sign-out can be
                // served from the router cache without ever reaching it, and the landing would keep
                // offering a dashboard to someone who just left.
                clearSessionHintCookie()
                setUser(null)
                setWorkspace(null)
                setWorkspaces([])
            }
            setSession(session)
            // A refreshed token carries the same account: the row it would read back is the one in
            // hand, and the realtime channel below already follows its changes.
            if (event === 'TOKEN_REFRESHED' && !switchedAccount && loadedUserIdRef.current === nextUserId) return
            if (event === 'INITIAL_SESSION') applyInitialSession(nextUserId)
            fetchUser()
        })

        return () => subscription.unsubscribe()
    }, [])

    // Keyed on what the read depends on, not on the row object: every realtime update of `users`
    // hands a new object, and each one used to re-read the workspace. `user.workspace_id` is the
    // tab's own workspace, which a switch made in another tab leaves alone. Should it still move,
    // the app reloads like any switch: swapping the context alone would leave every cache and
    // store on the previous workspace.
    useEffect(() => {
        if (!user?.workspace_id) return
        const loaded = loadedWorkspaceRef.current
        if (loaded?.userId === user.id && loaded.workspaceId !== user.workspace_id) {
            if (!isWorkspaceSwitchInFlight()) enterActiveWorkspace()
            return
        }
        loadedWorkspaceRef.current = { userId: user.id, workspaceId: user.workspace_id }
        pinTabWorkspace(user.workspace_id)
        if (hostScope?.organizationId) rememberHostWorkspace(user.workspace_id)
        fetchWorkspace()
    }, [user?.id, user?.workspace_id])

    useEffect(() => {
        if (user?.id) {
            fetchWorkspaces()
        }
    }, [user?.id])

    const workspaceId = workspace?.id ?? null
    const memberId = user?.id ?? null
    const role = loadedRole && loadedRole.workspaceId === workspaceId ? loadedRole.role : null
    const boxScope = loadedRole && loadedRole.workspaceId === workspaceId ? loadedRole.boxScope : null
    const organizationStaff = loadedRole && loadedRole.workspaceId === workspaceId ? loadedRole.organizationStaff : undefined
    useEffect(() => {
        if (!memberId || workspaceId === null) return
        let cancelled = false
        void selectMaybeSingle(supabase, 'workspace_members', ['role', 'box_scope', 'organization_staff'] as const, { user_id: memberId, workspace_id: workspaceId }).then(({ data }) => {
            if (!cancelled && data) setLoadedRole({ workspaceId, role: data.role, boxScope: toBoxScope(data.box_scope), organizationStaff: data.organization_staff })
        })
        return () => {
            cancelled = true
        }
    }, [memberId, workspaceId, roleReads])

    // Keyed by workspace so a switch never shows the previous workspace's answers while the new ones load.
    const workspaceAnswers = loadedAnswers && loadedAnswers.workspaceId === workspaceId ? loadedAnswers.answers : null
    useEffect(() => {
        if (workspaceId === null) return
        let cancelled = false
        void selectMaybeSingle(supabase, 'workspace_onboarding', ['answers'] as const, { workspace_id: workspaceId }).then(({ data }) => {
            if (!cancelled) setLoadedAnswers({ workspaceId, answers: data?.answers ?? null })
        })
        return () => {
            cancelled = true
        }
    }, [workspaceId, workspace?.onboarded_at])

    // `is_internal` lets PostHog filter the team out of every funnel, and the $set_once UTMs
    // freeze first-touch attribution on the person even when the event-level cookie is gone.
    useEffect(() => {
        const email = session?.user?.email
        if (email) {
            const attribution = readAttribution()
            identifyPerson(
                email,
                { email, is_internal: isAdminEmail(email) },
                {
                    initial_utm_source: attribution.utm_source,
                    initial_utm_campaign: attribution.utm_campaign,
                    initial_referrer_domain: attribution.referrer_domain,
                },
            )
        }
    }, [session?.user?.email])

    // Super property: every client event carries the workspace it happened in, which is the id
    // Stripe metadata and the server-side lifecycle events are keyed on. Cleared by
    // posthog.reset() on sign-out.
    useEffect(() => {
        if (workspace?.id) posthog.register({ workspace_id: workspace.id })
    }, [workspace?.id])

    // Le bras du test A/B est tiré sur la landing et vit dans le cookie `rerun-ab`, posé sur
    // `.rerun.build` : le relire ici est ce qui fait porter le bras aux events de l'app, du signup
    // jusqu'à l'activation. S'en remettre à la propagation des super-properties de PostHog ne
    // suffirait pas, sa persistance est `localStorage+cookie` et le localStorage ne traverse pas les
    // sous-domaines. Rejoué à chaque changement d'identité, parce que `posthog.reset()` les efface.
    useEffect(() => {
        for (const stale of STALE_EXPERIMENT_PROPERTIES) posthog.unregister(stale)
        const properties = experimentProperties(readExperimentCookie())
        if (Object.keys(properties).length > 0) posthog.register(properties)
    }, [session?.user?.id])

    // The trial test is drawn from the workspace, so only a workspace still facing the offer is
    // enrolled. The person property, set once, is what splits the server-side events
    // (`trial_started`, `subscription_started`), which carry no super property.
    const trialTestArm = workspace && !workspace.trial_ends_at && !workspace.is_sandbox && !isSubscriptionEntitled(workspace.subscription_status) ? trialArm(workspace.id) : null
    useEffect(() => {
        if (!trialTestArm) return
        posthog.register({ [TRIAL_CARD_PROPERTY]: trialTestArm })
        posthog.setPersonProperties(undefined, { [TRIAL_CARD_PROPERTY]: trialTestArm })
    }, [trialTestArm, session?.user?.id])

    // The intent cookie says an account is about to be born: every sign-in path that can land on an
    // account already signed up leaves it out, or has it cleared (`/auth/callback` for Google). It is
    // emitted once `signed_up_at` reaches this row, the server stamping it the moment the account is
    // provisioned. The freshness window only guards against a forgotten cookie.
    const signedUpAt = user?.id === session?.user?.id ? user?.signed_up_at : null
    useEffect(() => {
        const authUser = session?.user
        if (!authUser || !signedUpAt) return
        if (getCookie('rr_signup_at')) return
        const method = getCookie(SIGNUP_INTENT_COOKIE) as SignupMethod | undefined
        if (!method) return
        if (Date.now() - Date.parse(signedUpAt) > FRESH_SIGNUP_MS) {
            deleteSharedCookie(SIGNUP_INTENT_COOKIE)
            return
        }
        track('account_created', { method, ...readAttribution() })
        // The only moment an affiliate can be credited: the referral cookie is still there, and
        // this effect is the one place that knows the account is new rather than merely signed in.
        reportAffiliateSignup({ email: authUser.email, externalUserId: authUser.id })
        reportAdConversion({ event: 'CompleteRegistration' })
        setSharedCookie('rr_signup_at', String(Date.now()))
        deleteSharedCookie(SIGNUP_INTENT_COOKIE)
    }, [session?.user?.id, signedUpAt])

    const accountId = session?.user?.id ?? null

    // A row read before the server stamped the signup keeps being asked for the stamp: it normally
    // comes back through realtime, and this covers a socket that missed it, which a mobile webview
    // that had just reconnected once managed, leaving the tab without a wall nor a foreman.
    useEffect(() => {
        if (!accountId || user?.id !== accountId || user.signed_up_at) return
        const controller = new AbortController()
        void awaitSignupStamp(async () => (await selectMaybeSingle(supabase, 'users', ['signed_up_at'] as const, { id: accountId })).data?.signed_up_at ?? null, controller.signal).then(stamp => {
            if (stamp) setUser(previous => (previous?.id === accountId ? { ...previous, signed_up_at: stamp } : previous))
        })
        return () => controller.abort()
    }, [accountId, user?.id, user?.signed_up_at])

    // The server requires the phone before it stamps the signup, so by the time `signed_up_at`
    // reaches this tab the row is there to be read, or never will be. A failed read leaves the app
    // open rather than lock someone behind a wall that cannot tell whether it applies.
    const readPhoneStep = useCallback(async () => {
        if (!accountId) return null
        const { data } = await selectMaybeSingle(supabase, 'user_phones', PHONE_STATUS_COLUMNS, { user_id: accountId })
        return { userId: accountId, status: phoneStatusOf(data) }
    }, [accountId])
    useEffect(() => {
        if (signedUpAt) void readPhoneStep().then(setPhoneRead)
    }, [signedUpAt, readPhoneStep])
    const refreshPhoneStep = useCallback(async () => setPhoneRead(await readPhoneStep()), [readPhoneStep])

    // Another tab, the installed app or a phone sign-in can verify the number: the wall follows the
    // row. A resync waits for the signup like the first read, or it would find no row yet and clear.
    useRealtimeSubscription('user_phones', {
        channelId: 'phone-step-provider',
        filter: accountId ? { column: 'user_id', value: accountId } : undefined,
        enabled: !!accountId,
        onInsert: row => setPhoneRead({ userId: row.user_id, status: phoneStatusOf(row) }),
        onUpdate: row => setPhoneRead({ userId: row.user_id, status: phoneStatusOf(row) }),
        onResync: () => {
            if (signedUpAt) void refreshPhoneStep()
        },
    })
    const phoneStatus = accountId && phoneRead?.userId === accountId ? phoneRead.status : null
    // Nobody owes an organization's address a number.
    const phoneStep: PhoneStep = !accountId || hostScope?.organizationId ? 'clear' : !phoneStatus ? 'unknown' : phoneStatus === 'pending' ? 'pending' : 'clear'

    useRealtimeSubscription('users', {
        channelId: 'user-provider',
        filter: user?.id ? { column: 'id', value: user.id } : undefined,
        enabled: !!user?.id,
        onUpdate: updatedUser => {
            setUser(previous => ({ ...(updatedUser as User), workspace_id: previous?.workspace_id ?? updatedUser.workspace_id }))
            if (updatedUser.workspace_id !== storedWorkspaceIdRef.current) {
                storedWorkspaceIdRef.current = updatedUser.workspace_id
                void fetchWorkspaces()
            }
        },
        onResync: () => {
            if (accountId && !signedUpAt) void fetchUser()
        },
    })

    useRealtimeSubscription('workspaces', {
        channelId: 'workspace-provider',
        filter: user?.workspace_id ? { column: 'id', value: user.workspace_id } : undefined,
        enabled: !!user?.workspace_id,
        onUpdate: updatedWorkspace => {
            setWorkspace(updatedWorkspace as Workspace)
        },
    })

    useRealtimeSubscription('workspace_members', {
        channelId: 'workspace-members-provider',
        filter: user?.id ? { column: 'user_id', value: user.id } : undefined,
        enabled: !!user?.id,
        onInsert: () => fetchWorkspaces(),
        onUpdate: row => {
            if (row.workspace_id === workspaceId) setLoadedRole({ workspaceId: row.workspace_id, role: row.role, boxScope: toBoxScope(row.box_scope), organizationStaff: row.organization_staff })
        },
        onDelete: () => fetchWorkspaces(),
        onResync: () => setRoleReads(reads => reads + 1),
    })

    // Applied once the browser knows its own account, never at the first render: the server's HTML
    // stays the one it drew, and a session of another account, or a tab pinned to another workspace,
    // keeps the reads below. They still run behind it and replace it with what they find.
    function applyInitialSession(accountId: string | null) {
        const given = initialRef.current
        initialRef.current = null
        if (!given || given.user.id !== accountId) return
        if (readUrlWorkspace() !== null) return
        const pinned = readTabWorkspace()
        if (pinned !== null && pinned !== given.workspace.id) return
        loadedUserIdRef.current = given.user.id
        storedWorkspaceIdRef.current = given.user.workspace_id
        setUser(given.user)
        setUserLoading(false)
        setWorkspace(given.workspace)
        setWorkspaceLoading(false)
        setLoadedRole({ workspaceId: given.workspace.id, role: given.role, boxScope: toBoxScope(given.boxScope), organizationStaff: given.organizationStaff })
    }

    // Only the latest read lands: an older one still in flight, the one SIGNED_IN fired before the
    // signup was stamped or the one for an account since left, would otherwise write over a newer row.
    // Without a session there is no row to read, only a refusal.
    async function fetchUser() {
        const seq = ++userReadSeq.current
        if (!sessionUserId.current) {
            loadedUserIdRef.current = null
            storedWorkspaceIdRef.current = null
            setUser(null)
            setUserLoading(false)
            return
        }
        const { data } = await selectSingle(supabase, 'users', SESSION_USER_COLUMNS, {})
        const tabUser = data && { ...data, workspace_id: await resolveTabWorkspace(data) }
        if (seq !== userReadSeq.current) return
        loadedUserIdRef.current = data?.id ?? null
        storedWorkspaceIdRef.current = data?.workspace_id ?? null
        setUser(tabUser)
        setUserLoading(false)
    }

    // The tab's pin stands only while the account still belongs to it: one left behind by another
    // account in this browser or a removal falls back on the stored workspace. Checked on the membership,
    // since every workspace row is readable. A workspace named in the URL comes first: it is the
    // landing of a flow that just moved the account (an accepted invitation, a creator's sandbox).
    async function resolveTabWorkspace(row: User): Promise<number> {
        if (hostScope) {
            const memberships = await readMemberships(row.id)
            return pickHostWorkspace(hostScope, memberships, [readUrlWorkspace(), readTabWorkspace(), row.workspace_id, readLastHostWorkspace()]) ?? row.workspace_id
        }
        const pinned = readUrlWorkspace() ?? readTabWorkspace()
        if (pinned === null || pinned === row.workspace_id) return row.workspace_id
        const { data } = await selectMaybeSingle(supabase, 'workspace_members', ['workspace_id'] as const, { user_id: row.id, workspace_id: pinned })
        return data ? pinned : row.workspace_id
    }

    async function readMemberships(userId: string): Promise<HostMembership[]> {
        const rows = await readOwnRows(userId)
        if (rows.length === 0) return []
        const { data } = await selectMany(supabase, 'workspaces', ['id', 'organization_id'] as const, { id: rows.map(row => row.workspace_id) })
        const organizations = new Map((data ?? []).map(workspace => [workspace.id, workspace.organization_id]))
        return rows.flatMap(row => (organizations.has(row.workspace_id) ? [{ workspaceId: row.workspace_id, organizationId: organizations.get(row.workspace_id) ?? null, joinedAt: row.created_at }] : []))
    }

    async function readOwnRows(userId: string) {
        const { data } = await selectMany(supabase, 'workspace_members', ['workspace_id', 'created_at'] as const, { user_id: userId })
        return data ?? []
    }

    async function fetchWorkspace() {
        const { data } = await selectSingle(supabase, 'workspaces', SESSION_WORKSPACE_COLUMNS, { id: user?.workspace_id })
        setWorkspace(data)
        setWorkspaceLoading(false)
    }

    async function fetchWorkspaces() {
        if (!user?.id) return
        const ids = (await readOwnRows(user.id)).map(row => row.workspace_id)
        // Removed from the workspace this tab is on: it reloads onto the one the server moved the
        // account to. Not when that is the stored one, which would reload into the same place.
        const tabWorkspaceId = user.workspace_id
        if (tabWorkspaceId && tabWorkspaceId !== storedWorkspaceIdRef.current && !ids.includes(tabWorkspaceId) && !isWorkspaceSwitchInFlight()) {
            enterActiveWorkspace()
            return
        }
        if (ids.length === 0) {
            setWorkspaces([])
            return
        }
        const { data } = await selectMany(supabase, 'workspaces', SESSION_WORKSPACE_COLUMNS, { id: ids })
        setWorkspaces((data ?? []).filter(row => opensOnHost(hostScope, row.organization_id)))
    }

    usePresenceHeartbeat(!!user?.id)

    const signOut = async () => {
        await supabase.auth.signOut({ scope: 'local' })
        router.push(routes.auth)
    }

    return <SessionContext.Provider value={{ user, workspace, workspaceAnswers, role, boxScope, organizationStaff, workspaces, session, phoneStep, phoneStatus, refreshPhoneStep, loading: userLoading || workspaceLoading, signOut, refreshWorkspace: fetchWorkspace, refreshUser: fetchUser }}>{children}</SessionContext.Provider>
}

// For the render labs, which draw session-bound components with no signed-in user behind them.
export function SessionFixture({ value, children }: PropsWithChildren<{ value: SessionContextValue }>) {
    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

// For forms also drawn outside the dashboard (/unsubscribe, the render labs), where no provider exists.
export function useOptionalSession() {
    return useContext(SessionContext)
}

export function useSession() {
    const context = useContext(SessionContext)
    if (!context) {
        throw new Error('useSession must be used within a SessionProvider')
    }
    return context
}

// An admin of the tab's workspace, as opposed to `useIsAdmin`, which is Rerun staff. False while the
// role is still loading, so an admin-only control starts disabled rather than flashing open.
export function useIsWorkspaceAdmin(): boolean {
    return useSession().role === 'admin'
}
