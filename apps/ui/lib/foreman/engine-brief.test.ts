import { FOREMAN_LEGACY_MAX_TOOLS, foremanBriefSchema } from '@rerun/contracts'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('server-only', () => ({}))

import { accountToolNameOf, foremanCheckinBrief, foremanEngineBrief, FOREMAN_ENGINE_HUB_TOOL_NAMES, FOREMAN_ON_DEMAND_GROUPS } from './engine-brief'
import { FOREMAN_VAULT_TOOL_NAMES } from './tool-defs'
import type { ForemanState } from './phase'

const state = {
    phase: 'companion',
    answers: {},
    foreman: {},
    onboardingCompletedAt: null,
    firstName: 'Ada',
    language: 'fr',
    entitled: true,
    trialSpent: false,
    trialNeedsCard: true,
    client: 'web',
    workspaceName: 'Acme',
    workspacePlan: 'pro',
    userEmail: 'ada@acme.test',
    spaces: [],
    agents: [],
} as unknown as ForemanState

describe('foremanEngineBrief', () => {
    const brief = foremanEngineBrief(state)

    it('is a brief the engine accepts', () => {
        expect(() => foremanBriefSchema.parse(brief)).not.toThrow()
        expect(() => foremanBriefSchema.parse(foremanEngineBrief(state, { vault: true }))).not.toThrow()
    })

    describe('the tools on demand', () => {
        const withVault = foremanEngineBrief(state, { vault: true })
        const onDemand = (withVault.toolsOnDemand ?? []).flatMap(group => group.tools)

        it('names whole groups of hub tools the brief carries, never a board gesture', () => {
            expect(withVault.toolsOnDemand?.map(group => group.name)).toEqual(['coworker_schedules', 'coworker_triggers', 'coworker_apps', 'shares', 'vault'])
            const kinds = new Map(withVault.tools.map(tool => [tool.name, tool.kind]))
            for (const name of onDemand) expect(kinds.get(name), name).toBe('hub')
            expect(new Set(onDemand).size).toBe(onDemand.length)
            for (const group of FOREMAN_ON_DEMAND_GROUPS) expect(withVault.toolsOnDemand?.find(sent => sent.name === group.name)?.tools, group.name).toEqual(group.tools)
        })

        it('keeps in the list what most conversations use', () => {
            const sent = withVault.tools.map(tool => tool.name).filter(name => !onDemand.includes(name))
            expect(sent).toEqual(expect.arrayContaining(['list_agents', 'create_agent', 'update_agent', 'send_message', 'list_runs', 'list_skills', 'coworker_db_query', 'create_boxes', 'search_docs', 'install_template', 'answer_card', 'open_vault', 'focus_agent']))
        })

        // With the engine's own families on demand, the list a Chief of Staff is sent stays under the
        // 128 tools a chat completions provider takes (RER-616).
        it('leaves fewer than fifty of its tools in the list', () => {
            expect(withVault.tools.length - onDemand.length).toBeLessThan(50)
        })

        it('has no vault group for a box without the Vault, and none in a check-in', () => {
            expect(brief.toolsOnDemand?.map(group => group.name)).toEqual(['coworker_schedules', 'coworker_triggers', 'coworker_apps', 'shares'])
            expect(foremanCheckinBrief(state, 'pulse', { vault: true }).toolsOnDemand).toBeUndefined()
        })
    })

    // A box that has not been updated refuses every message past 64 tools.
    it('stays within what a box without the Vault tools accepts', () => {
        expect(brief.tools.length).toBeLessThanOrEqual(FOREMAN_LEGACY_MAX_TOOLS)
    })

    it('hands the Vault tools and their rules only to a box that takes them', () => {
        const names = brief.tools.map(tool => tool.name)
        for (const name of [...FOREMAN_VAULT_TOOL_NAMES, 'add_vault_entry', 'open_vault']) expect(names).not.toContain(name)
        expect(brief.instructions).not.toContain('list_vault')

        const withVault = foremanEngineBrief(state, { vault: true })
        const kinds = Object.fromEntries(withVault.tools.map(tool => [tool.name, tool.kind]))
        for (const name of FOREMAN_VAULT_TOOL_NAMES) expect(kinds[name]).toBe('hub')
        expect(withVault.instructions).toContain('list_vault')
        expect(kinds.add_vault_entry).toBe('hub')
        expect(kinds.open_vault).toBe('intent')
        expect(kinds).not.toHaveProperty('request_secret')
        expect(withVault.tools.find(tool => tool.name === 'list_vault')?.description).toContain('add_vault_entry')
        expect(withVault.tools.find(tool => tool.name === 'list_vault')?.description).not.toContain('never here')
        for (const name of FOREMAN_VAULT_TOOL_NAMES) expect(FOREMAN_ENGINE_HUB_TOOL_NAMES.has(name)).toBe(true)
    })

    it('keeps a key off the phone, which cannot draw the Vault form', () => {
        expect(foremanEngineBrief({ ...state, client: 'ios' } as ForemanState, { vault: true }).instructions).toContain('mobile app, which cannot show a form')
        expect(foremanEngineBrief(state, { vault: true }).instructions).not.toContain('mobile app, which cannot show a form')
    })

    it('leaves open_vault off the phone, which cannot open the Vault', () => {
        const names = (client: string) => foremanEngineBrief({ ...state, client } as ForemanState, { vault: true }).tools.map(tool => tool.name)
        expect(names('ios')).not.toContain('open_vault')
        expect(names('ios')).toContain('add_vault_entry')
        expect(names('web')).toContain('open_vault')
    })

    it('reads the Vault in a check-in, and changes nothing in it', () => {
        const names = foremanCheckinBrief(state, 'pulse', { vault: true }).tools.map(tool => tool.name)
        expect(names).toContain('list_vault')
        for (const name of FOREMAN_VAULT_TOOL_NAMES.filter(name => name !== 'list_vault')) expect(names).not.toContain(name)
    })

    it('runs the workspace tools on the hub and the board gestures in the browser', () => {
        const kinds = Object.fromEntries(brief.tools.map(tool => [tool.name, tool.kind]))
        expect(kinds.create_agent).toBe('hub')
        expect(kinds.create_boxes).toBe('hub')
        expect(kinds.search_docs).toBe('hub')
        expect(kinds.focus_agent).toBe('intent')
        expect(kinds.recenter_board).toBe('intent')
    })

    // The engine can neither draw them nor read the browser's answer back. Delegation is the
    // engine's own builtin, not the hub's.
    it('leaves out the widgets, attachments, delegation and moves', () => {
        const names = brief.tools.map(tool => tool.name)
        for (const name of ['show_plan', 'ask_choice', 'open_checkout', 'show_templates', 'read_attachment', 'delegate_tasks', 'move_agent']) expect(names).not.toContain(name)
    })

    it('gives the orchestrator the library, the setup handoff, triggers, SQL and shares', () => {
        const kinds = Object.fromEntries(brief.tools.map(tool => [tool.name, tool.kind]))
        for (const name of ['list_templates', 'install_template', 'install_shared_agent', 'start_agent_setup', 'analyze_website', 'upsert_trigger', 'test_trigger', 'coworker_db_query', 'space_db_query', 'create_agent_share', 'read_skill_file', 'list_connectors']) expect(kinds[name]).toBe('hub')
        expect(kinds.open_template_card).toBe('intent')
    })

    // The brain is written by the engine's own builtins; the browser only shows the page.
    it('opens the brain in the browser', () => {
        const kinds = Object.fromEntries(brief.tools.map(tool => [tool.name, tool.kind]))
        expect(kinds.open_brain_page).toBe('intent')
        expect(brief.instructions).toContain('open_brain_page')
    })

    // They write the onboarding answers of the person going through it, not the workspace.
    it('never hands it the onboarding writes', () => {
        for (const name of ['save_profile', 'save_needs', 'finish_onboarding']) expect(FOREMAN_ENGINE_HUB_TOOL_NAMES.has(name)).toBe(false)
    })

    // The library list, not the template-authoring one the account MCP server carries under the
    // same name.
    it('lists the library templates', () => {
        const listTemplates = brief.tools.find(tool => tool.name === 'list_templates')
        expect(listTemplates?.description).toContain('Rerun library')
        expect(brief.tools.filter(tool => tool.name === 'list_templates')).toHaveLength(1)
    })

    // Two invitations at once would both find the last free seat.
    it('never lets two creations overlap', () => {
        const serial = brief.tools.filter(tool => tool.serial).map(tool => tool.name)
        expect(serial.sort()).toEqual(['create_agent', 'create_boxes', 'install_shared_agent', 'install_template', 'invite_members'])
    })

    // The engine drops a tool whose schema it cannot turn into zod, silently.
    it('declares only schemas the engine can convert', () => {
        for (const tool of brief.tools) expect(() => z.fromJSONSchema(tool.inputSchema as never), tool.name).not.toThrow()
    })

    it('has no two tools with the same name', () => {
        const names = brief.tools.map(tool => tool.name)
        expect(new Set(names).size).toBe(names.length)
    })

    // The foreman's own database answers to the engine's db_query and db_execute: a hub tool under the
    // same name would be replaced by it on the box.
    it('names the tools that reach a coworker database apart from its own', () => {
        const names = brief.tools.map(tool => tool.name)
        for (const engineName of ['db_query', 'db_execute', 'db_schema']) expect(names).not.toContain(engineName)
        expect(names).toEqual(expect.arrayContaining(['coworker_db_query', 'coworker_db_execute']))
        expect(brief.tools.find(tool => tool.name === 'coworker_db_query')?.description).toContain('coworker_db_execute')
        expect(accountToolNameOf('coworker_db_execute')).toBe('db_execute')
        expect(accountToolNameOf('space_db_query')).toBe('space_db_query')
    })

    it('hands every hub tool it declares to the hub allowlist', () => {
        for (const tool of brief.tools.filter(t => t.kind === 'hub')) expect(FOREMAN_ENGINE_HUB_TOOL_NAMES.has(tool.name)).toBe(true)
    })

    // A workspace keeps its machine, and its foreman, for a while after its plan lapses.
    it('tells it when the workspace has no plan, and only then', () => {
        expect(brief.instructions).not.toContain('no active plan')
        expect(foremanEngineBrief({ ...state, entitled: false }).instructions).toContain('no active plan')
    })

    // RER-463: the turns after the greeting are card answers the app frames in English, so the app
    // language is said on each turn the app opens until a language is settled, never beside their words.
    it('tells the app language on the turns the app opens until a language is settled', () => {
        const shown = foremanEngineBrief({ ...state, language: 'French' }).instructions
        expect(shown).toContain('write in French, the language the app is shown to them in')
        expect(shown).toContain('that frame never tells their language')
        expect(foremanEngineBrief({ ...state, language: 'French' }, { typed: true }).instructions).not.toContain('the language the app is shown to them in')
        const settled = foremanEngineBrief({ ...state, language: 'French', foreman: { language: 'Spanish' } }).instructions
        expect(settled).toContain('writing in Spanish')
        expect(settled).not.toContain('the language the app is shown to them in')
    })

    it('tells it to ask with ask_user and to get an approval before deleting', () => {
        expect(brief.instructions).toContain('ask_user')
        expect(brief.instructions).toContain('request_approval')
        expect(brief.instructions).not.toContain('ask_choice')
        expect(brief.instructions).not.toContain('read_attachment')
        expect(brief.instructions).toContain('Workspace: Acme')
        expect(brief.instructions).toContain('agent_files_')
        expect(brief.instructions).toContain('search_docs')
    })
})
