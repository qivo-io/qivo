import { defaultPortraitIds } from './avatarColors'
import { slotOf } from './slotOf'

const ORIGINAL_PORTRAIT_COUNT = 20
const replacements = new Map([
  [6, 26],
  [9, 22],
  [10, 21],
  [12, 29],
  [13, 30],
])

export const SAMPLE_AGENT_PORTRAIT = 21

export function newAgentPortrait(id: string): number {
  return defaultPortraitIds[slotOf(id, defaultPortraitIds.length)]
}

export function resolvePortrait(portrait: number): number {
  return replacements.get(portrait) ?? portrait
}

export function originalPortrait(id: string): number {
  return slotOf(id, ORIGINAL_PORTRAIT_COUNT) + 1
}

export function defaultPortrait(id: string, assigned = originalPortrait(id)): number {
  return resolvePortrait(assigned)
}

export function chosenPortrait(profile: { agent_portrait?: number }): number | null {
  return profile.agent_portrait === undefined ? null : resolvePortrait(profile.agent_portrait)
}
