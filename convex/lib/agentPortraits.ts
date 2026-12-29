import { agentPortraitIds, defaultPortraitIds } from './avatarColors'
import { slotOf } from './slotOf'

const ORIGINAL_PORTRAIT_COUNT = 20

export function newAgentPortrait(id: string): number {
  return defaultPortraitIds[slotOf(id, defaultPortraitIds.length)]
}

export function resolvePortrait(id: string, portrait: number): number {
  return agentPortraitIds.includes(portrait) ? portrait : newAgentPortrait(id)
}

export function defaultPortrait(id: string, assigned?: number): number {
  return resolvePortrait(id, assigned ?? slotOf(id, ORIGINAL_PORTRAIT_COUNT) + 1)
}

export function chosenPortrait(profile: { id: string; agent_portrait?: number }): number | null {
  return profile.agent_portrait === undefined
    ? null
    : resolvePortrait(profile.id, profile.agent_portrait)
}
