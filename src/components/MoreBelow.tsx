import { useCallback } from 'react'
import { intoView } from '../lib/intoView'

function watchEnd(end: HTMLElement | null, row: string | undefined) {
  const scroller = end?.parentElement
  if (!scroller) return undefined
  /* A press moves focus as the default action of its mousedown, in the
     task that dispatches it, to the element it hit or the nearest one
     around that element that takes focus. A mouse sends that mousedown as
     a button goes down, any button, and a tap once the finger is up. A
     press may move no focus, as on the control that has it already or
     where a browser does not focus a button on a press, so only a focus on
     the pressed element or around it is the press's own. */
  let pressed: Element | null = null
  const press = (event: MouseEvent) => {
    pressed = event.target instanceof Element ? event.target : null
    setTimeout(() => {
      pressed = null
    })
  }
  const focus = (event: FocusEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (pressed && target.contains(pressed)) {
      pressed = null
      return
    }
    if (target === scroller) return
    const holder = row ? target.closest(row) : null
    intoView(scroller, holder && scroller.contains(holder) ? holder : target)
  }
  scroller.addEventListener('mousedown', press, true)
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
    scroller.removeEventListener('mousedown', press, true)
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
 * scrolls whole into its view between its top and bottom scroll padding,
 * which keeps its focus ring whole and clear of the fade, or the row that
 * holds it does, where `row`, a selector, matches one in the scroller.
 * Firefox's own scroll on focus leaves a control it counts as in view where
 * it is, also inside that padding.
 */
export function MoreBelow({ row }: { row?: string }) {
  // a new ref each render would make React drop the watch, and the mark
  // with it, and start them again
  const watch = useCallback((end: HTMLElement | null) => watchEnd(end, row), [row])
  // a span, so a list's rules for its last div, such as Settings' menu's
  // (settings-layout.css), still find that div
  return <span ref={watch} className="block" />
}
