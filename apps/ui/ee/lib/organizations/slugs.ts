import { slugify } from '@/lib/slugify'

// The label of an organization's default address, `<slug>.rerun.work`. Mirrors the check of
// `organizations.slug`, minus a double dash: `xn--` is how a browser writes another alphabet.
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/
const MAX_SLUG_LENGTH = 40

// Addresses of ours, of the mail of the domain (`resend` and `rsend` carry the
// records Resend reads), and the ones a client would take for ours.
const RESERVED = new Set([
    'abuse', 'account', 'accounts', 'admin', 'administrator', 'affiliate', 'api', 'app', 'apps', 'assets', 'auth', 'autoconfig', 'autodiscover',
    'billing', 'blog', 'cdn', 'community', 'console', 'custom', 'dashboard', 'demo', 'dev', 'dns', 'docs', 'download', 'edge', 'email', 'engine', 'files', 'ftp',
    'help', 'hostmaster', 'hub', 'imap', 'info', 'internal', 'legal', 'local', 'localhost', 'login', 'logout', 'mail', 'mcp', 'media', 'mta-sts',
    'news', 'no-reply', 'noreply', 'notifications', 'ns1', 'ns2', 'oauth', 'organization', 'organizations', 'partners', 'pay', 'payment', 'payments', 'pop', 'postmaster', 'preview', 'prod', 'production',
    'public', 'resend', 'root', 'rsend', 'secure', 'security', 'send', 'sign-in', 'sign-up', 'signin', 'signup', 'smtp', 'sso', 'staging', 'static', 'status', 'stripe', 'support', 'system',
    'team', 'test', 'tests', 'trust', 'verify', 'webhook', 'webhooks', 'webmail', 'webmaster', 'work', 'www',
])
const RESERVED_FAMILY = /^(?:rerun|staging|test|edge|mx|ns)(?:-.*|\d*)$/

// Businesses whose name in an address is a phishing page waiting to happen (`paypal-login.rerun.work`):
// banks, payments, mail, the large platforms, tax and post offices. Anyone may sign up and pay for an
// address, so these are never handed out, alone or as a word of one.
const IMPERSONATED = new Set([
    'adobe', 'airbnb', 'ameli', 'amazon', 'amex', 'americanexpress', 'anthropic', 'apple', 'applepay', 'appstore', 'aws', 'azure', 'bankofamerica', 'barclays', 'binance', 'bnp', 'bnpparibas',
    'chase', 'chatgpt', 'citi', 'citibank', 'claude', 'coinbase', 'creditagricole', 'dhl', 'discord', 'docusign', 'dropbox', 'ebay', 'facebook', 'fedex', 'github', 'gmail', 'google', 'gouv', 'hmrc', 'hsbc',
    'icloud', 'impots', 'instagram', 'irs', 'kraken', 'laposte', 'ledger', 'linkedin', 'mastercard', 'metamask', 'microsoft', 'monzo', 'n26', 'netflix', 'office365', 'okta', 'openai',
    'outlook', 'paypal', 'revolut', 'salesforce', 'santander', 'shopify', 'skype', 'slack', 'snapchat', 'societegenerale', 'spotify', 'telegram', 'tiktok', 'twitter', 'uber', 'usps',
    'visa', 'wellsfargo', 'whatsapp', 'yahoo', 'youtube', 'zoom',
])
// Long enough that a word starting with it is the brand, not a coincidence (`paypallogin`).
const DISTINCT_PREFIX = 6

function impersonates(slug: string): boolean {
    const compact = slug.replaceAll('-', '')
    if (IMPERSONATED.has(compact) || slug.split('-').some(word => IMPERSONATED.has(word))) return true
    for (const brand of IMPERSONATED) if (brand.length >= DISTINCT_PREFIX && compact.startsWith(brand)) return true
    return false
}

export function isReservedSlug(slug: string): boolean {
    return RESERVED.has(slug) || RESERVED_FAMILY.test(slug) || impersonates(slug)
}

export type SlugProblem = 'invalid' | 'reserved'

export function slugProblem(slug: string): SlugProblem | null {
    if (!SLUG.test(slug) || slug.includes('--')) return 'invalid'
    return isReservedSlug(slug) ? 'reserved' : null
}

// What an organization's name becomes, or nothing when it cannot be one.
export function suggestSlug(name: string): string {
    const slug = slugify(name, { maxLength: MAX_SLUG_LENGTH })
    return slugProblem(slug) ? '' : slug
}
