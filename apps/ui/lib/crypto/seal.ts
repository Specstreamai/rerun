import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto'

const GCM_IV_BYTES = 12
const GCM_TAG_BYTES = 16

export type Sealer = {
    seal: (secret: string) => string
    open: (sealed: string) => string
    opens: (sealed: string) => boolean
}

// AES-256-GCM under a key derived (HKDF) from a server secret, so a column can hold a secret the hub
// must read back in clear. `info` keeps each use on a key of its own. `keyEnv` names a variable of
// several keys, comma separated: the first one seals, every one opens, so it is rotated by putting
// the new key in front of the old one. Without it the service key every hub already has seals, so a
// self-hosted install has nothing to configure; it is still tried last, for an install that names a
// key of its own later.
export function createSealer({ info, keyEnv }: { info: string; keyEnv: string }): Sealer {
    function secrets(): string[] {
        const own = (process.env[keyEnv] ?? '')
            .split(',')
            .map(entry => entry.trim())
            .filter(Boolean)
        const service = process.env.SUPABASE_SECRET_KEY
        const all = service ? [...own, service] : own
        if (!all.length) throw new Error(`Neither ${keyEnv} nor SUPABASE_SECRET_KEY is configured on this server.`)
        return all
    }

    const keyOf = (secret: string) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32))

    function seal(secret: string): string {
        const iv = randomBytes(GCM_IV_BYTES)
        const cipher = createCipheriv('aes-256-gcm', keyOf(secrets()[0]), iv, { authTagLength: GCM_TAG_BYTES })
        const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
        return [iv, cipher.getAuthTag(), body].map(part => part.toString('base64url')).join('.')
    }

    function open(sealed: string): string {
        const [iv, tag, body] = sealed.split('.').map(part => Buffer.from(part, 'base64url'))
        if (iv?.length !== GCM_IV_BYTES || tag?.length !== GCM_TAG_BYTES || !body?.length) throw new Error('Invalid sealed secret')
        for (const secret of secrets()) {
            try {
                const decipher = createDecipheriv('aes-256-gcm', keyOf(secret), iv, { authTagLength: GCM_TAG_BYTES })
                decipher.setAuthTag(tag)
                return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
            } catch {
                // Sealed under another key: the next one is tried.
            }
        }
        throw new Error('The sealed secret opens with none of the keys of this server.')
    }

    function opens(sealed: string): boolean {
        try {
            open(sealed)
            return true
        } catch {
            return false
        }
    }

    return { seal, open, opens }
}
