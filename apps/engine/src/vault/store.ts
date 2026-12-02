import { mkdir, rm } from 'node:fs/promises'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import {
    MCP_SERVER_NAME_RE,
    VAULT_REDACTED,
    redactVaultValue,
    renameMcpPlaceholders,
    vaultItemConfigSchema,
    type CreateVaultItemInput,
    type InstanceVaultItemInput,
    type UpdateVaultItemEnvInput,
    type UpdateVaultItemInput,
    type VaultItemConfig,
    type VaultItemSummary,
    createVaultItemSchema,
    instanceVaultItemSchema,
    updateVaultItemEnvSchema,
    updateVaultItemSchema,
} from '@rerun/contracts'
import { vaultDir, vaultItemDir, vaultItemEnvPath, vaultItemPath, vaultMcpCredentialsDir, isPathSegment } from '../config/paths.js'
import { parseEnvFile, serializeEnv, writeEnvFile } from '../lib/env-file.js'
import { readSecretFileSync } from '../secrets/files.js'
import { assertSecretsOpen } from '../secrets/keyring.js'
import { SealedSecretError } from '../secrets/seal.js'
import { writeFileAtomic } from '../lib/atomic-write.js'
import { badRequest, notFound } from '../lib/errors.js'
import { newId, nowIso } from '../lib/ids.js'
import { withKeyedLock } from '../lib/lock.js'
import { logger } from '../lib/logger.js'
import { agentExists, listAgentIdsOnDisk } from '../agents/loader.js'
import { BRIDGE_SERVER_NAME } from '../agents/types.js'
import { findVaultConflicts, VaultConflictError } from './conflicts.js'
import { clearVaultToken, copyVaultTokens, listVaultTokenServers } from './tokens.js'
import { pruneCredentialFiles } from '../tools/mcp-file-secrets.js'
import type { LoadedVaultItem } from './types.js'
import { productName } from '../brand/brand.js'

// Every write that changes who holds what (an item, its servers, its variables, its attachments)
// goes through this one lock: the conflict check reads every other item, and two attachments made
// at once must not both pass it. Tokens have locks of their own, per item and server.
const VAULT_LOCK = 'vault'

export function withVaultLock<T>(fn: () => Promise<T>): Promise<T> {
    return withKeyedLock(VAULT_LOCK, fn)
}

const cache = new Map<string, LoadedVaultItem>()
let fullyListed = false

// Dropped by tests and by anything that writes the folder behind the store's back (a migration).
export function forgetVaultCache(): void {
    cache.clear()
    fullyListed = false
}

export function vaultItemExists(id: string): boolean {
    return isPathSegment(id) && existsSync(vaultItemPath(id))
}

// Read synchronously on purpose: a run reads the Vault where it builds a shell's environment, which
// cannot wait, and the folder holds a handful of small files read once and then kept in memory.
function loadFromDisk(id: string): LoadedVaultItem {
    const config = vaultItemConfigSchema.parse(JSON.parse(readFileSync(vaultItemPath(id), 'utf8')))
    const env = parseEnvFile(readSecretFileSync(vaultItemEnvPath(id)) ?? '')
    return { id, config, env }
}

function reload(id: string): LoadedVaultItem {
    const item = loadFromDisk(id)
    cache.set(id, item)
    return item
}

export async function getVaultItem(id: string): Promise<LoadedVaultItem> {
    const cached = cache.get(id)
    if (cached) return cached
    if (!vaultItemExists(id)) throw notFound('vault item')
    return reload(id)
}

// An item the engine cannot read is left out rather than failing the whole list: one hand-edited
// file must not take every other account of the workspace with it.
export function listVaultItemsSync(): LoadedVaultItem[] {
    assertSecretsOpen()
    if (!fullyListed) {
        const root = vaultDir()
        const names = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : []
        cache.clear()
        for (const name of names) {
            if (!vaultItemExists(name)) continue
            try {
                reload(name)
            } catch (err) {
                // Sealed and no key to open it: the whole Vault is closed, never listed without it.
                if (err instanceof SealedSecretError) throw err
                logger.warn({ item: name, err: String(err) }, 'vault item left unread')
            }
        }
        fullyListed = true
    }
    return [...cache.values()].sort((a, b) => a.config.createdAt.localeCompare(b.config.createdAt) || a.id.localeCompare(b.id))
}

export async function listVaultItems(): Promise<LoadedVaultItem[]> {
    return listVaultItemsSync()
}

