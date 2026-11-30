import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-members-'))

const { describe, expect, it } = await import('vitest')
const { listMembers, readMemberInstructions, saveMemberInstructions, touchMember } = await import('./members.js')

describe('touchMember', () => {
    it('records a member the first time they write, with their zone', async () => {
        await touchMember({ id: 'u-ana', name: 'Ana', timezone: 'Europe/Paris' }, '2026-11-19T08:00:00.000Z')
        expect((await listMembers()).find(m => m.id === 'u-ana')).toEqual({ id: 'u-ana', name: 'Ana', timezone: 'Europe/Paris', instructions: null, firstSeenAt: '2026-11-19T08:00:00.000Z', lastSeenAt: '2026-11-19T08:00:00.000Z' })
    })

    it('moves the last visit on and keeps the first one, the name and the zone a later message forgot', async () => {
        await touchMember({ id: 'u-bo', name: 'Bo', timezone: 'America/New_York' }, '2026-11-18T08:00:00.000Z')
        await touchMember({ id: 'u-bo' }, '2026-11-19T09:00:00.000Z')
        expect((await listMembers()).find(m => m.id === 'u-bo')).toEqual({ id: 'u-bo', name: 'Bo', timezone: 'America/New_York', instructions: null, firstSeenAt: '2026-11-18T08:00:00.000Z', lastSeenAt: '2026-11-19T09:00:00.000Z' })
    })

    it('follows a member who moved to another zone', async () => {
        await touchMember({ id: 'u-cy', timezone: 'Europe/Paris' }, '2026-11-18T08:00:00.000Z')
        await touchMember({ id: 'u-cy', timezone: 'Asia/Tokyo' }, '2026-11-19T08:00:00.000Z')
        expect((await listMembers()).find(m => m.id === 'u-cy')?.timezone).toBe('Asia/Tokyo')
    })

    it('never stores a zone Intl does not know, and never moves the last visit back', async () => {
        await touchMember({ id: 'u-di', timezone: 'Europe/Paris' }, '2026-11-19T10:00:00.000Z')
        await touchMember({ id: 'u-di', timezone: 'Mars/Olympus' }, '2026-11-19T08:00:00.000Z')
        expect((await listMembers()).find(m => m.id === 'u-di')).toMatchObject({ timezone: 'Europe/Paris', lastSeenAt: '2026-11-19T10:00:00.000Z' })
    })

    it('lists the member who came by last first', async () => {
        await touchMember({ id: 'u-late' }, '2026-11-30T00:00:00.000Z')
        expect((await listMembers())[0].id).toBe('u-late')
    })
})

describe('member instructions', () => {
    it('keeps the instructions of one member, apart from the others, without touching when they wrote', async () => {
        await touchMember({ id: 'u-ed', name: 'Ed' }, '2026-11-19T08:00:00.000Z')
        await saveMemberInstructions('u-ed', 'Never call me by my first name.')
        expect(await readMemberInstructions('u-ed')).toBe('Never call me by my first name.')
        expect(await readMemberInstructions('u-ana')).toBeNull()
        expect((await listMembers()).find(m => m.id === 'u-ed')).toMatchObject({ name: 'Ed', instructions: 'Never call me by my first name.', firstSeenAt: '2026-11-19T08:00:00.000Z', lastSeenAt: '2026-11-19T08:00:00.000Z' })
    })

    it('replaces them whole, and clears them with null', async () => {
        await saveMemberInstructions('u-fay', 'Write to me formally.')
        await saveMemberInstructions('u-fay', 'Write to me formally. Call me Dr. Fay.')
        expect(await readMemberInstructions('u-fay')).toBe('Write to me formally. Call me Dr. Fay.')
        await saveMemberInstructions('u-fay', null)
        expect(await readMemberInstructions('u-fay')).toBeNull()
    })

    it('does not count a member who saves them before their first message among the people who wrote, then dates them from it', async () => {
        await saveMemberInstructions('u-gus', 'Short answers.')
        expect((await listMembers()).map(m => m.id)).not.toContain('u-gus')
        await touchMember({ id: 'u-gus', name: 'Gus' }, '2026-11-21T08:00:00.000Z')
        expect((await listMembers()).find(m => m.id === 'u-gus')).toMatchObject({ name: 'Gus', instructions: 'Short answers.', firstSeenAt: '2026-11-21T08:00:00.000Z', lastSeenAt: '2026-11-21T08:00:00.000Z' })
    })

    it('keeps them when the member writes again', async () => {
        await saveMemberInstructions('u-hal', 'No emojis.')
        await touchMember({ id: 'u-hal', name: 'Hal' })
        expect(await readMemberInstructions('u-hal')).toBe('No emojis.')
    })
})
