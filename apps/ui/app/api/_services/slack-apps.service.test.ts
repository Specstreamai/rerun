import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertAgentInWorkspace } from '@/app/api/_auth/access'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { allowanceOf, claimSubscriberTrial, readSlotState } from '@/app/api/_services/apps.service'
import { installService } from '@/app/api/_services/services.service'
import { unbindConnection } from '@/lib/apps/bindings'
import { SlackApiError, createApp, exchangeOAuthCode, revokeToken } from '@/lib/apps/slack/client'
import { SlackConfigTokenMissing, adoptConfigToken, freshConfigToken } from '@/lib/apps/slack/config-token'
import { openAppSecrets, removeSlackApp, sealAppSecrets } from '@/lib/apps/slack/connections'
import { openOAuthState, sealOAuthState } from '@/lib/apps/slack/oauth-state'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase, keeps, writeMethodOf, type FakeSupabase } from '@/test/supabase-fake'
import { addCoworkerToSlack, connectSlackWorkspace, finishSlackAuthorization, removeCoworkerFromSlack } from './slack-apps.service'

vi.mock('server-only', () => ({}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/app/api/_auth/access', () => ({ assertAgentInWorkspace: vi.fn() }))
vi.mock('@/app/api/_auth/ownership', () => ({ AuthorizationError: class AuthorizationError extends Error {}, requireWorkspaceContext: vi.fn() }))
vi.mock('@/app/api/_services/apps.service', async importOriginal => ({
    AppActionError: (await importOriginal<typeof import('@/app/api/_services/apps.service')>()).AppActionError,
    readSlotState: vi.fn(),
    allowanceOf: vi.fn(),
    assertCanConnect: vi.fn(),
    claimLoginAttempt: vi.fn(),
    claimSubscriberTrial: vi.fn(),
    ensureWorkspaceApp: vi.fn(),
    openConnection: vi.fn(async () => 'conn-new'),
}))
vi.mock('@/app/api/_services/services.service', () => ({ installService: vi.fn(async () => ({})) }))
vi.mock('@/lib/apps/bindings', () => ({ syncAppConnector: vi.fn(async () => 1), unbindConnection: vi.fn() }))
vi.mock('@/lib/apps/analytics', () => ({ reportWorkspaceEvent: vi.fn() }))
vi.mock('@/lib/apps/stripe-slots', () => ({ addTrialSlot: vi.fn() }))
vi.mock('@/ee/services/lifetime-addons.service', () => ({ resumeLifetimeAddons: vi.fn() }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: vi.fn(async () => ({ name: 'Rerun' })) }))
vi.mock('@/lib/apps/slack/icon-request', () => ({ requestSlackIcon: vi.fn() }))
vi.mock('@/lib/apps/slack/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/slack/client')>()), createApp: vi.fn(), exchangeOAuthCode: vi.fn(), revokeToken: vi.fn(async () => {}), updateApp: vi.fn() }))
vi.mock('@/lib/apps/slack/config-token', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/slack/config-token')>()), adoptConfigToken: vi.fn(), freshConfigToken: vi.fn() }))
vi.mock('@/lib/apps/slack/connections', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/apps/slack/connections')>()), removeSlackApp: vi.fn() }))

beforeAll(() => {
    vi.stubEnv('TWO_STEP_SEAL_KEY', 'slack-apps-service-test-key')
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.rerun.test')
})

type Row = Record<string, unknown>

// Rows per table, read with the chain's filters and written in place, the way PostgREST would.
function database(tables: Record<string, Row[]>): FakeSupabase {
    return fakeSupabase((table, calls) => {
        const rows = tables[table] ?? []
        const write = writeMethodOf(calls)
        const filters = calls.filter(call => !['from', 'select', 'update', 'insert', 'upsert', 'delete', 'order', 'limit', 'maybeSingle', 'single'].includes(call.method))
        const matching = rows.filter(row => filters.every(call => keeps(row, call)))
        if (write === 'insert') {
            rows.push({ ...(calls.find(call => call.method === 'insert')!.args[0] as Row) })
            tables[table] = rows
            return { data: null }
        }
        if (write === 'update') {
            for (const row of matching) Object.assign(row, calls.find(call => call.method === 'update')!.args[0] as Row)
            return { data: matching }
        }
        if (calls.some(call => call.method === 'maybeSingle' || call.method === 'single')) return { data: matching[0] ?? null }
        const limit = calls.find(call => call.method === 'limit')
        return { data: limit ? matching.slice(0, limit.args[0] as number) : matching }
    })
}

let db: FakeSupabase
let tables: Record<string, Row[]>

function workspace(rows: Record<string, Row[]>) {
    tables = { workspace_apps: [], app_connections: [], app_connection_agents: [], agents: [{ id: 'agent-1', name: 'Léa', description: 'Sales assistant.', engine_agent_id: 'eng-1' }], ...rows }
    db = database(tables)
    vi.mocked(createServiceRoleClient).mockReturnValue(db.client)
    vi.mocked(requireWorkspaceContext).mockResolvedValue({ workspace: { id: 7 }, userId: 'user-1', supabase: db.client } as never)
}

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(assertAgentInWorkspace).mockImplementation(async agentId => ({ id: agentId, kind: 'coworker', engine_agent_id: 'eng-1' }) as never)
    vi.mocked(readSlotState).mockResolvedValue({ subscription: null, lifetime: false } as never)
    vi.mocked(allowanceOf).mockReturnValue('free_slot')
    vi.mocked(freshConfigToken).mockResolvedValue('xoxe.xoxp-config')
})

