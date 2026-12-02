// The shape of every human-in-the-loop tool call the engine can pause on, read back from the raw
// tool input. Lives here because the web chat and the iOS one both parse it, and because the
// strings sent back are a protocol the agent reads: two wordings would be two protocols.
import { z } from 'zod'

import { appendAttachmentsRef, attachmentDisplayName, buildAttachmentsRef, parseAttachments } from './chat-attachments.js'
import { stripBridgePrefix, toolNameOf } from './chat-tool-name.js'
import type { TakeoverResult } from './desktop.js'
import { readSpendQuote } from './paid-data.js'

export type QuestionOption = { label: string; description?: string }

export type QuestionItem = { question: string; header?: string; options: QuestionOption[]; multiple?: boolean }

export type ApprovalItem = {
    action: string
    detail?: string
}

export type ApprovalDecision = ApprovalItem & {
    decision: 'approved' | 'declined'
    note?: string
}

export type SecretRequestItem = {
    key: string
    label: string
    help?: string
    docsUrl?: string
}

// Where the Chief of Staff's form sends the values instead of its own variables: a new secret of the
// Vault, a custom MCP server whose headers they fill, or the keys of an entry already there.
export type SecretVaultTarget = {
    entryId?: string
    name?: string
    agentIds?: string[]
    sharedWithAll?: boolean
    // `prefix`: a word the header carries before the value typed, like Bearer.
    mcpServer?: { url: string; headers: { header: string; key: string; prefix?: string }[] }
}

export type ServiceSuggestionItem = { slug: string; reason?: string }

export type TakeoverRequest = { url: string; reason: string }

export type McpSignInRequest = { name: string; reason?: string }

// A spend request is the coworker asking to spend Rerun credit on paid data, priced by the hub.
export type SpendRequest = { purpose: string; soFar?: string }

export type SpendDecision = { purpose: string; decision: 'approved' | 'declined'; always?: boolean }

// The coworker asking to do something on a computer linked to the workspace (`#studio-pc`): run
// commands, reach paths outside the working folder, or use the screen. `cwd` is the folder the
// commands run in, null for the computer's working folder: the yes is for the commands there.
export type ComputerAccessRequest = { computer: string; reason: string; commands: string[]; cwd: string | null; paths: string[]; screen: boolean }

// `always` is the rule the person kept with their yes, already written to the computer's settings.
export type ComputerAccessDecision = { computer: string; decision: 'approved' | 'declined'; always?: string }

// Something Rerun cannot do yet, or a bug of Rerun itself, drafted by the coworker for the Rerun
// team. Nothing leaves before the person sends it, after editing it if they want.
export type FeatureRequestKind = 'feature' | 'bug' | 'improvement'

export const FEATURE_REQUEST_KINDS = ['feature', 'bug', 'improvement'] as const satisfies readonly FeatureRequestKind[]

// What the hub accepts once the person has edited the draft: the card's fields stop there too.
export const FEATURE_REQUEST_LIMITS = { title: 200, description: 5_000, workaround: 1_000 } as const

// What a card sends, from the web or the app. The conversation it came from is named apart: `scope`
// says whether it is a coworker's session or one of the Chief of Staff's.
export const featureRequestSendSchema = z.object({
    scope: z.enum(['agent', 'foreman']).default('agent'),
    toolCallId: z.string().min(1).max(200),
    kind: z.enum(FEATURE_REQUEST_KINDS),
    title: z.string().trim().min(1).max(FEATURE_REQUEST_LIMITS.title),
    description: z.string().trim().max(FEATURE_REQUEST_LIMITS.description),
    workaround: z.string().trim().max(FEATURE_REQUEST_LIMITS.workaround).optional(),
})

// `workaround`: what the person can already do today, when there is a way around the gap.
export type FeatureRequestDraft = { kind: FeatureRequestKind; title: string; description: string; workaround?: string }

export type HitlKind = 'question' | 'approval' | 'secret' | 'service' | 'mcp' | 'takeover' | 'spend' | 'computer' | 'feature'

export const HITL_TOOL_NAMES = {
    ask_user: 'question',
    request_approval: 'approval',
    request_secret: 'secret',
    suggest_service: 'service',
    request_mcp_sign_in: 'mcp',
    request_takeover: 'takeover',
    request_spend: 'spend',
    request_computer_access: 'computer',
    request_feature: 'feature',
} as const satisfies Record<string, HitlKind>

export function hitlKindOf(toolName: string): HitlKind | null {
    return HITL_TOOL_NAMES[stripBridgePrefix(toolName) as keyof typeof HITL_TOOL_NAMES] ?? null
}

