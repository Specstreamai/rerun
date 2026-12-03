import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { searchSpecStream } from './specstream'

const originalKey = process.env.SPECSTREAM_API_KEY
const originalFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response> | Response) {
    const fn = vi.fn(async (url: string, init?: RequestInit) => impl(url, init))
    globalThis.fetch = fn as unknown as typeof fetch
    return fn
}

describe('searchSpecStream', () => {
    beforeEach(() => {
        process.env.SPECSTREAM_API_KEY = 'specstream-key'
    })

    afterEach(() => {
        globalThis.fetch = originalFetch
        vi.restoreAllMocks()
        if (originalKey === undefined) delete process.env.SPECSTREAM_API_KEY
        else process.env.SPECSTREAM_API_KEY = originalKey
    })

    it('returns null without a key, and calls nothing', async () => {
        delete process.env.SPECSTREAM_API_KEY
        const fetchMock = mockFetch(() => Response.json({}))

        await expect(searchSpecStream('rerun', 5)).resolves.toBeNull()
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('asks for the fast search with the key as a bearer token, and maps the sources inside data', async () => {
        const fetchMock = mockFetch(() =>
            Response.json({
                data: {
                    sources: [
                        { url: 'https://one.test', title: 'One', snippet: 'first', published: '2026-11-01', highlights: ['ignored'] },
                        { url: 'https://two.test', title: null, snippet: null, published: null, highlights: [] },
                        { url: '', title: 'No link', snippet: 'dropped' },
                    ],
                },
            }),
        )

        await expect(searchSpecStream('a & b', 2)).resolves.toEqual({
            status: 200,
            ok: true,
            results: [
                { title: 'One', url: 'https://one.test', snippet: 'first' },
                { title: '', url: 'https://two.test', snippet: '' },
            ],
        })
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
        expect(url).toBe('https://api.specstream.ai/v1/web-search?q=a%20%26%20b&num=2&speed=fast')
        expect(init.method ?? 'GET').toBe('GET')
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer specstream-key')
    })

    it('joins the highlights when a source has no snippet', async () => {
        mockFetch(() => Response.json({ data: { sources: [{ url: 'https://one.test', title: 'One', highlights: ['first part', 'second part'] }] } }))

        await expect(searchSpecStream('rerun', 5)).resolves.toEqual({
            status: 200,
            ok: true,
            results: [{ title: 'One', url: 'https://one.test', snippet: 'first part second part' }],
        })
    })

    it('reads nothing from sources outside data', async () => {
        mockFetch(() => Response.json({ sources: [{ url: 'https://one.test', title: 'One', snippet: 'first' }] }))

        await expect(searchSpecStream('rerun', 5)).resolves.toEqual({ status: 200, ok: true, results: [] })
    })

    it('answers an empty list when SpecStream found nothing', async () => {
        mockFetch(() => Response.json({ data: { sources: [] } }))

        await expect(searchSpecStream('nothing', 5)).resolves.toEqual({ status: 200, ok: true, results: [] })
    })

    it.each([401, 402, 429])('reports the status SpecStream refused with (%s), and logs its message', async status => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        mockFetch(() => Response.json({ error: { code: 'refused', message: 'Out of credit', details: {} } }, { status }))

        await expect(searchSpecStream('rerun', 5)).resolves.toEqual({ status, ok: false, results: [] })
        expect(consoleError).toHaveBeenCalledWith(`[search] SpecStream refused the search (${status}):`, 'Out of credit')
    })

    it('reports no status when SpecStream cannot be reached', async () => {
        mockFetch(() => {
            throw new Error('ECONNRESET')
        })

        await expect(searchSpecStream('rerun', 5)).resolves.toEqual({ status: null, ok: false, results: [] })
    })
})
