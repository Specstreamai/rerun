import { HITL_TOOL_NAMES, hitlInputIsUsable, hitlKindOf, stripBridgePrefix } from '@rerun/contracts'
import type { ChatStatus, UIMessage } from 'ai'

// The requests the engine foreman can stop on: every one a coworker can, each answered by a user
// message rather than a tool result.
export type EngineHitlToolName = keyof typeof HITL_TOOL_NAMES

const ENGINE_HITL_TOOLS = new Set<string>(Object.keys(HITL_TOOL_NAMES))

/** `output` is what the engine added to the card it delivered (the computer card reads its rule from it). */
export type PendingWidget = { toolName: EngineHitlToolName; toolCallId: string; input: unknown; output?: unknown }

// An engine question is drawn after the last message, the way an agent's chat draws its own.
export function isEngineHitl(toolName: string): toolName is EngineHitlToolName {
    return ENGINE_HITL_TOOLS.has(toolName)
}

// A pending question is the only thing left to answer, so the composer steps aside for it. One
// exception, a request drafted for the team: someone already stuck is not left with one button
// between them and the chat.
export function keepsComposer(pending: PendingWidget): boolean {
    return pending.toolName === 'request_feature'
}

type ToolPart = { type: string; toolCallId?: string; toolName?: string; state?: string; input?: unknown; rawInput?: unknown; output?: unknown }

/**
 * The engine foreman's question, read the way the agent chat reads its pending HITL call: the last
 * message is the assistant's and its last HITL call is still unanswered, since the answer is the
 * user message that would follow it. Claude reaches the call through the bridged MCP server, so its
 * name comes back namespaced.
 */
export function findPendingEngineHitl(messages: UIMessage[], status: ChatStatus): PendingWidget | null {
    if (status === 'streaming' || status === 'submitted') return null
    const last = messages[messages.length - 1]
    if (!last || last.role !== 'assistant') return null

    for (let index = last.parts.length - 1; index >= 0; index--) {
        const part = last.parts[index] as ToolPart
        const rawName = part.type === 'dynamic-tool' ? part.toolName : part.type.startsWith('tool-') ? part.type.slice('tool-'.length) : null
        if (!rawName || !part.toolCallId) continue
        const kind = hitlKindOf(rawName)
        if (!kind) continue
        const input = (part.input ?? part.rawInput ?? {}) as Record<string, unknown>
        if (!hitlInputIsUsable(kind, input)) return null
        return { toolName: stripBridgePrefix(rawName) as EngineHitlToolName, toolCallId: part.toolCallId, input, output: part.output }
    }
    return null
}
