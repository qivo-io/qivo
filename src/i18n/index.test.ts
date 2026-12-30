import { getI18n } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { createAppI18n } from './index'

const locales = ['en', 'fr']
const english = async () => ({ actions: { hideNotice: 'Hide notice' } })
const french = async () => ({ appUpdates: { updateNow: 'Mettre à jour' } })

afterEach(() => {
  vi.useRealTimers()
})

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

it('opens in English after 15 seconds and ignores the selected catalog arriving late', async () => {
  vi.useFakeTimers()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const startup = createAppI18n(['fr'], {
    locales,
    loaders: {
      './locales/en/common.json': english,
      './locales/fr/common.json': () => pending.then(french),
    },
  })
  await vi.advanceTimersByTimeAsync(15_000)
  const i18n = await Promise.race([startup, undefined])
  expect(i18n?.language).toBe('en')
  expect(i18n?.t('actions.hideNotice')).toBe('Hide notice')
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(i18n?.hasResourceBundle('fr', 'common')).toBe(false)
})

it('rejects startup after 15 seconds without English even if the selected language loaded', async () => {
  vi.useFakeTimers()
  const failed = vi.fn()
  void createAppI18n(['fr'], {
    locales,
    loaders: {
      './locales/en/common.json': () => new Promise(() => {}),
      './locales/fr/common.json': french,
    },
  }).catch(failed)
  await vi.advanceTimersByTimeAsync(14_999)
  expect(failed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(failed).toHaveBeenCalledWith(expect.any(Error))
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
