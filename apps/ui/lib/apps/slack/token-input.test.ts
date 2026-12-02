import { describe, expect, it } from 'vitest'
import { refreshTokenIn } from './token-input'

// Built here so no token-shaped literal sits in the repository.
const ACCESS = ['xoxe.xoxp', '1', 'for-tests-only-access-token'].join('-')
const REFRESH = ['xoxe', '1', 'for-tests-only-refresh-token'].join('-')

describe('refreshTokenIn', () => {
    it('finds the refresh token whatever else was pasted around it', () => {
        expect(refreshTokenIn(REFRESH)).toBe(REFRESH)
        expect(refreshTokenIn(`${ACCESS}\n${REFRESH}`)).toBe(REFRESH)
        expect(refreshTokenIn(`Access: ${ACCESS}\nRefresh : ${REFRESH}\n`)).toBe(REFRESH)
        expect(refreshTokenIn(`  ${REFRESH}  `)).toBe(REFRESH)
    })

    it('never takes the access token for the refresh token', () => {
        expect(refreshTokenIn(ACCESS)).toBeNull()
        expect(refreshTokenIn('xoxb-123-456')).toBeNull()
        expect(refreshTokenIn('')).toBeNull()
    })
})
