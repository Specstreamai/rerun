import type { Database } from '@/app/api/database.types'
import type { AuthenticatedApiKey } from './api-keys'

export const TOOL_GROUPS = ['coworkers', 'conversations', 'memory', 'databases', 'automations', 'vault'] as const
export type ToolGroup = (typeof TOOL_GROUPS)[number]

export const TOOL_LEVELS = ['none', 'read', 'write'] as const
export type ToolLevel = (typeof TOOL_LEVELS)[number]

export type ToolAccess = Record<ToolGroup, ToolLevel>

const GROUP_TITLE: Record<ToolGroup, string> = {
    coworkers: 'Coworkers',
    conversations: 'Conversations',
    memory: 'Memory and files',
    databases: 'Databases',
    automations: 'Automations',
    vault: 'Vault and apps',
}

type ToolClass = { group: ToolGroup; write: boolean }

const read = (group: ToolGroup): ToolClass => ({ group, write: false })
const write = (group: ToolGroup): ToolClass => ({ group, write: true })

// Every tool of the account server, in one group, as a read or a write. A tool missing here is
// refused to every read only or custom key, and the test of this file fails on it.
export const TOOL_ACCESS: Readonly<Record<string, ToolClass>> = {
    list_spaces: read('coworkers'),
    create_boxes: write('coworkers'),
    rename_box: write('coworkers'),
    delete_box: write('coworkers'),
    list_agents: read('coworkers'),
    get_team_status: read('coworkers'),
    get_agent: read('coworkers'),
    create_agent: write('coworkers'),
    update_agent: write('coworkers'),
    list_ai_connections: read('coworkers'),
    set_default_model: write('coworkers'),
    delete_agent: write('coworkers'),
    list_skills: read('coworkers'),
    get_skill: read('coworkers'),
    read_skill_file: read('coworkers'),
    upsert_skill: write('coworkers'),
    delete_skill: write('coworkers'),
    plan_agent_share: read('coworkers'),
    create_agent_share: write('coworkers'),
    list_agent_shares: read('coworkers'),
    revoke_agent_share: write('coworkers'),
    list_templates: read('coworkers'),
    get_template: read('coworkers'),
    create_template: write('coworkers'),
    update_template: write('coworkers'),
    submit_template: write('coworkers'),
    withdraw_template: write('coworkers'),
    delete_template: write('coworkers'),
    list_capture_sources: read('coworkers'),
    plan_template_capture: read('coworkers'),
    capture_template_agents: write('coworkers'),
    remove_template_agent: write('coworkers'),
    add_template_image: write('coworkers'),
    search_template_library: read('coworkers'),
    install_template: write('coworkers'),

    send_message: write('conversations'),
    list_runs: read('conversations'),
    get_run: read('conversations'),
    list_conversations: read('conversations'),
    read_conversation: read('conversations'),
    search_conversations: read('conversations'),
    cancel_run: write('conversations'),
    archive_conversation: write('conversations'),
    restore_conversation: write('conversations'),
    delete_conversation: write('conversations'),
    list_pending_cards: read('conversations'),
    answer_card: write('conversations'),

    write_memory: write('memory'),
    update_memory: write('memory'),
    upload_workspace_file: write('memory'),
    list_memories: read('memory'),
    recall_memories: read('memory'),
    search_brain: read('memory'),
    delete_memory: write('memory'),
    list_files: read('memory'),
    read_file: read('memory'),
    list_brain_pages: read('memory'),
    get_brain_page: read('memory'),
    write_brain_page: write('memory'),
    delete_brain_page: write('memory'),
    list_published_pages: read('memory'),
    publish_file: write('memory'),
    update_published_page: write('memory'),
    unpublish_page: write('memory'),

    list_tables: read('databases'),
    db_query: read('databases'),
    db_execute: write('databases'),
    list_space_tables: read('databases'),
    space_db_query: read('databases'),
    space_db_execute: write('databases'),

    list_schedules: read('automations'),
    upsert_schedule: write('automations'),
    run_schedule_now: write('automations'),
    delete_schedule: write('automations'),
    list_triggers: read('automations'),
    upsert_trigger: write('automations'),
    test_trigger: write('automations'),
    rotate_trigger_token: write('automations'),
    delete_trigger: write('automations'),

    search_connectors: read('vault'),
    list_connectors: read('vault'),
    list_agent_connectors: read('vault'),
    attach_connector: write('vault'),
    detach_connector: write('vault'),
    list_vault: read('vault'),
    add_vault_entry: write('vault'),
    attach_vault_entry: write('vault'),
    detach_vault_entry: write('vault'),
    share_vault_entry: write('vault'),
    rename_vault_entry: write('vault'),
    delete_vault_entry: write('vault'),
}

