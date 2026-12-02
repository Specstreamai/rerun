import { beforeEach, describe, expect, it, vi } from 'vitest'
import { after } from 'next/server'
import { handleSlackEvent } from '@/app/api/_services/slack-inbound.service'
import { claimDelivery, claimNewDelivery, markDeliveryProcessed, releaseDelivery } from '@/lib/apps/inbound'
import { slackSignature } from '@/lib/apps/slack/signature'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { fakeSupabase } from '@/test/supabase-fake'
import { POST } from './route'

vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn() }))
vi.mock('@/app/api/_services/slack-inbound.service', () => ({ handleSlackEvent: vi.fn() }))
vi.mock('@/lib/apps/inbound', () => ({ claimDelivery: vi.fn(async () => true), claimNewDelivery: vi.fn(async () => false), markDeliveryProcessed: vi.fn(), releaseDelivery: vi.fn() }))

const CONNECTION_ID = '0b6c1f8e-1111-4222-8333-444455556666'
const SECRET = 'signing-secret'

function row(overrides: object = {}) {
    vi.mocked(createServiceRoleClient).mockReturnValue(fakeSupabase(() => ({ data: { id: CONNECTION_ID, workspace_id: 7, status: 'connected', provider_webhook_secret: SECRET, ...overrides } })).client)
}

function request(body: object, { secret = SECRET, age = 0, retry = '' } = {}) {
    const raw = JSON.stringify(body)
    const timestamp = String(Math.floor(Date.now() / 1000) - age)
    return new Request('https://hub.test/api/webhooks/slack/x', { method: 'POST', body: raw, headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': slackSignature(secret, timestamp, raw), ...(retry ? { 'x-slack-retry-num': retry } : {}) } })
}

const params = (connectionId = CONNECTION_ID) => ({ params: Promise.resolve({ connectionId }) })
const event = { type: 'event_callback', team_id: 'T1', event_id: 'Ev1', event: { type: 'app_mention', text: 'hi' } }

beforeEach(() => {
    vi.clearAllMocks()
    row()
})

describe('POST /api/webhooks/slack/[connectionId]', () => {
    it('answers the URL check of a correctly signed request', async () => {
        const res = await POST(request({ type: 'url_verification', challenge: 'abc' }), params())
        expect(await res.json()).toEqual({ challenge: 'abc' })
    })

    it('refuses a forged signature and a replayed request', async () => {
        expect((await POST(request(event, { secret: 'other' }), params())).status).toBe(401)
        expect((await POST(request(event, { age: 10 * 60 }), params())).status).toBe(401)
        expect(claimDelivery).not.toHaveBeenCalled()
    })

    it('answers at once and handles the event after the response, once', async () => {
        const res = await POST(request(event), params())
        expect(res.status).toBe(200)
        expect(claimDelivery).toHaveBeenCalledWith(expect.anything(), `slack:${CONNECTION_ID}:Ev1`, 'slack')
        expect(handleSlackEvent).not.toHaveBeenCalled()
        await (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)()
        expect(handleSlackEvent).toHaveBeenCalledTimes(1)
        expect(markDeliveryProcessed).toHaveBeenCalledWith(expect.anything(), `slack:${CONNECTION_ID}:Ev1`)
    })

    it('drops a redelivery of an event already claimed', async () => {
        vi.mocked(claimDelivery).mockResolvedValueOnce(false)
        expect(await (await POST(request(event), params())).json()).toEqual({ duplicate: true })
        expect(after).not.toHaveBeenCalled()
    })

    it('never runs a retry of an event already claimed, even one still being handled', async () => {
        expect(await (await POST(request(event, { retry: '1' }), params())).json()).toEqual({ duplicate: true })
        expect(claimNewDelivery).toHaveBeenCalledWith(expect.anything(), `slack:${CONNECTION_ID}:Ev1`, 'slack')
        expect(claimDelivery).not.toHaveBeenCalled()
        expect(after).not.toHaveBeenCalled()
    })

    it('lets a failed event be handled again', async () => {
        vi.mocked(handleSlackEvent).mockRejectedValueOnce(new Error('engine down'))
        await POST(request(event), params())
        await (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)()
        expect(releaseDelivery).toHaveBeenCalledWith(expect.anything(), `slack:${CONNECTION_ID}:Ev1`)
    })

    it('ignores the events of a coworker taken out of Slack, and unknown connections', async () => {
        row({ status: 'deleted' })
        await POST(request(event), params())
        expect(claimDelivery).not.toHaveBeenCalled()
        expect((await POST(request(event), params('not-a-uuid'))).status).toBe(404)
    })
})
