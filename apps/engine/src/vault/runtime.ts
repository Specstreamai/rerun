import { vaultAccountLabel } from '@rerun/contracts'

import type { LoadedAgent, McpServer } from '../agents/types.js'
import type { ConnectorServerState } from '../services/registry.js'
import { vaultItemsForAgent } from './store.js'
import type { LoadedVaultItem } from './types.js'

// A server a run got from the Vault rather than from the coworker's own config. The tag only lives
// in memory, between the list and `prepareMcpServer`, which takes it off before anything dials.
export type AgentMcpServer = McpServer & { vaultItemId?: string }

type VaultHolder = Pick<LoadedAgent, 'id' | 'config'> & { hubAgentId?: string }

// A run draws on its own coworker's Vault, and a delegate on the one of the coworker it works for.
export function attachedVaultItems(agent: VaultHolder): LoadedVaultItem[] {
    return vaultItemsForAgent(agent.hubAgentId ?? agent.id)
}

// The variables of every attached item, for the coworker's shell. They win over the coworker's own
// `.env`: the Vault is where the workspace keeps the value it means today. Two attached items never
// set the same one, the attachment refuses it. A server of the coworker's own never reads them.
export function vaultEnvFor(agent: VaultHolder): Record<string, string> {
    return Object.assign({}, ...attachedVaultItems(agent).map(item => item.env)) as Record<string, string>
}

// The servers a run dials: those of the attached items, then the coworker's own. One of its own
// under a name an item also carries is the copy a migration left behind, and the item wins.
export function agentMcpServers(agent: VaultHolder): AgentMcpServer[] {
    const fromVault = attachedVaultItems(agent).flatMap(item => item.config.mcpServers.map(server => ({ ...server, vaultItemId: item.id })))
    const taken = new Set(fromVault.map(server => server.name))
    return [...fromVault, ...agent.config.mcpServers.filter(server => !taken.has(server.name))]
}

// A server of the workspace's Vault is signed in from the Vault, once for every coworker using it: a
// device sign-in would land in this coworker's folder, where nothing reads it, and the Connect card
// of the chat only knows the coworker's own servers.
export function vaultServerNote(name: string, agent: VaultHolder): string | null {
    const server = agentMcpServers(agent).find(candidate => candidate.name === name && candidate.vaultItemId)
    return server ? `"${name}" comes from the workspace's Vault and is shared with other coworkers. Ask the user to sign in to it from the Vault (workspace menu, Vault); you cannot sign it in yourself.` : null
}

// A custom server of the Vault waiting on its sign-in, never made or refused since: no catalog app
// stands behind it to suggest, only the Vault signs it in.
export function vaultServerSignedOut(name: string, agent: VaultHolder): boolean {
    return attachedVaultItems(agent).some(item => item.config.kind !== 'service' && item.config.status === 'needs_auth' && item.config.mcpServers.some(server => server.name === name))
}

// Where the setup of each catalog app of the Vault stands, in the shape a coworker's own connectors
// report it. A custom server is left to its headers, its token or vaultServerSignedOut.
export function vaultServerStates(agent: VaultHolder): Map<string, ConnectorServerState> {
    const states = new Map<string, ConnectorServerState>()
    for (const item of attachedVaultItems(agent)) {
        if (item.config.kind !== 'service') continue
        const label = vaultAccountLabel(item.config)
        const state: ConnectorServerState = {
            key: `vault:${item.id}`,
            slug: item.config.slug ?? item.config.name,
            ...(label ? { label } : {}),
            status: item.config.status,
            isDefault: !item.config.instanceId,
        }
        for (const server of item.config.mcpServers) states.set(server.name, state)
    }
    return states
}
