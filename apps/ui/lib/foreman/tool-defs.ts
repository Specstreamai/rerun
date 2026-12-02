import { AGENT_FOCUS_TABS, AGENT_TAB_LABELS, type AgentFocusTab } from '@/lib/board/types'
import { FOREMAN_NAME_MAX } from './name'
import { ACCOUNT_TOOL_DEFS } from '@/lib/mcp/account-tools'
import { SETTINGS_PANELS, SETTINGS_PANEL_LABELS, type SettingsPanel } from '@/lib/settings/panels'

// Which gestures the Chief of Staff is allowed to make. Pure data, no server import: the engine is
// briefed with them (./engine-brief), the browser resolves the client tools
// (components/foreman/foremanClientTools.ts), and the tests read it without booting any of them.

export type ForemanToolDef = { name: string; description: string; inputSchema: object }

// The account MCP tools the engine foreman is handed, run on the hub (foreman-hub.service.ts).
export const FOREMAN_MCP_TOOL_NAMES = [
    'list_spaces',
    'list_agents',
    'get_team_status',
    'get_agent',
    'create_agent',
    'update_agent',
    'delete_agent',
    'list_ai_connections',
    'set_default_model',
    'list_skills',
    'get_skill',
    'upsert_skill',
    'delete_skill',
    'list_schedules',
    'upsert_schedule',
    'run_schedule_now',
    'delete_schedule',
    'list_runs',
    'get_run',
    'search_connectors',
    'list_agent_connectors',
    'attach_connector',
    'detach_connector',
    'send_message',
    'read_skill_file',
    'list_triggers',
    'upsert_trigger',
    'test_trigger',
    'rotate_trigger_token',
    'delete_trigger',
    'list_tables',
    'db_query',
    'db_execute',
    'list_space_tables',
    'space_db_query',
    'space_db_execute',
    'list_connectors',
    'plan_agent_share',
    'create_agent_share',
    'list_agent_shares',
    'revoke_agent_share',
] as const

// The account MCP tools of the Vault, handed over only to a box that can take a brief of more than 64
// tools (supportsForemanVault).
export const FOREMAN_VAULT_TOOL_NAMES = ['list_vault', 'attach_vault_entry', 'detach_vault_entry', 'share_vault_entry', 'rename_vault_entry', 'delete_vault_entry'] as const

// What the Chief of Staff adds to the Vault beyond the account MCP server, which leaves adding an
// entry to the app: the sign-in and the credentials still happen there, in the Vault it opens with
// open_vault, or in a request_secret form.
export const FOREMAN_VAULT_TOOL_DEFS = [
    {
        name: 'add_vault_entry',
        description:
            'Add an entry to the Vault, lent at once to the coworkers you name, or to every coworker. kind "app" adds an app of the Rerun library by its slug (from search_connectors); kind "mcp" adds a custom MCP server, by its https address or by the command the machine starts. No credential ever goes through here. The answer is the entry as list_vault shows it: one whose status is needs_auth (a sign-in) or needs_config (a key) waits on the user, so call open_vault on it and they finish it there; never ask them for the credential yourself. A secret, an API key, or a custom MCP server that needs a key in a header is not added here: request_secret with its vault option adds it, from a form whose values never reach you. A paid app (LinkedIn Pro, WhatsApp Pro) is not added here: open_vault without an entry, and they add it from there.',
        inputSchema: {
            type: 'object',
            properties: {
                kind: { type: 'string', enum: ['app', 'mcp'] },
                slug: { type: 'string', description: 'For kind app: the library slug.' },
                name: { type: 'string', description: 'For kind mcp: what people read, like "Company docs".' },
                url: { type: 'string', description: 'For kind mcp: the https address of a remote server.' },
                command: { type: 'string', description: 'For kind mcp: the command the machine starts, instead of a url.' },
                args: { type: 'array', items: { type: 'string' }, description: 'For kind mcp with a command: its arguments.' },
                agentIds: { type: 'array', items: { type: 'string' }, description: 'The coworkers to lend it to, from list_vault. Leave it out to keep it in the Vault for later.' },
                sharedWithAll: { type: 'boolean', description: 'True to give it to every coworker, including the ones added later. Admins only.' },
            },
            required: ['kind'],
        },
    },
] as const

