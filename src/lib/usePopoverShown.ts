import { useCallback, useState } from 'react'

/** Whether a Radix popover or select list opened from a trigger is on the
    page, for `data-popover-shown` on the trigger or its wrapper. Pass
    `content` as the content's ref and `closed` as its onCloseAutoFocus.
    Radix keeps closed content on screen for its closing animation and gives
    focus back only once it is gone, so the mark lasts until then, for a row
    that keeps its trigger in place or its card in full view meanwhile. It
    comes on as the content mounts, also when a hidden kept view shows the
    open content again, which runs no open handler. */
export function usePopoverShown() {
  const [shown, setShown] = useState(false)
  // A closed Radix select keeps its list in a detached fragment, for typing
  // on the trigger, and attaches the same ref there.
  const content = useCallback((node: Element | null) => {
    if (node?.isConnected) setShown(true)
  }, [])
  const closed = useCallback(() => setShown(false), [])
  return { shown, content, closed }
}
