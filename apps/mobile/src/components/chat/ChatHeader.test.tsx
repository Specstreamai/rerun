import { fireEvent, render, screen } from '@testing-library/react-native'
import type { ReactNode } from 'react'
import { Platform, StyleSheet } from 'react-native'

import { ChatHeader, type ChatTab } from './ChatHeader'

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default)
jest.mock('react-native-svg', () => {
    const Shape = () => null
    return { __esModule: true, default: Shape, Svg: Shape, Path: Shape, G: Shape, Circle: Shape, Rect: Shape, Defs: Shape, LinearGradient: Shape, RadialGradient: Shape, Stop: Shape, Polygon: Shape, Ellipse: Shape, Line: Shape, ClipPath: Shape, Mask: Shape }
})
jest.mock('@/components/ui/NativeMenu', () => {
    const { Pressable, Text } = jest.requireActual('react-native')
    const Pass = ({ children }: { children?: ReactNode }) => children ?? null
    const Item = ({ label, onPress }: { label: string; onPress: () => void }) => (
        <Pressable onPress={onPress}>
            <Text>{label}</Text>
        </Pressable>
    )
    return { NativeMenu: Pass, MenuItem: Item, MenuToggle: () => null, MenuSection: Pass, SubMenu: Pass, CircleTrigger: () => null }
})

const coworker = { id: 'pulse', kind: 'coworker' as const, name: 'Support', status: 'idle' as const }
const tabs: ChatTab[] = [
    { id: 'g', title: null, running: false, empty: false, kind: 'general' },
    { id: 't', title: 'Weekly quota failure on the support inbox', running: false, empty: false },
]

const describeOnIos = Platform.OS === 'ios' ? describe : describe.skip

// The pill hugs the name and the title of the conversation on screen, between a floor and the room the header leaves.
describeOnIos('the chat header pill', () => {
    const renderHeader = async (activeId: string) => {
        await render(<ChatHeader coworker={coworker} tabs={tabs} activeId={activeId} progress={{ value: tabs.findIndex(tab => tab.id === activeId) } as never} allSessions={tabs} onBack={() => {}} onSelect={() => {}} onNewSession={() => {}} />)
    }
    const titleArea = () => screen.getByTestId('chat-header-titles')
    const widthOf = (node: ReturnType<typeof titleArea>) => StyleSheet.flatten(node.props.style).width as number

    const measure = async (text: string, width: number) => {
        let node = screen.getByText(text).parent
        while (node && !node.props.onLayout) node = node.parent
        await fireEvent(node!, 'layout', { nativeEvent: { layout: { width, height: 36, x: 0, y: 0 } } })
    }

    it('narrows to a short title', async () => {
        await renderHeader('g')
        await measure('General', 74)
        expect(widthOf(titleArea())).toBe(74)
    })

    it('stops at the room the header leaves for a long one', async () => {
        await renderHeader('t')
        await measure('Weekly quota failure on the support inbox', 900)
        expect(widthOf(titleArea())).toBeLessThan(240)
    })
})

describe('the conversations menu', () => {
    const renderMenu = (onCloseSession?: () => void, onRenameSession?: () => void) => render(<ChatHeader coworker={coworker} tabs={tabs} activeId="t" progress={{ value: 1 } as never} allSessions={tabs} onBack={() => {}} onSelect={() => {}} onNewSession={() => {}} onCloseSession={onCloseSession} onRenameSession={onRenameSession} />)

    it('closes the thread on screen', async () => {
        const close = jest.fn()
        await renderMenu(close)
        await fireEvent.press(screen.getByText('Close conversation'))
        expect(close).toHaveBeenCalledTimes(1)
    })

    it('closes nothing on General nor on the draft', async () => {
        await renderMenu()
        expect(screen.queryByText('Close conversation')).toBeNull()
    })

    it('renames the thread on screen from the row above Close', async () => {
        const rename = jest.fn()
        await renderMenu(() => {}, rename)
        const rows = screen.getAllByText(/^(Rename|Close conversation)$/).map(row => row.props.children)
        expect(rows).toEqual(['Rename', 'Close conversation'])
        await fireEvent.press(screen.getByText('Rename'))
        expect(rename).toHaveBeenCalledTimes(1)
    })

    it('renames nothing on General nor on the draft', async () => {
        await renderMenu()
        expect(screen.queryByText('Rename')).toBeNull()
    })
})

// The model shows under the coworker's name before anything is typed, and opens the model sheet.
describe('the model line', () => {
    const renderLine = (model: Parameters<typeof ChatHeader>[0]['model'], onOpenModel?: () => void) => render(<ChatHeader coworker={coworker} tabs={tabs} activeId="g" progress={{ value: 0 } as never} allSessions={tabs} onBack={() => {}} onSelect={() => {}} onNewSession={() => {}} model={model} onOpenModel={onOpenModel} />)

    it('names the model and opens the sheet on a tap', async () => {
        const open = jest.fn()
        await renderLine({ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'claude' }, open)
        expect(screen.getByText('Claude Opus 5.5')).toBeTruthy()
        await fireEvent.press(screen.getByLabelText('Model, Claude Opus 5.5'))
        expect(open).toHaveBeenCalledTimes(1)
    })

    it('holds its place while the model is on its way', async () => {
        await renderLine(null, () => {})
        expect(screen.queryByTestId('chat-header-model')).toBeNull()
    })

    it('is left out without a way to change the model', async () => {
        await renderLine({ id: 'rerun-max', label: 'Rerun Max', provider: 'rerun' })
        expect(screen.queryByText('Rerun Max')).toBeNull()
    })
})
