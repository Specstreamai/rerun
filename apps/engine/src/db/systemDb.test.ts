import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { Client } from '@libsql/client'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-systemdb-'))
process.env.RERUN_API_KEY = ''

const { describe, expect, it } = await import('vitest')
const { createClient } = await import('@libsql/client')
const { closeSystemDb, getSystemDb, systemDbExists } = await import('./systemDb.js')
const { agentDataDir, systemDbPath } = await import('../config/paths.js')

async function columnsOf(agentId: string, table: string): Promise<string[]> {
    const { client } = await getSystemDb(agentId)
    const info = await client.execute(`PRAGMA table_info('${table}')`)
    return info.rows.map(row => String(row.name))
}

async function seedLegacy(agentId: string): Promise<void> {
    mkdirSync(agentDataDir(agentId), { recursive: true })
    const legacy = createClient({ url: `file:${systemDbPath(agentId)}` })
    await legacy.executeMultiple(`
CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT 'Untitled', status TEXT NOT NULL DEFAULT 'open', origin_agent_id TEXT, origin_session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE runs (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, session_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running', step_count INTEGER NOT NULL DEFAULT 0, usage_json TEXT, started_at TEXT NOT NULL, finished_at TEXT, error TEXT);
CREATE TABLE memories (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL, embedding F32_BLOB(1536), kind TEXT NOT NULL DEFAULT 'note', created_at TEXT NOT NULL);
CREATE TABLE skill_proposals (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, tool_call_id TEXT NOT NULL, mode TEXT NOT NULL, slug TEXT, title TEXT NOT NULL, summary TEXT NOT NULL, instructions_json TEXT NOT NULL, fingerprints_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'proposed', applied_slug TEXT, error TEXT, created_at TEXT NOT NULL, decided_at TEXT);
INSERT INTO sessions (id, agent_id, title, created_at, updated_at) VALUES
    ('s1', 'legacy', 'schedule: daily-digest', '2026-01-01', '2026-01-01'),
    ('s2', 'legacy', 'delegated: summarize', '2026-01-01', '2026-01-01'),
    ('s3', 'legacy', 'from planner', '2026-01-01', '2026-01-01'),
    ('s4', 'legacy', 'Plain chat', '2026-01-01', '2026-01-01'),
    ('s5', 'legacy', 'about schedule: x', '2026-01-01', '2026-01-01');
INSERT INTO memories (id, agent_id, path, content, created_at) VALUES ('m1', 'legacy', 'a.md', 'kept', '2026-01-01');
`)
    legacy.close()
}

describe('getSystemDb on a legacy file', () => {
    it('backfills sessions.source from the title prefix and adds every missing column', async () => {
        await seedLegacy('legacy')

        const { client } = await getSystemDb('legacy')
        const res = await client.execute('SELECT id, source FROM sessions ORDER BY id')
        expect(Object.fromEntries(res.rows.map(row => [row.id, row.source]))).toEqual({
            s1: 'schedule',
            s2: 'delegate',
            s3: 'agent',
            s4: 'dashboard',
            s5: 'dashboard',
        })

        expect(await columnsOf('legacy', 'runs')).toEqual(
            expect.arrayContaining(['provider', 'model', 'trigger_source', 'trigger_slug', 'cost_micros', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'reasoning_tokens', 'total_tokens']),
        )
        expect(await columnsOf('legacy', 'memories')).toEqual(expect.arrayContaining(['last_accessed_at', 'access_count']))
        expect(await columnsOf('legacy', 'skill_proposals')).toEqual(expect.arrayContaining(['connection_id', 'provider', 'model']))

        const memory = await client.execute("SELECT content, access_count FROM memories WHERE id = 'm1'")
        expect(memory.rows[0]).toMatchObject({ content: 'kept', access_count: 0 })

        const indexes = await client.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'runs'")
        expect(indexes.rows.map(row => row.name)).toEqual(expect.arrayContaining(['runs_agent_started_idx', 'runs_session_started_idx']))
    })

    it('leaves an already backfilled source alone on the next open', async () => {
        const { client } = await getSystemDb('legacy')
        await client.execute("UPDATE sessions SET source = 'trigger' WHERE id = 's1'")
        closeSystemDb('legacy')

        const reopened = await getSystemDb('legacy')
        const res = await reopened.client.execute("SELECT source FROM sessions WHERE id = 's1'")
        expect(res.rows[0].source).toBe('trigger')
    })
})

describe('getSystemDb pooling', () => {
    it('shares one open between concurrent callers', async () => {
        const [a, b, c] = await Promise.all([getSystemDb('pooled'), getSystemDb('pooled'), getSystemDb('pooled')])
        expect(a).toBe(b)
        expect(b).toBe(c)
        expect(await getSystemDb('pooled')).toBe(a)
    })

    it('opens a fresh handle after close and keeps the data on disk', async () => {
        const first = await getSystemDb('reopen')
        await first.client.execute("INSERT INTO sessions (id, agent_id, created_at, updated_at) VALUES ('s', 'reopen', 'x', 'x')")
        closeSystemDb('reopen')

        const second = await getSystemDb('reopen')
        expect(second).not.toBe(first)
        const res = await second.client.execute('SELECT id FROM sessions')
        expect(res.rows.map(row => row.id)).toEqual(['s'])
    })

    it('ignores closing an agent that was never opened', () => {
        expect(() => closeSystemDb('never-opened')).not.toThrow()
    })

    it('swallows a close on a client that is already closed', async () => {
        const entry = await getSystemDb('double-close')
        entry.client.close()
        expect(() => closeSystemDb('double-close')).not.toThrow()
    })
})

