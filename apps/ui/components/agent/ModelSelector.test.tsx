// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The picker writes the model the conversation sends with its messages. One it writes on its own pins
// the conversation: a workspace running on Claude ended up spending its Rerun credit, and being told
// it was used up, after a single failed read of the agent.

const TRIALING = { id: 1, subscription_status: 'trialing', is_sandbox: false, rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 2_000_000 }

const mocks = vi.hoisted(() => ({ getAgentContextAction: vi.fn(), listAiConnectionsAction: vi.fn(), updateAgentConfigAction: vi.fn(), canManage: true, boardAgentIds: [] as string[], workspace: null as Record<string, unknown> | null, toastError: vi.fn() }))

vi.mock('@/app/api/_actions/agent.actions', () => ({ getAgentContextAction: mocks.getAgentContextAction, updateAgentConfigAction: mocks.updateAgentConfigAction }))
vi.mock('@/app/api/_actions/workspace-connection.actions', () => ({
    listAiConnectionsAction: mocks.listAiConnectionsAction,
    refreshAiConnectionsAction: vi.fn(),
    createAiConnectionAction: vi.fn(),
    deleteAiConnectionAction: vi.fn(),
    setDefaultModelAction: vi.fn(),
    updateAiConnectionAction: vi.fn(),
    updateAiConnectionKeysAction: vi.fn(),
}))
vi.mock('@/supabase/session/SessionProvider', () => ({
    useSession: () => ({ workspace: mocks.workspace ?? TRIALING }),
    useOptionalSession: () => null,
}))
vi.mock('@rerun/analytics/client', () => ({ track: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
// Rerun Cloud's credit, whatever the build resolves @rerun/cloud/billing to.
vi.mock('@rerun/cloud/billing', async () => ({
    ...(await vi.importActual<object>('@/cloud-oss/billing')),
    BILLING_ENABLED: true,
    rerunCreditTotalMicros: (await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')).rerunCreditTotalMicros,
}))
vi.mock('@/hooks/useBoxAccess', () => ({ useCanPickAgentModel: (agentId: string) => mocks.canManage || !mocks.boardAgentIds.includes(agentId) }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: (select: (state: { agents: { id: string }[] }) => unknown) => select({ agents: mocks.boardAgentIds.map(id => ({ id })) }) }))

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

const modelContext = (model: Record<string, unknown>) => ({ model: { connectionId: null, model: null, effort: null, resolvedConnectionId: null, resolvedModel: null, loaded: true, ...model }, setup: null })
const FAILED_READ = modelContext({ loaded: false })
const FOLLOWS_CLAUDE = modelContext({ resolvedConnectionId: 'claude-1', resolvedModel: 'claude-sonnet-5-5' })

let root: Root | null = null
let container: HTMLElement | null = null

async function settle() {
    for (let i = 0; i < 5; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
}

// happy-dom cancels the Web Animations motion starts, and vitest reports each cancel as an error.
async function skipAnimations() {
    const { MotionGlobalConfig } = await import('motion')
    MotionGlobalConfig.skipAnimations = true
}

async function mount(agentId: string, onReadyChange?: (ready: boolean) => void, props: { pickerKey?: string; onPicked?: () => void; conversationId?: string } = {}) {
    const { ModelSelector } = await import('@/components/agent/ModelSelector')
    await skipAnimations()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(ModelSelector, { agentId, agentName: 'Ava', onReadyChange, ...props }))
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

async function pickModel(label: string) {
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes(label))
    expect(option).toBeDefined()
    await act(async () => option!.click())
    await settle()
}

// What the next message of the chat would send on top of the coworker's own model.
async function carried(agentId: string, conversationId?: string) {
    const { readAgentModel } = await import('@/hooks/useAgentModel')
    return readAgentModel(agentId, conversationId)
}

// Each test imports ModelSelector afresh after vi.resetModules(), its whole module graph with it: on a
// loaded machine that alone can pass vitest's default 5 s.
const REIMPORT_TIMEOUT = { timeout: 20_000 }

describe('ModelSelector override', REIMPORT_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockReset()
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
    })

    it('writes nothing for an agent that follows a usable Box default', async () => {
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        const onReadyChange = vi.fn()
        await mount('follows', onReadyChange)
        expect(await carried('follows')).toEqual({})
        expect(onReadyChange).toHaveBeenLastCalledWith(true)
    })

    it('writes nothing after a failed read of the agent', async () => {
        mocks.getAgentContextAction.mockResolvedValueOnce(FAILED_READ).mockResolvedValue(FOLLOWS_CLAUDE)
        await mount('flaky')
        expect(await carried('flaky')).toEqual({})
    })

    it('leaves an agent following the Box alone when the picker cannot show what the engine resolved', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ resolvedConnectionId: 'rerun', resolvedModel: 'rerun-fast' }))
        const onReadyChange = vi.fn()
        await mount('hidden-default', onReadyChange)
        expect(await carried('hidden-default')).toEqual({})
        expect(onReadyChange).toHaveBeenLastCalledWith(true)
    })

    it('repoints a pin that no longer resolves at the Box default, not at Rerun', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'gone', model: 'gpt-6-astra', resolvedConnectionId: 'gone', resolvedModel: 'gpt-6-astra' }))
        await mount('stale-pin')
        expect(await carried('stale-pin')).toEqual({ connectionId: 'claude-1', model: 'claude-sonnet-5-5', effort: null })
    })
})

