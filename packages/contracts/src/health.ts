import { z } from 'zod'
import { engineSecretsHealthSchema } from './engine-data-key.js'

// `capabilities` stays optional with an empty default: Boxes self-update on their own schedule, so
// the UI keeps talking to engines that predate any given feature and has to detect them, not assume.
export const RESOURCE_STATES = ['ok', 'tight', 'full'] as const
export type ResourceState = (typeof RESOURCE_STATES)[number]

const resourceStateSchema = z.enum(RESOURCE_STATES)

// The coworkers holding the most memory, read off the processes they started (shell, CLIs, browsers).
export const resourceTopConsumerSchema = z.object({ agentId: z.string(), memoryMb: z.number(), processes: z.number(), browserProcesses: z.number() })
export type ResourceTopConsumer = z.infer<typeof resourceTopConsumerSchema>

// What the machine has left, as the engine last sampled it. `isolated` says the coworkers' processes
// run in their own cgroup, under a memory ceiling that leaves the engine room (`limitMb`). `top` names
// coworkers: `GET /resources` carries it, behind the API key, `/health` never does.
export const machineResourcesSchema = z.object({
    sampledAt: z.string(),
    isolated: z.boolean(),
    memory: z.object({ state: resourceStateSchema, usedMb: z.number(), limitMb: z.number(), availableMb: z.number(), pressure: z.number().nullable(), oomKills: z.number() }),
    cpu: z.object({ state: resourceStateSchema, pressure: z.number() }),
    disk: z.object({ state: resourceStateSchema, freeMb: z.number().nullable(), totalMb: z.number().nullable(), cleanedMb: z.number().optional() }),
    top: z.array(resourceTopConsumerSchema).optional(),
})
export type MachineResources = z.infer<typeof machineResourcesSchema>

export const healthSchema = z.object({
    status: z.string(),
    activeAgents: z.number(),
    capabilities: z.array(z.string()).default([]),
    // The data-dir migration ladder: where the folder is, and where this build takes it.
    dataVersion: z.number().optional(),
    dataVersionTarget: z.number().optional(),
    // Absent on an engine that predates the resource monitor, or that cannot read its machine.
    resources: machineResourcesSchema.omit({ top: true }).optional(),
    // Absent on an engine that predates sealed secrets.
    secrets: engineSecretsHealthSchema.optional(),
})
export type Health = z.infer<typeof healthSchema>

export const engineDoctorCheckSchema = z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })
export type EngineDoctorCheck = z.infer<typeof engineDoctorCheckSchema>

// What `GET /doctor` finds on disk, without fixing anything. `agentIds` is the engine's agent index,
// for the hub to hold against the agents it has on record.
export const engineDoctorSchema = z.object({
    ok: z.boolean(),
    dataVersion: z.number(),
    dataVersionTarget: z.number(),
    agentIds: z.array(z.string()),
    checks: z.array(engineDoctorCheckSchema),
})
export type EngineDoctor = z.infer<typeof engineDoctorSchema>

export const ENGINE_CAPABILITY_FILES_STREAM = 'files.stream'

// The foreman's own workspace takes the files of a chat message, and its runs can be read back.
export const ENGINE_CAPABILITY_FOREMAN_FILES = 'foreman.files'

// The foreman keeps a memory, skills, routines and connectors of its own, and its routes for them
// answer: the hub shows its coworker card only to a box that says so.
export const ENGINE_CAPABILITY_FOREMAN_COWORKER = 'foreman.coworker'

// The Chief of Staff wakes on its own (check-ins): its switch, its model and its log answer on
// `/agents/foreman/checkins`. A hub shows their settings only to a box that says so.
export const ENGINE_CAPABILITY_FOREMAN_CHECKINS = 'foreman.checkins'

// The box has a window manager and a VNC server, so its screen can be watched and driven.
export const ENGINE_CAPABILITY_DESKTOP = 'desktop'

// A schedule's PATCH takes a new `name` and writes it into the schedule's own file, its slug unchanged.
export const ENGINE_CAPABILITY_SCHEDULE_RENAME = 'schedules.rename'

// A schedule can be a script (`kind: 'script'`): it runs its body as a shell command, with no model.
// An engine without it drops `kind` and would keep the command as an instruction for the model.
export const ENGINE_CAPABILITY_SCRIPT_ROUTINES = 'schedules.script'

// `POST /update` takes a prebuilt artifact (`{ artifact: { url, sha256, commit } }`) instead of pulling and building.
export const ENGINE_CAPABILITY_ARTIFACT_UPDATE = 'update.artifact'

// The engine runs OpenCode connections: the hub offers OpenCode only to a box that says so.
export const ENGINE_CAPABILITY_OPENCODE = 'connections.opencode'

// The engine runs Grok subscription connections: the hub offers Grok only to a box that says so.
export const ENGINE_CAPABILITY_GROK = 'connections.grok'

