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
    // Match Floating UI's fixed positioning. WebKit already reports
    // the button relative to the visible area when the keyboard pans it.
    const webkit = globalThis.CSS?.supports?.('-webkit-backdrop-filter', 'none')
    let growth: ResizeObserver | undefined
    const place = (keepSide = false) => {
      const rect = button.getBoundingClientRect()
      const top = webkit ? 0 : (viewport?.offsetTop ?? 0)
      const bottom = top + (viewport?.height ?? window.innerHeight)
      const next = pickerPlacement(rect, { top, bottom }, collisionPadding, maxHeight * appScale())
      if (keepSide) {
        const popup = document.getElementById(button.getAttribute('aria-controls') ?? '')
        const side = popup?.dataset.side
        if (popup && (side === 'top' || side === 'bottom') && next.side !== side) {
          const room = Math.min(rect.top - top, bottom - rect.bottom) - collisionPadding - GAP
          if (room > popup.getBoundingClientRect().height + 1) {
            next.side = side
            // A filtered list can fit on the smaller side until the search clears.
            if (!growth) {
              growth = new ResizeObserver(() => place(true))
              growth.observe(popup)
            }
          }
        }
      }
      setPlacement((old) =>
        next.side === old.side && next.sideOffset === old.sideOffset ? old : next,
      )
    }
    place()
    // The phone task window can move the button in response to the
    // same viewport event. Measure again after that layout change.
    let frame = 0
    const onViewportChange = () => {
      place()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => place())
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(button)) place(true)
    }
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onViewportChange)
    viewport?.addEventListener('resize', onViewportChange)
    viewport?.addEventListener('scroll', onViewportChange)
    return () => {
      growth?.disconnect()
      cancelAnimationFrame(frame)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onViewportChange)
      viewport?.removeEventListener('resize', onViewportChange)
      viewport?.removeEventListener('scroll', onViewportChange)
    }
  }, [open, maxHeight, collisionPadding])
  return { trigger, ...placement, collisionPadding }
}
