import { exchangeAuthorizationCode, oauthJson, oauthPreflight } from '@/lib/mcp/oauth-server'

export const dynamic = 'force-dynamic'

// RFC 6749 sends the form url-encoded; a client that posts JSON is read too.
async function readForm(req: Request): Promise<URLSearchParams> {
    if ((req.headers.get('content-type') ?? '').includes('application/json')) {
        const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
        return new URLSearchParams(Object.entries(body ?? {}).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])))
    }
    return new URLSearchParams(await req.text())
}

export async function POST(req: Request): Promise<Response> {
    try {
        const result = await exchangeAuthorizationCode(await readForm(req))
        return result.ok ? oauthJson(result.token) : oauthJson(result.error, result.status)
    } catch (err) {
        console.error('[mcp-oauth] token exchange failed:', err instanceof Error ? err.message : err)
        return oauthJson({ error: 'server_error', error_description: 'The code could not be exchanged.' }, 500)
    }
}

export const OPTIONS = oauthPreflight