describe('connectSlackWorkspace', () => {
    it('keeps the pair once it rotates, sealed, on the workspace Slack row', async () => {
        workspace({})
        vi.mocked(adoptConfigToken).mockResolvedValue({ teamId: 'T1', sealed: 'sealed-pair' })
        await expect(connectSlackWorkspace('xoxe-1-refresh')).resolves.toEqual({ teamId: 'T1' })
        expect(tables.workspace_apps).toEqual([expect.objectContaining({ workspace_id: 7, app_slug: 'slack', provider_team_id: 'T1', provider_credentials: 'sealed-pair' })])
    })

    it('refuses a pair Slack does not rotate', async () => {
        workspace({})
        vi.mocked(adoptConfigToken).mockRejectedValue(new SlackApiError('tooling.tokens.rotate', 'invalid_refresh_token'))
        await expect(connectSlackWorkspace('xoxe-1-used')).rejects.toMatchObject({ code: 'slackTokenRefused' })
        expect(tables.workspace_apps).toEqual([])
    })

    it('refuses another Slack while coworkers of the first one are there', async () => {
        workspace({ workspace_apps: [{ workspace_id: 7, app_slug: 'slack', provider_team_id: 'T1', provider_team_name: 'Acme', provider_credentials: 'old' }], app_connections: [{ id: 'c1', workspace_id: 7, app_slug: 'slack', status: 'connected' }] })
        vi.mocked(adoptConfigToken).mockResolvedValue({ teamId: 'T2', sealed: 'other' })
        await expect(connectSlackWorkspace('xoxe-1-other')).rejects.toMatchObject({ code: 'slackTokenOtherTeam', params: { team: 'Acme' } })
        expect(tables.workspace_apps[0].provider_credentials).toBe('old')
    })
})

