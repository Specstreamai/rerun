import { savedResultToolName, TOOL_RESULTS_DIR } from '../tools/builtin/tool-result-file.js'
import { PAGES_DIR } from '../tools/builtin/page-file.js'
import type { UntrustedSource } from './untrusted.js'

export type UntrustedSourceOf = (toolName: string, input?: unknown) => UntrustedSource | null

const WEB_TOOLS = new Set(['web_fetch', 'web_search', 'browser_navigate'])
// A tool the CLI relay names `mcp__<server>__<tool>` comes from that server.
const RELAYED_MCP = /^mcp__(.+?)__/

const pathOf = (input: unknown): string => {
    const path = (input as { path?: unknown } | null | undefined)?.path
    return typeof path === 'string' ? path.replace(/^\.\//, '') : ''
}

// Where the text a tool returns was written, when it was written outside the workspace; null for the
// workspace's own files, memory, databases and every tool of the product. `mcpServers` maps each MCP
// tool of the run to its server.
export function untrustedSourceOf(mcpServers: ReadonlyMap<string, string> = new Map()): UntrustedSourceOf {
    const sourceOf: UntrustedSourceOf = (toolName, input) => {
        if (WEB_TOOLS.has(toolName)) return 'web'
        const server = mcpServers.get(toolName) ?? toolName.match(RELAYED_MCP)?.[1]
        if (server) return `mcp:${server}`
        if (toolName !== 'fs_read') return null
        const path = pathOf(input)
        if (path.startsWith(`${PAGES_DIR}/`)) return 'web'
        // A result cut and saved is read back as what wrote it.
        const savedBy = path.startsWith(`${TOOL_RESULTS_DIR}/`) ? savedResultToolName(path.slice(TOOL_RESULTS_DIR.length + 1)) : null
        return savedBy ? sourceOf(savedBy) : null
    }
    return sourceOf
}
