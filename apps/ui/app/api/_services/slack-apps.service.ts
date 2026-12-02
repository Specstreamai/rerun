import 'server-only'
import { agentKindPolicy } from '@rerun/contracts'
import type { SupabaseClient } from '@supabase/supabase-js'
import { assertAgentInWorkspace } from '@/app/api/_auth/access'
import { AuthorizationError, requireWorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import { AppActionError, allowanceOf, assertCanConnect, claimLoginAttempt, claimSubscriberTrial, ensureWorkspaceApp, openConnection, readSlotState } from '@/app/api/_services/apps.service'
import { reportWorkspaceEvent } from '@/lib/apps/analytics'
import { syncAppConnector, unbindConnection } from '@/lib/apps/bindings'
import { updateConnection } from '@/lib/apps/connections'
import { SlackApiError, createApp, exchangeOAuthCode, revokeToken, updateApp } from '@/lib/apps/slack/client'
import { SLACK_APP_SLUG, SlackConfigTokenMissing, adoptConfigToken, freshConfigToken } from '@/lib/apps/slack/config-token'
import { openAppSecrets, removeSlackApp, sealAppSecrets } from '@/lib/apps/slack/connections'
import { coworkerManifest, slackPaths } from '@/lib/apps/slack/manifest'
import { requestSlackIcon } from '@/lib/apps/slack/icon-request'
import { openOAuthState, sealOAuthState } from '@/lib/apps/slack/oauth-state'
import { addTrialSlot } from '@/lib/apps/stripe-slots'
import { resumeLifetimeAddons } from '@/ee/services/lifetime-addons.service'
import { workspaceBrand } from '@/lib/brand/workspace'
import { site } from '@/lib/site'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { installService } from './services.service'

type Client = SupabaseClient<Database>
type WorkspaceAppInsert = Database['public']['Tables']['workspace_apps']['Insert']
type WorkspaceAppUpdate = Database['public']['Tables']['workspace_apps']['Update']
type BindingInsert = Database['public']['Tables']['app_connection_agents']['Insert']

const SLUG = 'slack' as const
const SERVICE_SLUG = 'slack-pro'

// Where Slack posts a coworker's events and sends its OAuth answer: the hub as the internet sees it.
export function hubPublicUrl(): string {
    return (process.env.NEXT_PUBLIC_APP_URL ?? site.url).replace(/\/$/, '')
}

// --- The customer's Slack ---

export type SlackWorkspaceView = { teamId: string | null; teamName: string | null; tokenReady: boolean }

export async function getSlackWorkspace(): Promise<SlackWorkspaceView> {
    const { workspace, supabase } = await requireWorkspaceContext()
    const { data } = await selectMaybeSingle(supabase, 'workspace_apps', ['provider_team_id', 'provider_team_name', 'provider_credentials'] as const, { workspace_id: workspace.id, app_slug: SLUG })
    return { teamId: data?.provider_team_id ?? null, teamName: data?.provider_team_name ?? null, tokenReady: !!data?.provider_credentials }
}

async function liveSlackConnections(supabase: Client, workspaceId: number) {
    const { data } = await selectMany(supabase, 'app_connections', ['id', 'status'] as const, { workspace_id: workspaceId, app_slug: SLUG, status: { neq: 'deleted' } })
    return data ?? []
}

/**
 * Keeps the configuration token pair an admin generated on api.slack.com/apps. It is checked by
 * rotating it once, so a wrong or used pair is refused before anything is written. A token of
 * another Slack is refused while coworkers of the first one are still there.
 */
export async function connectSlackWorkspace(refreshToken: string): Promise<{ teamId: string }> {
    const { workspace, supabase } = await requireWorkspaceContext()
    const state = await readSlotState(supabase, workspace.id, SLUG)
    assertCanConnect(state, SLUG)

    let adopted: Awaited<ReturnType<typeof adoptConfigToken>>
    try {
        adopted = await adoptConfigToken(refreshToken.trim())
    } catch (err) {
        if (err instanceof SlackApiError) throw new AppActionError('refused', 'slackTokenRefused')
        throw err
    }

    const { data: existing } = await selectMaybeSingle(supabase, 'workspace_apps', ['provider_team_id', 'provider_team_name', 'provider_credentials'] as const, { workspace_id: workspace.id, app_slug: SLUG })
    if (existing?.provider_team_id && existing.provider_team_id !== adopted.teamId && (await liveSlackConnections(supabase, workspace.id)).length > 0) {
        throw new AppActionError('refused', 'slackTokenOtherTeam', { team: existing.provider_team_name ?? existing.provider_team_id })
    }

    const now = new Date().toISOString()
    const columns = { provider_team_id: adopted.teamId, provider_credentials: adopted.sealed, updated_at: now }
    if (existing) {
        const { error } = await supabase.from('workspace_apps').update<WorkspaceAppUpdate>(columns).eq('workspace_id', workspace.id).eq('app_slug', SLUG)
        if (error) throw new Error(error.message)
    } else {
        const { error } = await supabase.from('workspace_apps').insert<WorkspaceAppInsert>({ workspace_id: workspace.id, app_slug: SLUG, status: 'active', ...columns })
        if (error) throw new Error(error.message)
    }
    await reportWorkspaceEvent(supabase, workspace.id, 'app_slack_token_saved', { replaced: !!existing?.provider_credentials })
    return { teamId: adopted.teamId }
}

// --- A coworker in Slack ---

type CoworkerRow = { id: string; name: string; description: string | null; engine_agent_id: string | null }

async function coworkerOf(supabase: Client, agentId: string): Promise<CoworkerRow> {
    const { data } = await selectMaybeSingle(supabase, 'agents', ['id', 'name', 'description', 'engine_agent_id'] as const, { id: agentId })
    if (!data) throw new AuthorizationError('coworkerNotFound')
    return data
}

async function manifestFor(workspaceId: number, connectionId: string, coworker: CoworkerRow) {
    return coworkerManifest({ connectionId, name: coworker.name, role: coworker.description, brandName: (await workspaceBrand(workspaceId)).name, hubUrl: hubPublicUrl() })
}

function authorizeUrlOf(baseUrl: string, state: string): string {
    const url = new URL(baseUrl)
    url.searchParams.set('state', state)
    return url.toString()
}

async function configTokenOrRefusal(supabase: Client, workspaceId: number): Promise<string> {
    try {
        return await freshConfigToken(supabase, workspaceId)
    } catch (err) {
        if (err instanceof SlackConfigTokenMissing) throw new AppActionError('refused', 'slackTokenNeeded')
        throw err
    }
}

export type SlackCoworkerConnection = { connectionId: string; status: string }

async function coworkerConnection(supabase: Client, workspaceId: number, agentId: string): Promise<SlackCoworkerConnection | null> {
    const { data: bindings } = await selectMany(supabase, 'app_connection_agents', ['connection_id'] as const, { agent_id: agentId, app_slug: SLUG })
    if (!bindings?.length) return null
    const { data: rows } = await selectMany(supabase, 'app_connections', ['id', 'status'] as const, { id: bindings.map(binding => binding.connection_id), workspace_id: workspaceId, status: { neq: 'deleted' } }, { column: 'created_at', ascending: false }, 1)
    return rows?.[0] ? { connectionId: rows[0].id, status: rows[0].status } : null
}

export type AddToSlackOutcome = { connectionId: string; authorizeUrl: string }

/**
 * Creates the coworker's own app in the workspace's Slack and answers the link that allows it. The
 * row holds a slot from here on, as a LinkedIn account being connected does; the free trial and the
 * slot added to the bill wait for the app to be allowed. A coworker already on its way (waiting to
 * be allowed, or to be allowed again) gets a fresh link to the same app.
 */
export async function addCoworkerToSlack(agentId: string): Promise<AddToSlackOutcome> {
    const owned = await assertAgentInWorkspace(agentId, 'manage')
    // A conversation from Slack is shared by everyone in the thread, which one held per member is not.
    if (agentKindPolicy(owned.kind).conversations === 'per-member') throw new AppActionError('refused', 'slackCoworkersOnly')
    const { workspace, userId, supabase } = await requireWorkspaceContext()
    const coworker = await coworkerOf(supabase, owned.id)

    const current = await coworkerConnection(supabase, workspace.id, coworker.id)
    if (current && (current.status === 'connecting' || current.status === 'needs_reconnect')) {
        const { data: row } = await selectMaybeSingle(supabase, 'app_connections', ['provider_credentials'] as const, { id: current.connectionId })
        const secrets = openAppSecrets(row?.provider_credentials ?? null)
        if (secrets) return { connectionId: current.connectionId, authorizeUrl: authorizeUrlOf(authorizeBaseUrl(secrets.clientId), sealOAuthState({ connectionId: current.connectionId, workspaceId: workspace.id, userId })) }
    }
    if (current) throw new AppActionError('duplicate', 'slackAlreadyInSlack', { name: coworker.name })

    const state = await readSlotState(supabase, workspace.id, SLUG)
    assertCanConnect(state, SLUG)
    if (allowanceOf(state) === 'buy_slot') throw new AppActionError('needs_slot', 'slackSlotsTaken')
    const configToken = await configTokenOrRefusal(supabase, workspace.id)
    await claimLoginAttempt(supabase, workspace.id, SLUG)

    const connectionId = await openConnection(supabase, workspace.id, userId, SLUG)
    let created: Awaited<ReturnType<typeof createApp>>
    try {
        created = await createApp(configToken, await manifestFor(workspace.id, connectionId, coworker))
    } catch (err) {
        await updateConnection(supabase, connectionId, { status: 'deleted' })
        if (err instanceof SlackApiError) {
            console.warn('[apps:slack] Slack refused the app', err.code, JSON.stringify(err.details))
            throw new AppActionError('refused', 'slackAppRefused', { name: coworker.name })
        }
        throw err
    }

    await updateConnection(supabase, connectionId, {
        label: coworker.name,
        provider_account_id: created.appId,
        provider_webhook_secret: created.signingSecret,
        provider_credentials: sealAppSecrets({ clientId: created.clientId, clientSecret: created.clientSecret }),
    })
    const { error } = await supabase.from('app_connection_agents').insert<BindingInsert>({ agent_id: coworker.id, app_slug: SLUG, connection_id: connectionId })
    if (error) throw new Error(error.message)

    await requestSlackIcon(connectionId)
    await reportWorkspaceEvent(supabase, workspace.id, 'app_slack_coworker_added', { allowance: allowanceOf(state) })
    return { connectionId, authorizeUrl: authorizeUrlOf(created.authorizeUrl, sealOAuthState({ connectionId, workspaceId: workspace.id, userId })) }
}

// Slack's own allow page for an app, the one apps.manifest.create answers.
function authorizeBaseUrl(clientId: string): string {
    const url = new URL('https://slack.com/oauth/v2/authorize')
    url.searchParams.set('client_id', clientId)
    return url.toString()
}

export type SlackAuthorization = { status: 'connected'; agentName: string; trialEndsAt: string | null } | { status: 'refused' | 'invalid'; code: 'slackNotAllowed' | 'slackLinkExpired' | 'slackAllowedInOtherSlack' | 'slackSlotsTaken' | 'appTrialUsed' | 'connectionFailedRetry'; agentName: string | null }

/**
 * Slack's answer once someone allowed (or refused) a coworker's app: the code is traded for the bot
 * token, the app checked to be the one this row created and to sit in the workspace's Slack, then
 * the slot settled the way a LinkedIn account's is. Runs from the callback route with the sealed
 * state as its only authority.
 */
export async function finishSlackAuthorization({ state: sealedState, code, error: slackError }: { state: string | null; code: string | null; error: string | null }): Promise<SlackAuthorization> {
    const state = openOAuthState(sealedState)
    if (!state) return { status: 'invalid', code: 'slackLinkExpired', agentName: null }
    const supabase = createServiceRoleClient()
    const { data: row } = await selectMaybeSingle(supabase, 'app_connections', ['id', 'status', 'label', 'provider_account_id', 'provider_credentials'] as const, { id: state.connectionId, workspace_id: state.workspaceId, app_slug: SLUG })
    if (!row || (row.status !== 'connecting' && row.status !== 'needs_reconnect')) return { status: 'invalid', code: 'slackLinkExpired', agentName: row?.label ?? null }
    if (slackError || !code) return { status: 'refused', code: 'slackNotAllowed', agentName: row.label }

    const secrets = openAppSecrets(row.provider_credentials)
    if (!secrets || !row.provider_account_id) return { status: 'invalid', code: 'slackLinkExpired', agentName: row.label }

    let grant: Awaited<ReturnType<typeof exchangeOAuthCode>>
    try {
        grant = await exchangeOAuthCode(secrets.clientId, secrets.clientSecret, code, slackPaths(hubPublicUrl(), row.id).oauthRedirect)
    } catch (err) {
        console.warn('[apps:slack] the OAuth code was refused', err instanceof SlackApiError ? err.code : err)
        return { status: 'refused', code: 'connectionFailedRetry', agentName: row.label }
    }

    const { data: app } = await selectMaybeSingle(supabase, 'workspace_apps', ['provider_team_id'] as const, { workspace_id: state.workspaceId, app_slug: SLUG })
    if (grant.appId !== row.provider_account_id || (app?.provider_team_id && grant.teamId !== app.provider_team_id)) {
        await revokeToken(grant.botToken).catch(() => {})
        return { status: 'refused', code: 'slackAllowedInOtherSlack', agentName: row.label }
    }

    const reconnecting = row.status === 'needs_reconnect'
    let trialEndsAt: string | null = null
    let allowance = 'reconnect'
    if (!reconnecting) {
        const slots = await readSlotState(supabase, state.workspaceId, SLUG)
        allowance = allowanceOf(slots, row.id)
        if (allowance === 'buy_slot') {
            await revokeToken(grant.botToken).catch(() => {})
            return { status: 'refused', code: 'slackSlotsTaken', agentName: row.label }
        }
        try {
            if (allowance === 'subscriber_trial') trialEndsAt = await claimSubscriberTrial(supabase, SLUG, state.workspaceId, grant.teamId)
        } catch (err) {
            if (err instanceof AppActionError && err.reason === 'trial_used') {
                await revokeToken(grant.botToken).catch(() => {})
                return { status: 'refused', code: 'appTrialUsed', agentName: row.label }
            }
            throw err
        }
        if (allowance === 'workspace_trial_slot' && slots.subscription) await addTrialSlot(slots.subscription, 'slack_slot', `trial-slot-${row.id}`)
        if (slots.lifetime && slots.subscription?.cancel_at_period_end) await resumeLifetimeAddons(slots.subscription)
        await ensureWorkspaceApp(supabase, SLUG, state.workspaceId, trialEndsAt)
    }

    await supabase.from('workspace_apps').update<WorkspaceAppUpdate>({ provider_team_id: grant.teamId, provider_team_name: grant.teamName, updated_at: new Date().toISOString() }).eq('workspace_id', state.workspaceId).eq('app_slug', SLUG)
    await updateConnection(supabase, row.id, {
        status: 'connected',
        provider_member_id: grant.botUserId,
        provider_credentials: sealAppSecrets({ ...secrets, botToken: grant.botToken }),
        connected_by: state.userId,
        pause_reason: null,
        paused_until: null,
    })

    const { data: binding } = await selectMaybeSingle(supabase, 'app_connection_agents', ['agent_id'] as const, { connection_id: row.id })
    if (binding) {
        await installService(binding.agent_id, SERVICE_SLUG, {}, undefined, { kind: 'workspace', workspaceId: state.workspaceId }).catch(err => console.warn('[apps:slack] the Slack Pro service was not installed', err))
        await syncAppConnector(supabase, binding.agent_id, SLUG).catch(err => console.warn('[apps:slack] connector left as it was', err))
    }
    await reportWorkspaceEvent(supabase, state.workspaceId, 'app_connected', { app: SLUG, allowance, reconnect: reconnecting })
    if (trialEndsAt) await reportWorkspaceEvent(supabase, state.workspaceId, 'app_trial_started', { app: SLUG })
    return { status: 'connected', agentName: row.label ?? '', trialEndsAt }
}

/**
 * Takes the coworker out of Slack: its app is revoked and deleted there, its row deleted here and
 * its slot freed for another coworker (it stays on the bill until removed from Billing, as for any
 * app). When the Slack app cannot be deleted now (no configuration token), the row still goes and
 * the daily task deletes the app once a token is back.
 */
export async function removeCoworkerFromSlack(connectionId: string): Promise<void> {
    const { workspace, supabase } = await requireWorkspaceContext()
    const { data: row } = await selectMaybeSingle(supabase, 'app_connections', ['id', 'workspace_id', 'status', 'provider_account_id', 'provider_credentials'] as const, { id: connectionId, workspace_id: workspace.id, app_slug: SLUG })
    if (!row || row.status === 'deleted') throw new AuthorizationError('accountNotFound')
    await updateConnection(supabase, row.id, { status: 'deleted', pause_reason: null, paused_until: null })
    await unbindConnection(supabase, workspace.id, row.id, SLUG)
    await removeSlackApp(supabase, row).catch(err => console.warn('[apps:slack] the app stays in Slack until the daily task', err instanceof Error ? err.message : err))
}

// The coworker's name or description changed: its app follows. Best effort without a token, the
// next change or a new token brings it in line.
export async function syncSlackProfile(supabase: Client, agentId: string): Promise<void> {
    const { data: bindings } = await selectMany(supabase, 'app_connection_agents', ['connection_id'] as const, { agent_id: agentId, app_slug: SLUG })
    if (!bindings?.length) return
    const { data: rows } = await selectMany(supabase, 'app_connections', ['id', 'workspace_id', 'provider_account_id'] as const, { id: bindings.map(binding => binding.connection_id), status: { neq: 'deleted' } })
    const coworker = await coworkerOf(supabase, agentId)
    for (const row of rows ?? []) {
        if (!row.provider_account_id) continue
        await updateApp(await freshConfigToken(supabase, row.workspace_id), row.provider_account_id, await manifestFor(row.workspace_id, row.id, coworker))
        await updateConnection(supabase, row.id, { label: coworker.name })
    }
}