// No MCP tool covers the Boxes, but the app's own server actions do, so these three are declared
// here and dispatched onto them.
export const FOREMAN_BOX_TOOL_DEFS = [
    {
        name: 'create_boxes',
        description:
            'Create one Box per name, in order: a Box is a rectangle on the board that holds coworkers, so the workspace can be arranged by division, client or project. Free, and there is no limit on how many exist. Pass the whole organisation in a single call, including the divisions that stay empty for now, rather than one call per Box. The order draws the board: the first name lands at the centre and the ones after it are laid against its faces, one per side, so open with the division the user will spend their week in. The first Box of a workspace also claims the machine it runs on, which takes a few seconds and can come back unavailable; every Box after it is instant. The answer gives each Box its id and its four corners, so coworkers can be placed inside them straight away.',
        inputSchema: {
            type: 'object',
            properties: {
                names: { type: 'array', items: { type: 'string' }, description: 'One name per Box, in the order they should read on the board. Leave the array with a single empty string and Rerun names that Box after what the account does.' },
            },
            required: ['names'],
        },
    },
    {
        name: 'rename_box',
        description: 'Rename a Box. The name is what the user reads on the board, nothing else depends on it.',
        inputSchema: {
            type: 'object',
            properties: { boxId: { type: 'string' }, name: { type: 'string' } },
            required: ['boxId', 'name'],
        },
    },
    {
        name: 'delete_box',
        description:
            'Permanently delete a Box. It has to be empty first: move its coworkers to another Box, or delete them. Requires confirm: true.',
        inputSchema: {
            type: 'object',
            properties: { boxId: { type: 'string' }, confirm: { type: 'boolean' } },
            required: ['boxId', 'confirm'],
        },
    },
] as const

// What the Chief of Staff does for the workspace itself, beyond its coworkers: its name, the one
// every member reads, the people it brings in, and the company it works for. Only an admin's turn may use them.
export const FOREMAN_SELF_TOOL_DEFS = [
    {
        name: 'invite_members',
        description:
            'Invite people to this workspace by email: each gets an email with a link to join. Only an admin can, and only once the user has confirmed the exact addresses: ask them with ask_user first, listing every address you are about to invite, and call this only with the ones they confirmed. Never invent or guess an address. scope "all" lets them use every Box open to the workspace, "assigned" only the Boxes an admin opens to them later. The answer says, address by address, whether the invitation left, and gives the link to pass on where Rerun sends no email.',
        inputSchema: {
            type: 'object',
            properties: {
                emails: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10, description: 'The addresses the user confirmed, one per person.' },
                scope: { type: 'string', enum: ['all', 'assigned'], description: 'Which Boxes they reach once they join. Defaults to all.' },
            },
            required: ['emails'],
        },
    },
    {
        name: 'save_company_website',
        description:
            "Save the website of the user's company, once they gave it: it is read for what the company sells and to whom, it names the workspace, and the Brain of the workspace is filled from it within a few minutes. Their own site only, never a page on a platform such as LinkedIn or Instagram. When they have none, or would rather not say, pass none: true instead, so nobody asks again. Only an admin can.",
        inputSchema: {
            type: 'object',
            properties: {
                url: { type: 'string', description: 'The address as the user gave it. A bare domain works.' },
                none: { type: 'boolean', description: 'True when they have no website, or would rather not give it.' },
            },
        },
    },
    {
        name: 'set_name',
        description: `Save the name the user gave you, the one every member of the workspace will read on your chat and call you by. Only once they gave it, never one you made up. A first name or a short nickname: 1 to ${FOREMAN_NAME_MAX} letters, digits, spaces, dots, apostrophes or hyphens.`,
        inputSchema: {
            type: 'object',
            properties: { name: { type: 'string', description: 'The name, as the user wrote it.' } },
            required: ['name'],
        },
    },
] as const

