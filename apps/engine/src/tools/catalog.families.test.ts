import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-catalog-families-'))
process.env.RERUN_API_KEY = ''

const state = vi.hoisted(() => ({ desktop: true, paidData: true, remote: true }))

vi.mock('../config/env.js', async importOriginal => ({ ...(await importOriginal<typeof import('../config/env.js')>()), desktopEnabled: () => state.desktop, remoteComputersEnabled: () => state.remote }))
vi.mock('../paid-data/price.js', () => ({ paidDataOfferedSoFar: () => state.paidData }))

const { beforeEach, describe, expect, it } = await import('vitest')
const { TOOL_KEYS } = await import('@rerun/contracts')
const { agentToolCatalog, onDemandFamilyNote, toolCatalog } = await import('./catalog.js')
const { agentConfigSchema } = await import('../agents/types.js')
beforeEach(() => {
    state.desktop = true
    state.paidData = true
    state.remote = true
})

describe('toolCatalog', () => {
    it('leaves the linked computers out of the settings on a box that does not take them', () => {
        state.remote = false
        expect(toolCatalog().map(f => f.family)).not.toContain('remoteComputers')
        state.remote = true
        expect(toolCatalog().find(f => f.family === 'remoteComputers')?.tools.map(t => t.name).sort()).toEqual(['remote_computers', 'remote_exec', 'remote_file_list', 'remote_file_read', 'remote_file_write', 'remote_job', 'remote_transfer', 'request_computer_access'])
    })

    it('leaves paid data out of the settings when the hub sells none', () => {
        state.paidData = false
        expect(toolCatalog().map(f => f.family)).not.toContain('paidData')
    })

    // Measured on a month of tool calls (RER-616): fewer than one run in ten uses one of these.
    it('marks on demand the families few runs use, and no other', () => {
        const onDemand = [...TOOL_KEYS, 'self' as const].filter(family => onDemandFamilyNote(family) !== null)
        expect(onDemand.sort()).toEqual(['hub', 'paidData', 'schedule', 'self', 'trigger'])
        expect(onDemandFamilyNote('schedule')).toBe(toolCatalog().find(f => f.family === 'schedule')?.description)
    })

    it('has one family per capability switch plus self', () => {
        expect(toolCatalog().map(f => f.family).sort()).toEqual([...TOOL_KEYS, 'self'].sort())
    })

    // The quick replies are a block of the message the engine reads, not a tool: the family is
    // the switch alone.
    it('builds every family with described tools, the quick replies switch aside', () => {
        for (const family of toolCatalog()) {
            expect(family.description.length, family.family).toBeGreaterThan(0)
            if (family.family === 'quickReplies') expect(family.tools).toEqual([])
            else expect(family.tools.length, family.family).toBeGreaterThan(0)
            for (const tool of family.tools) expect(tool.description.length, tool.name).toBeGreaterThan(0)
        }
    })

    it('keeps every tool description under what the CLI bridges show and the paid data ones under what every provider accepts', () => {
        for (const family of toolCatalog()) {
            const cap = family.family === 'paidData' ? 1024 : 2048
            for (const tool of family.tools) expect(tool.description.length, tool.name).toBeLessThan(cap)
        }
    })

    it('never gives two families the same tool name', () => {
        const names = toolCatalog().flatMap(f => f.tools.map(t => t.name))
        expect(new Set(names).size).toBe(names.length)
    })

    it('lists the skill capture with the skills and the full self family', () => {
        const byFamily = Object.fromEntries(toolCatalog().map(f => [f.family, f.tools.map(t => t.name)]))
        expect(byFamily.skills).toContain('skill_propose')
        expect(byFamily.self).toEqual(['soul_update', 'verbosity_set', 'tool_install', 'mcp_register', 'mcp_login', 'mcp_login_complete', 'mcp_status', 'request_mcp_sign_in'])
        expect(byFamily.hub.every((name: string) => name.startsWith('rerun_hub_'))).toBe(true)
    })

    it('shows neither the computer nor the takeover on a box whose desktop is switched off', () => {
        expect(toolCatalog().find(f => f.family === 'browser')?.tools.map(t => t.name)).toContain('request_takeover')
        state.desktop = false
        expect(toolCatalog().map(f => f.family)).not.toContain('computer')
        expect(toolCatalog().find(f => f.family === 'browser')?.tools.map(t => t.name)).not.toContain('request_takeover')
        expect(agentToolCatalog(agentConfigSchema.parse({ name: 'x' })).map(f => f.family)).not.toContain('computer')
    })
})

describe('agentToolCatalog', () => {
    it('marks each family enabled from the agent config and still lists its tools', () => {
        const config = agentConfigSchema.parse({ name: 'x', tools: { web: false, cards: false }, selfImprovement: { enabled: false } })
        const catalog = agentToolCatalog(config)
        const disabled = catalog.filter(f => !f.enabled).map(f => f.family)
        expect(disabled.sort()).toEqual(['cards', 'self', 'web'])
        expect(catalog.find(f => f.family === 'web')?.tools.map(t => t.name)).toEqual(['web_fetch', 'web_search', 'download'])
    })

    it('enables everything on a default config', () => {
        expect(agentToolCatalog(agentConfigSchema.parse({ name: 'x' })).every(f => f.enabled)).toBe(true)
    })

    it('follows each tool switch one by one', () => {
        for (const key of TOOL_KEYS) {
            const catalog = agentToolCatalog(agentConfigSchema.parse({ name: 'x', tools: { [key]: false } }))
            expect(catalog.filter(f => !f.enabled).map(f => f.family), key).toEqual([key])
        }
    })
})
