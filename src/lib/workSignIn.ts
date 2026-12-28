import { createContext, useContext } from 'react'

export type WorkMethod = 'google' | 'microsoft'

export const PENDING_INVITATION_WARNING =
  'If you create a separate organization, you’ll join as a guest when you accept an earlier invitation, even if you were invited as an admin.'

export const WorkSignInContext = createContext<{
  required: boolean
  start: (method: WorkMethod | 'required', ticket?: string) => void
} | null>(null)

export function useWorkSignIn(): ((method: WorkMethod, ticket?: string) => void) | null {
  return useContext(WorkSignInContext)?.start ?? null
}
