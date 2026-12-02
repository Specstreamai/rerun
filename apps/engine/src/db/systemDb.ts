import { mkdirSync, existsSync } from 'node:fs'
import { createClient, type Client } from '@libsql/client'
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql'
import { agentDataDir, systemDbPath } from '../config/paths.js'
import { sessions, messages, runs, runSteps, toolCalls, compactionCheckpoints, skillProposals } from './schema.js'
import { latestVersion, migrateSqlite, type SqliteMigration } from './ladder.js'
import { dropVectorIndex, fileInode, rescueReplacedDatabase } from './sqlStore.js'
import { scheduleBackfillPaidSources } from '../paid-data/backfill.js'

const schema = { sessions, messages, runs, runSteps, toolCalls, compactionCheckpoints, skillProposals }

export type SystemDb = { client: Client; db: LibSQLDatabase<typeof schema> }

const SYSTEM_DDL = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'Untitled',
    status TEXT NOT NULL DEFAULT 'open',
    source TEXT NOT NULL DEFAULT 'dashboard',
    origin_agent_id TEXT,
    origin_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_agent_idx ON sessions(agent_id);
CREATE INDEX IF NOT EXISTS sessions_origin_agent_idx ON sessions(origin_agent_id);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content_json TEXT NOT NULL,
    tool_calls_json TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_session_idx ON messages(session_id);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, message_id UNINDEXED);

CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    embedding F32_BLOB(1536),
    kind TEXT NOT NULL DEFAULT 'note',
    created_at TEXT NOT NULL,
    last_accessed_at TEXT,
    access_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS memories_agent_idx ON memories(agent_id);
CREATE INDEX IF NOT EXISTS memories_vec_idx ON memories(libsql_vector_idx(embedding));

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, memory_id UNINDEXED);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    step_count INTEGER NOT NULL DEFAULT 0,
    usage_json TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error TEXT
);
CREATE INDEX IF NOT EXISTS runs_agent_idx ON runs(agent_id);
CREATE INDEX IF NOT EXISTS runs_agent_started_idx ON runs(agent_id, started_at);
CREATE INDEX IF NOT EXISTS runs_session_started_idx ON runs(session_id, started_at);

