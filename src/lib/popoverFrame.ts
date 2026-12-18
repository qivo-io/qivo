import { createContext, type RefObject, useContext, useEffect } from 'react'

export const PopoverFrameContext = createContext<RefObject<HTMLElement | null> | null>(null)

export function useDismissOnDisabledPress(onOpenChange?: (open: boolean) => void) {
  const frameRef = useContext(PopoverFrameContext)
  const changeOpen = frameRef ? onOpenChange : undefined
  useEffect(() => {
    const frame = frameRef?.current
    if (!frame || !changeOpen) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(':disabled')) changeOpen(false)
    }
    frame.addEventListener('pointerdown', dismiss)
    return () => frame.removeEventListener('pointerdown', dismiss)
  }, [frameRef, changeOpen])
}
