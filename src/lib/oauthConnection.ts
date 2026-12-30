import { createElement, Fragment, type ReactNode } from 'react'
import { messages } from '../i18n/text'

const t = messages('access')
const OAUTH_CONNECT_PATH = '/app/~/connect'

/** Preserve the provider-signed request through login without carrying the
 * cross-domain one-time token or unrelated callback parameters. The backend
 * verifies the signature and expiry before any client details are displayed. */
export function oauthConnectRequest(url: URL): { oauthQuery: string; returnURL: string } | null {
  if (url.pathname !== OAUTH_CONNECT_PATH) return null
  const names = new Set(url.searchParams.getAll('ba_param'))
  const query = new URLSearchParams()
  if (url.searchParams.has('sig') && names.size) {
    for (const [key, value] of url.searchParams) {
      if (key === 'sig' || key === 'ba_param' || names.has(key)) query.append(key, value)
    }
  }
  const oauthQuery = query.toString()
  return {
    oauthQuery,
    returnURL: `${url.origin}${OAUTH_CONNECT_PATH}${oauthQuery ? `?${oauthQuery}` : ''}`,
  }
}

/** What the connect page says when consent is refused: the server's
 * sentence (Better Auth's `error_description`, such as a login in no
 * organization), else a general one. */
export function consentFailure(error: object | null | undefined): string {
  const description = error && 'error_description' in error ? error.error_description : undefined
  return typeof description === 'string' && description.trim() ? description : t('connectionFailed')
}

export function connectionScopes(requested: readonly string[], allowChanges: boolean): string[] {
  return requested.filter((scope) => scope !== 'qivo:write' || allowChanges)
}

/** The provider repeats its login prompt until a session created after the
 * signed authorization request exists. This is presentation only; the server
 * enforces the signed prompt again when consent is submitted. */
export function oauthNeedsLogin(
  oauthQuery: string,
  sessionCreatedAt: string | number | Date,
): boolean {
  const params = new URLSearchParams(oauthQuery)
  if (!params.get('prompt')?.split(' ').includes('login')) return false
  const issuedAt = Number(params.get('ba_iat'))
  const createdAt = new Date(sessionCreatedAt).getTime()
  return (
    !Number.isFinite(issuedAt) ||
    issuedAt <= 0 ||
    !Number.isFinite(createdAt) ||
    createdAt < issuedAt
  )
}

export function connectionScopeLabel(scope: string): string {
  if (scope === 'qivo:read') return t('readScope')
  if (scope === 'qivo:write') return t('writeScope')
  if (scope === 'offline_access') return t('renewScope')
  return scope
}

export function connectionDetail(message: (slot: string) => string, detail: ReactNode) {
  const [before, after] = message('\uFFFC').split('\uFFFC')
  return createElement(Fragment, null, before, detail, after)
}
