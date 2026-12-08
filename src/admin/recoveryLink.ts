import { useCallback, useRef, useState } from 'react'
import type { RecoveryLink } from './api'

const NO_LINK: { link: RecoveryLink | null; refusal: string } = { link: null, refusal: '' }

/* A page's recovery link display: the link or the refusal of its newest
   request, from a row's Recovery link or break-glass access. A request that
   answers after a newer one started changes nothing on screen, so its link
   never shows beside a newer refusal or in place of a newer link. */
export function useRecoveryLink() {
  const [shown, setShown] = useState(NO_LINK)
  const newest = useRef(0)
  const request = useCallback(async (ask: () => Promise<RecoveryLink>): Promise<void> => {
    const mine = ++newest.current
    setShown(NO_LINK)
    try {
      const link = await ask()
      if (mine === newest.current) setShown({ link, refusal: '' })
    } catch (e) {
      if (mine === newest.current)
        setShown({ link: null, refusal: e instanceof Error ? e.message : String(e) })
    }
  }, [])
  const close = useCallback(() => setShown(NO_LINK), [])
  return { ...shown, request, close }
}

export type RequestRecoveryLink = ReturnType<typeof useRecoveryLink>['request']
