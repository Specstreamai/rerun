import { callableEngineAgentIds } from '@/app/api/_auth/access'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { GeneralAlreadyOpenError, recordMessageSent, resolveAgentTarget } from '@/app/api/_services/chat.service'
import { startChat } from '@/lib/chat/start-chat'
import { cancelRun } from '@/lib/engine/client'
import { isPhoneStepPending } from '@rerun/cloud/phone.server'
import { cancelForemanSessionRuns, copyToShippedForemanRow, findForemanGeneral, loadForemanConversation, loadForemanConversationById, startEngineConversation } from '@/lib/foreman/conversation'
import { foremanEngineBrief } from '@/lib/foreman/engine-brief'
import { readAnswers, writeAnswers } from '@/lib/foreman/profile'
import { loadForemanState } from '@/lib/foreman/state'
import { resolveForemanSurface } from '@/lib/foreman/surface.server'
import { PHONE_REQUIRED_MESSAGE } from '@rerun/cloud/phone'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE, GET, POST } from './route'

vi.mock('@/lib/i18n/request-locale', () => ({ requestTimeZone: vi.fn(async () => 'Europe/Paris') }))
vi.mock('@/app/api/_auth/ownership', () => ({ requireWorkspaceContext: vi.fn() }))
vi.mock('@/lib/services/embed', () => ({ embedTextShared: vi.fn().mockResolvedValue(null) }))
vi.mock('@/app/api/_auth/access', async importOriginal => ({
    actorFromContext: vi.fn(() => ({ kind: 'user', userId: 'user-1', workspaceId: 7, role: 'member', boxScope: 'assigned' })),
    callableEngineAgentIds: vi.fn(),
    assertRunInReach: (await importOriginal<typeof import('@/app/api/_auth/access')>()).assertRunInReach,
    runSessionsInReach: vi.fn(async () => ({ inReach: (sessionId: string) => sessionId === 'session' })),
}))
vi.mock('@/lib/foreman/hub-token', () => ({ mintForemanHubToken: vi.fn(() => null) }))
vi.mock('@rerun/cloud/phone.server', () => ({ isPhoneStepPending: vi.fn() }))
vi.mock('@/app/api/_services/me.service', () => ({ messageAuthorOf: vi.fn(() => ({ id: 'user-1', name: 'Ada' })) }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: vi.fn(), NoEngineError: class NoEngineError extends Error {} }))
vi.mock('@/lib/chat/start-chat', () => ({ QUEUED_RETRY_DELAYS_MS: [], startChat: vi.fn() }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/app/api/_services/chat.service', () => ({
    resolveAgentTarget: vi.fn(),
    recordMessageSent: vi.fn(),
    GeneralAlreadyOpenError: class GeneralAlreadyOpenError extends Error {
        constructor(readonly general: { id: string; engineSessionId: string }) {
            super('General already open')
        }
    },
}))
vi.mock('@/lib/engine/client', () => ({ cancelRun: vi.fn(), getRun: vi.fn(async (_conn: unknown, _agent: string, runId: string) => ({ id: runId, sessionId: runId === 'run-a' ? 'session' : 'another-members' })), reconnectRun: vi.fn(), supportsForemanVault: vi.fn().mockResolvedValue(false) }))
vi.mock('@/lib/foreman/conversation', () => ({
    cancelForemanSessionRuns: vi.fn(),
    engineSessionOf: vi.fn().mockResolvedValue(null),
    findForemanGeneral: vi.fn().mockResolvedValue(null),
    loadForemanConversation: vi.fn(),
    loadForemanConversationById: vi.fn(),
    startEngineConversation: vi.fn(),
    copyToShippedForemanRow: vi.fn(),
}))
vi.mock('@/lib/foreman/engine-brief', () => ({ foremanEngineBrief: vi.fn() }))
vi.mock('@/lib/foreman/profile', () => ({ readAnswers: vi.fn(), writeAnswers: vi.fn() }))
vi.mock('@/lib/foreman/state', () => ({ loadForemanState: vi.fn() }))
vi.mock('@/lib/foreman/surface.server', () => ({ resolveForemanSurface: vi.fn() }))

