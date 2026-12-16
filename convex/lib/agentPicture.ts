import { type Infer, v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { digestText } from './archiveCursorSeal'
import { AGENT_PORTRAIT_COUNT } from './avatarColors'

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
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= AGENT_PORTRAIT_COUNT
  )
}

export function currentAgentPicture(agent: Doc<'profiles'>): AgentPicture {
  return agent.avatar_storage_id ?? agent.agent_portrait ?? null
}

export type AgentPictureJson = {
  kind: 'portrait' | 'default' | 'upload'
  portrait: number | null
  version: string
}

export async function agentPictureJson(
  id: string,
  picture: AgentPicture,
): Promise<AgentPictureJson> {
  return {
    kind: picture === null ? 'default' : typeof picture === 'number' ? 'portrait' : 'upload',
    portrait: typeof picture === 'number' ? picture : null,
    version: await digestText(JSON.stringify(['agent-picture', id, picture])),
  }
}
