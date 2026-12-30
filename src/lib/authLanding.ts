import { SIGN_IN_PARAM } from './providerSignIn'

export const INVITE_TOKEN = /^[a-f0-9]{1,2048}$/

export function emailLink({ hash, pathname, search }: Location | URL) {
  if (pathname === '/app' && !hash && !search) {
    const saved = window.history.state?.qivoInvite
    if (typeof saved?.token === 'string' && INVITE_TOKEN.test(saved.token)) {
      return { signup: saved.signup === true, invite: saved.token, takeVerificationToken: null }
    }
  }
  const match = /^#(signup|signin|verify)\?(.*)$/.exec(hash)
  if (!match) return null
  const params = new URLSearchParams(match[2])
  const verify = match[1] === 'verify'
  const invite = pathname === '/app' ? params.get('invite') : null
  if (!verify && invite === null) return null
  if (pathname !== '/app' && pathname !== '/app/~/connect') return null
  let verificationToken = params.get('token') ?? ''
  return {
    signup: match[1] === 'signup',
    invite,
    takeVerificationToken: verify
      ? () => {
          const token = verificationToken
          verificationToken = ''
          return token
        }
      : null,
  }
}

export function captureAuthLanding(stopWatching?: () => void) {
  const url = new URL(window.location.href)
  const link = emailLink(url)
  const checkLinkExpiry =
    !window.qivoDesktop &&
    url.pathname === '/app' &&
    !url.hash &&
    url.searchParams.toString() === 'error=state_mismatch'
  const hasDescription = url.searchParams.has('error_description')
  let scrubbed = !!(link && url.hash) || hasDescription
  let params = new URLSearchParams()
  for (const key of ['reset', 'token', 'ott', SIGN_IN_PARAM, 'desktop_auth', 'error']) {
    const value = url.searchParams.get(key)
    if (value !== null) {
      params.set(key, value)
      url.searchParams.delete(key)
      scrubbed = true
    }
  }
  if (scrubbed) {
    if (link) url.hash = ''
    if (hasDescription) url.searchParams.delete('error_description')
    window.history.replaceState(null, '', url)
    window.qivoDesktop?.updates?.setBlocked(true)
  }
  return {
    link,
    checkLinkExpiry,
    scrubbed,
    existing: params.get('reset') === 'existing',
    takeParams() {
      stopWatching?.()
      const current = params
      params = new URLSearchParams()
      return current
    },
  }
}

export type AuthLanding = ReturnType<typeof captureAuthLanding>

export function watchAuthLanding(render: (landing: AuthLanding) => void) {
  let capturedAddress: string
  const stop = () => {
    window.removeEventListener('popstate', open)
    window.removeEventListener('hashchange', onHash)
  }
  const open = () => {
    const landing = captureAuthLanding(stop)
    capturedAddress = window.location.href
    render(landing)
  }
  const onHash = () => {
    if (window.location.href !== capturedAddress) open()
  }
  window.addEventListener('popstate', open)
  window.addEventListener('hashchange', onHash)
  open()
  return stop
}
