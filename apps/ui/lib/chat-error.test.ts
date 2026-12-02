import { englishTranslator } from '@/lib/i18n/english-translator'
import { loadMessages } from '@rerun/i18n/messages'
import { createTranslator } from 'use-intl'
import { describe, expect, it } from 'vitest'
import { chatErrorTitle as titleIn, classifyChatError, describeSubscriptionLimit, friendlyError as friendlyIn, isBudgetExhausted, stripErrorPrefix, installInFlightOf, isAnthropicKeyNotScoped, subscriptionLimitMessage, subscriptionLimitTitle, teammateRunOf, unwrapChatError, type ChatErrorKind, type SubscriptionLimit } from './chat-error'

const english = englishTranslator('chatErrors')
const french = createTranslator({ locale: 'fr', messages: await loadMessages('fr'), namespace: 'chatErrors' })
const friendlyError = (message: string) => friendlyIn(message, english)
const chatErrorTitle = (kind: ChatErrorKind, message: string) => titleIn(kind, message, english)
// What a Claude plan without usage credits answers for a `[1m]` model (RER-485).
const CLAUDE_1M_REFUSED = 'AI_APICallError: API Error: Usage credits required for 1M context · turn on usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message (they take effect in a new session)'

describe('unwrapChatError', () => {
    it('reads the error field of a JSON envelope', () => {
        expect(unwrapChatError('{"error":"Engine error: 502 upstream down"}')).toBe('Engine error: 502 upstream down')
    })

    it('keeps a plain message as-is', () => {
        expect(unwrapChatError('Failed to fetch')).toBe('Failed to fetch')
    })

    it('keeps a JSON body that carries no error field', () => {
        expect(unwrapChatError('{"status":"ko"}')).toBe('{"status":"ko"}')
    })

    it('keeps a truncated JSON body', () => {
        expect(unwrapChatError('{"error":"Engine err')).toBe('{"error":"Engine err')
    })

    it('normalizes an absent message to an empty string', () => {
        expect(unwrapChatError(undefined)).toBe('')
        expect(unwrapChatError('   ')).toBe('')
    })

    it('preserves the budget marker for isBudgetExhausted', () => {
        expect(isBudgetExhausted(unwrapChatError('{"error":"rerun_budget_exhausted"}'))).toBe(true)
    })
})

describe('machine errors', () => {
    it('names the machine, not the model, when its memory or disk ran out or the engine measured it too busy', () => {
        expect(classifyChatError('Command stopped: the memory of the machine is full (limit 6.8 GB).')).toBe('machine_memory')
        expect(classifyChatError('spawn ENOMEM')).toBe('machine_memory')
        expect(classifyChatError('The disk of the machine is full: nothing more can be saved until space is freed.')).toBe('machine_disk')
        expect(classifyChatError('SQLITE_FULL: database or disk is full')).toBe('machine_disk')
        expect(classifyChatError("ENOSPC: System limit for number of file watchers reached, watch '/home/rerun/app'")).toBe('generic')
        expect(classifyChatError('The machine was too busy to finish this request in time: too much runs on it at once.')).toBe('machine_busy')
        expect(classifyChatError('rerun-engine POST /agents/a1/chat failed: 503 {"error":"The credentials of this engine are sealed and the app has not handed their key yet.","code":"secrets_locked"}')).toBe('machine_starting')
        expect(classifyChatError('Cannot connect to API: Headers Timeout Error')).toBe('generic')
        expect(classifyChatError('TypeError: fetch failed (UND_ERR_BODY_TIMEOUT: Body Timeout Error)')).toBe('generic')
        expect(classifyChatError('The provider is overloaded')).toBe('overloaded')
    })
})

describe('friendlyError', () => {
    it('falls back to a generic message when the error carries no text', () => {
        expect(friendlyError('')).toBe('Something went wrong. Try sending your message again.')
    })

    it('humanizes the budget marker', () => {
        expect(friendlyError('rerun_budget_exhausted')).toContain('Rerun credits used up')
    })

    it('passes any other message through', () => {
        expect(friendlyError('Missing message text')).toBe('Missing message text')
    })

    it('drops the AI SDK class name the engine stored', () => {
        expect(friendlyError('AI_APICallError: fetch failed')).toBe('fetch failed')
    })
})

describe('stripErrorPrefix', () => {
    it('removes the class name String(error) put in front', () => {
        expect(stripErrorPrefix('AI_APICallError: fetch failed')).toBe('fetch failed')
        expect(stripErrorPrefix('Error: ECONNRESET')).toBe('ECONNRESET')
        expect(stripErrorPrefix('Error: {"type":"error","status":400,"error":{"message":"The model is gone."}}')).toBe('The model is gone.')
    })

    it('leaves a message that never had one', () => {
        expect(stripErrorPrefix('Missing message text')).toBe('Missing message text')
    })
})

