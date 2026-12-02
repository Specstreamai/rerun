import type { ToolSet } from 'ai'
import { filesystemTools } from './builtin/filesystem.js'
import { sharedTools } from './builtin/shared.js'
import { shellTools } from './builtin/shell.js'
import { webTools } from './builtin/web.js'
import { memoryTools } from './builtin/memory.js'
import { dbTools } from './builtin/db.js'
import { sharedDbTools } from './builtin/shared-db.js'
import { brainTools, foremanBrainTools } from './builtin/brain.js'
import { skillTools } from './builtin/skills.js'
import { skillProposeTool } from './builtin/skill-propose.js'
import { selfTools } from './builtin/self.js'
import { scheduleTools } from './builtin/schedule.js'
import { triggerTools } from './builtin/trigger.js'
import { delegateTools } from './builtin/delegate.js'
import { callAgentTools } from './builtin/call-agent.js'
import { teamTools } from './builtin/team.js'
import { aiStatusTools } from './builtin/ai-status.js'
import { browserTools } from './builtin/browser.js'
import { visionTools } from './builtin/vision.js'
import { computerTools, runOffersComputer } from './builtin/computer.js'
import { notifyTools } from './builtin/notify.js'
import { foremanHubTools, hubTools } from './builtin/hub.js'
import { paidDataTools } from './builtin/paid-data.js'
import { paidDataOffered } from '../paid-data/price.js'
import { cardTools } from './builtin/cards.js'
import { askUserTool, isHitlToolName, offersTakeover, requestApprovalTool, requestFeatureTool, requestSecretTool, requestTakeoverTool, suggestServiceTool } from './builtin/hitl.js'
import { installTools } from './builtin/install.js'
import { foremanToolGroups, foremanTools } from './builtin/foreman.js'
import { memberInstructionsTools } from './builtin/member-instructions.js'
import { reportToMemberTool } from './builtin/checkin.js'
import { agentFilesTools } from './builtin/agent-files.js'
import { hasPendingSetup } from '../agents/setup.js'
import { pooledMcpServers, pooledMcpToolSet } from './mcp-pool.js'
import { capToolSet, toolResultReadTool } from './builtin/tool-result-file.js'
import { mcpToolNameFor } from './mcp.js'
import { guardText, type UntrustedGuard } from '../security/guard.js'
import { untrustedSourceOf } from '../security/tool-sources.js'
import { MCP_CALL_TOOL, MCP_SEARCH_TOOL, mcpSearchTool, mcpToolCatalog, mcpToolsAreDeferred, type McpCatalogEntry } from './mcp-search.js'
import { mcpCallTool } from './mcp-wire.js'
import { MAX_SENT_TOOLS, TOOL_CALL_TOOL, TOOL_SEARCH_TOOL, bridgedToolCallTool, checkingItsArguments, heldGroup, heldToolsOf, toolCallTool, toolSearchTool, type HeldGroup } from './tool-search.js'
import { onDemandFamilyNote, type CapabilityKey } from './catalog.js'
import { productText } from '../brand/brand.js'
import { CLI_PROVIDERS } from '../agents/providers.js'
import { closeAgentDb } from '../db/agentDb.js'
import type { RunContext } from '../runtime/context.js'
import { agentMcpServers } from '../vault/runtime.js'
import { remoteComputerTools } from './builtin/remote.js'
import { remoteComputersEnabled } from '../config/env.js'
import { readComputers } from '../remote/store.js'

// The engine's own search and call tools: a server's tool of one of these names is not one the model
// reaches through them.
const ROUTING_TOOL_NAMES: ReadonlySet<string> = new Set([MCP_SEARCH_TOOL, MCP_CALL_TOOL, TOOL_SEARCH_TOOL, TOOL_CALL_TOOL])

