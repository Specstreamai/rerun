import { MESSAGE_NOT_FOUND } from '@rerun/contracts'
import { Hono } from 'hono'
import { z } from 'zod'
import { deleteSession, getSession, listSessions, sessionBelongsToAgent, setSessionArchived } from '../../db/repos/sessions.js'
import { deleteConversationMessage, listMessages } from '../../db/repos/messages.js'
import { forgetCodexThread } from '../../agents/codex-threads.js'
import { newId } from '../../lib/ids.js'
import { abortRun, claimSession, releaseSession, sessionClaim } from '../../runtime/run-control.js'
import { runHeldTrigger } from '../../runtime/held-trigger.js'

export const sessionRoutes = new Hono()

sessionRoutes.get('/', async c => {
    const agentId = c.req.param('id')!
    return c.json({ sessions: await listSessions(agentId) })
})

sessionRoutes.get('/:sid', async c => {
    const agentId = c.req.param('id')!
    const session = await getSession(agentId, c.req.param('sid'))
    if (!session || session.agentId !== agentId) return c.json({ error: 'session not found' }, 404)
    return c.json(session)
})

sessionRoutes.get('/:sid/messages', async c => {
    const agentId = c.req.param('id')!
    const sid = c.req.param('sid')
    if (!(await sessionBelongsToAgent(sid, agentId))) return c.json({ error: 'session not found' }, 404)
    return c.json({ messages: await listMessages(agentId, sid) })
})

// The message the screening held, run as its trigger would have run it, on the person's word.
sessionRoutes.post('/:sid/held/run', async c => {
    const agentId = c.req.param('id')!
    const sid = c.req.param('sid')
    if (!(await sessionBelongsToAgent(sid, agentId))) return c.json({ error: 'session not found' }, 404)
    if (sessionClaim(sid)) return c.json({ error: 'a run is already in flight on this session', code: 'run_in_flight' }, 409)
    return c.json(await runHeldTrigger(agentId, sid), 202)
})

sessionRoutes.delete('/:sid/messages/:mid', async c => {
    const agentId = c.req.param('id')!
    const sid = c.req.param('sid')
    if (!(await sessionBelongsToAgent(sid, agentId))) return c.json({ error: 'session not found' }, 404)
    // A run reads the history it started with and writes after it: a message taken out under it
    // would come back with its next write, or leave the model answering what is no longer there.
    // The session is held while the rows go, so a message sent meanwhile waits for a settled history.
    const holdId = `delete-${newId()}`
    if (claimSession(sid, holdId)) return c.json({ error: 'a run is in flight on this session', code: 'run_in_flight' }, 409)
    try {
        const deletedIds = await deleteConversationMessage(agentId, sid, c.req.param('mid'))
        if (!deletedIds) return c.json({ error: 'message not found', code: MESSAGE_NOT_FOUND }, 404)
        forgetCodexThread(agentId, sid)
        return c.json({ deletedIds })
    } finally {
        releaseSession(holdId)
    }
})

const sessionPatchSchema = z.object({ archived: z.boolean() })

// An archived conversation refuses every run until it is restored: the one in flight is stopped first,
// so archiving a working thread is "stop and archive".
sessionRoutes.patch('/:sid', async c => {
    const agentId = c.req.param('id')!
    const sid = c.req.param('sid')
    const { archived } = sessionPatchSchema.parse(await c.req.json())
    if (!(await sessionBelongsToAgent(sid, agentId))) return c.json({ error: 'session not found' }, 404)
    if (archived) {
        const holder = sessionClaim(sid)
        if (holder) await abortRun(holder.runId)
    }
    await setSessionArchived(agentId, sid, archived)
    return c.json(await getSession(agentId, sid))
})

sessionRoutes.delete('/:sid', async c => {
    const agentId = c.req.param('id')!
    const sid = c.req.param('sid')
    if (!(await sessionBelongsToAgent(sid, agentId))) return c.json({ error: 'session not found' }, 404)
    const running = sessionClaim(sid)
    if (running) await abortRun(running.runId)
    const holdId = `delete-${newId()}`
    if (claimSession(sid, holdId)) return c.json({ error: 'a run is in flight on this session', code: 'run_in_flight' }, 409)
    try {
        await deleteSession(agentId, sid)
        forgetCodexThread(agentId, sid)
        return c.body(null, 204)
    } finally {
        releaseSession(holdId)
    }
})