describe('classifyChatError', () => {
    // The engine flattens the provider error into `runs.error`, so these are the strings the two
    // CLI providers actually produce when a subscription runs out or a login expires.
    it('recognises a spent subscription from either CLI', () => {
        expect(classifyChatError('Error: Claude AI usage limit reached|1750000000')).toBe('usage_limit')
        expect(classifyChatError('Error: usage_limit_exceeded')).toBe('usage_limit')
    })

    // Claude Code stopped saying "usage limit" and now names the window that ran out. Without these
    // the sentence fell through to `generic` and the chat printed the raw provider stack.
    it('recognises every window claude code names', () => {
        expect(classifyChatError("AI_APICallError: You've hit your session limit · resets 3pm")).toBe('usage_limit')
        expect(classifyChatError("AI_APICallError: You've hit your weekly limit · resets Nov 20, 3pm")).toBe('usage_limit')
        expect(classifyChatError("AI_APICallError: You've hit your Opus limit · resets 3pm")).toBe('usage_limit')
        expect(classifyChatError("AI_APICallError: You've hit your Sonnet limit")).toBe('usage_limit')
    })

    it('recognises a connection that needs signing in again', () => {
        expect(classifyChatError('LoadAPIKeyError: Authentication failed. Ensure Codex CLI is logged in.')).toBe('unauthorized')
        expect(classifyChatError('AI_LoadAPIKeyError: Failed to authenticate. API Error: 401 Invalid bearer token')).toBe('unauthorized')
        expect(classifyChatError('OAuth token has expired or been revoked (401).')).toBe('unauthorized')
        expect(classifyChatError('No auth credentials found')).toBe('unauthorized')
        expect(classifyChatError('AI_LoadAPIKeyError: Failed to authenticate. API Error: 401 OAuth access token has been revoked.')).toBe('unauthorized')
    })

    // OpenRouter's sentence when the model provider behind it refuses the request: the same request
    // fails the same way on every retry, so the run stopped as `generic` with nothing to click.
    it('recognises a request the model provider refused', () => {
        expect(classifyChatError('AI_APICallError: Provider returned error')).toBe('provider_error')
        expect(classifyChatError('ProviderRefusedError: Provider returned error: tools.0.custom.input_schema: invalid')).toBe('provider_error')
    })

    // A custom endpoint (xAI here) answering 402 for its own account: the notice reads the server's own
    // sentence, and a "402" inside it (a team id) is not the Rerun credit.
    it('tells a custom endpoint 402 apart from the Rerun credit', () => {
        const spentAtXai = 'AI_APICallError: Custom endpoint refused the request: Your team 4021a7 has either used all available credits or reached its monthly spending limit.'
        expect(classifyChatError(spentAtXai)).toBe('generic')
        expect(friendlyError(spentAtXai)).toBe('Custom endpoint refused the request: Your team 4021a7 has either used all available credits or reached its monthly spending limit.')
        expect(classifyChatError('AI_APICallError: Custom endpoint refused the request: Payment Required')).toBe('generic')
        expect(classifyChatError('AI_APICallError: Payment Required')).toBe('budget')
        expect(classifyChatError('rerun_budget_exhausted')).toBe('budget')
    })

    // RER-138: an OpenAI refusal quotes item ids in hex, and one of them held "402". The chat showed
    // the Rerun credit notice to someone running on their own OpenAI key.
    it('reads a 402 only as a status, never inside an id or a message index', () => {
        const refusal = "ProviderRefusedError: Provider returned error: Item 'fc_033c4a0c6a47b33a006afbf402050887d289123a4d7a05bdf3' of type 'function_call' was provided without its required 'reasoning' item: 'rs_033c4a0c6a47b33a006afbf3fd0c0c87d29fd7d570d1efe98b'."
        expect(classifyChatError(refusal)).toBe('provider_error')
        expect(classifyChatError('ProviderRefusedError: Provider returned error: messages.402.content.0: text content blocks must be non-empty')).toBe('provider_error')
        expect(classifyChatError('AI_APICallError: 402 Payment Required')).toBe('budget')
        expect(classifyChatError('Engine error: the hub answered 402.')).toBe('budget')
    })

    // Anthropic refusing a signed thinking block the engine replayed against another tool list. It
    // reads "Provider returned error" too, but switching models does not help: a fresh run does.
    it('tells a rejected thinking replay apart from a refusal', () => {
        const fromApi = 'ProviderRefusedError: Provider returned error: messages.25.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. The `tools` list differs from the one this block was created with.'
        const pastedWithoutBackticks = 'ProviderRefusedError: Provider returned error: messages.402.content.0: Invalid signature in thinking block. The block is bound to a different conversation.'
        expect(classifyChatError(fromApi)).toBe('thinking_replay')
        expect(classifyChatError(pastedWithoutBackticks)).toBe('thinking_replay')
        expect(chatErrorTitle('thinking_replay', fromApi)).toBe('The run could not continue')
        expect(friendlyError(fromApi)).toContain('switching models will not help')
    })

    // The engine keeps the provider's reason in the run's error for the logs; the chat says what to do.
    it('tells the user a refusal will repeat, without the technical reason', () => {
        const message = friendlyError('ProviderRefusedError: Provider returned error: tools.0.custom.input_schema: invalid')
        expect(message).toContain('sending it again will get the same answer')
        expect(message).not.toContain('input_schema')
    })

    // Codex's own sentence when the model has no room for the request: it used to fall through to
    // `generic`, a notice with nothing to click.
    it('recognises a model at capacity as an overloaded provider', () => {
        expect(classifyChatError('Error: Selected model is at capacity. Please try a different model.')).toBe('overloaded')
        expect(classifyChatError('Error: exceeded retry limit, last status: 429 Too Many Requests')).toBe('overloaded')
        expect(classifyChatError('Message failed: AI_RetryError: Failed after 3 attempts. Last error: This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.')).toBe('overloaded')
    })

    // The engine codes it `provider_context_window`, but what reaches the chat is the provider's
    // sentence. It used to fall through to `generic` and get offered a retry that hits the same wall.
    it('recognises a conversation that no longer fits the model', () => {
        expect(classifyChatError('AI_APICallError: prompt is too long: 213456 tokens > 200000 maximum')).toBe('context_window')
        expect(classifyChatError('Error: This request exceeds the context window of the model.')).toBe('context_window')
        expect(friendlyError('AI_APICallError: prompt is too long: 213456 tokens > 200000 maximum')).toContain('larger context window')
    })

    it('tells a model at capacity apart from an overloaded provider', () => {
        expect(friendlyError('Error: Selected model is at capacity. Please try a different model.')).toBe('This model has no room right now. Try again in a moment or pick another model.')
        expect(friendlyError('Error: exceeded retry limit, last status: 429 Too Many Requests')).toBe('The provider is overloaded right now. Try again in a moment.')
    })

    it('recognises a run a restart cut short', () => {
        expect(classifyChatError('interrupted: engine restarted')).toBe('interrupted')
    })

    it('recognises a run whose Claude sign-in the engine renewed under it', () => {
        expect(classifyChatError('ClaudeSignInRenewedError: interrupted: Claude sign-in renewed during the run')).toBe('interrupted')
        expect(friendlyError('ClaudeSignInRenewedError: interrupted: Claude sign-in renewed during the run')).toContain('cut off')
    })

    it('recognises the conversation the engine refused to take a second run on', () => {
        expect(classifyChatError('run_in_flight')).toBe('run_in_flight')
    })

    it('leaves anything it does not know as generic', () => {
        expect(classifyChatError('Error: ECONNRESET')).toBe('generic')
        expect(classifyChatError('')).toBe('generic')
    })
})

