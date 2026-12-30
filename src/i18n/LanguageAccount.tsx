import type { ConnectionState } from 'convex/browser'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../../convex/_generated/api'
import { asciiEmail } from '../../convex/lib/email'
import { NoticeCard } from '../components/NoticeCard'
import { Button } from '../components/ui/button'
import { withinRequestBudget } from '../lib/authSession'
import { DEMO_MODE } from '../lib/demoMode'
import { floatSlot } from '../lib/floatStack'
import { PROVIDER_SIGN_IN_MS } from '../lib/providerSignIn'
import { syncStatus } from '../lib/syncStatus'
import { useUpdateBlocker } from '../lib/updateSafety'
import { useLatest } from '../lib/useLatest'
import { LanguageStartup } from './AppLanguage'
import { activeDemo, keepDemoLanguage, pendingDemoLanguage } from './demoLanguage'
import { useLanguage } from './languageContext'
import {
  clearLanguageHint,
  isLocale,
  type Locale,
  readLastLanguage,
  rememberLanguage,
} from './locales'
import {
  Account,
  type ConnectionSignIn,
  LanguageChoice,
  type LanguageSelection,
} from './useLanguageAccount'

type Preference = FunctionReturnType<typeof api.preferences.language>
type SetLanguage = typeof api.preferences.setLanguage
type Client = {
  query: (ref: typeof api.preferences.language, args: Record<string, never>) => Promise<Preference>
  connectionState: () => Pick<ConnectionState, 'isWebSocketConnected' | 'connectionCount'>
}

type DemoPreference = {
  connection: number
  preference: Promise<Preference | null>
  loaded: Promise<boolean>
}

function readPreference(client: Client) {
  return withinRequestBudget(() => client.query(api.preferences.language, {}))
}

function savingConnection(client: Client, expected?: number) {
  const { isWebSocketConnected, connectionCount } = client.connectionState()
  if (!isWebSocketConnected || syncStatus.down() || syncStatus.pause())
    throw new Error('Saving paused')
  if (expected !== undefined && expected !== connectionCount) throw new Error('Connection changed')
  return connectionCount
}

const PROVIDER_KEY = 'qivo:provider-language'
const CONNECTION_KEY = 'qivo:connection-language'
const VERIFY_KEY = 'qivo:verification-language'
const VERIFY_MS = 60 * 60_000

async function digest(value: string, salt: string) {
  const bytes = new TextEncoder().encode(`${salt}:${value}`)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
}

function keepChoice(key: string, match: string, choice: LanguageSelection | null, salt = '') {
  try {
    const storage = key === VERIFY_KEY ? localStorage : sessionStorage
    if (choice && match)
      storage.setItem(key, JSON.stringify({ match, ...choice, salt, at: Date.now() }))
    else storage.removeItem(key)
  } catch {}
}

function takeChoice(key: string) {
  try {
    const storage = key === VERIFY_KEY ? localStorage : sessionStorage
    const raw = storage.getItem(key)
    if (!raw) return null
    storage.removeItem(key)
    const entry: unknown = JSON.parse(raw)
    if (
      entry &&
      typeof entry === 'object' &&
      'match' in entry &&
      typeof entry.match === 'string' &&
      'salt' in entry &&
      typeof entry.salt === 'string' &&
      'locale' in entry &&
      isLocale(entry.locale) &&
      'onlyIfUnset' in entry &&
      typeof entry.onlyIfUnset === 'boolean' &&
      'at' in entry &&
      typeof entry.at === 'number'
    ) {
      const age = Date.now() - entry.at
      if (age >= 0 && age <= (key === VERIFY_KEY ? VERIFY_MS : PROVIDER_SIGN_IN_MS))
        return {
          match: entry.match,
          salt: entry.salt,
          choice: { locale: entry.locale, onlyIfUnset: entry.onlyIfUnset },
        }
    }
  } catch {}
  return null
}

async function keepBoundChoice(key: string, value: string, choice: LanguageSelection) {
  keepChoice(key, '', null)
  try {
    const salt = crypto.randomUUID()
    keepChoice(key, await digest(value, salt), choice, salt)
  } catch {}
}

async function takeBoundChoice(key: string, value: string) {
  const entry = takeChoice(key)
  if (entry && value) {
    try {
      if (entry.match === (await digest(value, entry.salt))) return entry.choice
    } catch {}
  }
  return null
}

function providerChoice(attempt: string) {
  const entry = takeChoice(PROVIDER_KEY)
  return entry?.match === attempt ? entry.choice : null
}

type Failure = {
  request: number
  reason: 'loadFailed' | 'readFailed' | 'saveFailed' | 'unsupported'
  retry: () => void
}

