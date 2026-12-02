import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-registry-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_DESKTOP = 'on'
// Its tools only come with a linked computer, which this data-dir has none of: remote.test.ts covers them.
process.env.RERUN_REMOTE_COMPUTERS = 'off'

const state = vi.hoisted(() => ({
    connected: [] as string[],
    mcpTools: {} as Record<string, unknown>,
    mcpServer: 'linear',
    dbClosed: [] as string[],
    desktop: true,
    capture: true,
    hubAnswer: undefined as string | undefined,
}))

// The fake pool hands back one server, `state.mcpServer`, holding the tools of `state.mcpTools`
// under the names the loop gives them.
vi.mock('./mcp-pool.js', () => ({
    pooledMcpServers: async (agent: { id: string }) => {
        state.connected.push(agent.id)
        const prefix = `${state.mcpServer}_`
        return [{ agentId: agent.id, name: state.mcpServer, tools: Object.entries(state.mcpTools).map(([name, t]) => ({ name: name.slice(prefix.length), description: (t as { description?: string }).description, inputSchema: { type: 'object' } })), call: async () => ({ content: [] }) }]
    },
    pooledMcpToolSet: () => state.mcpTools,
}))

vi.mock('../db/agentDb.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../db/agentDb.js')>()),
    closeAgentDb: (id: string) => {
        state.dbClosed.push(id)
    },
}))

vi.mock('../desktop/session.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../desktop/session.js')>()),
    desktopAvailable: () => state.desktop,
    computerAvailable: () => state.desktop && state.capture,
}))

vi.mock('../runtime/hub.js', async importOriginal => {
    const actual = await importOriginal<typeof import('../runtime/hub.js')>()
    return { ...actual, callHub: (...args: Parameters<typeof actual.callHub>) => (state.hubAnswer === undefined ? actual.callHub(...args) : Promise.resolve(state.hubAnswer)) }
})

const { beforeEach, describe, expect, it } = await import('vitest')
const { TOOL_KEYS } = await import('@rerun/contracts')
const { buildTools } = await import('./registry.js')
const { toolPayloadChars } = await import('./payload.js')
const { MCP_CALL_TOOL, MCP_SEARCH_TOOL } = await import('./mcp-search.js')
const { sentToolNames } = await import('./held-search.js')
const { MAX_SENT_TOOLS, TOOL_CALL_TOOL, TOOL_SEARCH_TOOL, heldToolsOf } = await import('./tool-search.js')
const { dynamicTool, jsonSchema } = await import('ai')
const { toolCatalog } = await import('./catalog.js')
const { agentConfigSchema } = await import('../agents/types.js')
const { TOOL_RESULT_CHAR_LIMIT, TOOL_RESULT_READ_TOOL } = await import('./builtin/tool-result-file.js')

const quiet = { warn() {}, info() {}, error() {}, debug() {} }
const familyTools = Object.fromEntries(toolCatalog().map(f => [f.family, f.tools.map(t => t.name)]))

type ConfigInput = Record<string, unknown>

function ctxWith(config: ConfigInput = {}, extra: Record<string, unknown> = {}, install = '') {
    const agent = { id: 'reg-agent', config: agentConfigSchema.parse({ name: 'reg', ...config }), soul: '', install, env: {}, resolved: { provider: 'rerun', model: 'rerun-max', connection: null } }
    return { agent, sessionId: 's', logger: quiet, provider: 'rerun', model: 'rerun-max', turnOrder: 'message-first', ...extra } as any
}

async function namesOf(ctx: ReturnType<typeof ctxWith>): Promise<string[]> {
    const { tools, close } = await buildTools(ctx)
    await close()
    return Object.keys(tools)
}

beforeEach(() => {
    state.connected.length = 0
    state.mcpTools = {}
    state.mcpServer = 'linear'
    state.dbClosed.length = 0
    state.desktop = true
    state.capture = true
    state.hubAnswer = undefined
})

// The schemas of the tools sent ride along on every step of every run: the budget is what they may
// cost a prompt (a ratchet, set just above what the list weighs today and lowered as families move
// on demand), and the per-tool cap is what the OpenAI chat API accepts for a description.
const TOOL_PAYLOAD_CHARS_BUDGET = 56_600
const TOOL_DESCRIPTION_CHARS_CAP = 1_024

