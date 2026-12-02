import { asSchema, jsonSchema, tool, type Tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, rankTools } from './held-search.js'
import { repairNullToolInput } from '../runtime/tool-repair.js'
import { canonicalBridgeName } from './builtin/hitl.js'
import { heldCallTool, type HeldWire } from './held-wire.js'
import { MCP_CALL_TOOL, MCP_SEARCH_TOOL } from './mcp-search.js'

// The agent's own tools that few runs use are not sent to the model either: it is told which groups
// it has and the names of their tools, reads the schema of the ones it needs in the result of a
// search, and runs them through one generic call, as it does for a heavy set of MCP tools. A group is
// held back whole: a model that sees `trigger_create` in its list and not `trigger_delete` takes the
// one it sees.

export const TOOL_SEARCH_TOOL = 'tool_search'
// The one tool every own tool held back is run through, see `held-wire.ts`.
export const TOOL_CALL_TOOL = 'tool_call'
// Azure OpenAI and OpenAI's own `/chat/completions`, which a custom endpoint speaks, refuse a request
// that carries more tools.
export const MAX_SENT_TOOLS = 128

// `description` and `inputSchema` are the ones the model would get with the tool in its list.
export type HeldTool = { name: string; description: string; inputSchema: unknown }
export type HeldGroup = { name: string; description: string; tools: HeldTool[] }

export function heldGroup(name: string, description: string, tools: ToolSet): HeldGroup {
    return { name, description, tools: Object.entries(tools).map(([toolName, t]) => ({ name: toolName, description: t.description ?? '', inputSchema: asSchema(t.inputSchema).jsonSchema })) }
}

// A model that knows the name of a tool held back sometimes calls it before reading its schema. The
// tool then checks its arguments itself, and a refusal carries the schema the model did not have:
// its next call is the right one, where a bare validation error leaves it guessing field by field.
export function checkingItsArguments(name: string, held: Tool): Tool {
    const execute = held.execute
    if (!execute) return held
    const schema = asSchema(held.inputSchema)
    const validate = async (input: unknown) => (schema.validate ? await schema.validate(input) : { success: true as const, value: input })
    return {
        ...held,
        inputSchema: jsonSchema(schema.jsonSchema),
        execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
            let checked = await validate(input)
            // An optional field sent as null is the field left out, as for a tool of the list.
            const withoutNulls = checked.success ? null : repairNullToolInput(JSON.stringify(input ?? {}))
            if (withoutNulls !== null) checked = await validate(JSON.parse(withoutNulls))
            if (!checked.success) return { error: `These arguments do not fit ${name}: ${checked.error.message} Nothing was run.`, inputSchema: schema.jsonSchema }
            return execute(checked.value as never, options)
        },
    } as Tool
}

export function heldToolsOf(groups: HeldGroup[]): HeldTool[] {
    return groups.flatMap(group => group.tools)
}

export function toolWire(groups: HeldGroup[]): HeldWire {
    return { callTool: TOOL_CALL_TOOL, names: heldToolsOf(groups).map(held => held.name) }
}

function groupNamed(groups: HeldGroup[], name: string): HeldGroup | undefined {
    const wanted = name.trim().toLowerCase()
    return groups.find(group => group.name.toLowerCase() === wanted)
}

const groupsLine = (groups: HeldGroup[]): string => groups.map(group => `${group.name} (${group.tools.map(held => held.name).join(', ')})`).join('; ')

// What the system prompt says of the tools held back: without their names a model does not look for
// a tool it cannot see.
export function toolsOnDemandNote(groups: HeldGroup[]): string {
    if (groups.length === 0) return ''
    const lines = groups.map(group => `- ${group.name}: ${group.description} Tools: ${group.tools.map(held => held.name).join(', ')}.`)
    return `Some of your tools are not in your tool list, to keep it short. They work in this run exactly like the ones in the list, and an instruction that names one of them means it. To use one, call ${TOOL_SEARCH_TOOL} with its name, or several names at once, to get its input schema, then run it with ${TOOL_CALL_TOOL}. Never tell the user you cannot do what one of them does, and never use another tool in its place. A schema you already got in this conversation still holds: search again only for a tool whose schema is no longer in it.\n\n${lines.join('\n')}`
}

