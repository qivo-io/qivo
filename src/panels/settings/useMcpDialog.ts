import { createContext, useContext, useLayoutEffect } from 'react'

export const McpDialogContext = createContext<((open: boolean) => void) | null>(null)

export function useMcpDialog(open: boolean) {
  const setOpen = useContext(McpDialogContext)
  useLayoutEffect(() => {
    if (!open || !setOpen) return
    setOpen(true)
    return () => setOpen(false)
  }, [open, setOpen])
}
