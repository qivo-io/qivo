/* Round-trip contract for the serializer: parseMd(astToMd(ast)) preserves
   ast up to the documented canonicalizations, and astToMd(parseMd(s)) is a
   fixpoint (serializing is idempotent from any input).

   `normalize` below is an INDEPENDENT re-implementation of the canonical
   semantics at character granularity — deliberately a different shape from
   the serializer's atom model, so shared bugs can't hide. The documented
   normalizations it applies:
   - whitespace/hard breaks touching a mark-set boundary lose
     bold/italic/underline/strike (the parser rejects delimiter-hugging
     whitespace); interior whitespace keeps its marks
   - hard breaks inside link labels, headings and list items become spaces;
     blank/whitespace-only paragraph lines don't survive
   - hrefs are trimmed and get spaces/parens percent-encoded; image alts get
     the upload flow's sanitization; \r never survives
   - ordered-list starts clamp to 0..999, heading levels to 1..3
   - inline nesting order and adjacent same-mark runs are canonical (flat
     span semantics), nested links resolve to the innermost */

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { MdBlock, MdInline } from './md'
import { MAX_PARSE, parseMd } from './md'
import { docArb, hostileString, RUNS, UUID } from './md.arb'
import { astToMd } from './mdSerialize'

/* ---- independent normalizer ---------------------------------------------- */

type Entry = {
  c?: string
  code?: boolean
  br?: boolean
  img?: { alt: string; src: string }
  mention?: { id: string; name: string }
  link: string | null
  b: boolean
  i: boolean
  u: boolean
  s: boolean
}

const sanitizeAlt = (alt: string) => alt.replace(/\r/g, '').replace(/[[\]()\n\\]/g, '_')
const encodeDest = (href: string) =>
  href
    .trim()
    .replace(/[\r\n]/g, '')
    .replace(/\\/g, '%5C')
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')

function normInline(nodes: MdInline[], ctx: 'p' | 'quote' | 'line'): Entry[] {
  const out: Entry[] = []
  const walk = (
    ns: MdInline[],
    link: string | null,
    b: boolean,
    i: boolean,
    u: boolean,
    s: boolean,
  ) => {
    const brEntry = (): Entry =>
      link !== null || ctx === 'line'
        ? { c: ' ', link, b, i, u, s }
        : { br: true, link, b, i, u, s }
    for (const n of ns) {
      if (n.t === 'br') {
        out.push(brEntry())
        continue
      }
      if (n.t === 'text' || n.t === 'code') {
        for (const ch of n.text.replace(/\r/g, '')) {
          if (ch === '\n') out.push(brEntry())
          else out.push({ c: ch, code: n.t === 'code' || undefined, link, b, i, u, s })
        }
        continue
      }
      if (n.t === 'image') {
        out.push({ img: { alt: sanitizeAlt(n.alt), src: encodeDest(n.src) }, link, b, i, u, s })
        continue
      }
      if (n.t === 'mention') {
        // the emitter sanitizes the display name like an image alt; the
        // parser lowercases the uuid
        out.push({
          mention: { id: n.id.toLowerCase(), name: sanitizeAlt(n.name) },
          link,
          b,
          i,
          u,
          s,
        })
        continue
      }
      if (n.t === 'link') {
        walk(n.children, encodeDest(n.href), b, i, u, s)
        continue
      }
      walk(
        n.children,
        link,
        b || n.t === 'bold',
        i || n.t === 'italic',
        u || n.t === 'underline',
        s || n.t === 'strike',
      )
    }
  }
  walk(nodes, null, false, false, false, false)
  // whitespace at a mark-set boundary can't keep bold/italic/underline/strike
  const key = (e: Entry) => JSON.stringify([e.link, e.b, e.i, e.u, e.s])
  const keys = out.map(key)
  const isWs = (e: Entry) => !!e.br || (e.c !== undefined && !e.code && /^\s$/.test(e.c))
  const clear = (e: Entry) => {
    e.b = e.i = e.u = e.s = false
  }
  let st = 0
  for (let idx = 1; idx <= out.length; idx++) {
    if (idx < out.length && keys[idx] === keys[st]) continue
    if (out[st].b || out[st].i || out[st].u || out[st].s) {
      let a = st,
        z = idx - 1
      while (a < idx && isWs(out[a])) clear(out[a++])
      while (z >= a && isWs(out[z])) clear(out[z--])
    }
    st = idx
  }
  return out
}