// What a coworker runs is managed through its Box: someone who only uses it sees every row greyed.
describe('ModelSelector rights', REIMPORT_TIMEOUT, () => {
    const modelRows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(item => /Sonnet 5.5|Opus 5.5|Workspace default/.test(item.textContent ?? ''))

    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
        mocks.canManage = true
        mocks.boardAgentIds = []
    })

    it('greys every row for someone who only uses the coworker', async () => {
        mocks.canManage = false
        mocks.boardAgentIds = ['used']
        await mount('used')
        await openPicker()
        expect(modelRows().length).toBeGreaterThan(2)
        for (const row of modelRows()) expect(row.getAttribute('aria-disabled')).toBe('true')
    })

    // A model the Grok plan refuses: someone who cannot change the coworker's model is not sent to a
    // list where every row is greyed.
    it.each([
        [true, 'Pick another model below.'],
        [false, 'Only an admin or a manager of this Box can pick another model.'],
    ])('words a refused model for someone who can manage the coworker: %s', async (canManage, ending) => {
        mocks.canManage = canManage
        mocks.boardAgentIds = ['refused']
        const grok = { ...connection('grok-1', 'grok', ['grok-a', 'grok-b']), cliModels: { models: ['grok-a'], version: null, outdated: false, capturedAt: '2026-12-01T10:00:00.000Z' } }
        mocks.listAiConnectionsAction.mockResolvedValue({ ...CLAUDE_DEFAULT, connections: [...CLAUDE_DEFAULT.connections, grok] })
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'grok-1', model: 'grok-b', resolvedConnectionId: 'grok-1', resolvedModel: 'grok-b' }))
        const onRefusedModelChange = vi.fn()
        const { ModelSelector } = await import('@/components/agent/ModelSelector')
        await skipAnimations()
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => root!.render(createElement(ModelSelector, { agentId: 'refused', agentName: 'Ava', onRefusedModelChange })))
        await settle()
        expect(onRefusedModelChange).toHaveBeenLastCalledWith(expect.stringMatching(new RegExp(`Not in your Grok plan\\. ${ending.replace('.', '\\.')}$`)))
    })

    it('leaves the rows open to a manager, with no star anywhere', async () => {
        mocks.boardAgentIds = ['managed']
        await mount('managed')
        await openPicker()
        for (const row of modelRows()) expect(row.getAttribute('aria-disabled')).not.toBe('true')
        expect(document.querySelector('button[aria-label*="default"]')).toBeNull()
    })
})

