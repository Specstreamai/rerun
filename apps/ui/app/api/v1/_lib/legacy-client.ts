import { type AgentModels, type AgentView, type AiConnectionsView, type BoardAgent, type ClientPlatform, type ConversationMessage, COWORKER_COLORS, nearestHashedCoworkerColor, type Provider, quoteAsMarkdown, commonReasoningEffort } from '@rerun/contracts'
import { clientOf } from './client-platform'

// The builds already in people's hands parse `providerSchema` strictly: one provider they do not know
// anywhere in a response fails the whole parse, and with it as the machine's default that is every
// coworker's sheet. Until the build that knows a provider is the minimum, the routes those builds read
// leave it out. Each provider names, per platform, the env var holding its first build; unset, every
// build of that platform is treated as one that does not know it. A platform it does not name was
// born knowing it: the Android app came after OpenCode and custom endpoints, not after Grok.
const FIRST_BUILD_ENV: Partial<Record<Provider, Partial<Record<ClientPlatform, string>>>> = {
    opencode: { ios: 'MOBILE_IOS_OPENCODE_BUILD' },
    custom: { ios: 'MOBILE_IOS_CUSTOM_BUILD' },
    grok: { ios: 'MOBILE_IOS_GROK_BUILD', android: 'MOBILE_ANDROID_GROK_BUILD' },
}

const PROVIDERS_UNKNOWN_TO_LEGACY = Object.keys(FIRST_BUILD_ENV) as Provider[]

function firstBuild(name: string): number | null {
    const build = Number.parseInt(process.env[name] ?? '', 10)
    return Number.isInteger(build) && build > 0 ? build : null
}

// A request without the header is an old iOS build: only the app sends it, and only recent ones do.
export function clientKnowsProvider(req: Request, provider: Provider): boolean {
    const builds = FIRST_BUILD_ENV[provider]
    if (!builds) return true
    const client = clientOf(req)
    if (!client) return false
    const name = builds[client.platform]
    if (!name) return true
    const first = firstBuild(name)
    return first !== null && client.build >= first
}

function unknownTo(req: Request): ((provider: Provider | null | undefined) => boolean) | null {
    const unknown = new Set(PROVIDERS_UNKNOWN_TO_LEGACY.filter(provider => !clientKnowsProvider(req, provider)))
    return unknown.size ? provider => !!provider && unknown.has(provider) : null
}

export function aiConnectionsForClient(req: Request, view: AiConnectionsView): AiConnectionsView {
    const unknownToLegacy = unknownTo(req)
    if (!unknownToLegacy) return view
    return {
        ...view,
        connections: view.connections.filter(connection => !unknownToLegacy(connection.provider)),
        addable: view.addable.filter(entry => !unknownToLegacy(entry.provider)),
    }
}

export function agentModelsForClient(req: Request, models: AgentModels): AgentModels {
    const leveled = clientReadsDeepEfforts(req) || !models.pinned?.effort ? models : { ...models, pinned: { ...models.pinned, effort: commonReasoningEffort(models.pinned.effort) } }
    const unknownToLegacy = unknownTo(req)
    if (!unknownToLegacy) return leveled
    return { ...leveled, groups: leveled.groups.filter(group => !unknownToLegacy(group.provider)) }
}

// Both pairs are nullable already: an old build reads them as "follows the machine" and "not
// resolved yet", which is what it can show without knowing the provider.
export function agentViewForClient(req: Request, view: AgentView): AgentView {
    const agent = dressedForClient(req)(view.agent)
    const dressed = agent === view.agent ? view : { ...view, agent }
    const leveled = clientReadsDeepEfforts(req) || !dressed.detail?.config.effort ? dressed : { ...dressed, detail: { ...dressed.detail, config: { ...dressed.detail.config, effort: commonReasoningEffort(dressed.detail.config.effort) } } }
    const unknownToLegacy = unknownTo(req)
    if (!unknownToLegacy || !leveled.detail) return leveled
    return providersForLegacy(leveled, unknownToLegacy)
}

// A reasoning effort goes beyond high (xhigh, max, ultra) only since the builds these variables name:
// an older one parses it against low, medium and high, and one it does not know fails the coworker's
// sheet. It reads high instead, the deepest level it can show. Unset, no build of that platform reads one.
const FIRST_DEEP_EFFORT_BUILD_ENV: Record<ClientPlatform, string> = { ios: 'MOBILE_IOS_DEEP_EFFORT_BUILD', android: 'MOBILE_ANDROID_DEEP_EFFORT_BUILD' }

function clientReadsDeepEfforts(req: Request): boolean {
    return clientAtOrPast(req, FIRST_DEEP_EFFORT_BUILD_ENV)
}

