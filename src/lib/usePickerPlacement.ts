import { useLayoutEffect, useRef, useState } from 'react'
import { appScale } from './appScale'

const SIDE_OFFSET = 6

export function usePickerPlacement(open: boolean, maxHeight?: number, collisionPadding = 0) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [side, setSide] = useState<'top' | 'bottom'>('bottom')
  // Radix measures the loading row first. Once constrained to that side,
  // the loaded list can scroll even when it would fit on the other side.
  useLayoutEffect(() => {
    const button = trigger.current
    if (!open || !button || !maxHeight) return
    const viewport = window.visualViewport
    const place = () => {
      const rect = button.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const above = rect.top - top
      const below = top + (viewport?.height ?? window.innerHeight) - rect.bottom
      const needed = maxHeight * appScale() + SIDE_OFFSET + collisionPadding
      setSide(above > below && below < needed ? 'top' : 'bottom')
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
  return { trigger, side, sideOffset: SIDE_OFFSET }
}
