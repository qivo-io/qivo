type Place = { left: number; top: number }

/** Where a floating panel's opener, the place the panel points at, and each
    element around the opener stood when the panel opened. `point` answers
    the place the panel points at now, or null once it cannot say. */
export type Opened = {
  opener: Element
  point: () => Place | null
  was: Place | null
  at: Map<Element, Place>
}

const placeOf = (element: Element): Place => {
  const box = element.getBoundingClientRect()
  return { left: box.left, top: box.top }
}

const ORIGIN: Place = { left: 0, top: 0 }

/** `opener`, the place the panel points at and the place of each element
    around the opener, as a panel opening from it records them. The panel
    points at the opener itself unless `point` names another place in it,
    such as a caret. */
export function openedFrom(
  opener: Element,
  point: () => Place | null = () => placeOf(opener),
): Opened {
  const at = new Map<Element, Place>()
  for (let n: Element | null = opener; n; n = n.parentElement) at.set(n, placeOf(n))
  return { opener, point, was: point(), at }
}

const movedBy = (place: Place | null, from: Place | null, to: Place | null): Place | null =>
  place && from && to
    ? { left: place.left + to.left - from.left, top: place.top + to.top - from.top }
    : to

/** `opened` carried along by one change to the page that a panel follows,
    with `before` and `after` taken from the same opener as the change came
    in and once it was laid out: every place moves by what that change moved
    it, so a later scroll is judged from where the change left the opener,
    and a move from before the change still counts. */
export function followed(opened: Opened, before: Opened, after: Opened): Opened {
  const at = new Map<Element, Place>()
  for (const [element, place] of after.at)
    at.set(
      element,
      movedBy(opened.at.get(element) ?? null, before.at.get(element) ?? null, place) ?? place,
    )
  return { ...opened, was: movedBy(opened.was, before.was, after.was), at }
}

/** Whether a scroll of `target` leaves a panel opened from `opened`
    stranded, so that it closes: its opener left the page, or the scroll
    moved the place the panel points at within the element that scrolled,
    or within the page for a scroll of the document. A scroll of an element
    that does not hold the opener cannot move that place, and a move of the
    scrolled element itself, as an entry animation makes, is no scroll. A
    panel opened from nothing closes on every scroll. */
export function scrollStrands(target: EventTarget | null, opened: Opened | null): boolean {
  if (!opened?.opener.isConnected) return true
  const { opener, at } = opened
  if (target instanceof Element && !target.contains(opener)) return false
  const frame = target instanceof Element ? target : null
  const frameWas = frame ? at.get(frame) : ORIGIN
  const now = opened.point()
  if (!opened.was || !now || !frameWas) return true
  const frameNow = frame ? placeOf(frame) : ORIGIN
  return (
    Math.abs(now.left - frameNow.left - (opened.was.left - frameWas.left)) > 1 ||
    Math.abs(now.top - frameNow.top - (opened.was.top - frameWas.top)) > 1
  )
}
