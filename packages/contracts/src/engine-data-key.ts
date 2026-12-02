import { z } from 'zod'

// The keys that open what an engine keeps sealed on its disk (its connections, its Vault, the keys of
// its coworkers), handed by the hub to the engine of the workspace they belong to. The first one seals,
// every one opens: a rotation puts the new key in front and keeps the old one until nothing is sealed
// under it any more. `id` names a key without giving it away, and is written beside every sealed file.
// No key at all: the hub keeps nothing sealed for this workspace, and the engine writes in clear.
export const engineDataKeySchema = z.object({
    id: z.string().regex(/^[0-9a-f]{16}$/),
    // 32 bytes, base64.
    key: z.string().min(1),
})
export type EngineDataKey = z.infer<typeof engineDataKeySchema>

export const engineDataKeyringSchema = z.object({
    keys: z.array(engineDataKeySchema),
    // Whether the caller calls from the machine the hub knows the engine runs on. Always true where the
    // hub has no way to tell (a self-hosted install).
    callerMatches: z.boolean(),
})
export type EngineDataKeyring = z.infer<typeof engineDataKeyringSchema>

// What an engine says of its sealed secrets on `/health`. `plain`: it holds no key and nothing on its
// disk is sealed. `ready`: the key is in memory. `locked`: something is sealed and no key opens it, so
// every route that needs a secret answers 503 `secrets_locked` until the hub hands the key.
export const ENGINE_SECRETS_STATES = ['plain', 'ready', 'locked'] as const
export type EngineSecretsState = (typeof ENGINE_SECRETS_STATES)[number]

export const engineSecretsHealthSchema = z.object({
    state: z.enum(ENGINE_SECRETS_STATES),
    sealedFiles: z.number(),
    // As the hub last answered it, null until it has.
    callerMatches: z.boolean().nullable(),
    // Why the engine holds no key, when it holds none: `no-hub`, `no-key`, `unlinked`, `refused`,
    // `unreachable`, `unknown-key`.
    reason: z.string().nullable(),
})
export type EngineSecretsHealth = z.infer<typeof engineSecretsHealthSchema>

// The answer of an engine route that needs a secret it cannot open.
export const ENGINE_SECRETS_LOCKED_CODE = 'secrets_locked'
