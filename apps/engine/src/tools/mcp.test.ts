import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-mcp-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_LOG_LEVEL = 'fatal'
process.env.RERUN_HUB_BASE_URL = 'https://hub.example'

type FakeTransport = { kind: 'stdio' | 'sse' | 'http'; target: string; options: unknown }
type FakeTool = { name: string; description?: string; inputSchema?: unknown }
// `pages` maps a cursor ('' for the first call) to the page a paginating server answers.
type Behaviour = { connectError?: string; connectCode?: number; connectCause?: string; closeError?: string; hang?: boolean; tools?: FakeTool[]; pages?: Record<string, { tools: FakeTool[]; nextCursor?: string }> }

const mcp = vi.hoisted(() => ({
    transports: [] as FakeTransport[],
    behaviours: new Map<string, Behaviour>(),
    calls: [] as Array<{ target: string; name: string; arguments: unknown }>,
    closed: [] as string[],
}))

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
    StdioClientTransport: class {
        constructor(options: { command: string }) {
            Object.assign(this, { kind: 'stdio', target: options.command, options })
            mcp.transports.push(this as unknown as FakeTransport)
        }
    },
}))
vi.mock('@modelcontextprotocol/sdk/client/sse.js', () => ({
    SSEClientTransport: class {
        constructor(url: URL, options: unknown) {
            Object.assign(this, { kind: 'sse', target: url.href, options })
            mcp.transports.push(this as unknown as FakeTransport)
        }
    },
}))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
    StreamableHTTPClientTransport: class {
        constructor(url: URL, options: unknown) {
            Object.assign(this, { kind: 'http', target: url.href, options })
            mcp.transports.push(this as unknown as FakeTransport)
        }
    },
}))
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
    Client: class {
        target = ''
        async connect(transport: FakeTransport) {
            this.target = transport.target
            const behaviour = mcp.behaviours.get(this.target)
            if (behaviour?.hang) await new Promise(resolve => setTimeout(resolve, 50))
            if (behaviour?.connectError) throw Object.assign(new Error(behaviour.connectError), behaviour.connectCode ? { code: behaviour.connectCode } : {}, behaviour.connectCause ? { cause: { code: behaviour.connectCause } } : {})
        }
        async listTools(params?: { cursor?: string }) {
            const behaviour = mcp.behaviours.get(this.target)
            if (behaviour?.pages) return behaviour.pages[params?.cursor ?? '']!
            return { tools: behaviour?.tools ?? [] }
        }
        async request({ params }: { params: { name: string; arguments: unknown } }) {
            mcp.calls.push({ target: this.target, ...params })
            return { content: [{ type: 'text', text: `${params.name} ran` }] }
        }
        async close() {
            mcp.closed.push(this.target)
            const error = mcp.behaviours.get(this.target)?.closeError
            if (error) throw new Error(error)
        }
    },
}))

const { beforeEach, describe, expect, it } = await import('vitest')
const { probeMcp, resolveTransport } = await import('./mcp.js')
const { closeAllMcp, pooledMcpServers, pooledMcpToolSet } = await import('./mcp-pool.js')
const { workspaceDir } = await import('../config/paths.js')

type Server = Parameters<typeof resolveTransport>[0]

function server(overrides: Partial<Server>): Server {
    return { name: 'srv', args: [], env: {}, headers: {}, ...overrides }
}

function agentWith(servers: Server[], env: Record<string, string> = {}) {
    return { id: 'mcp-agent', env, config: { mcpServers: servers, tools: {} } } as any
}

const pooledMcpTools = async (agent: Parameters<typeof pooledMcpServers>[0]) => pooledMcpToolSet(await pooledMcpServers(agent))

// The pool closes asynchronously: the clients a test left open are closed before the next one counts.
beforeEach(async () => {
    closeAllMcp()
    await new Promise(resolve => setTimeout(resolve, 0))
    mcp.transports.length = 0
    mcp.behaviours.clear()
    mcp.calls.length = 0
    mcp.closed.length = 0
})

describe('resolveTransport', () => {
    it.each([
        [{ transport: 'sse', url: 'https://x.io/mcp' }, 'sse'],
        [{ transport: 'http', command: 'npx' }, 'http'],
        [{ command: 'npx', url: 'https://x.io/sse' }, 'stdio'],
        [{ url: 'https://x.io/sse' }, 'sse'],
        [{ url: 'https://x.io/sse///' }, 'sse'],
        [{ url: 'https://x.io/mcp' }, 'http'],
        [{ url: 'https://x.io/sse/extra' }, 'http'],
        [{}, 'stdio'],
    ] as const)('resolves %j to %s', (overrides, expected) => {
        expect(resolveTransport(server(overrides))).toBe(expected)
    })
})

