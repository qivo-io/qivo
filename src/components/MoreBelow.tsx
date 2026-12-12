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

function watchEnd(end: HTMLElement | null) {
  const scroller = end?.parentElement
  if (!scroller) return undefined
  let pressed = false
  const press = () => {
    pressed = true
    setTimeout(() => {
      pressed = false
    })
  }
  const focus = (event: FocusEvent) => {
    if (!pressed && event.target instanceof Element && event.target !== scroller)
      intoView(scroller, event.target)
  }
  scroller.addEventListener('pointerdown', press, true)
  scroller.addEventListener('focusin', focus)
  const observer =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver(
          (entries) => {
            const entry = entries[entries.length - 1]
            if (entry) scroller.toggleAttribute('data-more-below', !entry.isIntersecting)
          },
          // 1px of slack, so a scroll position between two device pixels at
          // the list's end does not count as more below
          { root: scroller, rootMargin: '0px 0px 1px 0px' },
        )
  observer?.observe(end)
  return () => {
    scroller.removeEventListener('pointerdown', press, true)
    scroller.removeEventListener('focusin', focus)
    observer?.disconnect()
    scroller.removeAttribute('data-more-below')
  }
}

/**
 * An empty element where a list in a scroller ends: last in the scroller's
 * content, or right after a list the scroller holds among other rows,
 * where what follows it is shorter than the scroller's view, so that out of
 * view means below. While it lies more than 1px below the scroller's lower
 * edge, the scroller carries `data-more-below` (styles/flat.css fades that
 * edge). Nothing runs as the scroller scrolls: the browser reports only
 * when the end enters or leaves the view, also as the scroller resizes or
 * its content changes length.
 *
 * A control that takes focus in the scroller, by anything but a press there,
 * scrolls whole into its view above its bottom scroll padding, which keeps
 * it clear of the fade. Firefox's own scroll on focus leaves a control it
 * counts as in view where it is, also inside that padding.
 */
export function MoreBelow() {
  // a span, so a list's rules for its last div, such as Settings' menu's
  // (settings-layout.css), still find that div
  return <span ref={watchEnd} className="block" />
}
