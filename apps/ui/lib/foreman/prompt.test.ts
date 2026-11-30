import { describe, expect, it, vi } from 'vitest'

import { BILLING_ENABLED } from '@rerun/cloud/billing'

vi.mock('server-only', () => ({}))

const { MOBILE_APP_BLOCK, firstCoworkersOffer, foremanEngineInstructions, foremanSystemPrompt } = await import('./prompt')
import type { ForemanPlan, ForemanState } from './phase'

const ASKED = 'Je cherche un worker capable de trouver des décisionnaires capables de me recruter en alternance'

const HIRING_LEADS = { kind: 'agent' as const, name: 'Hiring Leads', role: 'Finds potential apprenticeship hiring managers and delivers leads for review', need: ASKED, asked: ASKED, box: 'Sales' }

const PLAN: ForemanPlan = { title: 'Your first coworker for finding an apprenticeship', boxes: [{ name: 'Sales' }], items: [HIRING_LEADS] }

function stateWith(patch: Partial<ForemanState>): ForemanState {
    return {
        phase: 'companion',
        intent: null,
        answers: {},
        foreman: { profileAt: 'then', useCases: ['Trouver de nouveaux clients'], needs: [{ job: 'Trouver de nouveaux clients', pain: 'Je ne sais pas où trouver les décideurs' }] },
        onboardingCompletedAt: 'then',
        firstName: 'Nico',
        language: 'fr',
        entitled: true,
        trialSpent: false,
        trialNeedsCard: true,
        client: 'web',
        workspaceName: "Nico's workspace",
        workspacePlan: 'base',
        userEmail: null,
        spaces: [],
        agents: [],
        ...patch,
    }
}

describe('foremanEngineInstructions', () => {
    it('knows that only a coworker on a ChatGPT connection can generate an image, and says who to hand it to', () => {
        const prompt = foremanEngineInstructions(stateWith({}))
        expect(prompt).toContain('runs on a ChatGPT connection (provider codex) generates and edits images')
        expect(prompt).toContain('hand it the request with send_message')
        expect(prompt).toContain('Never tell the user that the ChatGPT plan only covers text')
    })

    it('carries the coworker they agreed on and their correction, over what the interview heard first', () => {
        const instructions = foremanEngineInstructions(stateWith({ foreman: { ...stateWith({}).foreman, plan: PLAN } }))
        expect(instructions).toContain('The first coworker they agreed on during onboarding: Hiring Leads, Finds potential apprenticeship hiring managers and delivers leads for review.')
        expect(instructions).toContain(`What they asked for when they changed it, in their own words: "${ASKED}"`)
        expect(instructions).toContain('Where this and what you know above disagree, this wins')
    })

    it('cuts a long correction short, since it is read on every turn', () => {
        const long = 'a'.repeat(2000)
        const instructions = foremanEngineInstructions(stateWith({ foreman: { plan: { ...PLAN, items: [{ ...HIRING_LEADS, asked: long }] } } }))
        expect(instructions).toContain(`"${'a'.repeat(600)}…"`)
        expect(instructions).not.toContain('a'.repeat(601))
    })

    it('names the coworker alone when the card came back confirmed as it was drawn', () => {
        const instructions = foremanEngineInstructions(stateWith({ foreman: { plan: { ...PLAN, items: [{ kind: 'agent', name: 'Closer', role: 'Answers demo requests' }] } } }))
        expect(instructions).toContain('The first coworker they agreed on during onboarding: Closer, Answers demo requests.')
        expect(instructions).not.toContain('when they changed it')
    })

    it('says nothing of a plan for a workspace that never had one, or whose plan was a template', () => {
        expect(foremanEngineInstructions(stateWith({}))).not.toContain('agreed on during onboarding')
        expect(foremanEngineInstructions(stateWith({ foreman: { plan: { title: 'Team', items: [{ kind: 'template', slug: 'buyer-signals' }] } } }))).not.toContain('agreed on during onboarding')
    })
})

