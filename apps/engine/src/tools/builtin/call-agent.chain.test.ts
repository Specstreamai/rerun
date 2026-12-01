import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-callagent-chain-'))
process.env.RERUN_API_KEY = ''

const { beforeEach, describe, expect, it, vi } = await import('vitest')

type CalledBy = { id: string; name: string; waiting: boolean; chain: string[]; reply: boolean }
type Started = { calleeId: string; trigger: { calledBy: CalledBy } }

const state = vi.hoisted(() => ({
    started: [] as Started[],
    sessions: 0,
    deleted: new Set<string>(),
    deleteOnSession: null as string | null,
}))

vi.mock('../../runtime/notify.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../runtime/notify.js')>()),
    sendNotification: async () => ({ delivered: true }),
}))

vi.mock('../../db/repos/sessions.js', () => ({
    createSession: async () => {
        if (state.deleteOnSession) state.deleted.add(state.deleteOnSession)
        return { id: `session-${++state.sessions}` }
    },
}))

vi.mock('../../runtime/headless-run.js', () => ({
    startHeadlessRun: async (callee: { id: string }, _sessionId: string, _prompt: string, _override: unknown, trigger: Started['trigger']) => {
        state.started.push({ calleeId: callee.id, trigger })
        return { runId: `run-${state.started.length}`, settled: Promise.resolve(), result: { fullStream: (async function* () {})() } }
    },
}))

vi.mock('../../agents/registry.js', () => ({
    getAgent: async (id: string) => {
        if (state.deleted.has(id)) throw new Error('agent not found')
        return { id, config: { name: id.toUpperCase(), kind: 'agent', enabled: true, tools: { callAgent: true }, selfImprovement: { enabled: true } } }
    },
}))

const { callAgentTools, CALL_CHAIN_MAX_COWORKERS } = await import('./call-agent.js')

const roster = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, name: id.toUpperCase() }))

async function call(from: string, to: string, calledBy?: CalledBy, abortSignal?: AbortSignal): Promise<string> {
    const ctx = { agent: { id: from, config: { name: from.toUpperCase() } }, sessionId: `s-${from}`, callTargets: roster.filter(t => t.id !== from), calledBy, abortSignal, writer: { write: () => {} } }
    const tool = callAgentTools(ctx as never).call_agent as unknown as { execute: (input: unknown, options: unknown) => Promise<string> }
    return tool.execute({ agent: to.toUpperCase(), message: 'ping', wait: false }, { toolCallId: 'tc' })
}

const lastCalledBy = () => state.started.at(-1)!.trigger.calledBy

beforeEach(() => {
    state.started = []
    state.sessions = 0
    state.deleted = new Set()
    state.deleteOnSession = null
})

describe('call_agent chain of calls (RER-409)', () => {
    it('hands the callee the chain it came through', async () => {
        expect(await call('a', 'b')).toContain('dispatched')
        expect(lastCalledBy()).toEqual({ id: 'a', name: 'A', waiting: false, chain: ['a'], reply: false })

        await call('b', 'c', lastCalledBy())
        expect(lastCalledBy()).toMatchObject({ id: 'b', chain: ['a', 'b'], reply: false })
    })

    it('lets a callee answer the coworker that called it once, then refuses the ping-pong', async () => {
        await call('a', 'b')
        const reply = await call('b', 'a', lastCalledBy())
        expect(reply).toContain('dispatched')
        expect(lastCalledBy()).toMatchObject({ id: 'b', chain: ['a', 'b'], reply: true })

        const again = await call('a', 'b', lastCalledBy())
        expect(again).toBe('Coworker "B" is already part of this chain of calls and cannot be called again from it. Finish the work with what you have.')
        expect(state.started).toHaveLength(2)
        expect(state.sessions).toBe(2)
    })

    it('refuses a coworker of the chain that is not the direct caller', async () => {
        await call('a', 'b')
        await call('b', 'c', lastCalledBy())
        expect(await call('c', 'a', lastCalledBy())).toContain('Coworker "A" is already part of this chain of calls')
        expect(state.started.map(s => s.calleeId)).toEqual(['b', 'c'])
    })

    it(`stops a chain at ${CALL_CHAIN_MAX_COWORKERS} coworkers`, async () => {
        const hops = ['a', 'b', 'c', 'd', 'e']
        let calledBy: CalledBy | undefined
        for (let i = 0; i < hops.length - 1; i++) {
            expect(await call(hops[i], hops[i + 1], calledBy)).toContain('dispatched')
            calledBy = lastCalledBy()
        }
        expect(calledBy?.chain).toEqual(['a', 'b', 'c', 'd'])

        const refused = await call('e', 'f', calledBy)
        expect(refused).toBe(`Coworker "F" cannot be called: this chain of calls between coworkers already reached ${CALL_CHAIN_MAX_COWORKERS} coworkers. Finish the work with what you have.`)
        expect(state.started).toHaveLength(4)
    })

    it('refuses a coworker deleted since the run started, without opening a session', async () => {
        state.deleted.add('a')
        const answer = await call('b', 'a')
        expect(answer).toBe('Coworker "A" no longer exists. Do not call it again.')
        expect(state.started).toEqual([])
        expect(state.sessions).toBe(0)
    })

    it('refuses a coworker deleted while the call reached the hub, without starting its run', async () => {
        state.deleteOnSession = 'a'
        expect(await call('b', 'a')).toBe('Coworker "A" no longer exists. Do not call it again.')
        expect(state.started).toEqual([])
    })

    it('sets nothing off for a caller stopped while the call reached the hub', async () => {
        const answer = await call('a', 'b', undefined, AbortSignal.abort())
        expect(answer).toBe('(error calling B: the call was stopped before it started)')
        expect(state.started).toEqual([])
    })
})
