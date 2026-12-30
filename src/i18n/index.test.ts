import { getI18n } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { createAppI18n, isCatalog } from './index'

const locales = ['en', 'fr']
const english = async () => ({ actions: { hideNotice: 'Hide notice' } })
const french = async () => ({ appUpdates: { updateNow: 'Mettre à jour' } })
const auth = {
  './locales/en/auth.json': async () => ({ form: { signIn: 'Sign in' } }),
  './locales/fr/auth.json': async () => ({ form: { signIn: 'Se connecter' } }),
}

afterEach(() => {
  vi.useRealTimers()
})

it('checks retry downloads against the plural forms of the requested language', () => {
  const keys = { board: { tasks_one: true, tasks_other: true } } as const
  const japanese = { board: { tasks_other: '{{count}} 件' } }
  const french = { tasks_one: '{{count}} tâche', tasks_other: '{{count}} tâches' }
  expect(isCatalog(japanese, keys, 'ja')).toBe(true)
  expect(isCatalog(japanese, keys, 'en')).toBe(false)
  expect(isCatalog({ board: french }, keys, 'fr')).toBe(false)
  expect(isCatalog({ board: { ...french, tasks_many: '{{count}} tâches' } }, keys, 'fr')).toBe(true)
})

it('opens with English messages ready without changing the global React translator', async () => {
  const previous = getI18n()
  const i18n = await createAppI18n(['en-US'])
  expect(i18n.t('appUpdates.updateNow')).toBe('Update now')
  expect(i18n.t('auth:form.signIn')).toBe('Sign in')
  expect(getI18n()).toBe(previous)
})

it('opens the demo gate before the planner and skips sign-in and Admin on /admin', async () => {
  vi.stubGlobal('location', { pathname: '/admin' })
  vi.stubEnv('VITE_APP_MODE', 'demo')
  vi.resetModules()
  try {
    const demo = await import('./index')
    const unused = vi.fn(async () => ({ title: 'Sign in' }))
    const board = vi.fn(async () => ({ title: 'Board' }))
    const load = demo.createLanguageLoader({
      locales,
      loaders: {
        './locales/en/common.json': english,
        './locales/en/auth.json': unused,
        './locales/en/adminShell.json': unused,
        './locales/en/workspace.json': async () => ({ demoIntro: 'Try Qivo' }),
        './locales/en/board.json': board,
      },
    })
    const gate = await load(['en'], 'gate')
    expect(gate.getResource('en', 'workspace', 'demoIntro')).toBe('Try Qivo')
    expect(board).not.toHaveBeenCalled()
    const i18n = await load(['en'], 'workspace')
    expect(i18n.getResource('en', 'board', 'title')).toBe('Board')
    expect(unused).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})

it('uses English for missing messages and never displays an unknown message ID', async () => {
  const i18n = await createAppI18n(['fr'], {
    locales,
    loaders: {
      ...auth,
      './locales/en/common.json': english,
      './locales/fr/common.json': french,
    },
  })
  expect(i18n.t('appUpdates.updateNow')).toBe('Mettre à jour')
  expect(i18n.t('actions.hideNotice')).toBe('Hide notice')
  expect(i18n.t('appUpdates.title')).toBe('')
})

it('uses English for the entire screen when only the selected sign-in catalog fails', async () => {
  const i18n = await createAppI18n(['fr'], {
    locales,
    loaders: {
      './locales/en/common.json': english,
      './locales/en/auth.json': auth['./locales/en/auth.json'],
      './locales/fr/common.json': french,
    },
  })
  expect(i18n.language).toBe('en')
  expect(i18n.t('actions.hideNotice')).toBe('Hide notice')
  expect(i18n.t('auth:form.signIn')).toBe('Sign in')
})

it('blocks sign-in when English sign-in messages are unavailable', async () => {
  await expect(
    createAppI18n(['en'], { locales, loaders: { './locales/en/common.json': english } }),
  ).rejects.toThrow(Error)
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
      ...auth,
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
      ...auth,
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
      ...auth,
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
