import { authenticateEngineToken, getWorkspaceConnection } from '@/app/api/_services/workspace-engine.service'
import { brandTools } from '@/lib/brand/text'
import { workspaceBrand } from '@/lib/brand/workspace'
import { reportWorkspaceEvent } from '@/lib/apps/analytics'
import { APP_LIST_TOOLS, APP_RUN_TOOL } from '@/lib/apps/catalog'
import { agentConnections, connectionScope, countUsage, markNeedsReconnect, pauseForRateLimit, pickConnection, updateConnection } from '@/lib/apps/connections'
import { listedTools, readDirectory, resolveRunTool, takeAccount } from '@/lib/apps/directory'
import { LinkupError, runAction } from '@/lib/apps/linkup/client'
import { appDefinition } from '@/lib/apps/registry'
import { AppToolRefusal, missingRequired, toolParams } from '@/lib/apps/tools'
import { isAppSlug } from '@/lib/apps/types'
import { negotiatedProtocolVersion, rpcError, rpcResult, toolError, toolResult, type RpcRequest } from '@/lib/mcp/hub-rpc'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectCount, selectMaybeSingle } from '@/supabase/supabase-helpers'

// A paid app's MCP server, hosted by the hub. Same trust model as /api/mcp/composio/<slug>: the
// engine proves its workspace with `x-rerun-key`, names its coworker with `x-rerun-agent`, and the
// account the call acts with is one this coworker holds, looked up here: the call names which when
// there are several, and can reach no other. The Linkup key stays on this server. Only the everyday tools are listed: the others are read from the
// app's directory (lib/apps/directory.ts) and run by name.
export const dynamic = 'force-dynamic'
export const maxDuration = 90

