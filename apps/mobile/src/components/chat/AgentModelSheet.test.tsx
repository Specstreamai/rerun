import type { AgentModels } from '@rerun/contracts'
import { act, fireEvent, render, screen, within } from '@testing-library/react-native'
import { router } from 'expo-router'
import type { ReactNode } from 'react'
import { Text } from 'react-native'

import type { CoworkerAccess } from '@/auth/access'
import { useModelConfirmation } from '@/data/model-confirmation'

import { AgentModelSheet } from './AgentModelSheet'

const mocks = { fetchAgentModels: jest.fn(), setAgentModel: jest.fn(), access: { access: 'manage', known: true } as CoworkerAccess }

jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() }, useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]) }))
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default)
jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Path: () => null }))
jest.mock('@/api/models', () => ({ fetchAgentModels: (...args: unknown[]) => mocks.fetchAgentModels(...args), setAgentModel: (...args: unknown[]) => mocks.setAgentModel(...args) }))
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ session: { access_token: 'token' }, me: { workspace: { id: 7, role: 'owner' } } }), useIsWorkspaceAdmin: () => true }))
jest.mock('@/data/useCoworkerAccess', () => ({ useCoworkerAccess: () => mocks.access }))
jest.mock('@/components/ui/NativeMenu', () => {
    const { Pressable, Text } = jest.requireActual('react-native')
    const Pass = ({ children }: { children?: ReactNode }) => children ?? null
    const Menu = ({ trigger, children }: { trigger: ReactNode; children?: ReactNode }) => (
        <>
            {trigger}
            {children}
        </>
    )
    const Toggle = ({ label, isOn, onChange }: { label: string; isOn: boolean; onChange: () => void }) => (
        <Pressable onPress={onChange} accessibilityState={{ checked: isOn }}>
            <Text>{label}</Text>
        </Pressable>
    )
    return { NativeMenu: Menu, MenuToggle: Toggle, MenuSection: Pass }
})