// A model picked in the chat is the coworker's, in every conversation and on every device (RER-624):
// the pill confirms it, and a save the engine refuses puts the coworker back.
describe("ModelSelector picks the coworker's model", REIMPORT_TIMEOUT, () => {
    const PINNED_SONNET = modelContext({ connectionId: 'claude-1', model: 'claude-sonnet-5-5', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-sonnet-5-5' })
    const PINNED_OPUS = modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' })
    const pill = () => container!.querySelector('button')!
    const announced = () => container!.querySelector('[aria-live="polite"]')!.textContent

    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(PINNED_SONNET)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
        mocks.toastError.mockReset()
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
    })

    function closeChat() {
        act(() => root?.unmount())
        root = null
        container?.remove()
    }

    it('saves the pick as the coworker model, and every chat opens on it', async () => {
        await mount('coworker', undefined, { conversationId: 'session-a' })
        await openPicker()
        await pickModel('Opus 5.5')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('coworker', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude' })
        expect(await carried('coworker', 'session-a')).toEqual({})
        expect(pill().textContent).toContain('Opus 5.5')
        closeChat()

        mocks.getAgentContextAction.mockResolvedValue(PINNED_OPUS)
        await mount('coworker', undefined, { conversationId: 'session-b' })
        expect(pill().textContent).toContain('Opus 5.5')
        expect(await carried('coworker', 'session-b')).toEqual({})
    })

    it('says "Default for" the coworker once saved, then the model again', async () => {
        await mount('coworker', undefined, { conversationId: 'session-a' })
        expect(announced()).toBe('')
        await openPicker()
        await pickModel('Opus 5.5')
        expect(announced()).toBe('Default for Ava')
        expect(pill().className).toContain('bg-brand/10')
        await act(async () => new Promise(resolve => setTimeout(resolve, 2700)))
        expect(announced()).toBe('')
        expect(pill().className).not.toContain('bg-brand/10')
    })

    it('restarts the confirmation on a burst of picks instead of stacking one per pick', async () => {
        await mount('coworker', undefined, { conversationId: 'session-a' })
        for (const model of ['Opus 5.5', 'Sonnet 5.5', 'Opus 5.5']) {
            await openPicker()
            const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(item => item.textContent?.includes(model)).at(-1)!
            await act(async () => option.click())
            await settle()
        }
        expect(container!.querySelectorAll('[aria-live]')).toHaveLength(1)
        // Once in the pill, once in what is announced.
        expect(pill().textContent!.split('Default for Ava')).toHaveLength(3)
        expect(announced()).toBe('Default for Ava')
    })

    it('carries the pick in the chat while the engine saves it', async () => {
        let answer!: (result: { success: boolean }) => void
        mocks.updateAgentConfigAction.mockReturnValue(new Promise(resolve => (answer = resolve)))
        await mount('coworker', undefined, { conversationId: 'session-a' })
        await openPicker()
        await pickModel('Opus 5.5')
        expect(pill().textContent).toContain('Opus 5.5')
        expect((await carried('coworker', 'session-a')).model).toBe('claude-opus-5-5')
        expect(announced()).toBe('')

        await act(async () => answer({ success: true }))
        await settle()
        expect(await carried('coworker', 'session-a')).toEqual({})
        expect(announced()).toBe('Default for Ava')
    })

    it('puts the coworker back, says why and confirms nothing when the engine refuses', async () => {
        mocks.updateAgentConfigAction.mockResolvedValue({ success: false, error: 'Only a manager can change this' })
        await mount('coworker', undefined, { conversationId: 'session-a' })
        await openPicker()
        await pickModel('Opus 5.5')
        expect(pill().textContent).toContain('Sonnet 5.5')
        expect(await carried('coworker', 'session-a')).toEqual({})
        expect(announced()).toBe('')
        expect(mocks.toastError).toHaveBeenCalledWith('Only a manager can change this')
    })

    it('puts the coworker back when the save never reaches the server', async () => {
        mocks.updateAgentConfigAction.mockRejectedValue(new Error('network'))
        await mount('coworker', undefined, { conversationId: 'session-a' })
        await openPicker()
        await pickModel('Opus 5.5')
        expect(pill().textContent).toContain('Sonnet 5.5')
        expect(mocks.toastError).toHaveBeenCalledTimes(1)
    })

    it('keeps a later pick when an earlier save is refused', async () => {
        let refuse!: (result: { success: boolean }) => void
        mocks.updateAgentConfigAction.mockReturnValueOnce(new Promise(resolve => (refuse = resolve))).mockResolvedValueOnce({ success: true })
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        await mount('coworker', undefined, { conversationId: 'session-a' })
        await openPicker()
        await pickModel('Opus 5.5')
        await openPicker()
        // "Workspace default" names Sonnet above its own row.
        const sonnet = [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(item => item.textContent?.includes('Sonnet 5.5')).at(-1)!
        await act(async () => sonnet.click())
        await settle()
        await act(async () => refuse({ success: false }))
        await settle()
        expect(pill().textContent).toContain('Sonnet 5.5')
        expect(pill().textContent).not.toContain('Default ·')
    })
})

// The session of a new chat comes with the answer to its first message, or for General through the
// hub's realtime channel first. A pick made before it is the coworker's model all the same.
describe('ModelSelector when a new chat opens its session', REIMPORT_TIMEOUT, () => {
    const DEAD_PIN = modelContext({ connectionId: 'gone', model: 'gpt-6-astra', resolvedConnectionId: 'gone', resolvedModel: 'gpt-6-astra' })
    const pill = () => container!.querySelector('button')!.textContent

    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockReset()
        mocks.getAgentContextAction.mockResolvedValue(DEAD_PIN)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
    })

    async function mountTabs() {
        const { ModelSelector } = await import('@/components/agent/ModelSelector')
        const { draftConversationId } = await import('@/hooks/useAgentModel')
        const { useSessionTabs } = await import('@/hooks/useSessionTabs')
        await skipAnimations()
        let tabs!: ReturnType<typeof useSessionTabs>
        function Panel() {
            tabs = useSessionTabs('coworker')
            const tab = tabs.tabs[tabs.activeIndex]
            return createElement(ModelSelector, { key: tab.uid, agentId: 'coworker', agentName: 'Ava', conversationId: tab.id ?? draftConversationId(tab.uid) })
        }
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => root!.render(createElement(Panel)))
        await settle()
        return () => tabs
    }

    it('saves a pick made in a new thread as the coworker model', async () => {
        const tabs = await mountTabs()
        await act(async () => tabs().createNew())
        await settle()
        await openPicker()
        await pickModel('Opus 5.5')
        await act(async () => tabs().updateTabByUid(tabs().tabs[1].uid, 'session-a'))
        await settle()
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('coworker', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude' })
        expect(pill()).toContain('Opus 5.5')
    })

    // The first message can open the session before the engine answers: the carry moved with it, and
    // has to be cleared, or put back, where it went.
    async function pickThenOpenSession(answer: { success: boolean }) {
        let respond!: (result: { success: boolean }) => void
        mocks.updateAgentConfigAction.mockReturnValueOnce(new Promise(resolve => (respond = resolve)))
        const tabs = await mountTabs()
        await act(async () => tabs().createNew())
        await settle()
        await openPicker()
        await pickModel('Opus 5.5')
        await act(async () => tabs().updateTabByUid(tabs().tabs[1].uid, 'session-a'))
        await settle()
        expect((await carried('coworker', 'session-a')).model).toBe('claude-opus-5-5')
        await act(async () => respond(answer))
        await settle()
    }

    it('clears the carry in the session a new chat opened while the pick was being saved', async () => {
        await pickThenOpenSession({ success: true })
        expect(await carried('coworker', 'session-a')).toEqual({})
        expect(pill()).toContain('Opus 5.5')
    })

    it('puts the coworker back in that session when the save is refused', async () => {
        await pickThenOpenSession({ success: false })
        expect((await carried('coworker', 'session-a')).model).not.toBe('claude-opus-5-5')
        expect(pill()).not.toContain('Opus 5.5')
    })

    it('saves a pick made in General before its session opens', async () => {
        const tabs = await mountTabs()
        await openPicker()
        await pickModel('Opus 5.5')
        await act(async () => tabs().setGeneralSessionId('general-row'))
        await act(async () => tabs().updateTabByUid(tabs().tabs[0].uid, 'general-row'))
        await settle()
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledTimes(1)
        expect(pill()).toContain('Opus 5.5')
    })
})

