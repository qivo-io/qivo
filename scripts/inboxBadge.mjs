import { readFileSync } from 'node:fs'
import { createInstance } from 'i18next'
import './limits.mjs'

const { inboxBadgeFor } = await import('../src/lib/inboxBadgeRule.ts')
const catalog = new URL('../src/i18n/locales/en/inbox.json', import.meta.url)
const english = createInstance()
await english.init({
  lng: 'en',
  resources: { en: { inbox: JSON.parse(readFileSync(catalog, 'utf8')) } },
})

export function inboxBadge(summary) {
  return inboxBadgeFor(summary, english.getFixedT('en', 'inbox'))
}
