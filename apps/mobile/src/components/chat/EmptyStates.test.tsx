import type { TeamEmptyStateModel } from '@rerun/contracts'
import { render, screen } from '@testing-library/react-native'

import { ForemanEmptyStateView } from './EmptyStates'

jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ me: null }) }))
jest.mock('@/data/useWorkspaceAgents', () => ({ useWorkspaceAgents: () => null }))
jest.mock('@/components/buddy/AgentBuddy', () => ({ AgentBuddy: () => null }))
jest.mock('@/components/orb/ForemanOrb', () => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native')
    return { ForemanOrb: () => <Text>orb</Text> }
})

const model: TeamEmptyStateModel = {
    title: "Hi, I'm your Chief of Staff. Here is your team.",
    subtitle: null,
    pulse: { agents: [{ id: 'agent-pulse', working: false }], working: 0, nextRoutine: null },
    rows: [{ id: 'build', leading: 'build', title: 'Build a new coworker', description: 'For a job nobody on the team does yet', action: { type: 'send', text: 'Build a coworker' } }],
}

// With the keyboard up the greeting would go under the header: the orb and the team line make room for it.
describe("the Chief of Staff's empty conversation", () => {
    it('opens on the orb and the team line', async () => {
        await render(<ForemanEmptyStateView model={model} onSend={jest.fn()} onPrefill={jest.fn()} />)
        expect(screen.getByText('orb')).toBeTruthy()
        expect(screen.getByText('1 coworker')).toBeTruthy()
    })

    it('leaves the orb and the team line out while compact, and keeps the greeting and the rows', async () => {
        await render(<ForemanEmptyStateView model={model} compact onSend={jest.fn()} onPrefill={jest.fn()} />)
        expect(screen.queryByText('orb')).toBeNull()
        expect(screen.queryByText('1 coworker')).toBeNull()
        expect(screen.getByText(model.title)).toBeTruthy()
        expect(screen.getByText('Build a new coworker')).toBeTruthy()
    })
})
