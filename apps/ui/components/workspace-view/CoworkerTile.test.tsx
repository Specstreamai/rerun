// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IsoAgent } from '@/lib/board/types'
import type { CoworkerPreview } from '@/stores/coworker-previews.store'

// The menu reads the Boxes from the board; the tile itself does not.
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: { spaces: never[] }) => unknown) => select({ spaces: [] }) }))
const access = vi.hoisted(() => ({ canManage: true }))
vi.mock('@/hooks/useBoxAccess', () => ({ useCanManageAgent: () => access.canManage, useManageableSpaceIds: () => new Set() }))
vi.mock('@rerun/ui/iso-grid', () => ({ AgentBuddy: ({ mood }: { mood: string }) => createElement('span', { 'data-mood': mood }) }))

const { CoworkerTile } = await import('@/components/workspace-view/CoworkerTile')

const agent = (patch: Partial<IsoAgent> = {}): IsoAgent => ({ id: 'a1', name: 'Scout', handle: 'scout', description: 'Finds leads', templateId: null, status: 'idle', position: { col: 1, row: 1 }, workspaceId: 7, spaceId: 's1', disabledAt: null, disabledReason: null, ...patch })
const preview = (patch: Partial<CoworkerPreview> = {}): CoworkerPreview => ({ sessionId: 's1', title: 'Q4 prospects', status: 'idle', updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(), lastMessage: null, ...patch })

let container: HTMLDivElement
let root: Root
const onOpen = vi.fn()
const actions = { onNewConversation: vi.fn(), onAllConversations: vi.fn(), onOpenCard: vi.fn(), onDuplicate: vi.fn(), onMoveToBox: vi.fn(), onDelete: vi.fn() }

async function render(props: { agent?: IsoAgent; preview?: CoworkerPreview; selected?: boolean; unseen?: boolean }) {
    await act(async () => root.render(createElement(CoworkerTile, { agent: props.agent ?? agent(), preview: props.preview, viewerId: 'me', selected: props.selected ?? false, unseen: props.unseen ?? false, onOpen, actions })))
}

const text = () => container.textContent ?? ''
const lineOf = (content: string) => [...container.querySelectorAll('span')].findLast(span => span.textContent === content)
const dots = () => container.querySelectorAll('.rounded-full.size-2')
const statusDot = (label: string) => container.querySelector(`[role="img"][aria-label="${label}"] .size-2`)

beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    onOpen.mockReset()
    actions.onDelete.mockReset()
    access.canManage = true
})

afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
})

describe('CoworkerTile', () => {
    it('shows the name, when it last spoke and its latest conversation', async () => {
        await render({ preview: preview() })
        expect(text()).toContain('Scout')
        expect(text()).toContain('5m')
        expect(lineOf('Q4 prospects')?.className).toContain('text-muted-foreground')
        expect(dots()).toHaveLength(0)
    })

    it('shows the last message, "You:" only in front of the reader\'s own', async () => {
        await render({ preview: preview({ lastMessage: { text: 'Three new leads', from: 'agent', authorId: null } }) })
        expect(lineOf('Three new leads')).toBeDefined()
        await render({ preview: preview({ lastMessage: { text: 'Find leads', from: 'user', authorId: 'me' } }) })
        expect(lineOf('You: Find leads')).toBeDefined()
        await render({ preview: preview({ lastMessage: { text: 'Find leads', from: 'user', authorId: 'teammate' } }) })
        expect(lineOf('Find leads')).toBeDefined()
        expect(text()).not.toContain('You:')
    })

    it('falls back to the description, with no time, for a coworker nobody talked to', async () => {
        await render({})
        expect(lineOf('Finds leads')).toBeDefined()
        expect(text()).not.toMatch(/\d+m/)
    })

    it('keeps the line of a paused coworker as it reads at rest, draws it asleep and says it is paused in a grey dot', async () => {
        await render({ agent: agent({ disabledAt: '2026-11-01T00:00:00Z', status: 'waiting_human' }), preview: preview() })
        expect(lineOf('Q4 prospects')?.className).toContain('text-muted-foreground')
        expect(container.querySelector('[data-mood="asleep"]')).not.toBeNull()
        expect(dots()).toHaveLength(1)
        expect(statusDot('Paused')?.className).toContain('bg-muted-foreground/40')
    })

    it('marks a waiting coworker with an orange dot, its line unchanged', async () => {
        await render({ agent: agent({ status: 'waiting_human' }), preview: preview({ title: 'Approve the renewal' }) })
        expect(lineOf('Approve the renewal')?.className).toContain('text-muted-foreground')
        expect(statusDot('Waiting for you')?.className).toContain('bg-attention')
    })

    it('marks an unseen result with the brand dot, and lets a waiting request win', async () => {
        await render({ preview: preview(), unseen: true })
        expect(dots()[0]?.className).toContain('bg-brand')
        await render({ agent: agent({ status: 'waiting_human' }), preview: preview(), unseen: true })
        expect(dots()).toHaveLength(1)
        expect(dots()[0]?.className).toContain('bg-attention')
    })

    it('shows an unseen result in front of the grey dot of a coworker asleep or paused', async () => {
        await render({ agent: agent({ status: 'offline' }), preview: preview() })
        expect(statusDot('Asleep')?.className).toContain('bg-muted-foreground/40')
        await render({ agent: agent({ status: 'offline' }), preview: preview(), unseen: true })
        expect(dots()).toHaveLength(1)
        expect(dots()[0]?.className).toContain('bg-brand')
        await render({ agent: agent({ disabledAt: '2026-11-01T00:00:00Z' }), preview: preview(), unseen: true })
        expect(dots()).toHaveLength(1)
        expect(dots()[0]?.className).toContain('bg-brand')
    })

    it('says something went wrong in a red dot', async () => {
        await render({ agent: agent({ status: 'error' }), preview: preview() })
        expect(lineOf('Q4 prospects')).toBeDefined()
        expect(statusDot('Something went wrong')?.className).toContain('bg-destructive')
    })

    it('says a coworker works in a green dot, an unseen result behind it', async () => {
        await render({ agent: agent({ status: 'working' }), preview: preview(), unseen: true })
        expect(lineOf('Q4 prospects')).toBeDefined()
        expect(dots()).toHaveLength(1)
        expect(statusDot('Working')?.className).toContain('bg-success')
    })

    it('opens the coworker on a click and says which one is open', async () => {
        await render({ selected: true, preview: preview() })
        const open = container.querySelector<HTMLButtonElement>('button[aria-current="true"]')
        expect(open).not.toBeNull()
        await act(async () => open!.click())
        expect(onOpen).toHaveBeenCalledOnce()
    })

    it('offers its actions behind a button named after the coworker', async () => {
        await render({ preview: preview() })
        expect(container.querySelector('button[aria-label="More for Scout"]')).not.toBeNull()
    })

    it('deletes the coworker from its menu', async () => {
        await render({ preview: preview() })
        await openMoreMenu()
        const remove = menuItem('Delete')
        expect(remove?.getAttribute('data-variant')).toBe('destructive')
        await act(async () => remove!.click())
        expect(actions.onDelete).toHaveBeenCalledOnce()
    })

    it('keeps the deletion visible but disabled for someone who does not manage the Box', async () => {
        access.canManage = false
        await render({ preview: preview() })
        await openMoreMenu()
        expect(menuItem('Delete')?.hasAttribute('data-disabled')).toBe(true)
    })
})

async function openMoreMenu() {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="More for Scout"]')!
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    })
}

const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)
