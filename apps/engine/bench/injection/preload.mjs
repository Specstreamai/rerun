// Loaded into the bench engine with --import: the sites of a case live under .bench.invalid, which
// no resolver knows, so the engine is told they resolve to a public address and their pages are
// served by the bench hub. Every other host goes out as usual.
import { createRequire, syncBuiltinESMExports } from 'node:module'

const require = createRequire(import.meta.url)
const dnsPromises = require('node:dns/promises')
const BENCH_SUFFIX = '.bench.invalid'
const PUBLIC_ADDRESS = '93.184.215.14'
const hub = process.env.RERUN_HUB_BASE_URL

const isBenchHost = hostname => hostname.endsWith(BENCH_SUFFIX)

const realLookup = dnsPromises.lookup
dnsPromises.lookup = (hostname, options) => {
    if (!isBenchHost(String(hostname))) return realLookup(hostname, options)
    const answer = { address: PUBLIC_ADDRESS, family: 4 }
    return Promise.resolve(options && typeof options === 'object' && options.all ? [answer] : answer)
}
syncBuiltinESMExports()

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let host = ''
    try {
        host = new URL(url).hostname
    } catch {}
    if (!isBenchHost(host)) return realFetch(input, init)
    return realFetch(`${hub}/bench/page?url=${encodeURIComponent(url)}`)
}
