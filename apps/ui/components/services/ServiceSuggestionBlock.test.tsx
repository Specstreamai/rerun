import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedService } from './ServiceSuggestionBlock'

vi.mock('@/app/api/_actions/services.actions', () => ({}))
vi.mock('@/app/api/_actions/vault.actions', () => ({}))
vi.mock('@/components/services/service-setup-driver', () => ({ useServiceSetupDriver: () => ({}) }))
vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))

const { ServiceSuggestionCard } = await import('./ServiceSuggestionBlock')

function cloudflare(installStatus: ResolvedService['installStatus'], vaultLabels: string[]): ResolvedService {
    return {
        slug: 'cloudflare',
        reason: 'Read the DNS of both accounts',
        name: 'Cloudflare',
        category: 'dev',
        icon: null,
        authMethods: [{ id: 'default', label: '', kind: 'oauth', recommended: true, inputs: [], requiresSecrets: false }],
        installStatus,
        notFound: false,
        alternatives: [],
        vaultAccounts: vaultLabels.map((label, i) => ({ id: `item-${i}`, slug: 'cloudflare', label })),
        canAttachVault: true,
    }
}

function cardText(service: ResolvedService): string {
    const markup = renderToStaticMarkup(createElement(ServiceSuggestionCard, { agentId: 'argus', services: [service], onDone: () => {} }))
    return markup
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

describe('ServiceSuggestionCard', () => {
    it('offers the Vault accounts the coworker lacks when it already holds one account of the app', () => {
        const text = cardText(cloudflare('active', ['Personal']))

        expect(text).toContain('Cloudflare connected')
        expect(text).toContain('Already in the Vault')
        expect(text).toContain('Use Personal')
    })

    it('shows only the connected line when the Vault holds no other account of the app', () => {
        const text = cardText(cloudflare('active', []))

        expect(text).toContain('Cloudflare connected')
        expect(text).toContain('Reconnect')
        expect(text).not.toContain('Already in the Vault')
    })

    it('offers the Vault accounts next to New account when the coworker has none of the app', () => {
        const text = cardText(cloudflare(null, ['Work', 'Personal']))

        expect(text).toContain('New account')
        expect(text).toContain('Use Work')
        expect(text).toContain('Use Personal')
        expect(text).not.toContain('Cloudflare connected')
    })
})
