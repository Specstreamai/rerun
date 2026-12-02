import type { EngineDataKeyring } from '@rerun/contracts'
import { dataKeyCallerMatches } from '@rerun/cloud/engines'

import { authenticateEngineToken } from '@/app/api/_services/workspace-engine.service'
import { callerIp } from '@/lib/auth/caller-ip'
import { workspaceDataKeyring } from '@/lib/engine/data-key'

// The keys that open what an engine keeps sealed on its disk, asked with its engine key, which names
// the workspace. The body is a secret: never cached, never logged.
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: Request): Promise<Response> {
    const header = req.headers.get('authorization') ?? ''
    const engine = await authenticateEngineToken(header.startsWith('Bearer ') ? header.slice(7) : '')
    if (!engine) return new Response('Unauthorized', { status: 401, headers: NO_STORE })
    // Observed only for now: an engine called from elsewhere than its machine still gets its keys, and
    // says so on its /health, so a mismatch shows up before it is refused.
    const callerMatches = await dataKeyCallerMatches(engine.workspaceId, callerIp(req.headers))
    const body: EngineDataKeyring = { keys: workspaceDataKeyring(engine.workspaceId), callerMatches }
    return Response.json(body, { headers: NO_STORE })
}
