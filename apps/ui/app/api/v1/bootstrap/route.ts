import { AuthorizationError, requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { loadMe } from '@/app/api/_services/me.service'
import { provisionUser } from '@/app/api/_services/user-provisioning.service'
import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import { notOnThisHost } from '@/app/api/v1/auth/_lib/refusal'
import { requestSite } from '@/lib/brand/request-site'
import { joinOrganization } from '@rerun/cloud/organizations.server'
import { resolveLocale } from '@rerun/i18n'
import { headers } from 'next/headers'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

// Called by the app right after every sign-in. The web provisions a new account in the proxy, which
// never sees a bearer request, so this is the mobile counterpart, the same on each address: an
// organization's joins the account to it, as the web does there. Safe to repeat.
export const POST = apiRoute(mobileApi.bootstrap, { auth: 'user' }, async ({ ctx }) => {
    const site = await requestSite()
    const locale = resolveLocale({ acceptLanguage: (await headers()).get('accept-language') })
    if (site.kind === 'organization') {
        if (site.suspended || !(await joinOrganization(ctx.user, site.organizationId, { locale }))) return notOnThisHost()
    } else if (site.kind === 'rerun') {
        await provisionUser(ctx.supabase, ctx.user, { phoneStep: false, locale })
    } else {
        return notOnThisHost()
    }
    try {
        return loadMe(await requireWorkspaceContext())
    } catch (err) {
        // apiRoute turns a refusal past authentication into a 404, but a workspace the device kept and
        // no longer belongs to must answer 403, the status the app falls back to its own workspace on.
        if (err instanceof AuthorizationError) throw new ApiError(403, { error: err.message, code: err.code, params: err.params })
        throw err
    }
})
