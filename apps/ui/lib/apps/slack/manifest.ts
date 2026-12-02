import { site } from '@/lib/site'

// The Slack app of one coworker, as the App Manifest API takes it
// (https://docs.slack.dev/reference/app-manifest). Pure: the same coworker gives the same manifest,
// so a rename updates it in place.

// Slack's limits on the fields a coworker fills.
const NAME_MAX = 35
const DESCRIPTION_MAX = 140
const LONG_DESCRIPTION_MIN = 175
const LONG_DESCRIPTION_MAX = 4000
const DISPLAY_NAME_MAX = 80
// Behind the app's name on its Slack profile, which Slack writes in white.
const BACKGROUND_COLOR = '#2b2d35'

export const SLACK_BOT_SCOPES = [
    'app_mentions:read',
    'chat:write',
    'im:history',
    'im:read',
    'im:write',
    'channels:history',
    'channels:read',
    'groups:history',
    'groups:read',
    'mpim:history',
    'reactions:write',
    'users:read',
    'users:read.email',
    'files:read',
    'files:write',
    'team:read',
] as const

export const SLACK_BOT_EVENTS = ['app_mention', 'message.im', 'message.channels', 'message.groups', 'message.mpim', 'app_home_opened', 'app_uninstalled', 'tokens_revoked'] as const

// Where Slack posts a coworker's events and sends its OAuth answer: the hub as the internet sees it.
export function hubPublicUrl(): string {
    return (process.env.NEXT_PUBLIC_APP_URL ?? site.url).replace(/\/$/, '')
}

export type CoworkerApp = {
    // The connection's id: Slack's URL check names no app, so the URL says whose signing secret
    // verifies it.
    connectionId: string
    name: string
    // What the coworker does, its description in Rerun. Empty for a coworker that has none.
    role: string | null
    brandName: string
    // The hub's public origin, which Slack posts events and clicks to.
    hubUrl: string
}

export function slackPaths(hubUrl: string, connectionId: string) {
    const base = `${hubUrl.replace(/\/$/, '')}/api`
    return {
        events: `${base}/webhooks/slack/${connectionId}`,
        interactions: `${base}/webhooks/slack/${connectionId}/interactions`,
        oauthRedirect: `${base}/apps/slack/oauth/callback`,
    }
}

function clip(text: string, max: number): string {
    const plain = text.replace(/\s+/g, ' ').trim()
    return plain.length <= max ? plain : `${plain.slice(0, max - 1).trimEnd()}…`
}

// Slack derives the bot's username from its display name and refuses one it cannot turn into
// a-z, 0-9, `-`, `_` and `.`: "Léa" is refused as such. The app keeps its real name on its profile;
// the bot's display name is the same name without its accents, or a plain one for a name with no
// Latin letter at all.
// The Latin letters no Unicode decomposition reaches.
const UNDECOMPOSED: Record<string, string> = { ø: 'o', Ø: 'O', ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D', ł: 'l', Ł: 'L', ı: 'i' }

export function botDisplayName(name: string): string {
    const folded = [...name]
        .map(char => UNDECOMPOSED[char] ?? char)
        .join('')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(/[^A-Za-z0-9 ._-]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    return clip(/[A-Za-z0-9]/.test(folded) ? folded : 'Coworker', DISPLAY_NAME_MAX)
}

function longDescription({ name, role, brandName }: CoworkerApp): string {
    const lines = [
        `${name} is an AI coworker of your team, run by ${brandName}.${role ? ` ${clip(role, 600)}` : ''}`,
        `Send ${name} a direct message, or mention @${name} in a channel: ${name} picks the work up and answers in the thread, and asks its questions and approvals with buttons.`,
        `The same conversation is in ${brandName}, where the people who added ${name} to Slack manage it.`,
    ]
    const text = lines.join('\n\n')
    return text.length >= LONG_DESCRIPTION_MIN ? text.slice(0, LONG_DESCRIPTION_MAX) : `${text}\n\nEveryone in this Slack can talk to ${name}.`
}

export function coworkerManifest(app: CoworkerApp) {
    const paths = slackPaths(app.hubUrl, app.connectionId)
    const name = clip(app.name, NAME_MAX)
    return {
        _metadata: { major_version: 1, minor_version: 1 },
        display_information: {
            name,
            description: clip(app.role ? app.role : `AI coworker of your team, run by ${app.brandName}.`, DESCRIPTION_MAX),
            long_description: longDescription(app),
            background_color: BACKGROUND_COLOR,
        },
        features: {
            bot_user: { display_name: botDisplayName(app.name), always_online: true },
            app_home: { home_tab_enabled: true, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
        },
        oauth_config: { redirect_urls: [paths.oauthRedirect], scopes: { bot: [...SLACK_BOT_SCOPES] } },
        settings: {
            event_subscriptions: { request_url: paths.events, bot_events: [...SLACK_BOT_EVENTS] },
            interactivity: { is_enabled: true, request_url: paths.interactions },
            org_deploy_enabled: false,
            socket_mode_enabled: false,
            token_rotation_enabled: false,
        },
    }
}
