import { render, screen } from '@testing-library/react-native'

import { MachineBannerView } from '@/components/home/MachineBanner'

jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({}) }))
jest.mock('@/api/machine', () => ({ fetchMachineHealth: jest.fn() }))

const alert = { kind: 'disk' as const, diskLevel: 'warn' as const, diskUsedGib: 16.4, diskGib: 20, memoryLimitGb: null }

describe('MachineBannerView', () => {
    it('says how full the disk is and what to delete, without anything to buy', async () => {
        await render(<MachineBannerView alert={alert} />)
        expect(screen.getByText('Your machine’s disk is 82% full')).toBeTruthy()
        expect(screen.getByText('17 of 20 GB used. Delete the files the coworkers no longer need.')).toBeTruthy()
        expect(screen.queryByText(/storage|larger|\$/i)).toBeNull()
    })

    it('names a full memory with what the coworkers share, and a saturated machine', async () => {
        const { rerender } = await render(<MachineBannerView alert={{ ...alert, kind: 'memory', diskLevel: null, diskUsedGib: null, diskGib: null, memoryLimitGb: 6.8 }} />)
        expect(screen.getByText('Your machine’s memory is full')).toBeTruthy()
        expect(screen.getByText(/the 6\.8 GB the coworkers share/)).toBeTruthy()
        await rerender(<MachineBannerView alert={{ ...alert, kind: 'saturated', diskLevel: null }} />)
        expect(screen.getByText('Your machine is saturated')).toBeTruthy()
    })
})
