import { useLiveView } from '@/lib/liveView'
import { api } from '../../../convex/_generated/api'
import type { PersonSettingsRead } from './usePersonSettings'

export type AgentAccess =
  | { state: 'writable' | 'readOnly' | 'loading' | 'unavailable' }
  | { state: 'failed'; retry: () => void }

export function agentEditAccess(
  billing: AgentAccess,
  read: Pick<PersonSettingsRead, 'state' | 'retry'> | null,
): AgentAccess {
  if (!read || read.state === 'ok' || billing.state === 'readOnly') return billing
  if (read.state === 'failed') {
    return {
      state: 'failed',
      retry: () => {
        read.retry()
        if (billing.state === 'failed') billing.retry()
      },
    }
  }
  return billing.state === 'failed' ? billing : { state: 'loading' }
}

export function useAgentAccess(org: string | null): AgentAccess {
  const key = org ? JSON.stringify({ org_id: org }) : null
  const status = useLiveView<{ writable: boolean }>(api.billing.status, key)
  if (!key || status.key !== key) return { state: 'loading' }
  if (!status.value) return { state: 'failed', retry: status.retry }
  return { state: status.value.writable ? 'writable' : 'readOnly' }
}