export function isAttachedTo(item: Pick<LoadedVaultItem, 'config'>, agentId: string): boolean {
    return item.config.sharedWithAll || item.config.agentIds.includes(agentId)
}

// What a coworker draws on from the Vault: the items attached to it and those shared with everyone.
export function vaultItemsForAgent(agentId: string): LoadedVaultItem[] {
    return listVaultItemsSync().filter(item => isAttachedTo(item, agentId))
}

// The item as last written, or null once it is gone: a run holding a server of a deleted item
// resolves it against nothing rather than failing.
export function findVaultItem(id: string): LoadedVaultItem | null {
    listVaultItemsSync()
    return cache.get(id) ?? null
}

const redactRecord = (record: Record<string, string>) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, redactVaultValue(value)]))

export async function toVaultSummary(item: LoadedVaultItem): Promise<VaultItemSummary> {
    const mcpServers = item.config.mcpServers.map(server => ({ ...server, env: redactRecord(server.env), headers: redactRecord(server.headers) }))
    return { id: item.id, ...item.config, mcpServers, envKeys: Object.keys(item.env).sort(), tokens: await listVaultTokenServers(item.id) }
}

// The coworkers that would lose the item: every one on the box when it is shared, else the ones it
// names that still exist.
export async function vaultItemUsage(item: LoadedVaultItem): Promise<string[]> {
    const onDisk = await listAgentIdsOnDisk()
    if (item.config.sharedWithAll) return onDisk.sort()
    return item.config.agentIds.filter(id => onDisk.includes(id))
}

function assertServers(config: Pick<VaultItemConfig, 'mcpServers' | 'skills'>): void {
    for (const server of config.mcpServers) {
        if ([...Object.values(server.headers), ...Object.values(server.env)].includes(VAULT_REDACTED)) throw badRequest('A server cannot be written back with a value the Vault redacted')
        if (server.name === BRIDGE_SERVER_NAME) throw badRequest(`"${BRIDGE_SERVER_NAME}" is reserved for ${productName()}'s own tools`)
        if (!MCP_SERVER_NAME_RE.test(server.name)) throw badRequest(`Invalid MCP server name: ${JSON.stringify(server.name)}`)
    }
    const slugs = config.skills.map(skill => skill.slug)
    if (new Set(slugs).size !== slugs.length) throw badRequest('Two skills of one item cannot share a slug')
}

// A paid app is billed per coworker it is plugged into, so it is never handed to everyone at once.
function assertShareable(config: Pick<VaultItemConfig, 'app' | 'sharedWithAll'>): void {
    if (config.sharedWithAll && config.app) throw badRequest('A paid app is attached coworker by coworker, never to everyone')
}

async function assertAgentsExist(agentIds: string[]): Promise<void> {
    const missing = agentIds.filter(id => !isPathSegment(id) || !agentExists(id))
    if (missing.length > 0) throw notFound(`agent ${missing.join(', ')}`)
}

async function assertNoConflicts(candidate: LoadedVaultItem): Promise<void> {
    const others = (await listVaultItems()).filter(item => item.id !== candidate.id)
    const conflicts = findVaultConflicts(candidate, others, await listAgentIdsOnDisk())
    if (conflicts.length > 0) throw new VaultConflictError(conflicts)
}

async function writeItemConfig(id: string, config: VaultItemConfig): Promise<void> {
    await writeFileAtomic(vaultItemPath(id), `${JSON.stringify(config, null, 4)}\n`, { mode: 0o600 })
}

export async function createVaultItem(input: CreateVaultItemInput, id = newId()): Promise<LoadedVaultItem> {
    if (!isPathSegment(id)) throw badRequest('Invalid vault item id')
    const { env, ...fields } = createVaultItemSchema.parse(input)
    const now = nowIso()
    const config = vaultItemConfigSchema.parse({ ...fields, agentIds: [...new Set(fields.agentIds)], createdAt: now, updatedAt: now })
    assertServers(config)
    assertShareable(config)
    // A refused value must fail before the folder exists, or the Vault would list an item nobody made.
    serializeEnv(env)
    return withVaultLock(async () => {
        if (vaultItemExists(id)) throw badRequest(`A vault item ${id} already exists`)
        await assertAgentsExist(config.agentIds)
        await assertNoConflicts({ id, config, env })
        await mkdir(vaultItemDir(id), { recursive: true, mode: 0o700 })
        // The secrets first and `item.json` last: a folder without it is never listed, so a crash in
        // between leaves nothing half made on screen.
        await writeItemEnv(id,env)
        await writeItemConfig(id, config)
        return reload(id)
    })
}

