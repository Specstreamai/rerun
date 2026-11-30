import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-side-question-'))

const { model } = vi.hoisted(() => ({
    model: { answer: 'About $18,400 across 23 deals.', fail: null as Error | null, calls: [] as { system?: string; prompt: string }[] },
}))

vi.mock('../../agents/providers.js', async importOriginal => {
    const actual = await importOriginal<typeof import('../../agents/providers.js')>()
    const { MockLanguageModelV3 } = await import('ai/test')
    return {
        ...actual,
        modelFor: () =>
            new MockLanguageModelV3({
                doGenerate: async options => {
                    const system = options.prompt.find(m => m.role === 'system')
                    const user = options.prompt.find(m => m.role === 'user')
                    const prompt = Array.isArray(user?.content) ? user.content.map(part => ('text' in part ? part.text : '')).join('') : ''
                    model.calls.push({ system: typeof system?.content === 'string' ? system.content : undefined, prompt })
                    if (model.fail) throw model.fail
                    return {
                        content: [{ type: 'text', text: model.answer }],
                        finishReason: { unified: 'stop', raw: 'stop' },
                        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
                        warnings: [],
                    }
                },
            }),
    }
})

vi.mock('../../connections/cli-auth.js', () => ({ ensureCliAuth: async () => () => {} }))

const { afterEach, beforeAll, describe, expect, it } = await import('vitest')
const { createServer } = await import('../server.js')
const { agentConfigSchema } = await import('../../agents/types.js')
const { writeAgentConfig } = await import('../../agents/config-write.js')
const { createSession } = await import('../../db/repos/sessions.js')
const { appendMessage, listMessages } = await import('../../db/repos/messages.js')
const { claimSession, registerRunAbort, sessionClaim, setRunProgress, unregisterRunAbort } = await import('../../runtime/run-control.js')
const { newestWithin } = await import('../../runtime/side-question.js')
const { mkdir } = await import('node:fs/promises')
const { agentDir } = await import('../../config/paths.js')

const id = 'closer'
const app = createServer()

function ask(body: unknown) {
    return app.request(`/agents/${id}/side-question`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

describe('POST /agents/:id/side-question', () => {
    beforeAll(async () => {
        await mkdir(agentDir(id), { recursive: true })
        await writeAgentConfig(id, agentConfigSchema.parse({ name: 'Closer' }))
    })

    afterEach(() => {
        model.calls.length = 0
        model.fail = null
    })

    it('answers during a run without freeing its session nor writing to its history', async () => {
        const session = await createSession(id, 'quiet deals')
        await appendMessage(id, session.id, { role: 'user', content: 'Go through every deal that went quiet and draft a follow-up for each.' })
        expect(claimSession(session.id, 'run-live')).toBeNull()
        registerRunAbort('run-live', id)
        setRunProgress('run-live', () => [{ role: 'assistant', content: [{ type: 'text', text: 'Drafting follow-up 6 of 14' }] }])

        const res = await ask({ sessionId: session.id, question: 'how many deals are left?' })

        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ answer: model.answer })
        expect(sessionClaim(session.id)?.runId).toBe('run-live')
        expect(await listMessages(id, session.id)).toHaveLength(1)
        unregisterRunAbort('run-live')
    })

    it('reads the conversation and what the run has done in its turn so far', async () => {
        const session = await createSession(id, 'pipeline')
        await appendMessage(id, session.id, { role: 'user', content: 'Read the CRM pipeline.' })
        claimSession(session.id, 'run-reading')
        registerRunAbort('run-reading', id)
        setRunProgress('run-reading', () => [{ role: 'assistant', content: [{ type: 'text', text: 'Found 14 deals quiet for more than 10 days' }] }])

        await ask({ sessionId: session.id, question: 'what did you find?' })

        const call = model.calls.at(-1)!
        expect(call.prompt).toContain('Read the CRM pipeline.')
        expect(call.prompt).toContain('Found 14 deals quiet for more than 10 days')
        expect(call.prompt).toContain('what did you find?')
        expect(call.system).toContain('You are Closer')
        unregisterRunAbort('run-reading')
    })

    it('names the coworker as the app shows it', async () => {
        await mkdir(agentDir('cos'), { recursive: true })
        await writeAgentConfig('cos', agentConfigSchema.parse({ name: 'cos', displayName: 'Chief of Staff' }))
        const res = await app.request('/agents/cos/side-question', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'who are you?' }) })
        expect(res.status).toBe(200)
        expect(model.calls.at(-1)!.system).toContain('You are Chief of Staff,')
    })

    it('answers with no conversation at all', async () => {
        const res = await ask({ question: 'what can you do?' })
        expect(res.status).toBe(200)
        expect(model.calls.at(-1)!.prompt).toContain('nothing has been said yet')
    })

    it('refuses a conversation the coworker does not have', async () => {
        const res = await ask({ sessionId: 'nope', question: 'still there?' })
        expect(res.status).toBe(404)
        expect(await res.json()).toMatchObject({ code: 'session_not_found' })
    })

    it('refuses an empty question', async () => {
        expect((await ask({ question: '   ' })).status).toBe(400)
    })

    it('says when the Rerun credit is spent', async () => {
        model.fail = new Error('402 rerun_budget_exhausted')
        const res = await ask({ question: 'how many?' })
        expect(res.status).toBe(402)
        expect(await res.json()).toMatchObject({ code: 'rerun_budget_exhausted' })
    })

    it('says when the model failed', async () => {
        model.fail = new Error('socket hang up')
        const res = await ask({ question: 'how many?' })
        expect(res.status).toBe(502)
        expect(await res.json()).toMatchObject({ code: 'side_question_failed' })
    })
})

describe('newestWithin', () => {
    const message = (text: string) => ({ role: 'user' as const, content: text })

    it('drops the oldest messages first', () => {
        const kept = newestWithin([message('a'.repeat(50)), message('b'.repeat(50)), message('c'.repeat(50))], 120)
        expect(kept.map(m => m.content)).toEqual(['b'.repeat(50), 'c'.repeat(50)])
    })

    it('keeps the newest message even when it alone is over the budget', () => {
        expect(newestWithin([message('a'), message('z'.repeat(500))], 10)).toHaveLength(1)
    })
})