export function LanguageAccount({
  children,
  client,
  saveLanguage,
  admin = false,
}: {
  children: ReactNode
  client: Client
  saveLanguage: (choice: FunctionArgs<SetLanguage>) => Promise<FunctionReturnType<SetLanguage>>
  admin?: boolean
}) {
  const { t, i18n } = useTranslation('common')
  const { locale, busy, choose } = useLanguage()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [readyAccount, setReadyAccount] = useState<string | null>(null)
  const [retryStartup, setRetryStartup] = useState<() => void>()
  const account = useRef<string | null>(null)
  const draft = useRef<LanguageSelection | null>(null)
  const openingDemo = useRef(false)
  const demoSelection = useRef<{ choice: LanguageSelection; loaded: Promise<boolean> } | null>(null)
  const confirmed = useRef<{
    id: string
    choice: LanguageSelection | null
    demo?: DemoPreference
  } | null>(null)
  const sequence = useRef(0)
  useUpdateBlocker(busy || pending)

  useLayoutEffect(() => {
    return () => {
      sequence.current++
      account.current = null
    }
  }, [])

  const apply = useLatest(async function apply(
    id: string | null,
    choice: LanguageSelection | null,
    demo?: DemoPreference,
  ) {
    const request = ++sequence.current
    if (!id) draft.current = choice
    const current = () => sequence.current === request
    const retry = (opening?: DemoPreference) => {
      if (current()) void apply(id, choice, opening)
    }
    const fail = (reason: Failure['reason']) => {
      if (current()) setFailure({ request, reason, retry: () => retry() })
    }
    const change = async (target: Locale) => {
      const loading = choose(target, id ? 'workspace' : 'gate')
      if (!id && choice && DEMO_MODE) demoSelection.current = { choice, loaded: loading }
      const loaded = await loading
      if (current() && id) {
        if (DEMO_MODE) clearLanguageHint()
        setReadyAccount(id)
      }
      return loaded
    }
    setFailure(null)
    setPending(true)
    let fallback: DemoPreference | undefined
    try {
      if (demo && choice && !(await demo.loaded)) {
        if (!current()) return
        fallback = demo
        await change('en')
        fail('loadFailed')
        return
      }
      if (!current()) return
      if (demo && choice) keepDemoLanguage(choice)
      let saved: Locale | null = null
      let connection: number | undefined
      if (id) {
        try {
          if (choice) connection = savingConnection(client, demo?.connection)
          const value = await (demo?.preference ?? readPreference(client))
          if (!current()) return
          if (value?.accountId !== id) throw new Error('Account changed')
          if (choice) savingConnection(client, connection)
          if (isLocale(value.locale)) saved = value.locale
        } catch {
          if (!current()) return
          if (choice && readyAccount === id) fail('saveFailed')
          else {
            await change('en')
            fail('readFailed')
          }
          return
        }
      }
      const selection = choice?.onlyIfUnset && saved ? null : choice?.locale
      let target = selection ?? saved ?? 'en'
      let loaded = await change(target)
      if (!current()) return
      if (loaded && selection && id && selection !== saved) {
        let result: Locale | null
        try {
          savingConnection(client, connection)
          result = await saveLanguage({
            accountId: id,
            locale: selection,
            ...(choice?.onlyIfUnset && { onlyIfUnset: true }),
          })
        } catch (error) {
          if (!current()) return
          const unsupported =
            error instanceof ConvexError && error.data?.reason === 'unsupported_locale'
          if (await change(saved ?? 'en')) {
            if (current() && saved) rememberLanguage(saved)
          }
          fail(unsupported ? 'unsupported' : 'saveFailed')
          return
        }
        if (!current()) return
        if (result && result !== target) {
          target = result
          loaded = await change(target)
        }
      }
      if (!current()) return
      if (!loaded) {
        draft.current = null
        fail('loadFailed')
        return
      }
      if (!id && DEMO_MODE && choice) keepDemoLanguage(choice)
      else if (selection || saved) rememberLanguage(target)
    } catch {
      if (current()) setRetryStartup(() => () => retry(fallback))
    } finally {
      if (current()) setPending(false)
    }
  })

  const connect = useLatest((id: string | null, reset: boolean) => {
    const resetOpening = reset && (openingDemo.current || !!demoSelection.current)
    if (DEMO_MODE) openingDemo.current = !!activeDemo()
    if (account.current === id && !resetOpening) return
    account.current = id
    setReadyAccount(null)
    setRetryStartup(undefined)
    draft.current = null
    demoSelection.current = null
    const login = confirmed.current
    confirmed.current = null
    if (!id) {
      sequence.current++
      setPending(false)
      setFailure(null)
      void choose(readLastLanguage() ?? 'en')
      return
    }
    if (!DEMO_MODE) clearLanguageHint()
    if (login?.id === id) void apply(id, login.choice, login.demo)
    else void apply(id, null)
  })

  const openDemo = useLatest(
    (id: string, creating: boolean, read: Omit<DemoPreference, 'loaded'>) => {
      const requested = i18n.options.lng
      const restored = creating ? requested : pendingDemoLanguage()
      const selection =
        !creating && demoSelection.current?.choice.onlyIfUnset ? null : demoSelection.current
      confirmed.current = {
        id,
        choice:
          selection?.choice ??
          (isLocale(restored) ? { locale: restored, onlyIfUnset: creating } : null),
        demo: { ...read, loaded: selection?.loaded ?? Promise.resolve(requested === locale) },
      }
    },
  )
  const prepareDemo = useLatest((id: string) => {
    openingDemo.current = true
    const read = {
      connection: client.connectionState().connectionCount,
      preference: readPreference(client).catch(() => null),
    }
    return (creating: boolean) => openDemo(id, creating, read)
  })

  const signupLanguage = useLatest(() => {
    if (draft.current) return draft.current
    const loadedAsRequested = i18n.options.lng === locale
    return loadedAsRequested ? { locale, onlyIfUnset: true } : null
  })
  const signedIn = useLatest(
    (id: string | undefined, choice: LanguageSelection | null = draft.current) => {
      draft.current = null
      confirmed.current = id && choice ? { id, choice } : null
    },
  )
  const awaitingVerification = useLatest(
    async (email: string, selected: LanguageSelection | null = draft.current) => {
      if (admin) return
      draft.current = null
      confirmed.current = null
      if (selected) await keepBoundChoice(VERIFY_KEY, asciiEmail(email), selected)
    },
  )
  const verified = useLatest(async (id: string, email: string) => {
    if (admin) return
    const choice = await takeBoundChoice(VERIFY_KEY, asciiEmail(email))
    if (choice && !confirmed.current) confirmed.current = { id, choice }
  })
  const providerStarted = useLatest(
    (attempt: string, choice: LanguageSelection | null = draft.current) => {
      if (!admin) keepChoice(PROVIDER_KEY, attempt, choice)
    },
  )
  const providerReturned = useLatest((id: string, attempt: string) => {
    if (!admin) signedIn(id, providerChoice(attempt))
  })
  const redirecting = useLatest(async (token: string, source?: ConnectionSignIn) => {
    if (admin) return
    let choice = draft.current
    if (source && 'attempt' in source) choice = providerChoice(source.attempt)
    if (source && 'verifiedEmail' in source) {
      const signup = await takeBoundChoice(VERIFY_KEY, asciiEmail(source.verifiedEmail))
      choice ??= signup
    }
    if (choice) await keepBoundChoice(CONNECTION_KEY, token, choice)
  })
  const resumed = useLatest(async (id: string, token: string) => {
    if (admin) return
    const choice = await takeBoundChoice(CONNECTION_KEY, token)
    if (choice && !confirmed.current) confirmed.current = { id, choice }
  })
  const select = (value: Locale) => {
    const choice = {
      locale: value,
      onlyIfUnset: DEMO_MODE && !readyAccount && !openingDemo.current,
    }
    if (DEMO_MODE && account.current && !readyAccount) keepDemoLanguage(choice)
    void apply(account.current, choice)
  }

  return (
    <Account.Provider
      value={{
        connect,
        readyAccount,
        startup: <LanguageStartup retry={retryStartup} retrying={pending} />,
        startupFailed: !!retryStartup,
        signIn: {
          prepareDemo,
          signupLanguage,
          signedIn,
          awaitingVerification,
          verified,
          providerStarted,
          providerReturned,
          redirecting,
          resumed,
        },
      }}
    >
      <LanguageChoice.Provider
        value={{ locale, busy: (busy || pending) && !(DEMO_MODE && !readyAccount), select }}
      >
        {children}
      </LanguageChoice.Provider>
      {failure &&
        createPortal(
          <div role="alert">
            <NoticeCard
              kind="language"
              title={t(`language.${failure.reason}`)}
              line={t(
                failure.reason === 'readFailed' || failure.reason === 'loadFailed'
                  ? 'language.usingEnglish'
                  : 'language.unchanged',
              )}
              about={String(failure.request)}
              actions={
                <Button type="button" onClick={failure.retry}>
                  {t('actions.tryAgain')}
                </Button>
              }
            />
          </div>,
          floatSlot('snapshot'),
        )}
    </Account.Provider>
  )
}
