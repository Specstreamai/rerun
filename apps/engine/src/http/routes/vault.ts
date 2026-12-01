import { Hono } from 'hono'
import { mcpTokenSchema, MCP_SERVER_NAME_RE } from '@rerun/contracts'
import { badRequest } from '../../lib/errors.js'
import {
    attachVaultItem,
    createVaultItem,
    deleteVaultItem,
    detachVaultItem,
    getVaultItem,
    instanceVaultItem,
    listVaultItems,
    toVaultSummary,
    updateVaultItem,
    updateVaultItemEnv,
    vaultItemExists,
    vaultItemUsage,
    isAttachedTo,
} from '../../vault/store.js'
import { clearVaultToken, saveVaultToken } from '../../vault/tokens.js'
import { applyVaultChange } from '../../vault/apply.js'
import type { LoadedVaultItem } from '../../vault/types.js'
import { probeMcpStatuses } from '../../tools/mcp-status.js'
import { workspaceDir } from '../../config/paths.js'

export const vaultRoutes = new Hono()

async function usersOf(id: string): Promise<string[]> {
    return vaultItemExists(id) ? vaultItemUsage(await getVaultItem(id)) : []
}

// Every write is followed by the coworkers it touched, those that held the item before and those
// that hold it now, being brought in line with it.
async function changing(id: string, write: () => Promise<LoadedVaultItem>): Promise<LoadedVaultItem> {
    const before = await usersOf(id)
    const item = await write()
    await applyVaultChange([...before, ...(await vaultItemUsage(item))])
    return item
}

// `?agent=<id>` narrows the list to what one coworker draws on: its own items and the shared ones.
vaultRoutes.get('/', async c => {
    const agentId = c.req.query('agent')
    const items = (await listVaultItems()).filter(item => !agentId || isAttachedTo(item, agentId))
    return c.json({ items: await Promise.all(items.map(toVaultSummary)) })
})

vaultRoutes.post('/', async c => {
    const item = await createVaultItem(await c.req.json())
    await applyVaultChange(await vaultItemUsage(item))
    return c.json(await toVaultSummary(item), 201)
})

vaultRoutes.get('/:id', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    return c.json(await toVaultSummary(await getVaultItem(id)))
})

vaultRoutes.patch('/:id', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const patch = await c.req.json()
    return c.json(await toVaultSummary(await changing(id, () => updateVaultItem(id, patch))))
})

// Answers the names of the variables the item now holds, never a value.
vaultRoutes.patch('/:id/env', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const input = await c.req.json()
    const item = await changing(id, () => updateVaultItemEnv(id, input))
    return c.json({ keys: Object.keys(item.env).sort() })
})

vaultRoutes.post('/:id/instance', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const input = await c.req.json()
    return c.json(await toVaultSummary(await changing(id, () => instanceVaultItem(id, input))))
})

vaultRoutes.put('/:id/agents/:agentId', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const agentId = c.req.param('agentId')
    return c.json(await toVaultSummary(await changing(id, () => attachVaultItem(id, agentId))))
})

vaultRoutes.delete('/:id/agents/:agentId', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const agentId = c.req.param('agentId')
    return c.json(await toVaultSummary(await changing(id, () => detachVaultItem(id, agentId))))
})

function serverParam(name: string): string {
    if (!MCP_SERVER_NAME_RE.test(name)) throw badRequest(`Invalid MCP server name: ${JSON.stringify(name)}`)
    return name
}

vaultRoutes.put('/:id/tokens/:server', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const token = mcpTokenSchema.parse(await c.req.json())
    await saveVaultToken(id, serverParam(c.req.param('server')), { ...token, obtainedAt: token.obtainedAt ?? Date.now() })
    return c.json({ ok: true })
})

vaultRoutes.delete('/:id/tokens/:server', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    await clearVaultToken(id, serverParam(c.req.param('server')))
    return c.json({ ok: true })
})

// Dials the item's remote servers with its own variables, before or without any coworker holding it,
// so the hub can tell a key that works from one that does not the moment it is typed. A server the
// engine would have to start is left out: starting it says nothing about the key.
vaultRoutes.get('/:id/mcp-servers/status', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const item = await getVaultItem(id)
    const names = c.req.queries('name')
    const servers = item.config.mcpServers.filter(server => server.url && (!names || names.includes(server.name))).map(server => ({ ...server, vaultItemId: id }))
    const holder = (await vaultItemUsage(item))[0] ?? id
    return c.json({ servers: await probeMcpStatuses(holder, servers, item.env, { cwd: workspaceDir(holder), env: {} }) })
})

// Who loses the item if it goes, for the UI to name them before the delete.
vaultRoutes.get('/:id/usage', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    return c.json({ agentIds: await vaultItemUsage(await getVaultItem(id)) })
})

vaultRoutes.delete('/:id', async c => {
    const id = c.req.param('id')
    if (!vaultItemExists(id)) return c.json({ error: 'vault item not found' }, 404)
    const { detached } = await deleteVaultItem(id)
    await applyVaultChange(detached)
    return c.json({ deleted: id, detached })
})
