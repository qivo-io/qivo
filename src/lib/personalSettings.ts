export const personalSettings = {
  preferences: { label: 'Preferences', sections: ['appearance', 'notifications', 'inbox'] },
  account: { label: 'Account', sections: ['profile', 'mcp'] },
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
