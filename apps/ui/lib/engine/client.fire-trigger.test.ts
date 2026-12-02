import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireTrigger } from './client'

const conn = { baseUrl: 'https://engine.test', apiKey: 'k' }
const payload = { token: 't', method: 'POST' as const, query: '', contentType: 'application/json', body: '{}', bodyBytes: 2 }

function engineAnswers(status: number, body: unknown) {
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(body, { status }))
    )
}

afterEach(() => vi.unstubAllGlobals())

describe('fireTrigger', () => {
    it.each([200, 202])('counts an engine %i with a run id as fired', async status => {
        engineAnswers(status, { runId: 'run-1', sessionId: 'session-1', triggerSlug: 'hook' })

        expect(await fireTrigger(conn, 'a1', 'hook', payload)).toMatchObject({ status, fired: true, runId: 'run-1', sessionId: 'session-1' })
    })

    it('does not count a success without a run id as fired', async () => {
        engineAnswers(200, {})

        expect(await fireTrigger(conn, 'a1', 'hook', payload)).toMatchObject({ status: 200, fired: false })
    })

    it.each([404, 405, 500])('does not count an engine %i as fired', async status => {
        engineAnswers(status, { error: 'nope', allow: ['POST'] })

        expect(await fireTrigger(conn, 'a1', 'hook', payload)).toMatchObject({ status, fired: false })
    })
})
