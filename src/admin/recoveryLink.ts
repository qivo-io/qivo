import { type RefObject, useCallback, useRef, useState } from 'react'
import { useFocusAfterRender } from '@/lib/focusWhenGone'
import type { RecoveryLink } from './api'

/* A page's recovery link display. A request for a link, from a row's
   Recovery link or from break-glass access, starts with begin, which hides
   the link shown. Its ticket shows the request's own link only while no
   newer request has started, so an older request that answers late never
   puts its link beside a newer request's result or in place of its link.
   Refusals are not kept here: each page shows them where it shows its other
   errors, and a row drops the refusal of a request that is no longer the
   newest (isNewest). */
export function useRecoveryLink(fallback: RefObject<HTMLElement | null>) {
  const [link, setLink] = useState<{ recovery: RecoveryLink; source: HTMLElement | null } | null>(
    null,
  )
  const focusAfterRender = useFocusAfterRender()
  const newest = useRef(0)
  const begin = useCallback((source: HTMLElement | null) => {
    const mine = ++newest.current
    setLink(null)
    const isNewest = () => mine === newest.current
    return {
      isNewest,
      /** Shows `shown` unless a newer request has started, and says whether
          it did. */
      show: (shown: RecoveryLink): boolean => {
        if (!isNewest()) return false
        setLink({ recovery: shown, source })
        return true
      },
    }
  }, [])
  const close = () => {
    const source = link?.source
    focusAfterRender(() => {
      const target = source?.isConnected && !source.matches(':disabled') ? source : fallback.current
      target?.scrollIntoView?.({ block: 'nearest' })
      return target
    })
    setLink(null)
  }
  return { link, begin, close }
}

export type BeginRecoveryLink = ReturnType<typeof useRecoveryLink>['begin']
