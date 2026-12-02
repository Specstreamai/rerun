import { act, fireEvent, render, screen } from '@testing-library/react-native'

import { AI_CONNECTIONS_FULL } from '@/mocks/aiConnections'
import type { AiConnectionView } from '@rerun/contracts'

import { ConnectionDetail } from './ConnectionDetail'

jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true } }))
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default)
jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Path: () => null }))

const TYPED = 'http://ollama.example.com'
const KEPT = 'https://ollama.example.com/v1'

const custom: AiConnectionView = {
    id: 'cnx-custom',
    name: 'Ollama',
    provider: 'custom',
    kind: 'key',
    status: 'connected',
    credentialOnFile: false,
    summary: 'Custom endpoint · 1 model',
    isDefault: false,
    models: [{ id: 'qwen3:4b', label: 'qwen3:4b', enabled: true, locked: false }],
    baseUrl: 'https://old.example.com/v1',
    extraModels: [],
    planWindows: [],
}

function detail(connection: AiConnectionView, onBaseUrl: (baseUrl: string) => Promise<void>) {
    return (
        <ConnectionDetail
            connection={connection}
            view={{ ...AI_CONNECTIONS_FULL, connections: [connection] }}
            error={null}
            onBack={() => {}}
            onRename={() => {}}
            onModels={() => {}}
            onBaseUrl={onBaseUrl}
            onExtraModels={() => {}}
            onSignInAgain={() => {}}
            replacement={{ key: '', onKey: () => {}, busy: false, error: null, onSave: () => {} }}
            onRemove={() => {}}
        />
    )
}

describe('the address of a custom endpoint', () => {
    it('shows the form the machine kept, with nothing left to save', async () => {
        const onBaseUrl = jest.fn(async () => {})
        const { rerender } = await render(detail(custom, onBaseUrl))
        await fireEvent.changeText(screen.getByTestId('field-base-url'), TYPED)
        await fireEvent.press(screen.getByText('Save'))
        expect(onBaseUrl).toHaveBeenCalledWith(TYPED)

        await act(async () => rerender(detail({ ...custom, baseUrl: KEPT }, onBaseUrl)))

        expect(screen.getByTestId('field-base-url').props.value).toBe(KEPT)
        expect(screen.queryByText('Save')).toBeNull()
    })

    it('keeps what was typed when the machine refused it', async () => {
        const { rerender } = await render(detail(custom, async () => {}))
        await fireEvent.changeText(screen.getByTestId('field-base-url'), TYPED)
        await fireEvent.press(screen.getByText('Save'))

        await act(async () => rerender(detail({ ...custom }, async () => {})))

        expect(screen.getByTestId('field-base-url').props.value).toBe(TYPED)
        expect(screen.getByText('Save')).toBeTruthy()
    })
})