CREATE TABLE IF NOT EXISTS run_steps (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    step_number INTEGER NOT NULL,
    provider TEXT,
    model TEXT,
    finish_reason TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cached_input_tokens INTEGER,
    reasoning_tokens INTEGER,
    total_tokens INTEGER,
    tool_call_count INTEGER NOT NULL DEFAULT 0,
    text_length INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_steps_run_idx ON run_steps(run_id);

CREATE TABLE IF NOT EXISTS tool_calls (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    step_number INTEGER NOT NULL,
    tool_call_id TEXT,
    tool_name TEXT NOT NULL,
    input_json TEXT,
    result_json TEXT,
    is_error INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tool_calls_run_idx ON tool_calls(run_id);
CREATE INDEX IF NOT EXISTS tool_calls_name_idx ON tool_calls(tool_name);

CREATE TABLE IF NOT EXISTS compaction_checkpoints (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    through_message_id TEXT NOT NULL,
    through_created_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS compaction_checkpoints_session_idx ON compaction_checkpoints(session_id);

CREATE TABLE IF NOT EXISTS skill_proposals (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    run_id TEXT,
    tool_call_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    slug TEXT,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    instructions_json TEXT NOT NULL,
    fingerprints_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'proposed',
    applied_slug TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    connection_id TEXT,
    provider TEXT,
    model TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS skill_proposals_tool_call_idx ON skill_proposals(tool_call_id);
CREATE INDEX IF NOT EXISTS skill_proposals_session_idx ON skill_proposals(session_id);
CREATE INDEX IF NOT EXISTS skill_proposals_agent_idx ON skill_proposals(agent_id);
`

const pool = new Map<string, SystemDb>()
const opening = new Map<string, Promise<SystemDb>>()
// The file each pooled connection was opened on: when the path points elsewhere, the database was
// replaced under the engine (see `rescueReplacedDatabase`).
const openedInodes = new Map<string, number | null>()

async function ensureSessionSourceColumn(client: Client): Promise<void> {
    const info = await client.execute("PRAGMA table_info('sessions')")
    const hasSource = info.rows.some(row => row.name === 'source')
    if (hasSource) return
    await client.execute("ALTER TABLE sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'dashboard'")
    await client.executeMultiple(`
        UPDATE sessions SET source = 'schedule' WHERE source = 'dashboard' AND title LIKE 'schedule: %';
        UPDATE sessions SET source = 'delegate' WHERE source = 'dashboard' AND title LIKE 'delegated: %';
        UPDATE sessions SET source = 'agent' WHERE source = 'dashboard' AND title LIKE 'from %';
    `)
}

async function ensureColumns(client: Client, table: string, columns: string[]): Promise<void> {
    const info = await client.execute(`PRAGMA table_info('${table}')`)
    const existing = new Set(info.rows.map(row => row.name))
    for (const column of columns) {
        const name = column.split(' ')[0]
        if (existing.has(name)) continue
        await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column}`)
    }
}

const RUN_TELEMETRY_COLUMNS = [
    'provider TEXT',
    'model TEXT',
    'trigger_source TEXT',
    'trigger_slug TEXT',
    'cost_micros INTEGER',
    'input_tokens INTEGER',
    'output_tokens INTEGER',
    'cached_input_tokens INTEGER',
    'reasoning_tokens INTEGER',
    'total_tokens INTEGER',
]

const MEMORY_DECAY_COLUMNS = ['last_accessed_at TEXT', 'access_count INTEGER NOT NULL DEFAULT 0']

// The pair the proposing conversation ran on, so the writing job bills the same subscription.
const SKILL_PROPOSAL_MODEL_COLUMNS = ['connection_id TEXT', 'provider TEXT', 'model TEXT']

const MESSAGE_AUTHOR_COLUMNS = ['author_id TEXT', 'author_name TEXT']

// Who sent a message in its author's name: the Chief of Staff answering a coworker's card for them.
const MESSAGE_AUTHOR_VIA_COLUMNS = ['author_via TEXT']

// What a step wrote into the prompt cache and what it cost: the two numbers that tell whether a
// turn reused the one before it, which the run row cannot say.
const RUN_STEP_CACHE_COST_COLUMNS = ['cache_write_tokens INTEGER', 'cost_micros INTEGER']

// Every paid data call indexed by the values it returned, so a table cell can be traced back to the
// call it came from. `fields_json` keeps the item's fields and the link to show for it. `system_meta`
// holds the one-off markers of the file, such as the end of the paid calls backfill.
const PAID_SOURCES_DDL = `
CREATE TABLE IF NOT EXISTS system_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paid_calls (
    call_id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    capability TEXT NOT NULL,
    served_by TEXT
);
CREATE TABLE IF NOT EXISTS paid_items (
    call_id TEXT NOT NULL,
    item INTEGER NOT NULL,
    fields_json TEXT NOT NULL,
    PRIMARY KEY (call_id, item)
);
CREATE TABLE IF NOT EXISTS paid_keys (
    key TEXT NOT NULL,
    call_id TEXT NOT NULL,
    item INTEGER NOT NULL,
    field TEXT NOT NULL,
    verdict TEXT,
    PRIMARY KEY (key, call_id, item, field)
);
`

// The jobs this coworker started on a linked computer: the conversation their end wakes, once.
const REMOTE_JOBS_DDL = `
CREATE TABLE IF NOT EXISTS remote_jobs (
    id TEXT PRIMARY KEY,
    computer_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    command TEXT NOT NULL,
    label TEXT,
    author TEXT,
    state TEXT NOT NULL,
    exit_code INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    woke_at TEXT
);
CREATE INDEX IF NOT EXISTS remote_jobs_session_idx ON remote_jobs(session_id);
`

// The people who wrote in this box's chats, kept in the foreman's own file: the hub names them on each
// message, and the Chief of Staff reads from here the hour of their day and when they last came by.
const MEMBERS_DDL = `
CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    name TEXT,
    timezone TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
`

// What each member asked the Chief of Staff to keep in every one of their conversations.
const MEMBER_INSTRUCTIONS_COLUMNS = ['instructions TEXT']

// What a check-in of the Chief of Staff made of its run, beside the run it was.
const RUN_CHECKIN_COLUMNS = ['checkin_json TEXT']

// Who started a run: a person, another coworker, a schedule, a webhook... `starter_id` is the
// person's or the calling coworker's id, or the slug of the schedule or webhook. Null on the runs
// from before this step, which the usage dashboard shows as not recorded.
const RUN_STARTER_COLUMNS = ['starter_kind TEXT', 'starter_id TEXT']

// What a script routine's run ended with: its exit code and the end of what it printed.
const RUN_SCRIPT_COLUMNS = ['exit_code INTEGER', 'script_output TEXT']

// The run of a script routine a job on a linked computer is: that run has no conversation to find it by.
const REMOTE_JOB_RUN_COLUMNS = ['run_id TEXT']

// A schema change is a new step at the end, never an edit to a shipped one: see `db/ladder.ts`.
export const SYSTEM_DB_MIGRATIONS: SqliteMigration[] = [
    {
        version: 1,
        id: 'baseline',
        up: async client => {
            await client.executeMultiple(SYSTEM_DDL)
            await ensureSessionSourceColumn(client)
            await ensureColumns(client, 'runs', RUN_TELEMETRY_COLUMNS)
            await ensureColumns(client, 'memories', MEMORY_DECAY_COLUMNS)
            await ensureColumns(client, 'skill_proposals', SKILL_PROPOSAL_MODEL_COLUMNS)
        },
    },
    {
        version: 2,
        id: 'message-author',
        up: async client => {
            await ensureColumns(client, 'messages', MESSAGE_AUTHOR_COLUMNS)
        },
    },
    {
        version: 3,
        id: 'step-cache-cost',
        up: async client => {
            await ensureColumns(client, 'run_steps', RUN_STEP_CACHE_COST_COLUMNS)
        },
    },
    {
        version: 4,
        id: 'paid-sources',
        up: async client => {
            await client.executeMultiple(PAID_SOURCES_DDL)
        },
    },
    {
        version: 5,
        id: 'remote-jobs',
        up: async client => {
            await client.executeMultiple(REMOTE_JOBS_DDL)
        },
    },
    {
        version: 6,
        id: 'members',
        up: async client => {
            await client.executeMultiple(MEMBERS_DDL)
        },
    },
    {
        version: 7,
        id: 'run-checkin',
        up: async client => {
            await ensureColumns(client, 'runs', RUN_CHECKIN_COLUMNS)
        },
    },
    {
        version: 8,
        id: 'message-author-via',
        up: async client => {
            await ensureColumns(client, 'messages', MESSAGE_AUTHOR_VIA_COLUMNS)
        },
    },
    {
        version: 9,
        id: 'run-starter',
        up: async client => {
            await ensureColumns(client, 'runs', RUN_STARTER_COLUMNS)
        },
    },
    {
        version: 10,
        id: 'script-run-result',
        up: async client => {
            await ensureColumns(client, 'runs', RUN_SCRIPT_COLUMNS)
            await ensureColumns(client, 'remote_jobs', REMOTE_JOB_RUN_COLUMNS)
        },
    },
    {
        version: 11,
        id: 'member-instructions',
        up: async client => {
            await ensureColumns(client, 'members', MEMBER_INSTRUCTIONS_COLUMNS)
        },
    },
    {
        // Same reason as brain.db step 4: the vector index weighed about 40 times the memories it
        // indexed, and comparing the query with each embedding is exact and fast at this size. An
        // older engine opening the file afterwards recalls by keywords only.
        version: 12,
        id: 'drop-memory-vector-index',
        up: client => dropVectorIndex(client, 'memories_vec_idx'),
    },
]

export const SYSTEM_DB_VERSION = latestVersion(SYSTEM_DB_MIGRATIONS)

export async function migrateSystemDb(client: Client, file: string): Promise<void> {
    await migrateSqlite(client, SYSTEM_DB_MIGRATIONS, file)
}

async function open(id: string): Promise<SystemDb> {
    mkdirSync(agentDataDir(id), { recursive: true })
    const client = createClient({ url: `file:${systemDbPath(id)}` })
    // The ladder sets WAL only on a new file: one written back by `rescueReplacedDatabase` (VACUUM INTO)
    // arrives in rollback mode, already at the latest version.
    await client.execute('PRAGMA journal_mode = WAL')
    await migrateSystemDb(client, systemDbPath(id))
    const entry: SystemDb = { client, db: drizzle(client, { schema }) }
    pool.set(id, entry)
    openedInodes.set(id, fileInode(systemDbPath(id)))
    scheduleBackfillPaidSources(client, id)
    return entry
}

async function rescue(id: string, replaced: SystemDb): Promise<SystemDb> {
    if (!(await rescueReplacedDatabase(replaced.client, systemDbPath(id)))) {
        openedInodes.set(id, fileInode(systemDbPath(id)))
        return replaced
    }
    pool.delete(id)
    return open(id)
}

export async function getSystemDb(id: string): Promise<SystemDb> {
    const inflight = opening.get(id)
    if (inflight) return inflight
    const cached = pool.get(id)
    if (cached && openedInodes.get(id) === fileInode(systemDbPath(id))) return cached
    const promise = (cached ? rescue(id, cached) : open(id)).finally(() => opening.delete(id))
    opening.set(id, promise)
    return promise
}

export function systemDbExists(id: string): boolean {
    return existsSync(systemDbPath(id))
}

export function closeSystemDb(id: string): void {
    const entry = pool.get(id)
    if (!entry) return
    pool.delete(id)
    openedInodes.delete(id)
    try {
        entry.client.close()
    } catch {}
}
