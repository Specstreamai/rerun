import { listMentionMembers } from '@/app/api/_services/mention.service'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const GET = apiRoute(mobileApi.listMentionMembers, { auth: 'member' }, async ({ ctx, params }) => listMentionMembers(ctx, params.id))
