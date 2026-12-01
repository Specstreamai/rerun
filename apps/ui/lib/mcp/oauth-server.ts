import 'server-only'

import { challengeMatches, isPkceChallenge, isPkceVerifier } from '@/app/api/_services/desktop-auth.service'
import { open, openPrivate, seal, sealPrivate } from '@/lib/oauth/mobile-ticket'
import { settlePendingApiKey } from './api-keys'
import { MCP_ACCOUNT_PATH, MCP_AUTHORIZE_PATH, mcpAccountUrl } from './connect'

// The OAuth 2.1 authorization server of the account MCP, for the clients that take a URL and nothing
// else (Claude Desktop, claude.ai, the ChatGPT app): they discover it from the 401, register, send the
// person to a consent screen, then exchange the code for a token. The token is a plain `rk_` key,
// issued at consent for the workspace and the access the person picked, so the server itself, its
// scopes and its revocation stay those of every other key. Nothing is stored but that key: a client
// is its own signed registration, a code its own encrypted grant.

export const MCP_OAUTH_REGISTER_PATH = '/api/mcp/account/oauth/register'
export const MCP_OAUTH_TOKEN_PATH = '/api/mcp/account/oauth/token'
export const MCP_RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_ACCOUNT_PATH}`

// A registration is never stored, so it never expires on its own: rotating the secret is what
// retires every client, and they register again.
const CLIENT_TTL_MS = 10 * 365 * 24 * 3600_000
// The pending key a code carries expires with it, so a consent nobody collects leaves nothing usable.
export const AUTHORIZATION_CODE_TTL_MS = 5 * 60_000
const MAX_REDIRECT_URIS = 10
const MAX_CLIENT_NAME_LENGTH = 100
// Schemes that run or read something in the browser itself rather than hand the code to an app.
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:'])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export const OAUTH_CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
}

export function oauthJson(body: unknown, status = 200): Response {
    return Response.json(body, { status, headers: { ...OAUTH_CORS_HEADERS, 'Cache-Control': 'no-store' } })
}

export function oauthPreflight(): Response {
    return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS })
}

export type OAuthError = { error: string; error_description: string }

const oauthError = (error: string, description: string): OAuthError => ({ error, error_description: description })

export function resourceMetadataChallenge(origin: string): string {
    return `Bearer resource_metadata="${origin}${MCP_RESOURCE_METADATA_PATH}"`
}

// RFC 9728. The origin is the host the request came on, an organization's own address included.
export function protectedResourceMetadata(origin: string) {
    return { resource: mcpAccountUrl(origin), authorization_servers: [origin], bearer_methods_supported: ['header'] }
}

// RFC 8414.
export function authorizationServerMetadata(origin: string) {
    return {
        issuer: origin,
        authorization_endpoint: `${origin}${MCP_AUTHORIZE_PATH}`,
        token_endpoint: `${origin}${MCP_OAUTH_TOKEN_PATH}`,
        registration_endpoint: `${origin}${MCP_OAUTH_REGISTER_PATH}`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
    }
}

type ClientRegistration = { kind: 'mcp-client'; name: string; redirectUris: string[]; exp: number }

export type McpClient = { name: string; redirectUris: string[] }

// An https address, a loopback one for a client on the person's computer, or the scheme of an app
// (RFC 8252). Never a fragment, which the code would be appended after.
export function isAllowedRedirectUri(value: unknown): value is string {
    if (typeof value !== 'string') return false
    let url: URL
    try {
        url = new URL(value)
    } catch {
        return false
    }
    if (url.hash || FORBIDDEN_SCHEMES.has(url.protocol)) return false
    if (url.protocol === 'https:') return Boolean(url.hostname)
    if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname)
    return true
}

// RFC 7591. Every client is public and proves itself with PKCE, so whatever authentication method it
// asks for, it gets none.
export function registerClient(body: unknown): { ok: true; registration: Record<string, unknown> } | { ok: false; error: OAuthError } {
    const metadata = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const redirectUris = metadata.redirect_uris
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
        return { ok: false, error: oauthError('invalid_redirect_uri', `Give between 1 and ${MAX_REDIRECT_URIS} redirect_uris.`) }
    }
    if (!redirectUris.every(isAllowedRedirectUri)) {
        return { ok: false, error: oauthError('invalid_redirect_uri', 'A redirect URI must be https, a loopback http address or an app scheme, without a fragment.') }
    }
    const name = (typeof metadata.client_name === 'string' ? metadata.client_name.trim() : '').slice(0, MAX_CLIENT_NAME_LENGTH) || 'MCP client'
    const clientId = seal({ kind: 'mcp-client', name, redirectUris }, CLIENT_TTL_MS)
    return {
        ok: true,
        registration: {
            client_id: clientId,
            client_id_issued_at: Math.floor(Date.now() / 1000),
            client_name: name,
            redirect_uris: redirectUris,
            grant_types: ['authorization_code'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
        },
    }
}

export function openClient(clientId: string | null | undefined): McpClient | null {
    try {
        const registration = open<ClientRegistration>(clientId, 'client')
        if (registration.kind !== 'mcp-client' || !Array.isArray(registration.redirectUris)) return null
        return { name: registration.name, redirectUris: registration.redirectUris }
    } catch {
        return null
    }
}

export type AuthorizeRequest = { client: McpClient; clientId: string; redirectUri: string; state: string | null; codeChallenge: string }

// Every refusal is shown on the consent screen, never sent back to the client as RFC 6749 §4.1.2.1
// would have it: anyone may register an address, so a malformed link bouncing there on its own would
// make this host an open redirect. Claude and ChatGPT always send a well-formed request; only Allow and
// Cancel, which the person clicks, go back to the client.
export type AuthorizeRefusal = { reason: 'client' | 'redirect' | 'request' }

type Params = { get(name: string): string | null }

export function readAuthorizeRequest(params: Params): { ok: true; request: AuthorizeRequest } | ({ ok: false } & AuthorizeRefusal) {
    const clientId = params.get('client_id') ?? ''
    const client = openClient(clientId)
    if (!client) return { ok: false, reason: 'client' }
    const asked = params.get('redirect_uri')
    const redirectUri = asked ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : null)
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) return { ok: false, reason: 'redirect' }
    if (params.get('response_type') !== 'code') return { ok: false, reason: 'request' }
    const codeChallenge = params.get('code_challenge')
    if (params.get('code_challenge_method') !== 'S256' || !isPkceChallenge(codeChallenge)) return { ok: false, reason: 'request' }
    return { ok: true, request: { client, clientId, redirectUri, state: params.get('state'), codeChallenge } }
}

export function authorizationRedirect(request: { redirectUri: string; state: string | null }, params: Record<string, string>): string {
    const url = new URL(request.redirectUri)
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
    if (request.state !== null) url.searchParams.set('state', request.state)
    return url.toString()
}

type AuthorizationCode = { kind: 'mcp-authz-code'; keyId: string; key: string; clientId: string; redirectUri: string; codeChallenge: string; exp: number }

// Encrypted: the code carries the key itself, which only the client holding the verifier may collect.
export function mintAuthorizationCode(grant: { keyId: string; key: string; clientId: string; redirectUri: string; codeChallenge: string }): string {
    return sealPrivate({ ...grant, kind: 'mcp-authz-code' }, AUTHORIZATION_CODE_TTL_MS)
}

export type TokenResponse = { access_token: string; token_type: 'Bearer' }

export async function exchangeAuthorizationCode(form: Params): Promise<{ ok: true; token: TokenResponse } | { ok: false; status: number; error: OAuthError }> {
    const invalid = (error: string, description: string, status = 400) => ({ ok: false as const, status, error: oauthError(error, description) })
    if (form.get('grant_type') !== 'authorization_code') return invalid('unsupported_grant_type', 'Only authorization_code is supported.')

    let grant: AuthorizationCode
    try {
        grant = openPrivate<AuthorizationCode>(form.get('code'), 'authorization code')
    } catch {
        return invalid('invalid_grant', 'The authorization code is invalid or has expired.')
    }
    if (grant.kind !== 'mcp-authz-code') return invalid('invalid_grant', 'The authorization code is invalid or has expired.')
    if (form.get('client_id') !== grant.clientId) return invalid('invalid_client', 'The code was issued to another client.', 401)
    const redirectUri = form.get('redirect_uri')
    if (redirectUri !== null && redirectUri !== grant.redirectUri) return invalid('invalid_grant', 'The redirect_uri does not match the authorization request.')
    const verifier = form.get('code_verifier')
    if (!isPkceVerifier(verifier) || !challengeMatches(verifier, grant.codeChallenge)) return invalid('invalid_grant', 'The code_verifier does not match the code_challenge.')
    if (!(await settlePendingApiKey(grant.keyId))) return invalid('invalid_grant', 'The authorization code was already used, or the access was revoked.')

    return { ok: true, token: { access_token: grant.key, token_type: 'Bearer' } }
}
