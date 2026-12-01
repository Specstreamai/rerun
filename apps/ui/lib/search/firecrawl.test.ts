import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { searchFirecrawl } from './firecrawl'

const originalKey = process.env.FIRECRAWL_API_KEY
const originalFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response> | Response) {
    const fn = vi.fn(async (url: string, init?: RequestInit) => impl(url, init))
    globalThis.fetch = fn as unknown as typeof fetch
    return fn
}

describe('searchFirecrawl', () => {
    beforeEach(() => {
        process.env.FIRECRAWL_API_KEY = 'fc-key'
    })

    afterEach(() => {
        vi.useRealTimers()
        globalThis.fetch = originalFetch
        if (originalKey === undefined) delete process.env.FIRECRAWL_API_KEY
        else process.env.FIRECRAWL_API_KEY = originalKey
    })

    it('returns null without a key, and calls nothing', async () => {
        delete process.env.FIRECRAWL_API_KEY
        const fetchMock = mockFetch(() => Response.json({}))

        await expect(searchFirecrawl('rerun', 5)).resolves.toBeNull()
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('maps the web results and sends the query, the limit and the key', async () => {
        const fetchMock = mockFetch(() =>
            Response.json({
                success: true,
                data: {
                    web: [
                        { title: 'One', url: 'https://one.test', description: 'first' },
                        { title: 'Two', url: 'https://two.test' },
                        { title: 'No link' },
                    ],
                },
            }),
        )

        await expect(searchFirecrawl('a & b', 2)).resolves.toEqual({
            status: 200,
            ok: true,
            results: [
                { title: 'One', url: 'https://one.test', snippet: 'first' },
                { title: 'Two', url: 'https://two.test', snippet: '' },
            ],
        })
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
        expect(url).toBe('https://api.firecrawl.dev/v2/search')
        expect(init.method).toBe('POST')
        expect((init.headers as Record<string, string>).authorization).toBe('Bearer fc-key')
        expect(JSON.parse(init.body as string)).toEqual({ query: 'a & b', limit: 2 })
    })

    it('turns a whole page of markdown into a one-line snippet a coworker can read', async () => {
        const page = `# Meet AI Coworkers\n## Open source\n[![Badge](https://img.test/b.svg)](https://ph.test) Read the [docs](https://docs.test).\n\n${'word '.repeat(3000)}`
        mockFetch(() => Response.json({ data: { web: [{ title: 'Long', url: 'https://long.test', description: page }] } }))

        const search = await searchFirecrawl('rerun', 1)
        const snippet = search?.results[0].snippet ?? ''
        expect(snippet.startsWith('Meet AI Coworkers Open source Badge Read the docs. word')).toBe(true)
        expect(snippet.length).toBeLessThanOrEqual(300)
        expect(snippet.endsWith('…')).toBe(true)
    })

    it('answers an empty list when Firecrawl found nothing', async () => {
        mockFetch(() => Response.json({ success: true, data: {} }))

        await expect(searchFirecrawl('nothing', 5)).resolves.toEqual({ status: 200, ok: true, results: [] })
    })

    it('reports the status Firecrawl refused with', async () => {
        mockFetch(() => new Response('payment required', { status: 402 }))

        await expect(searchFirecrawl('rerun', 5)).resolves.toEqual({ status: 402, ok: false, results: [] })
    })

    it('tries once more after a rate limit', async () => {
        vi.useFakeTimers()
        let calls = 0
        const fetchMock = mockFetch(() => (++calls === 1 ? new Response('slow down', { status: 429 }) : Response.json({ data: { web: [{ title: 'One', url: 'https://one.test' }] } })))

        const search = searchFirecrawl('rerun', 5)
        await vi.runAllTimersAsync()

        await expect(search).resolves.toEqual({ status: 200, ok: true, results: [{ title: 'One', url: 'https://one.test', snippet: '' }] })
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('reports no status when Firecrawl cannot be reached', async () => {
        mockFetch(() => {
            throw new Error('ECONNRESET')
        })

        await expect(searchFirecrawl('rerun', 5)).resolves.toEqual({ status: null, ok: false, results: [] })
    })
})