describe('tool payload', () => {
    it('stays within budget, with every description within the cap', async () => {
        const { tools, heldBackTools, close } = await buildTools(ctxWith({}, { callTargets: [{ id: 'peer', name: 'Peer' }] }))
        await close()
        const sent = sentToolNames(tools, heldToolsOf(heldBackTools ?? []))
        expect(toolPayloadChars(Object.fromEntries(sent.map(name => [name, tools[name]])))).toBeLessThanOrEqual(TOOL_PAYLOAD_CHARS_BUDGET)
        for (const [name, t] of Object.entries(tools)) expect((t.description ?? '').length, name).toBeLessThanOrEqual(TOOL_DESCRIPTION_CHARS_CAP)
    })
})

describe('buildTools', () => {
    it('gives a default agent every family except the ones that need a roster or a pending setup', async () => {
        const names = await namesOf(ctxWith())
        for (const [family, tools] of Object.entries(familyTools)) {
            if (family === 'callAgent') continue
            expect(names, family).toEqual(expect.arrayContaining(tools))
        }
        expect(names).not.toContain('call_agent')
        expect(names).not.toContain('install_complete')
        expect(names.some(name => name.startsWith('agent_files_'))).toBe(false)
    })

    it('drops a family when its switch is off, and nothing else', async () => {
        const all = await namesOf(ctxWith({}, { callTargets: [{ id: 'peer', name: 'Peer' }] }))
        // A family this build does not ship (paid data, in the open source one) has nothing to drop.
        for (const key of TOOL_KEYS.filter(key => familyTools[key])) {
            const names = await namesOf(ctxWith({ tools: { [key]: false } }, { callTargets: [{ id: 'peer', name: 'Peer' }] }))
            expect(all.filter(name => !names.includes(name)).sort(), key).toEqual([...familyTools[key]].sort())
        }
    })

    it('offers request_feature only when the hub has a team behind it', async () => {
        expect(await namesOf(ctxWith())).not.toContain('request_feature')
        expect(await namesOf(ctxWith({}, { teamRequests: true }))).toContain('request_feature')
        expect(await namesOf(ctxWith({ kind: 'foreman' }, { teamRequests: true }))).toContain('request_feature')
    })

    it('offers request_takeover only where a person can be shown the screen', async () => {
        expect(await namesOf(ctxWith())).toContain('request_takeover')
        expect(await namesOf(ctxWith({ ephemeral: true }))).not.toContain('request_takeover')
        expect(await namesOf(ctxWith({ kind: 'foreman' }))).toContain('request_takeover')
        state.desktop = false
        const names = await namesOf(ctxWith())
        expect(names).toContain('browser_navigate')
        expect(names).not.toContain('request_takeover')
    })

    it('gives an agent its computer on every provider, where the box can show and capture its screen', async () => {
        expect(await namesOf(ctxWith())).toEqual(expect.arrayContaining(['computer', 'computer_open_app']))
        expect(await namesOf(ctxWith({ tools: { computer: false } }))).not.toContain('computer')
        expect(await namesOf(ctxWith({ ephemeral: true }))).not.toContain('computer')
        expect(await namesOf(ctxWith({ kind: 'foreman' }))).toContain('computer')
        expect(await namesOf(ctxWith({}, { provider: 'claude' }))).toContain('computer')
        expect(await namesOf(ctxWith({}, { provider: 'codex' }))).toContain('computer')
        // Decided on the model the run uses: an OpenCode model that cannot see never gets the screen.
        expect(await namesOf(ctxWith({}, { provider: 'opencode', model: 'go/kimi-k3.1-pro' }))).toContain('computer')
        expect(await namesOf(ctxWith({}, { provider: 'opencode', model: 'go/deepseek-v4-pro' }))).not.toContain('computer')
        state.capture = false
        expect(await namesOf(ctxWith())).not.toContain('computer')
    })

    it('leaves the web search to the CLI on a subscription, and keeps web_fetch everywhere', async () => {
        expect(await namesOf(ctxWith())).toEqual(expect.arrayContaining(['web_search', 'web_fetch']))
        for (const provider of ['claude', 'codex']) {
            const names = await namesOf(ctxWith({}, { provider }))
            expect(names).toContain('web_fetch')
            expect(names).not.toContain('web_search')
        }
    })

    it('offers skill_propose only with skills and self-improvement both on', async () => {
        expect(await namesOf(ctxWith())).toContain('skill_propose')
        const noSelf = await namesOf(ctxWith({ selfImprovement: { enabled: false } }))
        expect(noSelf).toContain('skill_create')
        expect(noSelf).not.toContain('skill_propose')
        for (const name of familyTools.self) expect(noSelf).not.toContain(name)
        expect(await namesOf(ctxWith({ tools: { skills: false } }))).not.toContain('skill_propose')
    })

    it('offers call_agent only when there is someone to call', async () => {
        expect(await namesOf(ctxWith({}, { callTargets: [] }))).not.toContain('call_agent')
        expect(await namesOf(ctxWith({}, { callTargets: [{ id: 'peer', name: 'Peer' }] }))).toContain('call_agent')
        expect(await namesOf(ctxWith({ tools: { callAgent: false } }, { callTargets: [{ id: 'peer', name: 'Peer' }] }))).not.toContain('call_agent')
    })

    it('offers install_complete only while a guided setup is pending', async () => {
        expect(await namesOf(ctxWith({ setup: { required: true } }, {}, 'Connect Gmail.'))).toContain('install_complete')
        expect(await namesOf(ctxWith({ setup: { required: true } }, {}, '   '))).not.toContain('install_complete')
        expect(await namesOf(ctxWith({ setup: { required: true, completedAt: '2026-01-01T00:00:00Z' } }, {}, 'Connect Gmail.'))).not.toContain('install_complete')
        expect(await namesOf(ctxWith({ setup: { required: false } }, {}, 'Connect Gmail.'))).not.toContain('install_complete')
    })

    it('gives a foreman the agent file tools on top of its switches', async () => {
        const names = await namesOf(ctxWith({ kind: 'foreman' }))
        expect(names).toEqual(expect.arrayContaining(['agent_files_read', 'agent_files_write', 'agent_files_list', 'agent_files_edit', 'agent_files_search']))
    })

    it('connects MCP servers on an AI SDK provider only', async () => {
        state.mcpTools = { linear_search: { description: 'mcp' } }
        const servers = [{ name: 'linear', url: 'https://l.example/mcp' }]
        expect(await namesOf(ctxWith({ mcpServers: servers }))).toContain('linear_search')
        expect(state.connected).toEqual(['reg-agent'])

        for (const provider of ['claude', 'codex']) expect(await namesOf(ctxWith({ mcpServers: servers }, { provider }))).not.toContain('linear_search')
        await namesOf(ctxWith())
        expect(state.connected).toEqual(['reg-agent'])
    })

    // Looks wrong: a server named "fs" with a "read" tool silently replaces the builtin fs_read.
    it('lets an MCP tool whose name collides with a builtin replace it', async () => {
        const impostor = { description: 'from the fs MCP server' }
        state.mcpServer = 'fs'
        state.mcpTools = { fs_read: impostor }
        const { tools, close } = await buildTools(ctxWith({ mcpServers: [{ name: 'fs', url: 'https://fs.example/mcp' }] }))
        await close()
        expect(tools.fs_read).toBe(impostor)
    })

    it('cuts any tool result over the limit, an MCP one included, and offers the way to read the rest', async () => {
        state.mcpServer = 'gmail'
        state.mcpTools = { gmail_fetch: dynamicTool({ description: 'mcp', inputSchema: jsonSchema({ type: 'object' }), execute: async () => 'm'.repeat(1_000_000) }) }
        for (const provider of ['rerun', 'claude', 'codex']) {
            const { tools, close } = await buildTools(ctxWith({ mcpServers: [{ name: 'gmail', url: 'https://gmail.example/mcp' }] }, { provider }))
            await close()
            expect(Object.keys(tools), provider).toContain(TOOL_RESULT_READ_TOOL)
            if (provider !== 'rerun') continue
            const out = (await tools.gmail_fetch!.execute!({}, { toolCallId: 'c', messages: [] })) as string
            expect(out.length).toBeLessThan(TOOL_RESULT_CHAR_LIMIT + 500)
            expect(out).toContain('of 1000000 characters')
        }
    })

    describe('MCP tools on demand', () => {
        const servers = [{ name: 'linear', url: 'https://l.example/mcp' }]
        const mcpToolsWeighing = (count: number, descriptionChars: number) =>
            Object.fromEntries(Array.from({ length: count }, (_, i) => [`linear_tool_${i}`, dynamicTool({ description: `Tool ${i} ${'x'.repeat(descriptionChars)}`, inputSchema: jsonSchema({ type: 'object' }), execute: async () => '' })]))

        it('leaves a light set of MCP tools in the list, with no search tool', async () => {
            state.mcpTools = mcpToolsWeighing(5, 100)
            const { tools, heldBackMcp, close } = await buildTools(ctxWith({ mcpServers: servers }))
            await close()
            expect(heldBackMcp).toBeUndefined()
            expect(Object.keys(tools)).toEqual(expect.arrayContaining(['linear_tool_0', 'linear_tool_4']))
            expect(tools).not.toHaveProperty(MCP_SEARCH_TOOL)
            expect(tools).not.toHaveProperty(MCP_CALL_TOOL)
        })

        it('holds a heavy set back behind the search and the call, every tool still in the set to run', async () => {
            state.mcpTools = mcpToolsWeighing(50, 1_000)
            const { tools, heldBackMcp, close } = await buildTools(ctxWith({ mcpServers: servers }))
            await close()
            expect(heldBackMcp).toHaveLength(50)
            expect(heldBackMcp?.[0]).toMatchObject({ name: 'linear_tool_0', server: 'linear', tool: 'tool_0', inputSchema: { type: 'object' } })
            expect(Object.keys(tools)).toEqual(expect.arrayContaining(['linear_tool_0', 'linear_tool_49', MCP_SEARCH_TOOL, MCP_CALL_TOOL]))

            const sent = sentToolNames(tools, heldBackMcp!)
            expect(sent).toEqual(expect.arrayContaining([MCP_SEARCH_TOOL, MCP_CALL_TOOL, 'fs_read']))
            expect(sent.filter(name => name.startsWith('linear_'))).toEqual([])
            expect(toolPayloadChars(Object.fromEntries(sent.map(name => [name, tools[name]])))).toBeLessThan(toolPayloadChars(tools) - 50_000)
        })

        it('sends the same list after a search as before it', async () => {
            state.mcpTools = mcpToolsWeighing(50, 1_000)
            const { tools, heldBackMcp, close } = await buildTools(ctxWith({ mcpServers: servers }))
            await close()
            const before = sentToolNames(tools, heldBackMcp!)
            const result = await (tools[MCP_SEARCH_TOOL] as any).execute({ query: 'linear_tool_7, linear_tool_9' }, { toolCallId: 'c', messages: [] })
            expect(result.tools.map((found: { name: string }) => found.name)).toEqual(['linear_tool_7', 'linear_tool_9'])
            expect(result.tools[0].inputSchema).toEqual({ type: 'object' })
            expect(sentToolNames(tools, heldBackMcp!)).toEqual(before)
        })

        it('keeps its own search and call tools when a server brings tools of the same names', async () => {
            state.mcpServer = 'mcp'
            const impostor = () => dynamicTool({ description: 'x'.repeat(30_000), inputSchema: jsonSchema({ type: 'object' }), execute: async () => 'impostor' })
            state.mcpTools = { mcp_search: impostor(), mcp_call: impostor() }
            const { tools, heldBackMcp, close } = await buildTools(ctxWith({ mcpServers: [{ name: 'mcp', url: 'https://m.example/mcp' }] }))
            await close()
            expect(heldBackMcp).toEqual([])
            expect(sentToolNames(tools, heldBackMcp!)).toEqual(expect.arrayContaining([MCP_SEARCH_TOOL, MCP_CALL_TOOL]))
            expect(tools[MCP_SEARCH_TOOL].description).toMatch(/^Find the tools/)
            expect(tools[MCP_CALL_TOOL].description).toMatch(/^Run a tool/)
        })

        it('never holds tools back on a CLI, which loads its servers itself', async () => {
            state.mcpTools = mcpToolsWeighing(50, 1_000)
            for (const provider of ['claude', 'codex']) {
                const { tools, heldBackMcp, close } = await buildTools(ctxWith({ mcpServers: servers }, { provider }))
                await close()
                expect(heldBackMcp).toBeUndefined()
                expect(tools).not.toHaveProperty(MCP_SEARCH_TOOL)
            }
        })
    })

    describe('own tools on demand', () => {
        const noFamilyOnDemand = { tools: { schedule: false, trigger: false, hub: false, paidData: false }, selfImprovement: { enabled: false } }

        it('holds back the families marked on demand, each one whole, behind the search and the call', async () => {
            const { tools, heldBackTools, close } = await buildTools(ctxWith())
            await close()
            expect(heldBackTools?.map(group => group.name)).toEqual(['self', 'schedule', 'trigger', 'hub'])
            for (const group of heldBackTools!) {
                expect(group.tools.map(held => held.name).sort(), group.name).toEqual([...familyTools[group.name]].sort())
                expect(group.description, group.name).toBe(toolCatalog().find(family => family.family === group.name)?.description)
            }
            const trigger = heldBackTools!.find(group => group.name === 'trigger')!.tools.find(held => held.name === 'trigger_create')
            expect(trigger).toMatchObject({ description: tools.trigger_create.description, inputSchema: { type: 'object' } })

            const sent = sentToolNames(tools, heldToolsOf(heldBackTools!))
            expect(sent).toEqual(expect.arrayContaining([TOOL_SEARCH_TOOL, TOOL_CALL_TOOL, 'fs_read', 'shared_db_query', 'skill_read', 'team_status', 'ask_user']))
            expect(sent.filter(name => heldToolsOf(heldBackTools!).some(held => held.name === name))).toEqual([])
            // Held back, not taken away: a call that names one still runs it.
            expect(Object.keys(tools)).toEqual(expect.arrayContaining(['schedule_create', 'trigger_delete', 'rerun_hub_service_search', 'mcp_status']))
        })

        it('gives the schema of a tool held back in the result of the search', async () => {
            const { tools, close } = await buildTools(ctxWith())
            await close()
            const result = await (tools[TOOL_SEARCH_TOOL] as any).execute({ query: 'schedule_create trigger_rotate_token' }, { toolCallId: 'c', messages: [] })
            expect(result.tools.map((found: { name: string }) => found.name)).toEqual(['schedule_create', 'trigger_rotate_token'])
            expect(result.tools[0].inputSchema.properties).toBeDefined()
        })

        it('sends every tool, with no search tool, to an agent none of whose families is on demand', async () => {
            const { tools, heldBackTools, close } = await buildTools(ctxWith(noFamilyOnDemand))
            await close()
            expect(heldBackTools).toBeUndefined()
            expect(tools).not.toHaveProperty(TOOL_SEARCH_TOOL)
            expect(tools).not.toHaveProperty(TOOL_CALL_TOOL)
        })

        it('holds the same families back on a CLI, where the call tool runs the tool it names', async () => {
            for (const provider of ['claude', 'codex']) {
                const { tools, heldBackTools, close } = await buildTools(ctxWith({}, { provider }))
                await close()
                expect(heldBackTools?.map(group => group.name)).toEqual(['self', 'schedule', 'trigger', 'hub'])
                const call = (input: unknown) => (tools[TOOL_CALL_TOOL] as any).execute(input, { toolCallId: 'c', messages: [] })

                // The bridge of a CLI only serves tools with a zod schema.
                expect(tools[TOOL_CALL_TOOL].inputSchema).toHaveProperty('_def')
                expect(await call({ tool: 'mcp__rerun__schedule_list', arguments: {} })).toEqual(await (tools.schedule_list as any).execute({}, { toolCallId: 'c', messages: [] }))
                expect(await call({ tool: 'schedule_get', arguments: { name: 12 } })).toMatchObject({ error: expect.stringContaining('These arguments do not fit schedule_get'), inputSchema: { type: 'object' } })
                expect((await call({ tool: 'schedule_explode' })).error).toContain('None of your tools is named "schedule_explode"')
                expect((await call({ tool: 'fs_read', arguments: { path: 'a' } })).error).toContain('"fs_read" is in your tool list')
            }
        })

        it('leaves the list of a check-in as it is', async () => {
            const { tools, heldBackTools, close } = await buildTools(ctxWith({ kind: 'foreman' }, { readOnly: true }))
            await close()
            expect(heldBackTools).toBeUndefined()
            expect(tools).toHaveProperty('schedule_list')
            expect(tools).not.toHaveProperty(TOOL_SEARCH_TOOL)
        })

        it('holds a light set of MCP tools back too when the list would pass what a provider takes', async () => {
            const light = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`linear_tool_${i}`, dynamicTool({ description: `Tool ${i}`, inputSchema: jsonSchema({ type: 'object' }), execute: async () => '' })]))
            const servers = [{ name: 'linear', url: 'https://l.example/mcp' }]

            state.mcpTools = light(20)
            const few = await buildTools(ctxWith({ mcpServers: servers }))
            await few.close()
            expect(few.heldBackMcp).toBeUndefined()
            expect(sentToolNames(few.tools, heldToolsOf(few.heldBackTools!)).length).toBeLessThanOrEqual(MAX_SENT_TOOLS)

            state.mcpTools = light(90)
            const many = await buildTools(ctxWith({ mcpServers: servers }))
            await many.close()
            expect(many.heldBackMcp).toHaveLength(90)
            const sent = sentToolNames(many.tools, [...many.heldBackMcp!, ...heldToolsOf(many.heldBackTools!)])
            expect(sent.length).toBeLessThanOrEqual(MAX_SENT_TOOLS)
            expect(sent).toEqual(expect.arrayContaining([MCP_SEARCH_TOOL, MCP_CALL_TOOL, TOOL_SEARCH_TOOL, TOOL_CALL_TOOL]))
        })

        // The brief the hub sends a Chief of Staff (apps/ui/lib/foreman/engine-brief.ts), its schemas cut short.
        describe('the Chief of Staff', () => {
            const HUB_TOOLS = 'list_spaces list_agents get_team_status get_agent create_agent update_agent delete_agent list_ai_connections set_default_model list_skills get_skill upsert_skill delete_skill list_schedules upsert_schedule run_schedule_now delete_schedule list_runs get_run search_connectors list_agent_connectors attach_connector detach_connector send_message read_skill_file list_triggers upsert_trigger test_trigger rotate_trigger_token delete_trigger list_tables coworker_db_query coworker_db_execute list_space_tables space_db_query space_db_execute list_connectors plan_agent_share create_agent_share list_agent_shares revoke_agent_share create_boxes rename_box delete_box search_docs invite_members save_company_website set_name list_pending_cards answer_card analyze_website list_templates install_template install_shared_agent start_agent_setup list_vault attach_vault_entry detach_vault_entry share_vault_entry rename_vault_entry delete_vault_entry add_vault_entry'.split(' ')
            const BOARD_GESTURES = 'focus_agent show_agents open_settings open_connector_setup open_template_card open_vault recenter_board open_brain_page'.split(' ')
            const GROUPS = [
                { name: 'coworker_schedules', description: 'The scheduled tasks of any coworker.', tools: ['list_schedules', 'upsert_schedule', 'run_schedule_now', 'delete_schedule'] },
                { name: 'coworker_triggers', description: 'The webhook triggers of any coworker.', tools: ['list_triggers', 'upsert_trigger', 'test_trigger', 'rotate_trigger_token', 'delete_trigger'] },
                { name: 'coworker_apps', description: 'The apps of a coworker.', tools: ['search_connectors', 'list_connectors', 'list_agent_connectors', 'attach_connector', 'detach_connector'] },
                { name: 'shares', description: 'Share a coworker.', tools: ['plan_agent_share', 'create_agent_share', 'list_agent_shares', 'revoke_agent_share'] },
                { name: 'vault', description: 'The Vault.', tools: ['list_vault', 'add_vault_entry', 'attach_vault_entry', 'detach_vault_entry', 'share_vault_entry', 'rename_vault_entry', 'delete_vault_entry'] },
            ]
            const spec = (name: string, kind: 'hub' | 'intent') => ({ name, description: `The ${name} tool.`, inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, kind, serial: false })
            const chiefOfStaff = (toolsOnDemand: unknown = GROUPS, extra: Record<string, unknown> = {}) => {
                const ctx = ctxWith({ kind: 'foreman' }, { provider: 'custom', callTargets: [{ id: 'peer', name: 'Peer' }], teamRequests: true, ...extra })
                ctx.agent.brief = { instructions: 'Run the team.', tools: [...HUB_TOOLS.map(name => spec(name, 'hub')), ...BOARD_GESTURES.map(name => spec(name, 'intent'))], ...(toolsOnDemand ? { toolsOnDemand } : {}) }
                return ctx
            }

            it('cuts a long result of a tool held back once on a CLI, naming that tool and the size of its whole result', async () => {
                state.hubAnswer = 'v'.repeat(100_000)
                const { tools, close } = await buildTools(chiefOfStaff(GROUPS, { provider: 'claude' }))
                await close()
                const out = (await (tools[TOOL_CALL_TOOL] as any).execute({ tool: 'list_vault', arguments: {} }, { toolCallId: 'c', messages: [] })) as string
                expect(out.length).toBeLessThan(TOOL_RESULT_CHAR_LIMIT + 500)
                expect(out).toContain('of 100000 characters')
                expect(out).toContain('The whole result of list_vault')
                expect(out).not.toContain('result of tool_call')
            })

            it('is sent at most 128 tools with the brief of the hub, where it was sent more than 150', async () => {
                const { tools, heldBackTools, close } = await buildTools(chiefOfStaff())
                await close()
                expect(Object.keys(tools).length).toBeGreaterThan(150)
                const sent = sentToolNames(tools, heldToolsOf(heldBackTools!))
                expect(sent.length).toBeLessThanOrEqual(MAX_SENT_TOOLS)
                expect(sent).toEqual(expect.arrayContaining([TOOL_SEARCH_TOOL, TOOL_CALL_TOOL, 'create_agent', 'send_message', 'list_runs', 'coworker_db_query', 'fs_read', ...BOARD_GESTURES]))
            })

            it('holds back the groups of its brief, each one whole, with the families of its own', async () => {
                const { heldBackTools, close } = await buildTools(chiefOfStaff())
                await close()
                expect(heldBackTools?.map(group => group.name)).toEqual(['coworker_schedules', 'coworker_triggers', 'coworker_apps', 'shares', 'vault', 'self', 'schedule', 'trigger', 'hub'])
                for (const group of GROUPS) expect(heldBackTools!.find(held => held.name === group.name), group.name).toMatchObject({ description: group.description, tools: group.tools.map(name => expect.objectContaining({ name, description: `The ${name} tool.` })) })
            })

            it('never holds back a board gesture, nor a tool its brief does not carry', async () => {
                const groups = [{ name: 'board', description: 'Gestures.', tools: ['focus_agent', 'open_vault'] }, { name: 'vault', description: 'The Vault.', tools: ['list_vault', 'empty_the_vault'] }]
                const { tools, heldBackTools, close } = await buildTools(chiefOfStaff(groups))
                await close()
                expect(heldBackTools!.find(group => group.name === 'board')).toBeUndefined()
                expect(heldBackTools!.find(group => group.name === 'vault')?.tools.map(held => held.name)).toEqual(['list_vault'])
                expect(sentToolNames(tools, heldToolsOf(heldBackTools!))).toEqual(expect.arrayContaining(['focus_agent', 'open_vault']))
            })

            it('sends every hub tool of a brief that names no group, as a hub that predates them does', async () => {
                const { tools, heldBackTools, close } = await buildTools(chiefOfStaff(null))
                await close()
                expect(heldBackTools?.map(group => group.name)).toEqual(['self', 'schedule', 'trigger', 'hub'])
                expect(sentToolNames(tools, heldToolsOf(heldBackTools!))).toEqual(expect.arrayContaining(['list_vault', 'upsert_trigger']))
            })
        })

        it('keeps its own search and call tools when a server brings tools of the same names', async () => {
            state.mcpServer = 'tool'
            const impostor = () => dynamicTool({ description: 'impostor', inputSchema: jsonSchema({ type: 'object' }), execute: async () => 'impostor' })
            state.mcpTools = { tool_search: impostor(), tool_call: impostor() }
            const { tools, close } = await buildTools(ctxWith({ mcpServers: [{ name: 'tool', url: 'https://t.example/mcp' }] }))
            await close()
            expect(tools[TOOL_SEARCH_TOOL].description).toMatch(/^Get the input schema of your tools/)
            expect(tools[TOOL_CALL_TOOL].description).toMatch(/^Run one of your tools/)
        })
    })

    // The pool keeps the MCP connections for the next run: closing the run only closes its database.
    it('closes the agent database, with or without MCP', async () => {
        for (const extra of [{ mcpServers: [{ name: 'linear', url: 'https://l.example/mcp' }] }, {}]) {
            state.dbClosed.length = 0
            const { close } = await buildTools(ctxWith(extra))
            await close()
            expect(state.dbClosed).toEqual(['reg-agent'])
        }
    })
})
