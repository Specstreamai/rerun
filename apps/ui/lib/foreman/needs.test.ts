import { describe, expect, it } from 'vitest'

import { describeNeed, readNeeds } from './needs'

describe('readNeeds', () => {
    it('keeps a job with its pain and how they cope today', () => {
        expect(readNeeds([{ job: ' Finding users ', pain: "Don't know where they hang out", today: 'Not at all' }])).toEqual([{ job: 'Finding users', pain: "Don't know where they hang out", today: 'Not at all' }])
    })

    it('drops an entry missing its job or its pain rather than writing it half empty', () => {
        expect(readNeeds([{ job: 'Finding users' }, { pain: 'No time' }, { job: 'Content', pain: ' ' }, null, 'Finding users'])).toEqual([])
    })

    it('answers on what the argument really is', () => {
        expect(readNeeds(undefined)).toEqual([])
        expect(readNeeds({ job: 'Finding users', pain: 'No time' })).toEqual([])
    })
})

describe('describeNeed', () => {
    it('reads as one line, with today only when they said it', () => {
        expect(describeNeed({ job: 'Finding users', pain: 'No time for outreach', today: 'By hand' })).toBe('Finding users: No time for outreach (today: By hand)')
        expect(describeNeed({ job: 'Finding users', pain: 'No time for outreach' })).toBe('Finding users: No time for outreach')
    })
})
