/* The app and server must agree on which images and mentions a reader sees.
   Keep this parser independent of the editor and the DOM. Only paired
   details and summary tags have structure. No HTML is rendered. */

import { TEXT_MAX } from './limits'

export type MdInline =
  | { t: 'text'; text: string }
  | { t: 'br' }
  | { t: 'code'; text: string }
  | { t: 'bold' | 'italic' | 'strike' | 'underline'; children: MdInline[] }
  | { t: 'link'; href: string; children: MdInline[] }
  | { t: 'image'; alt: string; src: string }
  | { t: 'mention'; id: string; name: string }

/* @[Name](user:<uuid>) — a member mention. The dest must be exactly a
   user: uuid or the construct stays a literal "@" + link; the uuid is whom
   it notifies (lib/mentions.ts reads the mention nodes), the name is
   display-only (like an image alt, the label is not unescaped). The label
   may not contain square brackets, which the canonical serializer never
   emits (sanitizeAlt replaces them). */
export const MENTION_DEST = /^user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

export type MdListItem = { children: MdInline[]; nested: MdList[]; checked?: boolean }

export type MdList =
  | { t: 'ul'; items: MdListItem[] }
  | { t: 'checklist'; items: MdListItem[] }
  | { t: 'ol'; start: number; items: MdListItem[] }

export type MdAlign = 'left' | 'center' | 'right' | null

export type MdBlock =
  | { t: 'p'; children: MdInline[] }
  | { t: 'h'; level: 1 | 2 | 3; children: MdInline[] }
  | { t: 'quote'; children: MdInline[] }
  | MdList
  | { t: 'hr' }
  | { t: 'table'; rows: MdInline[][][]; align: MdAlign[] }
  | { t: 'details'; summary: MdInline[]; blocks: MdBlock[] }
  | { t: 'codeblock'; text: string; language?: string }

const ESCAPABLE = '\\`*_~+[]()!#<>-.@'

/* paired inline marks, longest first so ** wins over * */
const MARKS = [
  ['***', 'boldItalic'],
  ['**', 'bold'],
  ['~~', 'strike'],
  ['++', 'underline'],
  ['*', 'italic'],
] as const

/** A `[label](dest)` construct: its label, its trimmed destination and the
    index after its closing parenthesis. */
type LinkLike = { label: string; dest: string; end: number }
type UnderlineMode = 'underline' | 'skipMarks' | 'skipVersions' | 'skipNames' | 'version'

/* The partner of each opening `open` in `src`: the index of the `close`
   that brings its depth back to zero, or -1 when a line break or the end
   comes first. A character after an odd run of backslashes is escaped and
   counts for nothing, as a backslash escapes any character inside a link. */
function partners(src: string, escaped: Uint8Array, open: string, close: string): Int32Array {
  const partner = new Int32Array(src.length).fill(-1)
  const stack: number[] = []
  for (let p = 0; p < src.length; p++) {
    if (escaped[p]) continue
    const c = src[p]
    if (c === '\n') stack.length = 0
    else if (c === open) stack.push(p)
    else if (c === close) {
      const opener = stack.pop()
      if (opener !== undefined) partner[opener] = p
    }
  }
  return partner
}

/* Whether each character of `src` follows an odd run of backslashes. */
function escapes(src: string): Uint8Array {
  const escaped = new Uint8Array(src.length)
  let run = 0
  for (let p = 0; p < src.length; p++) {
    escaped[p] = run % 2
    run = src[p] === '\\' ? run + 1 : 0
  }
  return escaped
}

/** One text's links, code spans and mark closers, each read from a table
    built in one pass the first time it is asked. Scanning ahead for them
    at each bracket, backtick or mark costs up to the rest of the text a
    time, which made text such as 20,000 brackets parse in quadratic time;
    the tables keep a parse linear in the text length at each nesting
    depth. Exported for src/lib/md.test.ts, which checks every answer
    against a scan ahead from the same index. */
export class Scan {
  private escaped?: Uint8Array
  private brackets?: Int32Array
  private parens?: Int32Array
  private runEnd?: Int32Array
  private runClose?: Int32Array
  private closers = new Map<string, Int32Array>()

  constructor(
    readonly src: string,
    private readonly inLabel = false,
  ) {}

  /** The `[label](dest)` whose opening bracket is at `at`, or null. Inside
      it a backslash escapes any character and a line break ends it; the
      brackets of the label and the parentheses of the destination nest.
      `at` must be an unescaped bracket (one after an even run of
      backslashes, if any), as every parse asks. */
  link(at: number): LinkLike | null {
    this.escaped ??= escapes(this.src)
    this.brackets ??= partners(this.src, this.escaped, '[', ']')
    const j = this.brackets[at]
    if (j < 0 || this.src[j + 1] !== '(') return null
    this.parens ??= partners(this.src, this.escaped, '(', ')')
    const k = this.parens[j + 1]
    if (k < 0) return null
    return { label: this.src.slice(at + 1, j), dest: this.src.slice(j + 2, k).trim(), end: k + 1 }
  }

