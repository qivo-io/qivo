import { useLayoutEffect, useRef, useState } from 'react'
import { appScale } from './appScale'

const GAP = 6

type Bounds = Pick<DOMRect, 'top' | 'bottom'>
type Placement = { side: 'top' | 'bottom'; sideOffset: number }

export function pickerPlacement(
  button: Bounds,
  viewport: Bounds,
  padding: number,
  limit = Infinity,
): Placement {
  const above = button.top - viewport.top
  const below = viewport.bottom - button.bottom
  // The loading row doesn't predict how much room the results will need.
  // Prefer below only if the whole picker fits or it has more room there.
  if (above > below && below < limit + GAP + padding) {
    return { side: 'top', sideOffset: Math.max(GAP, button.top - viewport.bottom + padding) }
  }
  return { side: 'bottom', sideOffset: Math.max(GAP, viewport.top - button.bottom + padding) }
}

export function usePickerPlacement(open: boolean, collisionPadding = 12, maxHeight = Infinity) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState<Placement>({ side: 'bottom', sideOffset: GAP })
  useLayoutEffect(() => {
    const button = trigger.current
    if (!open || !button) return
    const viewport = window.visualViewport
    const place = () => {
      const rect = button.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const bottom = top + (viewport?.height ?? window.innerHeight)
      const next = pickerPlacement(rect, { top, bottom }, collisionPadding, maxHeight * appScale())
      setPlacement((old) =>
        next.side === old.side && next.sideOffset === old.sideOffset ? old : next,
      )
    }
    place()
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(button)) place()
    }
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', place)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', place)
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
    }
  }, [open, maxHeight, collisionPadding])
  return { trigger, ...placement, collisionPadding }
}
