import { type Infer, v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import {
  chosenPortrait,
  originalPortrait,
  resolvePortrait,
  SAMPLE_AGENT_PORTRAIT,
} from './agentPortraits'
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

type VersionedAgent = Pick<
  Doc<'profiles'>,
  | 'id'
  | 'agent_picture_version'
  | 'agent_portrait'
  | 'avatar_storage_id'
  | 'sample_avatar'
  | 'agent_default_portrait'
>

export function agentPictureVersion(agent: VersionedAgent): string {
  const version = agent.agent_picture_version ?? `initial:${agent.id}`
  if (agent.avatar_storage_id) return version
  if (agent.agent_portrait === undefined && agent.sample_avatar === 'atlas')
    return `sample:${SAMPLE_AGENT_PORTRAIT}:${version}`
  const original =
    agent.agent_portrait ?? agent.agent_default_portrait ?? originalPortrait(agent.id)
  const current = resolvePortrait(original)
  return original === current ? version : `replacement:${current}:${version}`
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
