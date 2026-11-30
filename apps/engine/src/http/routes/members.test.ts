import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-member-routes-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_HUB_BASE_URL = ''

const { describe, expect, it, beforeAll } = await import('vitest')
const { MEMBER_INSTRUCTIONS_MAX } = await import('@rerun/contracts')
const { createServer } = await import('../server.js')
const { migrate } = await import('../../db/migrate.js')
const { listMembers } = await import('../../db/repos/members.js')

const app = createServer()

function send(method: string, path: string, body?: unknown) {
    return app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
}

beforeAll(async () => {
    await migrate()
})

describe('/members/:id/instructions', () => {
    it('answers null for a member who never set any', async () => {
        const res = await send('GET', '/members/u-new/instructions')
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ instructions: null })
    })

    it('saves them tidied and reads them back, without counting the member among the people who wrote', async () => {
        const put = await send('PUT', '/members/u-ana/instructions', { instructions: '  Never call me by my first name.\r\n' })
        expect(put.status).toBe(200)
        expect(await put.json()).toEqual({ instructions: 'Never call me by my first name.' })
        expect(await (await send('GET', '/members/u-ana/instructions')).json()).toEqual({ instructions: 'Never call me by my first name.' })
        expect((await listMembers()).map(member => member.id)).not.toContain('u-ana')
    })

    it('clears them with an empty text', async () => {
        await send('PUT', '/members/u-bo/instructions', { instructions: 'Formal, please.' })
        await send('PUT', '/members/u-bo/instructions', { instructions: '   ' })
        expect(await (await send('GET', '/members/u-bo/instructions')).json()).toEqual({ instructions: null })
    })

    it('refuses a text over the limit or that is not a text', async () => {
        expect((await send('PUT', '/members/u-cy/instructions', { instructions: 'x'.repeat(MEMBER_INSTRUCTIONS_MAX + 1) })).status).toBe(400)
        expect((await send('PUT', '/members/u-cy/instructions', { instructions: 42 })).status).toBe(400)
        expect(await (await send('GET', '/members/u-cy/instructions')).json()).toEqual({ instructions: null })
    })

    it('refuses a member id over 64 characters', async () => {
        expect((await send('GET', `/members/${'x'.repeat(65)}/instructions`)).status).toBe(400)
    })
})
