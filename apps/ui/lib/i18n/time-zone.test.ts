import { describe, expect, it } from 'vitest'

import { currentZoneName, zoneOptions } from './time-zone'

describe('zone options', () => {
    it('lists a zone under its current name and keeps the former one searchable', () => {
        const options = zoneOptions(['Asia/Calcutta', 'Europe/Kiev', 'Europe/Paris'])
        expect(options).toContainEqual({ zone: 'Asia/Kolkata', formerNames: ['Asia/Calcutta'] })
        expect(options).toContainEqual({ zone: 'Europe/Kyiv', formerNames: ['Europe/Kiev'] })
        expect(options).toContainEqual({ zone: 'Europe/Paris', formerNames: [] })
    })

    it('lists a zone once when the browser already knows both names, and always offers UTC', () => {
        const zones = zoneOptions(['Asia/Calcutta', 'Asia/Kolkata']).map(option => option.zone)
        expect(zones).toEqual(['Asia/Kolkata', 'UTC'])
    })

    it('gives only names Intl can read', () => {
        for (const zone of zoneOptions(['Asia/Calcutta', 'Asia/Saigon', 'America/Godthab', 'Pacific/Truk']).map(option => option.zone)) {
            expect(() => new Intl.DateTimeFormat('en', { timeZone: zone })).not.toThrow()
        }
        expect(currentZoneName('Asia/Calcutta')).toBe('Asia/Kolkata')
        expect(currentZoneName('Europe/Paris')).toBe('Europe/Paris')
    })
})
