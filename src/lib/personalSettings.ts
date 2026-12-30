import { messages } from '../i18n/text'

const common = messages('common')
const t = messages('settings')

export const personalSettings = {
  preferences: {
    get label() {
      return common('settings.preferences')
    },
    sections: ['appearance', 'notifications', 'inbox'],
  },
  account: {
    get label() {
      return t('account')
    },
    sections: ['profile', 'mcp'],
  },
} as const

export type PersonalSettingsPage = keyof typeof personalSettings
export type PersonalSection = (typeof personalSettings)[PersonalSettingsPage]['sections'][number]

export function personalSettingsPage(page: string): PersonalSettingsPage | null {
  if (page === 'preferences' || page === 'account') return page
  if (!page.startsWith('account-')) return null
  return personalSettings.account.sections.some((id) => page === `account-${id}`)
    ? 'account'
    : 'preferences'
}