// The usage limit notice opens the picker so the stopped turn goes on with the model picked there.
// Any other way of changing the model must not send a turn the user never asked for.
describe('ModelSelector opened by a notice', REIMPORT_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
    })

    async function requestPicker(pickerKey: string) {
        const { useModelPickerStore } = await import('@/stores/model-picker.store')
        await act(async () => useModelPickerStore.getState().request(pickerKey))
        await settle()
    }

    it('says a model was picked in a picker the notice opened', async () => {
        const onPicked = vi.fn()
        await mount('noticed', undefined, { pickerKey: 'tab-1', onPicked })
        await requestPicker('tab-1')
        await pickModel('Opus 5.5')
        expect(onPicked).toHaveBeenCalledTimes(1)
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('noticed', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude' })
    })

    it('waits for the coworker to follow the Box before saying the Box default was picked', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' }))
        let saveConfig!: (result: { success: boolean }) => void
        mocks.updateAgentConfigAction.mockReturnValue(new Promise(resolve => (saveConfig = resolve)))
        const onPicked = vi.fn()
        await mount('pinned', undefined, { pickerKey: 'tab-1', onPicked })
        await requestPicker('tab-1')
        await pickModel('Workspace default')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('pinned', { connectionId: null, provider: null, model: null })
        expect(onPicked).not.toHaveBeenCalled()
        await act(async () => saveConfig({ success: true }))
        await settle()
        expect(onPicked).toHaveBeenCalledTimes(1)
    })

    it('stays quiet for a model picked in a picker opened by hand', async () => {
        const onPicked = vi.fn()
        await mount('by-hand', undefined, { pickerKey: 'tab-1', onPicked })
        await openPicker()
        await pickModel('Opus 5.5')
        expect(onPicked).not.toHaveBeenCalled()
    })

    it('stays quiet when the notice picker closes without a pick and a model is picked later', async () => {
        const onPicked = vi.fn()
        await mount('dismissed', undefined, { pickerKey: 'tab-1', onPicked })
        await requestPicker('tab-1')
        await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
        await settle()
        expect(document.querySelector('[role="option"]')).toBeNull()
        await openPicker()
        await pickModel('Opus 5.5')
        expect(onPicked).not.toHaveBeenCalled()
    })

    it('stays quiet when it repoints a pin that no longer resolves', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'gone', model: 'gpt-6-astra', resolvedConnectionId: 'gone', resolvedModel: 'gpt-6-astra' }))
        const onPicked = vi.fn()
        await mount('repointed', undefined, { pickerKey: 'tab-1', onPicked })
        expect(await carried('repointed')).toEqual({ connectionId: 'claude-1', model: 'claude-sonnet-5-5', effort: null })
        expect(onPicked).not.toHaveBeenCalled()
    })
})

