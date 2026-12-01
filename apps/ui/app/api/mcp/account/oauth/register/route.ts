import { oauthJson, oauthPreflight, registerClient } from '@/lib/mcp/oauth-server'

export const dynamic = 'force-dynamic'

export async function POST(req: Request): Promise<Response> {
    const body = await req.json().catch(() => null)
    try {
        const result = registerClient(body)
        return result.ok ? oauthJson(result.registration, 201) : oauthJson(result.error, 400)
    } catch (err) {
        console.error('[mcp-oauth] register failed:', err instanceof Error ? err.message : err)
        return oauthJson({ error: 'temporarily_unavailable', error_description: 'Sign-in is not configured on this server.' }, 503)
    }
}

export const OPTIONS = oauthPreflight
