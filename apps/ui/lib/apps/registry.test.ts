import { describe, expect, it } from 'vitest'
import { appDefinition, linkupApp, linkupPlatforms, linkupSlugs } from './registry'
import { APP_SLUGS } from './types'

describe('paid app registry', () => {
    it('lists the Linkup apps and their platforms', () => {
        expect(linkupSlugs()).toEqual(['linkedin', 'whatsapp'])
        expect(linkupPlatforms()).toEqual(['linkedin', 'whatsapp'])
    })

    it('gives every app what the socle needs, whoever provides it', () => {
        for (const slug of APP_SLUGS) {
            const app = appDefinition(slug)
            expect(app.slug).toBe(slug)
            expect(app.addonKey).toMatch(/_slot$/)
            expect(typeof app.deleteProviderAccount).toBe('function')
        }
    })

    it('hands out the Linkup part of a Linkup app only', () => {
        expect(linkupApp('whatsapp').platform).toBe('whatsapp')
        expect(linkupApp('linkedin').webhookEvents.length).toBeGreaterThan(0)
    })
})
