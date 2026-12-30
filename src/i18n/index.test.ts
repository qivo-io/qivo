import { getI18n } from 'react-i18next'
import { expect, it } from 'vitest'
import { createAppI18n } from './index'

const locales = ['en', 'fr']
const english = async () => ({ actions: { hideNotice: 'Hide notice' } })
const french = async () => ({ appUpdates: { updateNow: 'Mettre à jour' } })

it('opens with English messages ready without changing the global React translator', async () => {
  const previous = getI18n()
  const i18n = await createAppI18n(['en-US'])
  expect(i18n.t('appUpdates.updateNow')).toBe('Update now')
  expect(getI18n()).toBe(previous)
})

it('uses English for missing messages and never displays an unknown message ID', async () => {
  const i18n = await createAppI18n(['fr'], {
    locales,
    loaders: {
      './locales/en/common.json': english,
      './locales/fr/common.json': french,
    },
  })
  expect(i18n.t('appUpdates.updateNow')).toBe('Mettre à jour')
  expect(i18n.t('actions.hideNotice')).toBe('Hide notice')
  expect(i18n.t('appUpdates.title')).toBe('')
})

it('starts in English when the selected catalog is unavailable', async () => {
  const i18n = await createAppI18n(['fr'], {
    locales,
    loaders: { './locales/en/common.json': english },
  })
  expect(i18n.language).toBe('en')
  expect(i18n.t('actions.hideNotice')).toBe('Hide notice')
})

it('blocks startup until a retry loads English even when the selected catalog loads', async () => {
  let offline = true
  const catalogs = {
    locales,
    loaders: {
      './locales/en/common.json': async () => {
        if (offline) throw new Error('Offline')
        return english()
      },
      './locales/fr/common.json': french,
    },
  }
  await expect(createAppI18n(['fr'], catalogs)).rejects.toThrow(Error)
  offline = false
  const i18n = await createAppI18n(['fr'], catalogs)
  expect(i18n.t('actions.hideNotice')).toBe('Hide notice')
  expect(i18n.t('appUpdates.updateNow')).toBe('Mettre à jour')
})