describe('addCoworkerToSlack', () => {
    it('creates the coworker app with its connection in every URL, binds it and links to Slack', async () => {
        workspace({ app_connections: [{ id: 'conn-new', workspace_id: 7, app_slug: 'slack', status: 'connecting' }] })
        vi.mocked(createApp).mockResolvedValue({ appId: 'A1', clientId: '111.222', clientSecret: 'secret', signingSecret: 'signing', authorizeUrl: 'https://slack.com/oauth/v2/authorize?client_id=111.222&scope=chat%3Awrite' })

        const outcome = await addCoworkerToSlack('agent-1')

        const manifest = vi.mocked(createApp).mock.calls[0][1] as { settings: { event_subscriptions: { request_url: string } }; display_information: { name: string } }
        expect(manifest.settings.event_subscriptions.request_url).toBe('https://app.rerun.test/api/webhooks/slack/conn-new')
        expect(manifest.display_information.name).toBe('Léa')
        const row = tables.app_connections[0]
        expect(row).toMatchObject({ label: 'Léa', provider_account_id: 'A1', provider_webhook_secret: 'signing' })
        expect(openAppSecrets(row.provider_credentials as string)).toEqual({ clientId: '111.222', clientSecret: 'secret' })
        expect(tables.app_connection_agents).toEqual([{ agent_id: 'agent-1', app_slug: 'slack', connection_id: 'conn-new' }])
        const url = new URL(outcome.authorizeUrl)
        expect(url.searchParams.get('client_id')).toBe('111.222')
        expect(openOAuthState(url.searchParams.get('state'))).toEqual({ connectionId: 'conn-new', workspaceId: 7, userId: 'user-1' })
    })

    it('asks for a slot when every slot is taken, before anything is created', async () => {
        workspace({})
        vi.mocked(allowanceOf).mockReturnValue('buy_slot')
        await expect(addCoworkerToSlack('agent-1')).rejects.toMatchObject({ reason: 'needs_slot', code: 'slackSlotsTaken' })
        expect(createApp).not.toHaveBeenCalled()
    })

    it('asks for a configuration token when the workspace has none', async () => {
        workspace({})
        vi.mocked(freshConfigToken).mockRejectedValue(new SlackConfigTokenMissing('none'))
        await expect(addCoworkerToSlack('agent-1')).rejects.toMatchObject({ code: 'slackTokenNeeded' })
        expect(createApp).not.toHaveBeenCalled()
    })

    it('gives back the slot of an app Slack refused to create', async () => {
        workspace({ app_connections: [{ id: 'conn-new', workspace_id: 7, app_slug: 'slack', status: 'connecting' }] })
        vi.mocked(createApp).mockRejectedValue(new SlackApiError('apps.manifest.create', 'invalid_manifest'))
        await expect(addCoworkerToSlack('agent-1')).rejects.toMatchObject({ code: 'slackAppRefused' })
        expect(tables.app_connections[0].status).toBe('deleted')
        expect(tables.app_connection_agents).toEqual([])
    })

    it('keeps the Chief of Staff out of Slack', async () => {
        workspace({})
        vi.mocked(assertAgentInWorkspace).mockResolvedValueOnce({ id: 'foreman-row', kind: 'foreman' } as never)
        await expect(addCoworkerToSlack('foreman-row')).rejects.toMatchObject({ code: 'slackCoworkersOnly' })
        expect(createApp).not.toHaveBeenCalled()
    })

    it('refuses a coworker already in Slack', async () => {
        workspace({ app_connections: [{ id: 'c1', workspace_id: 7, app_slug: 'slack', status: 'connected', created_at: '2026-12-01' }], app_connection_agents: [{ agent_id: 'agent-1', app_slug: 'slack', connection_id: 'c1' }] })
        await expect(addCoworkerToSlack('agent-1')).rejects.toMatchObject({ code: 'slackAlreadyInSlack' })
    })

    it('hands a coworker waiting to be allowed a fresh link to the same app', async () => {
        workspace({ app_connections: [{ id: 'c1', workspace_id: 7, app_slug: 'slack', status: 'connecting', created_at: '2026-12-01', provider_credentials: sealAppSecrets({ clientId: '9.9', clientSecret: 's' }) }], app_connection_agents: [{ agent_id: 'agent-1', app_slug: 'slack', connection_id: 'c1' }] })
        const outcome = await addCoworkerToSlack('agent-1')
        expect(outcome.connectionId).toBe('c1')
        expect(new URL(outcome.authorizeUrl).searchParams.get('client_id')).toBe('9.9')
        expect(createApp).not.toHaveBeenCalled()
    })
})

