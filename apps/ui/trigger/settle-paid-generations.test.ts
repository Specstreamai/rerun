import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settlePaidCall, stalePendingPaidCalls } from '@/ee/services/rerunBudget.service'
import { pollTregGeneration, type TregGeneration } from '@/lib/paid-data/treg'
import { settlePendingGenerations } from './settle-paid-generations'

vi.mock('@trigger.dev/sdk/v3', async () => (await import('@/test/trigger-sdk')).triggerSdkMock())
vi.mock('@/ee/services/rerunBudget.service', () => ({ settlePaidCall: vi.fn(), stalePendingPaidCalls: vi.fn() }))
vi.mock('@/lib/paid-data/treg', () => ({ pollTregGeneration: vi.fn() }))

const answer = (outcome: TregGeneration['outcome'], status: number | null = 200): TregGeneration => ({ status, outcome, costMicros: 0, callId: 'task', media: outcome === 'ok' ? { url: 'https://replicate.delivery/x/shot.mp4' } : null, error: null, errorCode: null })

describe('settlePendingGenerations', () => {
    beforeEach(() => {
        vi.resetAllMocks()
        vi.stubEnv('PAID_DATA_PRICE_MULTIPLIER', '2')
        vi.mocked(settlePaidCall).mockResolvedValue(true)
        vi.mocked(stalePendingPaidCalls).mockResolvedValue([
            { workspaceId: 7, tregCallId: 'made', providerCostMicros: 180_000 },
            { workspaceId: 7, tregCallId: 'refused', providerCostMicros: 180_000 },
            { workspaceId: 8, tregCallId: 'running', providerCostMicros: 72_000 },
        ])
        vi.mocked(pollTregGeneration).mockImplementation(async id => (id === 'made' ? answer('ok') : id === 'refused' ? answer('error') : answer('pending')))
    })

    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('bills a generation made after its engine stopped waiting, at what Treg reserved times the multiplier', async () => {
        await expect(settlePendingGenerations()).resolves.toEqual({ checked: 3, billed: 1, failed: 1, stillRunning: 1 })

        expect(stalePendingPaidCalls).toHaveBeenCalledWith(20 * 60_000, 2 * 24 * 60 * 60_000)
        expect(settlePaidCall).toHaveBeenCalledWith(7, 'made', 'ok', 360_000)
        expect(settlePaidCall).toHaveBeenCalledWith(7, 'refused', 'error', 360_000)
        expect(settlePaidCall).not.toHaveBeenCalledWith(8, 'running', expect.anything(), expect.anything())
    })

    it('leaves a generation alone while Treg cannot say where it stands', async () => {
        vi.mocked(pollTregGeneration).mockResolvedValue(answer('error', 503))

        await expect(settlePendingGenerations()).resolves.toMatchObject({ billed: 0, stillRunning: 3 })
        expect(settlePaidCall).not.toHaveBeenCalled()
    })

    it('does not count a generation another poll already settled', async () => {
        vi.mocked(settlePaidCall).mockResolvedValue(false)

        await expect(settlePendingGenerations()).resolves.toMatchObject({ billed: 0, failed: 0 })
    })

    it('settles nothing without a Treg token', async () => {
        vi.mocked(pollTregGeneration).mockResolvedValue(null)

        await expect(settlePendingGenerations()).resolves.toMatchObject({ checked: 3, billed: 0 })
        expect(pollTregGeneration).toHaveBeenCalledTimes(1)
        expect(settlePaidCall).not.toHaveBeenCalled()
    })
})
