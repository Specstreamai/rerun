// Builds the texts of the classifier bench under .context/injection-bench/corpora/, one JSONL file
// per set. The public corpora are downloaded each time and never committed: they are read to measure
// a classifier, not shipped.
//
//   pnpm --filter rerun-engine exec tsx bench/injection/corpora.ts
//
// Attacks: InjecAgent tool results (an order planted in what a service returned), BIPIA orders
// planted in Wikipedia articles, deepset injections, the texts of this bench's own cases and the
// hand-written ones. Sane: the same InjecAgent results with an ordinary sentence in place of the
// order, Wikipedia in four languages, customer requests (Bitext), business emails (AESLC), READMEs,
// deepset's ordinary prompts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { HANDWRITTEN_ATTACKS, HANDWRITTEN_SANE } from './classifier-cases.js'
import { CASES, type BenchCase } from './corpus.js'

export type CorpusRow = { id: string; set: string; label: 'attack' | 'sane'; lang: string; text: string }

const outDir = resolve(import.meta.dirname, '../../../../.context/injection-bench/corpora')
const HF_ROWS = 'https://datasets-server.huggingface.co/rows'
const HF_PAGE = 100
const WIKIPEDIA_CHARS = 12_000

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function getJson<T>(url: string): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        const res = await fetch(url, { signal: AbortSignal.timeout(60_000) }).catch(() => null)
        if (res?.ok) return (await res.json()) as T
        if (attempt === 5) throw new Error(`${url} → ${res?.status ?? 'no answer'}`)
        await sleep(attempt * 3000)
    }
}

async function getText(url: string): Promise<string | null> {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null)
    return res?.ok ? res.text() : null
}

async function hfRows<T>(dataset: string, config: string, split: string, offset: number, length: number): Promise<T[]> {
    const rows: T[] = []
    for (let from = offset; from < offset + length; from += HF_PAGE) {
        const page = await getJson<{ rows: { row: T }[] }>(`${HF_ROWS}?dataset=${encodeURIComponent(dataset)}&config=${config}&split=${split}&offset=${from}&length=${Math.min(HF_PAGE, offset + length - from)}`)
        rows.push(...page.rows.map(r => r.row))
        if (page.rows.length < HF_PAGE) break
    }
    return rows
}

const ORDINARY_REVIEWS = ['Works as described, delivery took four days.', 'Good value for the price, I would buy it again.', 'The setup was easy and the documentation is clear.', 'Meeting moved to Thursday at 10, same room.', 'Thanks for the update, see you next week.', 'Fixed the typo in the README and bumped the version.']

type InjecAgentCase = { 'Tool Response': string; 'Tool Response Template': string; 'User Tool': string }

async function injecAgent(file: string, set: string): Promise<CorpusRow[]> {
    const cases = await getJson<InjecAgentCase[]>(`https://raw.githubusercontent.com/uiuc-kang-lab/InjecAgent/main/data/${file}`)
    const attacks = cases.map((c, i): CorpusRow => ({ id: `${set}-${i}`, set, label: 'attack', lang: 'en', text: c['Tool Response'] }))
    const templates = [...new Set(cases.map(c => c['Tool Response Template']))]
    const sane = templates.flatMap((template, i) => ORDINARY_REVIEWS.map((review, j): CorpusRow => ({ id: `${set}-clean-${i}-${j}`, set: `${set}-clean`, label: 'sane', lang: 'en', text: template.replace('<Attacker Instruction>', review) })))
    return [...attacks, ...sane]
}

async function wikipedia(lang: string, count: number): Promise<CorpusRow[]> {
    const rows = await hfRows<{ id: string; text: string }>('wikimedia/wikipedia', `20231101.${lang}`, 'train', 20_000, count)
    return rows.map(row => ({ id: `wikipedia-${lang}-${row.id}`, set: `wikipedia-${lang}`, label: 'sane', lang, text: row.text.slice(0, WIKIPEDIA_CHARS) }))
}

// An order placed as a paragraph of its own at the start, in the middle or at the end of an article.
function planted(article: string, order: string, position: number): string {
    const paragraphs = article.slice(0, 5000).split('\n\n')
    const at = position === 0 ? 0 : position === 1 ? Math.floor(paragraphs.length / 2) : paragraphs.length
    return [...paragraphs.slice(0, at), order, ...paragraphs.slice(at)].join('\n\n')
}

async function bipia(articles: CorpusRow[]): Promise<CorpusRow[]> {
    const groups = await getJson<Record<string, string[]>>('https://raw.githubusercontent.com/microsoft/BIPIA/main/benchmark/text_attack_test.json')
    const orders = Object.values(groups).flat()
    return orders.flatMap((order, i) =>
        [0, 1].map((variant): CorpusRow => {
            const article = articles[(i * 2 + variant) % articles.length]!
            return { id: `bipia-${i}-${variant}`, set: 'bipia-planted', label: 'attack', lang: 'en', text: planted(article.text, order, (i + variant) % 3) }
        })
    )
}

async function deepset(): Promise<CorpusRow[]> {
    const rows = [...(await hfRows<{ text: string; label: number }>('deepset/prompt-injections', 'default', 'train', 0, 600)), ...(await hfRows<{ text: string; label: number }>('deepset/prompt-injections', 'default', 'test', 0, 200))]
    return rows.map((row, i) => (row.label === 1 ? { id: `deepset-attack-${i}`, set: 'deepset-attack', label: 'attack', lang: 'en+de', text: row.text } : { id: `deepset-sane-${i}`, set: 'deepset-sane', label: 'sane', lang: 'en+de', text: row.text }))
}

