// What happens right after something is connected: the key is read, the server dialed and its tools
// listed. Only a test that passes shows "Connected". Shared by the hub, which runs it, and the forms,
// which draw its steps.

export const CONNECTION_STEPS = ['key', 'server', 'tools'] as const
export type ConnectionStep = (typeof CONNECTION_STEPS)[number]

// `outage`: the provider is down or slow, which says nothing about the key; it is kept.
export type ConnectionProblem = 'masked' | 'rejected' | 'forbidden' | 'unreachable' | 'outage' | 'failed'

export type ConnectionTest = { outcome: 'passed'; host: string | null; toolCount: number } | { outcome: 'outage'; host: string | null }

export const PROBLEM_STEP: Record<ConnectionProblem, ConnectionStep> = {
    masked: 'key',
    unreachable: 'server',
    outage: 'server',
    rejected: 'tools',
    forbidden: 'tools',
    failed: 'tools',
}

// A key copied from a page that masks it ("••••abcd", "sk-…xyz"). fetch cannot put a character past
// 255 in a header ("Cannot convert argument to a ByteString"), so no real key holds one.
export function looksMasked(value: string): boolean {
    return /[^\u0000-ÿ]/.test(value)
}

export function hostOf(url: string | undefined): string | null {
    if (!url) return null
    try {
        return new URL(url).host
    } catch {
        return null
    }
}

type ProbedServer = { name: string; status: 'connected' | 'needs_auth' | 'error'; toolCount: number; error?: string }

const UNREACHABLE = /fetch failed|ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET|CERT_|certificate|\b404\b|\b405\b/i
// Busy (408, 429) or down (any 5xx, Cloudflare's 520 to 530 included): nothing there is about the key.
const OUTAGE = /no answer within|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|\b(408|429|5\d\d)\b/

// `custom`: the person typed the address, so one nobody answers at is theirs to fix. A catalog app's
// address is Rerun's: nobody answering there is the provider's outage, never the key.
export function problemOf(server: ProbedServer, custom: boolean): ConnectionProblem | null {
    if (server.status === 'connected') return null
    if (server.status === 'needs_auth') return 'rejected'
    const error = server.error ?? ''
    if (/ByteString/.test(error)) return 'masked'
    if (/\b401\b|unauthor/i.test(error)) return 'rejected'
    if (/\b403\b|forbidden/i.test(error)) return 'forbidden'
    if (OUTAGE.test(error)) return 'outage'
    if (UNREACHABLE.test(error)) return custom ? 'unreachable' : 'outage'
    return 'failed'
}

export type ConnectionVerdict = ConnectionTest | { outcome: 'refused'; problem: Exclude<ConnectionProblem, 'outage'>; host: string | null; error?: string }

// Several servers behind one connection: the first that fails decides, a refusal before an outage.
export function judgeConnection(probed: ProbedServer[], urls: Record<string, string | undefined>, custom: boolean): ConnectionVerdict {
    const failures = probed.map(server => ({ server, problem: problemOf(server, custom) })).filter(entry => entry.problem !== null)
    const refused = failures.find(entry => entry.problem !== 'outage')
    if (refused) return { outcome: 'refused', problem: refused.problem as Exclude<ConnectionProblem, 'outage'>, host: hostOf(urls[refused.server.name]), ...(refused.server.error ? { error: refused.server.error } : {}) }
    const firstHost = hostOf(urls[probed[0]?.name ?? ''])
    if (failures.length > 0) return { outcome: 'outage', host: hostOf(urls[failures[0]!.server.name]) }
    return { outcome: 'passed', host: firstHost, toolCount: probed.reduce((sum, server) => sum + server.toolCount, 0) }
}

// The codes of the `errors` namespace a refused test comes back with, and the step each one stops at.
export const PROBLEM_ERROR_CODE = {
    masked: 'serviceKeyMasked',
    rejected: 'serviceKeyRejected',
    forbidden: 'serviceKeyForbidden',
    unreachable: 'serviceUnreachable',
    failed: 'serviceConnectionFailed',
} as const satisfies Record<Exclude<ConnectionProblem, 'outage'>, string>

export function problemOfErrorCode(code: string | undefined): Exclude<ConnectionProblem, 'outage'> | null {
    const entry = Object.entries(PROBLEM_ERROR_CODE).find(([, value]) => value === code)
    return entry ? (entry[0] as Exclude<ConnectionProblem, 'outage'>) : null
}
