/* The app's reading of the limits registry (convex/lib/limits.ts). A text
   counts as the server counts it, UTF-16 code units after trimming, so a
   field and the store refuse exactly what the server would. */

import { LIMITS, type Limit, outsideWhole, overText } from '../../convex/lib/limits'
import { currentLocale, messages, type TextKey } from '../i18n/text'

const t = messages('helpers')

/** Whether `value`, trimmed as the server trims it, is over `limit`. A Save
    button stays disabled while this holds. */
export const overLimit = (limit: Limit, value: string): boolean => overText(limit, value.trim())

/** A person name as the server stores and counts it. */
export { cleanName } from '../../convex/lib/limits'

/** Whether a field shows its count: from 90 percent of the cap, and always
    when over it. `count` is the trimmed length. */
export const nearLimit = (limit: Limit, count: number): boolean => count >= limit.max * 0.9

/** "245/255": a trimmed length and the cap, as a field's counter shows them. */
export const countText = (limit: Limit, count: number): string =>
  `${count.toLocaleString(currentLocale())}/${limit.max.toLocaleString(currentLocale())}`

/** A typed number as a whole number within `limit`, or null when it is not
    one, such as 0, 169 or 37.5 for plannable hours. */
export const wholeIn = (limit: Limit, raw: string): number | null => {
  const n = Number(raw)
  return raw.trim() === '' || outsideWhole(limit, n) ? null : n
}

/** A server message as a sentence the app shows: capitalized and ending with
    a period. Registry refusals and `rule` refusals start lowercase. */
export const sentence = (message: string): string =>
  message.charAt(0).toUpperCase() + message.slice(1) + (/[.!?。！？]$/.test(message) ? '' : '.')

const limitKeys = new Map<Limit, TextKey<'helpers'>>([
  [LIMITS.title, 'limitTitle'],
  [LIMITS.description, 'limitDescription'],
  [LIMITS.comment, 'limitComment'],
  [LIMITS.projectName, 'limitProjectName'],
  [LIMITS.projectDescription, 'limitProjectDescription'],
  [LIMITS.teamName, 'limitTeamName'],
  [LIMITS.milestoneName, 'limitMilestoneName'],
  [LIMITS.orgName, 'limitOrgName'],
  [LIMITS.personName, 'limitPersonName'],
  [LIMITS.keyName, 'limitKeyName'],
  [LIMITS.tokenName, 'limitTokenName'],
  [LIMITS.labelName, 'limitLabelName'],
  [LIMITS.deleteReason, 'limitDeleteReason'],
  [LIMITS.archiveReason, 'limitArchiveReason'],
  [LIMITS.search, 'limitSearch'],
  [LIMITS.email, 'limitEmail'],
  [LIMITS.attachmentName, 'limitAttachmentName'],
  [LIMITS.imageTitle, 'limitImageTitle'],
  [LIMITS.imageCreator, 'limitImageCreator'],
  [LIMITS.imageLocation, 'limitImageLocation'],
  [LIMITS.imageRemoveNote, 'limitImageRemoveNote'],
  [LIMITS.proposalDeclineNote, 'limitProposalDeclineNote'],
  [LIMITS.curationKeyName, 'limitCurationKeyName'],
  [LIMITS.planName, 'limitPlanName'],
  [LIMITS.slug, 'limitSlug'],
  [LIMITS.avatarSize, 'limitAvatarSize'],
  [LIMITS.backgroundSize, 'limitBackgroundSize'],
  [LIMITS.subtasks, 'limitSubtasks'],
  [LIMITS.moveSubtree, 'limitMoveSubtree'],
  [LIMITS.attachments, 'limitAttachments'],
  [LIMITS.labels, 'limitLabels'],
  [LIMITS.followers, 'limitFollowers'],
  [LIMITS.mentions, 'limitMentions'],
  [LIMITS.personalAgents, 'limitPersonalAgents'],
  [LIMITS.personalAgentKeys, 'limitPersonalAgentKeys'],
  [LIMITS.boardTasks, 'limitBoardTasks'],
  [LIMITS.milestoneProjects, 'limitMilestoneProjects'],
  [LIMITS.teamSyncTasks, 'limitTeamSyncTasks'],
  [LIMITS.roadmapTasks, 'limitRoadmapTasks'],
  [LIMITS.roadmapWeeks, 'limitRoadmapWeeks'],
  [LIMITS.billingSeats, 'limitBillingSeats'],
  [LIMITS.invitePeople, 'limitInvitePeople'],
  [LIMITS.remainingHours, 'limitRemainingHours'],
  [LIMITS.reviewHours, 'limitReviewHours'],
  [LIMITS.snooze, 'limitSnooze'],
  [LIMITS.links, 'limitLinks'],
  [LIMITS.plannableHours, 'limitPlannableHours'],
  [LIMITS.attachmentLimit, 'limitAttachmentLimit'],
  [LIMITS.attachmentSize, 'limitAttachmentSize'],
])

export function limitSentence(limit: Limit): string {
  const key = limitKeys.get(limit)
  if (!key) return sentence(limit.refusal)
  const locale = currentLocale()
  return t(key, {
    max: limit.max.toLocaleString(locale),
    min: limit.min?.toLocaleString(locale) ?? '',
  })
}