// What `grep -rl "<from>" | xargs sed -i "s/<from>/<to>/g"` does to a binary file: a new file renamed
// over the old one, the bytes after each match shifted by the length the text gained.
function sedInPlace(file: string, from: string, to: string): void {
    const bytes = readFileSync(file).toString('latin1')
    if (!bytes.includes(from)) return
    writeFileSync(`${file}.sedtmp`, Buffer.from(bytes.split(from).join(to), 'latin1'))
    renameSync(`${file}.sedtmp`, file)
}

async function insertMessages(client: Client, from: number, count: number): Promise<void> {
    for (let i = from; i < from + count; i++) {
        const content = JSON.stringify(`update rules set resolved_by='alice' where id = ${i} ${'x'.repeat(200)}`)
        await client.execute({ sql: "INSERT INTO messages (id, session_id, role, content_json, created_at) VALUES (?, 's', 'user', ?, 'x')", args: [`m${i}`, content] })
    }
}

async function countMessages(client: Client): Promise<number> {
    const rs = await client.execute('SELECT count(*) AS n FROM messages')
    return Number(rs.rows[0].n)
}

async function integrity(file: string): Promise<string> {
    const client = createClient({ url: `file:${file}` })
    try {
        const rs = await client.execute('PRAGMA integrity_check')
        return String(Object.values(rs.rows[0])[0])
    } catch (err) {
        return String(err)
    } finally {
        client.close()
    }
}

// Read apart from the engine's files: a connection on the replaced path would share the `-shm` the
// engine's own connection still uses.
async function integrityOfCopy(file: string): Promise<string> {
    const copy = resolve(mkdtempSync(resolve(tmpdir(), 'rerun-systemdb-copy-')), 'system.db')
    copyFileSync(file, copy)
    if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`)
    return integrity(copy)
}

const replacedFiles = (id: string) => readdirSync(agentDataDir(id)).filter(name => name.includes('.replaced-'))

describe('a system.db replaced under the engine (RER-656)', () => {
    it('is written back from the connection that still holds it, with what came after', async () => {
        const id = 'sed-in-place'
        const file = systemDbPath(id)
        const { client } = await getSystemDb(id)
        await insertMessages(client, 0, 300)
        await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        await insertMessages(client, 300, 50)

        sedInPlace(file, "resolved_by='alice'", "resolved_by='<name of the approver>'")
        sedInPlace(`${file}-wal`, "resolved_by='alice'", "resolved_by='<name of the approver>'")
        await client.execute("INSERT INTO messages (id, session_id, role, content_json, created_at) VALUES ('after', 's', 'user', '\"after the sed\"', 'x')")

        expect(await integrityOfCopy(file)).not.toBe('ok')

        const rescued = await getSystemDb(id)
        expect(rescued.client).not.toBe(client)
        expect(await countMessages(rescued.client)).toBe(351)
        expect(await integrity(file)).toBe('ok')
        const mode = await rescued.client.execute('PRAGMA journal_mode')
        expect(Object.values(mode.rows[0])[0]).toBe('wal')
        expect(replacedFiles(id)).toEqual(expect.arrayContaining([expect.stringMatching(/^system\.db\.replaced-/)]))
        expect(await getSystemDb(id)).toBe(rescued)
    })

    it('is written back when the file was deleted', async () => {
        const id = 'deleted'
        const { client } = await getSystemDb(id)
        await insertMessages(client, 0, 20)
        rmSync(systemDbPath(id))

        const rescued = await getSystemDb(id)
        expect(await countMessages(rescued.client)).toBe(20)
        expect(await integrity(systemDbPath(id))).toBe('ok')
    })

    it('keeps only the latest replacement beside it', async () => {
        const id = 'replaced-twice'
        const file = systemDbPath(id)
        const { client } = await getSystemDb(id)
        await insertMessages(client, 0, 20)
        await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')

        sedInPlace(file, "resolved_by='alice'", "resolved_by='bob, then someone else'")
        const first = await getSystemDb(id)
        sedInPlace(file, "resolved_by='alice'", "resolved_by='bob, then someone else'")
        const second = await getSystemDb(id)

        expect(second.client).not.toBe(first.client)
        expect(await countMessages(second.client)).toBe(20)
        expect(replacedFiles(id).filter(name => name.startsWith('system.db.replaced-'))).toHaveLength(1)
    })
})

describe('systemDbExists', () => {
    it('is false until the first open creates the file', async () => {
        expect(systemDbExists('fresh')).toBe(false)
        await getSystemDb('fresh')
        expect(systemDbExists('fresh')).toBe(true)
    })
})
