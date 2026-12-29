import { defaultPortrait, resolvePortrait } from '../../convex/lib/agentPortraits'

export function portraitUrl(n: number): string {
  return `/agent-portraits/${String(n).padStart(2, '0')}.webp`
}

export function agentPortraitUrl(
  id: string,
  portrait?: number | null,
  sampleUrl?: string | null,
  assigned?: number,
): string {
  if (portrait != null) return portraitUrl(resolvePortrait(id, portrait))
  return sampleUrl ?? portraitUrl(defaultPortrait(id, assigned))
}
