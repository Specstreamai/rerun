import { mobileApi, type HubBody } from '@rerun/contracts'

import { hub } from '@/api/client'

type Caller = { accessToken: string; workspaceId: number }

export type FeatureRequestSend = HubBody<typeof mobileApi.sendFeatureRequest>

// The request as the card holds it, sent to the Rerun team from the conversation it was drafted in.
export async function sendFeatureRequest(caller: Caller, conversationId: string, body: FeatureRequestSend): Promise<void> {
    await hub(mobileApi.sendFeatureRequest, { ...caller, params: { id: conversationId }, body })
}
