import { generateText, type ModelMessage } from 'ai'
import { SIDE_QUESTION_ERRORS, type SideQuestionError } from '@rerun/contracts'
import { modelFor, type ModelOverride } from '../agents/providers.js'
import { resolveRunModel } from '../agents/availability.js'
import { ensureCliAuth } from '../connections/cli-auth.js'
import { syncCodexAuth } from '../connections/codex-auth.js'
import { getLatestCheckpoint } from '../db/repos/checkpoints.js'
import { listMessagesAfter } from '../db/repos/messages.js'
import { deadlineSignal, raceAbort } from '../lib/abort.js'
import type { LoadedAgent } from '../agents/types.js'
import { isRerunBudgetError } from './budget-latch.js'
import { serializeForSummary } from './compaction/compact.js'
import { classifyProviderError, RUN_ERROR_CODES } from './provider-errors.js'
import { liveTurnOf } from './run-control.js'

const SIDE_QUESTION_TIMEOUT_MS = 3 * 60 * 1000
const SIDE_QUESTION_MAX_OUTPUT_TOKENS = 1_500
// About 40k tokens of conversation: a quick question does not need the whole of a long history, and
// the newest turns, what the coworker is in the middle of, are what it is mostly about.
const SIDE_QUESTION_TRANSCRIPT_CHARS = 120_000

export function sideQuestionSystem(name: string): string {
    return `You are ${name}, a coworker. While you keep working on the conversation below, the user asks you a quick question on the side. Answer it in a few sentences, from the conversation and from what you have done so far in it. Do not carry on the task, call no tool and promise no action: your work goes on without this answer, which is not added to the conversation. If the conversation does not tell, say so plainly. Answer in the language of the question.`
}

export function sideQuestionPrompt(transcript: string, question: string): string {
    return `<conversation>\n${transcript || '(nothing has been said yet)'}\n</conversation>\n\n<question>\n${question}\n</question>`
}

// What the coworker would read if it answered now: the summary of the compacted turns, the messages
// after it, then what its live run has done in its turn so far.
export async function conversationSoFar(agentId: string, sessionId: string): Promise<ModelMessage[]> {
    const checkpoint = await getLatestCheckpoint(agentId, sessionId)
    const rows = await listMessagesAfter(agentId, sessionId, checkpoint?.throughCreatedAt)
    const stored = rows.map(row => ({ role: row.role, content: JSON.parse(row.contentJson) }) as ModelMessage)
    const summary = checkpoint ? [JSON.parse(checkpoint.summaryJson) as ModelMessage] : []
    return [...summary, ...stored, ...liveTurnOf(sessionId)]
}

// The newest messages that fit: an older turn gives way whole rather than every turn being cut down
// to its first and last words.
export function newestWithin(messages: ModelMessage[], chars: number): ModelMessage[] {
    let used = 0
    let start = messages.length
    while (start > 0) {
        const size = JSON.stringify(messages[start - 1].content).length
        if (used + size > chars && start < messages.length) break
        used += size
        start -= 1
    }
    return messages.slice(start)
}

export class SideQuestionFailure extends Error {
    constructor(
        readonly code: SideQuestionError,
        cause: unknown,
    ) {
        super(cause instanceof Error ? cause.message : String(cause), { cause })
    }
}

function failureCode(asker: LoadedAgent, err: unknown): SideQuestionError {
    if (isRerunBudgetError(err)) return SIDE_QUESTION_ERRORS.budget
    if (classifyProviderError(asker.resolved.provider, err) === RUN_ERROR_CODES.usageLimit) return SIDE_QUESTION_ERRORS.planLimit
    return SIDE_QUESTION_ERRORS.failed
}

// The model the conversation is set to in the composer, else the coworker's own.
async function askerFor(agent: LoadedAgent, picked: ModelOverride | undefined): Promise<LoadedAgent> {
    if (!picked?.model) return agent
    const resolved = await resolveRunModel(agent, { connectionId: picked.connectionId, model: picked.model }).catch(() => null)
    return resolved ? { ...agent, resolved } : agent
}

export type SideQuestionInput = { sessionId?: string; question: string; picked?: ModelOverride }

// A single call to the model, beside the run: it takes no claim on the conversation, starts no run
// and writes no message, so the run goes on and its history stays as it was.
export async function answerSideQuestion(agent: LoadedAgent, input: SideQuestionInput): Promise<string> {
    const conversation = input.sessionId ? await conversationSoFar(agent.id, input.sessionId) : []
    const asker = await askerFor(agent, input.picked)
    const { provider, connection } = asker.resolved
    let release = () => {}
    try {
        release = await ensureCliAuth(provider, connection)
        const signal = deadlineSignal(SIDE_QUESTION_TIMEOUT_MS)
        const { text } = await raceAbort(
            generateText({
                model: modelFor(asker, undefined, undefined, undefined, { sessionId: `${agent.id}:side-question` }),
                system: sideQuestionSystem(agent.config.displayName?.trim() || agent.config.name),
                prompt: sideQuestionPrompt(serializeForSummary(newestWithin(conversation, SIDE_QUESTION_TRANSCRIPT_CHARS), SIDE_QUESTION_TRANSCRIPT_CHARS), input.question),
                maxOutputTokens: SIDE_QUESTION_MAX_OUTPUT_TOKENS,
                abortSignal: signal,
            }),
            signal,
        )
        return text.trim()
    } catch (err) {
        throw new SideQuestionFailure(failureCode(asker, err), err)
    } finally {
        release()
        if (provider === 'codex') await syncCodexAuth(connection).catch(() => {})
    }
}
