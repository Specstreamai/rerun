import { randomBytes } from 'crypto'
import { WEBHOOK_SECRET_PREFIX } from '@rerun/contracts'

import { createSealer } from '@/lib/crypto/seal'

// The secret is read back in clear to sign every POST and to show it to the admins, so it is sealed
// rather than hashed. WEBHOOK_SEAL_KEY lets an install rotate its service key without losing them.
export const webhookSecretSealer = createSealer({ info: 'rerun webhook signing secret', keyEnv: 'WEBHOOK_SEAL_KEY' })

export function generateWebhookSecret(): string {
    return `${WEBHOOK_SECRET_PREFIX}${randomBytes(24).toString('base64url')}`
}

export function webhookId(prefix: 'evt' | 'dl'): string {
    return `${prefix}_${randomBytes(12).toString('base64url')}`
}
