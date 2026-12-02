import { deleteConversation, renameSession } from '@/app/api/_services/conversation.service'
import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import { refusal } from '@/lib/i18n/action-error'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const PATCH = apiRoute(mobileApi.renameConversation, { auth: 'member' }, async ({ params, body }) => {
    if (!(await renameSession(params.id, body.title))) throw new ApiError(409, refusal('conversationNotRenamable'))
})

export const DELETE = apiRoute(mobileApi.deleteConversation, { auth: 'member' }, async ({ params }) => {
    if (!(await deleteConversation(params.id))) throw new ApiError(409, refusal('conversationNotArchivable'))
})
