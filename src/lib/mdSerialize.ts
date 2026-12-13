/* =========================================================================
   AST → markdown serializer for issue descriptions — the inverse of
   lib/md's parseMd, and the definition of the dialect's canonical form:
   stored text is astToMd(parseMd(s)), and parseMd(astToMd(ast)) preserves
   ast up to the normalizations documented inline (whitespace at mark
   boundaries, hard breaks in single-line contexts, href encoding).

   The WYSIWYG editor commits through this: TipTap doc → AST (adapter) →
   astToMd → the existing updateIssue flow. Everything the store keys on —
   the ![alt](att:<uuid>) / ![Uploading image…](uploading:<tag>) byte
   patterns — is emitted byte-identically to the upload flow.

   Internally, inline trees flatten to a run of atoms (text / code / image /
   hard break), each carrying a link href (innermost link wins) and a
   bold/italic/underline/strike bitmask. Marks are emitted per same-markset
   group in a fixed nesting order (link > bold > italic > underline >
   strike; code and images are self-delimiting leaves), never spanning a
   markset change — abutting delimiter runs like `**a***b*` are exactly the
   shapes the parser's greedy left-to-right scan reads back correctly.
   ========================================================================= */

import {
  autoLinkAt,
  cppProse,
  type MdBlock,
  type MdInline,
  type MdList,
  orderedListStart,
  Scan,
} from './md'

const BOLD = 1,
  ITALIC = 2,
  UNDERLINE = 4,
  STRIKE = 8

type Atom =
  | { k: 'text'; text: string; link: string | null; m: number }
  | { k: 'code'; text: string; link: string | null; m: number }
  | { k: 'image'; alt: string; src: string; link: string | null; m: number }
  | { k: 'mention'; id: string; name: string; link: string | null; m: number }
  | { k: 'br'; link: string | null; m: number }

/* ---- flatten: inline tree → atom run ----------------------------------- */

function flatten(nodes: MdInline[], link: string | null, m: number, out: Atom[]) {
  for (const n of nodes) {
    switch (n.t) {
      case 'text':
        out.push({ k: 'text', text: n.text, link, m })
        break
      case 'br':
        out.push({ k: 'br', link, m })
        break
      case 'code':
        out.push({ k: 'code', text: n.text, link, m })
        break
      case 'image':
        out.push({ k: 'image', alt: n.alt, src: n.src, link, m })
        break
      case 'mention':
        out.push({ k: 'mention', id: n.id, name: n.name, link, m })
        break
      case 'link':
        flatten(n.children, n.href, m, out)
        break // nested links: innermost wins
      case 'bold':
        flatten(n.children, link, m | BOLD, out)
        break
      case 'italic':
        flatten(n.children, link, m | ITALIC, out)
        break
      case 'underline':
        flatten(n.children, link, m | UNDERLINE, out)
        break
      case 'strike':
        flatten(n.children, link, m | STRIKE, out)
        break
    }
  }
}

/* ---- canonicalization --------------------------------------------------- */

function mergeText(atoms: Atom[]): Atom[] {
  const out: Atom[] = []
  for (const a of atoms) {
    const last = out[out.length - 1]
    // adjacent same-marked code spans also merge: they're indistinguishable
    // from one span, and `` `a``a` `` would reparse as a single "a``a"
    if (
      (a.k === 'text' || a.k === 'code') &&
      last &&
      last.k === a.k &&
      last.link === a.link &&
      last.m === a.m
    ) {
      last.text += a.text
      continue
    }
    out.push({ ...a })
  }
  return out
}

function linkAddresses(atoms: Atom[]): Atom[] {
  const out: Atom[] = []
  for (const [i, a] of atoms.entries()) {
    const next = atoms[i + 1]
    const underlined = a.m & UNDERLINE
    const before = next?.link === null && next.m & UNDERLINE
    if (a.k !== 'text' || a.link !== null || !(underlined || before)) {
      out.push(a)
      continue
    }
    let start = 0
    let at = underlined ? 0 : a.text.length
    while (at > 0 && !/\s/.test(a.text[at - 1])) at--
    for (; at < a.text.length; at++) {
      const link = autoLinkAt(a.text, at)
      if (!link) continue
      if (at > start) out.push({ ...a, text: a.text.slice(start, at) })
      out.push({ ...a, text: link, link })
      start = at + link.length
      at += link.length - 1
    }
    if (!start) out.push(a)
    else if (start < a.text.length) out.push({ ...a, text: a.text.slice(start) })
  }
  return out
}

/** Peel whitespace and hard breaks off both ends of a marked group into
    unmarked atoms: the parser rejects delimiter-hugging whitespace, so
    bold/italic/underline/strike can never survive there. Link is kept —
    `[ x](u)` is representable. */
