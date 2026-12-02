import { screenRequestSchema, type ScreenRequest, type ScreenResponse } from '@rerun/contracts'
import { after } from 'next/server'

import type { Database } from '@/app/api/database.types'
import { authenticateEngineToken } from '@/app/api/_services/workspace-engine.service'
import { reportWorkspaceEvent } from '@/lib/apps/analytics'
import { claimScreening, contentFingerprint, screenText } from '@/lib/security/screen'
import { createServiceRoleClient } from '@/supabase/serviceRole'

// Where an engine asks whether a text a coworker read outside its workspace carries an order planted
// for it, before the model reads it. Called with the engine's RERUN_API_KEY, which names one
// workspace. Never an error the engine would have to handle: every failure answers `unavailable`.
export const dynamic = 'force-dynamic'

const UNAVAILABLE: ScreenResponse = { verdict: 'unavailable', confidence: null, withheld: [] }

type SecurityEventInsert = Database['public']['Tables']['security_events']['Insert']

// Kept for the Rerun team: the text stays on the engine, only its fingerprint and size come here.
async function recordWithheld(workspaceId: number, engineAgentId: string | null, request: ScreenRequest, screened: ScreenResponse): Promise<void> {
    try {
        const supabase = createServiceRoleClient()
        const confidence = screened.confidence ?? 1
        const { error } = await supabase.from('security_events').insert<SecurityEventInsert>({
            workspace_id: workspaceId,
            engine_agent_id: engineAgentId,
            kind: request.kind,
            source: request.source,
            confidence,
            chars: request.content.length,
            withheld_chars: screened.withheld.reduce((sum, range) => sum + range.end - range.start, 0),
            content_sha256: contentFingerprint(request.content),
        })
        if (error) console.error('[screen] could not record the event:', error.message)
        await reportWorkspaceEvent(supabase, workspaceId, 'security_content_withheld', { kind: request.kind, source: request.source, confidence })
    } catch (err) {
        console.error('[screen] could not record the event:', err instanceof Error ? err.message : err)
    }
}

export async function POST(req: Request): Promise<Response> {
    const header = req.headers.get('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : ''
    if (!token) return Response.json({ error: 'Unauthorized' }, { status: 401 })

    let body: unknown
    try {
        body = await req.json()
    } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = screenRequestSchema.safeParse(body)
    if (!parsed.success) return Response.json({ error: 'Invalid payload' }, { status: 400 })

    const engine = await authenticateEngineToken(token)
    if (!engine) return Response.json({ error: 'Unauthorized' }, { status: 401 })

    if (!claimScreening(engine.workspaceId, parsed.data.content)) return Response.json(UNAVAILABLE)
    const screened = await screenText(parsed.data.content)
    // After the answer: the engine waits two seconds for it, and lets the text through past that.
    if (screened.verdict === 'injection') {
        const engineAgentId = req.headers.get('x-rerun-agent')
        after(() => recordWithheld(engine.workspaceId, engineAgentId, parsed.data, screened))
    }
    return Response.json(screened)
}
