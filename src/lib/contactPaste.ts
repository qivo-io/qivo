import type { ClipboardEvent } from 'react'
import { flushSync } from 'react-dom'

export type Contact = { name: string; email: string }

/* Loose on purpose, so that an address the server refuses still lands in
   the email field, which then shows its usual refusal. */
const ADDRESS = '[^\\s<>()[\\]@,;]+@[^\\s<>()[\\]@,;?]+'
/* Each form is a whole line. A line in no form is left alone, because a
   guess at which of its words are the name or the address can send an
   invitation to the wrong name or mailbox. */
const FORMS = [
  // Anna Berg <anna@example.com>, as mail programs write a recipient
  `(?<name>[^<>\\t]*)<\\s*(?:mailto:)?(?<email>${ADDRESS})\\s*>`,
  // Anna Berg [mailto:anna@example.com], as Outlook writes a reply's header
  `(?<name>[^<>\\t]*)\\[(?:mailto:)?(?<email>${ADDRESS})\\]`,
  `(?<name>[^<>\\t]+)\\((?<email>${ADDRESS})\\)`,
  `(?<email>${ADDRESS})[^\\S\\t]*\\((?<name>[^<>()\\t]+)\\)`,
  // two cells of a spreadsheet row
  `(?<name>[^\\t]+)\\t[^\\S\\t]*(?<email>${ADDRESS})`,
  `(?<email>${ADDRESS})[^\\S\\t]*\\t(?<name>[^\\t]+)`,
  `(?<name>)(?<email>${ADDRESS})`,
].map((form) => new RegExp(`^${form}$`, 'iu'))
/* A header label such as From: or Från: in front of the name, one word. */
const LABEL = /^[\p{L}-]+ ?[:：]\s*/u
/* The quotation marks of each kind. A name may stand in one pair of a kind
   and hold marks of that kind, as in 'Anne O'Connor'. */
const QUOTES = ['"', "'", '“”„', '‘’‚', '«»', '‹›']
const QUOTED = new RegExp(
  `^(?:${QUOTES.map((marks) => `[${marks}](.*)[${marks}]`).join('|')})$`,
  'u',
)
/* A mark beside a comma or a semicolon ends one recipient of a list, as in
   "Smith, Bob", "Anna Berg", and does not belong to a name. */
const BETWEEN_RECIPIENTS = QUOTES.map(
  (marks) => new RegExp(`[;,；，]\\s*[${marks}]|[${marks}]\\s*[;,；，]`, 'u'),
)
/* What a line of a plain-text list leaves around a name. */
const LIST_MARKS = /^[\s|•*·–—-]+|[\s|•*·–—-]+$/gu
const COPY = /^(.*?)\s*[([]([^\s()[\]]+)[)\]]$/u
/* The marks Windows and Outlook copy around an address, which nobody sees. */
const DIRECTION_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

/* Null when the text beside the address names someone else too. */
function nameBeside(email: string, text: string) {
  const plain = text.replace(/\s+/g, ' ').replace(LIST_MARKS, '').replace(LABEL, '')
  const inside = QUOTED.exec(plain)?.slice(1) ?? []
  const kind = inside.findIndex((text) => text !== undefined)
  const quoted = inside[kind]
  // \" and "" write a quotation mark inside a name, so they end no recipient
  if (quoted !== undefined && BETWEEN_RECIPIENTS[kind].test(quoted.replace(/\\.|""/g, '')))
    return null
  let name = quoted?.replace(/\\"|""/g, '"').trim() ?? plain
  // Outlook names a contact "Anna Berg (anna@example.com)", or by the
  // address alone where it knows no name
  const same = (other: string) => other.toLowerCase() === email.toLowerCase()
  const copy = COPY.exec(name)
  if (same(name)) name = ''
  else if (copy && same(copy[2])) name = copy[1]
  if (/\S@\S/.test(name)) return null
  if (quoted === undefined) {
    // outside quotation marks a semicolon stands between recipients
    if (/[;；]/.test(name) || BETWEEN_RECIPIENTS.some((between) => between.test(name))) return null
    // a colon is left by a label of several words or by a date, not by a name
    if (/[:：]/.test(name)) return ''
  }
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
    as mail programs copy a recipient, or in two cells of a spreadsheet row.
    The address comes back exactly as it stands in the line. The name is
    empty when the line holds an address alone, also as a `mailto:` link.
    Null for any other text, such as several recipients or a sentence that
    mentions an address. */
export function parseContact(text: string): Contact | null {
  const pasted = text.replace(DIRECTION_MARKS, '').trim()
  if (/[\r\n\u2028\u2029]/.test(pasted)) return null
  if (/^mailto:/i.test(pasted)) {
    const email = /\s/.test(pasted) ? null : recipient(pasted)
    return email === null ? null : { name: '', email }
  }
  const line = pasted.replace(/\s*[;,]$/, '')
  for (const form of FORMS) {
    const groups = form.exec(line)?.groups
    if (!groups) continue
    const name = nameBeside(groups.email, groups.name)
    return name === null ? null : { name, email: groups.email }
  }
  return null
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
