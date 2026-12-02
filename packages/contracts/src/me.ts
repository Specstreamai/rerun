import { z } from 'zod'

import { workspaceRoleSchema, workspaceSummarySchema } from './board.js'
import { clientPlatformSchema } from './client.js'

export const meSchema = z.object({
    user: z.object({
        id: z.string(),
        email: z.string().nullable(),
        name: z.string().nullable(),
        avatarUrl: z.string().nullable(),
        // The language the account picked in the app (a short BCP 47 tag), null to follow the device.
        // Absent from a hub older than the language packs.
        locale: z.string().nullable().optional(),
        // The key that opens this account's support conversation on every device (Crisp's token_id).
        // Null on a server without a support chat, absent from a hub older than it.
        supportChatToken: z.string().nullable().optional(),
    }),
    workspace: workspaceSummarySchema,
})
export type Me = z.infer<typeof meSchema>

// A member of the workspace as the chat signs their messages. The role is absent from a server older
// than roles.
export const memberProfileSchema = z.object({
    id: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    role: workspaceRoleSchema.optional(),
})
export type MemberProfile = z.infer<typeof memberProfileSchema>

export const apiErrorSchema = z.object({
    error: z.string(),
})

// The app registers its push token on every launch (Expo can rotate it) and drops it on sign-out.
export const deviceTokenSchema = z.object({
    token: z.string().trim().regex(/^ExponentPushToken\[[\w-]+\]$/).max(256),
    platform: clientPlatformSchema,
    appVersion: z.string().max(64).optional(),
})
export type DeviceTokenInput = z.infer<typeof deviceTokenSchema>

// An id the app puts in a route or a hub path: a conversation, a coworker, `new`, `last`, the Foreman.
// Anything else in a deep link or a push is dropped, it would land in another path of the hub.
export const ROUTE_ID_PATTERN = /^[\w-]+$/

export const pushSenderSchema = z.object({ name: z.string(), image: z.string(), state: z.string() })
export type PushSender = z.infer<typeof pushSenderSchema>

// What a push carries for the app to open the right conversation. `conversationId` is the hub's
// conversation, null for a run with no conversation of its own. `workspaceId` is the workspace it
// lives in, which the phone switches to first; a push sent before it existed carries none.
// `toolCallId` is the card the coworker stopped on, which an action button answers without opening
// the app; absent from a push that asks nothing, and from a hub older than the buttons.
export const pushDataSchema = z.object({
    workspaceId: z.number().int().positive().optional(),
    agentId: z.string().regex(ROUTE_ID_PATTERN).nullable(),
    conversationId: z.string().regex(ROUTE_ID_PATTERN).nullable(),
    kind: z.string(),
    toolCallId: z.string().max(256).optional(),
    // The message a teammate mentioned the person in, which the conversation scrolls to. Absent from
    // any other push, and from a mention whose message could not be found.
    messageId: z.string().max(256).optional(),
    // The coworker the push comes from, as the phone draws it: its name, the picture put at the left
    // of the push and what happened in a few words. Absent from a push of no coworker, and from a hub
    // older than the portraits. One a build cannot read is dropped: it only decorates the push, and
    // must not cost the tap its conversation.
    sender: pushSenderSchema.optional().catch(undefined),
})
export type PushData = z.infer<typeof pushDataSchema>

// The buttons under a push, registered by the app at launch and named by the hub on each push. A
// phone that does not know a category (a build older than the buttons) shows the push without any.
export const PUSH_CATEGORIES = { approval: 'rerun.approval', question: 'rerun.question', reply: 'rerun.reply' } as const
export type PushCategory = (typeof PUSH_CATEGORIES)[keyof typeof PUSH_CATEGORIES]

export const PUSH_ACTIONS = { approve: 'approve', deny: 'deny', reply: 'reply', open: 'open' } as const
export type PushAction = (typeof PUSH_ACTIONS)[keyof typeof PUSH_ACTIONS]

// The Android notification channels the app creates before it asks for a token, and the hub names on
// each Android push. A push naming a channel the phone does not know is dropped, and only the
// channel's importance decides whether an Android push rings.
export const ANDROID_PUSH_CHANNELS = { messages: 'messages', silent: 'silent' } as const
export type AndroidPushChannel = (typeof ANDROID_PUSH_CHANNELS)[keyof typeof ANDROID_PUSH_CHANNELS]
