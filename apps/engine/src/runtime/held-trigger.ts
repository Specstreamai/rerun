import type { ModelMessage } from 'ai'
import { HELD_ALERT_FLAG } from '@rerun/contracts'
import { automationModel } from '../agents/availability.js'
import { getAgent } from '../agents/registry.js'
import { appendMessage, listMessages, truncateSessionFrom } from '../db/repos/messages.js'
import type { MessageRow } from '../db/schema.js'
import { createSession } from '../db/repos/sessions.js'
import { agentDisabled, budgetExhausted, notFound } from '../lib/errors.js'
import { newId, nowIso } from '../lib/ids.js'
import { logger } from '../lib/logger.js'
import { productText } from '../brand/brand.js'
import { markFired, readTrigger, triggerExists, type Trigger } from '../triggers/loader.js'
import { isBudgetLatched } from './budget-latch.js'
import { startHeadlessRun } from './headless-run.js'
import { sendNotification } from './notify.js'

// A message that fired a trigger and that the hub's screening read as orders planted for the
// coworker: its conversation is opened and the message kept in it, but no model reads it until a
// person of the workspace runs it anyway. The owner is told through the alert every app already
// shows (notify_user, kind info), so the shipped mobile builds list it and can mark it read.

const heldAlert = () => productText('A message that should have started this coworker was held: it reads as orders planted for it, not as a request. Nothing was run. Read it in the conversation, then run it anyway if you trust it.')

// Past this a flood of planted messages opens no more conversations: one an hour per trigger is
// already one too many to read through.
const HELD_PER_TRIGGER_PER_HOUR = 20
const heldRecently = new Map<string, number[]>()

function claimHold(agentId: string, slug: string, now = Date.now()): boolean {
    const key = `${agentId}\u0000${slug}`
    const recent = (heldRecently.get(key) ?? []).filter(at => now - at < 3_600_000)
    if (recent.length >= HELD_PER_TRIGGER_PER_HOUR) return false
    heldRecently.set(key, [...recent, now])
    return true
}

type HeldPart = { type?: string; text?: string; providerOptions?: { rerun?: { held?: { slug?: unknown } } } }

export async function holdTrigger(agentId: string, trigger: Trigger, message: string): Promise<{ sessionId: string | null }> {
    const agent = await getAgent(agentId)
    if (!agent.config.enabled) throw agentDisabled()
    if (!claimHold(agentId, trigger.slug)) {
        logger.warn({ agent: agentId, trigger: trigger.slug }, 'held trigger dropped: too many held this hour')
        return { sessionId: null }
    }
    const session = await createSession(agentId, `trigger: ${trigger.slug}`, undefined, 'trigger')
    await appendMessage(agentId, session.id, { role: 'user', content: [{ type: 'text', text: message, providerOptions: { rerun: { held: { slug: trigger.slug } } } }] })
    const toolCallId = `held-${newId()}`
    const alert = heldAlert()
    await appendMessage(agentId, session.id, { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: 'notify_user', input: { kind: 'info', message: alert, [HELD_ALERT_FLAG]: true } }] })
    await appendMessage(agentId, session.id, { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName: 'notify_user', output: { type: 'text', value: 'Delivered.' } }] })
    // Told in order (the hub only marks a conversation it knows of), without holding the caller up:
    // the caller's answer never waits on the hub, which may itself be the caller.
    void sendNotification({ event: 'agent.session.created', kind: 'info', agentId, sessionId: session.id, runId: null, message: `Held message: ${trigger.name}`, title: trigger.name, source: 'trigger' })
        .then(() => sendNotification({ event: 'agent.notification', kind: 'info', agentId, sessionId: session.id, runId: null, message: alert, metadata: { toolCallId, toolName: 'notify_user', [HELD_ALERT_FLAG]: true }, title: trigger.name, source: 'trigger' }))
        .catch(err => logger.warn({ agent: agentId, err: String(err) }, 'held alert not delivered'))
    void markFired(agentId, trigger.slug, nowIso()).catch(err => logger.warn({ agent: agentId, trigger: trigger.slug, err: String(err) }, 'markFired failed'))
    logger.warn({ agent: agentId, trigger: trigger.slug, session: session.id }, 'triggered run held: the message reads as planted orders')
    return { sessionId: session.id }
}

type HeldMessage = { id: string; text: string; slug: string }

function heldAmong(rows: MessageRow[]): HeldMessage | null {
    for (const row of rows) {
        if (row.role !== 'user') continue
        const parts = JSON.parse(row.contentJson) as unknown
        if (!Array.isArray(parts)) continue
        for (const part of parts as HeldPart[]) {
            const slug = part.providerOptions?.rerun?.held?.slug
            if (part.type === 'text' && typeof part.text === 'string' && typeof slug === 'string') return { id: row.id, text: part.text, slug }
        }
    }
    return null
}

// The held message of a conversation, while nobody ran it nor wrote after it.
export async function findHeldMessage(agentId: string, sessionId: string): Promise<HeldMessage | null> {
    return heldAmong(await listMessages(agentId, sessionId))
}

// Before anything else is said in a conversation that holds a message: what nobody ran goes, so no
// model ever reads it without a person asking for it.
export async function dropHeldMessage(agentId: string, sessionId: string): Promise<void> {
    const held = await findHeldMessage(agentId, sessionId)
    if (held) await truncateSessionFrom(agentId, sessionId, held.id)
}

// A run that could not start leaves the conversation as it found it: what the failed start wrote
// goes, the held message and its alert come back, still waiting on a person.
async function holdAgain(agentId: string, sessionId: string, before: MessageRow[], taken: MessageRow[]): Promise<void> {
    const kept = new Set(before.map(row => row.id))
    const left = (await listMessages(agentId, sessionId)).find(row => !kept.has(row.id))
    if (left) await truncateSessionFrom(agentId, sessionId, left.id)
    for (const row of taken) await appendMessage(agentId, sessionId, { role: row.role, content: JSON.parse(row.contentJson) } as ModelMessage)
}

// A person read the held message and trusts it: it runs as the trigger would have run it.
export async function runHeldTrigger(agentId: string, sessionId: string): Promise<{ runId: string }> {
    const rows = await listMessages(agentId, sessionId)
    const held = heldAmong(rows)
    if (!held) throw notFound('held message')
    if (!triggerExists(agentId, held.slug)) throw notFound('trigger')
    const agent = await getAgent(agentId)
    if (!agent.config.enabled) throw agentDisabled()
    const trigger = await readTrigger(agentId, held.slug)
    const override = await automationModel(agent, trigger, 'trigger')
    if (override.provider === 'rerun' && isBudgetLatched()) throw budgetExhausted()
    const at = rows.findIndex(row => row.id === held.id)
    await truncateSessionFrom(agentId, sessionId, held.id)
    const { runId } = await startHeadlessRun(agent, sessionId, held.text, override, { source: 'trigger', slug: trigger.slug, name: trigger.name }).catch(async err => {
        await holdAgain(agentId, sessionId, rows.slice(0, at), rows.slice(at)).catch(restoreErr => logger.error({ agent: agentId, session: sessionId, err: String(restoreErr) }, 'held message not put back'))
        throw err
    })
    logger.info({ agent: agentId, trigger: trigger.slug, runId, session: sessionId }, 'held trigger run anyway')
    return { runId }
}
