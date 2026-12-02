import { EMPTY_CREW_WIDGET, type CrewWidgetMember, type CrewWidgetProps } from './crew-props'
import { activityStepOf, endCrewActivity, syncCrewActivity } from './live-activity'

const mockInstance = { update: jest.fn(async () => {}), end: jest.fn(async () => {}) }
const mockInstances: (typeof mockInstance)[] = []
jest.mock('./CrewActivity', () => ({
    __esModule: true,
    default: {
        start: jest.fn(() => {
            mockInstances.push(mockInstance)
            return mockInstance
        }),
        getInstances: () => mockInstances,
    },
}))
// The roster file, in memory.
let mockRoster: string | null = null
jest.mock('expo-widgets', () => ({ widgetsDirectory: 'file:///group/widgets/' }))
jest.mock('expo-file-system', () => ({
    File: class {
        mockPath: string
        constructor(...parts: string[]) {
            this.mockPath = parts.join('')
        }
        get exists() {
            return this.mockPath.endsWith('roster.json') ? mockRoster !== null : true
        }
        async text() {
            return mockRoster ?? ''
        }
        async write(content: string) {
            mockRoster = content
        }
        delete() {
            mockRoster = null
        }
    },
}))

const member = (state: CrewWidgetMember['state'], id: string = state): CrewWidgetMember => ({ id, name: id, state, line: '', badge: '', face: '', url: 'rerun://', since: null })
const crew = (...states: CrewWidgetMember['state'][]): CrewWidgetProps => ({ ...EMPTY_CREW_WIDGET, members: states.map(state => member(state)) })

describe('activityStepOf', () => {
    it('starts only with the app in the foreground, when someone works or waits', () => {
        expect(activityStepOf(crew('working'), false, true)).toBe('start')
        expect(activityStepOf(crew('waiting'), false, false)).toBe('none')
    })

    it('updates a running activity, from the background too', () => {
        expect(activityStepOf(crew('waiting', 'working'), true, false)).toBe('update')
    })

    it('ends once nobody works nor waits, a coworker stopped on an error or done included', () => {
        expect(activityStepOf(crew(), true, false)).toBe('end')
        expect(activityStepOf(crew('error'), true, true)).toBe('end')
        expect(activityStepOf(crew('error', 'done'), true, true)).toBe('end')
        expect(activityStepOf(crew('error'), false, true)).toBe('none')
    })
})

describe('the Live Activity on iOS', () => {
    const { Platform } = jest.requireActual('react-native') as typeof import('react-native')
    const onIos = Platform.OS === 'ios' ? it : it.skip

    onIos('closes on the crew it showed, rather than an empty banner', async () => {
        const { AppState } = jest.requireActual('react-native') as typeof import('react-native')
        Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true })
        await syncCrewActivity({ ...EMPTY_CREW_WIDGET, members: [member('working', 'scout'), member('working', 'closer'), member('working', 'writer')] })
        await syncCrewActivity({ ...EMPTY_CREW_WIDGET, members: [member('waiting', 'closer'), member('working', 'writer')] })
        await syncCrewActivity({ ...EMPTY_CREW_WIDGET, members: [{ ...member('error', 'writer'), badge: 'Stopped' }] })
        const [, finale] = mockInstance.end.mock.calls[0] as unknown as [string, CrewWidgetProps]
        expect(mockInstance.end).toHaveBeenCalledWith('default', expect.anything())
        expect(finale.headline).toBe('2 done · 1 stopped')
        expect(finale.members.map(entry => [entry.id, entry.state])).toEqual([
            ['writer', 'error'],
            ['closer', 'done'],
            ['scout', 'done'],
        ])
        expect(mockRoster).toBeNull()
    })
})

const mockLiveUpdate = { show: jest.fn(async () => {}), isShowing: jest.fn(async () => false), end: jest.fn(async () => {}) }
// Read when the code runs: the factory itself runs before this file's constants exist.
jest.mock('./live-update', () => ({
    get LiveUpdate() {
        return mockLiveUpdate
    },
}))

describe('the Live Update on Android', () => {
    const { Platform } = jest.requireActual('react-native') as typeof import('react-native')
    const onAndroid = Platform.OS === 'android' ? it : it.skip

    onAndroid('keeps whoever waits on top, with the chip, and opens its conversation', async () => {
        mockLiveUpdate.isShowing.mockResolvedValueOnce(true)
        const props = { ...crew('waiting', 'working'), asksLine: 'Closer asks', needsYouLabel: 'Needs you', othersLine: '+1 at work' }
        props.members[0] = { ...props.members[0], line: 'Approve 12 emails', url: 'rerun://chat/conv-1?to=closer' }
        await syncCrewActivity(props)
        expect(mockLiveUpdate.show).toHaveBeenCalledWith({ title: 'Closer asks', text: 'Approve 12 emails · +1 at work', chip: 'Needs you', url: 'rerun://chat/conv-1?to=closer' }, 'Crew at work')
    })

    onAndroid('takes it down once nobody works nor waits', async () => {
        mockLiveUpdate.isShowing.mockResolvedValueOnce(true)
        await syncCrewActivity(crew())
        expect(mockLiveUpdate.end).toHaveBeenCalled()
    })

    onAndroid('takes it down on sign-out without asking whether it shows', async () => {
        mockLiveUpdate.end.mockClear()
        mockLiveUpdate.isShowing.mockClear()
        await endCrewActivity()
        expect(mockLiveUpdate.end).toHaveBeenCalledTimes(1)
        expect(mockLiveUpdate.isShowing).not.toHaveBeenCalled()
    })
})