// The only tool that reads something outside the workspace. Rerun's own documentation is the one
// place where the answer to "what is a trigger", "what does a run cost" or "can I plug my own key"
// is written down; without it the model answers those from whatever it remembers of the charter.
export const FOREMAN_DOCS_TOOL_DEFS = [
    {
        name: 'search_docs',
        description:
            'Search the Rerun documentation (https://docs.rerun.build) and get back the passages that answer the question, each with the link it comes from. Use it for any question about how Rerun itself works, its limits, its pricing or its API, rather than answering from memory, and whenever you or the user are stuck: a tool that fails in a way you did not expect, a step in the app they cannot find or cannot get through. Hand the user the link of the passage you used. Query in English, in keywords rather than a sentence, however the user wrote to you.',
        inputSchema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'What to look up, e.g. "webhook trigger token" or "trial credit limit".' } },
            required: ['query'],
        },
    },
] as const

// The cards the coworkers left waiting on the user, answered in the user's name exactly as their
// inbox would (lib/foreman/inbox-tools.ts). Only a turn with a member behind it may answer.
export const FOREMAN_INBOX_TOOL_DEFS = [
    {
        name: 'list_pending_cards',
        description:
            'List the cards the coworkers left waiting on the user, newest first: questions, approvals, spends, apps or credentials to connect, skill proposals. Each card gives its conversation (sessionId and toolCallId), the coworker, what it asks in its own words, the choices it offered, and answeredBy: "answer_card" when you can answer it, "user" with why when only they can. Use it when the user asks what is waiting on them, to clear their inbox, or to give a coworker an answer.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'answer_card',
        description:
            'Answer one card a coworker left waiting on the user, in their name, as they would from their inbox: the coworker\'s run resumes, the line leaves their inbox, and its conversation shows you answered for them. Read the card with list_pending_cards first and pass its sessionId and toolCallId. A question takes action "reply", with the answer in text, or one answer per question in answers when the card asks several; an approval or a spend takes "approve" or "decline"; a skill proposal takes "approve" (remember it) or "decline" with its proposalId. Answer only what the user told you, or what they clearly decided already: when you are not sure, ask them with ask_user first, never guess. Approving a spend of money (paid data, Rerun credit) needs their explicit yes in this conversation: ask with request_approval naming the coworker and the spend, then call with userApproved: true once they approved. Credentials, apps to connect, server sign-ins, a browser takeover and computer access stay with the user.',
        inputSchema: {
            type: 'object',
            properties: {
                sessionId: { type: 'string', description: 'The conversation the card waits in, from list_pending_cards.' },
                toolCallId: { type: 'string', description: 'The card, from list_pending_cards. Required for every card but a skill proposal. A card answered meanwhile is refused.' },
                action: { type: 'string', enum: ['reply', 'approve', 'decline'] },
                text: { type: 'string', description: 'The answer to a question card, worded the way the user gave it.' },
                answers: {
                    type: 'array',
                    description: 'For a card with several questions: one answer per question, the question copied as list_pending_cards gave it.',
                    items: { type: 'object', properties: { question: { type: 'string' }, answer: { type: 'string' } }, required: ['question', 'answer'] },
                },
                proposalId: { type: 'string', description: 'The skill proposal to decide, from list_pending_cards.' },
                userApproved: { type: 'boolean', description: 'True only once the user approved this spend with request_approval in this conversation.' },
            },
            required: ['sessionId', 'action'],
        },
    },
] as const

// A Record rather than a list, so a tab added to the panel fails to compile here instead of reaching
// the model with no hint of what it shows.
const AGENT_TAB_HINTS: Record<AgentFocusTab, string> = {
    chat: 'talk to it',
    actions: 'its conversations waiting on the user',
    services: 'the apps it is plugged into',
    mcp: 'its MCP servers',
    skills: 'its skills',
    data: 'its tables',
    memories: 'what it remembers',
    files: 'its files',
    published: 'the links it published, and who can open each',
    scheduled: 'its recurring tasks',
    triggers: 'its public URLs that start a run',
    tools: 'the tools it is allowed to use',
    monitoring: 'its usage and cost',
    logs: 'its run history',
    setup: 'its install script, only for a template author',
    settings: 'its name, model and SOUL',
}