describe('friendlyError, beyond the budget', () => {
    it('replaces a classified provider stack with something actionable', () => {
        expect(friendlyError('Error: Claude AI usage limit reached|1750000000')).toContain('Your Claude plan')
        expect(friendlyError('interrupted: engine restarted')).toContain('cut off')
    })

    it('passes an unrecognised message through, minus the class name', () => {
        expect(friendlyError('Error: ECONNRESET')).toBe('ECONNRESET')
    })
})

describe('describeSubscriptionLimit', () => {
    it('names the claude window that ran out', () => {
        expect(describeSubscriptionLimit("You've hit your session limit · resets 3pm")).toEqual({ plan: 'claude', scope: 'session', resetsAt: '3pm' })
        expect(describeSubscriptionLimit("You've hit your weekly limit")).toEqual({ plan: 'claude', scope: 'weekly' })
        expect(describeSubscriptionLimit("You've hit your Opus limit")).toEqual({ plan: 'claude', scope: 'model', modelName: 'Opus' })
    })

    // codex throws its server's message away and keeps only the raw finish reason, which is exactly
    // what tells the two CLIs apart: claude-code never emits that marker.
    it('reads a bare codex finish reason as the ChatGPT plan', () => {
        expect(describeSubscriptionLimit('Error: usage_limit_exceeded')).toEqual({ plan: 'chatgpt', scope: 'session' })
    })

    // The sentences real boxes failed on, none of which the chat used to name.
    it('names a model the plan does not include', () => {
        expect(describeSubscriptionLimit('AI_APICallError: Fable 5.1 requires usage credits. Switch to another model to continue.')).toEqual({ plan: 'claude', scope: 'not_in_plan', modelName: 'Fable 5.1' })
        expect(classifyChatError(CLAUDE_1M_REFUSED)).toBe('usage_limit')
        expect(describeSubscriptionLimit(CLAUDE_1M_REFUSED)).toEqual({ plan: 'claude', scope: 'not_in_plan' })
        expect(describeSubscriptionLimit('Error: {"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6-astra\' model is not supported when using Codex with a ChatGPT account."}}')).toEqual({
            plan: 'chatgpt',
            scope: 'not_in_plan',
            modelName: 'GPT-6 Astra',
        })
    })

    it('tells spent credits and an organization cap apart from a usage window', () => {
        expect(describeSubscriptionLimit("AI_APICallError: You're out of usage credits. Switch to another model to continue.")).toEqual({ plan: 'claude', scope: 'credits' })
        expect(describeSubscriptionLimit("AI_APICallError: You've hit your org's monthly spend limit · ask your admin to raise it · your session limit resets 3pm")).toEqual({ plan: 'claude', scope: 'spend' })
    })

    it('keeps the time the plan refills', () => {
        expect(describeSubscriptionLimit("AI_APICallError: You've hit your weekly limit · resets Oct 12, 3am (UTC)")).toEqual({ plan: 'claude', scope: 'weekly', resetsAt: 'Oct 12, 3am (UTC)' })
        expect(describeSubscriptionLimit("Error: You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 4:44 PM.")).toEqual({
            plan: 'chatgpt',
            scope: 'session',
            resetsAt: '4:44 PM',
        })
        expect(friendlyError("AI_APICallError: You've hit your session limit · resets 6:50pm (UTC)")).toContain('It refills at 6:50pm (UTC)')
    })

    // What an OpenAI API key with no credits left stores as the run's error (RER-106).
    it('names an OpenAI API account out of credits', () => {
        const noCredits = 'You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.'
        expect(classifyChatError(noCredits)).toBe('usage_limit')
        expect(describeSubscriptionLimit(noCredits)).toEqual({ plan: 'openai', scope: 'credits' })
        expect(chatErrorTitle('usage_limit', noCredits)).toBe('OpenAI API credits used up')
        expect(friendlyError(noCredits)).toBe('Your OpenAI API account has no credits left. Add credits on platform.openai.com, or switch this coworker to another model.')
    })

    // What the engine stores once it read `insufficient_quota` off OpenAI's older wording.
    it('names OpenAI on the sentence the engine stores', () => {
        const stored = 'OpenAiCreditsError: OpenAI API credits used up: You exceeded your current quota, please check your plan and billing details.'
        expect(classifyChatError(stored)).toBe('usage_limit')
        expect(describeSubscriptionLimit(stored)).toEqual({ plan: 'openai', scope: 'credits' })
        expect(chatErrorTitle('usage_limit', stored)).toBe('OpenAI API credits used up')
    })

    // What an Anthropic API key on an account with no credit stored as the run's error (RER-124),
    // before and after the engine read it as a spent quota.
    it('names an Anthropic API account out of credits', () => {
        const noCredit = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
        for (const stored of [`Message failed: ProviderRefusedError: Provider returned error: ${noCredit}`, `Message failed: AI_APICallError: ${noCredit}`]) {
            expect(classifyChatError(stored)).toBe('usage_limit')
            expect(describeSubscriptionLimit(stored)).toEqual({ plan: 'anthropic', scope: 'credits' })
            expect(chatErrorTitle('usage_limit', stored)).toBe('Anthropic API credits used up')
            expect(friendlyError(stored)).toBe('Your Anthropic API account has no credits left. Add credits in the Anthropic Console under Billing, or switch this coworker to another model.')
        }
    })

    // An Anthropic key made for every workspace of its organization, which no run can use (RER-124).
    it('says an Anthropic key scoped to no workspace has to be replaced', () => {
        const stored = 'Message failed: ProviderRefusedError: Provider returned error: This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.'
        expect(classifyChatError(stored)).toBe('unauthorized')
        expect(chatErrorTitle('unauthorized', stored)).toBe('Anthropic key not tied to a workspace')
        expect(friendlyError(stored)).toBe('This key works across every workspace of its Anthropic organization. Create a key inside one workspace in the Anthropic Console, then reconnect.')
        expect(isAnthropicKeyNotScoped('unauthorized', stored)).toBe(true)
        expect(isAnthropicKeyNotScoped('unauthorized', 'AI_APICallError: invalid x-api-key')).toBe(false)
    })

    // What the engine stores for a Codex run whose ChatGPT workspace, not the Rerun one, cannot spend (RER-249).
    it('names a ChatGPT workspace out of credits', () => {
        for (const sentence of ['Your workspace is out of credits. Add credits to continue.', 'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.']) {
            const stored = `ChatGptWorkspaceError: ChatGPT workspace limit reached: ${sentence}`
            expect(classifyChatError(stored)).toBe('usage_limit')
            expect(describeSubscriptionLimit(stored)).toEqual({ plan: 'chatgpt', scope: 'credits' })
            expect(chatErrorTitle('usage_limit', stored)).toBe('ChatGPT usage credits used up')
            expect(friendlyError(stored)).toBe('Your ChatGPT workspace has no credits left. Add credits in ChatGPT or ask its owner to, or switch this coworker to another model.')
        }
    })

    it('names a ChatGPT workspace at its spend cap', () => {
        for (const sentence of ['You hit your spend cap set in your workspace. Increase your spend cap to continue.', 'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.']) {
            const stored = `ChatGptWorkspaceError: ChatGPT workspace limit reached: ${sentence}`
            expect(classifyChatError(stored)).toBe('usage_limit')
            expect(describeSubscriptionLimit(stored)).toEqual({ plan: 'chatgpt', scope: 'spend' })
            expect(chatErrorTitle('usage_limit', stored)).toBe('ChatGPT spend limit reached')
            expect(friendlyError(stored)).toBe('Your ChatGPT workspace has reached its spend cap. Its owner can raise it; switch this coworker to another model in the meantime.')
        }
    })

    it('does not send an endpoint quoting Codex to ChatGPT, whatever its status', () => {
        for (const message of ['AI_APICallError: Your workspace is out of credits. Add credits to continue.', 'Error: Custom endpoint refused the request: Your workspace is out of credits. Add credits to continue.', 'AI_APICallError: You hit your spend cap set in your workspace. Increase your spend cap to continue.']) {
            expect(classifyChatError(message)).toBe('usage_limit')
            expect(describeSubscriptionLimit(message).plan).toBeNull()
            expect(chatErrorTitle('usage_limit', message)).toBe('Usage limit reached')
        }
    })

    it('does not send an OpenAI-compatible gateway out of credits to OpenAI', () => {
        for (const message of ['AI_APICallError: You have no credits remaining on this gateway.', 'Provider returned error: {"error":{"code":"insufficient_quota","message":"Quota used"}}']) {
            expect(classifyChatError(message)).toBe('usage_limit')
            expect(describeSubscriptionLimit(message).plan).toBeNull()
        }
    })

    it('falls back to a plan-less description when nothing names a vendor', () => {
        expect(describeSubscriptionLimit('Error: quota exceeded')).toEqual({ plan: null, scope: 'session' })
    })

    it('says whose plan is out rather than "this subscription"', () => {
        expect(friendlyError("AI_APICallError: You've hit your session limit · resets 3pm")).toContain('Your Claude plan')
        expect(friendlyError('Error: usage_limit_exceeded')).toContain('Your ChatGPT plan')
    })
})