// The settings icon of a model row opens the Reasoning submenu; a level picked there picks the row
// with it. A model that takes no effort (the Rerun tiers) has no icon at all.
describe('ModelSelector reasoning effort', REIMPORT_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
    })

    const pill = () => container!.querySelector('button')!.textContent

    async function pickEffort(model: string, level: string) {
        const gear = document.querySelector<HTMLButtonElement>(`button[aria-label="Reasoning of ${model}"]`)
        expect(gear).not.toBeNull()
        await act(async () => gear!.click())
        await settle()
        const option = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => !container!.contains(button) && button.textContent?.startsWith(level) && button.querySelector('svg'))
        expect(option).toBeDefined()
        await act(async () => option!.click())
        await settle()
    }

    it('offers a level on the Claude models and none on the Rerun tiers', async () => {
        await mount('icons')
        await openPicker()
        const gears = [...document.querySelectorAll('button[aria-label^="Reasoning of"]')].map(button => button.getAttribute('aria-label'))
        expect(gears).toEqual(['Reasoning of Sonnet 5.5', 'Reasoning of Opus 5.5'])
    })

    it('saves the model with the level as the coworker model, and the pill says it', async () => {
        await mount('high')
        await openPicker()
        await pickEffort('Opus 5.5', 'High')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('high', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude', effort: 'high' })
        expect(pill()).toContain('Opus 5.5 · High')
    })

    it("lists the model's native levels, and saves the one picked as the coworker's", async () => {
        await mount('native-levels')
        await openPicker()
        await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Reasoning of Opus 5.5"]')!.click())
        await settle()
        const menu = [...document.querySelectorAll('p')].find(title => title.textContent === 'Reasoning')!.parentElement!
        const levels = [...menu.querySelectorAll('button')].map(button => button.querySelector('span')?.textContent)
        expect(levels).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max'])
        const max = [...menu.querySelectorAll<HTMLButtonElement>('button')].find(button => button.querySelector('span')?.textContent === 'Max')!
        await act(async () => max.click())
        await settle()
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('native-levels', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude', effort: 'max' })
        expect(pill()).toContain('Opus 5.5 · Max')
    })

    // The level sits by the model's name: in the settings button it widened it out of the column the
    // other rows keep it in.
    it('writes the picked level by the name, not in the settings button', async () => {
        await mount('level-label')
        await openPicker()
        await pickEffort('Opus 5.5', 'High')
        await openPicker()
        const gear = document.querySelector<HTMLButtonElement>('button[aria-label="Reasoning of Opus 5.5"]')!
        expect(gear.textContent).toBe('')
        expect(gear.closest('[data-slot="command-item"]')!.textContent).toContain('High')
    })

    // An engine older than the setting answers 403 to the field on the Chief of Staff.
    it('sends no effort on the Default level when none was saved, and keeps the bare name', async () => {
        await mount('default-level')
        await openPicker()
        await pickEffort('Opus 5.5', 'Default')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('default-level', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude' })
        expect(pill()).not.toContain('·')
    })

    it('clears a saved level when Default is picked', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', effort: 'low', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' }))
        await mount('unlevel')
        await openPicker()
        await pickEffort('Opus 5.5', 'Default')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('unlevel', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude', effort: null })
    })

    it("shows the coworker's own level when the conversation picked nothing", async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', effort: 'low', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' }))
        await mount('pinned-level')
        expect(pill()).toContain('Opus 5.5 · Low')
        expect(await carried('pinned-level')).toEqual({})
    })
})

