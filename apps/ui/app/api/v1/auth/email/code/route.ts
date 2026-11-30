import { claimEmailCodeAsk, ensureEmailAccount } from '@/app/api/_services/email-sign-up.service'
import { resendSignInCodeIfLive } from '@/app/api/_services/sign-in-code.service'
import { emailRefused, notOnThisHost } from '@/app/api/v1/auth/_lib/refusal'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { emailCodeForClient } from '@/app/api/v1/_lib/legacy-client'
import { callerIp } from '@/lib/auth/caller-ip'
import { requestSite } from '@/lib/brand/request-site'
import { normalizeEmail } from '@/lib/email'
import { askInvitedSignInCode } from '@rerun/cloud/organizations.server'
import { mobileApi } from '@rerun/contracts'
import { resolveLocale } from '@rerun/i18n'

export const dynamic = 'force-dynamic'

// Same order as the web: a code still good is mailed again, since Supabase voids the previous one each
// time it mints a new one. Otherwise the address gets its account, and the app asks Supabase for a code.
// Whether the address was new stays here: said back, it would tell anyone who holds an account.
// On an organization's address, the way in is the web's there: a code mailed by invitation alone.
export const POST = apiRoute(mobileApi.sendEmailCode, { auth: 'public', invalidBody: () => emailRefused('invalid_email') }, async ({ req, body }) => {
    const site = await requestSite()
    const ip = callerIp(req.headers)
    const email = normalizeEmail(body.email)

    if (site.kind === 'organization') {
        if (site.suspended) return emailRefused('unavailable')
        const locale = resolveLocale({ acceptLanguage: req.headers.get('accept-language') })
        const outcome = await askInvitedSignInCode({ organizationId: site.organizationId, brand: site.brand, email, ip, locale })
        return outcome === 'asked' ? emailCodeForClient(req, { mailed: true }) : emailRefused('too_many_codes')
    }
    if (site.kind !== 'rerun') return notOnThisHost()

    if (!(await claimEmailCodeAsk(ip))) return emailRefused('too_many')
    if (await resendSignInCodeIfLive(email, null)) return emailCodeForClient(req, { mailed: true })

    const result = await ensureEmailAccount(email, ip)
    if (!result.ok) return emailRefused(result.error)
    return emailCodeForClient(req, { mailed: false })
})
