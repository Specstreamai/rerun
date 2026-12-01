import type { Database } from '@/app/api/database.types'
import { OnboardingHeading, OnboardingPage, OnboardingStepLayout } from '@/components/onboarding/OnboardingPage'
import { LazyShowcase } from '@/components/onboarding/panels/LazyPanels'
import { accountLabel } from '@/lib/auth/placeholder-email'
import { readSettledUser } from '@/lib/auth/two-step/gate'
import { authorizationRedirect, readAuthorizeRequest } from '@/lib/mcp/oauth-server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { createClient } from '@/supabase/server'
import { selectMany } from '@/supabase/supabase-helpers'
import { isWorkspaceApiEntitled } from '@rerun/cloud/billing'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getTranslations } from 'next-intl/server'
import { McpConsent, type ConsentWorkspace } from './McpConsent'

// The authorization endpoint of the account MCP (lib/mcp/oauth-server.ts). Claude, ChatGPT or any
// client that registered sends the person here; signed in, they pick the workspace and the access the
// client gets, signed out, they sign in first and come back.
export default async function McpAuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const query = new URLSearchParams()
    for (const [name, value] of Object.entries(await searchParams)) if (typeof value === 'string') query.set(name, value)
    const read = readAuthorizeRequest(query)
    if (!read.ok) {
        const t = await getTranslations('auth.mcpConsent')
        return (
            <OnboardingPage stepKey="invalid" panel={<LazyShowcase />}>
                <OnboardingStepLayout heading={<OnboardingHeading title={t('invalidTitle')} subtitle={t('invalidBody')} />} />
            </OnboardingPage>
        )
    }
    const { request } = read

    const supabase = await createClient()
    const settled = await readSettledUser(supabase)
    const user = settled && !settled.is_anonymous ? settled : null
    const workspaces = user ? await adminWorkspaces(supabase, user.id) : []

    return (
        <McpConsent
            authorization={{ clientId: request.clientId, redirectUri: request.redirectUri, state: request.state, codeChallenge: request.codeChallenge }}
            client={request.client.name}
            host={new URL(request.redirectUri).host || request.redirectUri}
            denyUrl={authorizationRedirect(request, { error: 'access_denied', error_description: 'The person cancelled the connection.' })}
            account={user ? (accountLabel(user.email) ?? user.phone ?? '') : null}
            workspaces={workspaces}
        />
    )
}

// Only an admin issues a key. A sandbox is listed too: the workspace switcher leaves it out, but a key is
// what an expert's sandbox exists for. A workspace that may not use the API is shown, refused, after the others.
async function adminWorkspaces(supabase: SupabaseClient<Database>, userId: string): Promise<ConsentWorkspace[]> {
    const { data: memberships, error } = await selectMany(supabase, 'workspace_members', ['workspace_id'] as const, { user_id: userId, role: 'admin' })
    if (error) throw error
    const ids = (memberships ?? []).map(membership => membership.workspace_id)
    if (ids.length === 0) return []
    const { data } = await selectMany(createServiceRoleClient(), 'workspaces', ['id', 'name', 'subscription_status', 'is_sandbox'] as const, { id: ids })
    return (data ?? [])
        .map(workspace => ({ id: workspace.id, name: workspace.name, entitled: isWorkspaceApiEntitled(workspace) }))
        .sort((a, b) => Number(b.entitled) - Number(a.entitled) || a.id - b.id)
}
