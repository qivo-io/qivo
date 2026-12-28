/* Short-lived file-token minting and verification for the storage gateway.
 *
 * Tokens for seats with a sign-in policy include its signed digest so
 * the gateway can reject a policy change without receiving a session.
 * Unrestricted seats with no policy history keep the original signature
 * where `minter` is the caller's profile uuid (attachments) or auth-user id
 * (avatars/personal backgrounds) and `exp` is unix SECONDS. The gateway re-checks the MINTER's
 * access per request — exp only bounds the forwarded-link window.
 *
 * An org_export token's id is an export job's id and its minter the Convex
 * document id of the admin's profile in the job's organization
 * (orgExport.ts claimDownload), not the profile's uuid, which a later
 * profile can take once the admin is removed. The /exports/ route checks on
 * every request that that profile is still an active admin there, as the
 * gateway rechecks an attachment's minter, so `exp` (two minutes,
 * model/orgExports.ts DELIVERY) only bounds when a forwarded link may start
 * a download.
 *
 * Key: DERIVED from BETTER_AUTH_SECRET with a domain-separation label
 * (key material = SHA-256(secret + ':qivo-files-token-v1')), never the raw
 * secret — a files-token oracle can't be turned against sessions, and no
 * extra env var can be forgotten on fresh dev/preview deployments
 * (BETTER_AUTH_SECRET is already mandatory-or-auth-refuses-to-boot).
 *
 * Web Crypto only — this runs in the V8 isolate (mintUrls query + the
 * /files//avatars gateway) and in edge-runtime under vitest. Deterministic
 * given key+message, so legal inside a query. The separate background_upload
 * and attachment_upload kinds authorize only a short-lived, single-use
 * owner-bound upload ticket. */

import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { digestText } from './archiveCursorSeal'
import { personalOwner } from './personalAgents'
import { signInRequirement } from './signInPolicy'

export const FILE_TOKEN_TTL_SECONDS = 600

export async function filePolicy(ctx: QueryCtx, profile: Doc<'profiles'>) {
  const seat = profile.personal_owner_id === undefined ? profile : await personalOwner(ctx, profile)
  if (!seat) return null
  if (seat.kind === 'agent') return undefined
  const { method, company, version } = await signInRequirement(ctx, seat)
  if (method === 'any' && version === undefined) return undefined
  return digestText(JSON.stringify([seat._id, method, company, version]))
}

export type FileTokenKind =
  | 'attachment'
  | 'attachment_upload'
  | 'avatar'
  | 'background'
  | 'background_preview'
  | 'background_upload'
  | 'demo_upload'
  | 'org_export'

const KEY_LABEL = ':qivo-files-token-v1'

/* Web Crypto globals: present in the isolate and in edge-runtime, but
 * convex/tsconfig's lib is ESNext only, which does not declare them. */
declare class TextEncoder {
  encode(input: string): Uint8Array
}
declare const crypto: {
  subtle: {
    digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>
    importKey(
      format: string,
      keyData: ArrayBuffer,
      algorithm: { name: string; hash: string },
      extractable: boolean,
      keyUsages: string[],
    ): Promise<unknown>
    sign(algorithm: string, key: unknown, data: Uint8Array): Promise<ArrayBuffer>
    verify(
      algorithm: string,
      key: unknown,
      signature: Uint8Array,
      data: Uint8Array,
    ): Promise<boolean>
  }
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

const toBase64url = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf)
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : undefined
    const c = i + 2 < bytes.length ? bytes[i + 2] : undefined
    out += B64URL[a >> 2]
    out += B64URL[((a & 3) << 4) | ((b ?? 0) >> 4)]
    if (b !== undefined) out += B64URL[((b & 15) << 2) | ((c ?? 0) >> 6)]
    if (c !== undefined) out += B64URL[c & 63]
  }
  return out
}

/* null on any malformed input — the gateway answers 404, never throws. */
const fromBase64url = (s: string): Uint8Array | null => {
  if (s.length % 4 === 1) return null
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const ch of s) {
    const idx = B64URL.indexOf(ch)
    if (idx === -1) return null
    buffer = ((buffer << 6) | idx) >>> 0
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

const resolveSecret = (override?: string): string => {
  const secret = override ?? process.env.BETTER_AUTH_SECRET
  if (secret === undefined || secret === '') {
    throw new Error('BETTER_AUTH_SECRET is not set, so file tokens cannot be minted')
  }
  return secret
}

/* One derived HMAC key per secret per isolate (importKey is not free). */
const keyCache = new Map<string, Promise<unknown>>()

const hmacKey = (secret: string): Promise<unknown> => {
  let cached = keyCache.get(secret)
  if (cached === undefined) {
    cached = (async () => {
      const material = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(secret + KEY_LABEL),
      )
      return await crypto.subtle.importKey(
        'raw',
        material,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign', 'verify'],
      )
    })()
    keyCache.set(secret, cached)
  }
  return cached
}