type KeyReach = Pick<AuthenticatedApiKey, 'scope' | 'toolAccess'>

export function isScopedKey(key: Pick<AuthenticatedApiKey, 'scope'>): boolean {
    return key.scope === 'read_only' || key.scope === 'custom'
}

// A missing group is none: a custom key only reaches what was granted to it.
export function parseToolAccess(value: unknown): ToolAccess | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const entries = value as Record<string, unknown>
    if (Object.keys(entries).some(group => !(TOOL_GROUPS as readonly string[]).includes(group))) return null
    const access = {} as ToolAccess
    for (const group of TOOL_GROUPS) {
        const level = entries[group] ?? 'none'
        if (!(TOOL_LEVELS as readonly unknown[]).includes(level)) return null
        access[group] = level as ToolLevel
    }
    return access
}

export type ApiKeyAccess = { type: 'read_only' } | { type: 'full' } | { type: 'custom'; levels: ToolAccess }

// The row the access chosen for a key writes, or null when it cannot be honoured. Read again on the
// server: the levels come from the client.
export function scopeOfAccess(access: ApiKeyAccess): Pick<Database['public']['Tables']['api_keys']['Insert'], 'scope' | 'tool_access'> | null {
    if (access?.type === 'read_only') return { scope: 'read_only', tool_access: null }
    if (access?.type === 'full') return { scope: 'account', tool_access: null }
    if (access?.type !== 'custom') return null
    const levels = parseToolAccess(access.levels)
    if (!levels || TOOL_GROUPS.every(group => levels[group] === 'none')) return null
    return { scope: 'custom', tool_access: levels }
}

function groupLevel(key: KeyReach, group: ToolGroup): ToolLevel {
    if (key.scope === 'read_only') return 'read'
    if (key.scope === 'custom') return key.toolAccess?.[group] ?? 'none'
    return 'write'
}

export function keyAllows(key: KeyReach, name: string): boolean {
    if (!isScopedKey(key)) return true
    const tool = TOOL_ACCESS[name]
    if (!tool) return false
    const level = groupLevel(key, tool.group)
    return level === 'write' || (level === 'read' && !tool.write)
}

export function scopedToolDefs<T extends { name: string }>(key: KeyReach, defs: readonly T[]): T[] {
    return defs.filter(def => keyAllows(key, def.name))
}

// The reason a read only or custom key may not make this call, in words the calling model can act
// on, or null when it may.
export function scopeRefusal(key: KeyReach, name: string): string | null {
    if (keyAllows(key, name)) return null
    const tool = TOOL_ACCESS[name]
    if (!tool) return `"${name}" is not available to this key.`
    const title = GROUP_TITLE[tool.group]
    if (key.scope === 'read_only') return `This key is read only: "${name}" makes a change. Ask an admin for a key with Write on ${title}.`
    if (groupLevel(key, tool.group) === 'none') return `This key has no access to ${title}, so "${name}" is refused.`
    return `This key can only read ${title}: "${name}" makes a change. Ask an admin for a key with Write on ${title}.`
}

// Each of these URLs is a credential of its own: a trigger URL starts a run, a share URL installs a
// copy of the coworker with the memories, database or files it carries. A key that may not change
// the group reads the list without them, or read only would still start runs and hand data out.
const CREDENTIAL_URLS: Readonly<Record<string, { group: ToolGroup; list: string }>> = {
    list_triggers: { group: 'automations', list: 'triggers' },
    list_agent_shares: { group: 'coworkers', list: 'shares' },
}

export function withoutCredentialUrls(key: KeyReach, name: string, out: unknown): unknown {
    const credential = CREDENTIAL_URLS[name]
    if (!credential || !isScopedKey(key) || groupLevel(key, credential.group) === 'write') return out
    const entries = (out as Record<string, unknown>)[credential.list]
    if (!Array.isArray(entries)) return out
    return { ...(out as object), [credential.list]: entries.map(entry => (entry && typeof entry === 'object' ? { ...entry, url: null } : entry)) }
}
