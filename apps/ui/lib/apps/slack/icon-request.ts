import { tasks } from '@trigger.dev/sdk/v3'
import type { slackIconTask } from '@/trigger/slack-pro-icon'

export type SlackIconPayload = { connectionId: string }

// Asks the Trigger.dev task to draw the coworker's buddy as its Slack icon. By id and a type only:
// importing the task itself would pull react-dom/server and sharp into the Next bundle. Fire and
// forget: a coworker without its face in Slack still works.
export async function requestSlackIcon(connectionId: string): Promise<void> {
    try {
        await tasks.trigger<typeof slackIconTask>('slack-pro-icon', { connectionId })
    } catch (err) {
        console.error('[apps:slack] could not schedule the icon', err)
    }
}
