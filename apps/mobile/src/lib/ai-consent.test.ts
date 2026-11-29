import { act, renderHook, waitFor } from '@testing-library/react-native'
import * as SecureStore from 'expo-secure-store'
import { AppState, type AppStateStatus } from 'react-native'

import { grantAiConsent, hasAiConsent, useAiConsent } from '@/lib/ai-consent'

jest.mock('expo-secure-store', () => {
    const store = new Map<string, string>()
    const keychain = { locked: false }
    return {
        AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
        keychain,
        getItemAsync: jest.fn(async (key: string) => {
            if (keychain.locked) throw new Error('The keychain is not accessible: errSecInteractionNotAllowed')
            return store.get(key) ?? null
        }),
        setItemAsync: jest.fn(async (key: string, value: string) => void store.set(key, value)),
    }
})

const keychain = (SecureStore as unknown as { keychain: { locked: boolean } }).keychain
const setItemAsync = SecureStore.setItemAsync as jest.Mock
const AFTER_FIRST_UNLOCK = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

let appStateListeners: ((state: AppStateStatus) => void)[] = []

function setAppState(state: AppStateStatus) {
    Object.defineProperty(AppState, 'currentState', { value: state, configurable: true })
}

describe('ai consent', () => {
    beforeEach(() => {
        keychain.locked = false
        setAppState('active')
        appStateListeners = []
        jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
            appStateListeners.push(listener as (state: AppStateStatus) => void)
            return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>
        })
    })

    it('is needed until the person agrees, then kept for that account only', async () => {
        expect(await hasAiConsent('user-a')).toBe(false)
        await grantAiConsent('user-a')
        expect(await hasAiConsent('user-a')).toBe(true)
        expect(await hasAiConsent('user-b')).toBe(false)
    })

    it('records when the person agreed', async () => {
        await grantAiConsent('user-c')
        const [, stamp] = setItemAsync.mock.calls.at(-1)
        expect(Number.isNaN(Date.parse(stamp))).toBe(false)
    })

    it('keeps the consent readable after the first unlock, so a launch from a push can read it', async () => {
        await grantAiConsent('user-d')
        expect(setItemAsync).toHaveBeenLastCalledWith('rerun.ai-consent.user-d', expect.any(String), AFTER_FIRST_UNLOCK)
    })

    // RER-462: a push wakes the app in the background while the phone is locked, and the person then opens it.
    it('does not ask again when the phone was locked during a background launch', async () => {
        await grantAiConsent('user-f')
        keychain.locked = true
        setAppState('background')

        const { result } = await renderHook(() => useAiConsent('user-f'))
        await act(async () => {})
        expect(result.current.state).toBe('loading')

        keychain.locked = false
        setAppState('active')
        await act(async () => appStateListeners.forEach(listener => listener('active')))
        await waitFor(() => expect(result.current.state).toBe('granted'))
    })

    it('asks when the consent cannot be read with the app in front', async () => {
        await grantAiConsent('user-g')
        keychain.locked = true

        const { result } = await renderHook(() => useAiConsent('user-g'))
        await waitFor(() => expect(result.current.state).toBe('needed'))
    })
})
