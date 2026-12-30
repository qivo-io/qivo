import type { i18n } from 'i18next'

let active: i18n | undefined

export function getAppI18n() {
  return active
}

export function setAppI18n(instance: i18n | undefined) {
  active = instance
}
