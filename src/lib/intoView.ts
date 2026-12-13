import { appRect } from './appScale'

/** Scrolls `scroller` by its own scrollTop so `el` shows whole in it,
    between its top and bottom scroll padding, or from its top padding where
    it is taller. */
export function intoView(scroller: HTMLElement, el: Element) {
  const box = appRect(el)
  const view = appRect(scroller)
  const style = getComputedStyle(scroller)
  const top = view.top + (Number.parseFloat(style.scrollPaddingTop) || 0)
  const bottom = view.bottom - (Number.parseFloat(style.scrollPaddingBottom) || 0)
  if (box.top < top) scroller.scrollTop -= top - box.top
  else if (box.bottom > bottom) scroller.scrollTop += Math.min(box.bottom - bottom, box.top - top)
}
