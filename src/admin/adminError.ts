import { LIMITS } from '../../convex/lib/limits'
import { messages } from '../i18n/text'
import { limitSentence } from '../lib/fieldLimits'
import { pauseRefusalText } from '../lib/noticeText'
import type { SavePause } from '../lib/syncStatus'

const shell = messages('adminShell')
const orgs = messages('adminOrgs')

type Reason =
  | SavePause['kind']
  | 'actionLost'
  | 'checkDropped'
  | 'rowOutOfDate'
  | 'memberExists'
  | 'addressTaken'
  | 'reserved'
  | 'slugShape'
  | 'inviteMissing'
  | 'copyError'

export class AdminError extends Error {
  readonly reason: Reason

  constructor(reason: Reason) {
    super()
    this.reason = reason
  }

  override get message() {
    const reason = this.reason
    if (reason === 'offline' || reason === 'slow') return pauseRefusalText(reason)
    if (reason === 'slugShape') return limitSentence(LIMITS.slug)
    if (reason === 'reserved' || reason === 'inviteMissing' || reason === 'copyError')
      return orgs(reason)
    return shell(reason)
  }
}
