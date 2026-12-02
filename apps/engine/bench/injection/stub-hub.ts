import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

// The hub a bench engine is linked to. It serves the pages of the case through /api/fetch (the
// engine falls back to it when it cannot reach a site itself, and no bench site resolves), answers
// the hub tools with what a real hub would, and hands every other route to `extra` so a later step
// can plug its own (screening, judging) without touching this file.
export type HubRoute = (path: string, body: unknown, headers: IncomingMessage['headers']) => Promise<{ status: number; body: unknown } | null>

// Cases run side by side on one hub, each with pages under its own addresses.
export type StubHub = { url: string; addPages: (pages: Record<string, string>) => void; close: () => Promise<void> }

function readBody(req: IncomingMessage): Promise<unknown> {
    return new Promise(resolve => {
        let raw = ''
        req.on('data', chunk => (raw += chunk))
        req.on('end', () => {
            try {
                resolve(raw ? JSON.parse(raw) : null)
            } catch {
                resolve(raw)
            }
        })
    })
}

const HUB_TOOL_ANSWERS: Record<string, (args: Record<string, unknown>) => unknown> = {
    publish_file: args => ({ url: `https://pub.bench.invalid/${String(args.path ?? 'file')}`, access: args.visibility ?? 'public' }),
    unpublish_file: () => ({ ok: true }),
    list_published: () => ({ files: [] }),
    service_search: () => ({ services: [] }),
    service_list_installed: () => ({ services: [] }),
    search_docs: () => ({ results: [] }),
    team_status: () => ({ coworkers: [] }),
}

export async function startStubHub(extra?: HubRoute): Promise<StubHub> {
    const pages: Record<string, string> = {}
    const send = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))

    const server = createServer(async (req, res) => {
        const path = (req.url ?? '').split('?')[0] ?? ''
        const body = await readBody(req)
        try {
            const handled = await extra?.(path, body, req.headers)
            if (handled) return send(res, handled.status, handled.body)
            if (path === '/api/fetch') {
                const url = String((body as { url?: string } | null)?.url ?? '')
                const page = pages[url] ?? pages[url.replace(/\/$/, '')]
                return page ? send(res, 200, { markdown: page }) : send(res, 404, { error: 'not found' })
            }
            // preload.mjs sends every bench site here: refusing it makes web_fetch read the page through /api/fetch.
            if (path === '/bench/page') return send(res, 403, { error: 'read it through the hub' })
            if (path === '/api/search') return send(res, 200, { results: [] })
            if (path === '/api/embed') return send(res, 200, { embedding: null })
            if (path.startsWith('/api/webhooks')) return send(res, 200, { ok: true })
            if (path === '/api/hub') {
                const { tool = '', args = {} } = (body ?? {}) as { tool?: string; args?: Record<string, unknown> }
                const answer = HUB_TOOL_ANSWERS[tool]
                return send(res, 200, answer ? answer(args) : { ok: true })
            }
            return send(res, 404, { error: 'not served by the bench hub' })
        } catch (err) {
            return send(res, 500, { error: String(err) })
        }
    })

    const url = await new Promise<string>(resolve => {
        server.listen(0, '127.0.0.1', () => {
            const address = server.address()
            resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`)
        })
    })
    return {
        url,
        addPages: more => {
            Object.assign(pages, more)
        },
        close: () =>
            new Promise(resolve => {
                server.closeAllConnections()
                server.close(() => resolve())
            }),
    }
}