// The engine rewrites OpenCode's refusals into these sentences: OpenCode's own say neither which plan
// nor which window ran out.
describe('OpenCode limits', () => {
    const credits = 'AI_APICallError: OpenCode Console credits used up: Insufficient account funds'
    const goWeekly = 'AI_APICallError: OpenCode Go limit reached: weekly window · resets Nov 6, 3:00 PM UTC'

    it('reads as a usage limit, never as the Rerun budget, and names OpenCode', () => {
        expect(classifyChatError(credits)).toBe('usage_limit')
        expect(classifyChatError(goWeekly)).toBe('usage_limit')
        expect(chatErrorTitle('usage_limit', credits)).toBe('OpenCode credits used up')
        expect(friendlyError(credits)).toBe('No Console credits left. Add credits on opencode.ai, or pick a Go model to keep going.')
    })

    // A Console model is often a Claude: the OpenCode rule runs before the "claude" one.
    it('names OpenCode on a Console Claude model', () => {
        const onClaude = `${credits} (console/claude-sonnet-5-5)`
        expect(describeSubscriptionLimit(onClaude)).toEqual({ plan: 'opencode', scope: 'credits' })
        expect(friendlyError(onClaude)).not.toContain('Claude plan')
    })

    it('names the Go window that ran out, and when it comes back', () => {
        expect(describeSubscriptionLimit(goWeekly)).toEqual({ plan: 'opencode', scope: 'weekly', resetsAt: 'Nov 6, 3:00 PM UTC' })
        expect(chatErrorTitle('usage_limit', goWeekly)).toBe('OpenCode Go weekly limit reached')
        expect(friendlyError(goWeekly)).toContain('reached its weekly limit. It resets Nov 6, 3:00 PM UTC')
        expect(describeSubscriptionLimit('OpenCode Go limit reached: monthly window')).toEqual({ plan: 'opencode', scope: 'monthly' })
        expect(friendlyError('OpenCode Go limit reached: 5-hour window')).toContain('its 5-hour limit')
    })
})

