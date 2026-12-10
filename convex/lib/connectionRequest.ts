/* The one sentence for an assistant's connection request whose signature
 * does not hold or whose time has run out, wherever a person reads it: the
 * server's refusals and the connection page. This module imports nothing, so
 * the app can import it. */
export const CONNECTION_REQUEST_INVALID =
  'This connection request is invalid or expired. Reconnect from your app.'

/** What the connection page names after "Returns to". A web address (http or
 * https) is named by its origin. An app link is named as an app on this
 * device with its scheme alone, such as `claude://` or `com.example.app:`,
 * because any app can claim a scheme and nothing checks the host. Throws a
 * TypeError when `redirectUri` is not a URL. */
export function returnPlace(redirectUri: string): string {
  const url = new URL(redirectUri)
  if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin
  const slashes = url.href.startsWith(`${url.protocol}//`) ? '//' : ''
  return `an app on this device (${url.protocol}${slashes})`
}
