/* Sealed archive cursors (lib/archivedTasks.ts archiveCursorText),
 * invitation links (invites.ts), invitation access confirmations and
 * sign-in switches (signIn.ts).
 *
 * An archive cursor names the last task a page looked at, a task of the
 * projects the page merges, which the caller can read. Its id and times stay
 * out of the caller's hands all the same, so a caller can only pass back a
 * position a page gave them and never start a list where it chose. The
 * cursor therefore goes out sealed with AES-256-GCM-SIV (RFC 8452) from
 * @noble/ciphers, which is plain JavaScript and runs the same in the Convex
 * isolate and in the edge-runtime tests. GCM-SIV derives its IV from the
 * text, which keeps a fixed nonce safe: equal positions seal to equal text,
 * and nothing else about a position shows. A changed, foreign or malformed
 * token fails the tag and opens to null, so callers can only pass back
 * positions a page gave them, never choose one.
 *
 * Each purpose has its own key label and authenticated context. Rotating
 * BETTER_AUTH_SECRET invalidates outstanding cursors, invitation links,
 * access confirmations and sign-in switch tickets.
 *
 * Every kind of archive cursor shares this key, so each one's text names
 * its kind inside what it seals, and one kind never opens as another. A
 * cursor of the app's Archived tasks page seals a digest of its scope
 * (digestText), which keeps it one length however many projects the scope
 * names. */

import { gcmsiv } from '@noble/ciphers/aes.js'
import { bytesToHex, bytesToUtf8, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js'

/* Web Crypto: present in the isolate and in edge-runtime, but convex/tsconfig's
 * lib is ESNext only, which does not declare it (as in lib/fileTokens.ts). */
declare const crypto: {
  subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> }
}

const NONCE = new Uint8Array(12)
const TAG_BYTES = 16

/** The SHA-256 of `text`, as 64 lowercase hex characters. */
export async function digestText(text: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8ToBytes(text))))
}

function textSeal(purpose: string) {
  const context = utf8ToBytes(purpose)
  const keys = new Map<string, Promise<Uint8Array>>()
  function keyForSecret() {
    const secret = process.env.BETTER_AUTH_SECRET
    if (!secret) throw new Error('BETTER_AUTH_SECRET is not set')
    let key = keys.get(secret)
    if (key === undefined) {
      key = crypto.subtle
        .digest('SHA-256', utf8ToBytes(`${secret}:${purpose}-v1`))
        .then((digest) => new Uint8Array(digest))
      keys.set(secret, key)
    }
    return key
  }

  async function seal(text: string): Promise<string> {
    const key = await keyForSecret()
    return bytesToHex(gcmsiv(key, NONCE, context).encrypt(utf8ToBytes(text)))
  }

  async function open(sealed: string): Promise<string | null> {
    if (!/^(?:[0-9a-f]{2})+$/.test(sealed) || sealed.length < 2 * TAG_BYTES) return null
    const key = await keyForSecret()
    try {
      return bytesToUtf8(gcmsiv(key, NONCE, context).decrypt(hexToBytes(sealed)))
    } catch {
      return null
    }
  }

  return { seal, open }
}

export const { seal: sealCursorText, open: openCursorText } = textSeal('qivo-archive-cursor')
export const { seal: sealInviteText, open: openInviteText } = textSeal('qivo-invitation')
export const { seal: sealInvitationAccess } = textSeal('qivo-invitation-access')
export const { seal: sealSwitchText, open: openSwitchText } = textSeal('qivo-sign-in-switch')