// What the run is resumed with when the user closes a block instead of answering it. The agent
// reads these, so both surfaces have to send the very same sentence.
export const HITL_CANCELLED = {
    question: '[User dismissed the questions without answering]',
    secret: '[User declined to provide the credentials]',
    service: '[User dismissed the app setup without configuring]',
    mcp: '[User skipped signing in to the MCP server]',
    takeover: '[User declined to take over the browser]',
    feature: '[User chose not to send the request to the Rerun team]',
} as const

function coerceJsonArray(value: unknown): unknown {
    if (typeof value !== 'string') return value
    try {
        return JSON.parse(value)
    } catch {
        return value
    }
}

const HITL_INPUT_KEYS: Record<HitlKind, string[]> = {
    // The singular keys are the legacy shapes persisted before these tools took batches.
    question: ['questions', 'question'],
    approval: ['approvals', 'action'],
    secret: ['secrets'],
    service: ['services'],
    mcp: ['name'],
    takeover: ['url'],
    spend: ['purpose', 'calls'],
    computer: ['computer'],
    feature: ['title'],
}

// A rejected tool call reaches the UI with its input stripped, and the forms below would then render
// their placeholders: an empty question card the user cannot answer. Better to fall through to the
// regular tool step, which at least shows what went wrong.
export function hitlInputIsUsable(kind: HitlKind, input: Record<string, unknown>): boolean {
    return HITL_INPUT_KEYS[kind].some(key => input[key] !== undefined && input[key] !== null)
}

function toQuestionOption(value: unknown): QuestionOption | null {
    if (typeof value === 'string') return value.trim() ? { label: value } : null
    if (!value || typeof value !== 'object') return null
    const { label, description } = value as { label?: unknown; description?: unknown }
    if (typeof label !== 'string' || !label.trim()) return null
    return typeof description === 'string' && description.trim() ? { label, description } : { label }
}

function toQuestionItem(question: unknown, options: unknown, multiple: unknown, header?: unknown): QuestionItem {
    const choices = Array.isArray(options) ? options.map(toQuestionOption).filter(option => option !== null) : []
    return {
        question: String(question ?? 'The coworker has a question'),
        ...(typeof header === 'string' && header.trim() ? { header } : {}),
        options: choices,
        multiple: multiple === true && choices.length > 0,
    }
}

export function pendingQuestions(input: Record<string, unknown>): QuestionItem[] {
    const questions = coerceJsonArray(input.questions)
    if (Array.isArray(questions)) {
        return questions.map(value => {
            const item = (value ?? {}) as { question?: unknown; header?: unknown; options?: unknown; suggestions?: unknown; multiple?: unknown }
            const options = Array.isArray(item.options) ? item.options : item.suggestions
            return toQuestionItem(item.question, options, item.multiple, item.header)
        })
    }

    return [toQuestionItem(input.question, Array.isArray(input.options) ? input.options : input.suggestions, input.multiple)]
}

// An option written as an object (a label with its description) is the first ask_user shape an iOS
// build that shipped before it cannot draw: it would hand the object to a text node. The server
// stamps such a call v2 on its way to every client, since the model never writes `v` itself.
const QUESTION_OPTIONS_VERSION = 2

function questionsCarryOptionObjects(input: Record<string, unknown>): boolean {
    const questions = coerceJsonArray(input.questions)
    if (!Array.isArray(questions)) return false
    return questions.some(value => {
        const item = (value ?? {}) as { options?: unknown; suggestions?: unknown }
        const options = Array.isArray(item.options) ? item.options : item.suggestions
        return Array.isArray(options) && options.some(option => option !== null && typeof option === 'object')
    })
}

// A client that knows only version 1 of the form writes the values to the variables of the agent: one
// that goes to the Vault has to look unknown to it.
const SECRET_VAULT_VERSION = 2

export function withHitlVersion<T>(toolName: string | undefined, input: T): T {
    const kind = toolName ? hitlKindOf(toolName) : null
    if (kind !== 'question' && kind !== 'secret') return input
    if (!input || typeof input !== 'object' || Array.isArray(input)) return input
    const record = input as Record<string, unknown>
    if (kind === 'secret') return hitlVersionOf(record) >= SECRET_VAULT_VERSION || !pendingSecretVault(record) ? input : ({ ...record, v: SECRET_VAULT_VERSION } as T)
    if (hitlVersionOf(record) >= QUESTION_OPTIONS_VERSION || !questionsCarryOptionObjects(record)) return input
    return { ...record, v: QUESTION_OPTIONS_VERSION } as T
}

export type QuestionAnswer = { question: string; answers: string[]; attachments?: string[] }

