import { describe, expect, it } from 'vitest'
import { homeView } from './home'

describe('homeView', () => {
    const base = { name: 'Léa', role: 'Sales assistant: **qualifies** leads.', botUserId: 'U_LEA', brandName: 'Rerun', coworkerUrl: 'https://app.rerun.test/?agent=a1' }

    it('says who the coworker is and how to give it work', () => {
        const view = JSON.stringify(homeView({ ...base, recent: [] }))
        expect(view).toContain('"type":"home"')
        expect(view).toContain('Sales assistant: *qualifies* leads.')
        expect(view).toContain('/invite <@U_LEA>')
        expect(view).toContain('<https://app.rerun.test/?agent=a1|Open in Rerun>')
        expect(view).not.toContain('Latest conversations')
    })

    it('lists its latest conversations of this Slack, five at most', () => {
        const recent = Array.from({ length: 8 }, (_v, i) => ({ title: `Brief ${i}`, updatedAt: '2026-12-02T09:00:00.000Z' }))
        const view = JSON.stringify(homeView({ ...base, role: null, recent }))
        expect(view).toContain('Latest conversations')
        expect(view.match(/Brief \d/g)).toHaveLength(5)
        expect(view).toContain('<!date^1796202000^{date_short_pretty}|2026-12-02>')
    })
})
