/** Where an element stood when a floating panel opened from it. */
export type Opened = { opener: Element; left: number; top: number }

/** `opener` and its place now, as a panel opening from it records them. */
export function openedFrom(opener: Element): Opened {
  const box = opener.getBoundingClientRect()
  return { opener, left: box.left, top: box.top }
}

/** Whether a scroll of `target` leaves a panel opened from `opened`
    stranded, so that it closes: its opener left the page, or a scroll of
    the document or of an element that holds the opener moved it. A scroll
    of an element that does not hold the opener cannot move it. A panel
    opened from nothing closes on every scroll. */
export function scrollStrands(target: EventTarget | null, opened: Opened | null): boolean {
  if (!opened?.opener.isConnected) return true
  if (target instanceof Element && !target.contains(opened.opener)) return false
  const box = opened.opener.getBoundingClientRect()
  return Math.abs(box.left - opened.left) > 1 || Math.abs(box.top - opened.top) > 1
}