// Each block names its own files so the agent knows which answer they belong to, while the paths
// travel once in the trailing marker, which is what renders them as tiles in the bubble.
export function serializeAnswers(answers: QuestionAnswer[]): string {
    const blocks = answers.map(a => {
        const values = a.answers.map(value => value.trim()).filter(Boolean)
        const files = a.attachments ?? []
        if (values.length === 0 && files.length === 0) return `**${a.question}**\n[skipped]`
        const lines = values.length > 1 ? values.map(value => `- ${value}`) : values
        if (files.length > 0) lines.push(`Attached: ${files.map(attachmentDisplayName).join(', ')}`)
        return `**${a.question}**\n${lines.join('\n')}`
    })
    const text = `Here are my answers:\n\n${blocks.join('\n\n')}`
    const paths = answers.flatMap(a => a.attachments ?? [])
    return paths.length > 0 ? appendAttachmentsRef(text, buildAttachmentsRef(paths)) : text
}

export function pendingApprovals(input: Record<string, unknown>): ApprovalItem[] {
    const approvals = coerceJsonArray(input.approvals)
    if (Array.isArray(approvals) && approvals.length > 0) {
        return approvals.map(value => {
            const item = (value ?? {}) as { action?: unknown; detail?: unknown }
            return {
                action: String(item.action ?? 'The coworker requests approval'),
                detail: typeof item.detail === 'string' ? item.detail : undefined,
            }
        })
    }

    // Read compatibility for approval calls persisted before request_approval accepted batches.
    return [
        {
            action: String(input.action ?? 'The coworker requests approval'),
            detail: typeof input.detail === 'string' ? input.detail : undefined,
        },
    ]
}

export function pendingSecrets(input: Record<string, unknown>): SecretRequestItem[] {
    const secrets = coerceJsonArray(input.secrets)
    if (!Array.isArray(secrets)) return []
    return secrets
        .map(value => {
            const item = (value ?? {}) as { key?: unknown; label?: unknown; help?: unknown; docsUrl?: unknown }
            return {
                key: String(item.key ?? ''),
                label: String(item.label ?? item.key ?? 'Credential'),
                help: typeof item.help === 'string' ? item.help : undefined,
                docsUrl: typeof item.docsUrl === 'string' ? item.docsUrl : undefined,
            }
        })
        .filter(item => item.key.length > 0)
}

const SECRET_KEY = /^[A-Z][A-Z0-9_]*$/

export function pendingSecretVault(input: Record<string, unknown>): SecretVaultTarget | null {
    const raw = coerceJsonArray(input.vault)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const vault = raw as Record<string, unknown>
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
    const agentIds = coerceJsonArray(vault.agentIds)
    const server = (coerceJsonArray(vault.mcpServer) ?? null) as Record<string, unknown> | null
    const headers = server && typeof server === 'object' ? coerceJsonArray(server.headers) : null
    const mcpServer =
        server && typeof server === 'object' && text(server.url) && Array.isArray(headers)
            ? {
                  url: text(server.url) as string,
                  headers: headers.flatMap(value => {
                      const item = (value ?? {}) as { header?: unknown; key?: unknown; prefix?: unknown }
                      const header = text(item.header)
                      const key = text(item.key)
                      const prefix = text(item.prefix)
                      return header && key && SECRET_KEY.test(key) ? [{ header, key, ...(prefix ? { prefix } : {}) }] : []
                  }),
              }
            : undefined
    return {
        ...(text(vault.entryId) ? { entryId: text(vault.entryId) } : {}),
        ...(text(vault.name) ? { name: text(vault.name) } : {}),
        ...(Array.isArray(agentIds) ? { agentIds: agentIds.filter((id): id is string => typeof id === 'string' && id.length > 0) } : {}),
        ...(typeof vault.sharedWithAll === 'boolean' ? { sharedWithAll: vault.sharedWithAll } : {}),
        ...(mcpServer?.headers.length ? { mcpServer } : {}),
    }
}

export function pendingServices(input: Record<string, unknown>): ServiceSuggestionItem[] {
    const services = coerceJsonArray(input.services)
    if (!Array.isArray(services)) return []
    return services
        .map(value => {
            const item = (value ?? {}) as { slug?: unknown; reason?: unknown }
            return { slug: String(item.slug ?? ''), reason: typeof item.reason === 'string' ? item.reason : undefined }
        })
        .filter(item => item.slug.length > 0)
}

export function pendingMcpSignIn(input: Record<string, unknown>): McpSignInRequest {
    return {
        name: typeof input.name === 'string' ? input.name : '',
        reason: typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : undefined,
    }
}

export function pendingTakeover(input: Record<string, unknown>): TakeoverRequest {
    return {
        url: typeof input.url === 'string' ? input.url : '',
        reason: typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : 'The coworker needs you in its browser',
    }
}

