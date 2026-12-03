import { searchBrave } from '@/lib/search/brave'
import { searchFirecrawl } from '@/lib/search/firecrawl'
import { searchKeirolabs } from '@/lib/search/keirolabs'
import { searchSpecStream } from '@/lib/search/specstream'

export type WebSearchResult = { title: string; url: string; snippet: string }

// `status` is null when the provider could not be reached at all.
export type WebSearch = { status: number | null; ok: boolean; results: WebSearchResult[] }

// The page every provider is asked for, so a later search wanting more results is served from the cache.
export const WEB_SEARCH_PAGE_SIZE = 20

// Firecrawl's key also reads the sites, so its credits can run out under the searches: out of credits or
// past its rate limit, a search key set beside it takes over. Both answer at once, within the engine's wait.
const FIRECRAWL_SPENT = [402, 429]

// Returns null when no provider has a key. With several keys set, Firecrawl answers, then Brave, then
// Keirolabs, then SpecStream: the first one with a key is the only one paid, and any other failure is
// reported as it is.
export async function searchTheWeb(query: string, count: number): Promise<WebSearch | null> {
    const firecrawl = await searchFirecrawl(query, count)
    if (firecrawl && !FIRECRAWL_SPENT.includes(firecrawl.status ?? 0)) return firecrawl
    return (await searchBrave(query, count)) ?? (await searchKeirolabs(query, count)) ?? (await searchSpecStream(query, count)) ?? firecrawl
}
