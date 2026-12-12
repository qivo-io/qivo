function watchEnd(end: HTMLElement | null) {
  const scroller = end?.parentElement
  if (!scroller || typeof IntersectionObserver === 'undefined') return undefined
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1]
      if (entry) scroller.toggleAttribute('data-more-below', !entry.isIntersecting)
    },
    // 1px of slack, so a scroll position between two device pixels at the
    // list's end does not count as more below
    { root: scroller, rootMargin: '0px 0px 1px 0px' },
  )
  observer.observe(end)
  return () => {
    observer.disconnect()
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
 */
export function MoreBelow() {
  // a span, so a list's rules for its last div, such as Settings' menu's
  // (settings-layout.css), still find that div
  return <span ref={watchEnd} className="block" />
}
