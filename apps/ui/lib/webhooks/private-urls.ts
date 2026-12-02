// A self-hosted install may post to its own network (ntfy on the LAN, a local n8n). Rerun Cloud
// never sets it: a URL that resolves to a private address would reach our own machines.
export function allowsPrivateWebhookUrls(): boolean {
    return process.env.RERUN_WEBHOOKS_PRIVATE_URLS === 'on'
}
