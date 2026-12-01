import { fireEvent, render, screen } from '@testing-library/react-native'

import { BOX_MANAGE_REASON, OPEN_LOCK, type ManageLock } from '@/auth/access'
import type { ShownModel } from '@/data/useAgentModels'

import { CoworkerDetails } from './CoworkerDetails'

jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true } }))
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default)
jest.mock('react-native-svg', () => {
    const Shape = () => null
    return { __esModule: true, default: Shape, Svg: Shape, Path: Shape, G: Shape, Circle: Shape, Rect: Shape, Defs: Shape, LinearGradient: Shape, RadialGradient: Shape, Stop: Shape, Polygon: Shape, Ellipse: Shape, Line: Shape, ClipPath: Shape, Mask: Shape }
})

// The ellipsis menu is native (SwiftUI, Jetpack Compose); the rows under test are not.
jest.mock('@/components/ui/NativeMenu', () => ({ NativeMenu: () => null, MenuItem: () => null, CircleTrigger: () => null }))

const noop = () => {}

function renderDetails(model: ShownModel, onModel = noop, lock: ManageLock = OPEN_LOCK) {
    return render(<CoworkerDetails coworker={{ id: 'agent-scout', name: 'Scout', status: 'idle', boxName: 'Sales' }} model={model} files={null} apps={null} routines={null} notifications={null} computerUnavailable={null} canDelete lock={lock} onBack={noop} onModel={onModel} onEdit={noop} onDelete={noop} onFiles={noop} onApps={noop} onRoutines={noop} onComputer={noop} onNotifications={noop} />)
}

describe('the Model row of the coworker details', () => {
    it('names the model the coworker runs and opens the sheet', async () => {
        const onModel = jest.fn()
        await renderDetails({ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'claude' }, onModel)
        expect(screen.getByText('Claude Opus 5.5')).toBeTruthy()
        await fireEvent.press(screen.getByTestId('row-model'))
        expect(onModel).toHaveBeenCalledTimes(1)
    })

    it('stays open on a coworker the caller only uses: the sheet shows it read only', async () => {
        const onModel = jest.fn()
        await renderDetails({ id: 'rerun-max', label: 'Default · Rerun Max', provider: 'rerun' }, onModel, { locked: true, reason: BOX_MANAGE_REASON })
        expect(screen.getByText('Default · Rerun Max')).toBeTruthy()
        await fireEvent.press(screen.getByTestId('row-model'))
        expect(onModel).toHaveBeenCalledTimes(1)
    })

    it('sits above Files', async () => {
        await renderDetails(null)
        const labels = screen.getAllByText(/^(Model|Files)$/).map(node => node.props.children)
        expect(labels).toEqual(['Model', 'Files'])
    })
})
