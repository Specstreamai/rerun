import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-sqlite-ladder-'))

const { describe, expect, it } = await import('vitest')
const { createClient } = await import('@libsql/client')
const { mkdir, writeFile } = await import('node:fs/promises')
const { workspaceDir } = await import('../config/paths.js')
const { migrateSqlite, sqliteVersion } = await import('./ladder.js')
const { SYSTEM_DB_MIGRATIONS, SYSTEM_DB_VERSION, migrateSystemDb } = await import('./systemDb.js')
const { backfillPaidSources } = await import('../paid-data/backfill.js')
const { SHARED_DB_MIGRATIONS } = await import('./sharedDb.js')
const { BRAIN_DB_MIGRATIONS } = await import('./brainDb.js')

type Step = Parameters<typeof migrateSqlite>[1][number]

function freshFile(name: string) {
    return createClient({ url: `file:${resolve(process.env.RERUN_DATA_DIR!, `${name}.db`)}` })
}

function recorder(log: number[], fail?: number): Step[] {
    return [1, 2, 3].map(version => ({
        version,
        id: `step-${version}`,
        up: async () => {
            if (version === fail) throw new Error(`step ${version} failed`)
            log.push(version)
        },
    }))
}

function vectorLiteral(axis: number): string {
    return `[${Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0)).join(',')}]`
}

async function vectorIndexes(client: ReturnType<typeof createClient>): Promise<string[]> {
    return (await client.execute("SELECT name FROM sqlite_master WHERE name LIKE '%_vec_idx%' ORDER BY name")).rows.map(r => String(r.name))
}

async function columns(client: ReturnType<typeof createClient>, table: string): Promise<string[]> {
    return (await client.execute(`PRAGMA table_info('${table}')`)).rows.map(r => String(r.name))
}

describe('migrateSqlite', () => {
    it('applies every step in order and records the last one', async () => {
        const client = freshFile('order')
        const log: number[] = []
        await migrateSqlite(client, recorder(log), 'order.db')
        expect(log).toEqual([1, 2, 3])
        expect(await sqliteVersion(client)).toBe(3)
    })

    it('only applies the steps a file has not seen', async () => {
        const client = freshFile('partial')
        await client.execute('PRAGMA user_version = 2')
        const log: number[] = []
        await migrateSqlite(client, recorder(log), 'partial.db')
        expect(log).toEqual([3])
    })

    it('stops at the last step that succeeded, and finishes on the next open', async () => {
        const client = freshFile('crash')
        const log: number[] = []
        await expect(migrateSqlite(client, recorder(log, 2), 'crash.db')).rejects.toThrow('step 2 failed')
        expect(await sqliteVersion(client)).toBe(1)

        await migrateSqlite(client, recorder(log), 'crash.db')
        expect(log).toEqual([1, 2, 3])
        expect(await sqliteVersion(client)).toBe(3)
    })

    it('leaves a file migrated by a newer engine untouched', async () => {
        const client = freshFile('newer')
        await client.execute('PRAGMA user_version = 9')
        const log: number[] = []
        await migrateSqlite(client, recorder(log), 'newer.db')
        expect(log).toEqual([])
        expect(await sqliteVersion(client)).toBe(9)
    })
})

