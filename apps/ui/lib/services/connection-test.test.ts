import { describe, expect, it } from 'vitest'

import { judgeConnection, looksMasked, problemOf, problemOfErrorCode } from './connection-test'

const failing = (error: string) => ({ name: 'acme', status: 'error' as const, toolCount: 0, error })

describe('looksMasked', () => {
    it.each(['••••••••abcd', 'sk-…abcd', '●●●●'])('reads %s as a masked key', value => expect(looksMasked(value)).toBe(true))
    it.each(['sk_live_51abcDEF', 'Bearer 1/8c2f04e9b7d1', 'clé-é'])('takes %s as a real one', value => expect(looksMasked(value)).toBe(false))
})

describe('problemOf', () => {
    it.each([
        ['Unauthorized (HTTP 401)', 'rejected'],
        ['Streamable HTTP error: forbidden (HTTP 403)', 'forbidden'],
        ['no answer within 15s', 'outage'],
        ['Streamable HTTP error: Service Unavailable (HTTP 503)', 'outage'],
        ['Streamable HTTP error: Error POSTing to endpoint: Too Many Requests (HTTP 429)', 'outage'],
        ['Streamable HTTP error: Error POSTing to endpoint: Request Timeout (HTTP 408)', 'outage'],
        ['Streamable HTTP error: Error POSTing to endpoint: error code: 522 (HTTP 522)', 'outage'],
        ['Cannot convert argument to a ByteString because the character at index 7 has a value of 8226', 'masked'],
        ['Streamable HTTP error: bad request (HTTP 400)', 'failed'],
    ])('reads "%s" as %s', (error, problem) => expect(problemOf(failing(error), false)).toBe(problem))

    it('blames the address a person typed, never the one of a catalog app', () => {
        expect(problemOf(failing('fetch failed (ENOTFOUND)'), true)).toBe('unreachable')
        expect(problemOf(failing('Not Found (HTTP 404)'), true)).toBe('unreachable')
        expect(problemOf(failing('fetch failed (ENOTFOUND)'), false)).toBe('outage')
    })

    it('reads a sign-in the server asks for as a refused key', () => {
        expect(problemOf({ name: 'acme', status: 'needs_auth', toolCount: 0 }, false)).toBe('rejected')
    })
})

describe('judgeConnection', () => {
    const urls = { acme: 'https://mcp.acme.test/mcp', other: 'https://other.test/mcp' }

    it('adds up the tools of every server that passed', () => {
        expect(
            judgeConnection(
                [
                    { name: 'acme', status: 'connected', toolCount: 9 },
                    { name: 'other', status: 'connected', toolCount: 3 },
                ],
                urls,
                false,
            ),
        ).toEqual({ outcome: 'passed', host: 'mcp.acme.test', toolCount: 12 })
    })

    it('puts a refusal ahead of an outage', () => {
        expect(judgeConnection([failing('no answer within 15s'), { ...failing('Unauthorized (HTTP 401)'), name: 'other' }], urls, false)).toMatchObject({ outcome: 'refused', problem: 'rejected', host: 'other.test' })
    })

    it('keeps the key through an outage', () => {
        expect(judgeConnection([failing('no answer within 15s')], urls, false)).toEqual({ outcome: 'outage', host: 'mcp.acme.test' })
    })
})

describe('problemOfErrorCode', () => {
    it('finds the step a refusal came back with', () => {
        expect(problemOfErrorCode('serviceUnreachable')).toBe('unreachable')
        expect(problemOfErrorCode('generic')).toBeNull()
        expect(problemOfErrorCode(undefined)).toBeNull()
    })
})