// What the engine writes in place of xAI's refusals, whose body names the account's team.
describe('Grok limits', () => {
    const weekly = 'AI_APICallError: Grok weekly limit reached · resets Nov 30, 2:53 PM UTC'
    const noSubscription = 'AI_APICallError: No Grok subscription on this xAI account'
    const notInPlan = 'AI_APICallError: Grok plan does not include `grok-4.7`'

    it('reads the week spent as a usage limit of the Grok plan, with its reset', () => {
        expect(classifyChatError(weekly)).toBe('usage_limit')
        expect(describeSubscriptionLimit(weekly)).toEqual({ plan: 'grok', scope: 'weekly', resetsAt: 'Nov 30, 2:53 PM UTC' })
        expect(chatErrorTitle('usage_limit', weekly)).toBe('Grok weekly limit reached')
        expect(friendlyError(weekly)).toBe('Your Grok plan has reached its weekly limit. It resets Nov 30, 2:53 PM UTC; switch this coworker to another model until then.')
    })

    it('reads an account with no Grok plan as one to subscribe, never as a wait', () => {
        expect(classifyChatError(noSubscription)).toBe('usage_limit')
        expect(describeSubscriptionLimit(noSubscription)).toEqual({ plan: 'grok', scope: 'no_subscription' })
        expect(chatErrorTitle('usage_limit', noSubscription)).toBe('No Grok subscription')
        expect(friendlyError(noSubscription)).toBe('This xAI account has no Grok subscription that includes Grok Build. Subscribe on grok.com, or switch this coworker to another provider.')
    })

    it('names the model the Grok plan does not serve', () => {
        expect(classifyChatError(notInPlan)).toBe('usage_limit')
        expect(describeSubscriptionLimit(notInPlan)).toEqual({ plan: 'grok', scope: 'not_in_plan', modelName: 'Grok 4.7' })
        expect(chatErrorTitle('usage_limit', notInPlan)).toBe("Grok 4.7 isn't in your Grok plan")
    })

    it('leaves a Grok model on OpenRouter to the generic rules', () => {
        expect(describeSubscriptionLimit('Provider returned error: x-ai/grok-4.7 is overloaded').plan).not.toBe('grok')
    })
})

