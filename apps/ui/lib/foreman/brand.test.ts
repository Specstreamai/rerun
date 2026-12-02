import { RERUN_BRAND } from '@rerun/contracts'
import { describe, expect, it, vi } from 'vitest'

import type { ForemanState } from './phase'

vi.mock('server-only', () => ({}))

const { foremanEngineInstructions } = await import('./prompt')
const { foremanCheckinBrief, foremanEngineBrief } = await import('./engine-brief')
const { ACCOUNT_TOOL_DEFS } = await import('@/lib/mcp/account-tools')
const { brandTools } = await import('@/lib/brand/text')

const NORDLYS = { ...RERUN_BRAND, organizationId: 'org', name: 'Nordlys', supportEmail: 'help@nordlys.example' }

const STATE = {
    phase: 'companion',
    answers: { company_name: 'Acme', industry: 'ecommerce' },
    foreman: {},
    onboardingCompletedAt: 'then',
    firstName: 'Ada',
    language: 'fr',
    entitled: true,
    trialSpent: false,
    trialNeedsCard: true,
    client: 'web',
    workspaceName: 'Acme',
    workspacePlan: 'organization',
    userEmail: 'ada@acme.test',
    spaces: [],
    agents: [],
} as unknown as ForemanState

function textsUnder(brand: typeof NORDLYS | typeof RERUN_BRAND): Map<string, string> {
    const texts = new Map<string, string>()
    for (const client of ['web', 'ios', 'android'] as const) {
        for (const entitled of [true, false])
            for (const trialSpent of [true, false]) {
                const state = { ...STATE, client, entitled, trialSpent, brand }
                texts.set(`engine ${client} ${entitled}`, foremanEngineInstructions(state, { greeting: true, vault: true }))
            }
    }
    const state = { ...STATE, brand }
    texts.set('brief', JSON.stringify(foremanEngineBrief(state, { vault: true, greeting: true })))
    texts.set('check-in', JSON.stringify(foremanCheckinBrief(state, 'pulse', { vault: true })))
    texts.set('check-in of nobody', JSON.stringify(foremanCheckinBrief({ ...state, language: null }, 'manual')))
    texts.set('account tools', JSON.stringify(brandTools(ACCOUNT_TOOL_DEFS, brand)))
    return texts
}

// What a model may still read of the word: a tool name, the keyless provider's own value, and the
// sentence that tells it to keep those to itself.
const NOTE = /Some technical names you read carry another word[^\n]*/g
const IDENTIFIER = /\brerun_[a-z_]+|\brerun-max\b|\brerun(?= \| )|\bRERUN_[A-Z_]+|\\?["'`]rerun\\?["'`]/g

describe('the Chief of Staff under a brand', () => {
    const texts = textsUnder(NORDLYS)

    it('never names Rerun, its addresses nor its community', () => {
        const leaks = [...texts].flatMap(([where, text]) => [...text.replace(NOTE, '').replace(IDENTIFIER, '').matchAll(/.{0,60}(?:rerun|discord).{0,60}/gi)].map(match => `${where}: ${match[0]}`))
        expect([...new Set(leaks.map(leak => leak.replace(/^[^:]*: /, '')))]).toEqual([])
    })

    it('sends to the support of the organization, never to the Rerun team', () => {
        for (const [where, text] of texts) expect(text, where).not.toMatch(/contact_team|request_feature/)
        expect(texts.get('engine web true')).toContain('help@nordlys.example')
    })

    it('sells nothing: no plan, no bill to open', () => {
        expect(texts.get('engine web true')).toContain('Workspace: Acme. You are')
        expect(texts.get('engine web true')).not.toMatch(/invoices|billing panel/)
        expect(texts.get('engine web false')).not.toMatch(/billing/)
        const settings = foremanEngineBrief({ ...STATE, brand: NORDLYS }).tools.find(tool => tool.name === 'open_settings')
        expect(JSON.stringify(settings)).not.toMatch(/billing|invoice/)
        expect(JSON.stringify(foremanEngineBrief(STATE).tools.find(tool => tool.name === 'open_settings'))).toContain('"billing"')
    })

    it('says exactly what it says to Rerun when it is Rerun', () => {
        expect(foremanEngineBrief({ ...STATE, brand: RERUN_BRAND }, { vault: true })).toEqual(foremanEngineBrief(STATE, { vault: true }))
        const rerun = textsUnder(RERUN_BRAND)
        expect(rerun.get('engine web true')).toContain('You are the Chief of Staff of this Rerun workspace.')
        expect(rerun.get('engine web true')).toContain('docs.rerun.build')
        for (const [where, text] of rerun) expect(text, where).not.toMatch(/Nordlys|Some technical names/)
    })
})
