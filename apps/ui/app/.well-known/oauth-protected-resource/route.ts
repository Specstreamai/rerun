import { requestOrigin } from '@/lib/request-host'
import { oauthJson, oauthPreflight, protectedResourceMetadata } from '@/lib/mcp/oauth-server'

export const dynamic = 'force-dynamic'

// The account MCP is the only resource this server protects with OAuth, so a client that looks at
// the root of the host finds the same answer as the one that appends the path.
export function GET(req: Request): Response {
    return oauthJson(protectedResourceMetadata(requestOrigin(req.headers)))
}

export const OPTIONS = oauthPreflight