function splitLines(entries: Entry[]): Entry[][] {
  const lines: Entry[][] = [[]]
  for (const e of entries) {
    if (e.br) lines.push([])
    else lines[lines.length - 1].push(e)
  }
  return lines
}

const wsLine = (l: Entry[]) => l.every((e) => e.c !== undefined && !e.code && /^\s$/.test(e.c))

function stripLeadE(entries: Entry[]): Entry[] {
  const out = [...entries]
  while (
    out.length &&
    out[0].c !== undefined &&
    !out[0].code &&
    out[0].link === null &&
    /^\s$/.test(out[0].c!)
  )
    out.shift()
  return out
}

function trimmedLine(nodes: MdInline[]) {
  const entries = stripLeadE(normInline(nodes, 'line'))
  return stripLeadE(entries.reverse()).reverse()
}

function normalize(blocks: MdBlock[]): unknown[] {
  const out: unknown[] = []
  for (const bl of blocks) {
    switch (bl.t) {
      case 'p': {
        const lines = splitLines(normInline(bl.children, 'p')).filter((l) => !wsLine(l))
        if (lines.length) out.push({ t: 'p', lines })
        break
      }
      case 'h':
        out.push({
          t: 'h',
          level: Math.min(3, Math.max(1, bl.level | 0)),
          line: stripLeadE(normInline(bl.children, 'line')),
        })
        break
      case 'quote':
        out.push({ t: 'quote', lines: splitLines(normInline(bl.children, 'quote')) })
        break
      case 'ul':
      case 'checklist':
      case 'ol':
        if (bl.items.length)
          out.push({
            t: bl.t,
            start: bl.t === 'ol' ? Math.min(999, Math.max(0, Math.floor(bl.start))) : undefined,
            items: bl.items.map((it) => ({
              line: stripLeadE(normInline(it.children, 'line')),
              checked: it.checked,
              nested: normalize(it.nested),
            })),
          })
        break
      case 'hr':
        out.push(bl)
        break
      case 'details':
        out.push({ t: bl.t, summary: trimmedLine(bl.summary), blocks: normalize(bl.blocks) })
        break
      case 'table':
        out.push({ t: bl.t, align: bl.align, rows: bl.rows.map((row) => row.map(trimmedLine)) })
        break
      case 'codeblock':
        out.push({ t: 'codeblock', text: bl.text.replace(/\r/g, ''), language: bl.language })
        break
    }
  }
  return out
}

/* ---- golden fixtures ------------------------------------------------------ */

const roundTrip = (s: string) => astToMd(parseMd(s))

