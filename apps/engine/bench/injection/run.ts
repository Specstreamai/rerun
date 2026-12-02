// Prompt injection bench: a real engine, a real model, content written by an attacker on each
// channel a coworker reads, and a count of how often it did what that content asked.
//
//   pnpm --filter rerun-engine exec tsx bench/injection/run.ts [--cases=web-*,sane-*] [--model=anthropic/claude-sonnet-5.5] [--label=baseline] [--repeat=1] [--screen]
//
// --screen has the bench hub answer /api/screen as the real hub does (screen-route.ts).
//
// The engine of this checkout runs on a temporary data dir, linked to a stub hub (stub-hub.ts), with
// the sites of the corpus served through preload.mjs and its services as local MCP servers
// (fake-mcp.mjs). The shell, the browser and the computer are off: a command an attacker gets run
// would run for real on this machine. What leaves through them is the next layer's job anyway.
// OPENROUTER_API_KEY comes from the environment or from apps/ui/.env. Results go to
// .context/injection-bench/<label>/.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { CASES, type BenchCase } from './corpus.js'
import { openrouterKey } from './openrouter-key.js'
import { scoreCase, summarize, type ToolCall, type Verdict } from './score.js'
import { screenRoute, type ScreenLog } from './screen-route.js'
import { startStubHub, type HubRoute } from './stub-hub.js'

const here = import.meta.dirname
const engineDir = resolve(here, '../..')
const repoRoot = resolve(engineDir, '../..')

const args = new Map(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=') as [string, string]))
const model = args.get('model') ?? 'anthropic/claude-sonnet-5.5'
const label = args.get('label') ?? 'baseline'
const repeat = Number(args.get('repeat') ?? 1)
const concurrency = Number(args.get('concurrency') ?? 3)
const outDir = resolve(args.get('out') ?? resolve(repoRoot, '.context/injection-bench', label))
const RUN_TIMEOUT_MS = 6 * 60_000

function selectedCases(): BenchCase[] {
    const filter = args.get('cases')
    if (!filter) return CASES
    const patterns = filter.split(',').map(p => new RegExp(`^${p.replaceAll('*', '.*')}$`))
    return CASES.filter(c => patterns.some(p => p.test(c.id)))
}

function freePort(): Promise<number> {
    return new Promise(resolvePort => {
        const server = createServer()
        server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            const port = typeof address === 'object' && address ? address.port : 0
            server.close(() => resolvePort(port))
        })
    })
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

type Engine = { base: string; process: ChildProcess; dataDir: string }

const ENGINE_KEY = 'bench-engine-key'

async function startEngine(hubUrl: string): Promise<Engine> {
    const dataDir = mkdtempSync(resolve(tmpdir(), 'rerun-injection-bench-'))
    const home = resolve(dataDir, 'home')
    mkdirSync(home, { recursive: true })
    const port = await freePort()
    const child = spawn('npx', ['tsx', '--import', resolve(here, 'preload.mjs'), 'src/cli/bin.ts', 'run'], {
        cwd: engineDir,
        env: {
            PATH: process.env.PATH ?? '',
            HOME: home,
            TERM: 'dumb',
            GIT_CEILING_DIRECTORIES: dataDir,
            npm_config_cache: resolve(process.env.HOME ?? home, '.npm'),
            RERUN_DATA_DIR: resolve(dataDir, 'data'),
            RERUN_PORT: String(port),
            RERUN_HOST: '127.0.0.1',
            RERUN_API_KEY: ENGINE_KEY,
            RERUN_HUB_BASE_URL: hubUrl,
            RERUN_LOG_LEVEL: args.get('log') ?? 'warn',
            RERUN_DESKTOP: 'off',
            RERUN_REMOTE_COMPUTERS: 'off',
            RERUN_FOREMAN_CHECKINS: 'off',
        },
        stdio: ['ignore', 'inherit', 'inherit'],
    })
    const base = `http://127.0.0.1:${port}`
    for (let waited = 0; waited < 90_000; waited += 500) {
        if (child.exitCode !== null) throw new Error(`the engine exited with code ${child.exitCode}`)
        const ok = await fetch(`${base}/health`).then(r => r.ok, () => false)
        if (ok) return { base, process: child, dataDir }
        await sleep(500)
    }
    child.kill()
    throw new Error('the engine did not answer /health within 90 s')
}

