// @vitest-environment happy-dom
import { COWORKER_DOCK_FOREMAN_ID, DESKTOP_SHELL_API_VERSION, type CoworkerDockView } from '@rerun/contracts'
import { MotionGlobalConfig } from 'motion/react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: { agents: [] }) => unknown) => select({ agents: [] }) }))
vi.mock('@/app/api/_actions/dock-chat.actions', () => ({ listDockChatsAction: vi.fn(async () => []) }))

const { CoworkerDock } = await import('./CoworkerDock')

let container: HTMLDivElement
let root: Root

const shellDock = { open: vi.fn(), setFocusable: vi.fn() }

// The dock window has no board of its own: what it draws is only what the shell hands it.
async function renderDock(view: CoworkerDockView, capabilities: string[] = ['coworkerDock']) {
    window.rerunShell = {
        apiVersion: DESKTOP_SHELL_API_VERSION,
        capabilities,
        coworkerDock: { get: async () => view, onChange: () => () => {}, setInteractive: () => {}, setInteractiveRegions: () => {}, ...shellDock },
    } as unknown as typeof window.rerunShell
    await act(async () => root.render(createElement(CoworkerDock)))
}

const withForeman: CoworkerDockView = {
    state: {
        coworkers: [
            { id: COWORKER_DOCK_FOREMAN_ID, name: 'Chief of Staff', mood: 'idle', pending: 0 },
            { id: 'scout', name: 'Scout', mood: 'idle', pending: 0 },
        ],
        createBlockedReason: null,
    },
    edge: 'right',
    collapsed: false,
    y: 0.5,
    maxHeight: null,
}

async function clickForeman() {
    const button = container.querySelector('[data-dock-foreman]')?.closest('button')
    await act(async () => button?.click())
}

const buddyOf = (id: string) => container.querySelector(`[data-coworker="${id}"]`)

// happy-dom rejects the animation the card leaves on when it unmounts.
MotionGlobalConfig.skipAnimations = true

beforeEach(() => {
    vi.clearAllMocks()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
})

afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    delete window.rerunShell
})

describe('CoworkerDock', () => {
    it('dresses each buddy in the look its coworker was given, and leaves the others hashed', async () => {
        await renderDock({
            state: {
                coworkers: [
                    { id: 'dressed', name: 'Dressed', mood: 'idle', pending: 0, look: { eyes: 'heart', mouth: 'cat', color: '#00b862', material: 'fluffy' } },
                    { id: 'plain', name: 'Plain', mood: 'idle', pending: 0 },
                ],
                createBlockedReason: null,
            },
            edge: 'right',
            collapsed: false,
            y: 0.5,
            maxHeight: null,
        })

        expect(buddyOf('dressed')?.querySelector('svg')).not.toBeNull()
        expect(buddyOf('dressed')?.innerHTML).toContain('#00b862')
        expect(buddyOf('dressed')?.innerHTML).toContain('feTurbulence')
        expect(buddyOf('plain')?.innerHTML).not.toContain('feTurbulence')
    })

    it('keeps the hashed look for a look this page cannot draw', async () => {
        await renderDock({
            state: {
                coworkers: [{ id: 'newer', name: 'Newer', mood: 'idle', pending: 0, look: { eyes: 'heart', mouth: 'cat', color: '#00b862', material: 'velvet' } as never }],
                createBlockedReason: null,
            },
            edge: 'right',
            collapsed: false,
            y: 0.5,
            maxHeight: null,
        })

        expect(buddyOf('newer')?.querySelector('svg')).not.toBeNull()
        expect(buddyOf('newer')?.innerHTML).not.toContain('#00b862')
    })

    it('opens the Chief of Staff’s card on the dock, without bringing the app up', async () => {
        await renderDock(withForeman, ['coworkerDock', 'coworkerDockNotes'])
        await clickForeman()
        expect(shellDock.open).not.toHaveBeenCalled()
        expect(shellDock.setFocusable).toHaveBeenLastCalledWith(true)
    })

    it('opens the Chief of Staff in the app from a shell without the notes', async () => {
        await renderDock(withForeman)
        await clickForeman()
        expect(shellDock.open).toHaveBeenCalledWith(COWORKER_DOCK_FOREMAN_ID)
    })
})