const URL = 'https://rerun.test/api/chat/foreman/engine'
const post = (extra: Record<string, unknown> = {}) => new Request(URL, { method: 'POST', body: JSON.stringify({ sessionId: 'session', text: 'ship it', ...extra }) })

const engineStream = (engineSessionId: string, runId: string) => new Response('data: {}\n\n', { headers: { 'x-session-id': engineSessionId, 'x-run-id': runId } })

function onTheEngine() {
    vi.mocked(isPhoneStepPending).mockResolvedValue(false)
    vi.mocked(resolveForemanSurface).mockResolvedValue('engine' as never)
    vi.mocked(getWorkspaceConnection).mockResolvedValue({ baseUrl: 'https://engine.test', apiKey: null } as never)
    vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: { baseUrl: 'https://engine.test', apiKey: null }, engineAgentId: 'foreman' } as never)
    vi.mocked(callableEngineAgentIds).mockResolvedValue([])
}

describe('/api/chat/foreman/engine', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(requireWorkspaceContext).mockResolvedValue({ userId: 'user-1', authUser: { is_anonymous: false }, workspace: { id: 7 }, supabase: {} } as never)
        vi.mocked(loadForemanState).mockResolvedValue({ phase: 'onboarding' } as never)
        vi.mocked(resolveForemanSurface).mockResolvedValue('hub' as never)
    })

    it('turns away a message from an account that still owes its phone number', async () => {
        vi.mocked(isPhoneStepPending).mockResolvedValue(true)

        const response = await POST(post())

        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: PHONE_REQUIRED_MESSAGE })
        expect(loadForemanState).not.toHaveBeenCalled()
    })

    it('lets a message from an account that owes nothing through', async () => {
        vi.mocked(isPhoneStepPending).mockResolvedValue(false)

        const response = await POST(post())

        expect(response.status).toBe(409)
        expect(loadForemanState).toHaveBeenCalledOnce()
    })

    // RER-463: the app was in French through the device's cookie, Chrome put English first.
    it('reads the language the app is shown in, the device choice before the browser', async () => {
        vi.mocked(isPhoneStepPending).mockResolvedValue(false)

        await POST(new Request(URL, { method: 'POST', headers: { cookie: 'NEXT_LOCALE=fr', 'accept-language': 'en-US,en;q=0.9' }, body: JSON.stringify({ sessionId: 'session', text: 'ship it' }) }))

        expect(vi.mocked(loadForemanState).mock.calls[0][1]).toBe('French')
    })

    it('still reopens the conversation of an account that owes its phone number', async () => {
        vi.mocked(isPhoneStepPending).mockResolvedValue(true)
        vi.mocked(loadForemanConversation).mockResolvedValue(null)

        const response = await GET(new Request(URL))

        expect(response.status).toBe(200)
        expect(isPhoneStepPending).not.toHaveBeenCalled()
    })

    it('hands the engine the coworkers the member reaches, so call_agent names no other', async () => {
        vi.mocked(isPhoneStepPending).mockResolvedValue(false)
        vi.mocked(resolveForemanSurface).mockResolvedValue('engine' as never)
        vi.mocked(resolveAgentTarget).mockResolvedValue({ conn: { baseUrl: 'https://engine.test', apiKey: null }, engineAgentId: 'foreman' } as never)
        vi.mocked(callableEngineAgentIds).mockResolvedValue(['engine-open'])
        vi.mocked(startChat).mockResolvedValue(new Response('', { status: 500 }))

        await POST(post())

        expect(vi.mocked(startChat).mock.calls[0][2]).toMatchObject({ callableAgentIds: ['engine-open'] })
    })

    // RER-463: the language the app is shown in, said beside a message they typed, outweighed it.
    it('tells the brief whether they typed the message or the app framed their answers', async () => {
        onTheEngine()
        vi.mocked(startChat).mockResolvedValue(new Response('', { status: 500 }))

        await POST(post({ text: 'Can you set it up in English please?' }))
        await POST(post({ text: 'Here are my answers:\n\n**Which job first?**\nSuivre les prix' }))

        expect(vi.mocked(foremanEngineBrief).mock.calls.map(([, options]) => options?.typed)).toEqual([true, false])
    })

    describe('the first words the welcome page leaves owed', () => {
        const kickoff = () => post({ text: '[[foreman:start]]' })

        it('speaks first once, spending the greeting once the engine took the turn', async () => {
            onTheEngine()
            vi.mocked(loadForemanState).mockResolvedValue({ phase: 'companion', answers: { onboarding: { greetPending: true } } } as never)
            vi.mocked(readAnswers).mockResolvedValue({ industry: 'saas', onboarding: { teamDone: true, greetPending: true } })
            vi.mocked(startChat).mockResolvedValue(engineStream('engine-1', 'run-1'))

            const response = await POST(kickoff())

            expect(response.status).toBe(200)
            expect(writeAnswers).toHaveBeenCalledWith(expect.anything(), { industry: 'saas', onboarding: { teamDone: true, greetPending: false } }, false)
            expect(foremanEngineBrief).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ greeting: true, typed: false }))
            expect(vi.mocked(startChat).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(writeAnswers).mock.invocationCallOrder[0])
        })

        it('keeps the greeting owed when the machine did not take the turn', async () => {
            onTheEngine()
            vi.mocked(loadForemanState).mockResolvedValue({ phase: 'companion', answers: { onboarding: { greetPending: true } } } as never)
            vi.mocked(startChat).mockResolvedValue(new Response('down', { status: 502 }))

            const response = await POST(kickoff())

            expect(response.status).toBe(502)
            expect(writeAnswers).not.toHaveBeenCalled()
        })

        it('turns a second greeting away, from another tab or a reload', async () => {
            onTheEngine()
            vi.mocked(loadForemanState).mockResolvedValue({ phase: 'companion', answers: { onboarding: { greetPending: false } } } as never)

            const response = await POST(kickoff())

            expect(response.status).toBe(409)
            expect(await response.json()).toEqual({ error: 'greeting_spent' })
            expect(startChat).not.toHaveBeenCalled()
        })

        it('briefs an ordinary message without the greeting', async () => {
            onTheEngine()
            vi.mocked(loadForemanState).mockResolvedValue({ phase: 'companion', answers: { onboarding: { greetPending: true } } } as never)
            vi.mocked(startChat).mockResolvedValue(engineStream('engine-1', 'run-1'))

            await POST(post())

            expect(foremanEngineBrief).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ greeting: false }))
            expect(writeAnswers).not.toHaveBeenCalled()
        })
    })

    it('sweeps the session before stopping the run by name, so a message waiting behind it survives', async () => {
        const order: string[] = []
        vi.mocked(getWorkspaceConnection).mockResolvedValue({ baseUrl: 'https://engine.test', apiKey: null } as never)
        vi.mocked(cancelForemanSessionRuns).mockImplementation(async () => void order.push('session'))
        vi.mocked(cancelRun).mockImplementation(async () => void order.push('run'))

        const response = await DELETE(new Request(`${URL}?runId=run-a&sessionId=session`, { method: 'DELETE' }))

        expect(response.status).toBe(200)
        expect(order).toEqual(['session', 'run'])
        expect(cancelRun).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'run-a')
    })

    it("refuses to stop a run of another member's conversation", async () => {
        vi.mocked(getWorkspaceConnection).mockResolvedValue({ baseUrl: 'https://engine.test', apiKey: null } as never)
        const response = await DELETE(new Request(`${URL}?runId=run-b`, { method: 'DELETE' }))

        expect(response.status).toBe(502)
        expect(cancelRun).not.toHaveBeenCalled()
    })

    describe('General and threads', () => {
        beforeEach(onTheEngine)

        it('makes the first conversation of a client that names no kind its General', async () => {
            vi.mocked(findForemanGeneral).mockResolvedValue(null)
            vi.mocked(startChat).mockResolvedValue(engineStream('engine-1', 'run-1'))

            const response = await POST(post())

            expect(response.headers.get('X-Session-Id')).toBe('session')
            expect(startEngineConversation).toHaveBeenCalledWith(expect.anything(), 'session', 'engine-1', 'ship it', 'general')
        })

        it('opens a thread beside the General that exists, when no kind is named', async () => {
            vi.mocked(findForemanGeneral).mockResolvedValue({ id: 'general', engineSessionId: 'engine-general' })
            vi.mocked(startChat).mockResolvedValue(engineStream('engine-2', 'run-2'))

            await POST(post())

            expect(startEngineConversation).toHaveBeenCalledWith(expect.anything(), 'session', 'engine-2', 'ship it', 'thread')
        })

        it('continues the General someone already spoke in, whatever id the client made up for it', async () => {
            vi.mocked(findForemanGeneral).mockResolvedValue({ id: 'general', engineSessionId: 'engine-general' })
            vi.mocked(startChat).mockResolvedValue(engineStream('engine-general', 'run-3'))

            const response = await POST(post({ kind: 'general' }))

            expect(vi.mocked(startChat).mock.calls[0][2]).toMatchObject({ sessionId: 'engine-general' })
            expect(recordMessageSent).toHaveBeenCalledWith('general', expect.objectContaining({ userId: 'user-1' }), 'ship it')
            expect(copyToShippedForemanRow).toHaveBeenCalledWith('general')
            expect(startEngineConversation).not.toHaveBeenCalled()
            expect(response.headers.get('X-Session-Id')).toBe('general')
        })

        it('starts the message over on the General another tab opened meanwhile, and stops the orphan run', async () => {
            vi.mocked(findForemanGeneral).mockResolvedValue(null)
            vi.mocked(startChat).mockResolvedValueOnce(engineStream('engine-orphan', 'run-orphan')).mockResolvedValueOnce(engineStream('engine-winner', 'run-winner'))
            vi.mocked(startEngineConversation).mockRejectedValueOnce(new GeneralAlreadyOpenError({ id: 'winner', engineSessionId: 'engine-winner' }))

            const response = await POST(post({ kind: 'general' }))

            expect(cancelRun).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'run-orphan')
            expect(vi.mocked(startChat).mock.calls[1][2]).toMatchObject({ sessionId: 'engine-winner' })
            expect(recordMessageSent).toHaveBeenCalledWith('winner', expect.objectContaining({ userId: 'user-1' }), 'ship it')
            expect(response.headers.get('X-Session-Id')).toBe('winner')
            expect(response.headers.get('X-Run-Id')).toBe('run-winner')
        })
    })

    it('reopens one conversation by its id, its transcript still at the top of the answer', async () => {
        vi.mocked(loadForemanConversationById).mockResolvedValue({ sessionId: 'thread', title: 'Gmail', backend: 'engine', kind: 'thread', messages: [], proposals: [], usage: null, lastError: null, activeRunId: 'run-9' })

        const response = await GET(new Request(`${URL}?sessionId=thread`))

        expect(await response.json()).toMatchObject({ sessionId: 'thread', kind: 'thread', messages: [], activeRunId: 'run-9' })
    })

    it('answers an empty transcript for a conversation that cannot be read', async () => {
        vi.mocked(loadForemanConversationById).mockRejectedValue(new Error('engine asleep'))

        const response = await GET(new Request(`${URL}?sessionId=thread`))

        expect(await response.json()).toEqual({ messages: [] })
    })

    it('answers 502 when the sweep fails and no run id is left to stop', async () => {
        vi.mocked(cancelForemanSessionRuns).mockRejectedValue(new Error('engine down'))

        const response = await DELETE(new Request(`${URL}?sessionId=session`, { method: 'DELETE' }))

        expect(response.status).toBe(502)
        expect(cancelRun).not.toHaveBeenCalled()
    })
})
