import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseEnvFile } from '../lib/env-file.js'
import { SEALED_ENV_KEY, SEALED_JSON_PREFIX, SealedSecretError, openContent, openPayload, payloadKeyId, sealContent, sealPayload, sealedKeyId, secretFileKind } from './seal.js'

const key = { id: 'aaaaaaaaaaaaaaaa', key: randomBytes(32) }
const other = { id: 'bbbbbbbbbbbbbbbb', key: randomBytes(32) }

describe('sealed payloads', () => {
    it('open back to what was sealed, under a fresh IV each time', () => {
        const a = sealPayload('secret', key)
        const b = sealPayload('secret', key)
        expect(a).not.toBe(b)
        expect(payloadKeyId(a)).toBe(key.id)
        expect(openPayload(a, [other, key])).toBe('secret')
    })

    it('refuse a key id the keyring does not hold, with or without keys', () => {
        const payload = sealPayload('secret', key)
        expect(() => openPayload(payload, [])).toThrow(SealedSecretError)
        expect(() => openPayload(payload, [other])).toThrow(/does not hand it/)
    })

    it('refuse an altered or truncated payload', () => {
        const payload = sealPayload('secret', key)
        const raw = Buffer.from(payload.slice(17), 'base64url')
        raw[raw.length - 1] ^= 1
        expect(() => openPayload(`${key.id}:${raw.toString('base64url')}`, [key])).toThrow(/damaged/)
        expect(() => openPayload(`${key.id}:AAAA`, [key])).toThrow(/damaged/)
        expect(payloadKeyId('no-colon')).toBeNull()
    })

    it('answer 503 secrets_locked', () => {
        const error = new SealedSecretError()
        expect(error.status).toBe(503)
        expect(error.code).toBe('secrets_locked')
    })
})

describe('sealed files', () => {
    it('tells an env file from a JSON file by its name', () => {
        expect(secretFileKind('/x/agents/a/.env')).toBe('env')
        expect(secretFileKind('/x/agents/a/mcp/notion.json')).toBe('json')
    })

    it('seal a JSON file whole, and open it back', () => {
        const sealed = sealContent('{"accessToken":"t"}', 'json', key)
        expect(sealed.startsWith(`${SEALED_JSON_PREFIX}${key.id}:`)).toBe(true)
        expect(sealedKeyId(sealed, 'json')).toBe(key.id)
        expect(openContent(sealed, 'json', [key])).toBe('{"accessToken":"t"}')
    })

    it('seal an env file into one valid line an older engine keeps when it rewrites the file', () => {
        const sealed = sealContent('A=1\nB=2', 'env', key)
        expect(sealed.split('\n').filter(Boolean)).toHaveLength(1)
        const asAnOldEngineReadsIt = parseEnvFile(sealed)
        expect(Object.keys(asAnOldEngineReadsIt)).toEqual([SEALED_ENV_KEY])
        const asAnOldEngineWritesIt = (env: Record<string, string>) => Object.entries(env).map(([name, value]) => `${name}=${value}`).join('\n')
        const rewritten = asAnOldEngineWritesIt({ ...asAnOldEngineReadsIt, C: '3' })
        expect(parseEnvFile(openContent(rewritten, 'env', [key]))).toEqual({ A: '1', B: '2', C: '3' })
    })

    it('let the lines in clear of a mixed env file win over the sealed ones', () => {
        const mixed = `${sealContent('A=1\nB=2', 'env', key)}B=clear\n`
        expect(parseEnvFile(openContent(mixed, 'env', [key]))).toEqual({ A: '1', B: 'clear' })
    })

    it('read a file in clear as it is, and keep an empty file empty', () => {
        expect(sealedKeyId('A=1', 'env')).toBeNull()
        expect(sealedKeyId('{"a":1}', 'json')).toBeNull()
        expect(openContent('A=1', 'env', [])).toBe('A=1')
        expect(openContent('{"a":1}', 'json', [])).toBe('{"a":1}')
        expect(sealContent('', 'env', key)).toBe('')
        expect(sealContent('  \n', 'json', key)).toBe('  \n')
    })

    it('never open a sealed file without its key', () => {
        expect(() => openContent(sealContent('A=1', 'env', key), 'env', [])).toThrow(SealedSecretError)
        expect(() => openContent(sealContent('{}', 'json', key), 'json', [other])).toThrow(SealedSecretError)
    })
})