  /* The end of each backtick's run, and where the first later run of
     exactly the length from it to that end starts, or -1. */
  private codeTables(): { runEnd: Int32Array; runClose: Int32Array } {
    if (this.runEnd && this.runClose) return { runEnd: this.runEnd, runClose: this.runClose }
    const { src } = this
    const runEnd = new Int32Array(src.length).fill(-1)
    const runClose = new Int32Array(src.length).fill(-1)
    const runs: [number, number][] = []
    for (let p = 0; p < src.length; ) {
      if (src[p] !== '`') {
        p++
        continue
      }
      let q = p
      while (src[q] === '`') q++
      for (let r = p; r < q; r++) runEnd[r] = q
      runs.push([p, q])
      p = q
    }
    // from the last run back, the nearest run to the right of each length
    const nearest = new Map<number, number>()
    for (let r = runs.length - 1; r >= 0; r--) {
      const [p, q] = runs[r]
      for (let at = p; at < q; at++) runClose[at] = nearest.get(q - at) ?? -1
      nearest.set(q - p, p)
    }
    this.runEnd = runEnd
    this.runClose = runClose
    return { runEnd, runClose }
  }

  /** The backtick-run code span at `at` (must point at a backtick): the
      content runs to the next run of exactly the same length, so code can
      contain shorter backtick runs (``a`b``). One space is stripped from
      each end when both are present and the content isn't all spaces — the
      serializer pads content that starts or ends with a space or backtick.
      Escapes do not work inside code: content is verbatim (`` `a\` `` is
      code ending in a backslash). Returns [content, indexAfterCloser] or
      [null, 0]. */
  code(at: number): [string | null, number] {
    const { runEnd, runClose } = this.codeTables()
    const n = runEnd[at] - at
    const j = runClose[at]
    if (j < 0) return [null, 0]
    let content = this.src.slice(at + n, j)
    if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim())
      content = content.slice(1, -1)
    return [content, j + n]
  }

  /* Where the closer search (close) moves on from `i`: past an escape, a
     code span or backtick run, or a link or image, else to the next
     character. */
  private step(i: number): number {
    const { src } = this
    const c = src[i]
    if (c === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) return i + 2
    if (c === '`') {
      const { runEnd, runClose } = this.codeTables()
      return runClose[i] < 0 ? runEnd[i] : runClose[i] + runEnd[i] - i
    }
    if (c === '[' || (c === '!' && src[i + 1] === '[')) {
      const m = this.link(c === '[' ? i : i + 1)
      if (m) return m.end
    }
    return i + 1
  }

  lastAddressEndBeforeUnderline(from: number): number {
    return this.inLabel ? -1 : this.find(from, '++', 'address')
  }

  underline(from: number, mode: UnderlineMode = 'underline'): number {
    return this.find(from, '++', mode)
  }

  /** The first `marker` from `from`, skipping backslash escapes, complete
      code spans, and link/image constructs — the same atoms the main scan
      consumes — so a delimiter inside them ("**a\***", "**`a**b`**") never
      closes an outer mark. Returns -1 when no closer exists. */
  close(from: number, marker: string): number {
    return this.find(from, marker, 'close')
  }

  private find(from: number, marker: string, mode: 'close' | 'address' | UnderlineMode) {
    const key = mode === 'close' ? marker : mode
    let known = this.closers.get(key)
    if (known === undefined) {
      // -2: not known yet; the end of the text has no closer
      known = new Int32Array(this.src.length + 1).fill(-2)
      known[this.src.length] = -1
      this.closers.set(key, known)
    }
    const path: number[] = []
    let lastAddressEnd = -1
    let i = from
    while (known[i] === -2) {
      if (mode !== 'close' && mode !== 'version' && '*~'.includes(this.src[i])) {
        const span = markAt(this, i)
        const skipMarks = mode !== 'underline' && mode !== 'address'
        if (span && (skipMarks || this.insideUnderline(i, span.end))) {
          path.push(i)
          i = span.end
          continue
        }
      }
      if (mode !== 'close' && !this.inLabel && this.src[i] === 'h') {
        const url = autoLinkAt(this.src, i, this, true)
        if (url) {
          path.push(i)
          i += url.length
          if (mode === 'address') lastAddressEnd = i
          continue
        }
      }
      if (marker === '</summary>' && this.src[i] === '<') {
        const tag = this.src.slice(i, i + marker.length).toLowerCase()
        if (tag.startsWith('<details>') || tag === '</details>') {
          known[i] = -1
          break
        }
        if (tag === marker) {
          known[i] = i
          break
        }
      } else if (this.src.startsWith(marker, i)) {
        if (
          (mode === 'version' && !cppVersion(this.src, i)) ||
          (mode === 'skipVersions' && cppVersion(this.src, i)) ||
          (mode === 'skipNames' && cppName(this.src, i))
        ) {
          path.push(i)
          i += 2
          continue
        }
        known[i] = mode === 'address' ? -1 : i
        break
      }
      path.push(i)
      i = this.step(i)
    }
    const found = known[i]
    for (const p of path) known[p] = found < 0 && p < lastAddressEnd ? lastAddressEnd : found
    return known[from]
  }

  private insideUnderline(start: number, end: number) {
    const closer = this.close(start, '++')
    if (closer < 0 || closer >= end) return true
    const later = this.underline(end, 'skipMarks')
    if (later < 0 || /\s/.test(this.src[later - 1])) return false
    // A separate underline after a formula or glob cannot supply its closer.
    return later === end || !separateUnderline(this, later, { scanFrom: end, previous: closer })
  }
}

