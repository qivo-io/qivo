import { createContext, useContext } from 'react'
import { useMobile } from '@/lib/useMobile'

export const ToolbarHost = createContext<HTMLElement | null | undefined>(undefined)

export function useWorkspaceBar() {
  const host = useContext(ToolbarHost)
  const mobile = useMobile()
  return !mobile && host !== undefined
}
