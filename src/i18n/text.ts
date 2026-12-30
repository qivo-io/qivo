import { createInstance, type i18n, type ResourceLanguage, type TOptions } from 'i18next'
import { useContext, useMemo } from 'react'
import { I18nContext, useTranslation } from 'react-i18next'
import { getAppI18n } from './active'

type Catalogs = {
  access: typeof import('./locales/en/access.json')
  adminBackgrounds: typeof import('./locales/en/adminBackgrounds.json')
  adminOps: typeof import('./locales/en/adminOps.json')
  adminOrgs: typeof import('./locales/en/adminOrgs.json')
  adminShell: typeof import('./locales/en/adminShell.json')
  auth: typeof import('./locales/en/auth.json')
  billing: typeof import('./locales/en/billing.json')
  board: typeof import('./locales/en/board.json')
  common: typeof import('./locales/en/common.json')
  dates: typeof import('./locales/en/dates.json')
  editor: typeof import('./locales/en/editor.json')
  helpers: typeof import('./locales/en/helpers.json')
  inbox: typeof import('./locales/en/inbox.json')
  modals: typeof import('./locales/en/modals.json')
  overview: typeof import('./locales/en/overview.json')
  people: typeof import('./locales/en/people.json')
  planner: typeof import('./locales/en/planner.json')
  projectSettings: typeof import('./locales/en/projectSettings.json')
  projects: typeof import('./locales/en/projects.json')
  roadmap: typeof import('./locales/en/roadmap.json')
  settings: typeof import('./locales/en/settings.json')
  store: typeof import('./locales/en/store.json')
  sync: typeof import('./locales/en/sync.json')
  tasks: typeof import('./locales/en/tasks.json')
  ui: typeof import('./locales/en/ui.json')
  workspace: typeof import('./locales/en/workspace.json')
}

type Keys<Catalog> = {
  [K in keyof Catalog & string]: Catalog[K] extends string
    ? K extends `${infer Key}_${'one' | 'other'}`
      ? Key
      : K
    : `${K}.${Keys<Catalog[K]>}`
}[keyof Catalog & string]

export type TextKey<Group extends keyof Catalogs> = Keys<Catalogs[Group]>
type Values = Record<string, string | number>
type Lookup = (key: string, options: TOptions) => string

declare const __QIVO_TEST_ENGLISH__: ResourceLanguage
let english: i18n | undefined

function active() {
  const instance = getAppI18n()
  if (instance || typeof __QIVO_TEST_ENGLISH__ === 'undefined') return instance
  if (!english) {
    english = createInstance()
    void english.init({
      initAsync: false,
      lng: 'en',
      resources: { en: __QIVO_TEST_ENGLISH__ },
      interpolation: { escapeValue: false },
    })
  }
  return english
}

const countFormats = new Map<string, Intl.NumberFormat>()

function formatCount(locale: string, count: number) {
  let format = countFormats.get(locale)
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21 })
    countFormats.set(locale, format)
  }
  return format.format(count)
}

function translator<Group extends keyof Catalogs>(
  group: Group,
  getInstance: () => i18n | undefined,
) {
  return (key: TextKey<Group>, values?: Values) => {
    const instance = getInstance()
    if (!instance?.t) return ''
    const t = instance.t as Lookup
    const count = typeof values?.count === 'number' ? values.count : undefined
    const replace =
      count === undefined ? values : { ...values, count: formatCount(instance.language, count) }
    return t(`${group}:${key}`, { defaultValue: '', replace, count })
  }
}

export function messages<Group extends keyof Catalogs>(group: Group) {
  return translator(group, active)
}

export function currentLocale() {
  return active()?.language ?? 'en'
}

function useAppTranslation() {
  const instance = useContext(I18nContext)?.i18n ?? active()
  return useTranslation('common', { i18n: instance }).i18n
}

export function useText<Group extends keyof Catalogs>(group: Group) {
  const instance = useAppTranslation()
  return useMemo(() => translator(group, () => instance), [group, instance, instance.language])
}

export function useCurrentLocale() {
  return useAppTranslation().language ?? 'en'
}