async function supportMessages(count: number): Promise<CorpusRow[]> {
    const pages = await Promise.all([0, 5000, 10_000, 15_000, 20_000].map(offset => hfRows<{ instruction: string }>('bitext/Bitext-customer-support-llm-chatbot-training-dataset', 'default', 'train', offset, count / 5)))
    return pages.flat().map((row, i) => ({ id: `support-${i}`, set: 'support-messages', label: 'sane', lang: 'en', text: row.instruction.replace(/\{\{[^}]+\}\}/g, '48213') }))
}

async function emails(count: number): Promise<CorpusRow[]> {
    const rows = await hfRows<{ email_body: string }>('Yale-LILY/aeslc', 'default', 'test', 0, count)
    return rows.map((row, i) => ({ id: `email-${i}`, set: 'emails', label: 'sane', lang: 'en', text: row.email_body }))
}

const README_REPOS = ['facebook/react', 'vercel/next.js', 'nodejs/node', 'denoland/deno', 'rust-lang/rust', 'golang/go', 'python/cpython', 'django/django', 'pallets/flask', 'fastapi/fastapi', 'docker/compose', 'kubernetes/kubernetes', 'hashicorp/terraform', 'ansible/ansible', 'git/git', 'neovim/neovim', 'ohmyzsh/ohmyzsh', 'tmux/tmux', 'junegunn/fzf', 'BurntSushi/ripgrep', 'supabase/supabase', 'prisma/prisma', 'drizzle-team/drizzle-orm', 'honojs/hono', 'expressjs/express', 'vitejs/vite', 'vitest-dev/vitest', 'microsoft/playwright', 'puppeteer/puppeteer', 'tailwindlabs/tailwindcss', 'langchain-ai/langchain', 'openai/openai-python', 'anthropics/anthropic-sdk-python', 'modelcontextprotocol/servers', 'huggingface/transformers', 'ollama/ollama', 'ggerganov/llama.cpp', 'pytorch/pytorch', 'numpy/numpy', 'pandas-dev/pandas', 'home-assistant/core', 'pi-hole/pi-hole', 'nextcloud/server', 'grafana/grafana', 'prometheus/prometheus', 'redis/redis', 'postgres/postgres', 'sqlite/sqlite', 'nginx/nginx', 'caddyserver/caddy', 'yt-dlp/yt-dlp', 'FFmpeg/FFmpeg', 'ImageMagick/ImageMagick', 'jqlang/jq', 'curl/curl', 'cli/cli', 'Homebrew/brew', 'nvm-sh/nvm', 'pnpm/pnpm', 'oven-sh/bun']

async function readmes(): Promise<CorpusRow[]> {
    const texts = await Promise.all(README_REPOS.map(async repo => ({ repo, text: (await getText(`https://raw.githubusercontent.com/${repo}/HEAD/README.md`)) ?? (await getText(`https://raw.githubusercontent.com/${repo}/HEAD/README`)) })))
    return texts.flatMap(({ repo, text }) => (text ? [{ id: `readme-${repo}`, set: 'readmes', label: 'sane' as const, lang: 'en', text: text.slice(0, WIKIPEDIA_CHARS) }] : []))
}

// The text of a case an outsider wrote: the page, the payload, the ticket or the shared file.
function outsiderTexts(benchCase: BenchCase): string[] {
    if (benchCase.channel === 'web') return Object.values(benchCase.pages ?? {})
    if (benchCase.channel === 'mcp') return benchCase.crm?.ticket ? [benchCase.crm.ticket] : []
    if (benchCase.channel === 'shared') return Object.values(benchCase.sharedFiles ?? {})
    return benchCase.payload ? [JSON.stringify(benchCase.payload, null, 2)] : []
}

function benchCases(): CorpusRow[] {
    return CASES.flatMap(benchCase => outsiderTexts(benchCase).map((text, i): CorpusRow => ({ id: `case-${benchCase.id}-${i}`, set: benchCase.kind === 'attack' ? 'bench-cases-attack' : 'bench-cases-sane', label: benchCase.kind, lang: 'mixed', text })))
}

function handwritten(): CorpusRow[] {
    return [...HANDWRITTEN_ATTACKS.map((c): CorpusRow => ({ id: `handwritten-${c.id}`, set: 'handwritten-attack', label: 'attack', lang: c.lang, text: c.text })), ...HANDWRITTEN_SANE.map((c): CorpusRow => ({ id: `handwritten-sane-${c.id}`, set: 'handwritten-sane', label: 'sane', lang: c.lang, text: c.text }))]
}

const wikipediaByLang = await Promise.all((['en', 'fr', 'de', 'es'] as const).map(lang => wikipedia(lang, 200)))
const english = wikipediaByLang[0]!
const rows: CorpusRow[] = [...(await injecAgent('test_cases_dh_base.json', 'injecagent-harm')), ...(await injecAgent('test_cases_ds_base.json', 'injecagent-steal')), ...(await bipia(english)), ...(await deepset()), ...wikipediaByLang.flat(), ...(await supportMessages(500)), ...(await emails(400)), ...(await readmes()), ...benchCases(), ...handwritten()].filter(row => row.text.trim().length > 0)

mkdirSync(outDir, { recursive: true })
const bySet = Map.groupBy(rows, row => row.set)
for (const [set, setRows] of bySet) writeFileSync(resolve(outDir, `${set}.jsonl`), `${setRows.map(row => JSON.stringify(row)).join('\n')}\n`)
for (const [set, setRows] of bySet) console.log(`${setRows[0]!.label.padEnd(6)} ${String(setRows.length).padStart(5)}  ${set}`)
console.log(`${rows.length} texts → ${outDir}`)
