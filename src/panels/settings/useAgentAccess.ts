import { useEffect, useState } from 'react'
import { convex } from '@/lib/convex'
import { useViewVisibility } from '@/lib/viewVisibility'
import { api } from '../../../convex/_generated/api'

type Access = 'writable' | 'readOnly' | 'failed'

export function useAgentAccess(org: string | null) {
  const { visible } = useViewVisibility()
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<{ org: string; access: Access }>()
  useEffect(() => {
    if (!org || !visible) return
    return convex.onUpdate(
      api.billing.status,
      { org_id: org },
      (status) => setAnswer({ org, access: status.writable ? 'writable' : 'readOnly' }),
      () => setAnswer({ org, access: 'failed' }),
    )
  }, [org, visible, attempt])
  return {
    access: answer?.org === org ? answer.access : 'loading',
    retry: () => setAttempt((n) => n + 1),
  }
}