// A lifetime plan carries no Rerun credit: its Rerun models stay in sight, greyed with the reason,
// instead of running into a refusal that says the credit ran out (RER-498).
describe('ModelSelector on a plan without Rerun credit', REIMPORT_TIMEOUT, () => {
    const rerunRows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(item => /rerun/i.test(item.getAttribute('data-value') ?? ''))

    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
    })
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        container?.remove()
        mocks.workspace = null
    })

    it('greys the Rerun models of a lifetime workspace', async () => {
        mocks.workspace = { id: 1, plan: 'lifetime', subscription_status: 'active', is_sandbox: false, rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0 }
        await mount('lifetime')
        await openPicker()
        expect(rerunRows().length).toBeGreaterThan(0)
        for (const row of rerunRows()) expect(row.getAttribute('aria-disabled')).toBe('true')
        expect(document.body.textContent).toContain('Not included')
    })

    // RER-502: a client of an agency has no plan, only an agency that gave it no credit.
    it('says so in the words of a workspace its organization never gave credit', async () => {
        mocks.workspace = { id: 1, plan: 'organization', organization_id: 'org-nordlys', subscription_status: 'active', is_sandbox: false, rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0 }
        await mount('managed')
        await openPicker()
        const [row] = rerunRows()
        expect(row.getAttribute('aria-disabled')).toBe('true')
        const wrapper = row.closest<HTMLElement>('[tabindex="0"]')!
        await act(async () => wrapper.focus())
        await settle()
        const reason = document.querySelector('[role="tooltip"]')?.textContent ?? ''
        expect(reason).toContain('gave this workspace no credits')
        expect(reason).not.toContain('Your plan')
    })

    it('leaves them open to a workspace that holds some credit', async () => {
        await mount('trialing')
        await openPicker()
        expect(rerunRows().length).toBeGreaterThan(0)
        for (const row of rerunRows()) expect(row.getAttribute('aria-disabled')).not.toBe('true')
    })
})
