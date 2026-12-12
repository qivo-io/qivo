/** Scrolls `scroller` by its own scrollTop so `el` shows whole in it, above
    its bottom scroll padding, or from its top where it is taller. */
export function intoView(scroller: HTMLElement, el: Element) {
  const box = el.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  const bottom =
    view.bottom - (Number.parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0)
  if (box.top < view.top) scroller.scrollTop -= view.top - box.top
  else if (box.bottom > bottom)
    scroller.scrollTop += Math.min(box.bottom - bottom, box.top - view.top)
}