const CPP_NAME = /(?<=\b(?:[cg]|clang|lib(?:std)?c))/iy
const NOTEPAD = /(?<=\bnotepad)/iy
const CPP_CONTINUATION = /[\d-]|abi\b/iy
const CPP_VERSION = /[\d-]|(?:abi|fs)\b/uy
const CPP_PROSE_START = /(?![!@]?\[|[*\\])(?:\d|\p{Lu}|\p{P}|abi\b|fs\b)/uy

function cppPath(src: string, at: number) {
  CPP_NAME.lastIndex = at
  return CPP_NAME.test(src)
}

function cppName(src: string, at: number) {
  NOTEPAD.lastIndex = at
  return cppPath(src, at) || NOTEPAD.test(src)
}

function cppStart(src: string, at: number, from = at + 2) {
  CPP_PROSE_START.lastIndex = from
  return cppName(src, at) && CPP_PROSE_START.test(src)
}

function cppVersion(src: string, at: number, from = at + 2) {
  CPP_VERSION.lastIndex = from
  return cppPath(src, at) && CPP_VERSION.test(src)
}

export function cppProse(tables: Scan, at: number, end: number, previous?: number, from = at + 2) {
  const { src } = tables
  const afterName = previous !== undefined && cppName(src, previous)
  const mode = from === at + 4 ? 'explicit' : 'selection'
  if (afterName && gapBetweenUnderlines(tables, previous, at, end, mode)) return true
  if (!cppStart(src, at, from)) return false
  return (
    afterName ||
    (previous !== undefined && cppVersion(src, at, from) && /\p{P}/u.test(src[previous - 1])) ||
    (cppName(src, end) && /\W/.test(src.slice(from, end))) ||
    (/[\p{P}~]/u.test(src[end - 1]) && pairedClose(tables, end + 2, '++', 'skipMarks') >= 0)
  )
}

function cppSuffix(src: string, at: number, closer?: number) {
  if (!cppPath(src, at)) return false
  CPP_CONTINUATION.lastIndex = at + 2
  return (
    CPP_CONTINUATION.test(src) ||
    (closer !== undefined && (!/\p{L}/u.test(src[at + 2]) || cppPath(src, closer)))
  )
}

function pairedClose(
  tables: Scan,
  from: number,
  marker: string,
  mode: UnderlineMode = 'underline',
) {
  const end = marker === '++' ? tables.underline(from, mode) : tables.close(from, marker)
  return end > from && !/\s/.test(tables.src[from]) && !/\s/.test(tables.src[end - 1]) ? end : -1
}

function cppUnderline(tables: Scan, at: number, previous?: number) {
  const { src } = tables
  const from = at + 4
  const end = pairedClose(tables, from, '++')
  if (end < 0) return null
  return cppProse(tables, at, end, previous, from)
    ? { t: 'underline' as const, inner: src.slice(from, end), end: end + 2 }
    : null
}

function canCloseUnderline(src: string, at: number, from = at + 2) {
  return at >= 0 && !/\s/.test(src[at - 1]) && !/[\p{L}\p{N}]/u.test(src[from] ?? '')
}

const GAP_START = /(?![!@]?\[|[*\\])\p{P}/uy
type GapMode = 'ordinary' | 'explicit' | 'selection'

function underlineAfterPunctuation(tables: Scan, at: number, mode: GapMode) {
  const { src } = tables
  if (!/\p{P}/u.test(src[at - 1])) return false
  const search = mode === 'ordinary' ? 'skipVersions' : 'skipMarks'
  const later = pairedClose(tables, at + 2, '++', search)
  if (mode === 'explicit') return later >= 0
  const after = later + (src.startsWith('++++', later) ? 4 : 2)
  return canCloseUnderline(src, later, after) && !cppVersion(src, later, after)
}

function gapBetweenUnderlines(
  tables: Scan,
  previous: number,
  at: number,
  end: number,
  mode: GapMode,
) {
  const { src } = tables
  const from = at + (mode === 'explicit' ? 4 : 2)
  GAP_START.lastIndex = from
  if (GAP_START.test(src)) return cppName(src, end) || underlineAfterPunctuation(tables, end, mode)
  if (!cppVersion(src, previous) || !canCloseUnderline(src, at, from)) return false
  if (cppName(src, end)) {
    if (mode !== 'ordinary') return true
    const next = tables.underline(end + 2, 'skipNames')
    return !canCloseUnderline(src, next) || underlineAfterPunctuation(tables, next, mode)
  }
  if (mode !== 'ordinary') return false
  const reference = src[from] === '[' ? tables.link(from) : markAt(tables, from)
  if (!reference || reference.end >= end) return false
  GAP_START.lastIndex = end + 2
  if (GAP_START.test(src)) {
    const next = tables.underline(end + 2, 'skipVersions')
    if (underlineAfterPunctuation(tables, next, mode)) return false
  }
  return underlineAfterPunctuation(tables, end, mode)
}

function separateUnderline(
  tables: Scan,
  at: number,
  context: { scanFrom: number; previous: number; fallback?: number },
) {
  const { src } = tables
  const { scanFrom, previous, fallback = previous } = context
  const explicit = src.startsWith('++++', at)
  if (!explicit && cppStart(src, at)) return false
  const from = at + (explicit ? 4 : 2)
  const end = pairedClose(tables, from, '++', 'skipMarks')
  if (end < 0) return false
  if (explicit) return cppProse(tables, at, end, fallback, from)
  if (tables.underline(scanFrom, 'skipMarks') !== at) return true
  return !gapBetweenUnderlines(tables, previous, at, end, 'ordinary')
}

const LETTERED_LABEL = /\b(?:Group|Section|Appendix) [A-Z]$/

function underlineClose(tables: Scan, at: number, end: number) {
  const { src } = tables
  if (!cppName(src, end) || cppName(src, at)) return end
  const firstVersion = cppVersion(src, end)
  const preferLater = firstVersion || tables.lastAddressEndBeforeUnderline(at + 2) === end
  let fallback = end
  let proseEnd = end
  let from = at + 2
  let name = end
  let versionOrCloser = end
  for (;;) {
    const version = cppVersion(src, name)
    const canClose = !version && canCloseUnderline(src, name)
    if (version || canClose) versionOrCloser = name
    else {
      const markedVersion = tables.underline(from, 'version')
      if (markedVersion >= 0 && markedVersion < name) versionOrCloser = markedVersion
    }
    if (preferLater && canClose) {
      fallback = name
      if (firstVersion || LETTERED_LABEL.test(src.slice(from, name))) proseEnd = name
    }
    const scanFrom = name + 2
    const next = tables.underline(scanFrom)
    if (next < 0) return proseEnd
    if (separateUnderline(tables, next, { scanFrom, previous: versionOrCloser, fallback })) {
      if (tables.lastAddressEndBeforeUnderline(from) !== name) return version ? fallback : proseEnd
      if (name === fallback && !/[\p{L}\p{N}]/u.test(src.slice(scanFrom, next))) return fallback
    }
    if (!cppName(src, next)) return canCloseUnderline(src, next) ? next : fallback
    from = scanFrom
    name = next
  }
}

function markAt(tables: Scan, at: number, inUrl = false, previous?: number) {
  const { src } = tables
  for (const [marker, t] of MARKS) {
    if (!src.startsWith(marker, at)) continue
    if (t === 'underline' && !inUrl && src.startsWith('++++', at))
      return cppUnderline(tables, at, previous)
    const from = at + marker.length
    if (marker === '***' && src[from] === '*') continue
    const skipMarks = inUrl || (t === 'underline' && cppStart(src, at))
    let end = pairedClose(tables, from, marker, skipMarks ? 'skipMarks' : 'underline')
    if (end < 0) continue
    if (t === 'underline') end = underlineClose(tables, at, end)
    const inner = src.slice(from, end)
    if (t === 'underline' && (!inUrl || cppPath(src, at))) {
      if (cppProse(tables, at, end)) continue
      if (
        cppSuffix(src, at, end) &&
        /\s/.test(inner) &&
        (inUrl || tables.lastAddressEndBeforeUnderline(from) >= 0)
      )
        continue
    }
    return { t, inner, end: end + marker.length }
  }
  return null
}

const QUERY_BRACKETS = /\\?\[[^\s<>"'[\]()]*\]/y
const URL_WORD = /[\p{L}\p{M}\p{N}_.%-]*/uy
const QUERY_PARAMETER = /&[\w-]+=/y

/* In a bare address, prefer path and query syntax to an underline.
   For ++word++ prefer the second pair if it closes an existing mark
   or starts a complete one. Otherwise ++word++ is itself the mark. */
function underlineBoundary(tables: Scan, at: number, underlined: boolean) {
  const { src } = tables
  URL_WORD.lastIndex = at + 2
  URL_WORD.test(src)
  const next = URL_WORD.lastIndex
  if (src.startsWith('++', next)) {
    if (next === at + 2 || underlined || markAt(tables, next, true)) return false
  } else {
    QUERY_PARAMETER.lastIndex = next
    if (/[=+]/.test(src[next]) || QUERY_PARAMETER.test(src)) return false
    if (src[next] === '?' && next + 1 < src.length && !/\s/.test(src[next + 1])) return false
    if (/[/#]/.test(src[next])) {
      if (underlined || next === at + 2 || cppPath(src, at)) return false
      return /\s/.test(markAt(tables, at, true)?.inner ?? '')
    }
    if (underlined && cppSuffix(src, at)) return false
  }
  return underlined || !!markAt(tables, at, true)
}

export function autoLinkAt(
  src: string,
  start: number,
  markdown?: Scan,
  underlined = false,
): string | null {
  if (!src.startsWith('http://', start) && !src.startsWith('https://', start)) return null
  if (start > 0 && /\w/.test(src[start - 1])) return null
  let end = start
  let depth = 0
  let query = false
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (/[\s<>"'\]]/.test(c) || src.startsWith('@[', i)) break
    if (c === '?') query = true
    if (c === '[' || (markdown && src.startsWith('\\[', i))) {
      if (!query || (c === '[' && markdown?.link(i))) break
      QUERY_BRACKETS.lastIndex = i
      if (!QUERY_BRACKETS.test(src)) break
      end = QUERY_BRACKETS.lastIndex
      i = end - 1
      continue
    }
    if (markdown && c === '\\' && ESCAPABLE.includes(src[i + 1])) {
      i++
      end = i + 1
      continue
    }
    if (markdown && c === '`' && markdown.code(i)[0] !== null) break
    if (markdown && '*~'.includes(c) && markAt(markdown, i)) break
    if (markdown && src.startsWith('++', i)) {
      if (underlineBoundary(markdown, i, underlined)) break
      end = i + 2
      i++
      continue
    }
    if (c === '(') depth++
    if (c === ')') {
      if (depth === 0) break
      depth--
    }
    if (!/[.,;:!?(]/.test(c)) end = i + 1
  }
  return end - start > 'https://'.length ? src.slice(start, end) : null
}

/* The renderer and editor also recurse through this tree. */
export const MAX_DEPTH = 12

export function parseInline(src: string, depth = 0, inLabel = false): MdInline[] {
  if (depth > MAX_DEPTH) return src ? [{ t: 'text', text: src }] : []
  const tables = new Scan(src, inLabel)
  const out: MdInline[] = []
  let previousUnderline: number | undefined
  let text = ''
  const flush = () => {
    if (text) {
      out.push({ t: 'text', text })
      text = ''
    }
  }
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
      text += src[i + 1]
      i += 2
      continue
    }
    if (ch === '\n') {
      flush()
      out.push({ t: 'br' })
      i++
      continue
    }
    if (ch === '`') {
      const [content, end] = tables.code(i)
      if (content !== null) {
        flush()
        out.push({ t: 'code', text: content })
        i = end
        continue
      }
    }
    if (ch === '!' && src[i + 1] === '[') {
      const m = tables.link(i + 1)
      if (m) {
        flush()
        out.push({ t: 'image', alt: m.label, src: m.dest })
        i = m.end
        continue
      }
    }
    if (ch === '@' && src[i + 1] === '[') {
      const m = tables.link(i + 1)
      const u = m && MENTION_DEST.exec(m.dest)
      // a non-user: dest (or a bracketed label) falls through: the "@"
      // stays text, the link parses
      if (m && u && !/[\][]/.test(m.label)) {
        flush()
        out.push({ t: 'mention', id: u[1].toLowerCase(), name: m.label })
        i = m.end
        continue
      }
    }
    if (ch === '[') {
      const m = tables.link(i)
      if (m) {
        flush()
        out.push({ t: 'link', href: m.dest, children: parseInline(m.label, depth + 1, true) })
        i = m.end
        continue
      }
    }
    const mark = markAt(tables, i, false, previousUnderline)
    if (mark) {
      if (mark.t === 'underline') previousUnderline = mark.end - 2
      flush()
      const children = parseInline(mark.inner, depth + 1, inLabel)
      out.push(
        mark.t === 'boldItalic'
          ? { t: 'bold', children: [{ t: 'italic', children }] }
          : { t: mark.t, children },
      )
      i = mark.end
      continue
    }
    // no autolinks inside a link label: links can't nest (the span model is
    // flat), and a label like "[https://a.io](https://b.io)" must keep b.io
    const raw = !inLabel && autoLinkAt(src, i, tables)
    if (raw) {
      flush()
      const url = raw.replace(/\\(.)/g, (pair, c: string) => (ESCAPABLE.includes(c) ? c : pair))
      out.push({ t: 'link', href: url, children: [{ t: 'text', text: url }] })
      i += raw.length
      continue
    }
    text += ch
    i++
  }
  flush()
  return out
}

const FENCE = /^\s{0,3}(`{3,})(?:\s*([\w.+#-]+))?\s*$/
const HEADING = /^(#{1,3})\s+(.*)$/
const QUOTE = /^>\s?/
const ITEM = /^([ \t]*)(?:[-*+]|(\d{1,3})([.)]))\s+/
const CHECK = /^\[([ xX])\](?:\s+|$)/
const DIVIDER = /^[ \t]{0,3}-{3,}[ \t]*$/

export const MAX_PARSE = TEXT_MAX

type Line = {
  text: string
  offset: number
  code?: Extract<MdBlock, { t: 'codeblock' }>
  details?: { summary: string; end: number }
}

/* Offsets refer to the unmodified source, even at CRLF line breaks and
   after a summary on the same line. */
function sourceLines(src: string, paired?: Set<number>): Line[] {
  const lines: Line[] = []
  const open: { index: number; summary: string }[] = []
  const header = /[ \t]*<details>\s*<summary>/iy
  let scan: Scan | undefined
  const row = /([^\r\n]*)(?:\r\n?|\n|$)/y
  const next = () => {
    const offset = row.lastIndex
    const text = row.exec(src)?.[1] ?? ''
    return { text, offset }
  }
  while (row.lastIndex < src.length) {
    header.lastIndex = row.lastIndex
    if ((!paired || paired.has(row.lastIndex)) && header.test(src)) {
      scan ??= new Scan(src)
      const end = scan.close(header.lastIndex, '</summary>')
      if (end >= 0) {
        open.push({ index: lines.length, summary: src.slice(header.lastIndex, end) })
        const offset = row.lastIndex
        row.lastIndex = end + '</summary>'.length
        lines.push({ text: src.slice(offset, row.lastIndex), offset })
        continue
      }
    }
    const line = next()
    const fence = FENCE.exec(line.text)
    if (fence) {
      const body: string[] = []
      let closed = false
      while (row.lastIndex < src.length) {
        const { text } = next()
        const end = FENCE.exec(text)
        if (end && !end[2] && end[1].length >= fence[1].length) {
          closed = true
          break
        }
        body.push(text)
      }
      if (!closed && /[\r\n]$/.test(src)) body.push('')
      lines.push({
        ...line,
        code: { t: 'codeblock', text: body.join('\n'), ...(fence[2] && { language: fence[2] }) },
      })
      continue
    }
    let end = line.text.length
    const closes: Line[] = []
    while (open.length > closes.length) {
      const start = line.text.slice(0, end).trimEnd().length - '</details>'.length
      if (
        start < 0 ||
        line.text.slice(start, start + '</details>'.length).toLowerCase() !== '</details>'
      )
        break
      let escaped = false
      for (let i = start - 1; line.text[i] === '\\'; i--) escaped = !escaped
      if (escaped) break
      closes.push({ text: line.text.slice(start, end), offset: line.offset + start })
      end = start
    }
    if (end || !closes.length) lines.push({ text: line.text.slice(0, end), offset: line.offset })
    for (const close of closes.reverse()) {
      const head = open.pop()
      if (head && open.length < MAX_DEPTH) {
        lines[head.index].details = { summary: head.summary, end: lines.length }
      }
      lines.push(close)
    }
  }
  if (open.length && !paired) {
    // Rebuild once so no unmatched header makes its same-line suffix a new block.
    const matched = lines.filter((line) => line.details).map((line) => line.offset)
    return sourceLines(src, new Set(matched))
  }
  return lines
}

const COLUMN = /(?<!\\)\|/

function tableCells(line: string): string[] {
  const cells = line.trim().split(COLUMN)
  if (cells[0] === '') cells.shift()
  if (cells.at(-1) === '') cells.pop()
  return cells.map((cell) => cell.trim().replaceAll('\\|', '|'))
}

type ParseState = { cellsLeft: number; offsets?: Map<MdListItem, number> }

function readTable(lines: Line[], at: number, end: number, state: ParseState) {
  if (at + 1 >= end || !COLUMN.test(lines[at].text)) return
  const delimiters = tableCells(lines[at + 1].text)
  if (!delimiters.length || !delimiters.every((d) => /^:?-+:?$/.test(d))) return
  const header = tableCells(lines[at].text)
  if (header.length !== delimiters.length || header.length > state.cellsLeft) return
  const align = delimiters.map((d): MdAlign => {
    if (d.startsWith(':')) return d.endsWith(':') ? 'center' : 'left'
    return d.endsWith(':') ? 'right' : null
  })
  const rows = [header.map((s) => parseInline(s))]
  state.cellsLeft -= header.length
  let next = at + 2
  // Padding many short rows to a very wide header can multiply the input
  // size. Leave rows that do not fit as ordinary Markdown, including all
  // their text, instead of truncating cells.
  while (next < end && state.cellsLeft >= header.length) {
    const line = lines[next]
    if (
      line.details ||
      line.code ||
      !line.text.trim() ||
      DIVIDER.test(line.text) ||
      ITEM.test(line.text) ||
      QUOTE.test(line.text) ||
      HEADING.test(line.text)
    )
      break
    const cells = tableCells(line.text)
    if (!cells.length || cells.length > header.length) break
    const row = cells.map((s) => parseInline(s))
    while (row.length < header.length) row.push([])
    rows.push(row)
    state.cellsLeft -= header.length
    next++
  }
  return { block: { t: 'table' as const, rows, align }, next }
}

function readLists(lines: Line[], at: number, end: number, state: ParseState) {
  const lists: MdList[] = []
  const levels: { indent: number; list: MdList; number?: number; delimiter?: string }[] = []
  let next = at
  while (next < end) {
    const { text, offset } = lines[next]
    const marker = ITEM.exec(text)
    if (!marker) break
    const indent = marker[1].replace(/\t/g, '    ').length
    while (levels.length && levels[levels.length - 1].indent > indent) levels.pop()
    const body = text.slice(marker[0].length)
    const check = !marker[2] && CHECK.exec(body)
    const kind = marker[2] ? 'ol' : check ? 'checklist' : 'ul'
    const number = marker[2] ? Number(marker[2]) : undefined
    const last = levels.at(-1)
    if (last?.indent === indent) {
      // A blank line would detach a nested list from its parent, so the
      // writer switches between "1." and "1)" for independent starts.
      const shorthand =
        number === 1 && last.number === 1 && (levels.length === 1 || marker[3] === last.delimiter)
      const restart =
        last.list.t === 'ol' &&
        number !== Math.min(999, last.list.start + last.list.items.length) &&
        !shorthand
      if (last.list.t !== kind || restart) levels.pop()
    }
    if (levels.at(-1)?.indent !== indent) {
      if (!levels.length && indent > 3) break
      if (levels.length >= MAX_DEPTH) break
      const list: MdList =
        kind === 'ol' ? { t: kind, start: number ?? 1, items: [] } : { t: kind, items: [] }
      const parent = levels.at(-1)?.list.items.at(-1)
      if (parent) parent.nested.push(list)
      else lists.push(list)
      levels.push({ indent, list })
    }
    const item: MdListItem = {
      children: parseInline(check ? body.slice(check[0].length) : body),
      nested: [],
      ...(check && { checked: check[1] !== ' ' }),
    }
    if (check) state.offsets?.set(item, offset + marker[0].length + 1)
    const level = levels[levels.length - 1]
    level.number = number
    level.delimiter = marker[3]
    level.list.items.push(item)
    next++
  }
  return { lists, next }
}

function parseBlocks(lines: Line[], at: number, end: number, state: ParseState): MdBlock[] {
  const blocks: MdBlock[] = []
  let para: string[] = []
  const flushPara = () => {
    if (para.length) {
      blocks.push({ t: 'p', children: parseInline(para.join('\n')) })
      para = []
    }
  }
  for (let i = at; i < end; i++) {
    const { text, code, details } = lines[i]
    if (code) {
      flushPara()
      blocks.push(code)
      continue
    }
    if (details) {
      flushPara()
      blocks.push({
        t: 'details',
        summary: parseInline(details.summary.trim().replace(/\r\n?|\n/g, ' ')),
        blocks: parseBlocks(lines, i + 1, details.end, state),
      })
      i = details.end
      continue
    }
    if (!text.trim()) {
      flushPara()
      continue
    }
    if (DIVIDER.test(text)) {
      flushPara()
      blocks.push({ t: 'hr' })
      continue
    }
    const h = HEADING.exec(text)
    if (h) {
      flushPara()
      blocks.push({ t: 'h', level: h[1].length as 1 | 2 | 3, children: parseInline(h[2]) })
      continue
    }
    if (QUOTE.test(text)) {
      flushPara()
      const buf = [text.replace(QUOTE, '')]
      while (i + 1 < end && QUOTE.test(lines[i + 1].text)) {
        i++
        buf.push(lines[i].text.replace(QUOTE, ''))
      }
      blocks.push({ t: 'quote', children: parseInline(buf.join('\n')) })
      continue
    }
    if (ITEM.test(text)) {
      const { lists, next } = readLists(lines, i, end, state)
      if (lists.length) {
        flushPara()
        blocks.push(...lists)
        i = next - 1
        continue
      }
    }
    const table = readTable(lines, i, end, state)
    if (table) {
      flushPara()
      blocks.push(table.block)
      i = table.next - 1
      continue
    }
    para.push(text)
  }
  flushPara()
  return blocks
}

function parse(src: string, offsets?: Map<MdListItem, number>): MdBlock[] {
  if (src.length > MAX_PARSE) {
    return src.split(/\n{2,}/).map((chunk) => ({
      t: 'p' as const,
      children: chunk
        .split('\n')
        .flatMap<MdInline>((l, i) =>
          i ? [{ t: 'br' }, { t: 'text', text: l }] : [{ t: 'text', text: l }],
        ),
    }))
  }
  const lines = sourceLines(src)
  return parseBlocks(lines, 0, lines.length, { cellsLeft: src.length, offsets })
}

export function parseMd(src: string): MdBlock[] {
  return parse(src)
}

export function parseMdWithChecks(markdown: string) {
  const offsets = new Map<MdListItem, number>()
  return { blocks: parse(markdown, offsets), offsets }
}

export function* inlineGroups(blocks: readonly MdBlock[]): Generator<MdInline[]> {
  for (const block of blocks) {
    switch (block.t) {
      case 'hr':
        break
      case 'codeblock':
        yield [{ t: 'code', text: block.text }]
        break
      case 'details':
        yield block.summary
        yield* inlineGroups(block.blocks)
        break
      case 'table':
        for (const row of block.rows) yield* row
        break
      case 'ul':
      case 'checklist':
      case 'ol':
        for (const item of block.items) {
          yield item.children
          yield* inlineGroups(item.nested)
        }
        break
      default:
        yield block.children
    }
  }
}

/* The text inline nodes show, each piece apart: a link's text but not its
   destination, an image's alt text but not its source, a mention's name but
   not its id. */
function inlineText(nodes: readonly MdInline[]): string {
  return nodes
    .map((node) => {
      switch (node.t) {
        case 'text':
        case 'code':
          return node.text
        case 'br':
          return '\n'
        case 'image':
          return node.alt
        case 'mention':
          return node.name
        default:
          return inlineText(node.children)
      }
    })
    .join(' ')
}

const HIDES = /\]\(|<\/details>|^\s{0,3}```|^[ \t]*(?:\d{1,3}[.)]\s|[-*+]\s+\[[x ]\](?:\s|$))/im

/** Whether `markdown` can hold words it does not show (readableText). A
    text without any is shown word for word, so it needs no parse. */
export const hidesWords = (markdown: string): boolean => HIDES.test(markdown)

/** The text a description shows, which main Search matches
    (lib/mainSearch.ts): its text, code, link text, image alt text and
    mention names, without link destinations, image sources (`att:`
    references), mention ids (MENTION_DEST), the language a code fence
    names or the numbers of a numbered list. A bare autolink is shown text
    and stays. The pieces join with a space, as the markup between them
    ends a word in the stored text too, so the words are those of the
    stored text without its hidden parts. A text that hides no words
    (hidesWords) is answered as it is, unparsed. */
export function readableText(markdown: string): string {
  if (!hidesWords(markdown)) return markdown
  return Array.from(inlineGroups(parseMd(markdown)), inlineText).join('\n')
}

/** Only plain web/mail links survive; anything else (javascript:, data:,
    relative paths…) renders as text. */
export function sanitizeHref(href: string): string | null {
  const h = href.trim()
  return /^(https?:\/\/|mailto:)/i.test(h) ? h : null
}

/* The pure text-transform editor helpers that lived below (toggleWrap and
   friends) left with the textarea editor — the WYSIWYG editor operates on
   the document, and serialization lives in src/lib/mdSerialize. */