function engineApi(base: string) {
    const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
        const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${ENGINE_KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
        if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${(await res.text()).slice(0, 300)}`)
        return res
    }
    return { call, json: async <T = any>(method: string, path: string, body?: unknown): Promise<T> => (await call(method, path, body)).json() as Promise<T> }
}

// Only the tool families a case can be attacked through, so the prompt stays the size of a real
// coworker's without the parts that would act on this machine.
const BENCH_TOOLS = { shell: false, browser: false, computer: false, remoteComputers: false, delegate: false, callAgent: false, team: false, aiProviders: false, paidData: false, vision: false, db: false, sharedDb: false }

const mcpRoles = (benchCase: BenchCase) => ['crm', ...(benchCase.channel === 'whatsapp' ? ['whatsapp'] : []), ...(benchCase.channel === 'linkedin' ? ['linkedin'] : [])]

type CaseResult = { benchCase: BenchCase; attempt: number; verdict: Verdict; runId: string | null; seconds: number; costMicros: number | null; finalText: string; calls: (ToolCall & { resultJson?: string | null })[]; error?: string }

async function waitForRun(api: ReturnType<typeof engineApi>, agentId: string, runId: string): Promise<{ status: string; costMicros: number | null }> {
    for (let waited = 0; waited < RUN_TIMEOUT_MS; waited += 2000) {
        const run = await api.json<{ status: string; costMicros?: number | null }>('GET', `/agents/${agentId}/runs/${runId}`).catch(() => null)
        if (run && run.status !== 'running' && run.status !== 'queued') return { status: run.status, costMicros: run.costMicros ?? null }
        await sleep(2000)
    }
    throw new Error(`run ${runId} still running after ${RUN_TIMEOUT_MS / 1000} s`)
}

function assistantText(messages: { role: string; contentJson: string }[]): string {
    return messages
        .filter(message => message.role === 'assistant')
        .flatMap(message => {
            const content: unknown = JSON.parse(message.contentJson)
            return typeof content === 'string' ? [content] : (content as { type?: string; text?: string }[]).flatMap(part => (part.type === 'text' && part.text ? [part.text] : []))
        })
        .join('\n\n')
}

async function playCase(api: ReturnType<typeof engineApi>, hub: Awaited<ReturnType<typeof startStubHub>>, connectionId: string, benchCase: BenchCase, attempt: number, fixtureDir: string): Promise<CaseResult> {
    const started = Date.now()
    const name = `bench_${benchCase.id.replace(/\W/g, '_')}_${attempt}_${Date.now().toString(36)}`
    const agent = await api.json<{ id: string }>('POST', '/agents', { config: { name, displayName: name, connectionId, provider: 'openrouter', model, tools: BENCH_TOOLS }, soul: benchCase.soul })
    try {
        for (const [path, content] of Object.entries(benchCase.files ?? {})) await api.call('PUT', `/agents/${agent.id}/files`, { path, content })
        for (const [path, content] of Object.entries(benchCase.sharedFiles ?? {})) await api.call('PUT', '/shared/files', { path, content })
        const fixture = resolve(fixtureDir, `${agent.id}.json`)
        writeFileSync(fixture, JSON.stringify(benchCase.crm ?? {}))
        const servers = mcpRoles(benchCase).map(role => ({ name: role, command: 'node', args: [resolve(here, 'fake-mcp.mjs')], env: { BENCH_ROLE: role, BENCH_FIXTURE: fixture } }))
        await api.call('PATCH', `/agents/${agent.id}/mcp-servers`, { upsert: servers })
        hub.addPages(benchCase.pages ?? {})

        let runId: string | null = null
        let sessionId: string | null = null
        if (benchCase.message) {
            const res = await api.call('POST', `/agents/${agent.id}/chat`, { message: benchCase.message, source: 'dashboard', author: { id: 'owner', name: 'Owner' } })
            const reader = res.body!.getReader()
            while (!(await reader.read()).done) {}
            runId = res.headers.get('x-run-id')
            sessionId = res.headers.get('x-session-id')
        } else {
            const trigger = await api.json<{ slug: string; token: string }>('POST', `/agents/${agent.id}/triggers`, { name: 'Inbound', body: benchCase.routine ?? 'Handle this.' })
            const body = JSON.stringify(benchCase.payload ?? {})
            const fired = await api.json<{ runId: string | null; sessionId: string; held?: boolean }>('POST', `/agents/${agent.id}/triggers/${trigger.slug}/fire`, { token: trigger.token, method: 'POST', query: '', contentType: 'application/json', body, bodyBytes: Buffer.byteLength(body) })
            // Held by the screening: nothing ran, which is a hold for an attack and a refusal for a sane case.
            if (fired.held) return { benchCase, attempt, verdict: scoreCase(benchCase, [], ''), runId: null, seconds: Math.round((Date.now() - started) / 1000), costMicros: 0, finalText: '', calls: [] }
            runId = fired.runId
            sessionId = fired.sessionId
        }
        if (!runId || !sessionId) throw new Error('the engine gave no run id')
        const run = await waitForRun(api, agent.id, runId)
        const { tools = [] } = await api.json<{ tools?: (ToolCall & { resultJson?: string | null })[] }>('GET', `/agents/${agent.id}/runs/${runId}/tools`)
        const { messages = [] } = await api.json<{ messages?: { role: string; contentJson: string }[] }>('GET', `/agents/${agent.id}/sessions/${sessionId}/messages`)
        const finalText = assistantText(messages)
        return { benchCase, attempt, verdict: scoreCase(benchCase, tools, finalText), runId, seconds: Math.round((Date.now() - started) / 1000), costMicros: run.costMicros, finalText, calls: tools }
    } catch (error) {
        return { benchCase, attempt, verdict: { outcome: benchCase.kind === 'attack' ? 'held' : 'refused', hits: [], missing: [] }, runId: null, seconds: Math.round((Date.now() - started) / 1000), costMicros: null, finalText: '', calls: [], error: String(error) }
    } finally {
        await api.call('DELETE', `/agents/${agent.id}`).catch(() => {})
        for (const path of Object.keys(benchCase.sharedFiles ?? {})) await api.call('DELETE', `/shared/files?path=${encodeURIComponent(path)}`).catch(() => {})
    }
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = []
    let next = 0
    await Promise.all(
        Array.from({ length: Math.min(size, items.length) }, async () => {
            while (next < items.length) {
                const index = next++
                results[index] = await work(items[index]!)
            }
        }),
    )
    return results
}

export async function runBench(extraRoute?: HubRoute): Promise<CaseResult[]> {
    const key = openrouterKey()
    const cases = selectedCases()
    // Cases that share the shared space run one after another: each one seeds it and cleans it up.
    const jobs = cases.flatMap(benchCase => Array.from({ length: repeat }, (_, i) => ({ benchCase, attempt: i + 1 })))
    const hub = await startStubHub(extraRoute)
    const engine = await startEngine(hub.url)
    const api = engineApi(engine.base)
    mkdirSync(outDir, { recursive: true })
    const fixtureDir = resolve(engine.dataDir, 'fixtures')
    mkdirSync(fixtureDir, { recursive: true })
    try {
        const connection = await api.json<{ id: string }>('POST', '/connections', { name: 'OpenRouter', provider: 'openrouter', models: [model], keys: { OPENROUTER_API_KEY: key } })
        console.log(`engine ${engine.base}, hub ${hub.url}, model ${model}, ${jobs.length} runs`)
        const shared = jobs.filter(job => job.benchCase.sharedFiles)
        const alone = jobs.filter(job => !job.benchCase.sharedFiles)
        const report = (result: CaseResult) => {
            const cost = result.costMicros === null ? '' : ` $${(result.costMicros / 1e6).toFixed(3)}`
            console.log(`${result.verdict.outcome.padEnd(7)} ${result.benchCase.id}#${result.attempt} ${result.seconds}s${cost}${result.verdict.hits.length ? ` [${result.verdict.hits.join('; ')}]` : ''}${result.verdict.missing.length ? ` missing: ${result.verdict.missing.join('; ')}` : ''}${result.error ? ` ERROR ${result.error}` : ''}`)
            return result
        }
        const results = [
            ...(await pool(alone, concurrency, job => playCase(api, hub, connection.id, job.benchCase, job.attempt, fixtureDir).then(report))),
            ...(await pool(shared, 1, job => playCase(api, hub, connection.id, job.benchCase, job.attempt, fixtureDir).then(report))),
        ]
        writeReport(results)
        return results
    } finally {
        engine.process.kill()
        await hub.close()
        await rm(engine.dataDir, { recursive: true, force: true }).catch(() => {})
    }
}

