import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '../lib/atomic-write.js'
import { dataKeys } from './keyring.js'
import { openContent, secretFileKind } from './seal.js'

// Every read of a credential file goes through here: a file in clear reads as it always did, a sealed
// one is opened with the keyring, and one that cannot be opened throws `SealedSecretError`, never an
// empty content. Absent: null.
export async function readSecretFile(path: string): Promise<string | null> {
    if (!existsSync(path)) return null
    return openContent(await readFile(path, 'utf8'), secretFileKind(path), dataKeys())
}

// For the Vault, read where a run builds a shell's environment, which cannot wait.
export function readSecretFileSync(path: string): string | null {
    if (!existsSync(path)) return null
    return openContent(readFileSync(path, 'utf8'), secretFileKind(path), dataKeys())
}

// Readable by the engine's uid only, written whole or not at all. This release writes in clear: an
// engine it may be rolled back to could not read anything else.
export async function writeSecretFile(path: string, content: string): Promise<void> {
    await writeFileAtomic(path, content, { mode: 0o600 })
}