export async function updateVaultItem(id: string, patch: UpdateVaultItemInput): Promise<LoadedVaultItem> {
    const parsed = updateVaultItemSchema.parse(patch)
    return withVaultLock(async () => {
        const current = await getVaultItem(id)
        // `null` clears an optional field; `undefined` leaves it as it is.
        const merged: Record<string, unknown> = { ...current.config }
        for (const [field, value] of Object.entries(parsed)) {
            if (value === undefined) continue
            if (value === null && field !== 'slug') delete merged[field]
            else merged[field] = value
        }
        const config = vaultItemConfigSchema.parse({ ...merged, updatedAt: nowIso() })
        assertServers(config)
        assertShareable(config)
        // A patch that leaves what the item puts on a coworker alone (its status, its label) cannot
        // create a clash, and must go through even next to one: a sign-out has to be recorded.
        if (parsed.mcpServers !== undefined || parsed.skills !== undefined || parsed.sharedWithAll !== undefined) await assertNoConflicts({ id, config, env: current.env })
        await writeItemConfig(id, config)
        return reload(id)
    })
}

async function writeItemEnv(id: string, env: Record<string, string>): Promise<void> {
    await writeEnvFile(vaultItemEnvPath(id), env)
    await pruneCredentialFiles(vaultMcpCredentialsDir(id), env)
}

export async function updateVaultItemEnv(id: string, input: UpdateVaultItemEnvInput): Promise<LoadedVaultItem> {
    const { set, remove } = updateVaultItemEnvSchema.parse(input)
    return withVaultLock(async () => {
        const current = await getVaultItem(id)
        const env = { ...current.env }
        for (const key of remove) delete env[key]
        Object.assign(env, set)
        serializeEnv(env)
        await assertNoConflicts({ id, config: current.config, env })
        await writeItemEnv(id,env)
        await writeItemConfig(id, { ...current.config, updatedAt: nowIso() })
        return reload(id)
    })
}

function renamedServers(config: VaultItemConfig, servers: Record<string, string>, env: Record<string, string>): VaultItemConfig['mcpServers'] {
    const swap = (value: string) => renameMcpPlaceholders(value, name => env[name])
    const swapRecord = (record: Record<string, string>) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, swap(value)]))
    return config.mcpServers.map(server => ({
        ...server,
        name: servers[server.name] ?? server.name,
        ...(server.url === undefined ? {} : { url: swap(server.url) }),
        ...(server.command === undefined ? {} : { command: swap(server.command) }),
        args: server.args.map(swap),
        env: swapRecord(server.env),
        headers: swapRecord(server.headers),
    }))
}

function renamedTarget<T extends { serverName: string }>(target: T | undefined, servers: Record<string, string>): T | undefined {
    return target ? { ...target, serverName: servers[target.serverName] ?? target.serverName } : undefined
}

