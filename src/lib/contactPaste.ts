import type { ClipboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { cleanEmail } from '../../convex/lib/email'

export type Contact = { name: string; email: string }

const OPENING = '<＜\\p{Ps}\\p{Pi}\\p{Pf}'
const CLOSING = '>＞\\p{Pe}\\p{Pi}\\p{Pf}'
const OUTSIDE = `\\s"',;:|@，；：、${OPENING}${CLOSING}`
/* Loose on purpose, so that an address the server refuses is still split
   out and the email field shows its usual refusal. An apostrophe may only
   sit inside the part before the @. */
const LOOSE = `[^${OUTSIDE}]+(?:'[^${OUTSIDE}]+)*@[^${OUTSIDE}?]*[\\p{L}\\p{M}\\p{N}]`
/* An apostrophe right after an opening bracket starts the address, as in
   <'t.hart@example.org>. Anywhere else a quote in front of an address is a
   quotation mark, as in Outlook's 'anna@example.com' <anna@example.com>. */
const ADDRESS = new RegExp(`(?:[${OPENING}]('))?(${LOOSE})`, 'gu')
const COPY = new RegExp(`\\s*[${OPENING}]?${LOOSE}[${CLOSING}]?`, 'gu')
const BEFORE_ADDRESS = new RegExp(`[${OPENING}]?["']?(?:mailto:)?$`, 'iu')
const AFTER_ADDRESS = new RegExp(`^(?:\\?\\S*)?["']?[${CLOSING}]?`, 'u')
const LABEL = /^[\p{L}-]+ ?[:：]/u
const EDGES = /^[\s,;:|，；：、–—-]+|[\s,;:|，；：、–—-]+$/gu
const WRAPPED = /^(?:"(.*)"|'(.*)'|[“„](.*)[”“]|‘(.*)’|«(.*)»|\p{Ps}([^\p{Ps}\p{Pe}]*)\p{Pe})$/u
/* The marks Windows and Outlook copy around an address, which nobody sees. */
const DIRECTION_MARKS = /[‎‏‪-‮⁦-⁩﻿]/g

function nameIn(piece: string) {
  const name = piece
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LABEL, '')
    .replace(EDGES, '')
    .replace(WRAPPED, '$1$2$3$4$5$6')
    .replace(/\\"|""/g, '"')
    .trim()
  return /[\p{L}\p{N}]/u.test(name) ? name : ''
}

/* The address a mailto link writes to, when it names exactly one. */
function recipient(link: string) {
  try {
    const url = new URL(link)
    const to = url.pathname.split(',').map(decodeURIComponent).filter(Boolean)
    const more = [...url.searchParams.keys()].some((key) => /^(?:to|cc|bcc)$/i.test(key))
    return to.length === 1 && !more && /^[^\s@]+@[^\s@]+$/.test(to[0]) ? to[0] : null
  } catch {
    return null
  }
}

/** The name and the address in one line such as `Anna Berg <anna@example.com>`,
    as mail programs and spreadsheets copy them. Null unless the line holds
    exactly one address, compared without case. The name is empty when none
    is found, when there is text on both sides of the address, and for a
    `mailto:` link or a line that ends in a colon, as the line above a quoted
    reply does. A line that is one address Qivo takes comes back as it is. */
export function parseContact(text: string): Contact | null {
  const line = text.replace(DIRECTION_MARKS, '').trim()
  if (/[\r\n]/.test(line)) return null
  if (cleanEmail(line) !== null) return { name: '', email: line }
  if (/^mailto:/i.test(line)) {
    const email = recipient(line)
    return email === null ? null : { name: '', email }
  }
  const found = [...line.matchAll(ADDRESS)]
  const emails = found.map((match) => `${match[1] ?? ''}${match[2]}`)
  if (new Set(emails.map((email) => email.toLowerCase())).size !== 1) return null
  // a mail program writes the address last, and a copy before it is part of the name
  const last = found[found.length - 1]
  const names = [
    line.slice(0, last.index).replace(COPY, '').replace(BEFORE_ADDRESS, ''),
    line.slice(last.index + last[0].length).replace(AFTER_ADDRESS, ''),
  ]
    .map(nameIn)
    .filter(Boolean)
  return {
    name: names.length === 1 && !line.endsWith(':') ? names[0] : '',
    email: emails[emails.length - 1],
  }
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
