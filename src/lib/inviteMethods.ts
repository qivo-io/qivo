import type { FunctionReturnType } from 'convex/server'
import { api } from '../../convex/_generated/api'
import { address, asciiEmail } from '../../convex/lib/email'
import type { PendingSignIn } from '../../convex/model/people'
import { useLiveView } from './liveView'

type Domains = FunctionReturnType<typeof api.signIn.domains>

export function personalMethod(invite: PendingSignIn) {
  return (invite.sign_in_locked ? invite.sign_in_fallback : invite.sign_in_method) ?? 'any'
}

export function useInviteDomains(orgId: string | undefined, operator = false) {
  const key = orgId ? JSON.stringify({ org_id: orgId }) : null
  const read = useLiveView<Domains>(operator ? api.signIn.operatorDomains : api.signIn.domains, key)
  const domains = key === null ? [] : key === read.key ? read.value : undefined
  return {
    ready: domains !== undefined,
    retry: key && key === read.key && read.error ? read.retry : undefined,
    required(email: string) {
      const domain = address(asciiEmail(email))?.split('@')[1]
      return domain ? domains?.find((rule) => rule.domain === domain)?.method : undefined
    },
  }
}
