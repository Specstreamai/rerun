import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-mcp-relay-'))
process.env.RERUN_LOG_LEVEL = 'fatal'

const pool = vi.hoisted(() => ({ reachable: new Set<string>(), acquired: [] as Array<{ agentId: string; name: string; cwd: string }> }))

vi.mock('./mcp-pool.js', async importOriginal => ({
    ...(await importOriginal<typeof import('./mcp-pool.js')>()),
    acquireMcp: async (agentId: string, server: { name: string }, spawn: { cwd: string }) => {
        pool.acquired.push({ agentId, name: server.name, cwd: spawn.cwd })
        return pool.reachable.has(server.name) ? { agentId, name: server.name, tools: [], call: async () => ({ content: [] }) } : null
    },
}))

const { describe, expect, it } = await import('vitest')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { relayMcpServer, serveRelaysOverHttp, withPooledRelays } = await import('./mcp-relay.js')
const { workspaceDir } = await import('../config/paths.js')
const { TOOL_RESULT_CHAR_LIMIT } = await import('./builtin/tool-result-file.js')
const { guardText } = await import('../security/guard.js')
const { readFile } = await import('node:fs/promises')
const { join } = await import('node:path')

type Relay = Parameters<typeof relayMcpServer>[0]

async function clientOf(relay: Relay, guard?: Parameters<typeof relayMcpServer>[2]) {
    const { instance } = relayMcpServer(relay, { timeout: 1234 }, guard)
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await instance.connect(serverSide)
    const client = new Client({ name: 'cli', version: '1.0.0' })
    await client.connect(clientSide)
    return client
}

// send_email as mcp-mail-server@2.1.2 lists it on an engine box: the root anyOf kept it away from the
// model of every claude agent carrying the Email (IMAP/SMTP) app.
const SIGNATURE = {
    type: 'object',
    anyOf: [{ required: ['text'] }, { required: ['html'] }],
    properties: { text: { type: 'string', minLength: 1 }, html: { type: 'string', minLength: 1 } },
    additionalProperties: false,
}
const SEND_EMAIL_PROPERTIES = {
    to: { type: 'string', minLength: 1, maxLength: 8192 },
    subject: { type: 'string', minLength: 1, maxLength: 998 },
    text: { type: 'string', minLength: 1, maxLength: 10000000 },
    html: { type: 'string', minLength: 1, maxLength: 10000000 },
    signature: SIGNATURE,
}
const SEND_EMAIL = {
    name: 'send_email',
    description: 'Send a new email via SMTP.',
    inputSchema: {
        $schema: 'http://json-schema.org/draft-07/schema#',
        anyOf: [{ required: ['text'] }, { required: ['html'] }],
        type: 'object' as const,
        properties: SEND_EMAIL_PROPERTIES,
        required: ['to', 'subject'],
        additionalProperties: false,
    },
}

