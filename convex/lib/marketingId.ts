declare const crypto: {
  subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> }
}
declare class TextEncoder {
  encode(input: string): Uint8Array
}

/** Application UUID v8 derived from a SHA-256 namespace/key pair. The anchor
 * and dataset version deliberately do not participate: refreshes retain IDs. */
export async function marketingId(namespace: string, key: string): Promise<string> {
  if (!namespace.trim() || !key.trim())
    throw new Error('Marketing demo identifiers require a namespace and key')
  const hash = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(['qivo-marketing-demo', namespace, key])),
    ),
  )
  hash[6] = (hash[6] & 0x0f) | 0x80
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = Array.from(hash.slice(0, 16), (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
