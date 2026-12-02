import { describe, expect, it } from 'vitest'
import { SLACK_BOT_EVENTS, botDisplayName, coworkerManifest, slackPaths } from './manifest'

const base = { connectionId: '7b1e1c2a-0000-4000-8000-000000000001', name: 'Léa', role: 'Sales assistant: qualifies leads and books calls.', brandName: 'Rerun', hubUrl: 'https://app.rerun.build/' }

describe('coworkerManifest', () => {
    it('points every URL at the connection, so its signing secret verifies them', () => {
        const manifest = coworkerManifest(base)
        expect(manifest.settings.event_subscriptions.request_url).toBe(`https://app.rerun.build/api/webhooks/slack/${base.connectionId}`)
        expect(manifest.settings.interactivity.request_url).toBe(`https://app.rerun.build/api/webhooks/slack/${base.connectionId}/interactions`)
        expect(manifest.oauth_config.redirect_urls).toEqual([slackPaths(base.hubUrl, base.connectionId).oauthRedirect])
        expect(manifest.settings.event_subscriptions.bot_events).toEqual([...SLACK_BOT_EVENTS])
    })

    it('is a bot that people can write to, never a socket or an org-wide app', () => {
        const manifest = coworkerManifest(base)
        expect(manifest.features.bot_user).toEqual({ display_name: 'Lea', always_online: true })
        expect(manifest.display_information.name).toBe('Léa')
        expect(manifest.features.app_home.messages_tab_read_only_enabled).toBe(false)
        expect(manifest.settings).toMatchObject({ socket_mode_enabled: false, org_deploy_enabled: false, token_rotation_enabled: false })
        expect(manifest.oauth_config.scopes.bot).toContain('app_mentions:read')
        expect(manifest.oauth_config.scopes.bot).toContain('chat:write')
    })

    it('holds Slack limits whatever the coworker is called', () => {
        const long = coworkerManifest({ ...base, name: 'A'.repeat(60), role: 'x '.repeat(400) })
        expect(long.display_information.name.length).toBeLessThanOrEqual(35)
        expect(long.display_information.description.length).toBeLessThanOrEqual(140)
        expect(long.display_information.long_description.length).toBeGreaterThanOrEqual(175)
        expect(long.display_information.long_description.length).toBeLessThanOrEqual(4000)
        expect(long.features.bot_user.display_name.length).toBeLessThanOrEqual(80)
    })

    it('writes a description for a coworker without a role, still long enough for Slack', () => {
        const manifest = coworkerManifest({ ...base, name: 'Bo', role: null })
        expect(manifest.display_information.description).toBe('AI coworker of your team, run by Rerun.')
        expect(manifest.display_information.long_description.length).toBeGreaterThanOrEqual(175)
    })

    it('gives the same coworker the same manifest', () => {
        expect(coworkerManifest(base)).toEqual(coworkerManifest(base))
    })

    it('gives the bot a name Slack can turn into a username', () => {
        expect(botDisplayName('Léa')).toBe('Lea')
        expect(botDisplayName('Zoë Ørsted-Çelik')).toBe('Zoe Orsted-Celik')
        expect(botDisplayName('Łukasz Weiß')).toBe('Lukasz Weiss')
        expect(botDisplayName('  Marc   (Ops) ')).toBe('Marc Ops')
        expect(botDisplayName('小明')).toBe('Coworker')
        expect(botDisplayName('🙂')).toBe('Coworker')
    })
})
