import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { AGENT_FOCUS_TABS, AGENT_TAB_LABELS, resolveTab } from '@/lib/board/types'
import { SETTINGS_PANELS, SETTINGS_PANEL_LABELS } from '@/lib/settings/panels'
import { WrenchIcon } from '@/lib/icons'
import { toolIconOf } from '@/lib/tool-meta'
import { ACCOUNT_TOOL_NAMES } from '@/lib/mcp/account-tools'
import { FOREMAN_BOX_TOOL_DEFS, FOREMAN_ONBOARDING_TOOL_DEFS, FOREMAN_CLIENT_TOOL_DEFS, FOREMAN_CLIENT_TOOL_NAMES, FOREMAN_MCP_TOOL_NAMES, FOREMAN_VAULT_TOOL_NAMES } from './tool-defs'

// The belts are assembled from places that know nothing about each other: names borrowed from the
// MCP server, Box tools dispatched onto server actions, and tools the browser resolves. A name that
// drifts in any of them fails silently at runtime, as a tool the model calls and nobody answers, so
// the seams are checked here.

const boxHandlerNames = [...readFileSync(path.resolve(import.meta.dirname, 'box-tools.ts'), 'utf8').matchAll(/case '([a-z_]+)':/g)].map(match => match[1])

const onboardingHandlerSource = readFileSync(path.resolve(import.meta.dirname, 'onboarding-tools.ts'), 'utf8')

const clientHandlerSource = readFileSync(path.resolve(import.meta.dirname, '../../components/foreman/foremanClientTools.ts'), 'utf8')

describe('foreman tool defs', () => {
    it('only borrows names the MCP server really serves', () => {
        expect([...FOREMAN_MCP_TOOL_NAMES, ...FOREMAN_VAULT_TOOL_NAMES].filter(name => !ACCOUNT_TOOL_NAMES.includes(name))).toEqual([])
    })

    // The engine belt shows them in the chat like any other tool: none falls back on the wrench.
    it('draws every Vault tool with an icon of its own', () => {
        expect(FOREMAN_VAULT_TOOL_NAMES.filter(name => toolIconOf(name) === WrenchIcon)).toEqual([])
    })

    it('has a handler for every Box tool', () => {
        expect(FOREMAN_BOX_TOOL_DEFS.map(def => def.name).filter(name => !boxHandlerNames.includes(name))).toEqual([])
    })

    it('has a handler for every onboarding tool', () => {
        expect(FOREMAN_ONBOARDING_TOOL_DEFS.map(def => def.name).filter(name => !onboardingHandlerSource.includes(`case '${name}':`))).toEqual([])
    })

    it('has a browser handler for every client tool', () => {
        expect(FOREMAN_CLIENT_TOOL_NAMES.filter(name => !clientHandlerSource.includes(`case '${name}':`))).toEqual([])
    })

    it('lets focus_agent reach every tab of the agent panel, and says what each one shows', () => {
        const focusAgent = FOREMAN_CLIENT_TOOL_DEFS.find(def => def.name === 'focus_agent')!
        expect(focusAgent.inputSchema.properties.tab.enum).toEqual([...AGENT_FOCUS_TABS])
        expect(AGENT_FOCUS_TABS.filter(tab => !focusAgent.description.includes(`\`${tab}\` ("${AGENT_TAB_LABELS[tab]}"`))).toEqual([])
    })

    // Without it the chat tab opens on a blank composer while the run the foreman just started
    // plays in a conversation the user never sees.
    it('lets focus_agent name the conversation to land on', () => {
        const focusAgent = FOREMAN_CLIENT_TOOL_DEFS.find(def => def.name === 'focus_agent')!
        expect(focusAgent.inputSchema.properties.conversationId).toBeDefined()
        expect(focusAgent.inputSchema.required).toEqual(['agentId', 'tab'])
    })

    // The row is what replaced the panel the assistant used to open on its own: it has to carry
    // everything focus_agent did, or the chat it leads to is an empty one.
    it('lets a show_agents row lead to a tab and to a running conversation', () => {
        const showAgents = FOREMAN_CLIENT_TOOL_DEFS.find(def => def.name === 'show_agents')!
        const row = showAgents.inputSchema.properties.agents.items
        expect(row.properties.tab.enum).toEqual([...AGENT_FOCUS_TABS])
        expect(row.properties.conversationId).toBeDefined()
        expect(row.properties.runId).toBeDefined()
        expect(row.required).toEqual(['agentId'])
    })

    it('lets open_settings reach every account panel, under the name the user reads', () => {
        const openSettings = FOREMAN_CLIENT_TOOL_DEFS.find(def => def.name === 'open_settings')!
        expect(openSettings.inputSchema.properties.panel.enum).toEqual([...SETTINGS_PANELS])
        expect(SETTINGS_PANELS.filter(panel => !openSettings.description.includes(`\`${panel}\` ("${SETTINGS_PANEL_LABELS[panel]}"`))).toEqual([])
    })

})

describe('resolveTab', () => {
    it('takes the id or the label, whatever the case', () => {
        expect(resolveTab('files', AGENT_TAB_LABELS)).toBe('files')
        expect(resolveTab('Files', AGENT_TAB_LABELS)).toBe('files')
        expect(resolveTab('apps', AGENT_TAB_LABELS)).toBe('services')
        expect(resolveTab(' Routines ', AGENT_TAB_LABELS)).toBe('scheduled')
        expect(resolveTab('knowledge', AGENT_TAB_LABELS)).toBe('memories')
        expect(resolveTab('AI providers', SETTINGS_PANEL_LABELS)).toBe('ai_providers')
    })

    it('answers null for a tab that does not exist', () => {
        expect(resolveTab('overview', SETTINGS_PANEL_LABELS)).toBeNull()
    })
})
