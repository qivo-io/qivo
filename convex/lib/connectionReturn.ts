/* Where an assistant's connection returns the person after Connect or
 * Cancel. This module imports nothing, so the app can import it. */

/** A redirect URI's return: a web address (http or https) by its origin, or
 * an app link (a private-use scheme) by its link type, such as `claude://`
 * or `com.example.app:`. An app link's host is left out, because any app can
 * claim a scheme and nothing checks the host. */
export type ConnectionReturn = { kind: 'web'; origin: string } | { kind: 'app'; linkType: string }

/** Throws a TypeError when `redirectUri` is not a URL. */
export function connectionReturn(redirectUri: string): ConnectionReturn {
  const url = new URL(redirectUri)
  if (url.protocol === 'http:' || url.protocol === 'https:')
    return { kind: 'web', origin: url.origin }
  const slashes = url.href.startsWith(`${url.protocol}//`) ? '//' : ''
  return { kind: 'app', linkType: `${url.protocol}${slashes}` }
}

/** What the connect page names after "Returns to". */
export const returnPlace = (to: ConnectionReturn) =>
  to.kind === 'web' ? to.origin : `an app on this device (${to.linkType})`