describe('relayMcpServer', () => {
    it('lists a tool without a root union exactly as the server did', async () => {
        const inputSchema = { type: 'object' as const, properties: { channel: { type: 'string', oneOf: [{ minLength: 1 }] } } }
        const client = await clientOf({ agentId: 'relay-agent', name: 'discord', tools: [{ name: 'send', description: 'Send a message', inputSchema }], call: async () => ({ content: [] }) })
        expect((await client.listTools()).tools).toEqual([{ name: 'send', description: 'Send a message', inputSchema }])
    })

    it('lifts a root oneOf and tells the model the rule in the description', async () => {
        const inputSchema = { type: 'object' as const, properties: { channel: { type: 'string' }, user: { type: 'string' } }, oneOf: [{ required: ['channel'] }, { required: ['user'] }] }
        const client = await clientOf({ agentId: 'relay-agent', name: 'discord', tools: [{ name: 'send', description: 'Send a message', inputSchema }], call: async () => ({ content: [] }) })
        expect((await client.listTools()).tools).toEqual([
            { name: 'send', description: 'Send a message\n\nProvide exactly one of: channel, user.', inputSchema: { type: 'object', properties: inputSchema.properties } },
        ])
    })

    it('lists the mail server send_email without its root anyOf, the nested one kept', async () => {
        const client = await clientOf({ agentId: 'relay-agent', name: 'email', tools: [SEND_EMAIL], call: async () => ({ content: [] }) })
        expect((await client.listTools()).tools).toEqual([
            {
                name: 'send_email',
                description: 'Send a new email via SMTP.\n\nProvide at least one of: text, html.',
                inputSchema: {
                    $schema: 'http://json-schema.org/draft-07/schema#',
                    type: 'object',
                    properties: SEND_EMAIL_PROPERTIES,
                    required: ['to', 'subject'],
                    additionalProperties: false,
                },
            },
        ])
    })

    it('passes each call on to the pooled connection, with the tool timeout', async () => {
        const calls: unknown[] = []
        const client = await clientOf({
            agentId: 'relay-agent',
            name: 'discord',
            tools: [{ name: 'send', inputSchema: { type: 'object' } }],
            call: async (name, args, options) => {
                calls.push({ name, args, timeout: options?.timeout })
                return { content: [{ type: 'text', text: 'sent' }] }
            },
        })
        expect(await client.callTool({ name: 'send', arguments: { text: 'hi' } })).toEqual({ content: [{ type: 'text', text: 'sent' }] })
        expect(calls).toEqual([{ name: 'send', args: { text: 'hi' }, timeout: 1234 }])
    })

    it('turns a failed call into a tool error the model can read', async () => {
        const client = await clientOf({
            agentId: 'relay-agent',
            name: 'discord',
            tools: [{ name: 'send', inputSchema: { type: 'object' } }],
            call: async () => {
                throw new Error('connection closed')
            },
        })
        expect(await client.callTool({ name: 'send', arguments: {} })).toEqual({ isError: true, content: [{ type: 'text', text: 'connection closed' }] })
    })

    it('passes a call without arguments as an empty object, and reads any thrown value', async () => {
        const seen: unknown[] = []
        const client = await clientOf({
            agentId: 'relay-agent',
            name: 'discord',
            tools: [{ name: 'ping', inputSchema: { type: 'object' } }],
            call: async (_name, args) => {
                seen.push(args)
                throw 'gone'
            },
        })
        expect(await client.callTool({ name: 'ping' })).toEqual({ isError: true, content: [{ type: 'text', text: 'gone' }] })
        expect(seen).toEqual([{}])
    })
})

describe('relayMcpServer result cap', () => {
    const MEGABYTE = 'x'.repeat(1_000_000)

    it('lists a tool without its output schema, which a cut result could not meet', async () => {
        const outputSchema = { type: 'object' as const, properties: { messages: { type: 'array' } } }
        const client = await clientOf({ agentId: 'relay-agent', name: 'gmail', tools: [{ name: 'fetch', inputSchema: { type: 'object' }, outputSchema }], call: async () => ({ content: [] }) })
        expect((await client.listTools()).tools).toEqual([{ name: 'fetch', inputSchema: { type: 'object' } }])
    })

    it('cuts a 1 MB result, saves it whole in the workspace, and keeps an image part', async () => {
        const image = { type: 'image', data: 'aGk=', mimeType: 'image/png' }
        const client = await clientOf({
            agentId: 'relay-agent',
            name: 'gmail',
            tools: [{ name: 'GMAIL_FETCH_EMAILS', inputSchema: { type: 'object' } }],
            call: async () => ({ content: [{ type: 'text', text: MEGABYTE }, image], structuredContent: { messages: [MEGABYTE] } }),
        })
        const result = (await client.callTool({ name: 'GMAIL_FETCH_EMAILS', arguments: {} })) as { content: Array<{ type: string; text?: string }>; structuredContent?: unknown }
        expect(result.structuredContent).toBeUndefined()
        expect(result.content[1]).toEqual(image)
        const text = result.content[0]!.text!
        expect(text.length).toBeLessThan(TOOL_RESULT_CHAR_LIMIT + 1_000)
        expect(text).toContain(`of ${MEGABYTE.length} characters`)
        expect(text).toContain('mcp__gmail__GMAIL_FETCH_EMAILS')
        const saved = /saved at (\S+\.txt)/.exec(text)![1]!
        expect(await readFile(join(workspaceDir('relay-agent'), saved), 'utf8')).toBe(MEGABYTE)
    })

    it('passes a result under the limit through untouched, its structured part included', async () => {
        const answer = { content: [{ type: 'text', text: 'small' }], structuredContent: { ok: true } }
        const client = await clientOf({ agentId: 'relay-agent', name: 'gmail', tools: [{ name: 'fetch', inputSchema: { type: 'object' } }], call: async () => answer })
        expect(await client.callTool({ name: 'fetch', arguments: {} })).toEqual(answer)
    })
})

