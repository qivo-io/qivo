import { createContext, useContext } from 'react'
import { messages } from '../i18n/text'

const t = messages('helpers')

export type WorkMethod = 'google' | 'microsoft'

export const PENDING_INVITATION_WARNING = () => t('pendingInvitationWarning')

export const WorkSignInContext = createContext<{
  required: boolean
  start: (method: WorkMethod | 'required', ticket?: string) => void
} | null>(null)

export function useWorkSignIn(): ((method: WorkMethod, ticket?: string) => void) | null {
  return useContext(WorkSignInContext)?.start ?? null
}
