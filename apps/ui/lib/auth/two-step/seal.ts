import { createSealer } from '@/lib/crypto/seal'

// The hub raises a session with its recovery factor after a backup code, a passkey or the desktop
// hand-off, so a sealed secret that no longer opens closes all three. Its key is therefore one of its
// own, TWO_STEP_SEAL_KEY, which rotating the service key leaves alone.
const twoStepSealer = createSealer({ info: 'rerun two-step recovery', keyEnv: 'TWO_STEP_SEAL_KEY' })

export const sealSecret = twoStepSealer.seal
export const openSecret = twoStepSealer.open
export const opensSecret = twoStepSealer.opens
