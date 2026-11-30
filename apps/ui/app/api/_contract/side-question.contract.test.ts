import { callRoute, contractContext, contractSessionUser, expectContract } from '@/test/mobile-contract'
import { PHONE_REQUIRED_MESSAGE } from '@rerun/cloud/phone'
import { isPhoneStepPending } from '@rerun/cloud/phone.server'
import { FOREMAN_AGENT_ID, mobileApi, SIDE_QUESTION_ERRORS } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import { forgetMachine } from '@/lib/engine/engine-memory'
import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'

type Tables = Database['public']['Tables']
type Row<T extends keyof Tables> = Partial<Tables[T]['Row']>

// A quick question beside a conversation (`/btw`), from a coworker's chat and from the Chief of
// Staff's. The services run on a fake database; the engine is what is replaced.
const state = vi.hoisted(() => ({ db: null as FakeSupabase | null, ctx: null as WorkspaceContext | null }))

const engine = vi.hoisted(() => ({
    askSideQuestion: vi.fn<typeof import('@/lib/engine/client').askSideQuestion>(),
    supportsSideQuestion: vi.fn<typeof import('@/lib/engine/client').supportsSideQuestion>(),
}))

vi.mock('@/app/api/_auth/ownership', async importOriginal => ({
    ...(await importOriginal<typeof import('@/app/api/_auth/ownership')>()),
    requireWorkspaceContext: async () => state.ctx,
}))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => state.db?.client }))
vi.mock('@/supabase/server', () => ({
    createClient: async () => ({ ...state.db?.client, auth: { getUser: async () => ({ data: { user: state.ctx?.authUser } }) } }),
    getRequestAccessToken: async () => 'token',
}))
vi.mock('@/supabase/session/getServerSession', async importOriginal => {
    const original = await importOriginal<typeof import('@/supabase/session/getServerSession')>()
    return {
        ...original,
        getAuthUser: async () => state.ctx?.authUser,
        getSessionWorkspace: async (): ReturnType<typeof original.getSessionWorkspace> => {
            const ctx = state.ctx!
            return { supabase: ctx.supabase, user: contractSessionUser(ctx.userId, ctx.workspace.id), workspaceRefused: false, membership: { role: ctx.role, box_scope: ctx.boxScope, organization_staff: false } }
        },
    }
})
vi.mock('@rerun/cloud/phone.server', () => ({ isPhoneStepPending: vi.fn() }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/engine/client')>()), ...engine }))

type AgentRow = Row<'agents'> & { space?: Pick<Tables['spaces']['Row'], 'visibility'> }
type SessionRow = Row<'sessions'> & { agent: Pick<Tables['agents']['Row'], 'workspace_id' | 'space_id' | 'engine_agent_id'> & Partial<Pick<Tables['agents']['Row'], 'kind'>> }

const COWORKER_SESSION = '5b1f0c62-2f7e-4d55-9a0e-3c8a1e7d4b10'
const OTHER_COWORKER_SESSION = '9c2e7a41-6d3b-4f80-b1a5-7e4d2c9f0a83'

const agents: AgentRow[] = [
    { id: 'agent-closer', name: 'Closer', kind: 'coworker', workspace_id: 7, space_id: 'space-sales', engine_agent_id: 'eng-closer', disabled_at: null, disabled_reason: null, created_at: '2026-11-02T09:05:00.000Z', space: { visibility: 'workspace' } },
    { id: 'agent-cos', name: 'Chief of Staff', kind: 'foreman', workspace_id: 7, space_id: null, engine_agent_id: FOREMAN_AGENT_ID, disabled_at: null, disabled_reason: null, created_at: '2026-11-02T09:00:00.000Z' },
]
const foremanAgent = { workspace_id: 7, space_id: null, engine_agent_id: FOREMAN_AGENT_ID, kind: 'foreman' as const }
const sessions: SessionRow[] = [
    { id: COWORKER_SESSION, agent_id: 'agent-closer', engine_session_id: 'eng-session-1', kind: 'general', title: 'General', status: 'working', agent: { workspace_id: 7, space_id: 'space-sales', engine_agent_id: 'eng-closer' } },
    { id: OTHER_COWORKER_SESSION, agent_id: 'agent-ledger', engine_session_id: 'eng-session-9', kind: 'thread', title: 'Invoices', status: 'idle', agent: { workspace_id: 7, space_id: 'space-sales', engine_agent_id: 'eng-ledger' } },
    { id: 'fm-general', agent_id: 'agent-cos', owner_user_id: 'user-ada', engine_session_id: 'eng-fm-1', kind: 'general', title: 'General', status: 'working', agent: foremanAgent },
]
const tables = {
    agents,
    sessions,
    spaces: [{ id: 'space-sales', workspace_id: 7, name: 'Sales', visibility: 'workspace', created_at: '2026-11-02T09:00:00.000Z' }],
    engine_pool: [{ id: 'pool-1', engine_host: 'box-001.rerun.internal', engine_api_key: 'key', provider_server_id: 'srv-1', claimed_by_workspace_id: 7 }],
    foreman_conversations: [],
    space_members: [],
    workspaces: [{ id: 7, waitlisted_at: null, boxes_archived_at: null }],
}

function seed() {
    forgetMachine(7)
    const db = fakeSupabase(tableResolver(tables))
    state.db = db
    state.ctx = contractContext(db)
}

// Imported once up front: the first import of a route compiles its whole graph, slower than a test is given.
const { POST: askCoworker } = await import('@/app/api/chat/side-question/route')
const { POST: askForeman } = await import('@/app/api/chat/foreman/side-question/route')

const ANSWER = 'About $18,400, across 23 deals closed since July 1st. Still drafting the follow-ups: 6 of 14 done.'

describe('a side question to a coworker', () => {
    beforeEach(() => {
        seed()
        engine.supportsSideQuestion.mockReset().mockResolvedValue(true)
        engine.askSideQuestion.mockReset().mockResolvedValue({ answer: ANSWER })
    })

    it('answers beside the conversation, on the model the chat is set to', async () => {
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-closer', sessionId: COWORKER_SESSION, question: 'how many deals are left?', connectionId: 'claude-sub', model: 'claude-sonnet-5' } })
        expect(await expectContract(mobileApi.askSideQuestion, res)).toEqual({ answer: ANSWER })
        expect(engine.askSideQuestion.mock.calls[0].slice(1)).toEqual(['eng-closer', { sessionId: 'eng-session-1', question: 'how many deals are left?', connectionId: 'claude-sub', model: 'claude-sonnet-5' }])
    })

    it('answers before the first message of a conversation', async () => {
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-closer', question: 'what can you do?' } })
        await expectContract(mobileApi.askSideQuestion, res)
        expect(engine.askSideQuestion.mock.calls[0][2]).toMatchObject({ sessionId: undefined })
    })

    it('refuses a conversation of another coworker', async () => {
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-closer', sessionId: OTHER_COWORKER_SESSION, question: 'and the invoices?' } })
        expect(await expectContract(mobileApi.askSideQuestion, res, 404)).toEqual({ error: SIDE_QUESTION_ERRORS.sessionNotFound })
        expect(engine.askSideQuestion).not.toHaveBeenCalled()
    })

    it('says the machine is too old to answer on the side', async () => {
        engine.supportsSideQuestion.mockResolvedValue(false)
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-closer', sessionId: COWORKER_SESSION, question: 'how many?' } })
        expect(await expectContract(mobileApi.askSideQuestion, res, 409)).toEqual({ error: SIDE_QUESTION_ERRORS.engineOutdated })
    })

    it('passes on why the engine could not answer', async () => {
        engine.askSideQuestion.mockResolvedValue({ error: SIDE_QUESTION_ERRORS.budget, status: 402 })
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-closer', sessionId: COWORKER_SESSION, question: 'how many?' } })
        expect(await expectContract(mobileApi.askSideQuestion, res, 402)).toEqual({ error: SIDE_QUESTION_ERRORS.budget })
    })

    it('says the machine did not answer', async () => {
        engine.askSideQuestion.mockRejectedValue(new Error('connect ECONNREFUSED'))
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-closer', question: 'how many?' } })
        expect(await expectContract(mobileApi.askSideQuestion, res, 502)).toEqual({ error: SIDE_QUESTION_ERRORS.failed })
    })

    it('sends the Chief of Staff to its own route', async () => {
        const res = await callRoute(askCoworker, mobileApi.askSideQuestion, { body: { agentId: 'agent-cos', question: 'how many?' } })
        expect(res.status).toBe(400)
    })
})

describe('a side question to the Chief of Staff', () => {
    beforeEach(() => {
        seed()
        engine.supportsSideQuestion.mockReset().mockResolvedValue(true)
        engine.askSideQuestion.mockReset().mockResolvedValue({ answer: ANSWER })
        vi.mocked(isPhoneStepPending).mockReset().mockResolvedValue(false)
    })

    it('answers beside one of the member’s conversations', async () => {
        const res = await callRoute(askForeman, mobileApi.askForemanSideQuestion, { body: { sessionId: 'fm-general', question: 'who owns the Northwind deal?' } })
        expect(await expectContract(mobileApi.askForemanSideQuestion, res)).toEqual({ answer: ANSWER })
        expect(engine.askSideQuestion.mock.calls[0].slice(1)).toEqual([FOREMAN_AGENT_ID, { sessionId: 'eng-fm-1', question: 'who owns the Northwind deal?', connectionId: undefined, model: undefined }])
    })

    it('answers from nothing in a conversation not started yet', async () => {
        const res = await callRoute(askForeman, mobileApi.askForemanSideQuestion, { body: { sessionId: 'fm-not-yet', question: 'what do you do?' } })
        await expectContract(mobileApi.askForemanSideQuestion, res)
        expect(engine.askSideQuestion.mock.calls[0][2]).toMatchObject({ sessionId: undefined })
    })

    it('refuses an empty question', async () => {
        const res = await callRoute(askForeman, mobileApi.askForemanSideQuestion, { body: { sessionId: 'fm-general', question: '  ' } })
        expect(res.status).toBe(400)
    })

    it('refuses an account that still owes its phone number, as every other way to the Chief of Staff does', async () => {
        vi.mocked(isPhoneStepPending).mockResolvedValue(true)
        const res = await callRoute(askForeman, mobileApi.askForemanSideQuestion, { body: { sessionId: 'fm-general', question: 'who owns the Northwind deal?' } })
        expect(await expectContract(mobileApi.askForemanSideQuestion, res, 403)).toEqual({ error: PHONE_REQUIRED_MESSAGE })
        expect(engine.askSideQuestion).not.toHaveBeenCalled()
    })
})
