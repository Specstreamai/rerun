import { mobileApi } from '@rerun/contracts'
import { describe, expect, it, vi } from 'vitest'

import { callRoute, expectContract } from '@/test/mobile-contract'

// The icon of a coworker's sticker, as the app reads it: an SVG document it draws in its own colour.
vi.mock('@/lib/auth/two-step/gate', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/auth/two-step/gate')>()),
    readSettledUser: async () => ({ id: 'user-1', is_anonymous: false }),
}))
vi.mock('@/supabase/server', () => ({ createClient: async () => ({}), getRequestAccessToken: async () => 'token' }))
vi.mock('@/app/api/v1/_lib/build-days', () => ({ recordBuildDay: () => {} }))
vi.mock('@rerun/cloud/sticker-icons', () => ({
    loadStickerIconSvg: async (name: string) => (name === 'Rocket' ? '<svg viewBox="0 0 24 24"><path d="M4 20 L20 4" stroke="currentColor"/></svg>' : null),
}))

describe('the sticker icon of the mobile app', () => {
    it('answers an icon of the pack as an SVG drawn in currentColor', async () => {
        const { GET } = await import('@/app/api/v1/sticker-icons/[name]/route')
        const res = await callRoute(GET, mobileApi.getStickerIcon, { params: { name: 'Rocket' } })
        expect(res.headers.get('cache-control')).toContain('max-age')
        const icon = (await expectContract(mobileApi.getStickerIcon, res)) as { svg: string }
        expect(icon.svg).toMatch(/^<svg [^>]*viewBox="0 0 24 24"/)
        expect(icon.svg).toContain('stroke="currentColor"')
    })

    it('answers 404 for a name the pack does not know', async () => {
        const { GET } = await import('@/app/api/v1/sticker-icons/[name]/route')
        await expectContract(mobileApi.getStickerIcon, await callRoute(GET, mobileApi.getStickerIcon, { params: { name: 'Nothing' } }), 404)
    })
})
