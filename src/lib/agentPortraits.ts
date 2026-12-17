import { AGENT_PORTRAIT_COUNT } from '../../convex/lib/avatarColors'
import { slotOf } from './labelColors'

export { AGENT_PORTRAIT_COUNT }

export function defaultPortrait(id: string): number {
  return slotOf(id, AGENT_PORTRAIT_COUNT) + 1
}

export function portraitUrl(n: number): string {
  return `/agent-portraits/${String(n).padStart(2, '0')}.webp`
}

export function agentPortraitUrl(
  id: string,
  portrait?: number | null,
  sampleUrl?: string | null,
): string {
  if (portrait != null) return portraitUrl(portrait)
  return sampleUrl ?? portraitUrl(defaultPortrait(id))
}
