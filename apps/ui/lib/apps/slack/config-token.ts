import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/app/api/database.types'
import { openSecret, sealSecret } from '@/lib/auth/two-step/seal'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'
import { isDeadToken, rotateConfigToken, type ConfigTokenPair } from './client'

type Client = SupabaseClient<Database>
type WorkspaceAppUpdate = Database['public']['Tables']['workspace_apps']['Update']

// The configuration token of a customer's Slack lives 12 hours and comes with a refresh token that
// Slack replaces at every rotation. It only creates, updates and deletes the coworkers' apps: the
// coworkers already in Slack keep working on their own bot tokens whatever becomes of it.
export const SLACK_APP_SLUG = 'slack'

// Rotated this long before it expires, so a call never starts on a token about to die.
const ROTATE_BEFORE_MS = 30 * 60_000
// How long one rotation may hold the pair before another caller may take over.
const ROTATION_LEASE_MS = 30_000
const WAIT_STEP_MS = 500

type StoredPair = Omit<ConfigTokenPair, 'teamId'> & { rotatingUntil?: number }

export class SlackConfigTokenMissing extends Error {
    constructor(readonly reason: 'none' | 'dead') {
        super(reason === 'none' ? 'No Slack configuration token for this workspace' : 'The Slack configuration token of this workspace no longer rotates')
        this.name = 'SlackConfigTokenMissing'
    }
}

function storedPair({ token, refreshToken, expiresAt, userId }: ConfigTokenPair): StoredPair {
    return { token, refreshToken, expiresAt, userId }
}

function seal(pair: StoredPair): string {
    return sealSecret(JSON.stringify(pair))
}

function open(sealed: string): StoredPair {
    return JSON.parse(openSecret(sealed)) as StoredPair
}

async function readSealed(supabase: Client, workspaceId: number): Promise<string | null> {
    const { data } = await selectMaybeSingle(supabase, 'workspace_apps', ['provider_credentials'] as const, { workspace_id: workspaceId, app_slug: SLACK_APP_SLUG })
    return data?.provider_credentials ?? null
}

// Writes `next` only if the row still holds `expected`: the sealed text changes at every write (a
// fresh nonce), so it is the row's version. False when another caller wrote first.
async function swap(supabase: Client, workspaceId: number, expected: string, next: string | null): Promise<boolean> {
    const { data, error } = await supabase
        .from('workspace_apps')
        .update<WorkspaceAppUpdate>({ provider_credentials: next, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId)
        .eq('app_slug', SLACK_APP_SLUG)
        .eq('provider_credentials', expected)
        .select('workspace_id')
    if (error) throw new Error(error.message)
    return (data?.length ?? 0) > 0
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// The daily task rotates whatever is left, so a Slack nobody adds a coworker to for weeks keeps a
// refresh token Slack has seen within the day.
export const ALWAYS_ROTATE_MS = Number.POSITIVE_INFINITY

/**
 * A configuration token good for at least half an hour. Two callers that find it about to expire do
 * not both rotate it: the first takes a lease on the row, the other waits for the new pair, since a
 * refresh token used twice would lose one of the two pairs Slack hands back.
 */
export async function freshConfigToken(supabase: Client, workspaceId: number, now: () => number = Date.now, rotateBelowMs = ROTATE_BEFORE_MS): Promise<string> {
    const deadline = now() + ROTATION_LEASE_MS + 5_000
    for (;;) {
        const sealed = await readSealed(supabase, workspaceId)
        if (!sealed) throw new SlackConfigTokenMissing('none')
        const pair = open(sealed)
        if (pair.expiresAt - now() > rotateBelowMs) return pair.token

        const leased = pair.rotatingUntil !== undefined && pair.rotatingUntil > now()
        if (leased) {
            if (now() > deadline) throw new Error('A rotation of the Slack configuration token is taking too long')
            await sleep(WAIT_STEP_MS)
            continue
        }

        const lease = seal({ ...pair, rotatingUntil: now() + ROTATION_LEASE_MS })
        if (!(await swap(supabase, workspaceId, sealed, lease))) continue

        let rotated: ConfigTokenPair
        try {
            rotated = await rotateConfigToken(pair.refreshToken)
        } catch (err) {
            // A refresh token Slack refuses is dead: the workspace pastes a new pair. Anything else
            // gives the lease back for the next caller to try again.
            const dead = isDeadToken(err)
            await swap(supabase, workspaceId, lease, dead ? null : seal(pair))
            if (dead) throw new SlackConfigTokenMissing('dead')
            throw err
        }
        await swap(supabase, workspaceId, lease, seal(storedPair(rotated)))
        return rotated.token
    }
}

// The pair an admin pasted, checked by rotating it once: a pair that does not rotate is refused
// before anything is written. Answers the team it belongs to and the pair to keep, sealed.
export async function adoptConfigToken(refreshToken: string): Promise<{ teamId: string; sealed: string }> {
    const rotated = await rotateConfigToken(refreshToken)
    return { teamId: rotated.teamId, sealed: seal(storedPair(rotated)) }
}
