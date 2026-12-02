// @vitest-environment happy-dom
import type { PinnedModel } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// What the New coworker dialog pins on the coworker it creates: nothing for the workspace default,
// which the coworker then follows, and a level only on a model that takes one.

const TRIALING = { id: 1, subscription_status: 'trialing', is_sandbox: false, rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 2_000_000 }

const mocks = vi.hoisted(() => ({ listAiConnectionsAction: vi.fn() }))

vi.mock('@/app/api/_actions/workspace-connection.actions', () => ({
    listAiConnectionsAction: mocks.listAiConnectionsAction,
    refreshAiConnectionsAction: vi.fn(),
    createAiConnectionAction: vi.fn(),
    deleteAiConnectionAction: vi.fn(),
    setDefaultModelAction: vi.fn(),
    setBackupModelsAction: vi.fn(),
    updateAiConnectionAction: vi.fn(),
    updateAiConnectionKeysAction: vi.fn(),
}))
vi.mock('@/supabase/session/SessionProvider', () => ({
    useSession: () => ({ workspace: TRIALING }),
    useOptionalSession: () => null,
}))
vi.mock('@rerun/analytics/client', () => ({ track: vi.fn() }))
// The list lives beside the chat's picker, whose module reads the board and the Box rights.
vi.mock('@/hooks/useBoxAccess', () => ({ useCanManageAgent: () => true, useCanPickAgentModel: () => true }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: { agents: { id: string }[] }) => unknown) => select({ agents: [] }) }))
vi.mock('@rerun/cloud/billing', async () => ({
    ...(await vi.importActual<object>('@/cloud-oss/billing')),
    BILLING_ENABLED: true,
    rerunCreditTotalMicros: (await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')).rerunCreditTotalMicros,
}))

const connection = (id: string, provider: string, models: string[]) => ({
    id,
    name: id === 'rerun' ? 'Rerun' : 'Claude',
    provider,
    models,
    extraModels: [],
    createdAt: '2026-11-04T10:00:00.000Z',
    connected: true,
    credentialRejected: false,
    planLimits: null,
    cliModels: null,
    providerModels: null,
})

const CLAUDE_DEFAULT = {
    connections: [connection('rerun', 'rerun', ['rerun-max', 'rerun-fast', 'rerun-smart']), connection('claude-1', 'claude', ['claude-sonnet-5-5', 'claude-opus-5-5'])],
    default: { connectionId: 'claude-1', model: 'claude-sonnet-5-5' },
    opencodeOffered: false,
    customOffered: false,
}

let root: Root | null = null
let container: HTMLElement | null = null
let picked: (PinnedModel | null)[] = []

async function settle() {
    for (let i = 0; i < 5; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
}

async function mount(value: PinnedModel | null = null) {
    const { NewAgentModelPicker } = await import('./NewAgentModelPicker')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(NewAgentModelPicker, { value, onChange: next => void picked.push(next) }))
    })
    await settle()
}

async function openPicker() {
    const trigger = container!.querySelector('button')!
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        trigger.click()
    })
    await settle()
}

// By the start of the row: the Workspace default row names its model under its title.
const option = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.startsWith(label))

async function pickModel(label: string) {
    const row = option(label)
    expect(row).toBeDefined()
    await act(async () => row!.click())
    await settle()
}

async function pickEffort(model: string, level: string) {
    const gear = document.querySelector<HTMLButtonElement>(`button[aria-label="Reasoning of ${model}"]`)
    expect(gear).not.toBeNull()
    await act(async () => gear!.click())
    await settle()
    const choice = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => !container!.contains(button) && button.textContent?.startsWith(level) && button.querySelector('svg'))
    expect(choice).toBeDefined()
    await act(async () => choice!.click())
    await settle()
}

// The module-level connections store is re-imported with the picker, so every test reads its own list.
describe('NewAgentModelPicker', { timeout: 20_000 }, () => {
    beforeEach(() => {
        vi.resetModules()
        picked = []
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
    })

    it('stands for the workspace default until a model is picked', async () => {
        await mount()
        expect(container!.querySelector('button')!.getAttribute('aria-label')).toBe('Model: Sonnet 5.5')
        await openPicker()
        expect(option('Workspace default')?.getAttribute('data-checked')).toBe('true')
    })

    it('pins nothing when the workspace default is picked again', async () => {
        await mount({ connectionId: 'claude-1', model: 'claude-opus-5-5' })
        await openPicker()
        await pickModel('Workspace default')
        expect(picked).toEqual([null])
    })

    it('pins the connection and the model of a row, without a level nobody chose', async () => {
        await mount()
        await openPicker()
        await pickModel('Opus 5.5')
        expect(picked).toEqual([{ connectionId: 'claude-1', model: 'claude-opus-5-5' }])
    })

    it('pins the level picked in the Reasoning menu with its model', async () => {
        await mount()
        await openPicker()
        await pickEffort('Opus 5.5', 'High')
        expect(picked.at(-1)).toEqual({ connectionId: 'claude-1', model: 'claude-opus-5-5', effort: 'high' })
    })

    it('offers no level on the Rerun model', async () => {
        await mount()
        await openPicker()
        const gears = [...document.querySelectorAll('button[aria-label^="Reasoning of"]')].map(button => button.getAttribute('aria-label'))
        expect(gears).toEqual(['Reasoning of Sonnet 5.5', 'Reasoning of Opus 5.5'])
    })

    it('keeps the level on the picked row only', async () => {
        await mount({ connectionId: 'claude-1', model: 'claude-opus-5-5', effort: 'high' })
        expect(container!.querySelector('button')!.getAttribute('aria-label')).toContain('High')
        await openPicker()
        expect(option('Opus 5.5')?.textContent).toContain('High')
        expect(option('Sonnet 5.5')?.textContent).not.toContain('High')
        await pickModel('Sonnet 5.5')
        expect(picked).toEqual([{ connectionId: 'claude-1', model: 'claude-sonnet-5-5' }])
    })
})