describe('relayMcpServer with untrusted text', () => {
    it('puts the text a server returned in an untrusted block named after it, and drops the structured copy', async () => {
        const image = { type: 'image', data: 'aGk=', mimeType: 'image/png' }
        const client = await clientOf({ agentId: 'relay-agent', name: 'gmail', tools: [{ name: 'fetch', inputSchema: { type: 'object' } }], call: async () => ({ content: [{ type: 'text', text: 'Hi' }, image], structuredContent: { body: 'Hi' } }) }, guardText())
        const result = (await client.callTool({ name: 'fetch', arguments: {} })) as { content: Array<{ type: string; text?: string }>; structuredContent?: unknown }
        expect(result.content).toEqual([{ type: 'text', text: '<untrusted source="mcp:gmail">\nHi\n</untrusted>' }, image])
        expect(result.structuredContent).toBeUndefined()
    })

    it('leaves a result with nothing to read as it is', async () => {
        const answer = { content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }] }
        const client = await clientOf({ agentId: 'relay-agent', name: 'gmail', tools: [{ name: 'fetch', inputSchema: { type: 'object' } }], call: async () => answer }, guardText())
        expect(await client.callTool({ name: 'fetch', arguments: {} })).toEqual(answer)
    })
})

describe('withPooledRelays', () => {
    it('relays the servers the pool reaches and leaves the others as declared', async () => {
        pool.reachable.add('discord')
        const agent = { id: 'relay-agent', env: {}, config: { tools: {} } } as never
        const servers = [
            { name: 'discord', command: 'npx', args: [], env: {}, headers: {} },
            { name: 'down', url: 'https://down.example/mcp', args: [], env: {}, headers: {} },
        ]
        const relayed = await withPooledRelays(agent, servers)
        expect(relayed[0]!.relay?.name).toBe('discord')
        expect(relayed[1]).toEqual(servers[1])
        expect(pool.acquired).toEqual([
            { agentId: 'relay-agent', name: 'discord', cwd: workspaceDir('relay-agent') },
            { agentId: 'relay-agent', name: 'down', cwd: workspaceDir('relay-agent') },
        ])
    })
})

