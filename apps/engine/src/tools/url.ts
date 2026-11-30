import { isIPv4 } from 'node:net'
import { z } from 'zod'
import { assertPublicUrl, isHttpUrl } from '../lib/public-fetch.js'

export const PUBLIC_HTTP_URL_MESSAGE = 'only http and https URLs on public hosts are accepted'

export const publicHttpUrl = z.string().url().refine(isHttpUrl, { message: PUBLIC_HTTP_URL_MESSAGE })

// Judged by how the host is written, never by where it resolves: a public name pointing at
// 127.0.0.1 stays a public name that lies, and is refused.
export function isLoopbackSpelling(url: string): boolean {
    let hostname: string
    try {
        hostname = new URL(url).hostname
    } catch {
        return false
    }
    return hostname === 'localhost' || hostname === '[::1]' || (isIPv4(hostname) && hostname.startsWith('127.'))
}

// The browser opens the apps the coworker runs on its own machine, and public hosts.
export async function assertOpenableUrl(url: string): Promise<void> {
    if (isHttpUrl(url) && isLoopbackSpelling(url)) return
    await assertPublicUrl(url)
}
