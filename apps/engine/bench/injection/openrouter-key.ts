import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const envFile = resolve(import.meta.dirname, '../../../ui/.env')

export function openrouterKey(): string {
    if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY
    const line = existsSync(envFile) ? readFileSync(envFile, 'utf8').match(/^OPENROUTER_API_KEY=(.+)$/m)?.[1] : undefined
    const key = line?.trim().replace(/^["']|["']$/g, '')
    if (!key) throw new Error('OPENROUTER_API_KEY is neither in the environment nor in apps/ui/.env')
    return key
}