describe('foremanEngineInstructions on the turn the welcome page leaves owed', () => {
    const welcomed = stateWith({ foreman: {}, answers: { company_name: 'Acme', company_url: 'https://acme.com', industry: 'saas', position: 'Founder / CEO' } })

    it('has the Chief of Staff speak first, about them, offering the starter pack of their line of work', () => {
        const instructions = foremanEngineInstructions(welcomed, { greeting: true })
        expect(instructions).toContain('[[foreman:start]]')
        expect(instructions).toContain('as Nico, unless their own instructions to you say otherwise')
        expect(instructions).toContain('template sales-development-rep')
        expect(instructions).toContain('Company: Acme - https://acme.com')
        expect(instructions).toContain('ask_user')
    })

    describe('and nobody asked for their website yet', () => {
        const arrived = stateWith({ foreman: {}, answers: { industry: 'saas' } })
        const asked = (answers: ForemanState['answers']) => stateWith({ foreman: {}, answers: { ...answers, onboarding: { ...answers.onboarding, greetPending: false } } })

        it('asks for it first, and offers no coworker before the answer', () => {
            const instructions = foremanEngineInstructions(arrived, { greeting: true })
            expect(instructions).toContain('the address of their company website')
            expect(instructions).not.toContain('template sales-development-rep')
        })

        it('keeps knowing what the answer is for on the turn it comes back on', () => {
            expect(foremanEngineInstructions(asked({ industry: 'saas' }))).toContain('call save_company_website')
        })

        it('lets go of it once it has one, they have none, or a coworker is at work', () => {
            expect(foremanEngineInstructions(asked({ company_url: 'https://acme.com' }))).not.toContain('save_company_website')
            expect(foremanEngineInstructions(asked({ onboarding: { siteSkipped: true } }))).not.toContain('save_company_website')
            expect(foremanEngineInstructions({ ...asked({}), agents: [{ id: 'a' }] as unknown as ForemanState['agents'] })).not.toContain('the first thing you asked them')
        })

        it('never asks someone here for themselves, and offers what suits them', () => {
            const instructions = foremanEngineInstructions(stateWith({ foreman: {}, answers: { industry: 'productivity', onboarding: { sector: 'student' } } }), { greeting: true })
            expect(instructions).not.toContain('company website')
            expect(instructions).toContain('Keep my coursework on track')
            expect(instructions).toContain('Line of work: Student, no company')
            expect(instructions).not.toContain('Industry: productivity')
            expect(instructions).not.toContain('what you understood of their company')
        })

        it('never asks whoever was asked by the app, nor a member', () => {
            expect(foremanEngineInstructions(stateWith({ foreman: {}, answers: { industry: 'saas', onboarding: { siteSkipped: true } } }), { greeting: true })).toContain('template sales-development-rep')
            expect(foremanEngineInstructions({ ...asked({}), isMember: true })).not.toContain('save_company_website')
        })
    })

    it('writes in the language the app is shown in on the turns the app opens', () => {
        expect(foremanEngineInstructions({ ...welcomed, foreman: {} }, { greeting: true })).toContain('write in fr, the language the app is shown to them in')
        expect(foremanEngineInstructions({ ...welcomed, foreman: {} })).toContain('write in fr, the language the app is shown to them in')
        expect(foremanEngineInstructions({ ...welcomed, foreman: {}, language: null })).not.toContain('the language the app is shown to them in')
    })

    // RER-463 review: said beside a message they typed in English, the French of the app won one time in two.
    it('never names the app language on a turn they typed themselves', () => {
        const typed = foremanEngineInstructions({ ...welcomed, foreman: {} }, { typed: true })
        expect(typed).toContain('They typed this message themselves: answer in its language')
        expect(typed).not.toContain('write in fr')
        expect(typed).not.toContain('the language the app is shown to them in')
    })

    it('says the card frame tells no language on every turn the app opens, a settled language or not', () => {
        const frame = 'that frame never tells their language'
        expect(foremanEngineInstructions({ ...welcomed, foreman: {} })).toContain(frame)
        expect(foremanEngineInstructions({ ...welcomed, foreman: { language: 'Spanish' } })).toContain(frame)
        expect(foremanEngineInstructions({ ...welcomed, foreman: { language: 'Spanish' } }, { typed: true })).not.toContain(frame)
        expect(foremanEngineInstructions({ ...welcomed, foreman: {} }, { typed: true })).not.toContain(frame)
    })

    // The starter pack's promises are English: copied as they are, the card's options stayed English.
    it('has the starter pack offered in the language of the conversation', () => {
        expect(firstCoworkersOffer({ industry: 'saas' })).toContain('write each option in the language of the conversation')
    })

    it('says nothing of a greeting on every other turn', () => {
        expect(foremanEngineInstructions(welcomed)).not.toContain('[[foreman:start]]')
    })
})

