import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-member-instructions-tool-'))

const { describe, expect, it } = await import('vitest')
const { MEMBER_INSTRUCTIONS_MAX, ORGANIZATION_AUTHOR_ID } = await import('@rerun/contracts')
const { memberInstructionsTools, SAVE_INSTRUCTIONS_TOOL } = await import('./member-instructions.js')
const { readMemberInstructions } = await import('../../db/repos/members.js')

import type { RunContext } from '../../runtime/context.js'

const foreman = { id: 'foreman', config: { kind: 'foreman' } }
const coworker = { id: 'scout', config: { kind: 'agent' } }

const contextOf = (overrides: Partial<RunContext>) => ({ agent: foreman, author: { id: 'u-ana', name: 'Ana' }, ...overrides }) as RunContext

const call = (ctx: RunContext, instructions: string) => (memberInstructionsTools(ctx)[SAVE_INSTRUCTIONS_TOOL] as any).execute({ instructions }, { toolCallId: 'c', messages: [] })

describe('save_instructions', () => {
    it('saves the instructions of the person who wrote the turn', async () => {
        expect(await call(contextOf({}), ' Never call me by my first name. ')).toEqual({ ok: true, instructions: 'Never call me by my first name.' })
        expect(await readMemberInstructions('u-ana')).toBe('Never call me by my first name.')
    })

    it('refuses a text over the limit and keeps what was there', async () => {
        expect(await call(contextOf({}), 'x'.repeat(MEMBER_INSTRUCTIONS_MAX + 1))).toMatchObject({ ok: false })
        expect(await readMemberInstructions('u-ana')).toBe('Never call me by my first name.')
    })

    it('is only offered to the Chief of Staff, on a turn a person wrote to it themselves, never to the team of an organization', () => {
        expect(Object.keys(memberInstructionsTools(contextOf({})))).toEqual([SAVE_INSTRUCTIONS_TOOL])
        expect(memberInstructionsTools(contextOf({ agent: coworker as RunContext['agent'] }))).toEqual({})
        expect(memberInstructionsTools(contextOf({ author: undefined }))).toEqual({})
        expect(memberInstructionsTools(contextOf({ author: { id: 'u-ana', via: 'foreman' } }))).toEqual({})
        expect(memberInstructionsTools(contextOf({ called: true }))).toEqual({})
        expect(memberInstructionsTools(contextOf({ readOnly: true }))).toEqual({})
        expect(memberInstructionsTools(contextOf({ author: { id: ORGANIZATION_AUTHOR_ID, name: 'Acme' } }))).toEqual({})
    })
})
