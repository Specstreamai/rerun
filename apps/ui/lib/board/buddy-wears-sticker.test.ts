import { AgentBuddy, type BuddyLook } from '@rerun/ui/iso-grid'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

const LOOK: BuddyLook = { eyes: 'round', mouth: 'smile', color: '#7c3aed', sticker: { kind: 'emoji', emoji: '🦊' } }

function buddy(size: number, facing: 'left' | 'right') {
    return renderToStaticMarkup(createElement(AgentBuddy, { agentId: 'a', look: LOOK, size, facing, animated: false }))
}

describe('a buddy away from the board', () => {
    it.each([18, 28, 36, 96])('wears its sticker at %ipx, facing either way', size => {
        expect(buddy(size, 'left')).toContain('🦊')
        expect(buddy(size, 'right')).toContain('🦊')
    })

    it('goes without it below 18px, where it would be a speck', () => {
        expect(buddy(16, 'right')).not.toContain('🦊')
    })

    it('flips its sticker back when it faces right, so it never reads mirrored', () => {
        expect(buddy(28, 'right')).toContain('rotate(90) scale(-1 1)')
        expect(buddy(28, 'left')).not.toContain('scale(-1 1)')
    })
})
