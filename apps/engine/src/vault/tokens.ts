import { existsSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { isPathSegment, vaultItemPath, vaultTokenPath, vaultTokensDir } from '../config/paths.js'
import { readSecretFile, writeSecretFile } from '../secrets/files.js'
import { SealedSecretError } from '../secrets/seal.js'
import { assertSecretsOpen } from '../secrets/keyring.js'
import type { StoredToken } from '../tools/mcp-auth.js'
import { writeBackAdoptedToken } from './adopted.js'

// One token per item and server, whatever the number of coworkers drawing on it: a single refresh
// lineage, so two runs never rotate the same refresh token against each other.
export async function saveVaultToken(itemId: string, server: string, token: StoredToken): Promise<void> {
    // A refresh landing after the item was deleted must not bring its folder back with a live token.
    if (!existsSync(vaultItemPath(itemId))) return
    await mkdir(vaultTokensDir(itemId), { recursive: true, mode: 0o700 })
    await writeSecretFile(vaultTokenPath(itemId, server), JSON.stringify(token, null, 4))
    await writeBackAdoptedToken(itemId, server, token)
}

export async function loadVaultToken(itemId: string, server: string): Promise<StoredToken | null> {
    if (!isPathSegment(server)) return null
    assertSecretsOpen()
    try {
        const text = await readSecretFile(vaultTokenPath(itemId, server))
        return text === null ? null : (JSON.parse(text) as StoredToken)
    } catch (err) {
        // A token that cannot be opened is not a signed-out account: the sign-in must not be dropped.
        if (err instanceof SealedSecretError) throw err
        return null
    }
}

export async function clearVaultToken(itemId: string, server: string): Promise<void> {
    if (!isPathSegment(server)) return
    await rm(vaultTokenPath(itemId, server), { force: true })
}

// Copied, not moved: until `item.json` names the new servers, the old names are the ones a run reads.
export async function copyVaultTokens(itemId: string, servers: Record<string, string>): Promise<void> {
    for (const [from, to] of Object.entries(servers)) {
        if (!isPathSegment(from) || !isPathSegment(to)) continue
        const token = await readSecretFile(vaultTokenPath(itemId, from))
        if (token === null) continue
        await writeSecretFile(vaultTokenPath(itemId, to), token)
    }
}

export async function listVaultTokenServers(itemId: string): Promise<string[]> {
    const dir = vaultTokensDir(itemId)
    if (!existsSync(dir)) return []
    const names = await readdir(dir)
    return names
        .filter(name => name.endsWith('.json') && !name.endsWith('.tmp'))
        .map(name => name.slice(0, -'.json'.length))
        .sort()
}
