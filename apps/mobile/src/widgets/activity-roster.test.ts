import { translatorFor } from '@/i18n/translator'

import { finaleOf, rosterOf, withDrawnFaces } from './activity-roster'
import { EMPTY_CREW_WIDGET, type CrewWidgetMember, type CrewWidgetProps } from './crew-props'

jest.mock('expo-widgets', () => ({ widgetsDirectory: 'file:///group/widgets/' }))
const mockOnDisk = new Set<string>()
jest.mock('expo-file-system', () => ({
    File: class {
        mockUri: string
        constructor(mockPath: string) {
            this.mockUri = mockPath
        }
        get exists() {
            return mockOnDisk.has(this.mockUri)
        }
    },
    Directory: class {
        mockPath: string
        constructor(mockPath: string) {
            this.mockPath = mockPath
        }
        list() {
            return [...mockOnDisk].filter(uri => uri.startsWith(`${this.mockPath}/`)).map(uri => ({ name: uri.slice(this.mockPath.length + 1) }))
        }
    },
}))

const t = translatorFor('mobileHome')

const member = (id: string, state: CrewWidgetMember['state']): CrewWidgetMember => ({ id, name: id, state, line: `${id} task`, badge: state, face: `file:///group/widgets/buddy-${id}-${state}-64.png`, url: `rerun://chat/conv-${id}?to=${id}`, since: '2026-12-02T09:00:00Z' })
const crew = (...members: CrewWidgetMember[]): CrewWidgetProps => ({ ...EMPTY_CREW_WIDGET, members })

describe('rosterOf', () => {
    it('keeps who shows now first, then who showed before, three at most', () => {
        const roster = rosterOf([member('scout', 'working'), member('closer', 'working'), member('writer', 'working')], [member('pulse', 'waiting'), member('closer', 'waiting')])
        expect(roster.map(entry => [entry.id, entry.state])).toEqual([
            ['pulse', 'waiting'],
            ['closer', 'waiting'],
            ['scout', 'working'],
        ])
    })
})

describe('finaleOf', () => {
    const roster = [member('closer', 'waiting'), member('scout', 'working'), member('writer', 'working')]

    it('keeps the whole crew once everyone finished, each one done on its resting face', () => {
        const finale = finaleOf(crew(), roster, t)
        expect(finale.headline).toBe('All done')
        expect(finale.members.map(entry => [entry.name, entry.state, entry.badge, entry.face, entry.since])).toEqual([
            ['closer', 'done', 'Done', 'file:///group/widgets/buddy-closer-done-0-64.png', null],
            ['scout', 'done', 'Done', 'file:///group/widgets/buddy-scout-done-0-64.png', null],
            ['writer', 'done', 'Done', 'file:///group/widgets/buddy-writer-done-0-64.png', null],
        ])
        expect(finale.members.every(entry => entry.name && entry.url)).toBe(true)
    })

    it('shows whoever stopped first, and counts both in the headline', () => {
        const finale = finaleOf(crew({ ...member('writer', 'error'), badge: 'Stopped' }), roster, t)
        expect(finale.headline).toBe('2 done · 1 stopped')
        expect(finale.members.map(entry => [entry.name, entry.state, entry.badge])).toEqual([
            ['writer', 'error', 'Stopped'],
            ['closer', 'done', 'Done'],
            ['scout', 'done', 'Done'],
        ])
    })

    it('drops what a lone coworker was doing once it finished, and finds its resting face without the last one', () => {
        const [lone] = finaleOf(crew(), [{ ...member('scout', 'working'), face: '' }], t).members
        expect([lone.state, lone.line, lone.face]).toEqual(['done', '', 'file:///group/widgets/buddy-scout-done-0-64.png'])
    })

    it('keeps the line of whoever stopped', () => {
        const [writer] = finaleOf(crew(member('writer', 'error')), [], t).members
        expect(writer.line).toBe('writer task')
    })

    it('says only who stopped when nobody else was there', () => {
        expect(finaleOf(crew(member('writer', 'error')), [], t).headline).toBe('1 stopped')
    })

    it('ends on the headline alone when it never saw a crew, without an empty member', () => {
        expect(finaleOf(crew(), [], t)).toMatchObject({ headline: 'All done', members: [], asksLine: '', othersLine: '' })
    })
})

describe('withDrawnFaces', () => {
    beforeEach(() => mockOnDisk.clear())

    it('leaves out a face or a logo not on disk yet', () => {
        mockOnDisk.add('file:///group/widgets/buddy-scout-done-64.png')
        const props = withDrawnFaces({ ...crew(member('scout', 'done'), member('closer', 'done')), logo: 'file:///group/widgets/rerun-logo-48.png' })
        expect(props.logo).toBe('')
        expect(props.members.map(entry => entry.face)).toEqual(['file:///group/widgets/buddy-scout-done-64.png', ''])
    })

    it('keeps the face of the look a coworker wore before, until the one it wears now is drawn', () => {
        const wears = (mark: string) => ({ ...member('scout', 'working'), face: `file:///group/widgets/buddy-scout-working-${mark}-64.png` })
        mockOnDisk.add('file:///group/widgets/buddy-scout-working-64.png')
        mockOnDisk.add('file:///group/widgets/buddy-scout-done-former-64.png')
        expect(withDrawnFaces(crew(wears('now'))).members[0].face).toBe('file:///group/widgets/buddy-scout-working-64.png')

        mockOnDisk.add('file:///group/widgets/buddy-scout-working-now-64.png')
        expect(withDrawnFaces(crew(wears('now'))).members[0].face).toBe('file:///group/widgets/buddy-scout-working-now-64.png')
    })

    it('finds the resting face the Live Activity closes on, whatever look it was drawn in', () => {
        mockOnDisk.add('file:///group/widgets/buddy-scout-done-1x2y3z-64.png')
        const finale = withDrawnFaces(finaleOf(crew(), [member('scout', 'working')], t))
        expect(finale.members[0].face).toBe('file:///group/widgets/buddy-scout-done-1x2y3z-64.png')
    })
})