describe('pooled MCP tools', () => {
    it('exposes each tool as <server>_<tool> and runs it through the client', async () => {
        mcp.behaviours.set('https://gh.example/mcp', {
            tools: [{ name: 'search', description: 'Search issues', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }, { name: 'ping' }],
        })
        const tools = await pooledMcpTools(agentWith([server({ name: 'gh', url: 'https://gh.example/mcp' })]))

        expect(Object.keys(tools)).toEqual(['gh_search', 'gh_ping'])
        expect(tools.gh_search.description).toBe('Search issues')
        expect(tools.gh_ping.description).toBe('ping')
        expect((tools.gh_ping.inputSchema as { jsonSchema: unknown }).jsonSchema).toEqual({ type: 'object' })

        const result = await (tools.gh_search as any).execute({ q: 'bug' }, { toolCallId: 'c', messages: [] })
        expect(result).toBe(JSON.stringify([{ type: 'text', text: 'search ran' }]))
        expect(mcp.calls).toEqual([{ target: 'https://gh.example/mcp', name: 'search', arguments: { q: 'bug' } }])
    })

    it('lifts a root oneOf out of a tool schema and tells the model the rule it carried', async () => {
        mcp.behaviours.set('https://tt.example/mcp', {
            tools: [
                {
                    name: 'scan_ad',
                    description: 'Deep-scan an ad',
                    inputSchema: { type: 'object', properties: { ad_identifier: { type: 'string' }, collation_id: { type: 'string' } }, oneOf: [{ required: ['ad_identifier'] }, { required: ['collation_id'] }] },
                },
            ],
        })
        const tools = await pooledMcpTools(agentWith([server({ name: 'tt', url: 'https://tt.example/mcp' })]))

        expect(tools.tt_scan_ad.description).toBe('Deep-scan an ad\n\nProvide exactly one of: ad_identifier, collation_id.')
        expect((tools.tt_scan_ad.inputSchema as { jsonSchema: unknown }).jsonSchema).toEqual({
            type: 'object',
            properties: { ad_identifier: { type: 'string' }, collation_id: { type: 'string' } },
        })
    })

    it('drops a server that fails to connect and one with neither command nor url, keeping the others', async () => {
        mcp.behaviours.set('https://down.example/mcp', { connectError: 'ECONNREFUSED' })
        mcp.behaviours.set('https://up.example/mcp', { tools: [{ name: 'list' }] })
        const tools = await pooledMcpTools(
            agentWith([server({ name: 'down', url: 'https://down.example/mcp' }), server({ name: 'empty' }), server({ name: 'up', url: 'https://up.example/mcp' })]),
        )
        expect(Object.keys(tools)).toEqual(['up_list'])
    })

    it('closes every pooled client and swallows a close failure', async () => {
        mcp.behaviours.set('https://a.example/mcp', { tools: [], closeError: 'already closed' })
        mcp.behaviours.set('https://b.example/mcp', { tools: [] })
        await pooledMcpTools(agentWith([server({ name: 'a', url: 'https://a.example/mcp' }), server({ name: 'b', url: 'https://b.example/mcp' })]))
        closeAllMcp()
        await vi.waitFor(() => expect(mcp.closed.sort()).toEqual(['https://a.example/mcp', 'https://b.example/mcp']))
    })

    it('returns no tools for an agent without servers', async () => {
        expect(await pooledMcpTools(agentWith([]))).toEqual({})
    })

    it('hands back the servers that answered with their tool lists, in the order the agent declares them', async () => {
        mcp.behaviours.set('https://down.example/mcp', { connectError: 'ECONNREFUSED' })
        mcp.behaviours.set('https://b.example/mcp', { tools: [{ name: 'list', description: 'List things' }] })
        mcp.behaviours.set('https://a.example/mcp', { tools: [{ name: 'ping' }, { name: 'pong' }] })
        const servers = await pooledMcpServers(
            agentWith([server({ name: 'b', url: 'https://b.example/mcp' }), server({ name: 'down', url: 'https://down.example/mcp' }), server({ name: 'a', url: 'https://a.example/mcp' })]),
        )
        expect(servers.map(pooled => [pooled.name, pooled.tools.map(tool => tool.name)])).toEqual([
            ['b', ['list']],
            ['a', ['ping', 'pong']],
        ])
    })

    it('resolves ${VAR} placeholders from the agent env before dialing', async () => {
        await pooledMcpTools(agentWith([server({ name: 'lin', url: 'https://lin.example/mcp', headers: { Authorization: 'Bearer ${LINEAR_KEY}' } })], { LINEAR_KEY: 'k1' }))
        expect(mcp.transports[0]).toMatchObject({ kind: 'http', target: 'https://lin.example/mcp', options: { requestInit: { headers: { Authorization: 'Bearer k1' } } } })
    })

    // A stdio server runs as the CLI started it: the engine's bare essentials, the agent's keys and
    // its workspace, never the engine's own secrets.
    it('builds each transport with its own options, a stdio server in the agent workspace', async () => {
        process.env.MCP_TEST_INHERITED = 'yes'
        await pooledMcpTools(
            agentWith(
                [
                    server({ name: 'local', command: 'node', args: ['srv.js'], env: { TOKEN: 't' } }),
                    server({ name: 'stream', url: 'https://s.example/sse' }),
                    server({ name: 'plain', url: 'https://p.example/mcp' }),
                    server({ name: 'forced', transport: 'sse', url: 'https://f.example/events', headers: { 'x-k': 'v' } }),
                ],
                { AGENT_KEY: 'a' },
            ),
        )
        const byTarget = Object.fromEntries(mcp.transports.map(t => [t.target, t]))
        const stdio = byTarget.node.options as { command: string; args: string[]; env: Record<string, string>; cwd: string }
        expect(stdio.args).toEqual(['srv.js'])
        expect(stdio.cwd).toBe(workspaceDir('mcp-agent'))
        expect(stdio.env).toMatchObject({ TOKEN: 't', AGENT_KEY: 'a', PATH: expect.stringContaining(process.env.PATH!), HOME: process.env.HOME, RERUN_WORKSPACE: workspaceDir('mcp-agent') })
        expect(stdio.env.MCP_TEST_INHERITED).toBeUndefined()
        expect(stdio.env).not.toHaveProperty('RERUN_API_KEY')
        expect(stdio.env).not.toHaveProperty('RERUN_DATA_DIR')
        expect(byTarget['https://s.example/sse']).toMatchObject({ kind: 'sse', options: undefined })
        expect(byTarget['https://p.example/mcp']).toMatchObject({ kind: 'http', options: undefined })
        expect(byTarget['https://f.example/events']).toMatchObject({ kind: 'sse', options: { requestInit: { headers: { 'x-k': 'v' } } } })
    })

    it('fails a server forced to a transport it has no endpoint for', async () => {
        const tools = await pooledMcpTools(agentWith([server({ name: 'odd', transport: 'http', command: 'npx' }), server({ name: 'odd2', transport: 'stdio', url: 'https://x.io/mcp' })]))
        expect(tools).toEqual({})
        expect(mcp.transports).toHaveLength(0)
    })

    // RER-80: the hub resolves x-rerun-agent to a coworker of the workspace, and a delegate exists
    // only on the engine, so under its own id every hub app (Gmail through Composio) refused it.
    it('dials a hub app as the coworker that delegated, not as the delegate', async () => {
        const gmail = server({ name: 'gmail', url: 'https://hub.example/api/mcp/composio/gmail' })
        await pooledMcpTools({ ...agentWith([gmail]), id: 'delegate-1', hubAgentId: 'boss' })
        expect(mcp.transports[0]).toMatchObject({ target: 'https://hub.example/api/mcp/composio/gmail', options: { requestInit: { headers: { 'x-rerun-agent': 'boss' } } } })
    })

    it('dials a hub app under its own id when it acts for nobody else', async () => {
        await pooledMcpTools(agentWith([server({ name: 'gmail', url: 'https://hub.example/api/mcp/composio/gmail' })]))
        expect(mcp.transports[0]).toMatchObject({ options: { requestInit: { headers: { 'x-rerun-agent': 'mcp-agent' } } } })
    })
})

