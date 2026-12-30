import { createContext, type ReactElement, useContext, useLayoutEffect } from 'react'
import type { Locale } from './locales'

export type LanguageSelection = { locale: Locale; onlyIfUnset: boolean }

type SignIn = {
  signupLanguage: () => LanguageSelection | null
  signedIn: (id: string | undefined, choice?: LanguageSelection | null) => void
  awaitingVerification: (email: string, choice?: LanguageSelection | null) => Promise<void>
  verified: (id: string, email: string) => Promise<void>
  providerStarted: (callbackURL: string, choice?: LanguageSelection | null) => void
  providerReturned: (params: URLSearchParams, id: string) => void
}

const inert: SignIn = {
  signupLanguage: () => null,
  signedIn() {},
  async awaitingVerification() {},
  async verified() {},
  providerStarted() {},
  providerReturned() {},
}

export const Account = createContext<{
  connect: (id: string | null) => void
  readyAccount: string | null
  startup: ReactElement
  signIn: SignIn
} | null>(null)

export const LanguageChoice = createContext<{
  locale: Locale
  busy: boolean
  select: (locale: Locale) => void
} | null>(null)

export function useLanguageAccount(accountId: string | null) {
  const account = useContext(Account)
  const connect = account?.connect
  useLayoutEffect(() => {
    connect?.(accountId)
  }, [connect, accountId])
  return {
    ...(account?.signIn ?? inert),
    languageStartup:
      account && (!accountId || account.readyAccount !== accountId) ? account.startup : null,
  }
}
