import { readdirSync, readFileSync } from 'node:fs'

const english = new URL('../src/i18n/locales/en/', import.meta.url)
const catalogs = Object.fromEntries(
  readdirSync(english)
    .filter((name) => name.endsWith('.json'))
    .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(new URL(name, english), 'utf8'))]),
)

export const catalogKeys = JSON.stringify(catalogs, (_, value) =>
  typeof value === 'string' ? true : value,
)
export const testEnglish = JSON.stringify(catalogs)
