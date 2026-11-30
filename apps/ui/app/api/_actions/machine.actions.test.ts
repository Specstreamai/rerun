import { readMachine } from '@rerun/cloud/engines'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getMachineDiskAlertAction } from './machine.actions'

vi.mock('@rerun/cloud/engines', () => ({ readMachine: vi.fn() }))
vi.mock('@/app/api/_auth/ownership', async () => {
    const errors = await import('@/app/api/_auth/errors')
    return { ...errors, requireWorkspaceContext: vi.fn() }
})

const PRO = { id: 7, plan: 'base', subscription_status: 'active', organization_id: null }

function as(role: 'admin' | 'member', workspace: Record<string, unknown> = PRO) {
    vi.mocked(requireWorkspaceContext).mockResolvedValue({ role, workspace } as never)
}

function disk(usedDiskGib: number | null, diskGib = 20) {
    vi.mocked(readMachine).mockResolvedValue({ size: 'small', diskGib, usedDiskGib })
}

describe('getMachineDiskAlertAction', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        as('admin')
    })

    it('says nothing below 80 % of the disk, nor before the machine reported it, nor without a machine to read', async () => {
        disk(15.9)
        expect(await getMachineDiskAlertAction()).toBeNull()
        disk(null)
        expect(await getMachineDiskAlertAction()).toBeNull()
        vi.mocked(readMachine).mockResolvedValue(null)
        expect(await getMachineDiskAlertAction()).toBeNull()
    })

    it('warns from 80 % and says nearly full from 90 %, against the disk the machine has', async () => {
        disk(16)
        expect(await getMachineDiskAlertAction()).toEqual({ level: 'warn', usedGib: 16, diskGib: 20, canAddStorage: true })
        disk(18)
        expect(await getMachineDiskAlertAction()).toMatchObject({ level: 'full' })
        disk(56, 70)
        expect(await getMachineDiskAlertAction()).toMatchObject({ level: 'warn', diskGib: 70 })
    })

    it('offers storage only to an admin of a plan that sells it', async () => {
        disk(19)
        as('member')
        expect(await getMachineDiskAlertAction()).toMatchObject({ level: 'full', canAddStorage: false })
        as('admin', { ...PRO, subscription_status: 'trialing' })
        expect(await getMachineDiskAlertAction()).toMatchObject({ canAddStorage: false })
        as('admin', { ...PRO, subscription_status: 'past_due' })
        expect(await getMachineDiskAlertAction()).toMatchObject({ canAddStorage: false })
        as('admin', { ...PRO, plan: 'lifetime_restricted', subscription_status: null })
        expect(await getMachineDiskAlertAction()).toMatchObject({ canAddStorage: false })
        as('admin', { ...PRO, plan: 'organization', organization_id: 'org-1' })
        expect(await getMachineDiskAlertAction()).toMatchObject({ canAddStorage: false })
        as('admin', { ...PRO, plan: 'lifetime', subscription_status: null })
        expect(await getMachineDiskAlertAction()).toMatchObject({ canAddStorage: true })
    })

    it('answers nothing to a visitor without a workspace', async () => {
        const { UnauthenticatedError } = await import('@/app/api/_auth/errors')
        vi.mocked(requireWorkspaceContext).mockRejectedValue(new UnauthenticatedError())
        expect(await getMachineDiskAlertAction()).toBeNull()
        expect(readMachine).not.toHaveBeenCalled()
    })
})