export function toolSearchTool(groups: HeldGroup[]): ToolSet {
    const all = heldToolsOf(groups)
    return {
        [TOOL_SEARCH_TOOL]: tool({
            description: `Get the input schema of your tools that are not in your tool list, the ones your instructions list under tools_on_demand (groups: ${groups.map(group => group.name).join(', ')}). Give exact tool names, several at once when you need several, or a few words of what you need, and you get the name, the description and the input schema of the tools found. Run one with ${TOOL_CALL_TOOL}. Give a group alone to get its tools, and nothing to list the groups and the names of their tools.`,
            inputSchema: z.object({
                query: z.string().optional().describe('Exact tool names ("trigger_create trigger_delete"), or words for the action you need ("recurring task").'),
                group: z.string().optional().describe('Name of a group, to search or list only its tools.'),
                limit: z.number().int().min(1).max(SEARCH_MAX_LIMIT).optional().describe(`How many tools to return at most, ${SEARCH_DEFAULT_LIMIT} by default.`),
            }),
            execute: async ({ query, group, limit }) => {
                const scoped = group?.trim() ? groupNamed(groups, group) : undefined
                if (group?.trim() && !scoped) return { tools: [], note: `No group is named "${group.trim()}". Your groups and their tools: ${groupsLine(groups)}.` }
                if (!query?.trim() && !scoped) {
                    return {
                        groups: groups.map(listed => ({ group: listed.name, about: listed.description, tools: listed.tools.map(held => held.name) })),
                        note: `Names only: call ${TOOL_SEARCH_TOOL} again with the names of the ones you need to get their input schema.`,
                    }
                }
                // A group asked for alone, by its field or as the query, gives its tools.
                const whole = query?.trim() ? (scoped ? undefined : groupNamed(groups, query)) : scoped
                const ranked = whole ? { matches: whole.tools, total: whole.tools.length } : rankTools(scoped?.tools ?? all, query ?? '', SEARCH_MAX_LIMIT)
                if (ranked.matches.length === 0) return { tools: [], note: `No tool matches these words. Your groups and their tools: ${groupsLine(scoped ? [scoped] : groups)}.` }
                const shown = ranked.matches.slice(0, limit ?? SEARCH_DEFAULT_LIMIT)
                // Named, so a tool the limit cut is not taken for one that does not exist.
                const cut = ranked.matches.slice(shown.length).map(match => match.name)
                return {
                    tools: shown.map(match => ({ name: match.name, description: match.description, inputSchema: match.inputSchema })),
                    total: ranked.total,
                    ...(cut.length > 0 ? { note: `Also match, not shown: ${cut.join(', ')}. Call ${TOOL_SEARCH_TOOL} with their exact names to get them.` } : {}),
                }
            },
        }),
    }
}

function notFound(asked: string, inList: (name: string) => boolean, heldMcp: (name: string) => boolean = () => false): string {
    const name = asked.trim()
    if (inList(name)) return `"${name}" is in your tool list: call it directly, not through ${TOOL_CALL_TOOL}. Nothing was run.`
    if (heldMcp(name)) return `"${name}" is a tool of your MCP servers: run it with ${MCP_CALL_TOOL}, with the input schema ${MCP_SEARCH_TOOL} gives for it. Nothing was run.`
    return `None of your tools is named "${asked}". Nothing was run. Call ${TOOL_SEARCH_TOOL} with no argument to list the tools you can run this way.`
}

const TOOL_CALL_DESCRIPTION = `Run one of your tools that is not in your tool list. Give its exact name, and its arguments as the input schema ${TOOL_SEARCH_TOOL} returned for it describes them.`
const TOOL_CALL_NAME_DESCRIPTION = 'Exact name of the tool, as your instructions list it under tools_on_demand.'

// `inList` tells a tool the model is sent from a name that is no tool at all, and `heldMcp` a tool of
// the MCP servers the run holds back, which only `mcp_call` runs.
export function toolCallTool(groups: HeldGroup[], inList: (name: string) => boolean, heldMcp: (name: string) => boolean): ToolSet {
    return { [TOOL_CALL_TOOL]: heldCallTool({ description: TOOL_CALL_DESCRIPTION, nameDescription: TOOL_CALL_NAME_DESCRIPTION, names: heldToolsOf(groups).map(held => held.name), notFound: asked => notFound(asked, inList, heldMcp) }) }
}

// A CLI runs the engine's tools through its bridge, where no middleware stands between the model and
// the tool: there the call tool runs the tool it names itself. `heldTool` gives the tool held back
// under a name, as the run holds it: checking its own arguments, but for a card. A card is checked
// here, and refused by throwing: a thrown call is stored as a refused one, never as a card pending.
export function bridgedToolCallTool(heldTool: (name: string) => Tool | undefined, inList: (name: string) => boolean): ToolSet {
    return {
        [TOOL_CALL_TOOL]: tool({
            description: TOOL_CALL_DESCRIPTION,
            inputSchema: z.object({
                tool: z.string().describe(TOOL_CALL_NAME_DESCRIPTION),
                arguments: z.record(z.string(), z.unknown()).optional().describe("The tool's arguments, following its input schema."),
            }),
            execute: async ({ tool: asked, arguments: given = {} }, options) => {
                const name = canonicalBridgeName(asked.trim())
                const held = heldTool(name)
                if (!held?.execute) return { error: notFound(asked, candidate => inList(canonicalBridgeName(candidate))) }
                const schema = asSchema(held.inputSchema)
                const checked = schema.validate ? await schema.validate(given) : { success: true as const, value: given }
                if (!checked.success) throw new Error(`These arguments do not fit ${name}: ${checked.error.message} Nothing was run.`)
                return held.execute(checked.value, options)
            },
        }),
    }
}