const CLAUDE = 'cnx-claude'
const models = (pinned: AgentModels['pinned']): AgentModels => ({
    groups: [
        { connectionId: 'rerun', label: 'Rerun', provider: 'rerun', defaultModel: 'rerun-smart', models: [{ id: 'rerun-smart', label: 'Rerun' }] },
        {
            connectionId: CLAUDE,
            label: 'Claude',
            provider: 'claude',
            defaultModel: 'claude-opus-5-5',
            models: [
                { id: 'claude-opus-5-5', label: 'Opus 5.5' },
                { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
            ],
        },
    ],
    pinned,
    resolved: pinned,
    boxDefault: { connectionId: CLAUDE, model: 'claude-opus-5-5' },
})

const open = async (pinned: AgentModels['pinned']) => {
    mocks.fetchAgentModels.mockResolvedValue(models(pinned))
    await render(<AgentModelSheet agentId="scout" />)
    await act(async () => {})
}

describe('the reasoning effort of the model sheet', () => {
    beforeEach(() => {
        mocks.fetchAgentModels.mockReset()
        mocks.setAgentModel.mockReset().mockResolvedValue(undefined)
        mocks.access = { access: 'manage', known: true }
    })

    it('offers it on a model that takes one, never on Haiku 4.5 nor on Rerun', async () => {
        await open(null)
        expect(screen.getByTestId(`model-effort-${CLAUDE}-claude-opus-5-5`)).toBeTruthy()
        expect(screen.queryByTestId(`model-effort-${CLAUDE}-claude-haiku-4-5`)).toBeNull()
        expect(screen.queryByTestId('model-effort-rerun-rerun-smart')).toBeNull()
    })

    it('pins the model with the level picked for it', async () => {
        await open(null)
        await fireEvent.press(screen.getAllByText('High')[0])
        expect(mocks.setAgentModel).toHaveBeenCalledWith({ accessToken: 'token', workspaceId: 7 }, 'scout', { connectionId: CLAUDE, model: 'claude-opus-5-5', effort: 'high' })
    })

    it("lists the model's native levels, up to Max on Opus 5.5", async () => {
        await open(null)
        expect(screen.getAllByText(/^(Default|Low|Medium|High|Extra high|Max|Ultra)$/).map(node => node.props.children)).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max'])
        await fireEvent.press(screen.getByText('Max'))
        expect(mocks.setAgentModel.mock.lastCall?.[2]).toEqual({ connectionId: CLAUDE, model: 'claude-opus-5-5', effort: 'max' })
    })

    it('shows the level pinned on its row, and ticks it in the menu', async () => {
        await open({ connectionId: CLAUDE, model: 'claude-opus-5-5', effort: 'high' })
        expect(screen.getByTestId(`model-${CLAUDE}-claude-opus-5-5`)).toHaveTextContent(/High/)
        expect(screen.getAllByText('High')[1].parent?.props.accessibilityState).toEqual({ checked: true })
    })

    it('keeps a tap on the row free of any level, so the engine decides as before', async () => {
        await open(null)
        await fireEvent.press(screen.getByTestId(`model-${CLAUDE}-claude-opus-5-5`))
        expect(mocks.setAgentModel.mock.lastCall?.[2]).toEqual({ connectionId: CLAUDE, model: 'claude-opus-5-5' })
    })

    it('sends no level for Default on a row that has none, and clears the one it has', async () => {
        await open(null)
        await fireEvent.press(screen.getAllByText('Default')[0])
        expect(mocks.setAgentModel.mock.lastCall?.[2]).toEqual({ connectionId: CLAUDE, model: 'claude-opus-5-5' })
        mocks.setAgentModel.mockClear()
        await open({ connectionId: CLAUDE, model: 'claude-opus-5-5', effort: 'high' })
        await fireEvent.press(screen.getAllByText('Default')[0])
        expect(mocks.setAgentModel.mock.lastCall?.[2]).toEqual({ connectionId: CLAUDE, model: 'claude-opus-5-5', effort: null })
    })

    it('reaches the setting beside the row, not inside its button', async () => {
        await open(null)
        const row = screen.getByTestId(`model-${CLAUDE}-claude-opus-5-5`)
        expect(within(row).queryByTestId(`model-effort-${CLAUDE}-claude-opus-5-5`)).toBeNull()
    })

    it('greys the setting for someone who only uses the coworker', async () => {
        mocks.access = { access: 'use', known: true }
        await open(null)
        expect(screen.getByTestId(`model-effort-${CLAUDE}-claude-opus-5-5`).props.accessibilityState).toEqual({ disabled: true })
        expect(screen.queryByText('High')).toBeNull()
    })
})

// RER-624: a saved pick tells the chat it goes back to, which says "Default for" the coworker; a refused
// one keeps the sheet open on its notice.
describe('the model sheet once a model is picked', () => {
    beforeEach(() => {
        mocks.fetchAgentModels.mockReset()
        mocks.setAgentModel.mockReset().mockResolvedValue(undefined)
        mocks.access = { access: 'manage', known: true }
        jest.mocked(router.back).mockClear()
    })

    it('closes and has the chat confirm once the hub saved it', async () => {
        function Chat() {
            return <Text testID="chat">{String(useModelConfirmation('scout', 'composer', 'Default for Scout').shown)}</Text>
        }
        mocks.fetchAgentModels.mockResolvedValue(models(null))
        // One tree: a second render would take the chat off screen.
        await render(
            <>
                <Chat />
                <AgentModelSheet agentId="scout" />
            </>
        )
        await act(async () => {})
        await fireEvent.press(screen.getByTestId(`model-${CLAUDE}-claude-opus-5-5`))
        await act(async () => {})
        expect(router.back).toHaveBeenCalledTimes(1)
        expect(screen.getByTestId('chat').props.children).toBe('true')
    })

    it('stays open on its notice when the hub refuses it', async () => {
        mocks.setAgentModel.mockRejectedValue(new Error('403'))
        await open(null)
        await fireEvent.press(screen.getByTestId(`model-${CLAUDE}-claude-opus-5-5`))
        await act(async () => {})
        expect(router.back).not.toHaveBeenCalled()
        expect(screen.getByText(/not answering/)).toBeTruthy()
    })
})