// The engine runs custom OpenAI-compatible connections and answers `POST /connections/probe`.
export const ENGINE_CAPABILITY_CUSTOM = 'connections.custom'

// The box keeps the workspace's Vault and answers `/vault`: an account is signed in once and
// attached to the coworkers that use it. A box without it keeps every connector per coworker.
export const ENGINE_CAPABILITY_VAULT = 'vault'

// A Vault item takes a `customLabel`, the name a person gave the account, kept apart from the label
// its sign-ins write.
export const ENGINE_CAPABILITY_VAULT_RENAME = 'vault.rename'

// The box answers `POST /vault/:id/instance`: an account added before its app took several accounts
// is renamed into an instance of its own, so another account of the app can join it on a coworker.
export const ENGINE_CAPABILITY_VAULT_INSTANCE = 'vault.instance'

// The Chief of Staff manages the Vault: its brief may carry up to 128 tools, and its request_secret
// may hand the values to the Vault rather than to its own variables.
export const ENGINE_CAPABILITY_FOREMAN_VAULT = 'foreman.vault'

// The Chief of Staff answers every route of a coworker except what its kind does not do
// (`AGENT_KIND_POLICY.foreman`): its activity, its tool switches and its response length included.
export const ENGINE_CAPABILITY_FOREMAN_AGENT = 'foreman.agent'

// The engine accepts linked computers on `/remote/ws` and answers `/remote/computers`.
export const ENGINE_CAPABILITY_REMOTE_COMPUTERS = 'remote.computers'

// A chat message may carry `replaceFrom`, and `DELETE /agents/:id/sessions/:sid/messages/:mid`
// answers: a message of a conversation can be edited, a reply asked again, a message deleted.
export const ENGINE_CAPABILITY_MESSAGE_EDIT = 'messages.edit'

// An MCP server may read a variable as `${file:VAR}`: the engine writes it to a file of its own and
// hands the server its path. A box without it would pass the placeholder to the server as it is.
export const ENGINE_CAPABILITY_MCP_FILE_SECRETS = 'mcp.file-secrets'

// `PATCH /agents/:id/memories/:memoryId` rewrites a memory in place, its id, kind and tags kept.
export const ENGINE_CAPABILITY_MEMORY_UPDATE = 'memories.update'

// `GET /brain/search` searches the Brain by meaning and keyword, the way a coworker's brain_search does.
export const ENGINE_CAPABILITY_BRAIN_SEARCH = 'brain.search'

// `POST /agents/:id/side-question` answers a quick question beside a conversation, without touching
// its run nor its history.
export const ENGINE_CAPABILITY_SIDE_QUESTION = 'chat.side-question'

// `GET`/`PUT /members/:id/instructions` answer, and the Chief of Staff reads a member's instructions on
// each of their turns and saves them with save_instructions. A hub shows the field only to a box that says so.
export const ENGINE_CAPABILITY_MEMBER_INSTRUCTIONS = 'members.instructions'

// `PATCH /agents/:id/sessions/:sid` archives or restores a conversation, which then refuses every run,
// and `DELETE /agents/:id/sessions/:sid` deletes it.
export const ENGINE_CAPABILITY_SESSION_ARCHIVE = 'sessions.archive'

// An agent's config and a chat turn take an effort past `high` (`xhigh`, `max`, `ultra`). An older box
// refuses them, so the hub sends it `high` instead.
export const ENGINE_CAPABILITY_DEEP_EFFORT = 'agents.deep-effort'

// What the last `rerun update` on a box did, as `/health` reports it.
export const engineLastUpdateSchema = z.object({
    status: z.enum(['running', 'error', 'restarting', 'success']),
    commit: z.string().nullable(),
    error: z.string().optional(),
    at: z.string(),
})
export type EngineLastUpdate = z.infer<typeof engineLastUpdateSchema>

export const ENGINE_LAYOUTS = ['release', 'monorepo', 'image'] as const
export type EngineLayout = (typeof ENGINE_LAYOUTS)[number]

// What the mobile app shows about the machine of the workspace: the hub picks the one alert that stops
// the coworkers soonest. A shipped build parses `kind` strictly: a new kind goes only to the builds
// that know it (see the mobile-api-change skill).
export const MACHINE_ALERT_KINDS = ['saturated', 'memory', 'disk', 'cpu'] as const
export type MachineAlertKind = (typeof MACHINE_ALERT_KINDS)[number]

export const machineHealthViewSchema = z.object({
    alert: z
        .object({
            kind: z.enum(MACHINE_ALERT_KINDS),
            // Only for `disk`: `warn` from 80% of the disk, `full` from 90%.
            diskLevel: z.enum(['warn', 'full']).nullable(),
            diskUsedGib: z.number().nullable(),
            diskGib: z.number().nullable(),
            // What the coworkers share, for `memory`.
            memoryLimitGb: z.number().nullable(),
        })
        .nullable(),
})
export type MachineHealthView = z.infer<typeof machineHealthViewSchema>
