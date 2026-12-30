// @vitest-environment jsdom

import { JSDOM } from 'jsdom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type AuthLanding, captureAuthLanding, watchAuthLanding } from './authLanding'
import { installPageHistory } from './pageHistory'

describe('sign-in queries without URLSearchParams.size', () => {
  beforeEach(() => {
    // Node's URL loses the entire query when its size getter is removed.
    const browser = new JSDOM().window
    Reflect.deleteProperty(browser.URLSearchParams.prototype, 'size')
    vi.stubGlobal('URL', browser.URL)
    vi.stubGlobal('URLSearchParams', browser.URLSearchParams)
    return () => {
      vi.unstubAllGlobals()
      browser.close()
    }
  })

  it.each(['reset=existing&token=private%2Breset', 'qivo_sign_in=attempt&ott=private'])(
    'removes %s before loading language files and hands it off once',
    (query) => {
      history.replaceState(null, '', `/app?keep=1&${query}`)
      const landing = captureAuthLanding()
      expect(location.search).toBe('?keep=1')
      expect(landing.scrubbed).toBe(true)
      expect([...landing.takeParams()].sort()).toEqual([...new URLSearchParams(query)].sort())
      expect(landing.takeParams().toString()).toBe('')
    },
  )

  it('checks expiry only for a lone state mismatch', () => {
    for (const extra of ['', '&error=state_mismatch', '&keep=1']) {
      history.replaceState(null, '', `/app?error=state_mismatch${extra}`)
      expect(captureAuthLanding().checkLinkExpiry).toBe(extra === '')
    }
  })
})

describe('navigation before sign-in opens', () => {
  let landings: AuthLanding[]

  beforeEach(() => {
    history.replaceState(null, '', '/app')
    const removeHistory = installPageHistory()
    landings = []
    const stop = watchAuthLanding((landing) => landings.push(landing))
    return () => {
      stop()
      removeHistory()
    }
  })

  it('abandons a scrubbed invitation on Back to the same address', async () => {
    history.pushState(null, '', '#signup?invite=abc123')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(landings.at(-1)?.link?.invite).toBe('abc123')
    expect(location.href).toBe(`${location.origin}/app`)

    const back = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    )
    history.back()
    await back
    expect(location.href).toBe(`${location.origin}/app`)
    expect(landings.at(-1)).toMatchObject({ link: null, scrubbed: false })
  })

  it('captures verification once across popstate and hashchange, then hands off navigation', () => {
    const oldURL = location.href
    history.pushState(null, '', '#verify?token=first')
    const newURL = location.href
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(location.hash).toBe('')
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL }))
    expect(landings).toHaveLength(2)
    const landing = landings[1]
    landing.takeParams()
    expect(landing.link?.takeVerificationToken?.()).toBe('first')
    expect(landing.link?.takeVerificationToken?.()).toBe('')

    history.pushState(null, '', '#verify?token=next')
    window.dispatchEvent(new PopStateEvent('popstate'))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(location.hash).toBe('#verify?token=next')
    expect(landings).toHaveLength(2)
  })
})
