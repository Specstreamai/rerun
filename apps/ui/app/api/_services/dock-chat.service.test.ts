import { COWORKER_DOCK_FOREMAN_ID, FOREMAN_AGENT_ID, type Conversation } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { assertAgentAccess } from '@/app/api/_auth/access'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { sourcesOf } from '@/lib/chat/history-filter'
import { listForemanConversations } from '@/lib/foreman/conversation'
import { selectMany } from '@/supabase/supabase-helpers'

import { DOCK_CHAT_LIMIT, listDockChats } from './dock-chat.service'

vi.mock('@/app/api/_auth/access', () => ({ assertAgentAccess: vi.fn() }))
vi.mock('@/app/api/_auth/ownership', () => ({ requireWorkspaceContext: vi.fn() }))
vi.mock('@/app/api/_services/conversation.service', () => ({
    NOT_ARCHIVED: { archived_at: { isNull: true } },
    ownerFilterOf: (agent: { kind: string }, caller: { userId: string }) => (agent.kind === 'personal' ? { filter: { owner_user_id: caller.userId } } : { filter: {} }),
}))
vi.mock('@/lib/foreman/conversation', () => ({ listForemanConversations: vi.fn() }))
vi.mock('@/supabase/serviceRole', () => ({ createServiceRoleClient: vi.fn(() => 'service-client') }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectMany: vi.fn() }))

const row = (id: string, kind: 'general' | 'thread', last: string | null) => ({ id, title: `Title ${id}`, kind, status: 'idle', updated_at: '2026-12-01T09:00:00Z', last_message: last })

const conversation = (id: string | null, kind: 'general' | 'thread', firstMessage: string | null = null): Conversation =>
    ({ id, agentId: FOREMAN_AGENT_ID, engineSessionId: `e-${id}`, title: kind === 'general' ? 'General' : `Thread ${id}`, status: 'idle', source: 'dashboard', updatedAt: '2026-12-01T09:00:00Z', originAgentName: null, kind, firstMessage }) as Conversation

describe('listDockChats', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(assertAgentAccess).mockResolvedValue({ actor: { kind: 'user', userId: 'u-1' }, agent: { id: 'row-1', kind: 'coworker' } } as never)
        vi.mocked(requireWorkspaceContext).mockResolvedValue({ workspace: { id: 7 }, userId: 'u-1' } as never)
    })

    // The latest conversations, then the coworker's General read on its own.
    const coworkerRows = (latest: ReturnType<typeof row>[], general: ReturnType<typeof row>[]) =>
        vi.mocked(selectMany).mockImplementation((async (_client: unknown, _table: unknown, _columns: unknown, filters: { kind?: string }) => ({ data: filters.kind === 'general' ? general : latest, error: null })) as never)

    it('lists a coworker’s conversations with the person, the latest first, never its routines', async () => {
        coworkerRows([row('s-2', 'thread', 'Sent.'), row('s-1', 'general', null)], [row('s-1', 'general', null)])
        expect(await listDockChats('agent-1')).toEqual([
            { id: 's-2', title: 'Title s-2', kind: 'thread', status: 'idle', updatedAt: '2026-12-01T09:00:00Z', preview: 'Sent.' },
            { id: 's-1', title: 'Title s-1', kind: 'general', status: 'idle', updatedAt: '2026-12-01T09:00:00Z', preview: null },
        ])
        expect(assertAgentAccess).toHaveBeenCalledWith('agent-1', 'use')
        expect(selectMany).toHaveBeenCalledWith('service-client', 'sessions', expect.anything(), { agent_id: 'row-1', archived_at: { isNull: true }, source: sourcesOf('chats') }, { column: 'updated_at', ascending: false }, DOCK_CHAT_LIMIT)
    })

    it('ends the list on a coworker’s General older than every conversation it holds', async () => {
        coworkerRows([row('s-3', 'thread', null), row('s-2', 'thread', null)], [row('s-1', 'general', 'Old news.')])
        expect((await listDockChats('agent-1')).map(chat => [chat.id, chat.kind])).toEqual([
            ['s-3', 'thread'],
            ['s-2', 'thread'],
            ['s-1', 'general'],
        ])
        expect(selectMany).toHaveBeenCalledWith('service-client', 'sessions', expect.anything(), { agent_id: 'row-1', archived_at: { isNull: true }, kind: 'general' }, undefined, 1)
    })

    it('keeps to the caller’s own conversations with a coworker whose conversations are each member’s', async () => {
        vi.mocked(assertAgentAccess).mockResolvedValue({ actor: { kind: 'user', userId: 'u-1' }, agent: { id: 'row-1', kind: 'personal' } } as never)
        coworkerRows([], [])
        await listDockChats('agent-1')
        expect(vi.mocked(selectMany).mock.calls.map(call => call[3])).toEqual([expect.objectContaining({ owner_user_id: 'u-1' }), expect.objectContaining({ owner_user_id: 'u-1' })])
    })

    it('lists the Chief of Staff’s conversations with their last message, the first one where none was kept', async () => {
        vi.mocked(listForemanConversations).mockResolvedValue([conversation('f-2', 'thread', 'Plan the week'), conversation('f-1', 'general'), conversation(null, 'thread')])
        vi.mocked(selectMany).mockResolvedValue({ data: [{ id: 'f-1', last_message: 'Nothing waits on you.' }, { id: 'f-2', last_message: null }], error: null } as never)
        expect(await listDockChats(COWORKER_DOCK_FOREMAN_ID)).toEqual([
            { id: 'f-2', title: 'Thread f-2', kind: 'thread', status: 'idle', updatedAt: '2026-12-01T09:00:00Z', preview: 'Plan the week' },
            { id: 'f-1', title: 'General', kind: 'general', status: 'idle', updatedAt: '2026-12-01T09:00:00Z', preview: 'Nothing waits on you.' },
        ])
        expect(selectMany).toHaveBeenCalledWith('service-client', 'sessions', ['id', 'last_message'], { id: ['f-2', 'f-1'] })
        expect(assertAgentAccess).not.toHaveBeenCalled()
    })

    it('ends the Chief of Staff’s list on its General past the conversations it shows', async () => {
        const threads = Array.from({ length: DOCK_CHAT_LIMIT }, (_, index) => conversation(`t-${index}`, 'thread'))
        vi.mocked(listForemanConversations).mockResolvedValue([...threads, conversation('t-old', 'thread'), conversation('f-general', 'general')])
        vi.mocked(selectMany).mockResolvedValue({ data: [], error: null } as never)
        const chats = await listDockChats(COWORKER_DOCK_FOREMAN_ID)
        expect(chats).toHaveLength(DOCK_CHAT_LIMIT + 1)
        expect(chats.at(-1)).toMatchObject({ id: 'f-general', kind: 'general' })
        expect(chats.some(chat => chat.id === 't-old')).toBe(false)
    })

    it('reads nothing more for a Chief of Staff without conversations', async () => {
        vi.mocked(listForemanConversations).mockResolvedValue([])
        expect(await listDockChats(COWORKER_DOCK_FOREMAN_ID)).toEqual([])
        expect(selectMany).not.toHaveBeenCalled()
    })
})
