import { NextResponse, type NextRequest } from 'next/server'
import { finishSlackAuthorization } from '@/app/api/_services/slack-apps.service'
import { hubPublicUrl } from '@/lib/apps/slack/manifest'
import { PAID_APP_PARAM, SLACK_COWORKER_PARAM, SLACK_RESULT_PARAM } from '@/lib/apps/types'

export const dynamic = 'force-dynamic'

// Where Slack sends whoever allowed (or refused) a coworker's app. The sealed state is the only
// authority, so the browser that lands here needs no session of ours: an admin of the customer's Slack
// who is not a member of the workspace may be the one who allowed it. The answer goes back to the
// app, which reopens Slack Pro on it.
export async function GET(req: NextRequest): Promise<NextResponse> {
    const params = req.nextUrl.searchParams
    const outcome = await finishSlackAuthorization({ state: params.get('state'), code: params.get('code'), error: params.get('error') }).catch(err => {
        console.error('[apps:slack] could not finish an authorization', err)
        return { status: 'refused' as const, code: 'connectionFailedRetry' as const, agentName: null }
    })
    const back = new URL('/', hubPublicUrl())
    back.searchParams.set(PAID_APP_PARAM, 'slack')
    back.searchParams.set(SLACK_RESULT_PARAM, outcome.status === 'connected' ? 'connected' : outcome.code)
    if (outcome.agentName) back.searchParams.set(SLACK_COWORKER_PARAM, outcome.agentName)
    return NextResponse.redirect(back, { status: 303 })
}
