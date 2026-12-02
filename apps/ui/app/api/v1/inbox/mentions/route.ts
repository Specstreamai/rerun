import { listInboxMentions } from '@/app/api/_services/mention.service'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const GET = apiRoute(mobileApi.listInboxMentions, { auth: 'member' }, async ({ ctx }) => listInboxMentions(ctx))