// The registries are append-only: a shipped step is never removed nor renamed, because a file
// archived before it still needs it. Updating one of these snapshots is the change to look at twice.
describe('sqlite ladders', () => {
    it.each([
        ['system.db', SYSTEM_DB_MIGRATIONS],
        ['shared.db', SHARED_DB_MIGRATIONS],
        ['brain.db', BRAIN_DB_MIGRATIONS],
    ])('%s numbers its steps from 1 without gaps', (_name, steps) => {
        expect(steps.map(s => s.version)).toEqual(steps.map((_, i) => i + 1))
        expect(new Set(steps.map(s => s.id)).size).toBe(steps.length)
    })

    it('keeps every shipped step', () => {
        expect(SYSTEM_DB_MIGRATIONS.map(s => [s.version, s.id])).toMatchInlineSnapshot(`
          [
            [
              1,
              "baseline",
            ],
            [
              2,
              "message-author",
            ],
            [
              3,
              "step-cache-cost",
            ],
            [
              4,
              "paid-sources",
            ],
            [
              5,
              "remote-jobs",
            ],
            [
              6,
              "members",
            ],
            [
              7,
              "run-checkin",
            ],
            [
              8,
              "message-author-via",
            ],
            [
              9,
              "run-starter",
            ],
            [
              10,
              "script-run-result",
            ],
            [
              11,
              "member-instructions",
            ],
            [
              12,
              "drop-memory-vector-index",
            ],
          ]
        `)
        expect(SHARED_DB_MIGRATIONS.map(s => [s.version, s.id])).toMatchInlineSnapshot(`
          [
            [
              1,
              "baseline",
            ],
          ]
        `)
        expect(BRAIN_DB_MIGRATIONS.map(s => [s.version, s.id])).toMatchInlineSnapshot(`
          [
            [
              1,
              "baseline",
            ],
            [
              2,
              "proposal-headline",
            ],
            [
              3,
              "item-tags-and-box",
            ],
            [
              4,
              "drop-vector-index",
            ],
          ]
        `)
    })

    // Editing a shipped step changes what a fresh file gets and not what a file already past it has:
    // the two drift apart without an error. Pinning the schema each version produces catches it.
    it.each(SYSTEM_DB_MIGRATIONS.map(s => s.version))('system.db v%i produces the schema it shipped with', async version => {
        const client = freshFile(`schema-v${version}`)
        await migrateSqlite(
            client,
            SYSTEM_DB_MIGRATIONS.filter(s => s.version <= version),
            'schema.db'
        )
        const tables = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts_%' AND name NOT LIKE '%_shadow' AND name NOT LIKE 'libsql_%' ORDER BY name")
        const schema: Record<string, string[]> = {}
        for (const row of tables.rows) schema[String(row.name)] = await columns(client, String(row.name))
        expect(schema).toMatchSnapshot()
    })
})

describe('system.db from before the ladder', () => {
    it('catches up a file missing every column added since it was created', async () => {
        const client = freshFile('v0-system')
        await SYSTEM_DB_MIGRATIONS[0].up(client)
        await client.executeMultiple(`
            ALTER TABLE sessions DROP COLUMN source;
            ALTER TABLE runs DROP COLUMN cost_micros;
            ALTER TABLE memories DROP COLUMN access_count;
            ALTER TABLE skill_proposals DROP COLUMN connection_id;
            PRAGMA user_version = 0;
        `)
        await client.execute("INSERT INTO sessions (id, agent_id, title, created_at, updated_at) VALUES ('s1', 'a1', 'schedule: daily digest', '2026-01-01', '2026-01-01')")

        await migrateSystemDb(client, 'v0-system.db')

        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect(await columns(client, 'runs')).toContain('cost_micros')
        expect(await columns(client, 'memories')).toContain('access_count')
        expect(await columns(client, 'skill_proposals')).toContain('connection_id')
        const session = await client.execute("SELECT source FROM sessions WHERE id = 's1'")
        expect(session.rows[0].source).toBe('schedule')
    })
})

