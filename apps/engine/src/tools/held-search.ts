import type { ToolSet } from 'ai'

// What the searches over the tools a run holds back share: how a query is read, how the tools are
// ranked, and which tools the model is still sent.

export const SEARCH_DEFAULT_LIMIT = 8
export const SEARCH_MAX_LIMIT = 20

// A word this short is only looked for whole: `in` is not found in `linear`, nor `an` in `channel`.
const PARTIAL_MATCH_MIN_CHARS = 4
const FILLER_WORDS = new Set(['an', 'the', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'with', 'from', 'by', 'at', 'my', 'me', 'is', 'are', 'it', 'its', 'that', 'into', 'as', 'be', 'all', 'any', 'some'])

const NAME_WORD_SCORE = 4
const NAME_PART_SCORE = 3
const DESCRIPTION_SCORE = 1

export type SearchableTool = { name: string; description: string }

// `listIssues` and `list_issues` are the same two words, and `issues` finds `issue`.
function wordsOf(text: string): string[] {
    return text
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(word => word.length > 1)
        .map(word => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word))
}

function scoreOf(tool: SearchableTool, queryWords: string[]): number {
    const nameWords = wordsOf(tool.name)
    const descriptionWords = wordsOf(tool.description)
    let score = 0
    for (const word of queryWords) {
        const carries = (candidate: string) => candidate === word || (word.length >= PARTIAL_MATCH_MIN_CHARS && candidate.includes(word))
        if (nameWords.includes(word)) score += NAME_WORD_SCORE
        else if (nameWords.some(carries)) score += NAME_PART_SCORE
        else if (descriptionWords.some(carries)) score += DESCRIPTION_SCORE
    }
    return score
}

// "create an issue in linear" is asked with `create`, `issue` and `linear`. A query made of filler
// words only is kept as it is.
function queryWordsOf(text: string): string[] {
    const words = [...new Set(wordsOf(text))]
    const meaningful = words.filter(word => !FILLER_WORDS.has(word))
    return meaningful.length > 0 ? meaningful : words
}

function limitOf(limit: number | undefined): number {
    if (limit === undefined || !Number.isFinite(limit)) return SEARCH_DEFAULT_LIMIT
    return Math.min(Math.max(Math.trunc(limit), 1), SEARCH_MAX_LIMIT)
}

// Full names give exactly those tools. Otherwise the tools are ranked by the words of the query they
// carry, a word of the name weighing more than one of the description, the tool named like the query
// first. `shortName` is the other name a tool answers to, when it has one.
export function rankTools<T extends SearchableTool>(tools: T[], query: string, limit?: number, shortName: (tool: T) => string = tool => tool.name): { matches: T[]; total: number } {
    const asked = query.trim()
    if (!asked) return { matches: [], total: 0 }
    // The pieces keep their case: `getChannelMessages` is still three words once it is not a full name.
    const pieces = asked.split(/[\s,]+/).filter(Boolean)
    const askedNames = new Set(pieces.map(piece => piece.toLowerCase()))
    const named = tools.filter(tool => askedNames.has(tool.name.toLowerCase()))
    const foundNames = new Set(named.map(tool => tool.name.toLowerCase()))
    const words = pieces.filter(piece => !foundNames.has(piece.toLowerCase()))
    if (words.length === 0) return { matches: named.slice(0, limitOf(limit)), total: named.length }
    const queryWords = queryWordsOf(words.join(' '))
    const ranked = tools
        .map((tool, position) => {
            const isNamed = named.includes(tool) || shortName(tool).toLowerCase() === asked.toLowerCase()
            return { tool, position, score: isNamed ? Number.POSITIVE_INFINITY : scoreOf(tool, queryWords) }
        })
        .filter(candidate => candidate.score > 0)
        .sort((a, b) => (a.score === b.score ? a.position - b.position : b.score - a.score))
    return { matches: ranked.slice(0, limitOf(limit)).map(candidate => candidate.tool), total: ranked.length }
}

// The tools the model is sent, the same on every step of every run of the conversation: everything
// but the tools held back. Those stay in the set, so a call that names one still runs.
export function sentToolNames(tools: ToolSet, heldBack: ReadonlyArray<{ name: string }>): string[] {
    const held = new Set(heldBack.map(entry => entry.name))
    return Object.keys(tools).filter(name => !held.has(name))
}
