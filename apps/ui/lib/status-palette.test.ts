import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(import.meta.dirname, '../../..')
const ROOTS = ['apps/ui/app', 'apps/ui/components', 'apps/ui/ee', 'apps/ui/lib', 'apps/ui/hooks', 'packages/ui/src']

// A palette that does not say how something went: categories, kinds of token, avatars, stars,
// syntax highlighting. Everything else draws a state with success, warning, info, attention or
// destructive (packages/ui/src/theme.css).
const DECORATIVE = new Set([
    'apps/ui/components/data/FriendlyCell.tsx',
    'apps/ui/components/chat/composer-token-styles.ts',
    'apps/ui/components/chat/TriggerPayloadBlock.tsx',
    'apps/ui/components/computers/ComputerBits.tsx',
    'apps/ui/components/connections/ModelBuckets.tsx',
    'apps/ui/components/connections/OpencodeModels.tsx',
    'apps/ui/components/onboarding/TrustStrip.tsx',
    'apps/ui/components/onboarding/panels/MembersPanel.tsx',
    'apps/ui/components/builder/discoveries/DiscoveryCard.tsx',
    'apps/ui/components/templates/TemplateVerifiedBadge.tsx',
    'packages/ui/src/chat/table-card/CardMedia.tsx',
    'packages/ui/src/chat/table-card/format-cell.tsx',
    'packages/ui/src/experts/options.ts',
    'packages/ui/src/inbox/MemberAvatar.tsx',
])

const STATUS_HUE = /\b(?:text|bg|border|ring|fill|stroke|outline|shadow|decoration|from|via|to)-(?:emerald|green|amber|yellow|orange|red|rose|cyan|sky)-\d+|var\(--color-(?:emerald|green|amber|yellow|orange|red|rose|cyan|sky)-\d+\)/

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(full)
        return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
    })
}

describe('status colours', () => {
    it('no screen picks a Tailwind hue for a state', () => {
        const offenders = ROOTS.flatMap(root => sources(path.join(REPO, root)))
            .map(file => path.relative(REPO, file))
            .filter(file => !DECORATIVE.has(file))
            .flatMap(file =>
                readFileSync(path.join(REPO, file), 'utf8')
                    .split('\n')
                    .flatMap((line, index) => (STATUS_HUE.test(line) ? [`${file}:${index + 1}  ${line.match(STATUS_HUE)?.[0]}`] : []))
            )
        expect(offenders, 'use success, warning, info, attention or destructive instead').toEqual([])
    })
})