const spawn = { cwd: '/agents/mcp-agent/workspace', env: { PATH: '/usr/bin', AGENT_KEY: 'a' } }

describe('probeMcp', () => {
    // A probe the agent asked for (mcp_register, mcp_status) spawns the command like a run would:
    // the engine's own environment, and its API key, stay out of it.
    it('dials a stdio server in the agent workspace with the spawn env, never the engine one', async () => {
        process.env.MCP_TEST_INHERITED = 'yes'
        await probeMcp('mcp-agent', server({ name: 'local', command: 'node', args: ['srv.js'], env: { TOKEN: 't' } }), {}, { spawn })
        const options = mcp.transports[0]!.options as { env: Record<string, string>; cwd?: string }
        expect(options.env).toEqual({ PATH: '/usr/bin', AGENT_KEY: 'a', TOKEN: 't' })
        expect(options.cwd).toBe('/agents/mcp-agent/workspace')
    })

    it('lists the tool names and closes the client even when close fails', async () => {
        mcp.behaviours.set('https://ok.example/mcp', { tools: [{ name: 'a' }, { name: 'b' }], closeError: 'boom' })
        expect(await probeMcp('mcp-agent', server({ name: 'ok', url: 'https://ok.example/mcp' }), {}, { spawn })).toEqual({ ok: true, transport: 'http', toolNames: ['a', 'b'] })
        expect(mcp.closed).toEqual(['https://ok.example/mcp'])
    })

    it('reads every page of a server that splits its tool list', async () => {
        mcp.behaviours.set('https://paged.example/mcp', {
            pages: {
                '': { tools: [{ name: 'agents_list' }], nextCursor: 'p2' },
                p2: { tools: [{ name: 'account_get_usage' }], nextCursor: 'p3' },
                p3: { tools: [{ name: 'creative_generate_speech' }, { name: 'creative_list_voices' }] },
            },
        })
        expect((await probeMcp('mcp-agent', server({ name: 'paged', url: 'https://paged.example/mcp' }), {}, { spawn })).toolNames).toEqual(['agents_list', 'account_get_usage', 'creative_generate_speech', 'creative_list_voices'])
    })

    it('stops reading when a server hands back a cursor it already gave', async () => {
        mcp.behaviours.set('https://looping.example/mcp', {
            pages: {
                '': { tools: [{ name: 'a' }], nextCursor: 'again' },
                again: { tools: [{ name: 'b' }], nextCursor: 'again' },
            },
        })
        expect((await probeMcp('mcp-agent', server({ name: 'looping', url: 'https://looping.example/mcp' }), {}, { spawn })).toolNames).toEqual(['a', 'b'])
    })

    it('reports the connection error with the transport it tried', async () => {
        mcp.behaviours.set('https://no.example/sse', { connectError: 'HTTP 401 Unauthorized' })
        expect(await probeMcp('mcp-agent', server({ name: 'no', url: 'https://no.example/sse' }), {}, { spawn })).toEqual({ ok: false, transport: 'sse', toolNames: [], error: 'HTTP 401 Unauthorized' })
    })

    it('closes the client of a server that fails during the handshake', async () => {
        mcp.behaviours.set('https://half.example/mcp', { connectError: 'HTTP 500' })
        await probeMcp('mcp-agent', server({ name: 'half', url: 'https://half.example/mcp' }), {}, { spawn })
        expect(mcp.closed).toEqual(['https://half.example/mcp'])
    })

    it('gives up on a server that does not answer within the deadline, and closes it once it does', async () => {
        mcp.behaviours.set('https://slow.example/mcp', { hang: true, tools: [{ name: 'a' }] })
        expect(await probeMcp('mcp-agent', server({ name: 'slow', url: 'https://slow.example/mcp' }), {}, { spawn, timeoutMs: 5 })).toEqual({
            ok: false,
            transport: 'http',
            toolNames: [],
            error: 'no answer within 0s',
        })
        await vi.waitFor(() => expect(mcp.closed).toEqual(['https://slow.example/mcp']))
    })

    it('names the HTTP status the SDK keeps out of its message, so a bare 401 reads as a sign-in', async () => {
        mcp.behaviours.set('https://linear.example/mcp', { connectError: 'Streamable HTTP error: Error POSTing to endpoint: ', connectCode: 401 })
        expect((await probeMcp('mcp-agent', server({ name: 'linear', url: 'https://linear.example/mcp' }), {}, { spawn })).error).toBe('Streamable HTTP error: Error POSTing to endpoint: (HTTP 401)')
    })

    it('names why fetch failed, which only its cause tells', async () => {
        mcp.behaviours.set('https://nowhere.example/mcp', { connectError: 'fetch failed', connectCause: 'ENOTFOUND' })
        expect((await probeMcp('mcp-agent', server({ name: 'nowhere', url: 'https://nowhere.example/mcp' }), {}, { spawn })).error).toBe('fetch failed (ENOTFOUND)')
    })

    it('reports a server with nothing to dial', async () => {
        expect(await probeMcp('mcp-agent', server({ name: 'bare' }), {}, { spawn })).toEqual({
            ok: false,
            transport: 'stdio',
            toolNames: [],
            error: 'server "bare" needs a command (stdio) or a url (sse/http)',
        })
    })
})
