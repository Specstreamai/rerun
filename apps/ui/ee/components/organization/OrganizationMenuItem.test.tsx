// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ inTeam: vi.fn(), user: { id: 'u1' } as { id: string } | null }))
vi.mock('@/ee/actions/organization-entry.actions', () => ({ inOrganizationTeamAction: mocks.inTeam }))
vi.mock('@/supabase/session/SessionProvider', () => ({ useSession: () => ({ user: mocks.user }) }))
vi.mock('@/components/brand/BrandProvider', async () => {
    const { RERUN_BRAND } = await import('@rerun/contracts')
    return { useBrand: () => RERUN_BRAND }
})
vi.mock('@/components/ui/dropdown-menu', () => ({ DropdownMenuItem: ({ children }: { children: React.ReactNode }) => <div role="menuitem">{children}</div> }))

let container: HTMLDivElement
let root: Root

// The first import transforms the whole graph, seconds on a loaded machine: paid here, not by a test.
beforeAll(async () => {
    await import('./OrganizationMenuItem')
}, 60_000)

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.resetModules()
    localStorage.clear()
    mocks.inTeam.mockReset().mockResolvedValue(true)
    mocks.user = { id: 'u1' }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

async function openMenu(offer = false) {
    const { OrganizationMenuItem } = await import('./OrganizationMenuItem')
    await act(async () => root.render(<OrganizationMenuItem key={Math.random()} offer={offer} />))
}

describe('OrganizationMenuItem', () => {
    it('leads someone of a team to their console, and asks once', async () => {
        await openMenu()
        expect(container.querySelector('a')?.getAttribute('href')).toBe('/organization')
        await openMenu()
        expect(container.querySelector('a')).toBeTruthy()
        expect(mocks.inTeam).toHaveBeenCalledTimes(1)
    })

    it('is nothing to anyone else, nor when the server does not answer', async () => {
        mocks.inTeam.mockResolvedValue(false)
        await openMenu()
        expect(container.innerHTML).toBe('')
        mocks.user = { id: 'u2' }
        mocks.inTeam.mockRejectedValue(new Error('offline'))
        await openMenu()
        expect(container.innerHTML).toBe('')
    })

    it('never shows one account what another one is', async () => {
        await openMenu()
        mocks.user = { id: 'u2' }
        mocks.inTeam.mockReturnValue(new Promise(() => {}))
        await openMenu()
        expect(container.innerHTML).toBe('')
    })

    it('draws at once what this browser knows, and drops it once off the team', async () => {
        localStorage.setItem('rerun:organization-team:u1', '1')
        mocks.inTeam.mockResolvedValue(false)
        await openMenu()
        expect(container.innerHTML).toBe('')
        expect(localStorage.getItem('rerun:organization-team:u1')).toBeNull()
    })

    it('offers the white label to anyone else, in a workspace of their own, once the server answered', async () => {
        mocks.inTeam.mockResolvedValue(false)
        await openMenu(true)
        expect(container.querySelector('a')?.getAttribute('href')).toBe('/organization/start')
        expect(container.textContent).toBe('White label')
    })

    it('never offers it inside a workspace an organization runs', async () => {
        mocks.inTeam.mockResolvedValue(false)
        await openMenu(false)
        expect(container.innerHTML).toBe('')
    })
})
