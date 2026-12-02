import { CONNECTION_TOKEN_KEY, CUSTOM_DEFAULT_CONTEXT_WINDOW, type CustomProbeInput, type CustomProbeResult, type DiscoveredModel } from '@rerun/contracts'
import { logger } from '../lib/logger.js'
import type { LoadedConnection } from './types.js'

const FETCH_TIMEOUT_MS = 10_000
const STALE_AFTER_MS = 30 * 60_000

type Reading = { models: DiscoveredModel[]; at: number }
const readings = new Map<string, Reading>()
const attemptedAt = new Map<string, number>()
const inFlight = new Map<string, Promise<void>>()

export function trimBaseUrl(baseUrl: string): string {
    return baseUrl.trim().replace(/\/+$/, '')
}

function authHeaders(apiKey: string | undefined): Record<string, string> {
    return apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
}

function positiveNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

// The OpenAI shape is `{ data: [{ id }] }`; a few servers answer the bare array. The window comes
// under whichever name the server family uses, and most say nothing.
export function parseModelList(body: unknown): DiscoveredModel[] {
    const rows = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data : []
    const models: DiscoveredModel[] = []
    for (const row of rows) {
        const entry = row as Record<string, unknown> | null
        const id = typeof entry?.id === 'string' ? entry.id.trim() : ''
        if (!id || models.some(model => model.id === id)) continue
        const contextWindow = positiveNumber(entry?.context_length) ?? positiveNumber(entry?.max_model_len) ?? positiveNumber(entry?.context_window) ?? positiveNumber(entry?.max_context_length)
        models.push({ id, contextWindow })
    }
    return models
}

type Attempt = { status: 'ok'; models: DiscoveredModel[] } | { status: 'unreachable'; detail: string } | { status: 'unauthorized'; detail: string } | { status: 'not_listed'; detail: string }

async function listModels(baseUrl: string, apiKey: string | undefined): Promise<Attempt> {
    let response: Response
    try {
        response = await fetch(`${baseUrl}/models`, { headers: authHeaders(apiKey), redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    } catch (err) {
        return { status: 'unreachable', detail: networkDetail(err) }
    }
    if (response.status === 401 || response.status === 403) return { status: 'unauthorized', detail: `${response.status} ${await bodySnippet(response)}`.trim() }
    if (!response.ok) return { status: 'not_listed', detail: `${response.status} ${await bodySnippet(response)}`.trim() }
    const models = parseModelList(await response.json().catch(() => null))
    return models.length ? { status: 'ok', models } : { status: 'not_listed', detail: 'The server listed no model.' }
}

type ChatAttempt = { status: 'ok' } | { status: 'unreachable'; detail: string } | { status: 'unauthorized'; detail: string } | { status: 'model_refused'; detail: string }

async function askOneToken(baseUrl: string, apiKey: string | undefined, model: string): Promise<ChatAttempt> {
    let response: Response
    try {
        response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say ok.' }], max_tokens: 1 }),
            redirect: 'error',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 3),
        })
    } catch (err) {
        return { status: 'unreachable', detail: networkDetail(err) }
    }
    if (response.status === 401 || response.status === 403) return { status: 'unauthorized', detail: `${response.status} ${await bodySnippet(response)}`.trim() }
    if (!response.ok) return { status: 'model_refused', detail: `${response.status} ${await bodySnippet(response)}`.trim() }
    return { status: 'ok' }
}

async function bodySnippet(response: Response): Promise<string> {
    const text = await response.text().catch(() => '')
    return text.replace(/\s+/g, ' ').slice(0, 200)
}

function networkDetail(err: unknown): string {
    const cause = (err as { cause?: { code?: unknown } })?.cause
    if (typeof cause?.code === 'string') return cause.code
    if ((err as { name?: unknown })?.name === 'TimeoutError') return 'timed out'
    return err instanceof Error ? err.message : String(err)
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])
const NO_SUCH_HOST = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])
// A timeout only says that one port stays silent: a host that drops `http` may still serve `https`.
const SILENT_PORT = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'timed out'])

function withUrl(baseUrl: string, change: (url: URL) => void): string {
    const url = new URL(baseUrl)
    change(url)
    return trimBaseUrl(url.toString())
}

// What people type is often a little off from where the server answers, and the probe never follows
// a redirect (the hub vetted the typed host only), so the near forms of the same address are tried:
// `localhost` seen from an engine in a container is the container itself, and Docker names the
// machine around it `host.docker.internal`; a tunnel or a proxy redirects `http` to `https`, which
// the probe would call unreachable; Ollama, LM Studio and vLLM serve the OpenAI routes under `/v1`.
export function candidateBaseUrls(baseUrl: string): string[] {
    const trimmed = trimBaseUrl(baseUrl)
    const { hostname, protocol, pathname } = new URL(trimmed)
    const hosts = LOOPBACK_HOSTS.has(hostname)
        ? [trimmed, withUrl(trimmed, url => (url.hostname = 'host.docker.internal'))]
        : protocol === 'http:'
          ? [trimmed, withUrl(trimmed, url => (url.protocol = 'https:'))]
          : [trimmed]
    if (pathname.replace(/\/+$/, '').endsWith('/v1')) return hosts
    return [...hosts, ...hosts.map(candidate => `${candidate}/v1`)]
}

type Outcome = CustomProbeResult & { settled: boolean }

