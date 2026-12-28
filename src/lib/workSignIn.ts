import { createContext, useContext } from 'react'

export type WorkMethod = 'google' | 'microsoft'

export const WorkSignInContext = createContext<{
  required: boolean
  start: (method: WorkMethod | 'required') => void
} | null>(null)

export function useWorkSignIn(): ((method: WorkMethod) => void) | null {
  return useContext(WorkSignInContext)?.start ?? null
}
