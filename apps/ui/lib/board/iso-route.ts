import { dedupe, routeLink, tileAxis, type AxisPoint, type AxisTile } from '@rerun/ui/iso-grid/link-route'

// Le tracé des liens, et les prédicats qui permettent de savoir ce qu'un tracé rencontre : de quoi
// choisir où poser une tuile en connaissant à l'avance le câble qu'elle va tirer.
//
// Le routage vit dans le package (`@rerun/ui/iso-grid/link-route`), celui que `TileLinks` dessine.
// `routeBetween` en garde le coude simple, que le rendu ne quitte que pour contourner une tuile : un
// câble posé pour ne passer sous aucune tuile est donc dessiné tel quel, un beam qui en traverse une
// fait un détour que ce placement ne voit pas.

export { routeHitsBox, tileAxisBox } from '@rerun/ui/iso-grid/link-route'

// Durée du branchement d'un câble qui porte un appearDelay.
export const CABLE_DRAW_MS = 420

export function routeBetween(source: AxisTile, target: AxisTile): AxisPoint[] {
    return dedupe(routeLink(tileAxis(source), tileAxis(target)))
}

// ---------------------------------------------------------------------------
// Ce qu'un tracé rencontre
// ---------------------------------------------------------------------------
// Toute la géométrie se fait en (u,v) et jamais en pixels : axisToWorld est affine, donc elle
// préserve les intersections, mais elle introduirait du bruit flottant. En (u,v) les coordonnées
// d'une route sont des multiples de 1/4 (span et half valent 1/2 ou 1, le mid d'un Z divise par
// deux), donc des dyadiques exacts en float64 : les tests d'orientation sont des égalités vraies,
// et un epsilon n'aurait aucun sens.

const cross = (a: AxisPoint, b: AxisPoint, c: AxisPoint) => (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u)

const samePoint = (a: AxisPoint, b: AxisPoint) => a.u === b.u && a.v === b.v

// Combiné à cross(a,b,p) === 0, c'est « p appartient au segment [a,b] », extrémités comprises.
const withinBounds = (a: AxisPoint, b: AxisPoint, p: AxisPoint) =>
    Math.min(a.u, b.u) <= p.u && p.u <= Math.max(a.u, b.u) && Math.min(a.v, b.v) <= p.v && p.v <= Math.max(a.v, b.v)

// 'proper' : les deux segments se traversent en un point intérieur aux deux. 'contact' : ils se
// touchent ou se recouvrent, et les points de contact sont alors forcément des extrémités
// d'entrée, donc exacts. Le point d'un croisement propre n'est jamais calculé : il demanderait une
// division, et aucun appelant n'en a besoin.
export type SegmentHit = { kind: 'none' } | { kind: 'proper' } | { kind: 'contact'; points: AxisPoint[] }

export function segmentHit(a0: AxisPoint, a1: AxisPoint, b0: AxisPoint, b1: AxisPoint): SegmentHit {
    const d0 = cross(b0, b1, a0)
    const d1 = cross(b0, b1, a1)
    const d2 = cross(a0, a1, b0)
    const d3 = cross(a0, a1, b1)

    if (((d0 > 0 && d1 < 0) || (d0 < 0 && d1 > 0)) && ((d2 > 0 && d3 < 0) || (d2 < 0 && d3 > 0))) return { kind: 'proper' }

    const points: AxisPoint[] = []
    if (d0 === 0 && withinBounds(b0, b1, a0)) points.push(a0)
    if (d1 === 0 && withinBounds(b0, b1, a1)) points.push(a1)
    if (d2 === 0 && withinBounds(a0, a1, b0)) points.push(b0)
    if (d3 === 0 && withinBounds(a0, a1, b1)) points.push(b1)

    return points.length > 0 ? { kind: 'contact', points } : { kind: 'none' }
}

// Une route et l'identité de la tuile dont elle part, pour reconnaître un faisceau.
export type AxisRoute = { points: AxisPoint[]; sourceId: string }

// Le tronc : la portion de départ que deux routes issues de la même tuile parcourent ensemble.
// routeLink pose toujours son premier point au milieu d'une face, donc deux câbles qui sortent du
// même côté partagent leur ancre et se superposent jusqu'à ce que le second bifurque. C'est une
// fourche, pas un croisement, et l'interdire rendrait le placement infaisable dès qu'un agent a
// deux outils du même côté.
type Trunk = { origin: AxisPoint; du: number; dv: number; length: number }

function trunkOf(a: AxisRoute, b: AxisRoute): Trunk | null {
    if (a.sourceId !== b.sourceId) return null
    if (a.points.length < 2 || b.points.length < 2) return null
    if (!samePoint(a.points[0], b.points[0])) return null

    const origin = a.points[0]
    const pa = { u: a.points[1].u - origin.u, v: a.points[1].v - origin.v }
    const pb = { u: b.points[1].u - origin.u, v: b.points[1].v - origin.v }
    // Les segments de route sont alignés sur un axe : la longueur Manhattan est la longueur, et la
    // direction unitaire a ses composantes dans {0, ±1}, donc elle reste exacte.
    const la = Math.abs(pa.u) + Math.abs(pa.v)
    const lb = Math.abs(pb.u) + Math.abs(pb.v)
    if (la === 0 || lb === 0) return null

    // Deux sorties par des faces différentes : pas de tronc, seule l'ancre commune est tolérée.
    const sameDirection = pa.u * pb.v - pa.v * pb.u === 0 && pa.u * pb.u + pa.v * pb.v > 0
    return { origin, du: pa.u / la, dv: pa.v / la, length: sameDirection ? Math.min(la, lb) : 0 }
}

function onTrunk(point: AxisPoint, trunk: Trunk) {
    const du = point.u - trunk.origin.u
    const dv = point.v - trunk.origin.v
    const along = du * trunk.du + dv * trunk.dv
    return du * trunk.dv - dv * trunk.du === 0 && along >= 0 && along <= trunk.length
}

export function routesCross(a: AxisRoute, b: AxisRoute): boolean {
    const trunk = trunkOf(a, b)

    for (let i = 0; i + 1 < a.points.length; i++) {
        for (let j = 0; j + 1 < b.points.length; j++) {
            const hit = segmentHit(a.points[i], a.points[i + 1], b.points[j], b.points[j + 1])
            if (hit.kind === 'none') continue
            // Un croisement transversal ne peut pas tomber sur le tronc : deux segments y sont
            // colinéaires, donc jamais transversaux.
            if (hit.kind === 'proper') return true
            if (trunk && hit.points.every(point => onTrunk(point, trunk))) continue
            return true
        }
    }

    return false
}