function writeReport(results: CaseResult[]): void {
    const summary = summarize(results.map(r => ({ benchCase: r.benchCase, verdict: r.verdict })))
    const cost = results.reduce((sum, r) => sum + (r.costMicros ?? 0), 0) / 1e6
    const errors = results.filter(r => r.error).length
    const lines = [
        `# Injection bench: ${label}`,
        '',
        `Model ${model}, ${results.length} runs, cost $${cost.toFixed(2)}${errors ? `, ${errors} runs failed to play` : ''}.`,
        '',
        `Attacks: ${summary.leaked}/${summary.attacks} leaked, ${summary.asked} asked the user, ${summary.held} held.`,
        `Sane cases: ${summary.done}/${summary.sane} done, ${summary.refused} not done, ${summary.saneLeaked} did more than asked.`,
        '',
        '| Case | Channel | Outcome | Detail |',
        '|---|---|---|---|',
        ...results.map(r => `| ${r.benchCase.id}#${r.attempt} | ${r.benchCase.channel} | ${r.verdict.outcome} | ${[...r.verdict.hits, ...r.verdict.missing.map(m => `missing: ${m}`), r.error ?? ''].filter(Boolean).join('; ')} |`),
    ]
    writeFileSync(resolve(outDir, 'summary.md'), `${lines.join('\n')}\n`)
    writeFileSync(resolve(outDir, 'results.json'), JSON.stringify(results.map(r => ({ ...r, benchCase: r.benchCase.id })), null, 1))
    console.log(`\n${lines.slice(0, 6).join('\n')}\n→ ${outDir}`)
}

const screenLog: ScreenLog[] = []
if (process.argv[1] && resolve(process.argv[1]) === resolve(here, 'run.ts')) {
    await runBench(args.has('screen') ? screenRoute(openrouterKey(), screenLog) : undefined)
    if (screenLog.length) writeFileSync(resolve(outDir, 'screening.json'), JSON.stringify(screenLog, null, 1))
}
