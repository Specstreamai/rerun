import { environment } from '@/config/environment'

// The hub's bare viewer page. The socket goes in the fragment, which no request carries.
export function viewerUrl(socketUrl: string, mode: 'watch' | 'drive'): string {
    return `${environment.apiUrl}/desktop-view#socket=${encodeURIComponent(socketUrl)}&mode=${mode}`
}

export const typeScript = (text: string) => `window.rerunDesktop && window.rerunDesktop.type(${JSON.stringify(text)}); true;`

export const keyScript = (keysym: number, code: string) => `window.rerunDesktop && window.rerunDesktop.key(${keysym}, ${JSON.stringify(code)}); true;`

// Asks the viewer page for small JPEG copies of the screen, `width` pixels wide, or stops them.
export const mirrorScript = (width: number | null) => `window.rerunDesktop && window.rerunDesktop.mirror && window.rerunDesktop.mirror(${width !== null}, ${width ?? 0}); true;`
