// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionHistoryEntry } from '@/app/api/_services/conversation.service'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

const archiveConversationAction = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })))
const conversationsDeletableAction = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/app/api/_actions/session.actions', () => ({ archiveConversationAction, restoreConversationAction: vi.fn(async () => ({ ok: true })), deleteConversationAction: vi.fn(), conversationsDeletableAction }))
vi.mock('@/stores/unseen-runs.store', () => ({ useUnseenRunsStore: (select: (state: unknown) => unknown) => select({ markSeen: vi.fn() }) }))
vi.mock('@/components/dialogs/ConfirmDialog', () => ({ ConfirmDialog: () => null }))

const { useThreadArchive } = await import('./ThreadArchive')

const entry = (id: string, archivedAt: string | null = null): SessionHistoryEntry => ({
    id,
    agentId: 'a',
    engineSessionId: `engine-${id}`,
    title: `${id} title`,
    status: 'idle',
    updatedAt: '2026-12-02T10:00:00Z',
    source: 'dashboard',
    originAgentId: null,
    originAgentName: null,
    automationName: null,
    outcome: null,
    kind: 'thread',
    createdAt: '2026-12-02T10:00:00Z',
    firstMessage: null,
    archivedAt,
})

type Hook = ReturnType<typeof useThreadArchive>
let hook: Hook
function Harness({ live, archived }: { live: SessionHistoryEntry[]; archived: SessionHistoryEntry[] }) {
    hook = useThreadArchive({ live, archived, archivedTotal: archived.length })
    return null
}

let container: HTMLDivElement
let root: Root
const draw = (live: SessionHistoryEntry[], archived: SessionHistoryEntry[]) => act(async () => root.render(createElement(Harness, { live, archived })))
const ids = (entries: SessionHistoryEntry[]) => entries.map(item => item.id)

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    conversationsDeletableAction.mockResolvedValue(true)
    container = document.createElement('div')
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
})

describe('useThreadArchive', () => {
    it('gives the thread back to the server once it agrees, so a restore made elsewhere shows', async () => {
        const thread = entry('t1')
        await draw([thread], [])
        await act(async () => hook.actionsFor(thread).onArchive())
        expect(ids(hook.archived)).toEqual(['t1'])

        // The list read again after the archive: the server now says the same.
        await draw([], [entry('t1', '2026-12-02T10:05:00Z')])
        // Restored from the notice of the thread, outside this list.
        await draw([thread], [])

        expect(ids(hook.live)).toEqual(['t1'])
        expect(hook.archived).toEqual([])
    })

    it('keeps a thread it archived while the list still holds the old answer', async () => {
        const thread = entry('t1')
        await draw([thread], [])
        await act(async () => hook.actionsFor(thread).onArchive())
        await draw([thread], [])
        expect(ids(hook.archived)).toEqual(['t1'])
        expect(hook.isGone('engine-t1')).toBe(true)
    })

    it('says why Delete is off on a machine that cannot delete a thread', async () => {
        conversationsDeletableAction.mockResolvedValue(false)
        await draw([entry('t1')], [])
        expect(hook.actionsFor(entry('t1')).deleteLockedReason).toBe('Update the machine of this workspace to delete threads. You can archive them meanwhile.')
    })

    it('leaves Delete on otherwise', async () => {
        await draw([entry('t1')], [])
        expect(hook.actionsFor(entry('t1')).deleteLockedReason).toBeUndefined()
    })
})
