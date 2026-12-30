import { messages } from '../i18n/text'
import type { UserVM } from '../store/planner'

const t = messages('helpers')

export const ORG_ROLE_LABELS: Record<UserVM['orgRole'], string> = {
  get admin() {
    return t('roleAdmin')
  },
  get user() {
    return t('roleUser')
  },
  get viewer() {
    return t('roleViewer')
  },
  get guest() {
    return t('roleGuest')
  },
}
