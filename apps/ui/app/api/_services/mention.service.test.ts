import { buildQuoteBlock } from '@rerun/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeSupabase, tableResolver, type FakeSupabase } from '@/test/supabase-fake'

const state = vi.hoisted(() => ({ db: null as FakeSupabase | null }))
const pushNotification = vi.hoisted(() => vi.fn())
const getSessionMessages = vi.hoisted(() => vi.fn())

vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: () => state.db?.client }))
vi.mock('@rerun/cloud/email', async importOriginal => ({ ...(await importOriginal<typeof import('@rerun/cloud/email')>()), pushNotification }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/engine/client')>()), getSessionMessages }))

const { notifyMentions } = await import('./mention.service')

// Alice writes to Closer, in the Sales Box. Bruno and Chloé see Sales, Sam does not.
const users: Record<string, object> = {
    'user-alice': { id: 'user-alice', email: 'alice@acme.co', user_metadata: { full_name: 'Alice Martin' } },
    'user-bruno': { id: 'user-bruno', email: 'bruno@acme.co', user_metadata: { full_name: 'Bruno Lefèvre' } },
    'user-chloe': { id: 'user-chloe', email: 'chloe@acme.co', user_metadata: { full_name: 'Chloé Durand' } },
    'user-sam': { id: 'user-sam', email: 'sam@acme.co', user_metadata: { full_name: 'Sam Okafor' } },
}

const tables = {
    agents: [
        { id: 'agent-closer', workspace_id: 7, kind: 'coworker', space_id: 'space-sales', name: 'Closer', handle: 'closer' },
        { id: 'agent-chloe', workspace_id: 7, kind: 'coworker', space_id: 'space-sales', name: 'Chloe', handle: 'chloe' },
    ],
    spaces: [{ id: 'space-sales', workspace_id: 7, name: 'Sales', visibility: 'restricted' }],
    space_members: [
        { space_id: 'space-sales', user_id: 'user-bruno', access: 'use' },
        { space_id: 'space-sales', user_id: 'user-chloe', access: 'use' },
    ],
    workspace_members: [
        { user_id: 'user-alice', workspace_id: 7, role: 'admin', box_scope: 'all', organization_staff: false, created_at: '2026-10-01' },
        { user_id: 'user-bruno', workspace_id: 7, role: 'member', box_scope: 'assigned', organization_staff: false, created_at: '2026-10-02' },
        { user_id: 'user-chloe', workspace_id: 7, role: 'member', box_scope: 'assigned', organization_staff: false, created_at: '2026-10-03' },
        { user_id: 'user-sam', workspace_id: 7, role: 'member', box_scope: 'assigned', organization_staff: false, created_at: '2026-10-04' },
    ],
    sessions: [{ id: 'conv-1', engine_session_id: 'eng-1' }],
    users: [{ id: 'user-bruno', email_notification_prefs: null }, { id: 'user-chloe', email_notification_prefs: null }],
}

const BRUNO_ASKED = "@bruno can you check the 3 deals before Friday's call?"
const turn = (id: string, text: string) => ({ id, role: 'user', authorId: 'user-alice', contentJson: JSON.stringify([{ type: 'text', text }]), createdAt: '2026-12-01T10:01:00Z' })
const EARLIER = [turn('40', 'older'), { id: '41', role: 'assistant', authorId: null, contentJson: '"ok"', createdAt: '2026-12-01T10:00:01Z' }]

// The lookup of the message waits on the engine: the timers run at once.
async function send(text: string, rows: { notifications?: object[] } = {}) {
    const db = fakeSupabase(tableResolver({ ...tables, notifications: rows.notifications ?? [] }))
    Object.assign(db.client, { auth: { admin: { getUserById: async (id: string) => ({ data: { user: users[id] ?? null } }) } } })
    state.db = db
    const sent = notifyMentions({ agentId: 'agent-closer', conversationId: 'conv-1', target: { engineAgentId: 'agent-closer', conn: {} as never }, senderId: 'user-alice', author: { id: 'user-alice', name: 'Alice Martin' }, text })
    let settled = false
    void sent.finally(() => (settled = true))
    while (!settled) await vi.advanceTimersByTimeAsync(500)
    await sent
}

describe('notifyMentions', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout'] })
        pushNotification.mockReset()
        getSessionMessages.mockReset().mockResolvedValue([...EARLIER, turn('42', BRUNO_ASKED)])
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('stores one row for the teammate mentioned, pointing at the message, and pushes it', async () => {
        await send(BRUNO_ASKED)
        expect(state.db?.writes('notifications')).toEqual([
            {
                method: 'insert',
                filters: [],
                payload: [
                    expect.objectContaining({
                        agent_id: 'agent-closer',
                        space_id: 'space-sales',
                        engine_session_id: 'eng-1',
                        event: 'member.mentioned',
                        kind: 'info',
                        recipients: { 'user-bruno': 'mentioned' },
                        metadata: { authorId: 'user-alice', authorName: 'Alice Martin', agentName: 'Closer', boxName: 'Sales', conversationId: 'conv-1', messageId: 'engine-42' },
                    }),
                ],
            },
        ])
        expect(pushNotification).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ conversationId: 'conv-1', recipients: { 'user-bruno': 'mentioned' }, mention: { authorName: 'Alice Martin', messageId: 'engine-42' } }))
    })

    it('gives a teammate whose first name a coworker answers to their full name', async () => {
        await send('@chloe-durand and @chloe, have a look')
        expect(state.db?.writes('notifications')[0].payload).toEqual([expect.objectContaining({ recipients: { 'user-chloe': 'mentioned' } })])
    })

    it('reaches nobody the Box is closed to, nor the author, nor a handle nobody has', async () => {
        await send('@sam @alice @nobody look at this, mail@bruno.co')
        expect(state.db?.writes('notifications')).toEqual([])
        expect(pushNotification).not.toHaveBeenCalled()
    })

    it('waits for the message just sent rather than taking an earlier one of the author', async () => {
        getSessionMessages.mockReset().mockResolvedValueOnce(EARLIER).mockResolvedValue([...EARLIER, turn('43', '@bruno look')])
        await send('@bruno look')
        expect(state.db?.writes('notifications')[0].payload).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ messageId: 'engine-43' }) })])
    })

    it('moves the unread mention of a regenerated message rather than calling the teammate again', async () => {
        const waiting = { id: 'n-1', workspace_id: 7, event: 'member.mentioned', engine_session_id: 'eng-1', read_at: null, created_at: '2026-12-01T10:01:01Z', recipients: { 'user-bruno': 'mentioned' }, metadata: { authorId: 'user-alice', authorName: 'Alice Martin', agentName: 'Closer', boxName: 'Sales', conversationId: 'conv-1', messageId: 'engine-40' } }
        await send(BRUNO_ASKED, { notifications: [waiting] })
        expect(state.db?.writes('notifications')).toEqual([expect.objectContaining({ method: 'update', payload: expect.objectContaining({ metadata: expect.objectContaining({ messageId: 'engine-42' }) }) })])
        expect(pushNotification).not.toHaveBeenCalled()
    })

    it('calls nobody a quoted passage names, and keeps the quote out of the notification', async () => {
        await send(`${buildQuoteBlock({ from: 'Closer', messageId: 'engine-41', text: 'ask @bruno' })}\n\nthanks`)
        expect(state.db?.writes('notifications')).toEqual([])

        await send(`${buildQuoteBlock({ from: 'Closer', messageId: 'engine-41', text: 'the 3 deals' })}\n\n@bruno can you check these?`)
        expect(state.db?.writes('notifications')[0].payload).toEqual([expect.objectContaining({ message: '@bruno can you check these?' })])
    })
})