const TAKEOVER_HEADER = 'Browser handed back.'
const TAKEOVER_SAVED = 'Whatever I did there is saved in your browser profile.'
const TAKEOVER_CLOSED = 'The window is closed: open the page again with computer_open_app when you were working on your screen, with browser_navigate otherwise, and check what it shows before you go on.'
const TAKEOVER_LEFT_OPEN = 'The window is still open on your screen, on that page: take a screenshot to see where it stands before you go on. browser_navigate reads in that same window.'

// The page the browser was on tells the agent whether the wall was passed, without it having to ask.
export function serializeTakeoverResult({ url, open }: TakeoverResult): string {
    return `${TAKEOVER_HEADER}\n${url ? `I left your browser on ${url}` : 'I closed your browser.'}\n\n${TAKEOVER_SAVED} ${url && open ? TAKEOVER_LEFT_OPEN : TAKEOVER_CLOSED}`
}

const TAKEOVER_RESULT = /^Browser handed back\.\n(?:I left your browser on (\S+)|I closed your browser\.)\n\nWhatever I did there is saved/

export function parseTakeoverResult(text: string): { url: string | null } | null {
    const match = TAKEOVER_RESULT.exec(text.trim())
    return match ? { url: match[1] ?? null } : null
}

// Resumes the run with the names of the variables that were filled, never a value: the
// credentials go straight to the engine's agent .env, or to the Vault entry named, and must not
// reach the conversation.
export function serializeSecretResult(secrets: SecretRequestItem[], providedKeys: string[], vaultEntry?: { id: string; name: string }): string {
    const provided = new Set(providedKeys)
    const stored = vaultEntry ? 'provided (stored in the Vault)' : 'provided (stored as a coworker variable)'
    const lines = secrets.map(item => `- ${item.key}: ${provided.has(item.key) ? stored : 'skipped'}`)
    const next = vaultEntry
        ? `The Vault entry "${vaultEntry.name}" (entryId ${vaultEntry.id}) holds them now, for the coworkers it is lent to. Read it in list_vault.`
        : 'Reference a provided variable as ${KEY} in an MCP server config (headers, url, env, args) or in a command.'
    return `Credential setup result:\n${lines.join('\n')}\n\n${next} Never ask for the value itself: it is not available to you.`
}

// A reset the user walked away from is not the same as never touching the connector: the agent
// must not read it as "the user declined this one".
export type ServiceSetupOutcome = 'connected' | 'skipped' | 'reset' | 'not-found'

// `replaces` is the name of the app the agent asked for when the user picked an alternative in its
// place, so the agent knows to work with the other app rather than wait for the one it named.
export function serializeServiceSetupResult(entries: { slug: string; name: string; outcome: ServiceSetupOutcome; replaces?: string }[]): string {
    const lines = entries.length === 0 ? ['- (no apps suggested)'] : entries.map(entry => {
        if (entry.outcome === 'not-found') return `- ${entry.slug}: not found in the catalog`
        const name = entry.replaces ? `${entry.name} (instead of ${entry.replaces})` : entry.name
        if (entry.outcome === 'connected') return `- ${name}: connected`
        if (entry.outcome === 'reset') return `- ${name}: connection reset, not reconnected`
        return `- ${name}: skipped`
    })
    return `App setup result:\n${lines.join('\n')}\n\nPlease continue.`
}

export function serializeMcpSignInResult(name: string): string {
    return `MCP sign-in result:\n- ${name}: connected\n\nIts tools are available now. Please continue.`
}

type HitlPart = { type: string; state?: string; toolCallId?: string; toolName?: string; input?: unknown; rawInput?: unknown; output?: unknown }

export type PendingHitl = { kind: HitlKind; toolCallId: string; input: Record<string, unknown>; output: unknown }

// The question, approval, secret... the agent stopped on, when the transcript ends on one: the last
// HITL call of the closing assistant message. Shared by the web and the app chat. The caller still
// rules out a live stream and a session already idle, whose block was closed.
export function findPendingHitl(messages: readonly { role: string; parts: readonly unknown[] }[], dismissedCallId: string | null = null): PendingHitl | null {
    const last = messages[messages.length - 1]
    if (!last || last.role !== 'assistant') return null
    for (let index = last.parts.length - 1; index >= 0; index--) {
        const part = last.parts[index] as HitlPart
        const toolName = part.toolName ?? (part.type.startsWith('tool-') ? part.type.slice('tool-'.length) : '')
        const kind = hitlKindOf(toolName)
        if (!kind || !part.toolCallId) continue
        // A call rejected by input validation keeps its payload in `rawInput`, the AI SDK moving it
        // out of `input`. Recover it so the form still holds the real questions, and skip the call
        // entirely when nothing usable is left.
        const input = (part.input ?? part.rawInput ?? {}) as Record<string, unknown>
        if (!hitlInputIsUsable(kind, input)) return null
        if (part.toolCallId === dismissedCallId) return null
        // A spend the hub could not price never reached the user: the coworker read the error instead.
        if (kind === 'spend' && !readSpendQuote(part.output)) return null
        // Nor did a sign-in the engine refused, for a server of the Vault: it happens in the Vault.
        if (kind === 'mcp' && part.state === 'output-error') return null
        return { kind, toolCallId: part.toolCallId, input, output: part.output }
    }
    return null
}

