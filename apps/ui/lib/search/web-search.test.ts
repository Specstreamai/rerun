import { beforeEach, describe, expect, it, vi } from 'vitest'

import { searchBrave } from '@/lib/search/brave'
import { searchFirecrawl } from '@/lib/search/firecrawl'
import { searchKeirolabs } from '@/lib/search/keirolabs'
import { searchSpecStream } from '@/lib/search/specstream'

import { searchTheWeb } from './web-search'

vi.mock('@/lib/search/firecrawl', () => ({ searchFirecrawl: vi.fn() }))
vi.mock('@/lib/search/brave', () => ({ searchBrave: vi.fn() }))
vi.mock('@/lib/search/keirolabs', () => ({ searchKeirolabs: vi.fn() }))
vi.mock('@/lib/search/specstream', () => ({ searchSpecStream: vi.fn() }))

const FIRECRAWL = { status: 200, ok: true, results: [{ title: 'Firecrawl', url: 'https://firecrawl.test', snippet: '' }] }
const BRAVE = { status: 200, ok: true, results: [{ title: 'Brave', url: 'https://brave.test', snippet: '' }] }
const KEIROLABS = { status: 200, ok: true, results: [{ title: 'Keirolabs', url: 'https://keirolabs.test', snippet: '' }] }
const SPECSTREAM = { status: 200, ok: true, results: [{ title: 'SpecStream', url: 'https://specstream.test', snippet: '' }] }

describe('searchTheWeb', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(searchFirecrawl).mockResolvedValue(null)
        vi.mocked(searchBrave).mockResolvedValue(null)
        vi.mocked(searchKeirolabs).mockResolvedValue(null)
        vi.mocked(searchSpecStream).mockResolvedValue(null)
    })

    it('returns null when no provider has a key', async () => {
        await expect(searchTheWeb('rerun', 20)).resolves.toBeNull()
    })

    it('searches with Firecrawl first, and pays neither Brave nor Keirolabs', async () => {
        vi.mocked(searchFirecrawl).mockResolvedValue(FIRECRAWL)
        vi.mocked(searchBrave).mockResolvedValue(BRAVE)
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(FIRECRAWL)
        expect(searchFirecrawl).toHaveBeenCalledWith('rerun', 20)
        expect(searchBrave).not.toHaveBeenCalled()
        expect(searchKeirolabs).not.toHaveBeenCalled()
    })

    it('searches with Brave when Firecrawl is out of credits', async () => {
        vi.mocked(searchFirecrawl).mockResolvedValue({ status: 402, ok: false, results: [] })
        vi.mocked(searchBrave).mockResolvedValue(BRAVE)
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(BRAVE)
        expect(searchBrave).toHaveBeenCalledWith('rerun', 20)
        expect(searchKeirolabs).not.toHaveBeenCalled()
    })

    it('searches with Keirolabs when Firecrawl is still rate limited and Brave has no key', async () => {
        vi.mocked(searchFirecrawl).mockResolvedValue({ status: 429, ok: false, results: [] })
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(KEIROLABS)
    })

    it('reports Firecrawl out of credits when no other provider has a key', async () => {
        vi.mocked(searchFirecrawl).mockResolvedValue({ status: 402, ok: false, results: [] })

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual({ status: 402, ok: false, results: [] })
    })

    it.each([500, null])('reports any other Firecrawl failure (%s) rather than paying Brave too', async status => {
        vi.mocked(searchFirecrawl).mockResolvedValue({ status, ok: false, results: [] })
        vi.mocked(searchBrave).mockResolvedValue(BRAVE)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual({ status, ok: false, results: [] })
        expect(searchBrave).not.toHaveBeenCalled()
    })

    it('searches with Keirolabs when it is the only provider with a key', async () => {
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(KEIROLABS)
        expect(searchKeirolabs).toHaveBeenCalledWith('rerun', 20)
    })

    it('keeps Brave without a Firecrawl key, and does not pay Keirolabs too', async () => {
        vi.mocked(searchBrave).mockResolvedValue(BRAVE)
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(BRAVE)
        expect(searchKeirolabs).not.toHaveBeenCalled()
    })

    it('reports a Brave failure rather than retrying it on Keirolabs', async () => {
        vi.mocked(searchBrave).mockResolvedValue({ status: 429, ok: false, results: [] })
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual({ status: 429, ok: false, results: [] })
        expect(searchKeirolabs).not.toHaveBeenCalled()
    })

    it('searches with SpecStream when it is the only provider with a key', async () => {
        vi.mocked(searchSpecStream).mockResolvedValue(SPECSTREAM)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(SPECSTREAM)
        expect(searchSpecStream).toHaveBeenCalledWith('rerun', 20)
    })

    it('searches with SpecStream when Firecrawl is out of credits and neither Brave nor Keirolabs has a key', async () => {
        vi.mocked(searchFirecrawl).mockResolvedValue({ status: 402, ok: false, results: [] })
        vi.mocked(searchSpecStream).mockResolvedValue(SPECSTREAM)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(SPECSTREAM)
    })

    it('keeps Keirolabs when both keys are set, and does not pay SpecStream too', async () => {
        vi.mocked(searchKeirolabs).mockResolvedValue(KEIROLABS)
        vi.mocked(searchSpecStream).mockResolvedValue(SPECSTREAM)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(KEIROLABS)
        expect(searchSpecStream).not.toHaveBeenCalled()
    })

    it('does not pay SpecStream when Firecrawl answers', async () => {
        vi.mocked(searchFirecrawl).mockResolvedValue(FIRECRAWL)
        vi.mocked(searchSpecStream).mockResolvedValue(SPECSTREAM)

        await expect(searchTheWeb('rerun', 20)).resolves.toEqual(FIRECRAWL)
        expect(searchSpecStream).not.toHaveBeenCalled()
    })
})