function trimGroup(group: Atom[], out: Atom[]) {
  while (group.length) {
    const a = group[0]
    if (a.k === 'br') {
      out.push({ ...a, m: 0 })
      group.shift()
      continue
    }
    if (a.k === 'text') {
      const ws = /^\s+/.exec(a.text)
      if (ws && ws[0] === a.text) {
        out.push({ ...a, m: 0 })
        group.shift()
        continue
      }
      if (ws) {
        out.push({ k: 'text', text: ws[0], link: a.link, m: 0 })
        group[0] = { ...a, text: a.text.slice(ws[0].length) }
      }
    }
    break
  }
  const tail: Atom[] = []
  while (group.length) {
    const a = group[group.length - 1]
    if (a.k === 'br') {
      tail.unshift({ ...a, m: 0 })
      group.pop()
      continue
    }
    if (a.k === 'text') {
      const ws = /\s+$/.exec(a.text)
      if (ws && ws[0] === a.text) {
        tail.unshift({ ...a, m: 0 })
        group.pop()
        continue
      }
      if (ws) {
        tail.unshift({ k: 'text', text: ws[0], link: a.link, m: 0 })
        group[group.length - 1] = { ...a, text: a.text.slice(0, a.text.length - ws[0].length) }
      }
    }
    break
  }
  out.push(...group, ...tail)
}

/** Flatten + canonicalize one block's inline content. ctx 'line' is the
    single-physical-line contexts (headings, list items) where a hard break
    cannot exist and becomes a space; inside link labels it always does
    (labels cannot span lines). */
function canonicalAtoms(nodes: MdInline[], ctx: 'p' | 'quote' | 'line'): Atom[] {
  const raw: Atom[] = []
  flatten(nodes, null, 0, raw)
  let atoms: Atom[] = []
  const brOrSpace = (a: Atom): Atom =>
    ctx === 'line' || a.link !== null
      ? { k: 'text', text: ' ', link: a.link, m: a.m }
      : { k: 'br', link: a.link, m: a.m }
  for (const a of raw) {
    if (a.k === 'image' || a.k === 'mention') {
      atoms.push({ ...a })
      continue
    }
    if (a.k === 'br') {
      atoms.push(brOrSpace(a))
      continue
    }
    // \r never survives parseMd, and embedded newlines are really hard
    // breaks (in code they split the span: escapes don't work inside code)
    const parts = a.text.replace(/\r/g, '').split('\n')
    parts.forEach((p, idx) => {
      if (idx) atoms.push(brOrSpace(a))
      if (p)
        atoms.push(
          a.k === 'code'
            ? { k: 'code', text: p, link: a.link, m: a.m }
            : { k: 'text', text: p, link: a.link, m: a.m },
        )
    })
  }
  atoms = linkAddresses(mergeText(atoms))
  const trimmed: Atom[] = []
  let i = 0
  while (i < atoms.length) {
    const { link, m } = atoms[i]
    let j = i
    while (j < atoms.length && atoms[j].link === link && atoms[j].m === m) j++
    const group = atoms.slice(i, j)
    if (m) trimGroup(group, trimmed)
    else trimmed.push(...group)
    i = j
  }
  return mergeText(trimmed)
}

/** Paragraph-only: blank and whitespace-only lines don't survive parsing
    (they split the paragraph), so collapse them away and drop edge breaks. */
function collapseParagraphLines(atoms: Atom[]): Atom[] {
  // segments carry the break that follows them, so a kept break keeps its
  // marks and the emitter can span delimiters across it (**a\nb**)
  const segs: Array<{ atoms: Atom[]; br: Atom | null }> = [{ atoms: [], br: null }]
  for (const a of atoms) {
    if (a.k === 'br') {
      segs[segs.length - 1].br = a
      segs.push({ atoms: [], br: null })
    } else segs[segs.length - 1].atoms.push(a)
  }
  const kept = segs.filter((l) => l.atoms.some((a) => !(a.k === 'text' && !a.text.trim())))
  const out: Atom[] = []
  kept.forEach((l, idx) => {
    out.push(...l.atoms)
    if (idx < kept.length - 1) out.push(l.br!)
  })
  return mergeText(out)
}

function stripLead(atoms: Atom[]): Atom[] {
  const out = [...atoms]
  // linked whitespace stops the strip: "[ a](u)" is representable even at a
  // heading/item start (the prefix regex consumed its whitespace already)
  while (out.length && out[0].k === 'text' && out[0].link === null) {
    const t = out[0].text.replace(/^\s+/, '')
    if (t) {
      out[0] = { ...out[0], text: t }
      break
    }
    out.shift()
  }
  return out
}

