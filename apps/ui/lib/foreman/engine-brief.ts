import { isWhiteLabel, type Brand, type CheckinReason, type ForemanBrief, type ForemanToolGroup, type ForemanToolSpec } from '@rerun/contracts'

import { brandTools } from '@/lib/brand/text'

import { brandOf, isMobileApp, type ForemanState } from './phase'
import { foremanCheckinInstructions } from './checkin-prompt'
import { foremanEngineInstructions } from './prompt'
import { FOREMAN_BOX_TOOL_DEFS, FOREMAN_CLIENT_TOOL_DEFS, FOREMAN_DOCS_TOOL_DEFS, FOREMAN_INBOX_TOOL_DEFS, FOREMAN_MCP_TOOL_NAMES, FOREMAN_ONBOARDING_TOOL_DEFS, FOREMAN_SELF_TOOL_DEFS, FOREMAN_VAULT_TOOL_DEFS, FOREMAN_VAULT_TOOL_NAMES, accountToolDef, withoutBillingPanel, type ForemanClientToolName, type ForemanToolDef } from './tool-defs'

// The belt of the foreman that runs on the engine. Everything the hub executes goes through
// POST /api/hub; the board gestures only reach the browser, as transient data parts, so nothing
// here waits on the user except the engine's own ask_user and request_approval. Its files, shell,
// web and sub-agents are the engine's own builtins, not declared here.
//
// Left out on purpose: the widgets (a plan card, a checkout), which the engine cannot render, the
// attachment tools, since a file sent to it lands in its own workspace where its fs_ tools already
// read it, and the onboarding writes (profile, needs), which belong to a person going through
// it on the hub, never to the foreman that takes over once the team is built.

const ENGINE_INTENT_TOOL_NAMES = new Set<ForemanClientToolName>(['focus_agent', 'show_agents', 'open_settings', 'open_connector_setup', 'open_template_card', 'recenter_board', 'open_brain_page'])
const VAULT_INTENT_TOOL_NAMES = new Set<ForemanClientToolName>(['open_vault'])

export const FOREMAN_ENGINE_ONBOARDING_TOOL_NAMES: ReadonlySet<string> = new Set(['analyze_website', 'list_templates', 'install_template', 'install_shared_agent', 'start_agent_setup'])

// createAgent and createBoxes read then write without a transaction: two in the same step would
// take the same handle, the same cell, or the same free slot of the plan. An install creates agents
// the same way.
const SERIAL_TOOL_NAMES = new Set<string>(['create_agent', 'create_boxes', 'install_template', 'install_shared_agent', 'invite_members'])

// The foreman holds a database of its own under the engine's db_query and db_execute, the names every
// coworker has: the account tools that reach a coworker's database take another name on its belt, so
// neither replaces the other. The account MCP server keeps the original names.
const BELT_NAMES: Readonly<Record<string, string>> = { db_query: 'coworker_db_query', db_execute: 'coworker_db_execute' }
const ACCOUNT_NAMES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(BELT_NAMES).map(([account, belt]) => [belt, account]))
const RENAMED_MENTION = /(?<!\w)(db_query|db_execute)(?!\w)/g

export function accountToolNameOf(beltName: string): string {
    return ACCOUNT_NAMES[beltName] ?? beltName
}

function onBelt(def: ForemanToolDef): ForemanToolDef {
    return { ...def, name: BELT_NAMES[def.name] ?? def.name, description: def.description.replace(RENAMED_MENTION, name => BELT_NAMES[name]) }
}

const HUB_TOOL_DEFS: ForemanToolDef[] = [...FOREMAN_MCP_TOOL_NAMES.map(accountToolDef), ...FOREMAN_BOX_TOOL_DEFS, ...FOREMAN_DOCS_TOOL_DEFS, ...FOREMAN_SELF_TOOL_DEFS, ...FOREMAN_INBOX_TOOL_DEFS, ...FOREMAN_ONBOARDING_TOOL_DEFS.filter(def => FOREMAN_ENGINE_ONBOARDING_TOOL_NAMES.has(def.name))].map(onBelt)

// The account MCP server tells an outside assistant that signing in stays in the app. The Chief of
// Staff adds through add_vault_entry and opens the Vault on what is left for the user.
const VAULT_ADDING_IN_THE_APP = 'Signing an entry in and typing its credentials happen in the Rerun app (workspace menu, Vault), never here: add_vault_entry adds an app or a custom MCP server without any.'
const VAULT_ADDING_BY_THE_FOREMAN = 'Nothing is ever typed here: add an entry with add_vault_entry, a key with request_secret and its vault option, and open_vault on one that waits on a sign-in.'

function foremanVaultDef(def: ForemanToolDef): ForemanToolDef {
    return { ...def, description: def.description.replace(VAULT_ADDING_IN_THE_APP, VAULT_ADDING_BY_THE_FOREMAN) }
}

const VAULT_HUB_TOOL_DEFS: ForemanToolDef[] = [...FOREMAN_VAULT_TOOL_NAMES.map(accountToolDef).map(foremanVaultDef), ...FOREMAN_VAULT_TOOL_DEFS]

// What the box can take beyond the belt every box takes: `vault` is a box with ENGINE_CAPABILITY_FOREMAN_VAULT.
export type ForemanBoxFeatures = { vault?: boolean }

function hubToolDefs({ vault = false }: ForemanBoxFeatures): ForemanToolDef[] {
    return vault ? [...HUB_TOOL_DEFS, ...VAULT_HUB_TOOL_DEFS] : HUB_TOOL_DEFS
}

