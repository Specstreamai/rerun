import { describe, expect, it } from 'vitest'

import { ACCOUNT_TOOL_DEFS, ACCOUNT_TOOL_NAMES } from './account-tools'
import { keyAllows, parseToolAccess, scopeRefusal, scopedToolDefs, TOOL_ACCESS, withoutCredentialUrls, type ToolAccess } from './key-access'

const READ_ONLY = { scope: 'read_only', toolAccess: null } as const
const FULL = { scope: 'account', toolAccess: null } as const
const NOTHING: ToolAccess = { coworkers: 'none', conversations: 'none', memory: 'none', databases: 'none', automations: 'none', vault: 'none' }
const custom = (levels: Partial<ToolAccess>) => ({ scope: 'custom', toolAccess: { ...NOTHING, ...levels } }) as const

describe('the tool groups of a key', () => {
    it('classes every tool of the account server, and nothing else', () => {
        expect(ACCOUNT_TOOL_NAMES.filter(name => !TOOL_ACCESS[name])).toEqual([])
        expect(Object.keys(TOOL_ACCESS).filter(name => !(ACCOUNT_TOOL_NAMES as readonly string[]).includes(name))).toEqual([])
    })

    it('gives a read only key nothing that changes, deletes, runs or messages', () => {
        const changes = /^(create_|update_|upsert_|delete_|detach_|attach_|add_|archive_|restore_|rename_|share_|revoke_|rotate_|run_|test_|send_message|cancel_run|answer_card|write_|upload_|publish_|unpublish_|install_|submit_|withdraw_|capture_|remove_|set_|db_execute|space_db_execute)/
        expect(scopedToolDefs(READ_ONLY, ACCOUNT_TOOL_DEFS).filter(tool => changes.test(tool.name)).map(tool => tool.name)).toEqual([])
        expect(scopedToolDefs(READ_ONLY, ACCOUNT_TOOL_DEFS).map(tool => tool.name)).toEqual(expect.arrayContaining(['list_agents', 'get_agent', 'read_conversation', 'recall_memories', 'db_query', 'space_db_query', 'list_vault']))
    })

    it('leaves an account key every tool', () => {
        expect(scopedToolDefs(FULL, ACCOUNT_TOOL_DEFS)).toHaveLength(ACCOUNT_TOOL_DEFS.length)
    })

    it('opens a custom group at none, read or write', () => {
        const key = custom({ databases: 'write', coworkers: 'read' })
        expect(keyAllows(key, 'db_execute')).toBe(true)
        expect(keyAllows(key, 'db_query')).toBe(true)
        expect(keyAllows(key, 'list_agents')).toBe(true)
        expect(keyAllows(key, 'delete_agent')).toBe(false)
        expect(keyAllows(key, 'list_vault')).toBe(false)
        expect(keyAllows(key, 'an_unknown_tool')).toBe(false)
    })

    it('says why a call is refused, in words the calling model can act on', () => {
        expect(scopeRefusal(READ_ONLY, 'list_agents')).toBeNull()
        expect(scopeRefusal(READ_ONLY, 'space_db_execute')).toBe('This key is read only: "space_db_execute" makes a change. Ask an admin for a key with Write on Databases.')
        expect(scopeRefusal(custom({ coworkers: 'read' }), 'delete_agent')).toBe('This key can only read Coworkers: "delete_agent" makes a change. Ask an admin for a key with Write on Coworkers.')
        expect(scopeRefusal(custom({}), 'list_vault')).toBe('This key has no access to Vault and apps, so "list_vault" is refused.')
    })

    it('reads stored levels strictly, a missing group being none', () => {
        expect(parseToolAccess({ databases: 'write' })).toEqual({ ...NOTHING, databases: 'write' })
        expect(parseToolAccess({ databases: 'admin' })).toBeNull()
        expect(parseToolAccess({ billing: 'read' })).toBeNull()
        expect(parseToolAccess(null)).toBeNull()
        expect(parseToolAccess(['read'])).toBeNull()
    })

    it('drops trigger URLs for a key that may not change automations', () => {
        const out = { triggers: [{ slug: 'inbound', url: 'https://rerun.test/hook/secret' }] }
        expect(withoutCredentialUrls(READ_ONLY, 'list_triggers', out)).toEqual({ triggers: [{ slug: 'inbound', url: null }] })
        expect(withoutCredentialUrls(custom({ automations: 'write' }), 'list_triggers', out)).toBe(out)
        expect(withoutCredentialUrls(FULL, 'list_triggers', out)).toBe(out)
    })

    it('drops share link URLs for a key that may not change coworkers', () => {
        const out = { shares: [{ shareId: 'share-1', url: 'https://rerun.test/s/secret', include: { memories: true, database: true, files: false } }], activeCount: 1 }
        const stripped = { shares: [{ shareId: 'share-1', url: null, include: { memories: true, database: true, files: false } }], activeCount: 1 }
        expect(withoutCredentialUrls(READ_ONLY, 'list_agent_shares', out)).toEqual(stripped)
        expect(withoutCredentialUrls(custom({ coworkers: 'read' }), 'list_agent_shares', out)).toEqual(stripped)
        expect(withoutCredentialUrls(custom({ coworkers: 'write' }), 'list_agent_shares', out)).toBe(out)
        expect(withoutCredentialUrls(FULL, 'list_agent_shares', out)).toBe(out)
    })
})