/* ---- emission ------------------------------------------------------------ */

/** Byte-compatible with the upload flow's alt sanitization — `![alt](att:…)`
    must round-trip exactly for the store's reference GC to match on it. */
function sanitizeAlt(alt: string): string {
  return alt.replace(/\r/g, '').replace(/[[\]()\n\\]/g, '_')
}

/** Destinations take no backslash escapes (the parser never unescapes them)
    but its scanner still SKIPS \x pairs — a trailing backslash would swallow
    the closing paren — so backslashes and the delimiter-colliding characters
    are percent-encoded instead. att:/uploading: pseudo-URLs contain none of
    them — this is a no-op there. */
function encodeDest(href: string): string {
  return href
    .trim()
    .replace(/[\r\n]/g, '')
    .replace(/\\/g, '%5C')
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
}

function escapeText(s: string, blockEsc: boolean, inLabel: boolean): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\' || c === '`' || c === '*' || c === '[') out += `\\${c}`
    else if (c === '<' && /^<\/?(?:details|summary)>/i.test(s.slice(i, i + 10))) out += '\\<'
    // ~ and + only pair up: escape every char of a run except the last, and
    // any at the end of the atom — the next emitted char can be a ~~/++
    // delimiter it would otherwise fuse with (`~~a\~~~` closing strike on
    // text ending in "~"); at an opener the extra char self-heals, since
    // openers are exactly two chars and the third lands inside the span
    else if ((c === '~' || c === '+') && (s[i + 1] === c || i === s.length - 1)) out += `\\${c}`
    else if (c === ']' && inLabel) out += `\\${c}`
    else out += c
  }
  if (blockEsc) {
    // this text opens a physical line of a paragraph: defuse block syntax
    if (/^#{1,3}\s/.test(out) || out[0] === '>') return `\\${out}`
    if (/^[ \t]{0,3}(?:[-+]\s|---)/.test(out)) return out.replace(/^([ \t]*)/, '$1\\')
    if (/^[ \t:|-]+$/.test(out)) return out.replace('-', '\\-')
    const o = /^([ \t]{0,3}\d{1,3})([.)])\s/.exec(out)
    if (o) return `${o[1]}\\${o[2]}${out.slice(o[1].length + 1)}`
  }
  return out
}

function emitCode(text: string): string {
  let run = 0
  for (const m of text.matchAll(/`+/g)) run = Math.max(run, m[0].length)
  const marker = '`'.repeat(run + 1)
  // content whose edge would collide with the marker (or be stripped as
  // padding on reparse) gets one space of padding each side
  const pad = text.trim() && /^[\s`]|[\s`]$/.test(text) ? ' ' : ''
  return marker + pad + text + pad + marker
}

/** Emit one block's canonical atoms. `para` turns on line-start block-prefix
    escaping — only paragraph lines re-enter block parsing; quote/list/heading
    prefixes are stripped exactly once before inline parsing. */
function emitAtoms(atoms: Atom[], para: boolean): string {
  const groups: Array<{ link: string | null; m: number; atoms: Atom[] }> = []
  {
    let i = 0
    while (i < atoms.length) {
      const { link, m } = atoms[i]
      let j = i
      while (j < atoms.length && atoms[j].link === link && atoms[j].m === m) j++
      groups.push({ link, m, atoms: atoms.slice(i, j) })
      i = j
    }
  }
  let out = ''
  let lineStart = true
  const underlines: [number, number][] = []
  for (let g = 0; g < groups.length; g++) {
    const { link, m, atoms: group } = groups[g]
    let open = ''
    if (m & BOLD) open += '**'
    if (m & ITALIC) open += '*'
    if (m & UNDERLINE) open += '++'
    if (m & STRIKE) open += '~~'
    const close =
      (m & STRIKE ? '~~' : '') +
      (m & UNDERLINE ? '++' : '') +
      (m & ITALIC ? '*' : '') +
      (m & BOLD ? '**' : '')
    let inner = ''
    // text sits at a true line start only when no delimiter precedes it on
    // the line; a hard break inside a marked group starts a fresh line
    let innerLineStart = lineStart && link === null && !open
    for (const a of group) {
      if (a.k === 'br') {
        inner += '\n'
        innerLineStart = true
        continue
      }
      if (a.k === 'text') inner += escapeText(a.text, innerLineStart && para, link !== null)
      else if (a.k === 'code') inner += emitCode(a.text)
      else if (a.k === 'mention') inner += `@[${sanitizeAlt(a.name)}](user:${a.id})`
      else inner += `![${sanitizeAlt(a.alt)}](${encodeDest(a.src)})`
      innerLineStart = false
    }
    if (m === UNDERLINE && link === null)
      underlines.push([out.length, out.length + open.length + inner.length])
    let piece = open + inner + close
    if (link !== null) piece = `[${piece}](${encodeDest(link)})`
    // a trailing literal "!" would fuse with a following link's "[" into
    // image syntax — and a trailing "@" into mention syntax when the link's
    // dest is user:-shaped; only bare adjacency fuses (any delimiter
    // between saves it), and "@" is escapable since the mention dialect
    else if (
      !close &&
      (piece.endsWith('!') || piece.endsWith('@')) &&
      groups[g + 1] &&
      groups[g + 1].link !== null
    )
      piece = `${piece.slice(0, -1)}\\${piece[piece.length - 1]}`
    out += piece
    lineStart = piece.endsWith('\n')
  }
  if (!underlines.length) return out
  const tables = new Scan(out)
  let start = 0
  let saved = ''
  for (const [i, [at, end]] of underlines.entries()) {
    if (!cppProse(tables, at, end, underlines[i - 1]?.[1])) continue
    saved += `${out.slice(start, at)}++`
    start = at
  }
  return saved + out.slice(start)
}