// What OpenCode answers an account whose settings or plan turn a Go model away, as the engine stores it
// (RER-139). The generic "switch to another model" sent people round every model of the catalog.
describe('OpenCode account refusals', () => {
    const region = 'ProviderRefusedError: Provider returned error: This OpenCode Go model is hosted outside Europe and the United States. Select Global at https://opencode.ai/console/org_X/settings/privacy#regions to use it.'
    const training = 'ProviderRefusedError: Provider returned error: This OpenCode Go model trains on request data. Turn on "Allow paid endpoints that train on request data" at https://opencode.ai/console/org_X/settings/privacy#training to use it.'
    const noGo = 'AI_APICallError: An active OpenCode Go subscription is required to use OpenCode Go models.'
    const genericRefusal = 'The model provider refused this request, and sending it again will get the same answer. Switch to another model to keep going.'

    it('names the privacy setting that blocks the model, and keeps the switch to another model', () => {
        expect(classifyChatError(region)).toBe('provider_error')
        expect(chatErrorTitle('provider_error', region)).toBe('Blocked by your OpenCode settings')
        expect(friendlyError(region)).toBe('Your OpenCode account only allows models hosted in Europe and the United States. Select Global under Privacy in the OpenCode console, or pick another model.')
        expect(chatErrorTitle('provider_error', training)).toBe('Blocked by your OpenCode settings')
        expect(friendlyError(training)).toBe('Your OpenCode account turns away models that train on what they are sent. Allow them under Privacy in the OpenCode console, or pick another model.')
    })

    it('reads a key without Go as a plan that does not include the model, not as a retry', () => {
        expect(classifyChatError(noGo)).toBe('usage_limit')
        expect(describeSubscriptionLimit(noGo)).toEqual({ plan: 'opencode', scope: 'not_in_plan' })
        expect(chatErrorTitle('usage_limit', noGo)).toBe('No OpenCode Go subscription')
        expect(friendlyError(noGo)).toBe('This OpenCode key has no active Go subscription, so every Go model is refused, free ones included. Subscribe to OpenCode Go, or pick a Console model or another provider.')
    })

    it('leaves any other refusal on the generic copy', () => {
        const other = 'ProviderRefusedError: Provider returned error: Upstream request failed: [invalid_request_error] Invalid request'
        expect(chatErrorTitle('provider_error', other)).toBe('The model could not answer')
        expect(friendlyError(other)).toBe(genericRefusal)
    })
})

