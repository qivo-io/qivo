import { createContext } from 'react'

/** The logical viewport inside the phone's landscape planning layer. */
export type LandscapeViewport = {
  host: HTMLElement | null
  rotated: boolean
  width: number
  height: number
  toLocal: (x: number, y: number) => { x: number; y: number }
}

export const LandscapeContext = createContext<LandscapeViewport | null>(null)

/** Navigation keeps phone Back behavior while this layer spans a wide screen. */
export function isLandscapeRoadmapOpen() {
  return !!document.querySelector('[data-roadmap-landscape]')
}

/** The screen point at the middle of the bottom edge of `rect` as the
    landscape layer `landscape` turns it, or at that edge's left or right end
    by `align`. */
export function landscapeBottomAnchor(
  rect: DOMRect,
  landscape: LandscapeViewport,
  align: 'left' | 'center' | 'right' = 'center',
) {
  const bottom = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.left, y: rect.bottom },
    { x: rect.right, y: rect.bottom },
  ]
    .map((point) => ({ ...point, local: landscape.toLocal(point.x, point.y) }))
    .sort((a, b) => b.local.y - a.local.y)
    .slice(0, 2)
    .sort((a, b) => a.local.x - b.local.x)
  if (align === 'center')
    return { x: (bottom[0].x + bottom[1].x) / 2, y: (bottom[0].y + bottom[1].y) / 2 }
  return { x: bottom[align === 'left' ? 0 : 1].x, y: bottom[align === 'left' ? 0 : 1].y }
}