const SETTINGS_PANEL_HINTS: Record<SettingsPanel, string> = {
    workspace: 'the name and the icon of the workspace',
    members: 'who has access, and where a teammate is invited',
    api_keys: 'the keys of the Rerun API and how to plug a client onto MCP, on an active subscription or trial',
    ai_providers: 'the AI subscriptions and API keys every coworker of the workspace runs on',
    knowledge_base: 'the company brain (the pages every coworker reads about the company, and the changes coworkers propose to them), plus the files and the tables the whole workspace shares',
    billing: 'the plan, the add-ons, the card and the invoices',
    notifications: 'what gets notified, coworker by coworker, and the account emails',
    shortcuts: 'the keyboard shortcuts of the board',
    delete_account: 'where the user deletes their own Rerun account, only when they ask how to',
}

// The rail label rides along with each id, because the user names a tab by what they read on
// screen ("Apps", "Capabilities"), not by its id.
function describeTabs<T extends string>(tabs: readonly T[], labels: Record<T, string>, hints: Record<T, string>): string {
    return tabs.map(tab => `\`${tab}\` ("${labels[tab]}": ${hints[tab]})`).join(', ')
}

const openSettingsDescription = (panels: readonly SettingsPanel[]): string =>
    `Open one of the account panels in front of the user, over the board. Call it rather than describing where to click, whenever the answer lives in one of them: ${panels.includes('billing') ? 'a question about the plan or the invoice, ' : ''}a teammate to invite, notifications to turn down, a key to issue. The panels: ${describeTabs(panels, SETTINGS_PANEL_LABELS, SETTINGS_PANEL_HINTS)}. You only open them, you cannot change anything inside: the user sets it themselves, so say one line and wait rather than narrating the steps. The one exception is what coworkers run on, which you set yourself with update_agent and set_default_model; ai_providers is only where a subscription or a key is added, reconnected or removed.`

// The onboarding half of the belt: the gestes a first arrival needs, none of which the MCP server
// carries. They are dispatched onto what the app already does (the company reader, the users row,
// the template library, the installer), and handed out phase by phase.
export const FOREMAN_ONBOARDING_TOOL_DEFS = [
    {
        name: 'analyze_website',
        description:
            "Read a company website and come back with what it sells, to whom, and which industry it belongs to. Use it as soon as the user gives their site rather than making them describe their own company. A site that cannot be read is a normal outcome: carry on asking.",
        inputSchema: {
            type: 'object',
            properties: { url: { type: 'string', description: 'The address as the user gave it. A bare domain works.' } },
            required: ['url'],
        },
    },
    {
        name: 'list_templates',
        description:
            'Ready-made teams from the Rerun library, already included in the plan, for someone who asks for one. An installed template arrives with its SOUL, its skills and its schedules written. A team you build for someone is designed from what they told you, not picked in here: this is an answer to a request, never a first move. Filter by the industry you detected.',
        inputSchema: {
            type: 'object',
            properties: {
                category: { type: 'string', description: 'The industry category to favour, as returned by analyze_website.' },
                query: { type: 'string', description: 'Free text to match against titles and tags.' },
            },
        },
    },
    {
        name: 'install_template',
        description:
            'Install a library template into a Box: every captured coworker is copied in with its SOUL, skills and schedules. Needs a Box, so call create_boxes first when the board is empty. Read the answer: some coworkers can fail while others land, and coworkers beyond the plan limit arrive switched off.',
        inputSchema: {
            type: 'object',
            properties: { slug: { type: 'string' }, boxId: { type: 'string' } },
            required: ['slug', 'boxId'],
        },
    },
    {
        name: 'install_shared_agent',
        description:
            'Install the coworker behind a share link into a Box, with the SOUL, skills and schedules its sender froze into it. The token is the one the user arrived with. Needs a Box, so call create_boxes first when the board is empty, and read the answer: a coworker beyond the plan limit arrives switched off.',
        inputSchema: {
            type: 'object',
            properties: { token: { type: 'string' }, boxId: { type: 'string' } },
            required: ['token', 'boxId'],
        },
    },
    {
        name: 'start_agent_setup',
        description:
            'Hand the coworkers their own setup: each one gets your message in its own chat and starts working on it straight away, so the user watches their team ask for what it needs instead of being walked through one panel at a time. This is how a connector that came back unauthorized is finished: the coworker offers the app itself, with a card the user signs in from, and asks its own questions. It does not wait for them, so call it once with every coworker that still needs something, then say one line and let the user go through them. A coworker installed from a template plays the install its author wrote instead of your message. It answers with the conversationId and the runId it opened on each coworker, which is what a show_agents row takes to lead the user inside that conversation.',
        inputSchema: {
            type: 'object',
            properties: {
                agents: {
                    type: 'array',
                    description: 'One entry per coworker that still needs something from the user. Pass them all in a single call: they start together, which is the whole point.',
                    items: {
                        type: 'object',
                        properties: {
                            agentId: { type: 'string' },
                            message: {
                                type: 'string',
                                description: 'Addressed to the coworker, not to the user: what it has to get working, which apps it needs signed in, what to check. Tell it to offer those apps with suggest_service and to ask anything else with ask_user, never to ask for a secret in the chat.',
                            },
                        },
                        required: ['agentId', 'message'],
                    },
                },
            },
            required: ['agents'],
        },
    },
] as const

