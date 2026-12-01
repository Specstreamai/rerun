import { markdownExcerpt } from '@rerun/contracts'

import { requestFirecrawlPastRateLimit } from '@/lib/company/firecrawl'
import type { WebSearch } from '@/lib/search/web-search'

const TIMEOUT_MS = 10_000
// Firecrawl's description can be a whole page in markdown (17k characters seen), where Brave's is a
// sentence: the coworker reads every snippet, so it gets a sentence's worth here too.
const SNIPPET_MAX = 300

type FirecrawlSearchResponse = { data?: { web?: { title?: string | null; url?: string | null; description?: string | null }[] } }

// Returns null when no key is configured: the caller has nothing to search with.
export async function searchFirecrawl(query: string, count: number): Promise<WebSearch | null> {
    const apiKey = process.env.FIRECRAWL_API_KEY
    if (!apiKey) return null

    try {
        const res = await requestFirecrawlPastRateLimit('/v2/search', { query, limit: count }, apiKey, TIMEOUT_MS)
        if (!res.ok) return { status: res.status, ok: false, results: [] }

        const data = (await res.json()) as FirecrawlSearchResponse
        const results = (data.data?.web ?? []).filter(r => r.url).map(r => ({ title: r.title ?? '', url: r.url ?? '', snippet: markdownExcerpt(r.description ?? '', SNIPPET_MAX) }))
        return { status: res.status, ok: true, results }
    } catch {
        return { status: null, ok: false, results: [] }
    }
}
