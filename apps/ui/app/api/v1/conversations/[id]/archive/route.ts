import { archiveConversation, restoreConversation } from '@/app/api/_services/conversation.service'
import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import { refusal } from '@/lib/i18n/action-error'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const POST = apiRoute(mobileApi.archiveConversation, { auth: 'member' }, async ({ params }) => {
    if (!(await archiveConversation(params.id))) throw new ApiError(409, refusal('conversationNotArchivable'))
})

export const DELETE = apiRoute(mobileApi.restoreConversation, { auth: 'member' }, async ({ params }) => {
    if (!(await restoreConversation(params.id))) throw new ApiError(409, refusal('conversationNotArchivable'))
})