function oneLine(nodes: MdInline[], trimEnd = false): string {
  const atoms = stripLead(canonicalAtoms(nodes, 'line'))
  const last = atoms.at(-1)
  if (trimEnd && last?.k === 'text' && last.link === null) {
    last.text = last.text.trimEnd()
    if (!last.text) atoms.pop()
  }
  return emitAtoms(atoms, false)
}

function writeLists(lists: MdList[], indent: string, lines: string[]) {
  let marker = ''
  for (const list of lists) {
    const start = list.t === 'ol' ? orderedListStart(list.start) : 1
    const delimiter = start === 1 && marker === '1.' ? ')' : '.'
    for (const [index, item] of list.items.entries()) {
      marker =
        list.t === 'ol'
          ? `${Math.min(999, start + index)}${delimiter}`
          : list.t === 'checklist'
            ? `- [${item.checked ? 'x' : ' '}]`
            : '-'
      lines.push(`${indent}${marker} ${oneLine(item.children)}`)
      if (item.nested.length) writeLists(item.nested, `${indent}  `, lines)
    }
  }
}

function tableCell(nodes: MdInline[]): string {
  const cell = oneLine(nodes, true).replaceAll('|', '\\|')
  return cell.endsWith('\\') ? `${cell} ` : cell
}

export function astToMd(blocks: MdBlock[]): string {
  const out: string[] = []
  for (const b of blocks) {
    switch (b.t) {
      case 'p': {
        const atoms = collapseParagraphLines(canonicalAtoms(b.children, 'p'))
        if (atoms.length) out.push(emitAtoms(atoms, true))
        break
      }
      case 'h': {
        const level = Math.min(3, Math.max(1, b.level | 0))
        out.push(`${'#'.repeat(level)} ${oneLine(b.children)}`)
        break
      }
      case 'quote': {
        const body = emitAtoms(canonicalAtoms(b.children, 'quote'), false)
        out.push(
          body
            .split('\n')
            .map((l) => (l ? `> ${l}` : '>'))
            .join('\n'),
        )
        break
      }
      case 'ul':
      case 'ol':
      case 'checklist': {
        const lines: string[] = []
        writeLists([b], '', lines)
        if (lines.length) out.push(lines.join('\n'))
        break
      }
      case 'hr':
        out.push('---')
        break
      case 'table': {
        if (!b.rows.length) break
        const rows = b.rows.map((row) => row.map(tableCell))
        rows.splice(
          1,
          0,
          b.align.map((a) => {
            if (a === 'center') return ':-:'
            if (a === 'left') return ':-'
            if (a === 'right') return '-:'
            return '-'
          }),
        )
        out.push(rows.map((row) => `|${row.join('|')}|`).join('\n'))
        break
      }
      case 'details': {
        const body = astToMd(b.blocks)
        const header = `<details>\n<summary>${oneLine(b.summary, true)}</summary>`
        out.push([header, body, '</details>'].filter(Boolean).join('\n\n'))
        break
      }
      case 'codeblock': {
        const text = b.text.replace(/\r/g, '')
        let run = 0
        for (const m of text.matchAll(/`+/g)) run = Math.max(run, m[0].length)
        const fence = '`'.repeat(Math.max(3, run + 1))
        const language = b.language && /^[\w.+#-]+$/.test(b.language) ? b.language : ''
        out.push(`${fence}${language}\n${text ? `${text}\n` : ''}${fence}`)
        break
      }
    }
  }
  return out.join('\n\n')
}
