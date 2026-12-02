import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findPaidCall, getWorkspaceBudgetByEngineKey, settlePaidCall } from '@/ee/services/rerunBudget.service'
import { pollTregGeneration } from '@/lib/paid-data/treg'
import { POST } from './route'

vi.mock('@/ee/services/rerunBudget.service', () => ({ findPaidCall: vi.fn(), getWorkspaceBudgetByEngineKey: vi.fn(), settlePaidCall: vi.fn() }))
vi.mock('@/lib/paid-data/treg', () => ({ pollTregGeneration: vi.fn() }))

const WORKSPACE_ID = 7

function taskRequest(body: unknown = { task: 'treg-call-1' }, token: string | null = 'engine-key') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    return new Request('https://hub.test/api/paid-data/task', { method: 'POST', headers, body: JSON.stringify(body) })
}

const made = { status: 200, outcome: 'ok' as const, costMicros: 0, callId: 'treg-call-1', media: { url: 'https://replicate.delivery/x/shot.mp4' }, error: null, errorCode: null }

describe('POST /api/paid-data/task', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        delete process.env.PAID_DATA_PRICE_MULTIPLIER
        vi.mocked(getWorkspaceBudgetByEngineKey).mockImplementation(async token => (token === 'engine-key' ? ({ workspaceId: WORKSPACE_ID } as Awaited<ReturnType<typeof getWorkspaceBudgetByEngineKey>>) : null))
        vi.mocked(findPaidCall).mockResolvedValue({ capability: 'treg.video.generate', outcome: 'pending', providerCostMicros: 180_000 })
        vi.mocked(settlePaidCall).mockResolvedValue(true)
    })

    it('refuses an engine key that names no workspace, and a task this workspace did not start', async () => {
        expect((await POST(taskRequest(undefined, null))).status).toBe(401)
        vi.mocked(findPaidCall).mockResolvedValue(null)
        expect((await POST(taskRequest())).status).toBe(404)
        expect(findPaidCall).toHaveBeenCalledWith(WORKSPACE_ID, 'treg-call-1')
        expect(pollTregGeneration).not.toHaveBeenCalled()
    })

    it('says a task still running is pending, and bills nothing', async () => {
        vi.mocked(pollTregGeneration).mockResolvedValue({ ...made, outcome: 'pending', media: null })

        expect(await (await POST(taskRequest())).json()).toEqual({ outcome: 'pending', costMicros: 0 })
        expect(settlePaidCall).not.toHaveBeenCalled()
    })

    it('bills a task once made, at what Treg reserved, and hands the link over', async () => {
        vi.mocked(pollTregGeneration).mockResolvedValue(made)

        const res = await POST(taskRequest())

        expect(settlePaidCall).toHaveBeenCalledWith(WORKSPACE_ID, 'treg-call-1', 'ok', 180_000)
        expect(await res.json()).toEqual({ outcome: 'ok', media: { url: 'https://replicate.delivery/x/shot.mp4' }, costMicros: 180_000 })
    })

    it('hands the link again without billing it twice when another poll settled it first', async () => {
        vi.mocked(pollTregGeneration).mockResolvedValue(made)
        vi.mocked(settlePaidCall).mockResolvedValue(false)

        expect(await (await POST(taskRequest())).json()).toMatchObject({ outcome: 'ok', costMicros: 0 })
    })

    it('settles a failed task unbilled, and asks again when Treg cannot be reached', async () => {
        vi.mocked(pollTregGeneration).mockResolvedValueOnce({ ...made, outcome: 'error', media: null, error: 'flagged as sensitive' })
        const failed = await POST(taskRequest())
        expect(failed.status).toBe(422)
        expect(settlePaidCall).toHaveBeenCalledWith(WORKSPACE_ID, 'treg-call-1', 'error', 180_000)

        vi.mocked(pollTregGeneration).mockResolvedValueOnce({ ...made, status: null, outcome: 'error', media: null, error: 'fetch failed' })
        expect((await POST(taskRequest())).status).toBe(503)
    })
})
