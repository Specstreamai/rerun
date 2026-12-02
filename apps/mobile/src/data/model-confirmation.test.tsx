import { act, render, screen } from '@testing-library/react-native'
import { Text } from 'react-native'

import { confirmModelChange, CONFIRMATION_MS, useComposerChipShown, useModelConfirmation } from './model-confirmation'

function Header({ agentId }: { agentId: string }) {
    const { shown, key } = useModelConfirmation(agentId, 'header', 'Default for Ava')
    return <Text testID="header">{`${shown} ${key}`}</Text>
}

function ComposerChip({ agentId }: { agentId: string }) {
    useComposerChipShown(agentId)
    const { shown, key } = useModelConfirmation(agentId, 'composer', 'Default for Ava')
    return <Text testID="composer">{`${shown} ${key}`}</Text>
}

const read = (testID: string) => screen.getByTestId(testID).props.children as string

describe('the confirmation of a saved model', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    it('shows on the header while the composer is at rest, then leaves after its time', async () => {
        await render(<Header agentId="ava-1" />)
        await act(async () => confirmModelChange('ava-1'))
        expect(read('header')).toBe('true 1')
        await act(async () => jest.advanceTimersByTime(CONFIRMATION_MS))
        expect(read('header')).toBe('false 1')
    })

    it('shows on the composer chip alone when the chip is on screen', async () => {
        await render(
            <>
                <Header agentId="ava-2" />
                <ComposerChip agentId="ava-2" />
            </>
        )
        await act(async () => confirmModelChange('ava-2'))
        expect(read('composer')).toBe('true 1')
        expect(read('header')).toBe('false 0')
    })

    it('restarts on a second pick instead of stacking one, and ignores other coworkers', async () => {
        await render(<Header agentId="ava-3" />)
        await act(async () => confirmModelChange('ava-3'))
        await act(async () => jest.advanceTimersByTime(CONFIRMATION_MS - 500))
        await act(async () => confirmModelChange('ava-3'))
        await act(async () => jest.advanceTimersByTime(1000))
        expect(read('header')).toBe('true 2')
        await act(async () => confirmModelChange('someone-else'))
        expect(read('header')).toBe('true 2')
    })

    it('does not replay a change saved before the chat opened', async () => {
        await act(async () => confirmModelChange('ava-4'))
        await render(<Header agentId="ava-4" />)
        expect(read('header')).toBe('false 0')
    })
})
