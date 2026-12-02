import { BILLING_ENABLED } from '@rerun/cloud/billing'

export const CONTROL_COMMAND_IDS = [
    'new_agent',
    'browse_templates',
    'new_box',
    'ask_assistant',
    'contact_support',
    'recenter_board',
    'toggle_theme',
    'workspace',
    'members',
    'billing',
    'ai_providers',
    'api_keys',
    'webhooks',
    'company_brain',
    'shared_files',
    'account',
    'notifications',
    'shortcuts',
    'whats_new',
] as const

export type ControlCommandId = (typeof CONTROL_COMMAND_IDS)[number]

export type ControlCommandGroup = 'actions' | 'settings'

export type ControlCommand = {
    id: ControlCommandId
    group: ControlCommandGroup
    label: string
    keywords: string[]
    disabledReason: string | null
    // Paid plans only: selecting it on another plan opens billing instead of the panel.
    paid: boolean
}

export type ControlGates = {
    isSandbox: boolean
    // Run by an organization, which handles the plan.
    managed?: boolean
    // Why the API panel is closed for now, null when nothing but a plan is.
    apiPausedReason?: string | null
    workspaceAdmin: boolean
    apiEntitled: boolean
    needsMachineReason: string | null
    assistantReady: boolean
    hasChangelog: boolean
    darkTheme: boolean
    supportAvailable: boolean
}

// Why a command is disabled, in the reader's language. The English is for the tests and the labs.
export type ControlReasons = { sandbox: string; admin: string; singleBox: string }

const ENGLISH_REASONS: ControlReasons = { sandbox: 'The expert sandbox has none of its own', admin: 'Admins only', singleBox: 'A sandbox has a single Box' }

export function buildControlCommands(gates: ControlGates, reasons: ControlReasons = ENGLISH_REASONS): ControlCommand[] {
    const sandboxReason = gates.isSandbox ? reasons.sandbox : null
    const adminReason = sandboxReason ?? (gates.workspaceAdmin ? null : reasons.admin)
    const apiReason = gates.workspaceAdmin ? (gates.apiPausedReason ?? null) : reasons.admin
    const command = (id: ControlCommandId, group: ControlCommandGroup, label: string, keywords: string[], disabledReason: string | null = null, paid = false): ControlCommand => ({ id, group, label, keywords, disabledReason, paid })

    const commands: (ControlCommand | false)[] = [
        command('new_agent', 'actions', 'New agent', ['create', 'add', 'hire'], gates.needsMachineReason),
        command('browse_templates', 'actions', 'Browse templates', ['library', 'install', 'marketplace'], gates.needsMachineReason),
        command('new_box', 'actions', 'New Box', ['create', 'add', 'team', 'group'], gates.isSandbox ? reasons.singleBox : null),
        gates.assistantReady && command('ask_assistant', 'actions', 'Ask the assistant', ['help', 'foreman', 'chat']),
        gates.supportAvailable && command('contact_support', 'actions', 'Contact Support', ['help', 'chat', 'crisp', 'contact', 'bug', 'question', 'talk to us']),
        command('recenter_board', 'actions', 'Recenter the board', ['camera', 'zoom', 'fit', 'reset view']),
        command('toggle_theme', 'actions', gates.darkTheme ? 'Switch to light theme' : 'Switch to dark theme', ['appearance', 'mode', 'dark', 'light']),

        command('workspace', 'settings', 'Workspace settings', ['name', 'logo', 'rename', 'delete'], adminReason),
        command('members', 'settings', 'Members', ['invite', 'team', 'seats', 'people', 'roles'], sandboxReason),
        BILLING_ENABLED && !gates.managed && command('billing', 'settings', 'Billing', ['plan', 'subscription', 'invoices', 'payment', 'upgrade', 'credits'], adminReason),
        command('ai_providers', 'settings', 'AI providers', ['models', 'claude', 'chatgpt', 'grok', 'openai', 'anthropic', 'api key', 'subscription']),
        command('api_keys', 'settings', 'API keys & MCP', ['token', 'developer', 'mcp client'], apiReason, !gates.apiEntitled && !gates.managed),
        command('webhooks', 'settings', 'Webhooks', ['outgoing', 'events', 'notify', 'slack', 'discord', 'ntfy', 'integration'], apiReason, !gates.apiEntitled && !gates.managed),
        command('company_brain', 'settings', 'Company Brain', ['knowledge', 'wiki', 'pages', 'context']),
        command('shared_files', 'settings', 'Shared files', ['folder', 'documents', 'uploads']),
        command('account', 'settings', 'Account', ['profile', 'email', 'password', 'sign-in', 'avatar']),
        command('notifications', 'settings', 'Notifications', ['alerts', 'email', 'push', 'slack']),
        command('shortcuts', 'settings', 'Keyboard shortcuts', ['keys', 'hotkeys']),
        gates.hasChangelog && command('whats_new', 'settings', "What's new", ['changelog', 'updates', 'release']),
    ]

    return commands.filter((entry): entry is ControlCommand => entry !== false)
}

const MAX_RECENT_AGENTS = 5

// Most recent first, each agent once.
export function pushRecentAgent(recent: readonly string[], agentId: string): string[] {
    return [agentId, ...recent.filter(id => id !== agentId)].slice(0, MAX_RECENT_AGENTS)
}
