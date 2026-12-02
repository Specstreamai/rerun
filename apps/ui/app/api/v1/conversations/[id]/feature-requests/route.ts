import { sendFeatureRequestAction } from '@/app/api/_actions/feature-requests.actions'
import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import type { ErrorCode } from '@/lib/i18n/action-error'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

const REFUSAL_STATUS: Partial<Record<ErrorCode, number>> = { featureRequestsUnavailable: 403, conversationNotFound: 404, invalidFeatureRequest: 422 }

// The request as the card holds it, edited or not, sent with a copy of the conversation it came from.
export const POST = apiRoute(mobileApi.sendFeatureRequest, { auth: 'member' }, async ({ params, body }) => {
    const sent = await sendFeatureRequestAction({ sessionId: params.id, ...body })
    if (!sent.ok) throw new ApiError((sent.code && REFUSAL_STATUS[sent.code]) || 500, sent)
})
