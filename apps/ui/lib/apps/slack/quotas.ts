import { defineQuotas, type QuotaLimit } from '@/lib/apps/quotas'

// The pace recommended for one coworker in Slack, which never refuses a call. Its answers in the
// thread it was asked in are not counted: only what it posts elsewhere on its own, where a loop or a
// misunderstanding would flood a channel.

export type QuotaAction = 'post' | 'upload'

const DEFAULT_QUOTAS: Record<QuotaAction, QuotaLimit[]> = {
    post: [{ window: 'day', max: 200 }],
    upload: [{ window: 'day', max: 50 }],
}

const QUOTA_NOUNS: Record<QuotaAction, string> = {
    post: 'Slack message',
    upload: 'Slack file upload',
}

export const { quotaLimits, quotaClaim, quotaNotice, quotaPace } = defineQuotas<QuotaAction>({
    envPrefix: 'SLACK_QUOTA',
    limits: DEFAULT_QUOTAS,
    nouns: QUOTA_NOUNS,
    notice: (noun, overage) =>
        `You are past the recommended ${noun} pace in Slack (${overage}). This call went through. Check you are not repeating yourself or posting where nobody asked, tell the user once in one line, and go on only with what they asked for.`,
})
