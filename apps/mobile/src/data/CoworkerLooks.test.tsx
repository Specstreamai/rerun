import type { BoardAgent } from '@rerun/contracts'
import { act, renderHook } from '@testing-library/react-native'
import type { ReactNode } from 'react'
import { AppState, type AppStateStatus } from 'react-native'

import { useBuddyLookOf } from '@/components/buddy/looks'
import { forgetHub, loadHub } from '@/data/hub-store'
import { clearLocalCache } from '@/data/local-cache'
import { boardKey } from '@/data/useBoard'

import { CoworkerLooks } from './CoworkerLooks'

const mockFetchBoard = jest.fn()
const mockFetchIcon = jest.fn()

jest.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))
jest.mock('@/api/board', () => ({ fetchBoard: () => mockFetchBoard() }))
jest.mock('@/api/sticker-icons', () => ({ fetchStickerIcon: (_caller: unknown, name: string) => mockFetchIcon(name) }))
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ session: { access_token: 't', user: { id: 'u1' } }, me: { user: { id: 'u1' }, workspace: { id: 7 } } }) }))
jest.mock('@/auth/supabase', () => ({ supabase: require('@/test/realtime').fakeSupabase }))

const LOOK = { eyes: 'heart', mouth: 'cat', color: '#00b862' } as const
const agent = (id: string, look: BoardAgent['look']): BoardAgent => ({ id, name: id, handle: id, description: null, templateId: null, status: 'idle', workspaceId: 7, spaceId: 'box', disabledAt: null, disabledReason: null, look })
const wearing = (icon: string): BoardAgent['look'] => ({ ...LOOK, sticker: { kind: 'icon', icon } })
const boardOf = (...agents: BoardAgent[]) => ({ agents, overview: { agents: [] }, boxes: [] })
const SVG = '<svg viewBox="0 0 24 24"><path d="M4 20 L20 4" stroke="currentColor"/></svg>'
const wrapper = ({ children }: { children: ReactNode }) => <CoworkerLooks>{children}</CoworkerLooks>

let appStateListeners: ((state: AppStateStatus) => void)[] = []
const backToForeground = () => act(async () => appStateListeners.forEach(listener => listener('active')))

describe('CoworkerLooks', () => {
    beforeEach(() => {
        clearLocalCache()
        forgetHub()
        mockFetchBoard.mockReset()
        mockFetchIcon.mockReset()
        appStateListeners = []
        jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
            appStateListeners.push(listener as (state: AppStateStatus) => void)
            return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>
        })
    })

    it('dresses a buddy in the look the Home read, without asking the hub itself', async () => {
        const dressed = await renderHook(() => useBuddyLookOf('dressed'), { wrapper })
        const plain = await renderHook(() => useBuddyLookOf('plain'), { wrapper })
        expect(dressed.result.current).toEqual({})

        await act(() => loadHub(boardKey(7), async () => ({ agents: [agent('dressed', LOOK), agent('plain', null)], overview: { agents: [] }, boxes: [] })))

        expect(dressed.result.current).toEqual(LOOK)
        expect(plain.result.current).toEqual({})
        expect(mockFetchBoard).not.toHaveBeenCalled()
    })

    it('prints the icon of a sticker once the hub answered it, and never without it', async () => {
        mockFetchIcon.mockResolvedValue(SVG)
        const buddy = await renderHook(() => useBuddyLookOf('rocket'), { wrapper })

        await act(() => loadHub(boardKey(7), async () => boardOf(agent('rocket', wearing('Rocket')))))

        expect(mockFetchIcon).toHaveBeenCalledWith('Rocket')
        expect(buddy.result.current).toEqual({ ...LOOK, sticker: { kind: 'icon', svg: SVG } })
    })

    it('asks again, back in the foreground, for an icon whose read failed', async () => {
        mockFetchIcon.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(SVG)
        const buddy = await renderHook(() => useBuddyLookOf('flag'), { wrapper })

        await act(() => loadHub(boardKey(7), async () => boardOf(agent('flag', wearing('Flag')))))
        expect(buddy.result.current).toEqual(LOOK)

        await backToForeground()
        expect(mockFetchIcon).toHaveBeenCalledTimes(2)
        expect(buddy.result.current).toEqual({ ...LOOK, sticker: { kind: 'icon', svg: SVG } })
    })

    it('prints an icon that answers after the coworkers changed', async () => {
        let answer: (svg: string) => void = () => {}
        mockFetchIcon.mockImplementation((name: string) => (name === 'Globe' ? new Promise<string>(resolve => (answer = resolve)) : new Promise<string>(() => {})))
        const buddy = await renderHook(() => useBuddyLookOf('globe'), { wrapper })

        await act(() => loadHub(boardKey(7), async () => boardOf(agent('globe', wearing('Globe')), agent('leaving', wearing('Leaf')))))
        await act(() => loadHub(boardKey(7), async () => boardOf(agent('globe', wearing('Globe')))))
        expect(buddy.result.current).toEqual(LOOK)

        await act(async () => answer(SVG))
        expect(mockFetchIcon.mock.calls.filter(([name]) => name === 'Globe')).toHaveLength(1)
        expect(buddy.result.current).toEqual({ ...LOOK, sticker: { kind: 'icon', svg: SVG } })
    })

    it('does not ask again for a name the pack does not know', async () => {
        mockFetchIcon.mockResolvedValue(null)
        const buddy = await renderHook(() => useBuddyLookOf('unknown'), { wrapper })

        await act(() => loadHub(boardKey(7), async () => boardOf(agent('unknown', wearing('NoSuchIcon')))))
        await backToForeground()

        expect(mockFetchIcon).toHaveBeenCalledTimes(1)
        expect(buddy.result.current).toEqual(LOOK)
    })
})
