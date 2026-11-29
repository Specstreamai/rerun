// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceInviteRow } from '@/app/api/_actions/members.actions'

vi.mock('@/components/brand/useWorkspaceManager', () => ({ useWorkspaceManager: () => null }))

const { WorkspaceInviteRowView } = await import('./WorkspaceMemberRow')

const invite: WorkspaceInviteRow = { id: 'invite-1', email: 'teammate@example.com', status: 'pending', createdAt: '2026-11-11T00:00:00Z', boxScope: 'all' }

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const show = (viewerIsAdmin: boolean, onRevoke = vi.fn()) => {
    act(() => root.render(<WorkspaceInviteRowView invite={invite} viewerIsAdmin={viewerIsAdmin} onRevoke={onRevoke} />))
    return onRevoke
}
const revokeButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Revoke invitation"]')
const confirmation = () => document.querySelector('[role="alertdialog"]')

describe('WorkspaceInviteRowView', () => {
    it('asks for a confirmation, then revokes the invitation', async () => {
        const onRevoke = show(true)
        await act(async () => revokeButton()!.click())
        expect(confirmation(), 'the click opens the confirmation').not.toBeNull()
        const confirm = [...confirmation()!.querySelectorAll('button')].find(button => button.textContent === 'Revoke')!
        await act(async () => confirm.click())
        expect(onRevoke).toHaveBeenCalledTimes(1)
    })

    it('shows a disabled button to a member who is not an admin', () => {
        show(false)
        expect(revokeButton()?.disabled).toBe(true)
    })
})