// How a HITL input grows without stranding a client that shipped earlier, the iOS app above all,
// which only updates when its users do: a field is never removed nor given another meaning, and a
// shape a client could not read the old way takes a new version in `v` (absent means 1). A client
// draws the versions it knows and, past them, shows what is asked as text to be answered in its
// composer.
export function hitlVersionOf(input: Record<string, unknown>): number {
    const version = input.v
    return typeof version === 'number' && Number.isInteger(version) && version > 0 ? version : 1
}

export type UnknownPendingCall = { toolCallId: string; toolName: string; input: Record<string, unknown> }

// The tool call the closing assistant message stopped on, still without a result, when it is no HITL
// this client knows: one an engine newer than the client pauses on. A run that died mid-call ends the
// same way, so the caller only asks once the session says it waits on a human.
export function findUnknownPendingCall(messages: readonly { role: string; parts: readonly unknown[] }[]): UnknownPendingCall | null {
    const last = messages[messages.length - 1]
    if (!last || last.role !== 'assistant') return null
    for (let index = last.parts.length - 1; index >= 0; index--) {
        const part = last.parts[index] as HitlPart & { state?: string }
        const isCall = part.type === 'dynamic-tool' || part.type.startsWith('tool-')
        if (!isCall) continue
        const toolName = stripBridgePrefix(part.toolName ?? part.type.slice('tool-'.length))
        if (!part.toolCallId || hitlKindOf(toolName) || part.output !== undefined || part.state === 'output-available' || part.state === 'output-error') return null
        return { toolCallId: part.toolCallId, toolName, input: (part.input ?? part.rawInput ?? {}) as Record<string, unknown> }
    }
    return null
}

// `held`: the alert a message held by the screening raised (apps/engine/src/runtime/held-trigger.ts),
// which the person may run anyway rather than only mark as read.
export type PendingAlert = { toolCallId: string | null; message: string; held: boolean }

export const HELD_ALERT_FLAG = 'held'

const ALERT_FALLBACK_MESSAGE = 'The coworker sent you a notification.'

// The notification the session is waiting on: the last `notify_user` raised with kind `info`. It is
// not necessarily the last tool call, since it does not stop the run. The status in the database is
// what decides whether one is pending, so a transcript that no longer holds the call (history
// trimmed, notification raised in an earlier run) still gets a block to acknowledge.
export function findPendingAlert(messages: readonly { role: string; parts: readonly unknown[] }[]): PendingAlert {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]
        if (message.role !== 'assistant') continue
        for (let j = message.parts.length - 1; j >= 0; j--) {
            const part = message.parts[j] as { type: string; toolCallId?: string; toolName?: string; input?: unknown }
            if (typeof part?.type !== 'string' || toolNameOf(part) !== 'notify_user') continue
            const input = (part.input ?? {}) as Record<string, unknown>
            // `kind` defaults to `info` in the tool schema, so a call that left it out is one of these.
            if ((input.kind ?? 'info') !== 'info') continue
            return { toolCallId: part.toolCallId ?? null, message: typeof input.message === 'string' && input.message.trim() ? input.message : ALERT_FALLBACK_MESSAGE, held: input[HELD_ALERT_FLAG] === true }
        }
    }
    return { toolCallId: null, message: ALERT_FALLBACK_MESSAGE, held: false }
}

export function serializeApprovalDecisions(decisions: ApprovalDecision[]): string {
    const blocks = decisions.map((item, index) => {
        const status = item.decision === 'approved' ? 'APPROVED' : 'DECLINED'
        const note = item.decision === 'declined' && item.note?.trim() ? `\nReason: ${item.note.trim()}` : ''
        return `${index + 1}. **${status}** — ${item.action}${note}`
    })

    return `Here are my approval decisions:\n\n${blocks.join('\n\n')}\n\nPerform only the approved actions. Do not perform any declined action or attempt any workaround to achieve the same result.`
}

// The replies above, read back so the thread can draw what the user decided instead of the prose
// written for the agent. Each parser only accepts the exact shape its serializer writes: anything
// else is something the user typed, and stays a bubble.

const SERVICE_RESULT = /^App setup result:\n([\s\S]*)\n\nPlease continue\.$/
const SERVICE_SUFFIXES: [string, ServiceSetupOutcome][] = [
    [': connected', 'connected'],
    [': connection reset, not reconnected', 'reset'],
    [': not found in the catalog', 'not-found'],
    [': skipped', 'skipped'],
]
const INSTEAD_OF = /^(.*) \(instead of (.*)\)$/

