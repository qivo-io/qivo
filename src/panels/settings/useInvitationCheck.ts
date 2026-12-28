import { type FocusEvent, type PointerEvent, useRef } from 'react'
import type { useInviteDomains } from '@/lib/inviteMethods'
import type { PersonShown } from '../../store/planner'

export type InviteDomains = ReturnType<typeof useInviteDomains>

export function sameRecipient(before: PersonShown, now: PersonShown) {
  return before.pending === now.pending && (!before.pending || before.email === now.email)
}

export function invitationAccessChanged(before: PersonShown, now: PersonShown) {
  return (
    before.orgRole !== now.orgRole ||
    before.active !== now.active ||
    before.canCreateProjects !== now.canCreateProjects
  )
}

export function useInvitationCheck(user: PersonShown | null, domains: InviteDomains) {
  const began = useRef<{ user: PersonShown; domains: InviteDomains } | null>(null)
  const focused = useRef<PersonShown | null>(null)
  function begin() {
    began.current = user?.pending ? { user, domains } : null
  }
  function acceptedReduction(field: 'active' | 'canCreateProjects') {
    const seen = began.current
    if (seen) seen.user = { ...seen.user, [field]: false }
  }
  function beginIfNeeded() {
    if (!began.current) begin()
    focused.current ??= began.current?.user ?? null
  }
  const menu = {
    onPointerDown(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('option, optgroup')) {
        if (!event.currentTarget.contains(document.activeElement)) {
          focused.current = null
          begin()
        }
        beginIfNeeded()
      }
    },
    onFocus: beginIfNeeded,
    onKeyDown: beginIfNeeded,
    onBlur({ relatedTarget, currentTarget }: FocusEvent) {
      if (relatedTarget instanceof Node && !currentTarget.contains(relatedTarget)) {
        began.current = null
        focused.current = null
      }
    },
  }
  function currentRecipient() {
    const previous = focused.current ?? began.current?.user
    began.current = null
    if (!user) return false
    if (!previous || sameRecipient(previous, user)) return true
    focused.current = user.pending ? user : null
    window.showToast?.('The invitation changed. Check the recipient and try again.', 'error')
    return false
  }
  function current(destination?: string) {
    if (!user) return false
    const seen = began.current
    if (!destination && !currentRecipient()) return false
    if (user.pending && !domains.ready) {
      window.showToast?.('Wait for current sign-in settings and try again.', 'error')
      return false
    }
    if (
      seen &&
      (!user.pending ||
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
  return { begin, menu, current, currentRecipient, acceptedReduction }
}
