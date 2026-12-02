import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/app/api/database.types'
import { markNeedsReconnect, pauseForRateLimit } from '../connections'
import { linkupApp } from '../registry'
import type { AppSlug } from '../types'
import { LinkupError } from './client'

type FailedCall = { slug: AppSlug; toolName: string; connection: { id: string; workspace_id: number; label: string | null } }

// What the coworker reads when a Linkup call fails, after acting on what the failure says of the
// account: a rest when Linkup asks it to slow down, a reconnect when it was signed out.
export async function linkupToolFailure(supabase: SupabaseClient<Database>, err: unknown, { slug, toolName, connection }: FailedCall): Promise<string> {
    const app = linkupApp(slug)
    if (!(err instanceof LinkupError)) {
        console.error(`[apps:${slug}] ${toolName} failed`, err)
        return `${app.providerLabel} is unavailable right now. Nothing was sent. Try again later.`
    }
    if (err.code === 'RATE_LIMITED') {
        await pauseForRateLimit(supabase, connection, slug)
        return `${app.providerLabel} asked this account to slow down. It rests for 24 hours: stop every ${app.providerLabel} action for today and tell the user.`
    }
    // Linkup's own word for a passing cut: retry later and do not re-link the number.
    if (err.code === 'ACCOUNT_INACTIVE' && err.subCode === 'NOT_CONNECTED') {
        return `${app.providerLabel} is reopening the connection of this account. Nothing was sent. Try again in a few minutes.`
    }
    const sessionClosed = app.sessionClosed?.(err) === true
    if (sessionClosed || err.code === 'ACCOUNT_INACTIVE' || err.code === 'INVALID_ACCOUNT') {
        await markNeedsReconnect(supabase, connection, slug, sessionClosed ? 'connection_closed' : err.code.toLowerCase())
        return `This ${app.providerLabel} account was signed out. The user has been asked to reconnect it. Nothing was sent.`
    }
    if (err.code === 'INVALID_PARAMS' || err.code === 'CHANNEL_ERROR') return `${app.providerLabel} refused: ${err.message}`
    if (err.code === 'INSUFFICIENT_CREDITS') {
        console.error(`[apps:${slug}] Linkup is out of credits`)
        return `${app.name} is out of credits for this action right now. Nothing was done. Tell the user and try again later.`
    }
    console.error(`[apps:${slug}] ${toolName} failed with ${err.code}`, err.message)
    return `${app.providerLabel} is unavailable right now. Nothing was sent. Try again later.`
}