describe('chatErrorTitle', () => {
    const titleOf = (message: string) => chatErrorTitle(classifyChatError(message), message)

    it('names an expired OAuth token as a signed-out connection', () => {
        expect(titleOf('AI_LoadAPIKeyError: Failed to authenticate. API Error: 401 OAuth access token has expired.')).toBe('Connection signed out')
    })

    it('names the plan and window of a spent subscription', () => {
        expect(titleOf("AI_APICallError: You've hit your session limit · resets 3pm")).toBe('Claude session limit reached')
    })

    it('names the model a plan does not include', () => {
        expect(titleOf('AI_APICallError: Fable 5.1 requires usage credits. Switch to another model to continue.')).toBe("Fable 5.1 isn't in your Claude plan")
        expect(titleOf(CLAUDE_1M_REFUSED)).toBe('Model not in your Claude plan')
    })

    it('says the model could not answer when its provider refused the request', () => {
        expect(titleOf('AI_APICallError: Provider returned error')).toBe('The model could not answer')
    })

    it('says the model is at capacity rather than the whole provider overloaded', () => {
        expect(titleOf('Error: Selected model is at capacity. Please try a different model.')).toBe('Model at capacity')
        expect(titleOf('Error: exceeded retry limit, last status: 429 Too Many Requests')).toBe('Provider overloaded')
    })

    it('names a conversation that outgrew the model', () => {
        expect(titleOf('AI_APICallError: prompt is too long: 213456 tokens > 200000 maximum')).toBe('Conversation too long')
    })

    it('gives a generic error no headline of its own', () => {
        expect(titleOf('AI_APICallError: Connection closed by the provider before the turn started.')).toBeNull()
    })
})

describe('teammateRunOf', () => {
    it('names the run a teammate holds the conversation with', () => {
        expect(teammateRunOf('{"error":"run_in_flight","runId":"r1","startedAt":null,"heldByTeammate":true}')).toEqual({ runId: 'r1' })
    })

    it('is null for a run this person started, and for anything that is not that refusal', () => {
        expect(teammateRunOf('{"error":"run_in_flight","runId":"r1","heldByTeammate":false}')).toBeNull()
        expect(teammateRunOf('Failed to fetch')).toBeNull()
    })
})

describe('installInFlightOf', () => {
    it('names the conversation the install already runs in', () => {
        expect(installInFlightOf('{"error":"install_in_flight","sessionId":"s1"}')).toEqual({ sessionId: 's1' })
    })

    it('is null for any other refusal', () => {
        expect(installInFlightOf('{"error":"run_in_flight","runId":"r1"}')).toBeNull()
        expect(installInFlightOf('{"error":"install_in_flight","sessionId":null}')).toBeNull()
        expect(installInFlightOf('Failed to fetch')).toBeNull()
    })
})

describe('a conversation the coworker cannot reach', () => {
    it('is classified from the hub code and from the engine sentence', () => {
        expect(classifyChatError(unwrapChatError('{"error":"session_not_found"}'))).toBe('session_gone')
        expect(classifyChatError('Engine error: 404 {"error":"session not found for this agent"}')).toBe('session_gone')
    })

    it('says what happened instead of quoting the engine', () => {
        const message = unwrapChatError('{"error":"session_not_found"}')
        expect(chatErrorTitle('session_gone', message)).toBe('Conversation unavailable')
        expect(friendlyError(message)).toMatch(/Start a new conversation/)
    })
})