export type ServiceSetupEntry = { name: string; outcome: ServiceSetupOutcome; replaces?: string }

function parseServiceLine(line: string): ServiceSetupEntry | null {
    if (!line.startsWith('- ')) return null
    const body = line.slice(2)
    const match = SERVICE_SUFFIXES.find(([suffix]) => body.endsWith(suffix))
    if (!match) return null
    const [suffix, outcome] = match
    const label = body.slice(0, -suffix.length)
    const replaced = outcome === 'not-found' ? null : INSTEAD_OF.exec(label)
    return replaced ? { name: replaced[1], outcome, replaces: replaced[2] } : { name: label, outcome }
}

// A `not-found` entry carries the slug the agent asked for, since the catalog had no name for it.
export function parseServiceSetupResult(text: string): ServiceSetupEntry[] | null {
    const match = SERVICE_RESULT.exec(text.trim())
    if (!match) return null
    if (match[1] === '- (no apps suggested)') return []
    const entries = match[1].split('\n').map(parseServiceLine)
    return entries.every(entry => entry !== null) ? (entries as ServiceSetupEntry[]) : null
}

const SECRET_RESULT = /^Credential setup result:\n([\s\S]*)\n\n(?:Reference a provided variable as|The Vault entry )/
// Transcripts written before the copy said "coworker" still carry "an agent variable".
const SECRET_LINE = /^- (\S+): (provided \(stored (?:as (?:an agent|a coworker) variable|in the Vault)\)|skipped)$/

export function parseSecretResult(text: string): { key: string; provided: boolean }[] | null {
    const match = SECRET_RESULT.exec(text.trim())
    if (!match) return null
    const entries = match[1].split('\n').map(line => SECRET_LINE.exec(line))
    if (!entries.every(entry => entry !== null)) return null
    return (entries as RegExpExecArray[]).map(entry => ({ key: entry[1], provided: entry[2] !== 'skipped' }))
}

const MCP_SIGN_IN_RESULT = /^MCP sign-in result:\n- (\S+): connected\n\nIts tools are available now\. Please continue\.$/

export function parseMcpSignInResult(text: string): { name: string } | null {
    const match = MCP_SIGN_IN_RESULT.exec(text.trim())
    return match ? { name: match[1] } : null
}

const APPROVAL_RESULT = /^Here are my approval decisions:\n\n([\s\S]*)\n\nPerform only the approved actions\./
const APPROVAL_BLOCK_START = /\n\n(?=\d+\. \*\*(?:APPROVED|DECLINED)\*\* — )/
const APPROVAL_BLOCK = /^\d+\. \*\*(APPROVED|DECLINED)\*\* — ([^\n]*)(?:\nReason: ([\s\S]*))?$/

export function parseApprovalDecisions(text: string): Omit<ApprovalDecision, 'detail'>[] | null {
    const match = APPROVAL_RESULT.exec(text.trim())
    if (!match) return null
    const blocks = match[1].split(APPROVAL_BLOCK_START).map(block => APPROVAL_BLOCK.exec(block))
    if (!blocks.every(block => block !== null)) return null
    return (blocks as RegExpExecArray[]).map(([, status, action, note]): Omit<ApprovalDecision, 'detail'> => (note === undefined ? { action, decision: status === 'APPROVED' ? 'approved' : 'declined' } : { action, decision: 'declined', note }))
}

export function pendingSpend(input: Record<string, unknown>): SpendRequest {
    const purpose = typeof input.purpose === 'string' && input.purpose.trim() ? input.purpose : 'Use paid data'
    return typeof input.soFar === 'string' && input.soFar.trim() ? { purpose, soFar: input.soFar } : { purpose }
}

const stringList = (value: unknown): string[] => {
    const list = coerceJsonArray(value)
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []
}