describe('system.db v1 to v2', () => {
    it('adds the author of a message and leaves the messages already there unsigned', async () => {
        const client = freshFile('v1-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 1), 'v1-system.db')
        expect(await columns(client, 'messages')).not.toContain('author_id')
        await client.execute("INSERT INTO messages (id, session_id, role, content_json, created_at) VALUES ('m1', 's1', 'user', '\"hello\"', '2026-01-01')")

        await migrateSystemDb(client, 'v1-system.db')
        await SYSTEM_DB_MIGRATIONS[1].up(client)

        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect(await columns(client, 'messages')).toEqual(expect.arrayContaining(['author_id', 'author_name']))
        const message = await client.execute("SELECT content_json, author_id, author_name FROM messages WHERE id = 'm1'")
        expect(message.rows[0]).toMatchObject({ content_json: '"hello"', author_id: null, author_name: null })
    })
})

describe('system.db v2 to v3', () => {
    it('adds the cache writes and the cost of a step, and leaves the steps already recorded without them', async () => {
        const client = freshFile('v2-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 2), 'v2-system.db')
        expect(await columns(client, 'run_steps')).not.toContain('cache_write_tokens')
        await client.execute("INSERT INTO run_steps (id, run_id, agent_id, session_id, step_number, input_tokens, created_at) VALUES ('st1', 'r1', 'a1', 's1', 1, 38000, '2026-01-01')")

        await migrateSystemDb(client, 'v2-system.db')
        await SYSTEM_DB_MIGRATIONS[2].up(client)

        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect(await columns(client, 'run_steps')).toEqual(expect.arrayContaining(['cache_write_tokens', 'cost_micros']))
        const step = await client.execute("SELECT input_tokens, cache_write_tokens, cost_micros FROM run_steps WHERE id = 'st1'")
        expect(step.rows[0]).toMatchObject({ input_tokens: 38000, cache_write_tokens: null, cost_micros: null })
    })
})

describe('system.db v3 to v4', () => {
    const toolCall = (id: string, toolName: string, input: unknown, result: unknown, createdAt: string) => ({
        sql: "INSERT INTO tool_calls (id, run_id, agent_id, session_id, step_number, tool_call_id, tool_name, input_json, result_json, created_at) VALUES (?, 'r1', 'scout', 's1', 1, ?, ?, ?, ?, ?)",
        args: [id, `call-${id}`, toolName, JSON.stringify(input), JSON.stringify(result), createdAt],
    })

    it('creates the index, then a first backfill reads the paid calls already made from their result or from the answer saved in the workspace', async () => {
        const client = freshFile('v3-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 3), 'v3-system.db')
        const saved = '.rerun/paid-data/google.serp.maps-2026-10-20-treg-1.json'
        const workspace = workspaceDir('scout')
        await mkdir(resolve(workspace, '.rerun/paid-data'), { recursive: true })
        await writeFile(resolve(workspace, saved), JSON.stringify({ capability: 'google.serp.maps', output: { places: [{ title: 'Boulangerie Dupont', website: 'https://boulangerie-dupont.fr' }] } }))
        await client.batch([
            toolCall('1', 'mcp__rerun__paid_data', { capability: 'people.email.find', params: { full_name: 'Jane Doe' } }, { type: 'json', value: { status: 'found', servedBy: 'hunter', result: { output: { email: 'jane@acme.com' }, verification: { verdict: 'valid' } } } }, '2026-10-20T09:00:00.000Z'),
            toolCall('2', 'paid_data', { capability: 'google.serp.maps', params: { q: 'boulangerie' } }, { saved, status: 'found', outline: { output: {} } }, '2026-10-20T10:00:00.000Z'),
            toolCall('3', 'paid_data', { capability: 'people.email.find', params: { full_name: 'John Roe' } }, { status: 'nothing_found', result: { output: { email: null } } }, '2026-10-20T11:00:00.000Z'),
            toolCall('4', 'shell_exec', { command: 'echo hi@acme.com' }, { stdout: 'hi@acme.com' }, '2026-10-20T12:00:00.000Z'),
        ])

        await migrateSystemDb(client, 'v3-system.db')
        await SYSTEM_DB_MIGRATIONS[3].up(client)
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        expect((await client.execute('SELECT count(*) AS n FROM paid_calls')).rows[0].n).toBe(0)

        await backfillPaidSources(client)
        const marker = await client.execute("SELECT value FROM system_meta WHERE key = 'paid_backfill'")
        expect(marker.rows).toHaveLength(1)

        // A second pass finds the marker and reads nothing: a call written since would stay out of it.
        await client.execute("DELETE FROM paid_keys WHERE key = 'n:boulangerie dupont'")
        await backfillPaidSources(client)
        expect((await client.execute("SELECT count(*) AS n FROM paid_keys WHERE key = 'n:boulangerie dupont'")).rows[0].n).toBe(0)
        await client.execute("INSERT INTO paid_keys (key, call_id, item, field) VALUES ('n:boulangerie dupont', 'call-2', 0, 'title')")
        const calls = await client.execute('SELECT call_id, capability, served_by FROM paid_calls ORDER BY call_id')
        expect(calls.rows.map(row => ({ ...row }))).toEqual([
            { call_id: 'call-1', capability: 'people.email.find', served_by: 'hunter' },
            { call_id: 'call-2', capability: 'google.serp.maps', served_by: null },
        ])
        const keys = await client.execute('SELECT key, call_id, verdict FROM paid_keys ORDER BY key')
        expect(keys.rows.map(row => ({ ...row }))).toEqual([
            { key: 'd:boulangerie-dupont.fr', call_id: 'call-2', verdict: null },
            { key: 'e:jane@acme.com', call_id: 'call-1', verdict: 'valid' },
            { key: 'n:boulangerie dupont', call_id: 'call-2', verdict: null },
        ])
    })
})

describe('system.db v4 to v5', () => {
    it('adds the jobs started on linked computers, keeps the paid sources, and replays without harm', async () => {
        const client = freshFile('v4-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 4), 'v4-system.db')
        await client.execute("INSERT INTO paid_calls (call_id, at, capability, served_by) VALUES ('call-1', '2026-11-01T00:00:00.000Z', 'people.email.find', 'hunter')")
        await migrateSystemDb(client, 'v4-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[4].up(client)
        await client.execute("INSERT INTO remote_jobs (id, computer_id, session_id, command, state, started_at) VALUES ('j1', 'c1', 's1', 'ffmpeg', 'running', '2026-11-17T00:00:00.000Z')")
        expect((await client.execute('SELECT id, woke_at FROM remote_jobs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'j1', woke_at: null }])
        expect((await client.execute('SELECT count(*) AS n FROM paid_calls')).rows[0].n).toBe(1)
    })
})

describe('system.db v5 to v6', () => {
    it('adds the members of the box, keeps the jobs already there, and replays without harm', async () => {
        const client = freshFile('v5-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 5), 'v5-system.db')
        await client.execute("INSERT INTO remote_jobs (id, computer_id, session_id, command, state, started_at) VALUES ('j1', 'c1', 's1', 'ffmpeg', 'running', '2026-11-17T00:00:00.000Z')")
        await migrateSystemDb(client, 'v5-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[5].up(client)
        await client.execute("INSERT INTO members (id, timezone, first_seen_at, last_seen_at) VALUES ('u1', 'Europe/Paris', '2026-11-19T00:00:00.000Z', '2026-11-19T00:00:00.000Z')")
        expect(await columns(client, 'members')).toEqual(['id', 'name', 'timezone', 'first_seen_at', 'last_seen_at', 'instructions'])
        expect((await client.execute('SELECT count(*) AS n FROM remote_jobs')).rows[0].n).toBe(1)
    })
})

describe('system.db v6 to v7', () => {
    it('adds the check-in log of a run, leaves the runs already there without one, and replays without harm', async () => {
        const client = freshFile('v6-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 6), 'v6-system.db')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'foreman', 's1', 'done', '2026-11-18T00:00:00.000Z')")
        await migrateSystemDb(client, 'v6-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[6].up(client)
        expect((await client.execute('SELECT id, checkin_json FROM runs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'r1', checkin_json: null }])
    })
})

describe('system.db v7 to v8', () => {
    it('adds who sent a message for its author, leaves the messages already there sent by their author, and replays without harm', async () => {
        const client = freshFile('v7-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 7), 'v7-system.db')
        expect(await columns(client, 'messages')).not.toContain('author_via')
        await client.execute("INSERT INTO messages (id, session_id, role, content_json, created_at, author_id, author_name) VALUES ('m1', 's1', 'user', '\"yes\"', '2026-11-20', 'u1', 'Ada')")
        await migrateSystemDb(client, 'v7-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[7].up(client)
        expect((await client.execute('SELECT author_id, author_via FROM messages')).rows.map(row => ({ ...row }))).toEqual([{ author_id: 'u1', author_via: null }])
    })
})

describe('system.db v8 to v9', () => {
    it('adds who started a run, leaves the runs already there not recorded, and replays without harm', async () => {
        const client = freshFile('v8-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 8), 'v8-system.db')
        expect(await columns(client, 'runs')).not.toContain('starter_kind')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'a1', 's1', 'done', '2026-11-25T00:00:00.000Z')")
        await migrateSystemDb(client, 'v8-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[8].up(client)
        expect((await client.execute('SELECT id, starter_kind, starter_id FROM runs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'r1', starter_kind: null, starter_id: null }])
    })
})

describe('system.db v9 to v10', () => {
    it('adds the exit code and the output of a script run and the run of a job, leaves the runs already there without them, and replays without harm', async () => {
        const client = freshFile('v9-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 9), 'v9-system.db')
        expect(await columns(client, 'runs')).not.toContain('exit_code')
        expect(await columns(client, 'remote_jobs')).not.toContain('run_id')
        await client.execute("INSERT INTO runs (id, agent_id, session_id, status, started_at) VALUES ('r1', 'a1', 's1', 'done', '2026-11-26T00:00:00.000Z')")
        await migrateSystemDb(client, 'v9-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[9].up(client)
        expect((await client.execute('SELECT id, exit_code, script_output FROM runs')).rows.map(row => ({ ...row }))).toEqual([{ id: 'r1', exit_code: null, script_output: null }])
        expect(await columns(client, 'remote_jobs')).toContain('run_id')
    })
})

describe('system.db v10 to v11', () => {
    it('adds the instructions of a member, leaves the members already there without them, and replays without harm', async () => {
        const client = freshFile('v10-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 10), 'v10-system.db')
        expect(await columns(client, 'members')).not.toContain('instructions')
        await client.execute("INSERT INTO members (id, name, first_seen_at, last_seen_at) VALUES ('u1', 'Ana', '2026-11-26T00:00:00.000Z', '2026-11-26T00:00:00.000Z')")
        await migrateSystemDb(client, 'v10-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[10].up(client)
        expect((await client.execute('SELECT id, name, instructions FROM members')).rows.map(row => ({ ...row }))).toEqual([{ id: 'u1', name: 'Ana', instructions: null }])
    })
})

describe('system.db v11 to v12', () => {
    it('drops the vector index of the memories, keeps them and their embeddings, and replays without harm', async () => {
        const client = freshFile('v11-system')
        await migrateSqlite(client, SYSTEM_DB_MIGRATIONS.slice(0, 11), 'v11-system.db')
        await client.execute(`INSERT INTO memories (id, agent_id, path, content, embedding, created_at) VALUES ('m1', 'a1', 'memory/m1.md', 'Invoices go out on the 5th.', vector32('${vectorLiteral(0)}'), '2026-11-30')`)
        expect(await vectorIndexes(client)).toContain('memories_vec_idx')

        await migrateSystemDb(client, 'v11-system.db')
        expect(await sqliteVersion(client)).toBe(SYSTEM_DB_VERSION)
        await SYSTEM_DB_MIGRATIONS[11].up(client)

        expect(await vectorIndexes(client)).toEqual([])
        const kept = await client.execute(`SELECT id, vector_distance_cos(embedding, vector32('${vectorLiteral(0)}')) AS dist FROM memories`)
        expect(kept.rows).toHaveLength(1)
        expect(kept.rows[0].id).toBe('m1')
        expect(Number(kept.rows[0].dist)).toBeCloseTo(0)
    })
})

describe('brain.db v1 to v2', () => {
    it('adds the headline and the highlights of a proposal, and leaves the ones already waiting without them', async () => {
        const client = freshFile('v1-brain')
        await BRAIN_DB_MIGRATIONS[0].up(client)
        expect(await sqliteVersion(client)).toBe(0)
        expect(await columns(client, 'brain_proposals')).not.toContain('headline')
        await client.execute(
            "INSERT INTO brain_proposals (id, agent_id, agent_name, session_id, slug, mode, title, type, content, reason, sources_json, fingerprint, created_at) VALUES ('p1', 'a1', 'Sales', 's1', 'pricing', 'create', 'Pricing', 'offering', 'Starter is 49.', 'New', '[]', 'f1', '2026-01-01')"
        )

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 2), 'v1-brain.db')
        await BRAIN_DB_MIGRATIONS[1].up(client)

        expect(await sqliteVersion(client)).toBe(2)
        expect(await columns(client, 'brain_proposals')).toEqual(expect.arrayContaining(['headline', 'highlights_json']))
        const waiting = await client.execute("SELECT title, headline, highlights_json FROM brain_proposals WHERE id = 'p1'")
        expect(waiting.rows[0]).toMatchObject({ title: 'Pricing', headline: null, highlights_json: null })
    })
})

describe('brain.db v2 to v3', () => {
    it('files pages and files, keeps the first author of a page written before, and replays', async () => {
        const client = freshFile('v2-brain')
        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 2), 'v2-brain.db')
        expect(await sqliteVersion(client)).toBe(2)
        await client.execute("INSERT INTO brain_pages (slug, title, type, hash, updated_at, updated_by) VALUES ('pricing', 'Pricing', 'offering', 'h2', '2026-02-01', 'user:alice')")
        await client.execute("INSERT INTO brain_pages (slug, title, type, hash, updated_at, updated_by) VALUES ('team', 'Team', 'team', 'h3', '2026-02-01', 'seed')")
        await client.execute("INSERT INTO brain_revisions (id, slug, title, content, hash, author, created_at) VALUES ('r1', 'pricing', 'Pricing', 'v1', 'h1', 'agent:scout', '2026-01-01')")
        await client.execute("INSERT INTO brain_revisions (id, slug, title, content, hash, author, created_at) VALUES ('r2', 'pricing', 'Pricing', 'v2', 'h2', 'user:alice', '2026-02-01')")

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 3), 'v2-brain.db')
        await BRAIN_DB_MIGRATIONS[2].up(client)

        expect(await sqliteVersion(client)).toBe(3)
        expect(await columns(client, 'brain_pages')).toEqual(expect.arrayContaining(['tags_json', 'created_by', 'space_id']))
        expect(await columns(client, 'brain_proposals')).toEqual(expect.arrayContaining(['tags_json', 'space_id']))
        expect(await columns(client, 'brain_files')).toEqual(['path', 'tags_json', 'created_by', 'space_id', 'created_at'])
        expect(await columns(client, 'brain_agent_boxes')).toEqual(['agent_id', 'space_id'])
        const rows = await client.execute('SELECT slug, created_by, space_id, tags_json FROM brain_pages ORDER BY slug')
        expect(rows.rows.map(row => ({ ...row }))).toEqual([
            { slug: 'pricing', created_by: 'agent:scout', space_id: null, tags_json: null },
            { slug: 'team', created_by: 'seed', space_id: null, tags_json: null },
        ])
    })
})

describe('brain.db v3 to v4', () => {
    it('drops the vector index of the chunks, gives the room back, keeps the chunks and their embeddings, and replays', async () => {
        const file = resolve(process.env.RERUN_DATA_DIR!, 'v3-brain.db')
        const client = freshFile('v3-brain')
        await client.execute('PRAGMA journal_mode = WAL')
        await migrateSqlite(client, BRAIN_DB_MIGRATIONS.slice(0, 3), 'v3-brain.db')
        for (let i = 0; i < 40; i++) {
            await client.execute(`INSERT INTO brain_chunks (id, slug, heading, ordinal, content, text_hash, embedding) VALUES ('c${i}', 'pricing', 'Pricing', ${i}, 'Starter is 49.', 'h${i}', vector32('${vectorLiteral(i)}'))`)
        }
        await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        expect(await vectorIndexes(client)).toContain('brain_chunks_vec_idx')
        const before = statSync(file).size

        await migrateSqlite(client, BRAIN_DB_MIGRATIONS, 'v3-brain.db')
        expect(await sqliteVersion(client)).toBe(4)
        await BRAIN_DB_MIGRATIONS[3].up(client)

        expect(await vectorIndexes(client)).toEqual([])
        expect(statSync(file).size).toBeLessThan(before / 4)
        const nearest = await client.execute(`SELECT id FROM brain_chunks ORDER BY vector_distance_cos(embedding, vector32('${vectorLiteral(7)}')) LIMIT 1`)
        expect(nearest.rows[0].id).toBe('c7')
        expect((await client.execute('SELECT count(*) AS n FROM brain_chunks')).rows[0].n).toBe(40)
    })
})
