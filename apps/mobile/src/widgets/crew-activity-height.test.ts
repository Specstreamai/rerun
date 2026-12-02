// The app compiles without Node's types: the two calls this test needs, typed here.
declare const __dirname: string
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs')
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path')

// iOS cuts a lock screen Live Activity taller than 160 pt. The banner ships to the widget as text and cannot import
// its sizes, so they are read from its source.
const MAX_BANNER_HEIGHT = 160

type Size = Record<'pad' | 'gap' | 'header' | 'logo' | 'face' | 'name' | 'state' | 'column' | 'soloName' | 'soloClock', number>

function bannerSize(): Size {
    const source = readFileSync(join(__dirname, 'CrewActivity.tsx'), 'utf8')
    const literal = /const SIZE = (\{[^}]*\})/.exec(source)?.[1]
    if (!literal) throw new Error('SIZE not found in CrewActivity.tsx')
    return JSON.parse(literal.replace(/(\w+):/g, '"$1":')) as Size
}

// The height of one line of SF Pro at a font size, as SwiftUI lays it out.
const line = (fontSize: number) => Math.ceil(fontSize * 1.2)
// Text in a capsule padded 2 pt above and below.
const capsule = (fontSize: number) => line(fontSize) + 4

describe('the lock screen banner of the Live Activity', () => {
    const size = bannerSize()

    it('stays under the height iOS cuts, with a column per coworker', () => {
        const header = Math.max(size.logo, line(size.header))
        const column = size.column + size.face + 4 + line(size.name) + 2 + capsule(size.state - 1) + size.column
        expect(size.pad + header + size.gap + column + size.pad).toBeLessThanOrEqual(MAX_BANNER_HEIGHT)
    })

    it('stays under the height iOS cuts, with a lone coworker on one row', () => {
        const header = Math.max(size.logo, capsule(size.header))
        const row = Math.max(size.face, line(size.soloName) + 2 + line(size.state), line(size.soloClock))
        expect(size.pad + header + size.gap + row + size.pad).toBeLessThanOrEqual(MAX_BANNER_HEIGHT)
    })
})
