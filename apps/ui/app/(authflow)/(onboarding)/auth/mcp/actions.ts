'use server'

import { brandSignature } from '@/app/api/_auth/signature'
import { readSettledUser } from '@/lib/auth/two-step/gate'
import { accountLabel } from '@/lib/auth/placeholder-email'
import { AppError, failure, failureOf, type ActionFailure } from '@/lib/i18n/action-error'
import { issueApiKey, MAX_KEY_NAME_LENGTH } from '@/lib/mcp/api-keys'
import type { ApiKeyAccess } from '@/lib/mcp/key-access'
import { AUTHORIZATION_CODE_TTL_MS, authorizationRedirect, mintAuthorizationCode, readAuthorizeRequest } from '@/lib/mcp/oauth-server'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { isWorkspaceApiEntitled } from '@rerun/cloud/billing'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { createClient } from '@/supabase/server'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

export type McpAuthorization = { clientId: string; redirectUri: string; state: string | null; codeChallenge: string }

export type McpApproval = { ok: true; redirectTo: string } | ActionFailure

// The person allowed the client: a key for the workspace and the access they picked, pending until
// the client collects it with the code this hands back. Every check of the new key dialog is made
// again here, on the workspace named by the screen rather than the one the session is on.
export async function approveMcpAuthorization(authorization: McpAuthorization, workspaceId: number, access: ApiKeyAccess): Promise<McpApproval> {
    try {
        const read = readAuthorizeRequest(
            new URLSearchParams({
                response_type: 'code',
                code_challenge_method: 'S256',
                client_id: authorization.clientId,
                redirect_uri: authorization.redirectUri,
                code_challenge: authorization.codeChallenge,
                ...(authorization.state === null ? {} : { state: authorization.state }),
            }),
        )
        if (!read.ok) return failure('mcpAuthorizationInvalid')
        const { request } = read

        const user = await readSettledUser(await createClient())
        if (!user || user.is_anonymous) return failure('notAuthenticated')

        const supabase = createServiceRoleClient()
        const [{ data: membership }, { data: workspace }] = await Promise.all([
            selectMaybeSingle(supabase, 'workspace_members', ['role', 'organization_staff'] as const, { user_id: user.id, workspace_id: workspaceId }),
            selectMaybeSingle(supabase, 'workspaces', ['id', 'subscription_status', 'is_sandbox', 'organization_id'] as const, { id: workspaceId }),
        ])
        if (!membership || membership.role !== 'admin' || !workspace) throw new AppError('adminOnlyApiKeys')
        if (!isWorkspaceApiEntitled(workspace)) return failure(isManagedWorkspace(workspace) ? 'managedWorkspacePaused' : 'apiNeedsSubscription')

        const signer = { organizationStaff: membership.organization_staff, workspace: { id: workspaceId } }
        const { key, keyId } = await issueApiKey({
            workspaceId,
            userId: user.id,
            createdBy: (await brandSignature(signer))?.name ?? accountLabel(user.email),
            name: request.client.name.slice(0, MAX_KEY_NAME_LENGTH),
            access,
            expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS).toISOString(),
        })
        const code = mintAuthorizationCode({ keyId, key, clientId: request.clientId, redirectUri: request.redirectUri, codeChallenge: request.codeChallenge })
        return { ok: true, redirectTo: authorizationRedirect(request, { code }) }
    } catch (err) {
        return failureOf(err, 'createKeyFailed')
    }
}
