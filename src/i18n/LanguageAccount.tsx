import type { FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../../convex/_generated/api'
import { asciiEmail } from '../../convex/lib/email'
import { NoticeCard } from '../components/NoticeCard'
import { Button } from '../components/ui/button'
import { withinRequestBudget } from '../lib/authSession'
import { floatSlot } from '../lib/floatStack'
import { PROVIDER_SIGN_IN_MS, SIGN_IN_PARAM } from '../lib/providerSignIn'
import { useUpdateBlocker } from '../lib/updateSafety'
import { useLatest } from '../lib/useLatest'
import { LanguageStartup } from './AppLanguage'
import { useLanguage } from './languageContext'
import { isLocale, type Locale, readLastLanguage, rememberLanguage } from './locales'
import { Account, LanguageChoice, type LanguageSelection } from './useLanguageAccount'

type Preference = FunctionReturnType<typeof api.preferences.language>
type Client = {
  query: (ref: typeof api.preferences.language, args: Record<string, never>) => Promise<Preference>
  mutation: (
    ref: typeof api.preferences.setLanguage,
    args: { accountId: string; locale: Locale; onlyIfUnset?: boolean },
  ) => Promise<FunctionReturnType<typeof api.preferences.setLanguage>>
}

const PROVIDER_KEY = 'qivo:provider-language'
const VERIFY_KEY = 'qivo:verification-language'
const VERIFY_MS = 60 * 60_000

async function addressMatch(email: string, salt: string) {
  const bytes = new TextEncoder().encode(`${salt}:${asciiEmail(email)}`)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
}

function keepChoice(key: string, match: string, choice: LanguageSelection | null, salt = '') {
  try {
    const storage = key === PROVIDER_KEY ? sessionStorage : localStorage
    if (choice && match)
      storage.setItem(key, JSON.stringify({ match, ...choice, salt, at: Date.now() }))
    else storage.removeItem(key)
  } catch {}
}

function takeChoice(key: string) {
  try {
    const storage = key === PROVIDER_KEY ? sessionStorage : localStorage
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
      if (age >= 0 && age <= (key === PROVIDER_KEY ? PROVIDER_SIGN_IN_MS : VERIFY_MS))
        return {
          match: entry.match,
          salt: entry.salt,
          choice: { locale: entry.locale, onlyIfUnset: entry.onlyIfUnset },
        }
    }
  } catch {}
  return null
}

type Failure = {
  reason: 'loadFailed' | 'readFailed' | 'saveFailed' | 'unsupported'
  retry: () => void
}

export function LanguageAccount({
  children,
  client,
  admin = false,
}: {
  children: ReactNode
  client: Client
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
  const confirmed = useRef<{ id: string; choice: LanguageSelection } | null>(null)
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
  ) {
    const request = ++sequence.current
    if (!id) draft.current = choice
    const current = () => sequence.current === request
    const retry = () => {
      if (current()) void apply(id, choice)
    }
    const change = async (target: Locale) => {
      const loaded = await choose(target, id ? 'workspace' : 'gate')
      if (current() && id) setReadyAccount(id)
      return loaded
    }
    setFailure(null)
    setPending(true)
    try {
      let saved: Locale | null = null
      if (id) {
        try {
          const value = await withinRequestBudget(() => client.query(api.preferences.language, {}))
          if (!current()) return
          if (value.accountId !== id) throw new Error('Account changed')
          if (isLocale(value.locale)) saved = value.locale
        } catch {
          if (!current()) return
          await change('en')
          if (current()) setFailure({ reason: 'readFailed', retry })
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
          result = await client.mutation(api.preferences.setLanguage, {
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
          if (current()) setFailure({ reason: unsupported ? 'unsupported' : 'saveFailed', retry })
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
        setFailure({ reason: 'loadFailed', retry })
        return
      }
      if (selection || saved) rememberLanguage(target)
    } catch {
      if (current()) setRetryStartup(() => retry)
    } finally {
      if (current()) setPending(false)
    }
  })

  const connect = useLatest((id: string | null) => {
    if (account.current === id) return
    account.current = id
    setReadyAccount(null)
    setRetryStartup(undefined)
    draft.current = null
    const login = confirmed.current
    confirmed.current = null
    if (!id) {
      sequence.current++
      setPending(false)
      setFailure(null)
      void choose(readLastLanguage() ?? 'en')
      return
    }
    void apply(id, login?.id === id ? login.choice : null)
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
      keepChoice(VERIFY_KEY, '', null)
      if (!selected) return
      try {
        const salt = crypto.randomUUID()
        keepChoice(VERIFY_KEY, await addressMatch(email, salt), selected, salt)
      } catch {}
    },
  )
  const verified = useLatest(async (id: string, email: string) => {
    if (admin) return
    const entry = takeChoice(VERIFY_KEY)
    if (!entry || confirmed.current) return
    try {
      if (entry.match === (await addressMatch(email, entry.salt)))
        confirmed.current = { id, choice: entry.choice }
    } catch {}
  })
  const providerStarted = useLatest(
    (callbackURL: string, choice: LanguageSelection | null = draft.current) => {
      if (admin) return
      try {
        const nonce = new URL(callbackURL).searchParams.get(SIGN_IN_PARAM)
        keepChoice(PROVIDER_KEY, nonce?.slice(0, 32) ?? '', choice)
      } catch {}
    },
  )
  const providerReturned = useLatest((params: URLSearchParams, id: string) => {
    if (admin) return
    const nonce = params.get(SIGN_IN_PARAM)?.slice(0, 32)
    const entry = takeChoice(PROVIDER_KEY)
    confirmed.current = nonce && entry?.match === nonce ? { id, choice: entry.choice } : null
  })
  const select = (value: Locale) => {
    void apply(account.current, { locale: value, onlyIfUnset: false })
  }

  return (
    <Account.Provider
      value={{
        connect,
        readyAccount,
        startup: <LanguageStartup retry={retryStartup} retrying={pending} />,
        signIn: {
          signupLanguage,
          signedIn,
          awaitingVerification,
          verified,
          providerStarted,
          providerReturned,
        },
      }}
    >
      <LanguageChoice.Provider value={{ locale, busy: busy || pending, select }}>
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
              about={failure.reason}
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
