import { badRequest } from './errors.js'
import { readSecretFile, writeSecretFile } from '../secrets/files.js'
import { SEALED_ENV_KEY } from '../secrets/seal.js'

export function parseEnvFile(text: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const eq = trimmed.indexOf('=')
        if (eq === -1) continue
        const key = trimmed.slice(0, eq).trim()
        let value = trimmed.slice(eq + 1).trim()
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
        out[key] = value
    }
    return out
}

// One line per key, so a line break inside a value would write a second key the caller never set.
// Surrounding whitespace is trimmed here because parseEnvFile drops it on the way back anyway. The
// name of the sealed line is refused: written in clear, it would read back as a sealed file no key opens.
export function serializeEnv(env: Record<string, string>): string {
    return Object.entries(env)
        .map(([k, v]) => {
            if (!k || /[=\r\n]/.test(k)) throw badRequest(`Invalid environment variable name: ${JSON.stringify(k)}`)
            if (k.trim() === SEALED_ENV_KEY) throw badRequest(`${SEALED_ENV_KEY} is a name the engine keeps for itself.`)
            const value = v.trim()
            if (/[\r\n]/.test(value)) throw badRequest(`The value of ${k} cannot contain a line break.`)
            return `${k}=${value}`
        })
        .join('\n')
}

// A sealed file opens with the keyring, and one it cannot open throws rather than read as no keys.
export async function readEnvFile(path: string): Promise<Record<string, string>> {
    return parseEnvFile((await readSecretFile(path)) ?? '')
}

export async function writeEnvFile(path: string, env: Record<string, string>): Promise<void> {
    await writeSecretFile(path, serializeEnv(env))
}