async function callingAgent(supabase: ReturnType<typeof createServiceRoleClient>, engineAgentId: string, workspaceId: number): Promise<{ id: string } | null> {
    if (!engineAgentId) return null
    const { data } = await selectMaybeSingle(supabase, 'agents', ['id'] as const, { engine_agent_id: engineAgentId, workspace_id: workspaceId })
    return data
}

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
    const { slug } = await params
    if (!isAppSlug(slug)) return new Response('Unknown app', { status: 404 })
    const app = appDefinition(slug)

    const engine = await authenticateEngineToken(req.headers.get('x-rerun-key') ?? '')
    if (!engine) return new Response('Unauthorized', { status: 401 })

    let rpc: RpcRequest
    try {
        rpc = await req.json()
    } catch {
        return rpcError(null, -32700, 'Parse error')
    }
    const { method, id, params: rpcParams } = rpc

    if (typeof method === 'string' && method.startsWith('notifications/')) return new Response(null, { status: 202 })

    if (method === 'initialize') {
        return rpcResult(id, { protocolVersion: negotiatedProtocolVersion(rpcParams?.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: `rerun-app-${slug}`, version: '1.0.0' } })
    }

    const engineAgentId = req.headers.get('x-rerun-agent') ?? ''

    if (method === 'tools/list') {
        const supabase = createServiceRoleClient()
        const agent = await callingAgent(supabase, engineAgentId, engine.workspaceId)
        const [tools, brand] = await Promise.all([agent ? agentConnections(supabase, agent.id, slug).then(connections => listedTools(app, connections)) : listedTools(app, []), workspaceBrand(engine.workspaceId)])
        return rpcResult(id, { tools: brandTools(tools, brand) })
    }

    if (method !== 'tools/call') return rpcError(id, -32601, `Method not found: ${method}`)

    const toolName = typeof rpcParams?.name === 'string' ? rpcParams.name : ''
    const { account, call: callArguments } = takeAccount((rpcParams?.arguments ?? {}) as Record<string, unknown>)
    if (toolName === APP_LIST_TOOLS) return toolResult(id, readDirectory(app, callArguments.scope))

    const call = toolName === APP_RUN_TOOL ? resolveRunTool(app, callArguments) : { tool: app.tools.find(candidate => candidate.name === toolName), args: callArguments }
    if ('refusal' in call) return toolError(id, call.refusal)
    const { tool, args } = call
    if (!tool) return rpcError(id, -32601, `Unknown tool: ${String(rpcParams?.name)}`)

    const supabase = createServiceRoleClient()
    const agent = await callingAgent(supabase, engineAgentId, engine.workspaceId)
    if (!agent) return rpcError(id, -32603, 'Coworker does not belong to the authenticated workspace')

    const accounts = await agentConnections(supabase, agent.id, slug)
    if (accounts.length === 0) {
        const { data: workspaceAccounts } = await selectCount(supabase, 'app_connections', { workspace_id: engine.workspaceId, app_slug: slug, status: 'connected' })
        const attach = workspaceAccounts
            ? `No ${app.providerLabel} account is attached to you, but the workspace already has one: call suggest_service with ${app.serviceSlug} and the user picks it for you on the card.`
            : `No ${app.providerLabel} account is attached to you: call suggest_service with ${app.serviceSlug} so the user connects one.`
        return toolError(id, app.readWithoutAccount ? `${attach} ${app.readWithoutAccount}` : attach)
    }
    const picked = pickConnection(accounts, account, app.providerLabel)
    if ('refusal' in picked) return toolError(id, picked.refusal)
    const { connection } = picked
    if (connection.workspace_id !== engine.workspaceId) return rpcError(id, -32603, 'Account does not belong to the authenticated workspace')
    const { data: workspaceApp } = await selectMaybeSingle(supabase, 'workspace_apps', ['status'] as const, { workspace_id: connection.workspace_id, app_slug: slug })
    if (workspaceApp?.status !== 'active') return toolError(id, `${app.name} is paused while the workspace is paused. Nothing was sent.`)

    if (connection.status === 'paused' && connection.pause_reason === 'rate_limited' && connection.paused_until && new Date(connection.paused_until) <= new Date()) {
        await updateConnection(supabase, connection.id, { status: 'connected', pause_reason: null, paused_until: null })
    } else if (connection.status === 'paused') {
        const until = connection.paused_until ? ` until ${new Date(connection.paused_until).toUTCString()}` : ''
        return toolError(id, `This ${app.providerLabel} account is paused${until}${connection.pause_reason === 'rate_limited' ? ` because ${app.providerLabel} asked it to slow down` : ', its slot is not paid for'}. Nothing was sent. Tell the user.`)
    } else if (connection.status !== 'connected') {
        return toolError(id, `This ${app.providerLabel} account needs to be reconnected by the user, from Settings → Apps. Nothing was sent.`)
    }
    if (!connection.provider_account_id) return toolError(id, `This ${app.providerLabel} account is still being connected. Try again in a minute.`)

    const linkupParams = toolParams(tool, args)
    const missing = missingRequired(tool, linkupParams)
    if (missing.length > 0) return toolError(id, `Missing ${missing.join(', ')}.`)

    try {
        const extra = await tool.extraQuota?.(connection.provider_account_id, linkupParams)
        const claims = [...(extra ? [{ action: extra, amount: 1 }] : []), ...(tool.quota ? [{ action: tool.quota.action, amount: tool.quota.amount?.(linkupParams) ?? 1 }] : [])]
        const notes: string[] = []
        for (const claim of claims) {
            const { periods, maxes } = app.quotaClaim(claim.action, new Date())
            const counts = await countUsage(supabase, connectionScope(connection.id), claim.action, periods, claim.amount)
            const notice = app.quotaNotice(claim.action, counts)
            if (!notice) continue
            notes.push(notice)
            if (counts.some((count, index) => count - claim.amount <= maxes[index] && count > maxes[index])) {
                await reportWorkspaceEvent(supabase, connection.workspace_id, 'app_quota_hit', { app: slug, action: claim.action })
            }
        }
        const accountId = connection.provider_account_id
        const result = tool.run
            ? await tool.run({ slug, accountId, connectionId: connection.id, engineAgentId, engine: () => getWorkspaceConnection(engine.workspaceId) }, linkupParams)
            : await runAction(accountId, tool.category, tool.action, linkupParams)
        return toolResult(id, result, notes)
    } catch (err) {
        if (err instanceof AppToolRefusal) return toolError(id, err.message)
        if (!(err instanceof LinkupError)) {
            console.error(`[apps:${slug}] ${tool.name} failed`, err)
            return toolError(id, `${app.providerLabel} is unavailable right now. Nothing was sent. Try again later.`)
        }
        if (err.code === 'RATE_LIMITED') {
            await pauseForRateLimit(supabase, connection, slug)
            return toolError(id, `${app.providerLabel} asked this account to slow down. It rests for 24 hours: stop every ${app.providerLabel} action for today and tell the user.`)
        }
        // Linkup's own word for a passing cut: retry later and do not re-link the number.
        if (err.code === 'ACCOUNT_INACTIVE' && err.subCode === 'NOT_CONNECTED') {
            return toolError(id, `${app.providerLabel} is reopening the connection of this account. Nothing was sent. Try again in a few minutes.`)
        }
        const sessionClosed = app.sessionClosed?.(err) === true
        if (sessionClosed || err.code === 'ACCOUNT_INACTIVE' || err.code === 'INVALID_ACCOUNT') {
            await markNeedsReconnect(supabase, connection, slug, sessionClosed ? 'connection_closed' : err.code.toLowerCase())
            return toolError(id, `This ${app.providerLabel} account was signed out. The user has been asked to reconnect it. Nothing was sent.`)
        }
        if (err.code === 'INVALID_PARAMS' || err.code === 'CHANNEL_ERROR') return toolError(id, `${app.providerLabel} refused: ${err.message}`)
        if (err.code === 'INSUFFICIENT_CREDITS') {
            console.error(`[apps:${slug}] Linkup is out of credits`)
            return toolError(id, `${app.name} is out of credits for this action right now. Nothing was done. Tell the user and try again later.`)
        }
        console.error(`[apps:${slug}] ${tool.name} failed with ${err.code}`, err.message)
        return toolError(id, `${app.providerLabel} is unavailable right now. Nothing was sent. Try again later.`)
    }
}
