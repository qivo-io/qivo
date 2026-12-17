import { useLiveView } from '@/lib/liveView'
import { api } from '../../../convex/_generated/api'

export type AgentAccess =
  | { state: 'writable' | 'readOnly' | 'loading' }
  | { state: 'failed'; retry: () => void }

export function useAgentAccess(org: string | null): AgentAccess {
  const key = org ? JSON.stringify({ org_id: org }) : null
  const status = useLiveView<{ writable: boolean }>(api.billing.status, key)
  if (!key || status.key !== key) return { state: 'loading' }
  if (!status.value) return { state: 'failed', retry: status.retry }
  return { state: status.value.writable ? 'writable' : 'readOnly' }
}
