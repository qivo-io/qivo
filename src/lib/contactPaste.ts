import type { ClipboardEvent } from 'react'
import { flushSync } from 'react-dom'

export type Contact = { name: string; email: string }

/* Loose on purpose, so that an address the server refuses is still split
   out and the email field shows its usual refusal. An apostrophe may only
   sit inside the part before the @, where Qivo accepts one. */
const ADDRESS =
  /[^\s<>()[\]"'“”‘’,;:@|]+(?:'[^\s<>()[\]"'“”‘’,;:@|]+)*@[^\s<>()[\]"'“”‘’,;:@|?]*[\p{L}\p{M}\p{N}]/gu

function nameIn(piece: string, afterAddress: boolean, beforeAddress: boolean) {
  let name = piece.replace(/\s+/g, ' ').trim()
  if (afterAddress) name = name.replace(/^\?\S*/, '')
  if (beforeAddress) name = name.replace(/mailto:$/i, '').replace(/[<([]$/, '')
  name = name
    .trim()
    .replace(/^[\p{L}-]+:/u, '')
    .replace(/^[\s,;:|–—-]+|[\s,;:|–—-]+$/g, '')
    .replace(/^\(([^()]*)\)$|^\[([^[\]]*)\]$|^"(.*)"$|^'(.*)'$|^“(.*)”$|^‘(.*)’$/, '$1$2$3$4$5$6')
    .replace(/\\"/g, '"')
    .trim()
  return /[\p{L}\p{N}]/u.test(name) ? name : ''
}

/** The name and the address in one line such as `Anna Berg <anna@example.com>`,
    as mail programs and spreadsheets copy them. Null unless the line holds
    exactly one address, compared without case. The name is empty when none
    is found, or when there is text on both sides of the address. */
export function parseContact(text: string): Contact | null {
  const line = text.trim()
  if (/[\r\n]/.test(line)) return null
  const found = line.match(ADDRESS) ?? []
  if (new Set(found.map((email) => email.toLowerCase())).size !== 1) return null
  const pieces = line.split(ADDRESS)
  const names = pieces
    .map((piece, i) => nameIn(piece, i > 0, i < pieces.length - 1))
    .filter(Boolean)
  return { name: names.length === 1 ? names[0] : '', email: found[0] }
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