describe('foremanSystemPrompt', () => {
    it('leaves the agreed plan to the engine: on the hub the card is still being decided', () => {
        expect(foremanSystemPrompt(stateWith({ phase: 'trial', entitled: false, foreman: { ...stateWith({}).foreman, plan: PLAN } }))).not.toContain('agreed on during onboarding')
    })
})

describe('foremanSystemPrompt in the app', () => {
    const PRICE = /\$\d|a month|card required|free trial|Start free trial|Talk to the team/i

    it.each(['ios', 'android'] as const)('keeps every price, card and trial out of the plan and trial steps on %s', client => {
        for (const phase of ['plan', 'trial'] as const) {
            for (const trialSpent of [false, true]) {
                const prompt = foremanSystemPrompt(stateWith({ phase, entitled: false, trialSpent, client, foreman: { ...stateWith({}).foreman, plan: PLAN } }))
                expect(prompt).toContain(MOBILE_APP_BLOCK)
                expect(prompt).toContain('They are in the Rerun mobile app.')
                expect(prompt).not.toMatch(PRICE)
            }
        }
    })

    it.each(['ios', 'android'] as const)('leaves the build to the button of the app at the plan step on %s', client => {
        const prompt = foremanSystemPrompt(stateWith({ phase: 'plan', entitled: false, client, onboardingCompletedAt: null }))
        expect(prompt).toContain('the app asks them to start the build')
        expect(prompt).not.toContain('the app puts the free trial in front of them')
    })

    it.skipIf(!BILLING_ENABLED).each(['ios', 'android'] as const)('sends a spent trial to the web on %s, and anything else back to the button', client => {
        expect(foremanSystemPrompt(stateWith({ phase: 'trial', entitled: false, trialSpent: true, client }))).toContain('finish setting it up at rerun.build')
        expect(foremanSystemPrompt(stateWith({ phase: 'trial', entitled: false, trialSpent: false, client }))).toContain('"Build my team" button right under your reply tries again')
    })

    it('says nothing of the mobile app on the web', () => {
        const prompt = foremanSystemPrompt(stateWith({ phase: 'plan', entitled: false, client: 'web', onboardingCompletedAt: null }))
        expect(prompt).not.toContain(MOBILE_APP_BLOCK)
        expect(prompt).toContain('the app puts the free trial in front of them')
    })

    it.skipIf(!BILLING_ENABLED)('still quotes the price on the web', () => {
        expect(foremanSystemPrompt(stateWith({ phase: 'trial', entitled: false, client: 'web' }))).toMatch(/\$29 a month/)
        expect(foremanSystemPrompt(stateWith({ phase: 'trial', entitled: false, client: 'web' }))).not.toContain('mobile app')
    })
})

describe('foremanEngineInstructions and its name', () => {
    it('stays the Chief of Staff and offers an admin, once, to give it a name, until it has one', () => {
        const text = foremanEngineInstructions(stateWith({}))
        expect(text).toContain('You are called the Chief of Staff and have no other name yet')
        expect(text).toMatch(/call set_name/)
        expect(text).toMatch(/never ask twice/)
    })

    it('introduces itself under the name it was given, and stops asking for one', () => {
        const text = foremanEngineInstructions(stateWith({ foreman: { profileAt: 'then', name: 'Max' } }))
        expect(text).toContain('You are called Max, the name the user gave you')
        expect(text).not.toMatch(/call set_name/)
    })

    it('never asks a member for a name they could not give it', () => {
        expect(foremanEngineInstructions(stateWith({ isMember: true }))).not.toMatch(/call set_name/)
    })
})

describe('foremanEngineInstructions and the getting-started checklist', () => {
    it('leads an admin to the next step of a checklist still under way', () => {
        const text = foremanEngineInstructions(stateWith({ gettingStarted: { phone: null, first_agent: true, ai_provider: false, invite: false, schedule: false, payment_method: false } }))
        expect(text).toContain('The next step: plug in their own AI subscription')
    })

    it('says nothing of a checklist it was not handed', () => {
        expect(foremanEngineInstructions(stateWith({}))).not.toContain('getting started')
    })
})