describe('finishSlackAuthorization', () => {
    const connecting = () => ({ id: 'c1', workspace_id: 7, app_slug: 'slack', status: 'connecting', label: 'Léa', provider_account_id: 'A1', provider_credentials: sealAppSecrets({ clientId: '1.2', clientSecret: 's' }) })
    const grant = { botToken: 'xoxb-1', botUserId: 'U1', appId: 'A1', teamId: 'T1', teamName: 'Acme', scope: 'chat:write' }

    function allowing(rows: Record<string, Row[]> = {}) {
        workspace({ app_connections: [connecting()], app_connection_agents: [{ agent_id: 'agent-1', app_slug: 'slack', connection_id: 'c1' }], workspace_apps: [{ workspace_id: 7, app_slug: 'slack', provider_team_id: 'T1' }], ...rows })
        return sealOAuthState({ connectionId: 'c1', workspaceId: 7, userId: 'user-1' })
    }

    it('connects the coworker, keeps its bot token sealed and installs Slack Pro on it', async () => {
        const state = allowing()
        vi.mocked(exchangeOAuthCode).mockResolvedValue(grant)
        vi.mocked(allowanceOf).mockReturnValue('subscriber_trial')
        vi.mocked(claimSubscriberTrial).mockResolvedValue('2026-12-07T00:00:00.000Z')

        await expect(finishSlackAuthorization({ state, code: 'code-1', error: null })).resolves.toEqual({ status: 'connected', agentName: 'Léa', trialEndsAt: '2026-12-07T00:00:00.000Z' })

        expect(exchangeOAuthCode).toHaveBeenCalledWith('1.2', 's', 'code-1', 'https://app.rerun.test/api/apps/slack/oauth/callback')
        expect(claimSubscriberTrial).toHaveBeenCalledWith(db.client, 'slack', 7, 'T1')
        const row = tables.app_connections[0]
        expect(row).toMatchObject({ status: 'connected', provider_member_id: 'U1', connected_by: 'user-1' })
        expect(openAppSecrets(row.provider_credentials as string)?.botToken).toBe('xoxb-1')
        expect(tables.workspace_apps[0]).toMatchObject({ provider_team_name: 'Acme' })
        expect(installService).toHaveBeenCalledWith('agent-1', 'slack-pro', {}, undefined, { kind: 'workspace', workspaceId: 7 })
    })

    it('refuses an app allowed in another Slack than the one connected here, and revokes it', async () => {
        const state = allowing()
        vi.mocked(exchangeOAuthCode).mockResolvedValue({ ...grant, teamId: 'T9' })
        await expect(finishSlackAuthorization({ state, code: 'code-1', error: null })).resolves.toMatchObject({ status: 'refused', code: 'slackAllowedInOtherSlack' })
        expect(revokeToken).toHaveBeenCalledWith('xoxb-1')
        expect(tables.app_connections[0].status).toBe('connecting')
    })

    it('leaves the coworker waiting when the person refused', async () => {
        const state = allowing()
        await expect(finishSlackAuthorization({ state, code: null, error: 'access_denied' })).resolves.toMatchObject({ status: 'refused', code: 'slackNotAllowed', agentName: 'Léa' })
        expect(exchangeOAuthCode).not.toHaveBeenCalled()
        expect(tables.app_connections[0].status).toBe('connecting')
    })

    it('refuses a forged state, or one for a coworker taken out since', async () => {
        allowing()
        await expect(finishSlackAuthorization({ state: 'forged', code: 'code-1', error: null })).resolves.toMatchObject({ status: 'invalid', code: 'slackLinkExpired' })
        const state = allowing({ app_connections: [{ ...connecting(), status: 'deleted' }] })
        await expect(finishSlackAuthorization({ state, code: 'code-1', error: null })).resolves.toMatchObject({ status: 'invalid', code: 'slackLinkExpired' })
        expect(exchangeOAuthCode).not.toHaveBeenCalled()
    })

    it('gives the slot back when another coworker took it in the meantime', async () => {
        const state = allowing()
        vi.mocked(exchangeOAuthCode).mockResolvedValue(grant)
        vi.mocked(allowanceOf).mockReturnValue('buy_slot')
        await expect(finishSlackAuthorization({ state, code: 'code-1', error: null })).resolves.toMatchObject({ status: 'refused', code: 'slackSlotsTaken' })
        expect(revokeToken).toHaveBeenCalledWith('xoxb-1')
    })
})

describe('removeCoworkerFromSlack', () => {
    it('takes the coworker out even when Slack cannot be reached, for the daily task to finish', async () => {
        workspace({ app_connections: [{ id: 'c1', workspace_id: 7, app_slug: 'slack', status: 'connected', provider_account_id: 'A1', provider_credentials: 'sealed' }] })
        vi.mocked(removeSlackApp).mockRejectedValue(new SlackConfigTokenMissing('dead'))
        await removeCoworkerFromSlack('c1')
        expect(tables.app_connections[0].status).toBe('deleted')
        expect(unbindConnection).toHaveBeenCalledWith(db.client, 7, 'c1', 'slack')
    })
})
