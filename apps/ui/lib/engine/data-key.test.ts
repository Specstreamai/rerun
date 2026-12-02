import { afterEach, describe, expect, it, vi } from 'vitest'

import { workspaceDataKeyring } from './data-key'

afterEach(() => vi.unstubAllEnvs())

describe('workspaceDataKeyring', () => {
    it('hands no key while the hub has none', () => {
        vi.stubEnv('ENGINE_DATA_SEAL_KEY', '')
        expect(workspaceDataKeyring(7)).toEqual([])
    })

    it('derives one stable key of 32 bytes per workspace', () => {
        vi.stubEnv('ENGINE_DATA_SEAL_KEY', 'master-one')
        const [first] = workspaceDataKeyring(7)
        expect(Buffer.from(first.key, 'base64')).toHaveLength(32)
        expect(first.id).toMatch(/^[0-9a-f]{16}$/)
        expect(workspaceDataKeyring(7)).toEqual([first])
        expect(workspaceDataKeyring(8)[0].key).not.toBe(first.key)
        expect(workspaceDataKeyring(8)[0].id).not.toBe(first.id)
    })

    it('keeps the order of a rotation: the new key in front, the old one still there', () => {
        vi.stubEnv('ENGINE_DATA_SEAL_KEY', 'master-one')
        const [old] = workspaceDataKeyring(7)
        vi.stubEnv('ENGINE_DATA_SEAL_KEY', ' master-two , master-one ,')
        const ring = workspaceDataKeyring(7)
        expect(ring).toHaveLength(2)
        expect(ring[1]).toEqual(old)
        expect(ring[0].id).not.toBe(old.id)
    })
})
