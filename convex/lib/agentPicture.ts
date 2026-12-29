import { type Infer, v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { chosenPortrait } from './agentPortraits'
import { agentPortraitIds } from './avatarColors'

export const AGENT_PICTURE_FIELDS = [
  'expected_version',
  'portrait',
  'image_base64',
  'content_type',
] as const
export const PERSONAL_AGENT_ONLY = 'Only a personal agent can change its own picture.'

export const vAgentPicture = v.union(v.id('_storage'), v.number(), v.null())
export type AgentPicture = Infer<typeof vAgentPicture>

export function isAgentPortrait(value: unknown): value is number {
  return typeof value === 'number' && agentPortraitIds.includes(value)
}

export function currentProfilePicture(profile: Doc<'profiles'>): AgentPicture {
  return profile.avatar_storage_id ?? chosenPortrait(profile)
}

export function agentPictureVersion(agent: Doc<'profiles'>): string {
  return agent.agent_picture_version ?? `initial:${agent.id}`
}

export type AgentPictureJson = {
  kind: 'portrait' | 'default' | 'upload'
  portrait: number | null
  version: string
}

export function agentPictureJson(agent: Doc<'profiles'>): AgentPictureJson {
  const picture = currentProfilePicture(agent)
  return {
    kind: picture === null ? 'default' : typeof picture === 'number' ? 'portrait' : 'upload',
    portrait: typeof picture === 'number' ? picture : null,
    version: agentPictureVersion(agent),
  }
}