type FileLink = {
  kind: FileTokenKind
  id: string
  minter: string
  exp: number
  secret?: string
}

const message = (p: FileLink, policy?: string): Uint8Array =>
  new TextEncoder().encode(
    policy === undefined
      ? `qivo-files-v1:${p.kind}:${p.id}:${p.minter}:${p.exp}`
      : JSON.stringify(['qivo-files-v2', p.kind, p.id, p.minter, p.exp, policy]),
  )

export async function mintFileToken(p: FileLink & { policy?: string | null }): Promise<string> {
  if (p.policy === null) throw new Error('file link has no active owner')
  const key = await hmacKey(resolveSecret(p.secret))
  const mac = toBase64url(await crypto.subtle.sign('HMAC', key, message(p, p.policy)))
  return p.policy === undefined ? mac : `${mac}.${p.policy}`
}

type SignedLink = FileLink & { token: string; now?: number }

export async function verifiedFileLink(p: SignedLink): Promise<{ policy?: string } | null> {
  const nowMs = p.now ?? Date.now()
  if (!Number.isFinite(p.exp) || p.exp * 1000 <= nowMs) return null
  const [mac, policy, extra] = p.token.split('.', 3)
  if (extra !== undefined || (policy !== undefined && !/^[a-f0-9]{64}$/.test(policy))) return null
  const sig = fromBase64url(mac)
  if (sig === null || sig.length !== 32) return null
  const key = await hmacKey(resolveSecret(p.secret))
  if (!(await crypto.subtle.verify('HMAC', key, sig, message(p, policy)))) return null
  return { policy }
}

export async function verifyFileToken(p: SignedLink): Promise<boolean> {
  return (await verifiedFileLink(p)) !== null
}

/* Server-built absolute URLs (the deployment knows its own site origin;
 * prod maps it to api.qivo.io). The client may append &download=1 to a
 * cached attachment URL freely. */
const siteUrl = (): string => {
  const url = process.env.CONVEX_SITE_URL
  if (url === undefined || url === '') {
    throw new Error('CONVEX_SITE_URL is not set, so file URLs cannot be built')
  }
  return url.endsWith('/') ? url.slice(0, -1) : url
}

export function attachmentFileUrl(p: {
  id: string
  minter: string
  exp: number
  token: string
}): string {
  return `${siteUrl()}/files/${p.id}?e=${p.exp}&m=${encodeURIComponent(p.minter)}&t=${p.token}`
}

/* The link that downloads the ready archive of export `id`
 * (http.ts /exports/), for the admin profile whose document id is
 * `minter`. */
export function exportFileUrl(p: {
  id: string
  minter: string
  exp: number
  token: string
}): string {
  return `${siteUrl()}/exports/${p.id}?e=${p.exp}&m=${encodeURIComponent(p.minter)}&t=${p.token}`
}

/* The URL a REST or MCP upload sends its file to (machine/uploads.ts), for
 * the ticket `id` of the profile `minter`. */
export function attachmentUploadUrl(p: {
  id: string
  minter: string
  exp: number
  token: string
}): string {
  return `${siteUrl()}/attachment-uploads/${p.id}?e=${p.exp}&m=${encodeURIComponent(p.minter)}&t=${p.token}`
}

/* `v` is the avatar's storage id — pure cache-busting (the browser cache key
 * changes with the picture); the gateway ignores it for lookup. */
export function avatarFileUrl(p: {
  id: string
  minter: string
  exp: number
  token: string
  v: string
}): string {
  return `${siteUrl()}/avatars/${p.id}?e=${p.exp}&m=${encodeURIComponent(p.minter)}&t=${p.token}&v=${p.v}`
}

export function backgroundFileUrl(p: {
  id: string
  minter: string
  exp: number
  token: string
  preview?: boolean
  previewVersion?: number
}): string {
  // Version is only a cache key: the signed route always resolves the current
  // owner-bound derivative. It reveals no private storage identifier.
  const version = p.preview && p.previewVersion != null ? `&v=${p.previewVersion}` : ''
  return `${siteUrl()}/${p.preview ? 'background-previews' : 'backgrounds'}/${p.id}?e=${p.exp}&m=${encodeURIComponent(p.minter)}&t=${p.token}${version}`
}

export function backgroundUploadUrl(p: {
  id: string
  minter: string
  exp: number
  token: string
}): string {
  return `${siteUrl()}/background-uploads/${p.id}?e=${p.exp}&m=${encodeURIComponent(p.minter)}&t=${p.token}`
}
