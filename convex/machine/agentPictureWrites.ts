import { v } from 'convex/values'
import { internalMutation } from '../_generated/server'
import { changeAgentPicture } from '../files'
import { agentPictureJson, PERSONAL_AGENT_ONLY, vAgentPicture } from '../lib/agentPicture'
import { asMachineCaller } from '../lib/core'
import { vCredentialAccess } from '../lib/enums'
import { forbidden } from '../lib/functions'
import { activeAgent } from '../lib/personalAgents'

const principal = { callerId: v.string(), access: vCredentialAccess }

export const checkMyPictureAccess = internalMutation({
  args: principal,
  handler: async (ctx, { callerId, access }) =>
    activeAgent(await asMachineCaller(ctx, callerId, access)),
})

export const applyMyPicture = internalMutation({
  args: { ...principal, expected_version: v.string(), picture: vAgentPicture },
  handler: async (ctx, { callerId, access, expected_version, picture }) => {
    const me = await asMachineCaller(ctx, callerId, access)
    if (!activeAgent(me)) throw forbidden(PERSONAL_AGENT_ONLY)
    const saved = await changeAgentPicture(ctx, me, picture, { version: expected_version })
    return { picture: await agentPictureJson(me.id, saved) }
  },
})
