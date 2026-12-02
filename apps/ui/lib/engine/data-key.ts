import 'server-only'

import { createHash, hkdfSync } from 'crypto'
import type { EngineDataKey } from '@rerun/contracts'

const KEY_BYTES = 32
const KEY_ID_HEX = 16

// ENGINE_DATA_SEAL_KEY, several comma separated: the first one seals, every one opens, so a rotation
// puts the new key in front of the old one. Nothing is stored per workspace: its key is derived, so a
// copy of the database (staging, a test slot, a laptop) carries no key with it. Without the variable
// the hub has no key to hand, and every engine keeps writing in clear: there is no fallback key.
function masterKeys(): string[] {
    return (process.env.ENGINE_DATA_SEAL_KEY ?? '')
        .split(',')
        .map(entry => entry.trim())
        .filter(Boolean)
}

function derivedKey(master: string, workspaceId: number): Buffer {
    return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `rerun engine data v1:${workspaceId}`, KEY_BYTES))
}

export function workspaceDataKeyring(workspaceId: number): EngineDataKey[] {
    return masterKeys().map(master => {
        const key = derivedKey(master, workspaceId)
        return { id: createHash('sha256').update(key).digest('hex').slice(0, KEY_ID_HEX), key: key.toString('base64') }
    })
}