function providersForLegacy(view: AgentView, unknownToLegacy: (provider: Provider | null | undefined) => boolean): AgentView {
    const { detail } = view
    if (!detail) return view
    const config = unknownToLegacy(detail.config.provider) ? { ...detail.config, provider: null, model: null } : detail.config
    const resolved = unknownToLegacy(detail.resolvedProvider) ? { resolvedProvider: null, resolvedModel: null } : {}
    return { ...view, detail: { ...detail, config, ...resolved } }
}

// A build marks a conversation of the Chief of Staff read as it shows it only since the one each
// variable names: an older one would keep every finished run of it unread in its inbox. Unset, no
// build of that platform does.
const FIRST_FOREMAN_RUNS_BUILD_ENV: Record<ClientPlatform, string> = { ios: 'MOBILE_IOS_FOREMAN_RUNS_BUILD', android: 'MOBILE_ANDROID_FOREMAN_RUNS_BUILD' }

export function clientReadsForemanRuns(req: Request): boolean {
    return clientAtOrPast(req, FIRST_FOREMAN_RUNS_BUILD_ENV)
}

function clientAtOrPast(req: Request, firstBuildEnv: Record<ClientPlatform, string>): boolean {
    const client = clientOf(req)
    if (!client) return false
    const firstBuild = Number.parseInt(process.env[firstBuildEnv[client.platform]] ?? '', 10)
    return Number.isInteger(firstBuild) && firstBuild > 0 && client.build >= firstBuild
}

// A look's colour is any `#rrggbb` only since the builds these variables name: an older one parses
// it against the eight colours a coworker is hashed to, and one it does not know fails its whole
// board. It gets the closest of those eight instead. Unset, no build of that platform reads one.
const FIRST_FREE_COLOR_BUILD_ENV: Record<ClientPlatform, string> = { ios: 'MOBILE_IOS_FREE_COLOR_BUILD', android: 'MOBILE_ANDROID_FREE_COLOR_BUILD' }

const HASHED_COLORS = new Set<string>(COWORKER_COLORS)

function clientReadsFreeColors(req: Request): boolean {
    return clientAtOrPast(req, FIRST_FREE_COLOR_BUILD_ENV)
}

function withHashedColor(agent: BoardAgent): BoardAgent {
    const { look } = agent
    if (!look || HASHED_COLORS.has(look.color)) return agent
    return { ...agent, look: { ...look, color: nearestHashedCoworkerColor(look.color) } }
}

// A coworker's sticker is drawn by the app only since the builds these variables name: an older one
// would carry a picture of up to 24 KB per coworker on every list for nothing. Unset, no build of that
// platform gets one.
const FIRST_STICKER_BUILD_ENV: Record<ClientPlatform, string> = { ios: 'MOBILE_IOS_STICKER_BUILD', android: 'MOBILE_ANDROID_STICKER_BUILD' }

function withoutSticker(agent: BoardAgent): BoardAgent {
    if (!agent.look?.sticker) return agent
    const { eyes, mouth, color, material } = agent.look
    return { ...agent, look: { eyes, mouth, color, ...(material && { material }) } }
}

function dressedForClient(req: Request): (agent: BoardAgent) => BoardAgent {
    const sticker = clientAtOrPast(req, FIRST_STICKER_BUILD_ENV)
    const freeColor = clientReadsFreeColors(req)
    return agent => {
        const drawn = sticker ? agent : withoutSticker(agent)
        return freeColor ? drawn : withHashedColor(drawn)
    }
}

export function boardAgentsForClient(req: Request, agents: BoardAgent[]): BoardAgent[] {
    return agents.map(dressedForClient(req))
}

// A reply quotes a passage in a block at the head of its text only since the builds these variables
// name: an older one would show the block's tags in the bubble. It gets the passage as a markdown quote
// instead. Unset, no build of that platform reads one.
const FIRST_QUOTE_BUILD_ENV: Record<ClientPlatform, string> = { ios: 'MOBILE_IOS_QUOTE_BUILD', android: 'MOBILE_ANDROID_QUOTE_BUILD' }

const withQuoteAsMarkdown = (message: ConversationMessage): ConversationMessage =>
    message.role === 'user' ? { ...message, parts: message.parts.map(part => (part.type === 'text' && typeof part.text === 'string' ? { ...part, text: quoteAsMarkdown(part.text) } : part)) } : message

export function messagesForClient(req: Request, messages: ConversationMessage[]): ConversationMessage[] {
    return clientAtOrPast(req, FIRST_QUOTE_BUILD_ENV) ? messages : messages.map(withQuoteAsMarkdown)
}