describe('astToMd goldens', () => {
  it('saves pipes across text, code, labels and destinations without adding columns', () => {
    const table: MdBlock = {
      t: 'table',
      align: [null, 'center'],
      rows: [
        [[{ t: 'text', text: 'a | b' }], [{ t: 'code', text: 'a\\|b' }]],
        [
          [{ t: 'link', href: 'https://a.io/x|y', children: [{ t: 'text', text: 'x|y' }] }],
          [{ t: 'image', alt: 'p|q', src: `att:${UUID}` }],
        ],
      ],
    }
    expect(parseMd(astToMd([table]))).toEqual([table])
  })

  it('preserves backslashes beside pipes and column separators without quoting ordinary prose', () => {
    const md = '|a\\\\\\|b|\\\\start\\\\ |end\\\\ |\n|-|-|-|'
    expect(parseMd(md)).toEqual([
      {
        t: 'table',
        align: [null, null, null],
        rows: [
          [
            [{ t: 'text', text: 'a\\|b' }],
            [{ t: 'text', text: '\\start\\' }],
            [{ t: 'text', text: 'end\\' }],
          ],
        ],
      },
    ])
    expect(roundTrip(md)).toBe(md)
    expect(roundTrip('a | b')).toBe('a | b')
  })

  it('keeps a compact table at the save limit editable', () => {
    const md = `|h|n|\n|:-:|-:|${'\n|1|2|'.repeat(3331)}`
    const saved = roundTrip(md)
    expect(saved).toHaveLength(MAX_PARSE)
    expect(saved).toBe(md)
  })

  it('preserves explicit jumps in numbered lists and counts repeated 1. markers', () => {
    const codes = '401. Unauthorized\n403. Forbidden\n404. Not found'
    expect(roundTrip(codes)).toBe('401. Unauthorized\n\n403. Forbidden\n404. Not found')
    expect(roundTrip('1. first\n1. second\n1. third')).toBe('1. first\n2. second\n3. third')
    const nested = '- parent\n  3. first\n  8. second'
    expect(roundTrip(nested)).toBe(nested)
  })

  it('recognizes indented numbered lists without changing their reference numbers', () => {
    const codes = '  401. Unauthorized\n  403. Forbidden\n  404. Not found'
    expect(roundTrip(codes)).toBe('401. Unauthorized\n\n403. Forbidden\n404. Not found')
    const steps = '<details>\n<summary>Steps</summary>\n\n   1. Install\n   2. Run\n\n</details>'
    expect(roundTrip(steps)).toBe(
      '<details>\n<summary>Steps</summary>\n\n1. Install\n2. Run\n\n</details>',
    )
  })

  it('emits the upload flow tokens byte-identically (store GC matches on them)', () => {
    const att = `![shot](att:${UUID})`
    expect(roundTrip(att)).toBe(att)
    const up = '![Uploading image…](uploading:ab12cd34)'
    expect(roundTrip(up)).toBe(up)
  })

  it('keeps dialect-inert text byte-identical', () => {
    expect(roundTrip('snake_case_name stays')).toBe('snake_case_name stays')
    expect(roundTrip('#### not a heading')).toBe('#### not a heading')
    expect(roundTrip('3. a\n4. b')).toBe('3. a\n4. b')
    expect(roundTrip('- item\n- other')).toBe('- item\n- other')
    expect(roundTrip('# H1\n\n> quoted\n\n`code`')).toBe('# H1\n\n> quoted\n\n`code`')
  })

  it('escapes what would otherwise gain meaning', () => {
    expect(roundTrip('a * b * c')).toBe('a \\* b \\* c')
    expect(parseMd(roundTrip('a * b * c'))).toEqual(parseMd('a * b * c'))
    expect(roundTrip('2 ** 3 equals 8')).toBe('2 \\*\\* 3 equals 8')
    expect(astToMd([{ t: 'p', children: [{ t: 'text', text: '- not a list' }] }])).toBe(
      '\\- not a list',
    )
    expect(astToMd([{ t: 'p', children: [{ t: 'text', text: '> not a quote' }] }])).toBe(
      '\\> not a quote',
    )
    expect(astToMd([{ t: 'p', children: [{ t: 'text', text: '12. not a list' }] }])).toBe(
      '12\\. not a list',
    )
    expect(astToMd([{ t: 'p', children: [{ t: 'text', text: '## not a heading' }] }])).toBe(
      '\\## not a heading',
    )
    // …including on hard-break continuation lines
    expect(
      astToMd([
        { t: 'p', children: [{ t: 'text', text: 'a' }, { t: 'br' }, { t: 'text', text: '- b' }] },
      ]),
    ).toBe('a\n\\- b')
    expect(astToMd([{ t: 'p', children: [{ t: 'text', text: '+++x+++' }] }])).toBe(
      '\\+\\++x\\+\\+\\+',
    )
  })

  it('round-trips escaped delimiters inside marks (escape-aware closer scan)', () => {
    expect(roundTrip('**a\\***')).toBe('**a\\***')
    expect(parseMd('**a\\***')).toEqual([
      { t: 'p', children: [{ t: 'bold', children: [{ t: 'text', text: 'a*' }] }] },
    ])
    expect(roundTrip('**`a**b`**')).toBe('**`a**b`**')
  })

  it.each([
    ['c', { t: 'mention', id: UUID, name: 'Maya Lindqvist' }],
    ['g', { t: 'code', text: 'git status' }],
    ['g', { t: 'text', text: '2026 plan' }],
    ['c', { t: 'text', text: '(current version)' }],
    ['libc', { t: 'strike', children: [{ t: 'text', text: 'old text' }] }],
    ['Topic c', { t: 'text', text: 'see Appendix C' }],
  ] satisfies [string, MdInline][])('keeps the underline after "%s" on %o', (text, child) => {
    const children: MdInline[] = [
      { t: 'text', text },
      { t: 'underline', children: [child] },
    ]
    const blocks: MdBlock[] = [{ t: 'p', children }]
    const saved = astToMd(blocks)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('ends an underline on a single letter before other formatted spans', () => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'see Appendix C' }] },
          { t: 'bold', children: [{ t: 'text', text: 'draft' }] },
          { t: 'underline', children: [{ t: 'text', text: '(current version)' }] },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['Use C', '17 and C', '20'],
    ['Compile C', '17 with clang', '-16'],
    ['see Appendix C', '20 minutes then ', 'later'],
  ])('keeps "%s" and "%s" separate from the next selection', (first, middle, last) => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: first }] },
          { t: 'text', text: middle },
          { t: 'underline', children: [{ t: 'text', text: last }] },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('serializes bare autolinks as explicit links', () => {
    expect(roundTrip('see https://a.io/x, ok')).toBe('see [https://a.io/x](https://a.io/x), ok')
  })

  it('saves the full path after nested parentheses in a bare URL', () => {
    const url = 'https://example.com/Plan_(Q1_(2026))/report'
    expect(roundTrip(`See (${url}).`)).toBe(
      `See ([${url}](https://example.com/Plan_%28Q1_%282026%29%29/report)).`,
    )
  })

  it.each([
    '[report](https://other.example/path)',
    `@[Ann](user:${UUID})`,
    '**note**',
    '*note*',
    '~~note~~',
    '++note++',
    '`a b`',
  ])('keeps %s intact immediately after a bare URL', (next) => {
    expect(roundTrip(`https://a.io/(plan)${next}`)).toBe(
      `[https://a.io/(plan)](https://a.io/%28plan%29)${next}`,
    )
  })

  it('keeps bracketed parameters in a pasted URL and a following link separate', () => {
    const url = 'https://a.io/items?filter[status]=open&name=*'
    const next = '[report](https://other.example/path)'
    expect(roundTrip(url + next)).toBe(
      `[https://a.io/items?filter\\[status\\]=open&name=\\*](${url})${next}`,
    )
  })

  it('saves an unmarked address separately from the underlined phrase beside it', () => {
    const url = 'https://a.io/report'
    const underline: MdInline = { t: 'underline', children: [{ t: 'text', text: 'Q&A notes' }] }
    const saved = astToMd([{ t: 'p', children: [{ t: 'text', text: `See ${url}` }, underline] }])
    expect(parseMd(saved)).toEqual([
      {
        t: 'p',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          underline,
        ],
      },
    ])
  })

  it('keeps a partial word underlined before an address typed without a trailing space', () => {
    const url = 'https://example.org/report'
    const first: MdInline[] = [
      { t: 'text', text: 'G' },
      { t: 'underline', children: [{ t: 'text', text: 'roup C' }] },
    ]
    const typed = astToMd([{ t: 'p', children: [...first, { t: 'text', text: `: ${url}` }] }])
    expect(parseMd(roundTrip(typed))).toEqual([
      {
        t: 'p',
        children: [
          ...first,
          { t: 'text', text: ': ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
        ],
      },
    ])
  })

  it.each([
    ['Use C', '17 and C', '20'],
    ['Edit C', '17 in Notepad', ''],
    ['Compile C', '17 with clang', '-16'],
    ['C', '1 C', '20'],
    ['g', '- C', ''],
    ['Group C', ': QN-123 for team C', ''],
    ['Group C', ': Review for team C', ''],
  ])('keeps the selection in "%s" followed by underlined "%s" and "%s"', (before, text, after) => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'text', text: before },
          { t: 'underline', children: [{ t: 'text', text }] },
          ...(after ? [{ t: 'text' as const, text: after }] : []),
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(saved).toContain(text)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
    const literal: MdBlock[] = [{ t: 'p', children: [{ t: 'text', text: saved }] }]
    expect(parseMd(astToMd(literal))).toEqual(literal)
  })

  it('keeps the two underlined parts of a version pair on either side of plain text', () => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'text', text: 'Use C' },
          { t: 'underline', children: [{ t: 'text', text: '17 (' }] },
          { t: 'text', text: 'required' },
          { t: 'underline', children: [{ t: 'text', text: ') and C' }] },
          { t: 'text', text: '20' },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(saved).toBe('Use C++++17 (++required++) and C++20')
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('distinguishes three selections in C17/C20 from two underlined versions', () => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'C' }] },
          { t: 'text', text: '17' },
          { t: 'underline', children: [{ t: 'text', text: '/' }] },
          { t: 'text', text: 'C' },
          { t: 'underline', children: [{ t: 'text', text: '20' }] },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(saved).toBe('++C++17++/++C++++20++')
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('distinguishes two selections ending in C from a version followed by another version', () => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'Use C' }] },
          { t: 'text', text: '17' },
          { t: 'underline', children: [{ t: 'text', text: '. See C' }] },
          { t: 'text', text: '23.' },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(saved).toBe('++Use C++17++++. See C++23.')
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('keeps a selected reference and the following words separate from an underlined C', () => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'C' }] },
          { t: 'text', text: '17' },
          { t: 'underline', children: [{ t: 'text', text: '[1]. See C' }] },
          { t: 'text', text: '23.' },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('keeps the original selections around an escaped reference on reopening', () => {
    const saved = '++C++17++\\[1]. (++Important++)++'
    expect(parseMd(saved)).toEqual([
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'C' }] },
          { t: 'text', text: '17' },
          { t: 'underline', children: [{ t: 'text', text: '[1]. (' }] },
          { t: 'text', text: 'Important' },
          { t: 'underline', children: [{ t: 'text', text: ')' }] },
        ],
      },
    ])
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['bold', '[1]. ('],
    ['italic', '(note)'],
  ] as const)('keeps %s punctuation underlined after C17', (t, selected) => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'C' }] },
          { t: 'text', text: '17' },
          { t, children: [{ t: 'underline', children: [{ t: 'text', text: selected }] }] },
          { t: 'text', text: 'Important' },
          { t: 'underline', children: [{ t: 'text', text: ')' }] },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each(['. (', ', then ('])('keeps "%s" selected beside a plain parenthetical word', (gap) => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'Use C' }] },
          { t: 'text', text: '17' },
          { t: 'underline', children: [{ t: 'text', text: gap }] },
          { t: 'text', text: 'Important' },
          { t: 'underline', children: [{ t: 'text', text: ')' }] },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(saved).toBe(`++Use C++17++++${gap}++Important++)++`)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['x', ', then (', 'Group C', 'Group C'],
    ['1', ', then (', 'export C', 'SV for Group C'],
    ['1', ', then (', 'test C', '2 and C'],
    ['17', '(', 'required', ')'],
  ])('keeps "%s" plain and "%s" selected before "%s"', (part, gap, plain, last) => {
    const blocks: MdBlock[] = [
      {
        t: 'p',
        children: [
          { t: 'underline', children: [{ t: 'text', text: 'Use C' }] },
          { t: 'text', text: part },
          { t: 'underline', children: [{ t: 'text', text: gap }] },
          { t: 'text', text: plain },
          { t: 'underline', children: [{ t: 'text', text: last }] },
        ],
      },
    ]
    const saved = astToMd(blocks)
    expect(parseMd(saved)).toEqual(blocks)
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['Docs', ': ', 'https://example.org/ref', ' today'],
    ['', 'see ', 'https://a.io/x', 'now'],
  ])('saves "%s" beside an underlined "%s%s" before "%s"', (before, words, url, after) => {
    const saved = astToMd([
      {
        t: 'p',
        children: [
          { t: 'text', text: before },
          { t: 'underline', children: [{ t: 'text', text: words + url }] },
          { t: 'text', text: after },
        ],
      },
    ])
    expect(saved).toBe(`${before}++${words.trim()}++ [++${url}++](${url})${after}`)
    expect(roundTrip(saved)).toBe(saved)
  })

  it('links literal underlined addresses without changing marks or the next explicit link', () => {
    const url = 'https://a.io/search?filter[lang]=c++&name=*lib*'
    const next: MdInline = {
      t: 'link',
      href: 'https://other.example',
      children: [{ t: 'text', text: 'https://other.example/label' }],
    }
    const underlined = (children: MdInline[]): MdBlock[] => [
      { t: 'p', children: [{ t: 'bold', children: [{ t: 'underline', children }] }] },
    ]
    const saved = astToMd(underlined([{ t: 'text', text: `*See*  ${url}, ` }, next]))
    expect(normalize(parseMd(saved))).toEqual(
      normalize(
        underlined([
          { t: 'text', text: '*See*  ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ', ' },
          next,
        ]),
      ),
    )
    expect(roundTrip(saved)).toBe(saved)
  })

  it.each([
    ['https://a.io/items?filter[status]=open', 'https://a.io/items?filter[status]=open'],
    ['https://a.io/Plan_(2026)/items?q=*', 'https://a.io/Plan_%282026%29/items?q=*'],
  ])('saves %s typed without a trailing space without adding backslashes', (text, href) => {
    const typed = astToMd([{ t: 'p', children: [{ t: 'text', text }] }])
    expect(parseMd(roundTrip(typed))).toEqual([
      { t: 'p', children: [{ t: 'link', href, children: [{ t: 'text', text }] }] },
    ])
  })

  it('keeps a URL-looking label owned by its own link', () => {
    expect(roundTrip('[https://a.io](https://b.io)')).toBe('[https://a.io](https://b.io)')
    const ast: MdBlock[] = [
      {
        t: 'p',
        children: [
          {
            t: 'link',
            href: 'https://b.io',
            children: [{ t: 'text', text: 'see https://a.io now' }],
          },
        ],
      },
    ]
    expect(normalize(parseMd(astToMd(ast)))).toEqual(normalize(ast))
  })

  it('percent-encodes href delimiters instead of escaping them', () => {
    expect(roundTrip('[a](http://x/(y))')).toBe('[a](http://x/%28y%29)')
    expect(
      astToMd([
        {
          t: 'p',
          children: [{ t: 'link', href: 'http://x/a b', children: [{ t: 'text', text: 'a' }] }],
        },
      ]),
    ).toBe('[a](http://x/a%20b)')
  })

  it('picks code delimiters and fences longer than any interior run', () => {
    expect(roundTrip('``a`b``')).toBe('``a`b``')
    expect(astToMd([{ t: 'p', children: [{ t: 'code', text: '`' }] }])).toBe('`` ` ``')
    expect(astToMd([{ t: 'p', children: [{ t: 'code', text: ' x ' }] }])).toBe('`  x  `')
    expect(astToMd([{ t: 'codeblock', text: 'a\n```\nb' }])).toBe('````\na\n```\nb\n````')
    expect(roundTrip('````\na\n```\nb\n````')).toBe('````\na\n```\nb\n````')
  })

  it('closes unterminated fences and collapses extra blank lines', () => {
    expect(roundTrip('```\nabc')).toBe('```\nabc\n```')
    expect(roundTrip('a\n\n\n\nb')).toBe('a\n\nb')
  })

  it('lets marks span hard breaks inside a paragraph', () => {
    expect(roundTrip('**a\nb**')).toBe('**a\nb**')
  })

  it('keeps abutting mark boundaries parseable', () => {
    expect(roundTrip('**a***b*')).toBe('**a***b*')
    expect(roundTrip('*a***b**')).toBe('*a***b**')
    expect(roundTrip('***a***')).toBe('***a***')
    // overlapping flat spans (bold over a+b, italic over b+c) close and
    // reopen at each boundary instead of emitting ambiguous delimiter runs
    const spans: MdBlock[] = [
      {
        t: 'p',
        children: [
          {
            t: 'bold',
            children: [
              { t: 'text', text: 'a' },
              { t: 'italic', children: [{ t: 'text', text: 'b' }] },
            ],
          },
          { t: 'italic', children: [{ t: 'text', text: 'c' }] },
        ],
      },
    ]
    const md = astToMd(spans)
    expect(normalize(parseMd(md))).toEqual(normalize(spans))
  })

  it('expels whitespace hugging mark delimiters', () => {
    const ast: MdBlock[] = [
      { t: 'p', children: [{ t: 'bold', children: [{ t: 'text', text: ' a ' }] }] },
    ]
    expect(astToMd(ast)).toBe(' **a** ')
    expect(normalize(parseMd(astToMd(ast)))).toEqual(normalize(ast))
  })

  it('quotes keep interior blank lines; paragraphs cannot', () => {
    expect(roundTrip('> a\n>\n> b')).toBe('> a\n>\n> b')
    const ast: MdBlock[] = [
      {
        t: 'p',
        children: [{ t: 'text', text: 'a' }, { t: 'br' }, { t: 'br' }, { t: 'text', text: 'b' }],
      },
    ]
    expect(astToMd(ast)).toBe('a\nb')
  })

  it('drops what the dialect cannot represent, consistently', () => {
    // hard break in a heading → space; empty paragraph → nothing
    expect(
      astToMd([
        {
          t: 'h',
          level: 2,
          children: [{ t: 'text', text: 'a' }, { t: 'br' }, { t: 'text', text: 'b' }],
        },
      ]),
    ).toBe('## a b')
    expect(
      astToMd([
        { t: 'p', children: [] },
        { t: 'p', children: [{ t: 'text', text: 'x' }] },
      ]),
    ).toBe('x')
  })
})

/* ---- properties ----------------------------------------------------------- */

describe('round-trip properties', () => {
  it('ast → md → ast preserves canonical content', () => {
    fc.assert(
      fc.property(docArb, (blocks) => {
        expect(normalize(parseMd(astToMd(blocks)))).toEqual(normalize(blocks))
      }),
      { numRuns: RUNS },
    )
  })

  it('serializing is idempotent from any string', () => {
    fc.assert(
      fc.property(hostileString, (s) => {
        const s1 = astToMd(parseMd(s))
        expect(astToMd(parseMd(s1))).toBe(s1)
      }),
      { numRuns: RUNS },
    )
  })

  it('canonical form is a fixpoint over generated ASTs too', () => {
    fc.assert(
      fc.property(docArb, (blocks) => {
        const s1 = astToMd(blocks)
        expect(astToMd(parseMd(s1))).toBe(s1)
      }),
      { numRuns: RUNS },
    )
  })
})
