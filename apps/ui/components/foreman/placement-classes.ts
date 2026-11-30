import type { CSSProperties } from 'react'

import type { ForemanCorner, ForemanPlacement } from '@/lib/foreman-layout'

/**
 * Les coins de la fenêtre flottante, lus dans le sens de la page (en arabe, « left » est à droite), à la même distance du bord visible que le mobilier du board
 * (1rem dans la carte, elle-même rentrée de --board-inset). En toutes lettres pour Tailwind, et en
 * classes plutôt qu'en pixels mesurés : le serveur rend la fenêtre déjà dans son coin.
 */
export const FLOAT_CORNER_CLASSES: Record<ForemanCorner, string> = {
    'top-left': 'md:top-[calc(var(--chrome-top)+var(--board-inset,0px))] md:start-[calc(1rem+var(--board-inset,0px))] md:origin-top-left md:rtl:origin-top-right',
    'top-right': 'md:top-[calc(var(--chrome-top)+var(--board-inset,0px))] md:end-[calc(1rem+var(--board-inset,0px))] md:origin-top-right md:rtl:origin-top-left',
    'bottom-left': 'md:bottom-[calc(1rem+var(--board-inset,0px)+var(--chrome-bottom-inset))] md:start-[calc(1rem+var(--board-inset,0px))] md:origin-bottom-left md:rtl:origin-bottom-right',
    'bottom-right': 'md:bottom-[calc(1rem+var(--board-inset,0px)+var(--chrome-bottom-inset))] md:end-[calc(1rem+var(--board-inset,0px))] md:origin-bottom-right md:rtl:origin-bottom-left',
}

/** La taille tirée, bornée par l'écran en CSS : une fenêtre rapetissée n'a rien à recalculer. */
export const FLOAT_SIZE_CLASSES =
    'md:w-(--foreman-float-w) md:h-(--foreman-float-h) md:max-w-[calc(100vw-2rem-2*var(--board-inset,0px))] md:max-h-[calc(100dvh-var(--chrome-top)-1rem-var(--chrome-bottom-inset)-2*var(--board-inset,0px))]'

export function floatSizeStyle(placement: ForemanPlacement): CSSProperties {
    return { '--foreman-float-w': `${placement.width}px`, '--foreman-float-h': `${placement.height}px` } as CSSProperties
}
