type Place = { left: number; top: number }

/** Where an element and each element around it stood when a floating panel
    opened from it. */
export type Opened = { opener: Element; at: Map<Element, Place> }

const placeOf = (element: Element): Place => {
  const box = element.getBoundingClientRect()
  return { left: box.left, top: box.top }
}

/** `opener` and its place now, and that of each element around it, as a
    panel opening from it records them. */
export function openedFrom(opener: Element): Opened {
  const at = new Map<Element, Place>()
  for (let n: Element | null = opener; n; n = n.parentElement) at.set(n, placeOf(n))
  return { opener, at }
}

/** Whether a scroll of `target` leaves a panel opened from `opened`
    stranded, so that it closes: its opener left the page, or the scroll
    moved the opener within the element that scrolled, or within the page
    for a scroll of the document. A scroll of an element that does not hold
    the opener cannot move it, and a move of the scrolled element itself, as
    an entry animation makes, is no scroll. A panel opened from nothing
    closes on every scroll. */
export function scrollStrands(target: EventTarget | null, opened: Opened | null): boolean {
  if (!opened?.opener.isConnected) return true
  const { opener, at } = opened
  if (target instanceof Element && !target.contains(opener)) return false
  const frame = target instanceof Element ? target : null
  const was = at.get(opener)
  const frameWas = frame ? at.get(frame) : { left: 0, top: 0 }
  if (!was || !frameWas) return true
  const now = placeOf(opener)
  const frameNow = frame ? placeOf(frame) : { left: 0, top: 0 }
  return (
    Math.abs(now.left - frameNow.left - (was.left - frameWas.left)) > 1 ||
    Math.abs(now.top - frameNow.top - (was.top - frameWas.top)) > 1
  )
}
