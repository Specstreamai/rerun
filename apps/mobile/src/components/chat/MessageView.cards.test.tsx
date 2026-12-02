import { render, screen } from '@testing-library/react-native'
import type { UIMessage } from 'ai'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { MessageView } from './MessageView'

jest.mock('@/config/environment', () => ({ environment: { apiUrl: 'https://hub.test' } }))
jest.mock('@/auth/AuthProvider', () => ({ AuthProvider: ({ children }: { children: unknown }) => children, useAuth: () => ({ status: 'signedIn', workspaceId: 1, caller: {} }), useIsWorkspaceAdmin: () => false }))
jest.mock('@/data/useWorkspaceAgents', () => ({ useWorkspaceAgents: () => ({ agents: [], loading: false }) }))
jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Path: () => null, Circle: () => null, Rect: () => null, G: () => null }))
// The address a picture loads from, written out so the test can read which files it points at.
jest.mock('./cards/CardParts', () => {
    const { Text: Label } = jest.requireActual('react-native')
    return { ...jest.requireActual('./cards/CardParts'), AuthedImage: ({ url }: { url: string | null }) => <Label>{`image ${url}`}</Label> }
})

// RER-625: a board a Chief of Staff sends on a shared table.
const board = {
    kind: 'table',
    scope: 'shared',
    table: 'Launch plan',
    columns: ['task', 'owner', 'stage', 'due'],
    rows: [{ task: 'Write the launch email', owner: 'Maya', stage: 'doing', due: '2026-12-10' }],
    total: 1,
    columnsTruncated: false,
    layout: 'board',
    fields: { title: 'task', subtitle: 'owner', badge: 'stage', date: 'due' },
    tones: { todo: 'neutral', doing: 'yellow', done: 'green' },
    groupBy: 'stage',
    groups: [{ value: 'doing', total: 1 }],
    view: 'By stage',
}
const picture = { kind: 'file', files: [{ path: 'out/chart.png', name: 'chart.png', size: 2048, scope: 'agent' }] }

const answer = (toolName: string, output: unknown): UIMessage => ({
    id: 'a1',
    role: 'assistant',
    parts: [{ type: 'dynamic-tool', toolName, toolCallId: 'c1', state: 'output-available', input: {}, output } as UIMessage['parts'][number], { type: 'text', text: 'Here it is.' }],
})

const show = (message: UIMessage, agentId: string | null) =>
    render(
        <GestureHandlerRootView>
            <MessageView message={message} isLastAssistant={false} running={false} settled agentId={agentId} fileOwner={null} coworkerName="Chief of Staff" hiddenCallId={null} />
        </GestureHandlerRootView>
    )

describe("the Chief of Staff's cards", () => {
    it('draws the table it sent, live and reloaded', async () => {
        await show(answer('mcp__rerun__card_table', board), null)
        expect(screen.getByText('Write the launch email')).toBeTruthy()
        await show(answer('mcp__rerun__card_table', { type: 'json', value: board }), null)
        expect(screen.getByText('Write the launch email')).toBeTruthy()
    })

    it('loads the pictures it sent from its own files', async () => {
        await show(answer('mcp__rerun__card_file', picture), null)
        expect(screen.getByText('image https://hub.test/api/files/raw?agentId=foreman&path=out%2Fchart.png')).toBeTruthy()
    })

    it("still draws a coworker's cards from the coworker's files", async () => {
        await show(answer('card_table', board), 'agent-1')
        expect(screen.getByText('Write the launch email')).toBeTruthy()
        await show(answer('card_file', picture), 'agent-1')
        expect(screen.getByText('image https://hub.test/api/files/raw?agentId=agent-1&path=out%2Fchart.png')).toBeTruthy()
    })
})