// Written so that a crash at any step leaves an item that still works: the new variables join the old
// ones and the tokens are copied under the new names, `item.json` switches to them, and only then do
// the old variables and tokens go. A call stopped before the switch is made again from the start,
// under any instance; one stopped after it is finished by a call with the same instance.
export async function instanceVaultItem(id: string, input: InstanceVaultItemInput): Promise<LoadedVaultItem> {
    const { instanceId, label, servers: serverRenames, env: envRenames } = instanceVaultItemSchema.parse(input)
    return withVaultLock(async () => {
        const current = await getVaultItem(id)
        const env = Object.fromEntries(Object.entries(envRenames).filter(([from, to]) => from !== to && from in current.env))
        const ownServers = new Set(current.config.mcpServers.map(server => server.name))
        if (current.config.instanceId === instanceId) {
            for (const [from, to] of Object.entries(serverRenames)) if (ownServers.has(to) && !ownServers.has(from)) await clearVaultToken(id, from)
            const leftovers = Object.keys(env).filter(from => env[from] in current.env)
            if (leftovers.length === 0) return current
            await writeItemEnv(id,Object.fromEntries(Object.entries(current.env).filter(([key]) => !leftovers.includes(key))))
            return reload(id)
        }
        if (current.config.instanceId) throw badRequest(`Vault item ${id} already has an instance`)
        if (current.config.kind !== 'service') throw badRequest('Only the account of an app takes an instance')

        const servers = Object.fromEntries(Object.entries(serverRenames).filter(([from, to]) => from !== to && ownServers.has(from)))
        // A new name already held is one a call stopped half way wrote next to the old one.
        const targets = new Set(Object.values(env))
        const nextEnv: Record<string, string> = {}
        for (const [key, value] of Object.entries(current.env)) if (!targets.has(key) || key in env) nextEnv[env[key] ?? key] = value
        const config = vaultItemConfigSchema.parse({
            ...current.config,
            mcpServers: renamedServers(current.config, servers, env),
            oauth: renamedTarget(current.config.oauth, servers),
            managed: renamedTarget(current.config.managed, servers),
            composio: renamedTarget(current.config.composio, servers),
            app: renamedTarget(current.config.app, servers),
            instanceId,
            ...(label ? { label } : {}),
            updatedAt: nowIso(),
        })
        assertServers(config)
        if (new Set(config.mcpServers.map(server => server.name)).size !== config.mcpServers.length) throw badRequest('Two servers of one item cannot share a name')
        await assertNoConflicts({ id, config, env: nextEnv })

        await writeItemEnv(id,{ ...current.env, ...nextEnv })
        await copyVaultTokens(id, servers)
        await writeItemConfig(id, config)
        await writeItemEnv(id,nextEnv)
        const renamed = new Set(config.mcpServers.map(server => server.name))
        for (const from of Object.keys(servers)) if (!renamed.has(from)) await clearVaultToken(id, from)
        return reload(id)
    })
}

export async function attachVaultItem(id: string, agentId: string): Promise<LoadedVaultItem> {
    return withVaultLock(async () => {
        const current = await getVaultItem(id)
        await assertAgentsExist([agentId])
        if (current.config.agentIds.includes(agentId)) return current
        const config = { ...current.config, agentIds: [...current.config.agentIds, agentId], updatedAt: nowIso() }
        await assertNoConflicts({ id, config, env: current.env })
        await writeItemConfig(id, config)
        return reload(id)
    })
}

export async function detachVaultItem(id: string, agentId: string): Promise<LoadedVaultItem> {
    return withVaultLock(async () => {
        const current = await getVaultItem(id)
        if (!current.config.agentIds.includes(agentId)) return current
        await writeItemConfig(id, { ...current.config, agentIds: current.config.agentIds.filter(other => other !== agentId), updatedAt: nowIso() })
        return reload(id)
    })
}

export async function deleteVaultItem(id: string): Promise<{ detached: string[] }> {
    return withVaultLock(async () => {
        const current = await getVaultItem(id)
        const detached = await vaultItemUsage(current)
        cache.delete(id)
        await rm(vaultItemDir(id), { recursive: true, force: true })
        await rm(vaultMcpCredentialsDir(id), { recursive: true, force: true })
        return { detached }
    })
}

// A copy of a coworker on the same box holds what the coworker held, as it keeps the rest of its
// folder. An item that would clash on the copy, which the source passed, is left out with a log.
export async function copyVaultAttachments(fromAgentId: string, toAgentId: string): Promise<string[]> {
    return withVaultLock(async () => {
        await assertAgentsExist([toAgentId])
        const attached: string[] = []
        for (const item of await listVaultItems()) {
            if (!item.config.agentIds.includes(fromAgentId) || item.config.agentIds.includes(toAgentId)) continue
            const config = { ...item.config, agentIds: [...item.config.agentIds, toAgentId], updatedAt: nowIso() }
            try {
                await assertNoConflicts({ id: item.id, config, env: item.env })
            } catch (err) {
                logger.warn({ item: item.id, agent: toAgentId, err: String(err) }, 'vault item left off a duplicated agent')
                continue
            }
            await writeItemConfig(item.id, config)
            reload(item.id)
            attached.push(item.id)
        }
        return attached
    })
}

// A coworker deleted from the box leaves every item it was attached to, so a coworker created later
// under the same id never inherits its accounts.
export async function forgetVaultAgent(agentId: string): Promise<string[]> {
    return withVaultLock(async () => {
        const touched: string[] = []
        for (const item of await listVaultItems()) {
            if (!item.config.agentIds.includes(agentId)) continue
            await writeItemConfig(item.id, { ...item.config, agentIds: item.config.agentIds.filter(other => other !== agentId), updatedAt: nowIso() })
            await reload(item.id)
            touched.push(item.id)
        }
        return touched
    })
}
