import { afterEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_CAPABILITY_DEEP_EFFORT } from '@rerun/contracts'
import { chat, patchAgent } from './client'

const AGENT = { id: 'a1', config: { name: 'ada' }, soul: '' }

// Each test gets its own box: the client keeps a box's capabilities for five minutes.
function stubBox(baseUrl: string, capabilities: string[]) {
    const sent: { path: string; body: unknown }[] = []
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
            const path = url.slice(baseUrl.length)
            if (path === '/health') return Response.json({ status: 'ok', activeAgents: 0, capabilities })
            sent.push({ path, body: init?.body ? JSON.parse(init.body as string) : undefined })
            return path.endsWith('/chat') ? new Response('') : Response.json(AGENT)
        })
    )
    return { conn: { baseUrl, apiKey: 'k' }, sent, healthCalls: () => vi.mocked(fetch).mock.calls.filter(([url]) => url === `${baseUrl}/health`).length }
}

afterEach(() => vi.unstubAllGlobals())

describe('an effort past high on a box older than the setting', () => {
    it('reaches it as high, in a chat turn and in a coworker config', async () => {
        const box = stubBox('https://old.engine.test', [])
        await chat(box.conn, 'a1', { message: 'hi', effort: 'max' })
        await patchAgent(box.conn, 'a1', { model: 'claude-opus-5-5', effort: 'ultra' }).catch(() => undefined)
        expect(box.sent.map(call => (call.body as { effort?: string }).effort)).toEqual(['high', 'high'])
    })

    it('reaches a box that takes it as it was picked', async () => {
        const box = stubBox('https://new.engine.test', [ENGINE_CAPABILITY_DEEP_EFFORT])
        await chat(box.conn, 'a1', { message: 'hi', effort: 'xhigh' })
        expect((box.sent[0].body as { effort?: string }).effort).toBe('xhigh')
    })

    it('sends the three common levels without asking the box', async () => {
        const box = stubBox('https://plain.engine.test', [])
        await chat(box.conn, 'a1', { message: 'hi', effort: 'medium' })
        await chat(box.conn, 'a1', { message: 'hi', effort: null })
        expect(box.sent.map(call => (call.body as { effort?: string | null }).effort)).toEqual(['medium', null])
        expect(box.healthCalls()).toBe(0)
    })
})
