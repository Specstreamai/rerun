import { fireEvent, render, screen } from '@testing-library/react-native'
import { router } from 'expo-router'
import type { ReactNode } from 'react'

import { AccountMenu } from '@/components/home/AccountMenu'
import { NoPlan } from '@/components/home/NoPlan'
import { OnboardingShell } from '@/components/onboarding/OnboardingShell'

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default)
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
jest.mock('@/components/home/WorkspaceMenu', () => ({ WorkspaceMenu: () => null, WorkspaceSubmenu: () => null }))
jest.mock('@/components/orb/ForemanOrb', () => ({ ForemanOrb: () => null }))
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ me: { user: { name: 'Ada', email: 'ada@example.com' } }, signOut: jest.fn() }) }))

describe('the account menu', () => {
    beforeEach(() => jest.mocked(router.push).mockClear())

    it('opens the Preferences from the Home', async () => {
        await render(<AccountMenu />)
        await fireEvent.press(screen.getByText('Preferences'))
        expect(router.push).toHaveBeenCalledWith('/settings')
    })

    // Outside the app's Stack, a push piles up a copy of the root layout whose Preferences cannot be closed (RER-524).
    it.each([
        ['the onboarding', () => <OnboardingShell>{null}</OnboardingShell>],
        ['a workspace without a plan', () => <NoPlan />],
    ])('offers no Preferences during %s, only what works there', async (_, Screen) => {
        await render(<Screen />)
        expect(screen.queryByText('Preferences')).toBeNull()
        expect(screen.getByText('Contact support')).toBeTruthy()
        expect(screen.getByText('Sign out')).toBeTruthy()
    })
})
