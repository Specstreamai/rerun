import { requestOrigin } from '@/lib/request-host'
import { authorizationServerMetadata, oauthJson, oauthPreflight } from '@/lib/mcp/oauth-server'

export const dynamic = 'force-dynamic'

export function GET(req: Request): Response {
    return oauthJson(authorizationServerMetadata(requestOrigin(req.headers)))
}

export const OPTIONS = oauthPreflight
