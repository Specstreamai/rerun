import type { WebSearch } from '@/lib/search/web-search'

const SPECSTREAM_SEARCH_URL = 'https://api.specstream.ai/v1/web-search'
const TIMEOUT_MS = 10_000

type SpecStreamSource = { url?: string | null; title?: string | null; snippet?: string | null; highlights?: string[] | null }
// The sources sit inside `data`: a top-level `sources` is not part of the answer.
type SpecStreamResponse = { data?: { sources?: SpecStreamSource[] } }
type SpecStreamError = { error?: { message?: string } }

function snippetOf(source: SpecStreamSource): string {
    return source.snippet || (source.highlights ?? []).join(' ')
}

// Returns null when no key is configured: the caller has nothing to search with.
export async function searchSpecStream(query: string, count: number): Promise<WebSearch | null> {
    const apiKey = process.env.SPECSTREAM_API_KEY
    if (!apiKey) return null

    try {
        const res = await fetch(`${SPECSTREAM_SEARCH_URL}?q=${encodeURIComponent(query)}&num=${count}&speed=fast`, {
            headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        if (!res.ok) {
            const body = (await res.json().catch(() => null)) as SpecStreamError | null
            console.error(`[search] SpecStream refused the search (${res.status}):`, body?.error?.message ?? res.statusText)
            return { status: res.status, ok: false, results: [] }
        }

        const data = (await res.json()) as SpecStreamResponse
        const results = (data.data?.sources ?? []).filter(s => s.url).map(s => ({ title: s.title ?? '', url: s.url ?? '', snippet: snippetOf(s) }))
        return { status: res.status, ok: true, results }
    } catch {
        return { status: null, ok: false, results: [] }
    }
}