async function probeOne(baseUrl: string, apiKey: string | undefined, model: string | undefined): Promise<Outcome> {
    const listed = await listModels(baseUrl, apiKey)
    if (listed.status === 'unreachable') return { baseUrl, models: [], problem: 'unreachable', detail: listed.detail, settled: false }
    if (listed.status === 'unauthorized') return { baseUrl, models: [], problem: 'unauthorized', detail: listed.detail, settled: true }
    if (!model) return listed.status === 'ok' ? { baseUrl, models: listed.models, problem: null, detail: null, settled: true } : { baseUrl, models: [], problem: 'not_listed', detail: listed.detail, settled: false }

    const listedModels = listed.status === 'ok' ? listed.models : []
    const chat = await askOneToken(baseUrl, apiKey, model)
    if (chat.status === 'ok') {
        const typed = listedModels.find(entry => entry.id === model) ?? { id: model, contextWindow: null }
        return { baseUrl, models: [typed, ...listedModels.filter(entry => entry.id !== model)], problem: null, detail: null, settled: true }
    }
    if (chat.status === 'unreachable') return { baseUrl, models: [], problem: 'unreachable', detail: chat.detail, settled: true }
    // A server that listed its models was found: its refusal of the model is the answer.
    return { baseUrl, models: listedModels, problem: chat.status, detail: chat.detail, settled: listed.status === 'ok' || chat.status === 'unauthorized' }
}

// The address the connection should store is the first one that answered for real. When none does,
// what the typed address answered is said, unless it did not answer at all: an endpoint that turned
// the key away is reachable, and saying so beats calling it unreachable.
export async function probeCustomEndpoint(input: CustomProbeInput): Promise<CustomProbeResult> {
    const apiKey = input.apiKey || undefined
    const typed = trimBaseUrl(input.baseUrl)
    const dead = new Set<string>()
    let answered: CustomProbeResult | null = null
    let unreachable: CustomProbeResult | null = null
    for (const baseUrl of candidateBaseUrls(input.baseUrl)) {
        const { hostname, origin } = new URL(baseUrl)
        if (dead.has(hostname) || dead.has(origin)) continue
        const { settled, ...outcome } = await probeOne(baseUrl, apiKey, input.model)
        if (settled) return outcome
        if (outcome.problem === 'unreachable') {
            if (NO_SUCH_HOST.has(outcome.detail ?? '')) dead.add(hostname)
            else if (SILENT_PORT.has(outcome.detail ?? '')) dead.add(origin)
            unreachable ??= { ...outcome, baseUrl: typed }
        } else answered ??= outcome
    }
    return answered ?? unreachable ?? { baseUrl: typed, models: [], problem: 'unreachable', detail: null }
}

function connectionKey(connection: LoadedConnection): string | undefined {
    return connection.env[CONNECTION_TOKEN_KEY.custom] || undefined
}

// An address edited after the connection exists is asked the same as at creation, with the key the
// connection already holds, before anything is written: kept unchecked, every run would fail on it.
export async function probeConnectionBaseUrl(connection: LoadedConnection, baseUrl: string): Promise<{ probe: CustomProbeResult; model?: string; keyGiven: boolean }> {
    const apiKey = connectionKey(connection)
    const keyGiven = !!apiKey
    const probe = await probeCustomEndpoint({ baseUrl, apiKey })
    const model = connection.config.models[0] ?? connection.config.extraModels[0]
    if (probe.problem !== 'not_listed' || !model) return { probe, keyGiven }
    return { probe: await probeCustomEndpoint({ baseUrl, apiKey, model }), model, keyGiven }
}

// A connection whose endpoint stopped answering keeps its last reading: its models still run the
// moment the server is back, and a switched-off model must not vanish from the list meanwhile.
export function refreshCustomCatalog(connection: LoadedConnection): Promise<void> {
    const running = inFlight.get(connection.id)
    if (running) return running
    const baseUrl = connection.config.baseUrl
    if (connection.config.provider !== 'custom' || !baseUrl) return Promise.resolve()
    attemptedAt.set(connection.id, Date.now())
    const attempt = listModels(trimBaseUrl(baseUrl), connectionKey(connection))
        .then(listed => {
            if (listed.status === 'ok') readings.set(connection.id, { models: listed.models, at: Date.now() })
            else logger.warn({ connection: connection.id, status: listed.status, detail: listed.detail }, 'custom endpoint model list failed')
        })
        .catch(err => logger.warn({ connection: connection.id, err: String(err) }, 'custom endpoint model list failed'))
        .finally(() => inFlight.delete(connection.id))
    inFlight.set(connection.id, attempt)
    return attempt
}

export function refreshStaleCustomCatalogs(connections: LoadedConnection[]): void {
    for (const connection of connections) {
        if (connection.config.provider !== 'custom') continue
        if (Date.now() - (attemptedAt.get(connection.id) ?? 0) < STALE_AFTER_MS) continue
        void refreshCustomCatalog(connection)
    }
}

export function customDiscoveredModels(connectionId: string): DiscoveredModel[] | null {
    return readings.get(connectionId)?.models ?? null
}

// Synchronous on purpose, like the OpenCode catalog: compaction reads it mid-run. The endpoint's
// own figure first, then what the owner typed, then a default so compaction always has a threshold.
export function customContextWindow(connection: LoadedConnection | null | undefined, model: string): number {
    const listed = connection ? readings.get(connection.id)?.models.find(entry => entry.id === model)?.contextWindow : null
    return listed ?? connection?.config.contextWindow ?? CUSTOM_DEFAULT_CONTEXT_WINDOW
}

export function forgetCustomCatalog(connectionId: string): void {
    readings.delete(connectionId)
    attemptedAt.delete(connectionId)
}

export function resetCustomCatalogForTests(): void {
    readings.clear()
    attemptedAt.clear()
    inFlight.clear()
}
