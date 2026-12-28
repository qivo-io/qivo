import { useRef } from 'react'
import type { WorkMethod } from '@/lib/workSignIn'
import type { PersonShown } from '../../store/planner'

export type RequiredMethod = (email: string) => WorkMethod | undefined

export function useInvitationCheck(user: PersonShown, requiredMethod: RequiredMethod) {
  const began = useRef<{ user: PersonShown; requiredMethod: RequiredMethod } | null>(null)
  function begin() {
    began.current = user.pending ? { user, requiredMethod } : null
  }
  function current(destination?: string) {
    const seen = began.current
    began.current = null
    if (
      seen &&
      (!user.pending ||
        (!destination && seen.user.email !== user.email) ||
        seen.user.orgRole !== user.orgRole ||
        seen.user.signInMethod !== user.signInMethod ||
        seen.requiredMethod(seen.user.email ?? '') !== requiredMethod(user.email ?? '') ||
        (destination && seen.requiredMethod(destination) !== requiredMethod(destination)))
    ) {
      window.showToast?.(
        'The invitation or sign-in settings changed. Check the invitation and try again.',
        'error',
      )
      return false
    }
    return true
  }
  return { begin, current }
}