// A handle as the coworker wrote it, `#studio-pc` or `studio-pc`, the way the card and the reply name it.
export const computerHandleOf = (value: unknown): string => (typeof value === 'string' ? value.trim().replace(/^#/, '').toLowerCase() : '')

export function pendingComputerAccess(input: Record<string, unknown>): ComputerAccessRequest {
    return {
        computer: computerHandleOf(input.computer) || 'computer',
        reason: typeof input.reason === 'string' ? input.reason : '',
        commands: stringList(input.commands),
        cwd: typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : null,
        paths: stringList(input.paths),
        screen: input.screen === true,
    }
}

// What the engine adds to the card it delivered: the computer it named, and what "Always allow"
// would keep there: a program or a folder (null where the owner's rules are not kept, a command that
// hides what it runs, or a place where secrets live).
export type ComputerAlways = { rule: 'program' | 'folder'; value: string; interpreter: boolean }
export type ComputerCardFacts = { computerId: string | null; always: ComputerAlways | null }

export function computerCardFacts(output: unknown): ComputerCardFacts {
    const card = (output as { card?: { computerId?: unknown; always?: { rule?: unknown; value?: unknown; program?: unknown; interpreter?: unknown } | null } } | null)?.card
    const always = card?.always
    const rule = always?.rule === 'folder' ? 'folder' : 'program'
    const value = typeof always?.value === 'string' && always.value ? always.value : null
    return { computerId: typeof card?.computerId === 'string' ? card.computerId : null, always: value ? { rule, value, interpreter: always?.interpreter === true } : null }
}

const COMPUTER_APPROVED_NEXT = 'Go on: run exactly what you asked for, nothing else, and ask again for anything new.'
const COMPUTER_DECLINED_NEXT = 'Do not run it, nor a variant of it, on this computer. Tell me what you would do instead, or ask what to change.'

export function serializeComputerAccessDecision({ computer, decision, always }: ComputerAccessDecision): string {
    const head = `Computer access: **${decision === 'approved' ? 'APPROVED' : 'DECLINED'}** — #${computerHandleOf(computer)}`
    if (decision === 'declined') return `${head}\n\n${COMPUTER_DECLINED_NEXT}`
    return `${head}${always ? `\nAlways allowed: ${always.replace(/\s*\n\s*/g, ' ')}` : ''}\n\n${COMPUTER_APPROVED_NEXT}`
}

const COMPUTER_RESULT = /^Computer access: \*\*(APPROVED|DECLINED)\*\* — #([a-z0-9-]+)(?:\nAlways allowed: ([^\n]+))?\n\n(?:Go on: run exactly|Do not run it)/

export function parseComputerAccessDecision(text: string): ComputerAccessDecision | null {
    const match = COMPUTER_RESULT.exec(text.trim())
    if (!match) return null
    const [, status, computer, always] = match
    if (status === 'DECLINED') return { computer, decision: 'declined' }
    return always ? { computer, decision: 'approved', always } : { computer, decision: 'approved' }
}

const isFeatureRequestKind = (value: unknown): value is FeatureRequestKind => FEATURE_REQUEST_KINDS.includes(value as FeatureRequestKind)

const oneLine = (value: string): string => value.replace(/\s*\n\s*/g, ' ').trim()

export function pendingFeatureRequest(input: Record<string, unknown>): FeatureRequestDraft {
    const workaround = typeof input.workaround === 'string' ? input.workaround.trim() : ''
    return {
        kind: isFeatureRequestKind(input.kind) ? input.kind : 'feature',
        title: typeof input.title === 'string' ? oneLine(input.title) : '',
        description: typeof input.description === 'string' ? input.description.trim() : '',
        ...(workaround ? { workaround } : {}),
    }
}

export type SentFeatureRequest = Pick<FeatureRequestDraft, 'kind' | 'title' | 'description'>

const FEATURE_REQUEST_SENT_NEXT = 'The Rerun team has it now. Say so in one line, offer what can be done meanwhile if anything, and do not offer this request again in this conversation.'

// The text as it left, edited or not, so the coworker knows what the team received.
export function serializeFeatureRequestSent({ kind, title, description }: SentFeatureRequest): string {
    const body = description.trim()
    return `Sent to the Rerun team (${kind}): **${oneLine(title)}**${body ? `\n\n${body}` : ''}\n\n${FEATURE_REQUEST_SENT_NEXT}`
}

const FEATURE_REQUEST_RESULT = /^Sent to the Rerun team \((feature|bug|improvement)\): \*\*([^\n]+)\*\*(?:\n\n([\s\S]*?))?\n\nThe Rerun team has it now\./

export function parseFeatureRequestSent(text: string): SentFeatureRequest | null {
    const match = FEATURE_REQUEST_RESULT.exec(text.trim())
    if (!match) return null
    const [, kind, title, description] = match
    return { kind: kind as FeatureRequestKind, title, description: description ?? '' }
}

const SPEND_ALWAYS_LINE = 'Always allowed: paid data tools no longer ask for this coworker.'
const SPEND_APPROVED_NEXT = 'Go on with the paid calls you planned, and stay close to the estimate.'
const SPEND_DECLINED_NEXT = 'Do not call any paid data tool for this. Go on with the free tools if they can do part of it, or ask me what to change.'

export function serializeSpendDecision({ purpose, decision, always }: SpendDecision): string {
    const head = `Spend decision: **${decision === 'approved' ? 'APPROVED' : 'DECLINED'}** — ${purpose.replace(/\s*\n\s*/g, ' ')}`
    if (decision === 'declined') return `${head}\n\n${SPEND_DECLINED_NEXT}`
    return `${head}${always ? `\n${SPEND_ALWAYS_LINE}` : ''}\n\n${SPEND_APPROVED_NEXT}`
}

// A decline written between 14 and 22 October 2026 could carry a reason, up to the blank line before
// the closing instruction: still read as a decline, the reason left out.
const SPEND_RESULT = /^Spend decision: \*\*(APPROVED|DECLINED)\*\* — ([^\n]*)(?:\nReason: [\s\S]*?)?(\nAlways allowed: paid data tools no longer ask for this coworker\.)?\n\n(?:Go on with the paid calls|Do not call any paid data tool)/

export function parseSpendDecision(text: string): SpendDecision | null {
    const match = SPEND_RESULT.exec(text.trim())
    if (!match) return null
    const [, status, purpose, always] = match
    if (status === 'DECLINED') return { purpose, decision: 'declined' }
    return always ? { purpose, decision: 'approved', always: true } : { purpose, decision: 'approved' }
}

const ANSWERS_HEADER = 'Here are my answers:\n\n'
const QUESTION_LINE = /^\*\*(.+)\*\*$/
const ATTACHED_LINE = /^Attached: (.+)$/

// A block starts at a bold line after a blank one. An answer typed with a line of its own in bold
// would split there, which only costs that one answer its layout.
export function parseAnswers(text: string): QuestionAnswer[] | null {
    const withFiles = parseAttachments(text)
    const body = (withFiles?.text ?? text).trim()
    if (!body.startsWith(ANSWERS_HEADER)) return null
    const paths = withFiles?.paths ?? []
    const blocks = body.slice(ANSWERS_HEADER.length).split(/\n\n(?=\*\*.+\*\*\n)/)
    const answers: QuestionAnswer[] = []
    for (const block of blocks) {
        const [heading, ...lines] = block.split('\n')
        const question = QUESTION_LINE.exec(heading)
        if (!question || lines.length === 0) return null
        if (lines.length === 1 && lines[0] === '[skipped]') {
            answers.push({ question: question[1], answers: [] })
            continue
        }
        const attached = ATTACHED_LINE.exec(lines.at(-1) ?? '')
        const values = attached ? lines.slice(0, -1) : lines
        const listed = values.length > 1 && values.every(line => line.startsWith('- '))
        const answer: QuestionAnswer = { question: question[1], answers: listed ? values.map(line => line.slice(2)) : values.length > 0 ? [values.join('\n')] : [] }
        if (attached) {
            const names = attached[1].split(', ')
            answer.attachments = paths.filter(path => names.includes(attachmentDisplayName(path)))
        }
        answers.push(answer)
    }
    return answers
}

export type HitlReply =
    | { kind: 'service'; entries: ServiceSetupEntry[] }
    | { kind: 'question'; answers: QuestionAnswer[] }
    | { kind: 'secret'; entries: { key: string; provided: boolean }[] }
    | { kind: 'mcp'; name: string }
    | { kind: 'approval'; decisions: Omit<ApprovalDecision, 'detail'>[] }
    | { kind: 'takeover'; url: string | null }
    | ({ kind: 'spend' } & SpendDecision)
    | ({ kind: 'computer' } & ComputerAccessDecision)
    | { kind: 'feature'; request: SentFeatureRequest }
    | { kind: 'cancelled'; of: keyof typeof HITL_CANCELLED }

export function parseHitlReply(text: string): HitlReply | null {
    const trimmed = text.trim()
    const cancelled = (Object.keys(HITL_CANCELLED) as (keyof typeof HITL_CANCELLED)[]).find(kind => HITL_CANCELLED[kind] === trimmed)
    if (cancelled) return { kind: 'cancelled', of: cancelled }
    const services = parseServiceSetupResult(trimmed)
    if (services) return { kind: 'service', entries: services }
    const answers = parseAnswers(trimmed)
    if (answers) return { kind: 'question', answers }
    const secrets = parseSecretResult(trimmed)
    if (secrets) return { kind: 'secret', entries: secrets }
    const mcp = parseMcpSignInResult(trimmed)
    if (mcp) return { kind: 'mcp', name: mcp.name }
    const decisions = parseApprovalDecisions(trimmed)
    if (decisions) return { kind: 'approval', decisions }
    const takeover = parseTakeoverResult(trimmed)
    if (takeover) return { kind: 'takeover', url: takeover.url }
    const spend = parseSpendDecision(trimmed)
    if (spend) return { kind: 'spend', ...spend }
    const computer = parseComputerAccessDecision(trimmed)
    if (computer) return { kind: 'computer', ...computer }
    const request = parseFeatureRequestSent(trimmed)
    if (request) return { kind: 'feature', request }
    return null
}
