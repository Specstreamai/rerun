import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { ENGINE_SECRETS_LOCKED_CODE } from '@rerun/contracts'
import { HttpError } from '../lib/errors.js'

const IV_BYTES = 12
const TAG_BYTES = 16

// The one line a sealed `.env` holds. It is a valid line of an env file on purpose: an engine from before
// sealing that rewrites the file (a rollback) keeps it among the keys it read, instead of writing back a
// file with no secret in it.
export const SEALED_ENV_KEY = 'RERUN_SEALED_V1'
// The whole content of a sealed JSON file (an OAuth token).
export const SEALED_JSON_PREFIX = 'rerun-sealed:v1:'

export type DataKey = { id: string; key: Buffer }

// A sealed file that cannot be opened: no key yet, a key of another workspace, or a file altered on
// disk. Never read as an empty file, so a read-modify-write can never wipe what it could not read.
export class SealedSecretError extends HttpError {
    constructor(message = 'The credentials of this engine are sealed and the app has not handed their key yet.') {
        super(503, message, ENGINE_SECRETS_LOCKED_CODE)
        this.name = 'SealedSecretError'
    }
}

// `<key id>:<iv><tag><cipher text>`, base64url. The key id says which key of the keyring opens it, and
// is the only thing bound to it: a file copied to another folder of the same workspace still opens.
export function sealPayload(plain: string, key: DataKey): string {
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv('aes-256-gcm', key.key, iv, { authTagLength: TAG_BYTES })
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return `${key.id}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`
}

export function payloadKeyId(payload: string): string | null {
    const colon = payload.indexOf(':')
    return colon > 0 ? payload.slice(0, colon) : null
}

export function openPayload(payload: string, keys: DataKey[]): string {
    const id = payloadKeyId(payload)
    const key = keys.find(candidate => candidate.id === id)
    if (!key) throw new SealedSecretError(keys.length ? 'A credential of this engine is sealed under a key the app does not hand it.' : undefined)
    const raw = Buffer.from(payload.slice(payload.indexOf(':') + 1), 'base64url')
    if (raw.length < IV_BYTES + TAG_BYTES) throw new SealedSecretError('A sealed credential of this engine is damaged.')
    try {
        const decipher = createDecipheriv('aes-256-gcm', key.key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
        decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
        return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
    } catch {
        throw new SealedSecretError('A sealed credential of this engine is damaged.')
    }
}

export type SecretFileKind = 'env' | 'json'

export const secretFileKind = (path: string): SecretFileKind => (path.endsWith('.env') ? 'env' : 'json')

const ENV_LINE_PREFIX = `${SEALED_ENV_KEY}=`

const isEnvelopeLine = (line: string) => line.trim().startsWith(ENV_LINE_PREFIX)

// The key id of a sealed content, or null for a content in clear.
export function sealedKeyId(content: string, kind: SecretFileKind): string | null {
    if (kind === 'json') return content.startsWith(SEALED_JSON_PREFIX) ? payloadKeyId(content.slice(SEALED_JSON_PREFIX.length).trim()) : null
    const line = content.split('\n').find(isEnvelopeLine)
    return line ? payloadKeyId(line.trim().slice(ENV_LINE_PREFIX.length)) : null
}

export function sealContent(plain: string, kind: SecretFileKind, key: DataKey): string {
    // Nothing to hide in an empty file, and an empty file stays readable by every engine.
    if (!plain.trim()) return plain
    const payload = sealPayload(plain, key)
    return kind === 'json' ? `${SEALED_JSON_PREFIX}${payload}` : `${ENV_LINE_PREFIX}${payload}\n`
}

// The content in clear. A sealed `.env` may carry lines in clear beside its sealed one (an engine from
// before sealing added a key to it): they come after the opened ones, so they win when parsed.
export function openContent(content: string, kind: SecretFileKind, keys: DataKey[]): string {
    if (kind === 'json') return content.startsWith(SEALED_JSON_PREFIX) ? openPayload(content.slice(SEALED_JSON_PREFIX.length).trim(), keys) : content
    const lines = content.split('\n')
    const envelope = lines.find(isEnvelopeLine)
    if (!envelope) return content
    const opened = openPayload(envelope.trim().slice(ENV_LINE_PREFIX.length), keys)
    const plainLines = lines.filter(line => !isEnvelopeLine(line) && line.trim())
    return plainLines.length ? `${opened}\n${plainLines.join('\n')}` : opened
}
