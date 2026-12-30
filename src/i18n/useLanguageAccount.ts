import { createContext, type ReactElement, useContext, useLayoutEffect } from 'react'
import type { Locale } from './locales'

export type LanguageSelection = { locale: Locale; onlyIfUnset: boolean }
export type ConnectionSignIn = { attempt: string } | { verifiedEmail: string }

type SignIn = {
  prepareDemo: (id: string) => (creating: boolean) => void
  signupLanguage: () => LanguageSelection | null
  signedIn: (id: string | undefined, choice?: LanguageSelection | null) => void
  awaitingVerification: (email: string, choice?: LanguageSelection | null) => Promise<void>
  verified: (id: string, email: string) => Promise<void>
  providerStarted: (attempt: string, choice?: LanguageSelection | null) => void
  providerReturned: (id: string, attempt: string) => void
  redirecting: (token: string, source?: ConnectionSignIn) => Promise<void>
  resumed: (id: string, token: string) => Promise<void>
}

const inert: SignIn = {
  prepareDemo: () => () => {},
  signupLanguage: () => null,
  signedIn() {},
  async awaitingVerification() {},
  async verified() {},
  providerStarted() {},
  providerReturned() {},
  async redirecting() {},
  async resumed() {},
}

export const Account = createContext<{
  connect: (id: string | null, reset: boolean) => void
  readyAccount: string | null
  startup: ReactElement
  startupFailed: boolean
  signIn: SignIn
} | null>(null)

export const LanguageChoice = createContext<{
  locale: Locale
  busy: boolean
  select: (choice: LanguageSelection) => void
} | null>(null)

export function useLanguageAccount(accountId: string | null, reset = false) {
  const account = useContext(Account)
  const connect = account?.connect
  useLayoutEffect(() => {
    connect?.(accountId, reset)
  }, [connect, accountId, reset])
  return {
    ...(account?.signIn ?? inert),
    languageStartupFailed: account?.startupFailed,
    languageStartup:
      account && (!accountId || account.readyAccount !== accountId) ? account.startup : null,
  }
}