// What a check-in of the Chief of Staff may call: it reads the workspace and suggests, nothing more.
// A list of names rather than of families, so a tool added to a family later is refused until it is
// named here. Shell, sub-coworkers, calls to coworkers, the browser and the computers, the cards that
// ask someone, every write and the MCP servers stay out, and so do the team, the credit and the
// catalog: a check-in reads them through the hub tools of its brief.
export const CHECKIN_TOOL_NAMES: ReadonlySet<string> = new Set([
    'fs_read',
    'fs_list',
    'fs_search',
    'shared_read',
    'shared_list',
    'shared_search',
    'agent_files_read',
    'agent_files_list',
    'agent_files_search',
    'web_search',
    'web_fetch',
    'tool_result_read',
    'memory_recall',
    'skill_list',
    'skill_read',
    'skill_read_file',
    'brain_search',
    'brain_read',
    'brain_proposals',
    'schedule_list',
    'schedule_get',
    'trigger_list',
    'trigger_get',
    'db_query',
    'db_schema',
    'shared_db_query',
    'shared_db_schema',
    'report_to_member',
])

// The hub tools of a check-in's brief are its own read-only ones, and the token it came with opens
// nothing else on the hub. No board gesture: nobody is watching.
function checkinTools(ctx: RunContext): ToolSet {
    const cfg = ctx.agent.config.tools
    const offered: ToolSet = {
        ...filesystemTools(ctx),
        ...sharedTools(ctx),
        ...agentFilesTools(),
        ...toolResultReadTool(ctx.agent.id),
        ...(cfg.web ? webTools(ctx) : {}),
        ...(cfg.memory ? memoryTools(ctx) : {}),
        ...(cfg.skills ? skillTools(ctx) : {}),
        ...(cfg.brain ? foremanBrainTools() : {}),
        ...(cfg.schedule ? scheduleTools(ctx) : {}),
        ...(cfg.trigger ? triggerTools(ctx) : {}),
        ...(cfg.db ? dbTools(ctx) : {}),
        ...(cfg.sharedDb ? sharedDbTools(ctx) : {}),
        ...reportToMemberTool(ctx),
    }
    if (CLI_PROVIDERS.has(ctx.provider)) delete offered.web_search
    const tools = Object.fromEntries(Object.entries(offered).filter(([name]) => CHECKIN_TOOL_NAMES.has(name)))
    const hubSpecs = new Set((ctx.agent.brief?.tools ?? []).filter(spec => spec.kind === 'hub').map(spec => spec.name))
    for (const [name, hubTool] of Object.entries(foremanTools(ctx))) if (hubSpecs.has(name)) tools[name] = hubTool
    return tools
}