// The tools the hub runs for a box, whatever it can take: a turn the box started on an older brief
// still reaches them.
export const FOREMAN_ENGINE_HUB_TOOL_NAMES: ReadonlySet<string> = new Set([...HUB_TOOL_DEFS, ...VAULT_HUB_TOOL_DEFS].map(def => def.name))

// What a check-in may call on the hub: reads, nothing that creates, changes, sends or runs anything.
// Named one by one, so a tool added to the belt stays out of a check-in until someone puts it here.
export const FOREMAN_READ_TOOL_NAMES: ReadonlySet<string> = new Set([
    'list_spaces',
    'list_agents',
    'get_team_status',
    'get_agent',
    'list_ai_connections',
    'list_skills',
    'get_skill',
    'read_skill_file',
    'list_schedules',
    'list_runs',
    'get_run',
    'list_triggers',
    'search_connectors',
    'list_agent_connectors',
    'list_connectors',
    'list_tables',
    'coworker_db_query',
    'list_space_tables',
    'space_db_query',
    'list_agent_shares',
    'search_docs',
    'list_pending_cards',
    'list_vault',
])

// The hub tools the engine does not send on every step: the Chief of Staff finds them with tool_search
// and runs them with tool_call. Two kinds of group go here, each one whole:
// - the twin of an engine family that is itself on demand (its own schedule_, trigger_ and app catalog
//   tools): left in the list beside a twin the model cannot see, the hub tool gets used in its place,
//   on the wrong coworker;
// - a group few conversations need (a month of calls, RER-616: under one run in ten).
// A board gesture is never here: it only works called right away.
export const FOREMAN_ON_DEMAND_GROUPS: readonly ForemanToolGroup[] = [
    {
        name: 'coworker_schedules',
        description: 'The scheduled tasks of any coworker of the workspace, named by its id: list them, create or change one, run one now, delete one. Your own scheduled tasks are the schedule_ tools.',
        tools: ['list_schedules', 'upsert_schedule', 'run_schedule_now', 'delete_schedule'],
    },
    {
        name: 'coworker_triggers',
        description: 'The webhook triggers of any coworker of the workspace, named by its id: list them, create or change one, test one, give one a new token, delete one. Your own triggers are the trigger_ tools.',
        tools: ['list_triggers', 'upsert_trigger', 'test_trigger', 'rotate_trigger_token', 'delete_trigger'],
    },
    {
        name: 'coworker_apps',
        description: 'The apps of a coworker: search the catalog, list what a coworker has, attach an app to it or detach one. Your own apps are the rerun_hub_service_ tools.',
        tools: ['search_connectors', 'list_connectors', 'list_agent_connectors', 'attach_connector', 'detach_connector'],
    },
    {
        name: 'shares',
        description: 'Share a coworker as a template other workspaces install: check what a share would carry, create it, list the shares, revoke one.',
        tools: ['plan_agent_share', 'create_agent_share', 'list_agent_shares', 'revoke_agent_share'],
    },
    {
        name: 'vault',
        description: 'The Vault of the workspace, where the apps, keys and MCP servers of the coworkers are kept: list its entries, add one, attach one to a coworker or detach it, share, rename or delete one.',
        tools: ['list_vault', 'add_vault_entry', 'attach_vault_entry', 'detach_vault_entry', 'share_vault_entry', 'rename_vault_entry', 'delete_vault_entry'],
    },
]

// Only the tools this brief carries, and no group left empty: a box without the Vault has no vault group.
function toolsOnDemand(tools: ForemanToolSpec[]): ForemanToolGroup[] {
    const held = new Set(tools.filter(tool => tool.kind === 'hub').map(tool => tool.name))
    return FOREMAN_ON_DEMAND_GROUPS.map(group => ({ ...group, tools: group.tools.filter(name => held.has(name)) })).filter(group => group.tools.length > 0)
}

// Under the brand of the workspace, whose clients have no bill to open when it is an organization's.
function spec(declared: ForemanToolDef, kind: ForemanToolSpec['kind'], brand: Brand): ForemanToolSpec {
    const [def] = brandTools([isWhiteLabel(brand) ? withoutBillingPanel(declared) : declared], brand)
    return { name: def.name, description: def.description, inputSchema: def.inputSchema as Record<string, unknown>, kind, serial: SERIAL_TOOL_NAMES.has(def.name) }
}

// The brief of a check-in: its charter, and only the hub tools that read. No board gesture: nobody
// is watching.
export function foremanCheckinBrief(state: ForemanState, reason: CheckinReason, features: ForemanBoxFeatures = {}): ForemanBrief {
    return {
        instructions: foremanCheckinInstructions(state, reason),
        tools: hubToolDefs(features)
            .filter(def => FOREMAN_READ_TOOL_NAMES.has(def.name))
            .map(def => spec(def, 'hub', brandOf(state))),
    }
}

export function foremanEngineBrief(state: ForemanState, options: { greeting?: boolean; typed?: boolean } & ForemanBoxFeatures = {}): ForemanBrief {
    const brand = brandOf(state)
    const tools = [...hubToolDefs(options).map(def => spec(def, 'hub', brand)), ...FOREMAN_CLIENT_TOOL_DEFS.filter(def => ENGINE_INTENT_TOOL_NAMES.has(def.name) || (options.vault && !isMobileApp(state) && VAULT_INTENT_TOOL_NAMES.has(def.name))).map(def => spec(def, 'intent', brand))]
    return { instructions: foremanEngineInstructions(state, options), tools, toolsOnDemand: toolsOnDemand(tools) }
}
