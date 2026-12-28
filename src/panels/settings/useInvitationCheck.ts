import { type FocusEvent, type PointerEvent, useRef } from 'react'
import type { useInviteDomains } from '@/lib/inviteMethods'
import type { PersonShown } from '../../store/planner'

export type InviteDomains = ReturnType<typeof useInviteDomains>

export function invitationAccessChanged(before: PersonShown, now: PersonShown) {
  return (
    before.orgRole !== now.orgRole ||
    before.active !== now.active ||
    before.canCreateProjects !== now.canCreateProjects
  )
}

export function useInvitationCheck(user: PersonShown | null, domains: InviteDomains) {
  const began = useRef<{ user: PersonShown; domains: InviteDomains } | null>(null)
  function begin() {
    began.current = user?.pending ? { user, domains } : null
  }
  function acceptedReduction(field: 'active' | 'canCreateProjects') {
    const seen = began.current
    if (seen) seen.user = { ...seen.user, [field]: false }
  }
  function beginIfNeeded() {
    if (!began.current) begin()
  }
  const menu = {
    onPointerDown(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('option, optgroup')) begin()
    },
    onFocus: beginIfNeeded,
    onKeyDown: beginIfNeeded,
    onBlur({ relatedTarget, currentTarget }: FocusEvent) {
      if (relatedTarget instanceof Node && !currentTarget.contains(relatedTarget))
        began.current = null
    },
  }
  function current(destination?: string) {
    if (!user) return false
    const seen = began.current
    if (!destination) began.current = null
    if (user.pending && !domains.ready) {
      window.showToast?.('Wait for current sign-in settings and try again.', 'error')
      return false
    }
    if (
      seen &&
      (!user.pending ||
        (!destination && seen.user.email !== user.email) ||
        invitationAccessChanged(seen.user, user) ||
        seen.user.signInMethod !== user.signInMethod ||
        seen.domains.required(seen.user.email ?? '') !== domains.required(user.email ?? '') ||
        (destination && seen.domains.required(destination) !== domains.required(destination)))
    ) {
      if (destination) begin()
      window.showToast?.(
        'The invitation or sign-in settings changed. Check the invitation and try again.',
        'error',
      )
      return false
    }
    return true
  }
  return { begin, menu, current, acceptedReduction }
}
