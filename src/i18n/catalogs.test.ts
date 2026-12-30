import { expect, it } from 'vitest'
import { releasedLocales } from './locales'

type Catalog = { [key: string]: string | Catalog }
type Signature = { [key: string]: Set<string> | Signature }

const catalogs = import.meta.glob<Catalog>('./locales/*/*.json', {
  eager: true,
  import: 'default',
})

function signature(catalog: Catalog, pluralForms?: readonly string[]): Signature {
  expect(catalog).toBeTypeOf('object')
  expect(Array.isArray(catalog)).toBe(false)
  expect(Object.keys(catalog).length).toBeGreaterThan(0)
  const result: Signature = Object.create(null)
  for (const [key, message] of Object.entries(catalog)) {
    if (typeof message !== 'string') {
      result[key] = signature(message, pluralForms)
      continue
    }

    expect(message.trim(), key).not.toBe('')
    const placeholder = /\{\{\s*([^{}\s]+)\s*\}\}/g
    const variables = new Set(Array.from(message.matchAll(placeholder), (match) => match[1]))
    expect(message.replace(placeholder, ''), key).not.toMatch(/\{\{|\}\}/)
    const plural = key.match(/^(.+)_(zero|one|two|few|many|other)$/)
    if (plural && pluralForms) {
      expect(variables, key).toContain('count')
      for (const form of pluralForms) result[`${plural[1]}_${form}`] = variables
    } else {
      result[key] = variables
    }
  }
  return result
}

function checkCatalog(locale: string, english: Catalog, catalog: Catalog) {
  const forms = new Intl.PluralRules(locale).resolvedOptions().pluralCategories
  expect(signature(catalog), locale).toEqual(signature(english, forms))
}

it('matches English namespaces, message IDs and variables with the plural forms of each locale', () => {
  const byLocale: Record<string, Catalog> = Object.create(null)
  for (const [path, catalog] of Object.entries(catalogs)) {
    const [, , locale, namespace] = path.split('/')
    byLocale[locale] ??= {}
    byLocale[locale][namespace] = catalog
  }
  expect(byLocale.en).toHaveProperty(['common.json'])

  for (const locale of new Set([...releasedLocales, ...Object.keys(byLocale)])) {
    checkCatalog(locale, byLocale.en, byLocale[locale])
  }
})

it('rejects missing and extra messages and renamed variables', () => {
  const english = { save: 'Save', welcome: 'Hello {{name}}' }
  const german = { save: 'Speichern', welcome: 'Hallo {{name}}' }
  checkCatalog('de', english, german)
  expect(() => checkCatalog('de', english, { save: german.save })).toThrow()
  expect(() => checkCatalog('de', english, { ...german, cancel: 'Abbrechen' })).toThrow()
  expect(() => checkCatalog('de', english, { ...german, welcome: 'Hallo {{user}}' })).toThrow()
})

it('accepts only _other in Japanese but requires _one in English and more forms in Polish', () => {
  const other = { hours_other: '{{count}} hours' }
  const english = { ...other, hours_one: '{{count}} hour' }
  checkCatalog('ja', english, { hours_other: '{{count}}時間' })
  expect(() => checkCatalog('en', other, other)).toThrow()
  expect(() => checkCatalog('pl', english, english)).toThrow()
})
