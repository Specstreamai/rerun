// A Mac, an iPhone or an iPad (which also reports itself as a Mac in desktop mode): ⌘ is the modifier.
export function isApplePlatform(): boolean {
    return /Mac|iPhone|iPad/i.test(navigator.userAgent)
}
