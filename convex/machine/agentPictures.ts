'use node'

import { v } from 'convex/values'
import { internal } from '../_generated/api'
import { internalAction } from '../_generated/server'
import {
  AGENT_PICTURE_FIELDS,
  type AgentPicture,
  type AgentPictureJson,
  isAgentPortrait,
  PERSONAL_AGENT_ONLY,
} from '../lib/agentPicture'
import { agentPictureBlob } from '../lib/agentPictureImage'
import { AGENT_PORTRAIT_COUNT } from '../lib/avatarColors'
import { vCredentialAccess } from '../lib/enums'
import { badRequest, forbidden } from '../lib/functions'
import { storeThenAttach } from './records'
import { conflictRetrying } from './registry'
import { needJson, refuseUnknownFields } from './shared'

function pictureFields(input: unknown, personalAgent: boolean) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw badRequest('The picture request must be a JSON object.')
  const fields = input as Record<string, unknown>
  refuseUnknownFields(fields, AGENT_PICTURE_FIELDS)
  if (!personalAgent) throw forbidden(PERSONAL_AGENT_ONLY)
  const { expected_version, portrait, image_base64, content_type } = fields
  if (typeof expected_version !== 'string' || !expected_version.trim())
    throw badRequest('expected_version must be the current picture version.')
  if ('portrait' in fields && !('image_base64' in fields) && !('content_type' in fields)) {
    if (portrait === null) return { expected_version, portrait: null }
    if (!isAgentPortrait(portrait))
      throw badRequest(`portrait must be an integer from 1 to ${AGENT_PORTRAIT_COUNT}, or null.`)
    return { expected_version, portrait }
  }
  if (
    !('portrait' in fields) &&
    typeof image_base64 === 'string' &&
    typeof content_type === 'string'
  )
    return { expected_version, image_base64, content_type }
  throw badRequest('Send either portrait or both image_base64 and content_type.')
}

export const setMyPicture = internalAction({
  args: { callerId: v.string(), access: vCredentialAccess, input: v.any() },
  handler: async (ctx, { input, ...principal }): Promise<{ picture: AgentPictureJson }> => {
    const runMutation = conflictRetrying(ctx)
    const personal = await runMutation(
      internal.machine.agentPictureWrites.checkMyPictureAccess,
      principal,
    )
    const request = pictureFields(typeof input === 'string' ? needJson(input) : input, personal)
    const apply = (picture: AgentPicture) =>
      runMutation(internal.machine.agentPictureWrites.applyMyPicture, {
        ...principal,
        expected_version: request.expected_version,
        picture,
      })
    if (request.portrait !== undefined) return await apply(request.portrait)
    const file = await agentPictureBlob(request.image_base64, request.content_type)
    return await storeThenAttach(ctx.storage, file, apply)
  },
})
