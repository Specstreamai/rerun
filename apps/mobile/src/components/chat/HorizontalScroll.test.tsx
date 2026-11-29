import { render, screen } from '@testing-library/react-native'
import { StyleSheet, Text } from 'react-native'

import { HorizontalScroll } from '@/components/chat/HorizontalScroll'

describe('HorizontalScroll', () => {
    it('does not grow to the height of the thread a bubble sits in (RER-476)', async () => {
        await render(
            <HorizontalScroll testID="row">
                <Text>code</Text>
            </HorizontalScroll>
        )
        expect(StyleSheet.flatten(screen.getByTestId('row').props.style).flexGrow).toBe(0)
    })

    it("keeps the caller's style", async () => {
        await render(
            <HorizontalScroll testID="row" style={{ marginTop: 4 }}>
                <Text>code</Text>
            </HorizontalScroll>
        )
        expect(StyleSheet.flatten(screen.getByTestId('row').props.style)).toMatchObject({ flexGrow: 0, marginTop: 4 })
    })
})