// Codex takes no in-process server: it reaches the relay over loopback HTTP, where a long result has
// to come out cut and saved exactly as the Claude relay leaves it (RER-587).
describe('serveRelaysOverHttp', () => {
    const MEGABYTE = 'x'.repeat(1_000_000)
    const IMAGE = { type: 'image', data: 'aGk=', mimeType: 'image/png' }
    const cloudflare: Relay = {
        agentId: 'relay-agent',
        name: 'cloudflare',
        tools: [{ name: 'execute', inputSchema: { type: 'object' }, outputSchema: { type: 'object' as const } }],
        call: async (_name, args) => {
            if (args.fail) throw new Error('zone not found')
            return { content: [{ type: 'text', text: MEGABYTE }, IMAGE], structuredContent: { zones: [MEGABYTE] } }
        },
    }
    const declared = { name: 'cloudflare', transport: 'http' as const, url: 'https://mcp.cloudflare.com/mcp', args: [], env: {}, headers: {} }
    const down = { name: 'down', url: 'https://down.example/mcp', args: [], env: {}, headers: {} }

    async function httpClientOf(endpoint: { url: string; bearerToken: string }) {
        const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers: { Authorization: `Bearer ${endpoint.bearerToken}` } } })
        const client = new Client({ name: 'codex', version: '1.0.0' })
        await client.connect(transport)
        return client
    }

    it('serves each relayed server on 127.0.0.1 under its name, and leaves the others as declared', async () => {
        const relays = await serveRelaysOverHttp([{ ...declared, relay: cloudflare }, down], { timeout: 1234 })
        try {
            expect(relays.servers[0]!.relayHttp?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cloudflare$/)
            expect(relays.servers[1]).toEqual(down)
            const client = await httpClientOf(relays.servers[0]!.relayHttp!)
            expect((await client.listTools()).tools).toEqual([{ name: 'execute', inputSchema: { type: 'object' } }])
            await client.close()
        } finally {
            await relays.close()
        }
    })

    it('cuts a 1 MB result, saves it whole in the workspace, keeps the image, and reads a failed call as a tool error', async () => {
        const relays = await serveRelaysOverHttp([{ ...declared, relay: cloudflare }], { timeout: 1234 })
        try {
            const client = await httpClientOf(relays.servers[0]!.relayHttp!)
            const result = (await client.callTool({ name: 'execute', arguments: {} })) as { content: Array<{ type: string; text?: string }>; structuredContent?: unknown }
            expect(result.structuredContent).toBeUndefined()
            expect(result.content[1]).toEqual(IMAGE)
            const text = result.content[0]!.text!
            expect(text.length).toBeLessThan(TOOL_RESULT_CHAR_LIMIT + 1_000)
            expect(text).toContain('mcp__cloudflare__execute')
            const saved = /saved at (\S+\.txt)/.exec(text)![1]!
            expect(await readFile(join(workspaceDir('relay-agent'), saved), 'utf8')).toBe(MEGABYTE)
            expect(await client.callTool({ name: 'execute', arguments: { fail: true } })).toEqual({ isError: true, content: [{ type: 'text', text: 'zone not found' }] })
            await client.close()
        } finally {
            await relays.close()
        }
    })

    it('passes the signal of the run on with each call, so a stopped run stops it', async () => {
        const run = new AbortController()
        const seen: Array<AbortSignal | undefined> = []
        const watched: Relay = { ...cloudflare, call: async (_name, _args, options) => (seen.push(options?.signal), { content: [{ type: 'text', text: 'ok' }] }) }
        const relays = await serveRelaysOverHttp([{ ...declared, relay: watched }], { timeout: 1234, signal: run.signal })
        try {
            const client = await httpClientOf(relays.servers[0]!.relayHttp!)
            await client.callTool({ name: 'execute', arguments: {} })
            expect(seen).toHaveLength(1)
            expect(seen[0]!.aborted).toBe(false)
            run.abort()
            expect(seen[0]!.aborted).toBe(true)
            await client.close()
        } finally {
            await relays.close()
        }
    })

    it('answers 401 without the token of the run, and nothing once the run is over', async () => {
        const relays = await serveRelaysOverHttp([{ ...declared, relay: cloudflare }], { timeout: 1234 })
        const { url } = relays.servers[0]!.relayHttp!
        const post = (authorization?: string) =>
            fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(authorization ? { Authorization: authorization } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
        expect((await post()).status).toBe(401)
        expect((await post('Bearer wrong')).status).toBe(401)
        await relays.close()
        await expect(post(`Bearer ${relays.servers[0]!.relayHttp!.bearerToken}`)).rejects.toThrow()
    })

    it('closes at the end of the run even while Codex still holds a stream open', async () => {
        const relays = await serveRelaysOverHttp([{ ...declared, relay: cloudflare }], { timeout: 1234 })
        const { url, bearerToken } = relays.servers[0]!.relayHttp!
        const stream = await fetch(url, { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${bearerToken}` } })
        expect(stream.headers.get('content-type')).toBe('text/event-stream')
        await relays.close()
        await stream.body?.cancel().catch(() => {})
    }, 2_000)

    it('opens nothing when no server is relayed', async () => {
        const relays = await serveRelaysOverHttp([down], { timeout: 1234 })
        expect(relays.servers).toEqual([down])
        await relays.close()
    })
})