// Every sentence as it read before it moved to the catalog: the English must not change.
describe('the English copy of a spent subscription', () => {
    const cases: [SubscriptionLimit, string, string][] = [
        [{ plan: 'opencode', scope: 'credits' }, 'OpenCode credits used up', 'No Console credits left. Add credits on opencode.ai, or pick a Go model to keep going.'],
        [{ plan: 'opencode', scope: 'monthly', resetsAt: 'Dec 1' }, 'OpenCode Go monthly limit reached', 'Your OpenCode Go plan has reached its monthly limit. It resets Dec 1; switch to a Console model or another provider until then.'],
        [{ plan: 'opencode', scope: 'session' }, 'OpenCode Go limit reached', 'Your OpenCode Go plan has reached its 5-hour limit. Switch to a Console model or another provider until it resets.'],
        [{ plan: null, scope: 'not_in_plan', modelName: 'GPT-6' }, 'GPT-6 unavailable', "This connection can't run GPT-6. Pick another model to keep going."],
        [{ plan: null, scope: 'not_in_plan' }, 'Model unavailable', "This connection can't run this model. Pick another model to keep going."],
        [{ plan: 'claude', scope: 'not_in_plan', modelName: 'Fable 5.1' }, "Fable 5.1 isn't in your Claude plan", "Your Claude plan doesn't include Fable 5.1. Pick another model to keep going."],
        [{ plan: 'chatgpt', scope: 'not_in_plan' }, 'Model not in your ChatGPT plan', "Your ChatGPT plan doesn't include this model. Pick another model to keep going."],
        [{ plan: null, scope: 'session' }, 'Usage limit reached', 'This subscription has reached its usage limit. Switch to another model, or wait for the limit to reset.'],
        [{ plan: 'claude', scope: 'credits' }, 'Claude usage credits used up', 'Your Claude plan has used up its usage credits. Pick a model your plan includes to keep going.'],
        [{ plan: 'claude', scope: 'spend' }, 'Claude spend limit reached', 'Your organization has reached its monthly Claude spend limit. An admin can raise it; switch this coworker to another model in the meantime.'],
        [{ plan: 'claude', scope: 'weekly', resetsAt: 'Oct 12, 3am (UTC)' }, 'Claude weekly limit reached', 'Your Claude plan has reached its weekly limit. It resets Oct 12, 3am (UTC); switch this coworker to another model until then.'],
        [{ plan: 'claude', scope: 'weekly' }, 'Claude weekly limit reached', 'Your Claude plan has reached its weekly limit. Switch this coworker to another model until the week rolls over.'],
        [{ plan: 'claude', scope: 'model', modelName: 'Opus' }, 'Claude Opus limit reached', 'Your Claude plan has reached its Opus limit. The other Claude models still run: switch to one of them.'],
        [{ plan: 'claude', scope: 'session', resetsAt: '3pm' }, 'Claude session limit reached', 'Your Claude plan has used up its current usage window. It refills at 3pm; switch this coworker to another model in the meantime.'],
        [{ plan: 'chatgpt', scope: 'session' }, 'ChatGPT usage limit reached', 'Your ChatGPT plan has used up its current usage window. It refills on its own; switch this coworker to another model in the meantime.'],
        [{ plan: 'openai', scope: 'credits' }, 'OpenAI API credits used up', 'Your OpenAI API account has no credits left. Add credits on platform.openai.com, or switch this coworker to another model.'],
        [{ plan: 'anthropic', scope: 'credits' }, 'Anthropic API credits used up', 'Your Anthropic API account has no credits left. Add credits in the Anthropic Console under Billing, or switch this coworker to another model.'],
    ]

    it.each(cases)('%o', (limit, title, message) => {
        expect(subscriptionLimitTitle(limit, english)).toBe(title)
        expect(subscriptionLimitMessage(limit, english)).toBe(message)
    })

    it('keeps the fixed sentences', () => {
        expect(friendlyError('rerun_budget_exhausted')).toBe('Rerun credits used up for this period. Add credits or wait for the monthly reset.')
        expect(chatErrorTitle('run_in_flight', 'A run is already in flight')).toBe('This conversation is still busy')
        expect(chatErrorTitle('unauthorized', '401')).toBe('Connection signed out')
        expect(chatErrorTitle('overloaded', 'Selected model is at capacity')).toBe('Model at capacity')
    })
})

describe('in the reader\'s language', () => {
    it('translates what it explains and keeps the provider\'s own words otherwise', () => {
        expect(titleIn('usage_limit', "You've hit your weekly limit", french)).toBe('Limite hebdomadaire Claude atteinte')
        expect(friendlyIn("AI_APICallError: You've hit your session limit · resets 6:50pm (UTC)", french)).toContain('Elle se recharge à 6:50pm (UTC)')
        expect(friendlyIn('', french)).toBe('Une erreur est survenue. Essayez de renvoyer votre message.')
        expect(friendlyIn('Error: ECONNRESET', french)).toBe('ECONNRESET')
    })
})
