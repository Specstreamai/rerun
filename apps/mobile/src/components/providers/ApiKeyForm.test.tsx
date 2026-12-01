import { fireEvent, render, screen } from '@testing-library/react-native'

import { ApiKeyForm } from './ApiKeyForm'

jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true } }))
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default)
jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Path: () => null }))

const CUSTOM = { provider: 'custom' as const, kind: 'key' as const, title: 'Custom endpoint', hint: 'Ollama, LM Studio, vLLM or any OpenAI-compatible server', suggestedName: 'Custom', guide: null }

function renderForm(model?: { value: string; onChange: (model: string) => void }, onConnect = jest.fn()) {
    return render(<ApiKeyForm entry={CUSTOM} name="Ollama" onName={jest.fn()} apiKey="" onApiKey={jest.fn()} baseUrl="https://ollama.example.com/v1" onBaseUrl={jest.fn()} model={model} busy={false} error={null} onConnect={onConnect} onBack={jest.fn()} />)
}

// A server that does not list its models is refused once; the form then asks which one to run.
describe('the custom endpoint form', () => {
    it('connects with an address and no key, without asking for a model', async () => {
        const onConnect = jest.fn()
        await renderForm(undefined, onConnect)
        expect(screen.queryByTestId('field-model-id')).toBeNull()
        await fireEvent.press(screen.getByText('Connect'))
        expect(onConnect).toHaveBeenCalledTimes(1)
    })

    it('waits for the model id once the server did not list its models', async () => {
        const onConnect = jest.fn()
        await renderForm({ value: '', onChange: jest.fn() }, onConnect)
        expect(screen.getByTestId('field-model-id')).toBeTruthy()
        await fireEvent.press(screen.getByText('Connect'))
        expect(onConnect).not.toHaveBeenCalled()
    })

    it('connects once the model id is typed', async () => {
        const onConnect = jest.fn()
        await renderForm({ value: 'llama3.3:70b', onChange: jest.fn() }, onConnect)
        await fireEvent.press(screen.getByText('Connect'))
        expect(onConnect).toHaveBeenCalledTimes(1)
    })
})