// The tools the foreman calls but the server cannot run: they open a panel or frame the board,
// which only exist in the browser. They are declared server-side without an `execute`, streamed to
// the client as a tool call, and resolved through the board store, the same actions the user drives
// with the mouse. The engine foreman hands them over as intents (./engine-brief).
export const FOREMAN_CLIENT_TOOL_DEFS = [
    {
        name: 'focus_agent',
        description: `Open a coworker panel in front of the user, on one of its tabs. It takes over their screen and covers your answer, so call it only when their message asked you to open or show that coworker or that tab. Never call it to show what you just did: that is a show_agents row, which they click when they want to. The tabs: ${describeTabs(AGENT_FOCUS_TABS, AGENT_TAB_LABELS, AGENT_TAB_HINTS)}.`,
        inputSchema: {
            type: 'object',
            properties: {
                agentId: { type: 'string' },
                tab: { type: 'string', enum: [...AGENT_FOCUS_TABS] },
                conversationId: {
                    type: 'string',
                    description:
                        'Only with `chat`: the conversation to land on, the conversationId start_agent_setup or send_message answered for that coworker (never their sessionId). Without it the chat opens on a new empty conversation, beside the one the coworker is already running.',
                },
                runId: { type: 'string', description: 'The run answered with that conversation, so the chat picks its stream up live rather than waiting for the transcript.' },
            },
            required: ['agentId', 'tab'],
        },
    },
    {
        name: 'show_agents',
        description:
            'Put a short list of coworkers under your message, each one a row the user clicks to open that coworker and bring the board onto it. This is how you show what you just did, for one coworker as for several: give the row the tab your work landed on, `skills` after writing a skill, `scheduled` after a scheduled task, `logs` when a run went wrong, and it opens there. Use it too whenever your answer names several coworkers, the ones plugged into an app, the ones in error, the ones of a Box, rather than writing their names out in prose. It only draws the list: nothing opens until the user clicks.',
        inputSchema: {
            type: 'object',
            properties: {
                agents: {
                    type: 'array',
                    minItems: 1,
                    items: {
                        type: 'object',
                        properties: {
                            agentId: { type: 'string' },
                            tab: { type: 'string', enum: [...AGENT_FOCUS_TABS], description: 'The tab the row opens on, named as in focus_agent. Without it the row only selects the coworker.' },
                            conversationId: { type: 'string', description: 'Only with `chat`: the conversation the row lands on, the conversationId start_agent_setup or send_message answered for that coworker (never their sessionId).' },
                            runId: { type: 'string', description: 'The run answered with that conversation, so the chat picks its stream up live.' },
                        },
                        required: ['agentId'],
                    },
                },
            },
            required: ['agents'],
        },
    },
    {
        name: 'open_settings',
        description: openSettingsDescription(SETTINGS_PANELS),
        inputSchema: {
            type: 'object',
            properties: {
                panel: { type: 'string', enum: [...SETTINGS_PANELS] },
            },
            required: ['panel'],
        },
    },
    {
        name: 'open_connector_setup',
        description:
            'Leave under your message a row that leads to the Apps tab of a coworker, where the user connects a service themselves. This is the only way to finish a connector that needs a secret or an OAuth popup: attach_connector declares the app, but it cannot hold a credential. Call it right after attach_connector when the connector came back unauthorized, then tell them in one line to connect the app from that row. It counts as the Apps row of that coworker: do not add it again with show_agents. Nothing opens until they click, and never ask for the credential yourself.',
        inputSchema: {
            type: 'object',
            properties: {
                agentId: { type: 'string' },
                slug: { type: 'string', description: 'Catalog slug of the connector to point the user at.' },
            },
            required: ['agentId', 'slug'],
        },
    },
    {
        name: 'open_template_card',
        description:
            'Open the full card of a template in front of the user, with its coworkers, its apps and its install button. Use it for a template you cannot install yourself: a paid one, which install_template refuses on purpose, or one the user asked to read in detail before deciding.',
        inputSchema: {
            type: 'object',
            properties: { slug: { type: 'string', description: 'Slug of the template to open.' } },
            required: ['slug'],
        },
    },
    {
        name: 'open_vault',
        description:
            'Open the Vault in front of the user, on one of its entries when you pass entryId: that is where they sign in to an entry that waits on it (status needs_auth or needs_config), connect again one that expired, or add a paid app. You cannot sign in for them, so say in one line what to do there and wait. Without entryId it opens on the list.',
        inputSchema: {
            type: 'object',
            properties: { entryId: { type: 'string', description: 'The id of an entry or of a paid account, from list_vault.' } },
        },
    },
    {
        name: 'recenter_board',
        description:
            'Frame the board on everything it holds, the view the recenter button in the corner of the canvas gives. The user keeps the framing they left off at, so a workspace that just grew leaves them zoomed in on a corner of it: call this once the Boxes of an organisation are laid out, after creating a coworker outside the part of the board they are looking at, and whenever they say they cannot find something on it. It moves the camera and nothing else.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'open_brain_page',
        description:
            'Open the company brain in front of the user, over the board: on a page, by its slug, once you wrote it or when they ask to see it; on the changes the coworkers proposed, with proposals set to true; on the company card with neither. It only shows the brain, it changes nothing in it.',
        inputSchema: {
            type: 'object',
            properties: {
                slug: { type: 'string', description: 'Slug of the brain page to show.' },
                proposals: { type: 'boolean', description: 'Show the changes waiting for review instead of a page.' },
            },
        },
    },
] as const

// The clients of an organization have no bill of their own to open.
export function withoutBillingPanel(def: ForemanToolDef): ForemanToolDef {
    if (def.name !== 'open_settings') return def
    const panels = SETTINGS_PANELS.filter(panel => panel !== 'billing')
    return { ...def, description: openSettingsDescription(panels), inputSchema: { type: 'object', properties: { panel: { type: 'string', enum: panels } }, required: ['panel'] } }
}

export type ForemanClientToolName = (typeof FOREMAN_CLIENT_TOOL_DEFS)[number]['name']

export const FOREMAN_CLIENT_TOOL_NAMES = FOREMAN_CLIENT_TOOL_DEFS.map(def => def.name) as readonly ForemanClientToolName[]

export function isForemanClientTool(name: string): name is ForemanClientToolName {
    return (FOREMAN_CLIENT_TOOL_NAMES as readonly string[]).includes(name)
}

export function accountToolDef(name: string): ForemanToolDef {
    const def = ACCOUNT_TOOL_DEFS.find(entry => entry.name === name)
    if (!def) throw new Error(`Unknown account tool: ${name}`)
    return def
}
