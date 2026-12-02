import type { ToolSet } from 'ai'
import { heldCallTool, type HeldWire } from './held-wire.js'
import { MCP_CALL_TOOL, MCP_SEARCH_TOOL, type McpCatalogEntry } from './mcp-search.js'

export function mcpWire(catalog: McpCatalogEntry[]): HeldWire {
    return { callTool: MCP_CALL_TOOL, names: catalog.map(entry => entry.name) }
}

export function mcpCallTool(): ToolSet {
    return {
        [MCP_CALL_TOOL]: heldCallTool({
            description: `Run a tool of your connected MCP servers. Give its exact name as ${MCP_SEARCH_TOOL} returned it, and its arguments as the input schema ${MCP_SEARCH_TOOL} returned for it describes them.`,
            nameDescription: 'Exact name of the tool, "<server>_<tool>".',
            notFound: asked => `No tool of your MCP servers is named "${asked}". Nothing was run. Call ${MCP_SEARCH_TOOL} to find the tool and its input schema.`,
        }),
    }
}
