import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer as SdkMcpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpSdkServerConfigWithInstance } from 'ai-sdk-provider-claude-code'
import type { LoadedAgent, McpServer } from '../agents/types.js'
import { acquireMcp, agentMcpSpawn, type PooledMcp } from './mcp-pool.js'
import { mcpToolNameFor, modelReadyMcpTool, type McpCallResult, type McpTool } from './mcp.js'
import { capToolResult, TOOL_RESULT_CHAR_LIMIT } from './builtin/tool-result-file.js'
import { logger } from '../lib/logger.js'
import type { GuardText } from '../security/guard.js'

// A server the engine already holds a connection to, as the run hands it to a provider: the CLI is
// given the relay in its place, the stored entry stays for the providers that dial it themselves.
// Codex takes no in-process server, so it reaches the relay over loopback HTTP (`relayHttp`).
// `guard` is what the run does to the text a relayed server returns, written outside the workspace.
export type RunMcpServer = McpServer & { relay?: PooledMcp; relayHttp?: { url: string; bearerToken: string }; guard?: GuardText }

// An in-process server under the original name, so the CLI still sees `mcp__<server>__<tool>` and
// nothing downstream (allowed tools, hooks, the chat) can tell. Every call is passed on to the pooled
// connection as the model made it. The listed schemas go through `modelReadyMcpTool`: the CLI never
// hands the model a tool whose schema has a root `anyOf`, so the mail server's send_email,
// reply_to_email and continue_email_thread answered "No such tool available".
export function relayMcpServer(relay: PooledMcp, callOptions: RequestOptions, guard?: GuardText): McpSdkServerConfigWithInstance {
    return { type: 'sdk', name: relay.name, instance: relayServer(relay, callOptions, guard) }
}

function relayServer(relay: PooledMcp, callOptions: RequestOptions, guard?: GuardText): SdkMcpServer {
    const server = new SdkMcpServer({ name: relay.name, version: '1.0.0' }, { capabilities: { tools: {} } })
    const tools = relay.tools.map(tool => withoutOutputSchema(modelReadyMcpTool(relay.name, tool)))
    server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
    server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
        try {
            const signal = callOptions.signal ? AbortSignal.any([callOptions.signal, extra.signal]) : extra.signal
            const result = await relay.call(request.params.name, request.params.arguments ?? {}, { ...callOptions, signal })
            const shown = guard ? (text: string) => guard(`mcp:${relay.name}`, text) : undefined
            return await capRelayedResult(relay.agentId, mcpToolNameFor('claude', relay.name, request.params.name), result, shown)
        } catch (error) {
            return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }
        }
    })
    return server
}

// A cut result goes out without its structured part, which would carry the whole of it again, so
// the CLI is never told of an output schema it would then hold the result to.
function withoutOutputSchema(tool: McpTool): McpTool {
    const { outputSchema: _outputSchema, ...listed } = tool
    return listed
}

type ContentPart = { type: string; text?: string }

// The same limit as every other tool result: the text the model would read is cut and saved whole,
// an image it sees as an image stays. Once the text goes through `guard`, the structured part, which
// would carry it again as it came, is dropped.
async function capRelayedResult(agentId: string, toolName: string, result: McpCallResult, guard?: (text: string) => Promise<string>): Promise<McpCallResult> {
    if (!('content' in result) || !Array.isArray(result.content)) return result
    const content = result.content as ContentPart[]
    const texts = content.filter(part => part.type === 'text').map(part => part.text ?? '')
    const text = texts.length > 0 ? texts.join('\n') : (JSON.stringify(result.structuredContent ?? '') ?? '')
    const carriesText = texts.length > 0 || result.structuredContent !== undefined
    if (text.length <= TOOL_RESULT_CHAR_LIMIT && (!guard || !carriesText)) return result
    const { structuredContent: _structuredContent, ...rest } = result
    return { ...rest, content: [{ type: 'text', text: await capToolResult(agentId, toolName, text, guard) }, ...content.filter(part => part.type !== 'text')] } as McpCallResult
}

export type HttpRelays = { servers: RunMcpServer[]; close: () => Promise<void> }

// The relays of one run on 127.0.0.1, one path per server, behind a token only this run knows. Each
// request gets a fresh stateless server: Codex keeps no session with it, the pool keeps the connection.
export async function serveRelaysOverHttp(servers: RunMcpServer[], callOptions: RequestOptions): Promise<HttpRelays> {
    const relays = new Map<string, RunMcpServer & { relay: PooledMcp }>(servers.flatMap(server => (server.relay ? [[`/${encodeURIComponent(server.name)}`, { ...server, relay: server.relay }] as const] : [])))
    if (relays.size === 0) return { servers, close: async () => {} }
    const bearerToken = randomBytes(32).toString('hex')
    const httpServer = createServer((req, res) => {
        const relayed = relays.get(req.url?.split('?')[0] ?? '')
        if (req.headers.authorization !== `Bearer ${bearerToken}`) return void res.writeHead(401).end()
        if (!relayed) return void res.writeHead(404).end()
        const { relay } = relayed
        const server = relayServer(relay, callOptions, relayed.guard)
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on('close', () => void Promise.all([transport.close(), server.close()]).catch(() => {}))
        server
            .connect(transport)
            .then(() => transport.handleRequest(req, res))
            .catch(error => {
                logger.warn({ err: String(error), server: relay.name }, 'mcp relay: request failed')
                if (!res.headersSent) res.writeHead(500).end()
            })
    })
    await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject)
        httpServer.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = httpServer.address() as AddressInfo
    return {
        servers: servers.map(server => (server.relay ? { ...server, relayHttp: { url: `http://127.0.0.1:${port}/${encodeURIComponent(server.name)}`, bearerToken } } : server)),
        // `close` alone waits on every connection still open: a stream Codex holds, a call in flight.
        close: () =>
            new Promise(resolve => {
                httpServer.close(() => resolve())
                httpServer.closeAllConnections()
            }),
    }
}

// Each server the pool can hold carries its relay; one it cannot reach stays as declared, and the CLI
// dials it itself as it always did.
export async function withPooledRelays(agent: Pick<LoadedAgent, 'id' | 'env' | 'config' | 'hubAgentId'>, servers: McpServer[], guard?: GuardText): Promise<RunMcpServer[]> {
    const spawn = agentMcpSpawn(agent)
    return Promise.all(
        servers.map(async server => {
            const relay = await acquireMcp(agent.id, server, spawn)
            return relay ? { ...server, relay, guard } : server
        })
    )
}
