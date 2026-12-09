import type { ClipboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { cleanEmail } from '../../convex/lib/email'

export type Contact = { name: string; email: string }

const OPENING = '<＜\\p{Ps}\\p{Pi}'
const CLOSING = '>＞\\p{Pe}\\p{Pf}'
/* „ and ‚ open a quotation in German and count as brackets in Unicode. */
const QUOTE = `"'\\p{Pi}\\p{Pf}„‚`
const OUTSIDE = `\\s"',;:|@，；：、${OPENING}${CLOSING}`

/* Loose on purpose, so that an address the server refuses is still split
   out and the email field shows its usual refusal. An apostrophe may only
   sit inside the part before the @. */
const ADDRESS = new RegExp(
  `[^${OUTSIDE}]+(?:'[^${OUTSIDE}]+)*@[^${OUTSIDE}?]*[\\p{L}\\p{M}\\p{N}]`,
  'gu',
)
const BEFORE_ADDRESS = new RegExp(`[${OPENING}]?(?:mailto:)?$`, 'iu')
const AFTER_ADDRESS = new RegExp(`^[${CLOSING}]`, 'u')
const LABEL = /^[\p{L}-]+(?: [\p{L}-]+)? ?:/u
const EDGES = new RegExp(`^[\\s,;:|，；：、–—${QUOTE}-]+|[\\s,;:|，；：、–—${QUOTE}-]+$`, 'gu')
const WRAPPED = /^\p{Ps}([^\p{Ps}\p{Pe}]*)\p{Pe}$/u
/* The marks Windows and Outlook copy around an address, which nobody sees. */
const DIRECTION_MARKS = /[‎‏‪-‮⁦-⁩﻿]/g

function nameIn(piece: string, afterAddress: boolean, beforeAddress: boolean) {
  let name = piece.replace(/\s+/g, ' ').trim()
  if (afterAddress) name = name.replace(AFTER_ADDRESS, '')
  if (beforeAddress) name = name.replace(BEFORE_ADDRESS, '')
  name = name
    .trim()
    .replace(LABEL, '')
    .replace(EDGES, '')
    .replace(WRAPPED, '$1')
    .replace(EDGES, '')
    .replace(/\\"/g, '"')
  return /[\p{L}\p{N}]/u.test(name) ? name : ''
}

function decoded(link: string) {
  try {
    return decodeURIComponent(link)
  } catch {
    return link
  }
}

/** The name and the address in one line such as `Anna Berg <anna@example.com>`,
    as mail programs and spreadsheets copy them. Null unless the line holds
    exactly one address, compared without case. The name is empty when none
    is found, when there is text on both sides of the address, and for a
    `mailto:` link or a line that ends in a colon, as the line above a quoted
    reply does. A line that is one address Qivo takes comes back as it is. */
export function parseContact(text: string): Contact | null {
  const pasted = text.replace(DIRECTION_MARKS, '').trim()
  if (cleanEmail(pasted) !== null) return { name: '', email: pasted }
  const link = /^mailto:/i.test(pasted)
  const line = link ? decoded(pasted) : pasted
  const found = line.match(ADDRESS) ?? []
  if (new Set(found.map((email) => email.toLowerCase())).size !== 1) return null
  if (link) return { name: '', email: found[0] }
  if (/[\r\n]/.test(line)) return null
  const pieces = line.split(ADDRESS)
  const names = pieces
    .map((piece, i) => nameIn(piece, i > 0, i < pieces.length - 1))
    .filter(Boolean)
  return { name: names.length === 1 && !line.endsWith(':') ? names[0] : '', email: found[0] }
}

type Paste = ClipboardEvent<HTMLInputElement>

/** Takes over a paste into an email field when the text holds an address
    with more around it. `fill` then gets the address alone, and the name
    found when the form's name field, `name`, is empty. Pass null for a form
    with no name field. Any other paste is left to the browser. */
export function pasteIntoEmail(
  event: Paste,
  name: string | null,
  fill: (patch: { email: string; name?: string }) => void,
) {
  const text = event.clipboardData.getData('text/plain')
  const contact = parseContact(text)
  if (!contact || contact.email === text.trim()) return
  event.preventDefault()
  fill(contact.name && name?.trim() === '' ? contact : { email: contact.email })
}

/** Takes over a paste into a name field when the text holds both a name and
    an address. `fill` then gets the field's value with the name in place of
    the selection, and the address when the form's email field, `email`, is
    empty. The caret lands after the name. Any other paste is left to the
    browser. */
export function pasteIntoName(
  event: Paste,
  email: string,
  fill: (patch: { name: string; email?: string }) => void,
) {
  const contact = parseContact(event.clipboardData.getData('text/plain'))
  if (!contact?.name) return
  event.preventDefault()
  const input = event.currentTarget
  const start = input.selectionStart ?? input.value.length
  const end = input.selectionEnd ?? start
  const name = input.value.slice(0, start) + contact.name + input.value.slice(end)
  // the caret can only be placed once React has written the new value
  flushSync(() => fill(email.trim() ? { name } : { name, email: contact.email }))
  const caret = start + contact.name.length
  input.setSelectionRange(caret, caret)
}
