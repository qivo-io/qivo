/* The fixed column that holds the floating notices and the toasts.

   Each layer portals into its own slot of one column, so they stack instead
   of covering each other. The column sits at the bottom, above a phone's
   tab bar where there is one, with the toasts on top, then the app update
   notice, then the snapshot notice. It centers on the workspace content
   column, the axis of the page header (styles/float-stack.css).

   Notices and toasts lie on top of the page, which keeps its size and place
   under them. A notice that lasts can be hidden (lib/hiddenNotice), except
   the update notice while Update now ends it. The two notice slots share one
   box that takes at most half the window and scrolls inside, so notices
   that do not fit never cover more of the page than that.

   The column is a [data-top-layer] child of <body>, so modal layers leave it
   exposed and usable (lib/useHideOthers, the task window's inert siblings). */

const SLOTS = ['toasts', 'update', 'snapshot'] as const
export type FloatSlot = (typeof SLOTS)[number]

/** The element a floating layer portals into. Creates the column on first
    use. */
export function floatSlot(slot: FloatSlot): HTMLElement {
  let stack = document.querySelector<HTMLElement>('body > [data-float-stack]')
  if (!stack) {
    const column = document.createElement('div')
    column.className = 'float-stack'
    column.setAttribute('data-float-stack', '')
    column.setAttribute('data-top-layer', '')
    const notices = document.createElement('div')
    notices.setAttribute('data-float-notices', '')
    // An open dialog's scroll lock cancels wheel and touch moves outside it
    // where they reach the document. The notices scroll on their own, so
    // those moves stop here and the page behind stays put (float-stack.css).
    for (const type of ['wheel', 'touchmove'])
      notices.addEventListener(type, (event) => event.stopPropagation(), { passive: true })
    for (const name of SLOTS) {
      const element = document.createElement('div')
      element.setAttribute('data-float-slot', name)
      ;(name === 'toasts' ? column : notices).append(element)
    }
    column.append(notices)
    document.body.append(column)
    stack = column
  }
  const element = stack.querySelector<HTMLElement>(`[data-float-slot="${slot}"]`)
  if (!element) throw new Error(`The floating column has no ${slot} slot`)
  return element
}