// `heldBackMcp` lists the MCP tools the model is not sent, when the agent's set is too heavy to be,
// and `heldBackTools` its own tools of the families that are reached on demand.
export async function buildTools(ctx: RunContext): Promise<{ tools: ToolSet; heldBackMcp?: McpCatalogEntry[]; heldBackTools?: HeldGroup[]; close: () => Promise<void> }> {
    // Capped like any run: what a result leaves out is kept in its own workspace and read back from there.
    if (ctx.readOnly) return { tools: ctx.agent.config.kind === 'foreman' ? capToolSet(checkinTools(ctx), ctx.agent.id, { sourceOf: untrustedSourceOf(), guard: guardText({ caller: ctx.agent, signal: ctx.abortSignal }) }) : {}, close: async () => closeAgentDb(ctx.agent.id) }
    const cfg = ctx.agent.config.tools
    const tools: ToolSet = {}
    const bridged = CLI_PROVIDERS.has(ctx.provider)
    const onDemand = new Map<string, { description: string; names: string[] }>()
    const add = (family: CapabilityKey, built: ToolSet): void => {
        Object.assign(tools, built)
        const description = onDemandFamilyNote(family)
        if (description) onDemand.set(family, { description, names: [...(onDemand.get(family)?.names ?? []), ...Object.keys(built)] })
    }
    // Filled once the MCP servers answered: each of their tools brings text written outside the workspace.
    const mcpToolServers = new Map<string, string>()
    const untrusted: UntrustedGuard = { sourceOf: untrustedSourceOf(mcpToolServers), guard: guardText({ caller: ctx.agent, signal: ctx.abortSignal }) }
    const accountTools = ctx.agent.config.kind === 'foreman' ? foremanTools(ctx) : {}
    for (const group of foremanToolGroups(ctx, accountTools)) onDemand.set(group.name, { description: productText(group.description), names: group.tools })
    // Called by a coworker it reaches no other coworker's files: only its own, like a coworker.
    Object.assign(tools, accountTools, ctx.agent.config.kind === 'foreman' && !ctx.called ? agentFilesTools() : {})
    Object.assign(tools, memberInstructionsTools(ctx))
    if (cfg.filesystem) add('filesystem', filesystemTools(ctx))
    if (cfg.shared) add('shared', sharedTools(ctx))
    if (cfg.shell) add('shell', shellTools(ctx))
    if (cfg.web) add('web', webTools(ctx))
    // A CLI searches with its own tool, on the subscription; see CLAUDE_RUN_TOOLS.
    if (CLI_PROVIDERS.has(ctx.provider)) delete tools.web_search
    if (cfg.memory) add('memory', memoryTools(ctx))
    if (cfg.db) add('db', dbTools(ctx))
    if (cfg.sharedDb) add('sharedDb', sharedDbTools(ctx))
    // Called by a coworker, nobody of the workspace is behind the Chief of Staff: it proposes to the
    // brain as a coworker does, rather than writing it.
    if (cfg.brain) add('brain', ctx.agent.config.kind === 'foreman' && !ctx.called ? foremanBrainTools() : brainTools(ctx))
    if (cfg.skills) add('skills', skillTools(ctx))
    if (cfg.skills && ctx.agent.config.selfImprovement.enabled) add('skills', skillProposeTool(ctx))
    if (ctx.agent.config.selfImprovement.enabled) add('self', selfTools(ctx))
    if (cfg.schedule) add('schedule', scheduleTools(ctx))
    if (cfg.trigger) add('trigger', triggerTools(ctx))
    if (cfg.delegate) add('delegate', delegateTools(ctx))
    if (cfg.callAgent && ctx.callTargets?.length) add('callAgent', callAgentTools(ctx))
    if (cfg.team) add('team', teamTools(ctx))
    if (cfg.aiProviders) add('aiProviders', aiStatusTools(ctx))
    if (cfg.browser) add('browser', browserTools(ctx))
    if (offersTakeover(ctx.agent.config)) add('browser', requestTakeoverTool(ctx))
    if (cfg.vision) add('vision', visionTools(ctx))
    const computer = runOffersComputer(ctx.agent.config, ctx.provider, ctx.model, ctx.agent.resolved.connection) ? computerTools(ctx) : null
    if (computer) add('computer', computer.tools)
    // Only once a computer is linked: a coworker of a workspace without one carries none of these.
    if (cfg.remoteComputers && remoteComputersEnabled() && (await readComputers()).length > 0) add('remoteComputers', remoteComputerTools(ctx))
    if (cfg.notify) add('notify', notifyTools(ctx))
    if (cfg.hub) add('hub', ctx.agent.config.kind === 'foreman' ? foremanHubTools(ctx) : hubTools(ctx))
    if (cfg.paidData && (await paidDataOffered())) add('paidData', paidDataTools(ctx))
    if (cfg.cards) add('cards', cardTools(ctx))
    if (cfg.askUser) add('askUser', askUserTool(ctx))
    if (cfg.requestApproval) add('requestApproval', requestApprovalTool(ctx))
    if (cfg.suggestService) add('suggestService', suggestServiceTool(ctx))
    if (cfg.requestSecret) add('requestSecret', requestSecretTool(ctx))
    if (ctx.teamRequests) Object.assign(tools, requestFeatureTool(ctx))
    // Only exists while there is an installation to close, so no other agent carries a tool it
    // could never legitimately call.
    if (hasPendingSetup(ctx.agent)) Object.assign(tools, installTools(ctx))
    // Any tool's result can be cut and saved, so the way to read the rest is always there.
    Object.assign(tools, toolResultReadTool(ctx.agent.id, untrusted))
    // The hub names the foreman's account tools apart from the engine's (coworker_db_query beside
    // db_query): one sharing a name would be replaced here without a word.
    for (const name of Object.keys(accountTools)) if (tools[name] !== accountTools[name]) ctx.logger.warn({ tool: name }, 'an engine tool replaced a foreman account tool of the same name')

    const heldBackTools = [...onDemand].map(([family, { description, names }]) => heldGroup(family, description, Object.fromEntries(names.filter(name => tools[name]).map(name => [name, tools[name]!]))))
    const heldOwn = heldToolsOf(heldBackTools).length
    // A card is left as it is: with arguments it does not take it must fail, never show.
    for (const held of heldToolsOf(heldBackTools)) if (!isHitlToolName(held.name)) tools[held.name] = checkingItsArguments(held.name, tools[held.name]!)
    const ownRouting = heldOwn > 0 ? 2 : 0

    // The connections are the pool's, kept across runs: the run's close leaves them open.
    let heldBackMcp: McpCatalogEntry[] | undefined
    if (!CLI_PROVIDERS.has(ctx.provider) && agentMcpServers(ctx.agent).length > 0) {
        const servers = await pooledMcpServers(ctx.agent)
        const mcpTools = pooledMcpToolSet(servers)
        for (const server of servers) for (const t of server.tools) mcpToolServers.set(mcpToolNameFor(undefined, server.name, t.name), server.name)
        Object.assign(tools, mcpTools)
        // Too heavy to ride along on every step, or too many for the list a provider takes: the model
        // finds them with a search and runs them through one call, both always in its list.
        if (mcpToolsAreDeferred(mcpTools) || Object.keys(tools).length - heldOwn + ownRouting > MAX_SENT_TOOLS) {
            heldBackMcp = mcpToolCatalog(servers).filter(entry => !ROUTING_TOOL_NAMES.has(entry.name))
            Object.assign(tools, mcpSearchTool(heldBackMcp), mcpCallTool())
        }
    }
    // Last, so that a server's tool of the same name never takes their place.
    const heldNames = new Set(heldToolsOf(heldBackTools).map(held => held.name))
    const heldMcpNames = new Set(heldBackMcp?.map(entry => entry.name) ?? [])
    const inList = (name: string): boolean => Object.hasOwn(tools, name) && !heldNames.has(name) && !heldMcpNames.has(name)
    if (heldOwn > 0) Object.assign(tools, toolSearchTool(heldBackTools), bridged ? {} : toolCallTool(heldBackTools, inList, name => heldMcpNames.has(name)))

    const sent = Object.keys(tools).length - heldOwn - (heldBackMcp?.length ?? 0)
    if (!bridged && sent > MAX_SENT_TOOLS) ctx.logger.warn({ agent: ctx.agent.id, sent }, 'more tools sent than a chat completions provider takes')
    const capped = capToolSet(tools, ctx.agent.id, untrusted)
    // A CLI runs a tool held back through its bridge, where the call tool runs it itself: the tool it
    // runs is cut already, so the call tool is left uncut, or a long result would be cut twice and lose
    // the path of the whole one.
    if (heldOwn > 0 && bridged) Object.assign(capped, bridgedToolCallTool(name => (heldNames.has(name) ? capped[name] : undefined), inList))

    return {
        tools: capped,
        heldBackMcp,
        ...(heldOwn > 0 ? { heldBackTools } : {}),
        // The shared database is one handle for the whole process, so it is deliberately left
        // open: closing it here would break a run another agent still has in flight.
        close: async () => {
            computer?.release()
            closeAgentDb(ctx.agent.id)
        },
    }
}
