import { createHmac } from 'crypto'

// Stripe's scheme: the HMAC-SHA256 of `<unix seconds>.<raw body>` under the endpoint's secret, sent
// as `t=<unix seconds>,v1=<hex>`. The timestamp inside the signature lets a receiver refuse a replay.
export function webhookSignatureHeader(secret: string, timestamp: number, body: string): string {
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
    return `t=${timestamp},v1=${signature}`
}
