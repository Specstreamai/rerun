import { markdownToMrkdwn } from './mrkdwn'

// The Home tab of a coworker's app in Slack: who it is, how to give it work, the last conversations
// it had in this Slack. Pure.

export type HomeConversation = { title: string; updatedAt: string }

const RECENT_MAX = 5

function clip(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

export function homeView({ name, role, botUserId, brandName, recent, coworkerUrl }: { name: string; role: string | null; botUserId: string | null; brandName: string; recent: HomeConversation[]; coworkerUrl: string }) {
    const mention = botUserId ? `<@${botUserId}>` : `@${name}`
    const blocks: object[] = [
        { type: 'header', text: { type: 'plain_text', text: clip(name, 150) } },
        ...(role ? [{ type: 'section', text: { type: 'mrkdwn', text: clip(markdownToMrkdwn(role), 2900) } }] : []),
        { type: 'section', text: { type: 'mrkdwn', text: `*How to give me work*\n• Write to me here, in Messages.\n• Mention ${mention} in a channel I am in: I answer in the thread.\n• Invite me to a channel with \`/invite ${mention}\`.` } },
    ]
    if (recent.length) {
        blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text: `*Latest conversations*\n${recent.slice(0, RECENT_MAX).map(item => `• ${clip(item.title, 120)} · <!date^${Math.floor(new Date(item.updatedAt).getTime() / 1000)}^{date_short_pretty}|${item.updatedAt.slice(0, 10)}>`).join('\n')}` } })
    }
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `${clip(name, 80)} is an AI coworker run by ${brandName}. <${coworkerUrl}|Open in ${brandName}>` }] })
    return { type: 'home', blocks }
}
