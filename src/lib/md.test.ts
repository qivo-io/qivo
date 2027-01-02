import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { grouped, TEXT_MAX } from '../../convex/lib/limits'
import {
  MAX_PARSE,
  type MdList,
  MENTION_DEST,
  parseInline,
  parseMd,
  parseMdWithChecks,
  readableText,
  Scan,
  sanitizeHref,
} from './md'
import { UUID } from './md.arb'
import { astToMd } from './mdSerialize'

describe('the parse limit', () => {
  it('equals the server text cap, so every saved text stays editable', () => {
    expect(MAX_PARSE).toBe(TEXT_MAX)
    expect(grouped(TEXT_MAX)).toBe(TEXT_MAX.toLocaleString('en-US'))
  })
})

describe('parseInline', () => {
  it('leaves plain text alone', () => {
    expect(parseInline('hello world')).toEqual([{ t: 'text', text: 'hello world' }])
  })

  it('parses the paired marks', () => {
    expect(parseInline('**b**')).toEqual([{ t: 'bold', children: [{ t: 'text', text: 'b' }] }])
    expect(parseInline('*i*')).toEqual([{ t: 'italic', children: [{ t: 'text', text: 'i' }] }])
    expect(parseInline('~~s~~')).toEqual([{ t: 'strike', children: [{ t: 'text', text: 's' }] }])
  })

  it('nests marks', () => {
    expect(parseInline('**a *b* c**')).toEqual([
      {
        t: 'bold',
        children: [
          { t: 'text', text: 'a ' },
          { t: 'italic', children: [{ t: 'text', text: 'b' }] },
          { t: 'text', text: ' c' },
        ],
      },
    ])
  })

  it('does not treat underscores or spaced asterisks as emphasis', () => {
    expect(parseInline('snake_case_name')).toEqual([{ t: 'text', text: 'snake_case_name' }])
    expect(parseInline('a * b * c')).toEqual([{ t: 'text', text: 'a * b * c' }])
  })

  it('keeps an unclosed marker literal', () => {
    expect(parseInline('2 ** 3 equals 8')).toEqual([{ t: 'text', text: '2 ** 3 equals 8' }])
    expect(parseInline('**dangling')).toEqual([{ t: 'text', text: '**dangling' }])
  })

  it('parses inline code without interpreting its contents', () => {
    expect(parseInline('run `npm *test*` now')).toEqual([
      { t: 'text', text: 'run ' },
      { t: 'code', text: 'npm *test*' },
      { t: 'text', text: ' now' },
    ])
  })

  it('parses links and keeps the href raw for the renderer to sanitize', () => {
    expect(parseInline('[docs](https://x.dev)')).toEqual([
      { t: 'link', href: 'https://x.dev', children: [{ t: 'text', text: 'docs' }] },
    ])
    expect(parseInline('[evil](javascript:alert(1))')[0].t).toBe('link')
  })

  it('ignores a destination inside code but keeps escaped delimiters literal', () => {
    const text = '[\\`one](a) [**``x`](other)``\\]**](https://a.io/p_(q))'
    expect(parseInline(text)).toEqual([
      { t: 'link', href: 'a', children: [{ t: 'text', text: '`one' }] },
      { t: 'text', text: ' ' },
      {
        t: 'link',
        href: 'https://a.io/p_(q)',
        children: [
          {
            t: 'bold',
            children: [
              { t: 'code', text: 'x`](other)' },
              { t: 'text', text: ']' },
            ],
          },
        ],
      },
    ])
  })

  it('keeps an unmatched backtick in a link separate from later code', () => {
    expect(parseInline('[a`b](https://a.io) and `x`')).toEqual([
      { t: 'link', href: 'https://a.io', children: [{ t: 'text', text: 'a`b' }] },
      { t: 'text', text: ' and ' },
      { t: 'code', text: 'x' },
    ])
  })

  it('parses images, including att: sources', () => {
    expect(parseInline('![shot](att:0f4b)')).toEqual([{ t: 'image', alt: 'shot', src: 'att:0f4b' }])
  })

  it('keeps backticks in image and mention names separate from later linked code', () => {
    const text = `![a\`b](att:0f4b) **@[A\`B](user:${UUID})** [\`x\`](https://a.io)`
    expect(parseInline(text)).toEqual([
      { t: 'image', alt: 'a`b', src: 'att:0f4b' },
      { t: 'text', text: ' ' },
      { t: 'bold', children: [{ t: 'mention', name: 'A`B', id: UUID }] },
      { t: 'text', text: ' ' },
      { t: 'link', href: 'https://a.io', children: [{ t: 'code', text: 'x' }] },
    ])
  })

  it('keeps the link on an image when later code contains a closing bracket', () => {
    expect(parseInline('[![it`s](att:abc)](https://z) see `a]` or b]')).toEqual([
      {
        t: 'link',
        href: 'https://z',
        children: [{ t: 'image', alt: 'it`s', src: 'att:abc' }],
      },
      { t: 'text', text: ' see ' },
      { t: 'code', text: 'a]' },
      { t: 'text', text: ' or b]' },
    ])
  })

  it('autolinks bare URLs and trims trailing punctuation', () => {
    expect(parseInline('see https://a.io/x, ok')).toEqual([
      { t: 'text', text: 'see ' },
      { t: 'link', href: 'https://a.io/x', children: [{ t: 'text', text: 'https://a.io/x' }] },
      { t: 'text', text: ', ok' },
    ])
  })

  it.each([
    'G++roup C++',
    'C++++17 and C++20',
    '++important++',
    'Use C++17 and C++20',
    'Requires C++20 and libc++ 17',
    'C++, Rust and C++ again',
    'Use C++-based tools and C++20',
    'Support C++17/C++20',
    'Migrate C++/CLI code to C++',
    'Install g++-12 and g++-13',
    'Compile C++17 with clang++',
    'Compile C++17 with clang++-16',
    'Edit C++17 in Notepad++',
    'Edit C++20 in notepad++.',
    'C++/WinRT and C++/CX',
    'libstdc++-dev and libc++-dev',
    'I like C++. C++ is great',
    "C++'s syntax vs C++'s",
    '/c++/ref and /c++20',
  ])('keeps "%s" literal regardless of a later link', (text) => {
    const url = 'https://a.io/docs'
    expect(parseInline(text)).toEqual([{ t: 'text', text }])
    for (const address of [url, `[docs](${url})`]) {
      expect(parseInline(`${text}: ${address}`)).toEqual([
        { t: 'text', text: `${text}: ` },
        { t: 'link', href: url, children: [{ t: 'text', text: address === url ? url : 'docs' }] },
      ])
    }
  })

  it('keeps plus signs around escapes, code and an explicit link', () => {
    expect(parseInline('++C\\+\\+ C\\++ `x++` [C++Builder](https://b.io/c++)++')).toEqual([
      { t: 'text', text: '++C++ C++ ' },
      { t: 'code', text: 'x++' },
      { t: 'text', text: ' ' },
      { t: 'link', href: 'https://b.io/c++', children: [{ t: 'text', text: 'C++Builder' }] },
      { t: 'text', text: '++' },
    ])
  })

  it.each([
    ['bold', '**'],
    ['italic', '*'],
    ['strike', '~~'],
  ])('keeps %s on clang++ after C++17', (t, marker) => {
    expect(parseInline(`Compile C++17 with ${marker}clang++${marker}`)).toEqual([
      { t: 'text', text: 'Compile C++17 with ' },
      { t, children: [{ t: 'text', text: 'clang++' }] },
    ])
  })

  it.each([
    ['**', 'bold', 'Notepad++ editor'],
    ['*', 'italic', 'i++'],
    ['~~', 'strike', 'x++ loop'],
  ])('keeps a complete %s mark after a compiler version', (marker, t, text) => {
    expect(parseInline(`Use C++17 with ${marker}${text}${marker}`)).toEqual([
      { t: 'text', text: 'Use C++17 with ' },
      { t, children: [{ t: 'text', text }] },
    ])
  })

  it.each([
    ['c++20', '**', 'bold'],
    ['c++', '*', 'italic'],
    ['?q=c++20', '~~', 'strike'],
  ])('keeps %s in the address before %s formatted C++ text', (path, marker, t) => {
    const url = `https://a.io/${path}`
    expect(parseInline(`${url}${marker}C++ guide${marker}`)).toEqual([
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t, children: [{ t: 'text', text: 'C++ guide' }] },
    ])
  })

  it.each(['c++/ref', 'c++', 'c++-ref', 'c++20', 'c++dev/guide'])(
    'keeps %s in a URL separate from C++ later in the paragraph',
    (path) => {
      const url = `https://example.org/${path}`
      expect(parseInline(`C++ docs: ${url}, see also C++ notes`)).toEqual([
        { t: 'text', text: 'C++ docs: ' },
        { t: 'link', href: url, children: [{ t: 'text', text: url }] },
        { t: 'text', text: ', see also C++ notes' },
      ])
    },
  )

  it('keeps a query with its URL and formats the words immediately after it', () => {
    const url = 'https://example.org/c++?topic=api'
    expect(parseInline(`${url}**2026 plan** and C++`)).toEqual([
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t: 'bold', children: [{ t: 'text', text: '2026 plan' }] },
      { t: 'text', text: ' and C++' },
    ])
  })

  it('keeps a trailing C++ in a URL before bold text and another C++', () => {
    const url = 'https://example.org/c++'
    expect(parseInline(`${url}**new docs** for C++`)).toEqual([
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t: 'bold', children: [{ t: 'text', text: 'new docs' }] },
      { t: 'text', text: ' for C++' },
    ])
  })

  it.each([
    ['**', 'bold', 'Q&A notes'],
    ['**', 'bold', 'API/SDK summary'],
    ['~~', 'strike', '#12 and #13'],
    ['**', 'bold', '2026: Q1 plan'],
    ['*', 'italic', ', the draft'],
  ])('ends the URL before %s marks for %s text "%s"', (marker, t, text) => {
    const url = 'https://example.org/ref'
    expect(parseInline(`${url}${marker}${text}${marker}`)).toEqual([
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t, children: [{ t: 'text', text }] },
    ])
  })

  it.each([
    ['C++: ', 'https://example.org/c++/ref?lang=c++', ' and C++ notes'],
    ['(C++) ', 'https://example.org/c++/ref', ', see also C++ notes'],
    ['(', 'https://example.org/c++', ') and C++'],
    ['Docs: ', 'https://example.org/c++20', ' and C++ notes'],
    ['See ', 'https://example.org/libc++abi', ' and libc++ docs'],
    ['', 'https://example.org/c++20', ' for libc++ users'],
    ['libc++: ', 'https://example.org/c++/ref', ' for C++ users'],
    ['C++17 and libc++: ', 'https://example.org/libc++abi', ' for C++20'],
    ['C++Builder, C++17 and C++20 docs: ', 'https://example.org/c++/ref', ' for C++ examples'],
    ['', 'https://www.google.com/search?q=c++20+modules', ' for C++ notes'],
    ['', 'https://en.wikipedia.org/wiki/C++Builder', ' for C++ examples'],
    ['C++Builder: ', 'https://example.org/C++Builder', ' and C++ examples'],
    ['C++: ', 'https://example.org/libstdc++fs', ', used with g++'],
    ['', 'https://example.org/search?q=c++dev', ' and libc++ notes'],
  ])('keeps plus signs literal in "%s%s%s"', (before, url, after) => {
    expect(parseInline(before + url + after)).toEqual([
      ...(before ? [{ t: 'text', text: before }] : []),
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t: 'text', text: after },
    ])
  })

  it('never autolinks inside a link label (links cannot nest)', () => {
    expect(parseInline('[https://a.io](https://b.io)')).toEqual([
      { t: 'link', href: 'https://b.io', children: [{ t: 'text', text: 'https://a.io' }] },
    ])
    expect(parseInline('[**see https://a.io**](https://b.io)')).toEqual([
      {
        t: 'link',
        href: 'https://b.io',
        children: [{ t: 'bold', children: [{ t: 'text', text: 'see https://a.io' }] }],
      },
    ])
  })

  it('honors backslash escapes', () => {
    expect(parseInline('\\*not italic\\*')).toEqual([{ t: 'text', text: '*not italic*' }])
  })

  it('turns single newlines into breaks', () => {
    expect(parseInline('a\nb')).toEqual([
      { t: 'text', text: 'a' },
      { t: 'br' },
      { t: 'text', text: 'b' },
    ])
  })

  it('parses ***both*** as bold containing italic (the toolbar emits this)', () => {
    expect(parseInline('***both***')).toEqual([
      {
        t: 'bold',
        children: [{ t: 'italic', children: [{ t: 'text', text: 'both' }] }],
      },
    ])
  })

  it('skips escaped delimiters when looking for a closer', () => {
    expect(parseInline('**a\\***')).toEqual([{ t: 'bold', children: [{ t: 'text', text: 'a*' }] }])
    expect(parseInline('~~a\\~~~')).toEqual([
      { t: 'strike', children: [{ t: 'text', text: 'a~' }] },
    ])
  })

  it('skips code spans and links when looking for a closer', () => {
    expect(parseInline('**`a**b`**')).toEqual([
      { t: 'bold', children: [{ t: 'code', text: 'a**b' }] },
    ])
    expect(parseInline('**[x**](u)**')).toEqual([
      { t: 'bold', children: [{ t: 'link', href: 'u', children: [{ t: 'text', text: 'x**' }] }] },
    ])
  })

  it('parses double-backtick code spans holding backticks', () => {
    expect(parseInline('``a`b``')).toEqual([{ t: 'code', text: 'a`b' }])
    // one space each side is padding when the content edge collides
    expect(parseInline('`` ` ``')).toEqual([{ t: 'code', text: '`' }])
    expect(parseInline('`a\\`')).toEqual([{ t: 'code', text: 'a\\' }])
  })

  it('caps link-label recursion instead of blowing the stack', () => {
    const n = 2000
    const evil = `${'['.repeat(n)}x${'](u)'.repeat(n)}`
    expect(() => parseInline(evil)).not.toThrow()
  })
})

describe('parseMd', () => {
  it('splits paragraphs on blank lines', () => {
    const b = parseMd('one\n\ntwo')
    expect(b.map((x) => x.t)).toEqual(['p', 'p'])
  })

  it('parses headings up to level 3 only', () => {
    expect(parseMd('# a')[0]).toMatchObject({ t: 'h', level: 1 })
    expect(parseMd('### a')[0]).toMatchObject({ t: 'h', level: 3 })
    expect(parseMd('#### a')[0].t).toBe('p')
  })

  it('merges consecutive quote lines into one block', () => {
    const b = parseMd('> a\n> b')
    expect(b).toHaveLength(1)
    expect(b[0].t).toBe('quote')
  })

  it('collects list items; ordered lists keep their start number', () => {
    const ul = parseMd('- a\n- b')
    expect(ul).toEqual([
      {
        t: 'ul',
        items: [
          { children: [{ t: 'text', text: 'a' }], nested: [] },
          { children: [{ t: 'text', text: 'b' }], nested: [] },
        ],
      },
    ])
    const ol = parseMd('3. a\n4. b')
    expect(ol[0]).toMatchObject({ t: 'ol', start: 3 })
  })

  it('keeps adjacent nested lists starting at 1 distinct after saving', () => {
    const item = (text: string, nested: MdList[] = []) => ({
      children: [{ t: 'text' as const, text }],
      nested,
    })
    const checks: MdList = { t: 'checklist', items: [{ ...item('Review'), checked: true }] }
    const steps: MdList[] = [
      { t: 'ol', start: 1, items: [item('Keep')] },
      { t: 'ol', start: 1, items: [item('Step', [checks])] },
      { t: 'ol', start: 1, items: [item('Again'), item('Next')] },
    ]
    const draft: MdList[] = [{ t: 'ul', items: [item('Parent', steps)] }]
    expect(parseMd(astToMd(draft))).toEqual(draft)
    expect(astToMd(parseMd('- Parent\n  1. Keep\n  1. Step'))).toBe(
      '- Parent\n  1. Keep\n  2. Step',
    )
  })

  it('keeps a bullet a bullet but a lone *italic* line a paragraph', () => {
    expect(parseMd('* item')[0].t).toBe('ul')
    expect(parseMd('*item*')[0].t).toBe('p')
  })

  it('parses code fences verbatim, and survives an unterminated fence', () => {
    const b = parseMd('```\n**raw**\n```')
    expect(b).toEqual([{ t: 'codeblock', text: '**raw**' }])
    expect(parseMd('```\nabc')).toEqual([{ t: 'codeblock', text: 'abc' }])
  })

  it('longer fences can hold shorter fence lines', () => {
    expect(parseMd('````\na\n```\nb\n````')).toEqual([{ t: 'codeblock', text: 'a\n```\nb' }])
  })

  it('reads aligned tables, pads missing cells and keeps surplus text', () => {
    const md = 'a | b | c\n:- | :-: | -:\n| **d\\|e** | `f\\|g` |\nh | i | j | k'
    expect(parseMd(md)).toEqual([
      {
        t: 'table',
        align: ['left', 'center', 'right'],
        rows: [
          [[{ t: 'text', text: 'a' }], [{ t: 'text', text: 'b' }], [{ t: 'text', text: 'c' }]],
          [
            [{ t: 'bold', children: [{ t: 'text', text: 'd|e' }] }],
            [{ t: 'code', text: 'f|g' }],
            [],
          ],
        ],
      },
      { t: 'p', children: [{ t: 'text', text: 'h | i | j | k' }] },
    ])
    expect(parseMd('a | b\n| --- |')).toEqual([
      {
        t: 'p',
        children: [{ t: 'text', text: 'a | b' }, { t: 'br' }, { t: 'text', text: '| --- |' }],
      },
    ])
  })

  it('accepts a short row with no trailing pipe and stops at another block', () => {
    expect(parseMd('a | b\n---|---\nshort\n---')).toEqual([
      {
        t: 'table',
        align: [null, null],
        rows: [
          [[{ t: 'text', text: 'a' }], [{ t: 'text', text: 'b' }]],
          [[{ t: 'text', text: 'short' }], []],
        ],
      },
      { t: 'hr' },
    ])
  })

  it('keeps fenced examples inside details and reads same-line and multiline tags', () => {
    const md =
      '<details>\n<summary>**notes**</summary>\n```c++\n</details>\n```js\n```\n---\n<details><summary>more</summary>body</details>\n</details>'
    expect(parseMd(md)).toEqual([
      {
        t: 'details',
        summary: [{ t: 'bold', children: [{ t: 'text', text: 'notes' }] }],
        blocks: [
          { t: 'codeblock', language: 'c++', text: '</details>\n```js' },
          { t: 'hr' },
          {
            t: 'details',
            summary: [{ t: 'text', text: 'more' }],
            blocks: [{ t: 'p', children: [{ t: 'text', text: 'body' }] }],
          },
        ],
      },
    ])
    expect(readableText('<details><summary>unfinished</summary>\nbody')).toBe(
      '<details><summary>unfinished</summary>\nbody',
    )
  })

  it('keeps an unmatched section on its original line without creating a checkbox', () => {
    const md = '<details><summary>Release</summary>- [x] example'
    const { blocks, offsets } = parseMdWithChecks(md)
    expect(blocks).toEqual([{ t: 'p', children: [{ t: 'text', text: md }] }])
    expect(offsets.size).toBe(0)
  })

  it('ignores a closing tag inside inline code in a section title', () => {
    expect(parseMd('<details><summary>`</summary>`</summary>\nexample\n</details>')).toEqual([
      {
        t: 'details',
        summary: [{ t: 'code', text: '</summary>' }],
        blocks: [{ t: 'p', children: [{ t: 'text', text: 'example' }] }],
      },
    ])
  })

  it('targets the original checkboxes in display order, skipping code and literal markers', () => {
    const md =
      '🍇\r\n- [x] first\r\n  3. sub\r\n    * [ ] next\r\n- \\[x] literal\r\n<details><summary>more</summary>\r\n```md\r\n- [ ] example\r\n```\r\n- [X] last\r\n</details>'
    expect([...parseMdWithChecks(md).offsets.values()]).toEqual([
      md.indexOf('x] first'),
      md.indexOf(' ] next'),
      md.indexOf('X] last'),
    ])
    expect(parseMdWithChecks(md + 'a'.repeat(MAX_PARSE)).offsets.size).toBe(0)
  })

  it('searches nested content without the tags, check marks or list numbers', () => {
    const md =
      '<details><summary>notes</summary>\n- [x] item\n  3. steps\n\n| a | b |\n| - | - |\n| c | d |\n</details>'
    expect(readableText(md).trim().split(/\s+/)).toEqual([
      'notes',
      'item',
      'steps',
      'a',
      'b',
      'c',
      'd',
    ])
    expect(readableText('- [x] done\n  2. after')).toBe('done\nafter')
  })

  it('keeps text visible at excessive depths', () => {
    const deep = `${'<details><summary>x</summary>\n'.repeat(350)}middle\n${'</details>\n'.repeat(350)}`
    const text = readableText(deep)
    expect(text).toContain('middle')
    expect(text).toContain('<details>')
    expect(text.match(/x/g)).toHaveLength(350)
    expect(parseMd(deep)[0].t).toBe('details')
  })

  it('bounds padding of sparse rows while keeping the remaining text', () => {
    const sparse = `${'h|'.repeat(500)}\n${'-|'.repeat(500)}\n${'x|\n'.repeat(400)}`
    const blocks = parseMd(sparse)
    expect(blocks[0].t).toBe('table')
    const cells = blocks.flatMap((b) => (b.t === 'table' ? b.rows.flat() : []))
    expect(cells.length).toBeLessThanOrEqual(MAX_PARSE)
    expect(blocks.at(-1)?.t).toBe('p')
    const tail = blocks.at(-1)
    expect(tail?.t === 'p' && tail.children.at(-1)).toEqual({ t: 'text', text: 'x|' })
  })

  it('falls back to plain paragraphs for pathologically long input', () => {
    const start = Date.now()
    const blocks = parseMd('*'.repeat(100_000))
    expect(Date.now() - start).toBeLessThan(500)
    expect(blocks).toEqual([{ t: 'p', children: [{ t: 'text', text: '*'.repeat(100_000) }] }])
  })
})

/* The scans ahead the parser made before its tables (convex/lib/md.ts
   Scan), one index at a time, kept as the definition the tables must meet. */
const ESCAPABLE = '\\`*_~+[]()!#<>-.@'

function naiveImageOrMention(src: string, at: number) {
  if ((src[at] !== '!' && src[at] !== '@') || src[at + 1] !== '[') return null
  const m = naiveLink(src, at + 1, true)
  if (m && src[at] === '@' && (!MENTION_DEST.test(m.dest) || /[\][]/.test(m.label))) return null
  return m
}

function naiveLink(src: string, at: number, literal = false): ReturnType<Scan['link']> {
  let j = at + 1
  let depth = 1
  while (j < src.length) {
    const c = src[j]
    if (c === '\\') {
      j += 2
      continue
    }
    if (c === '\n') break
    const atom = !literal && naiveImageOrMention(src, j)
    if (atom) {
      j = atom.end
      continue
    }
    if (c === '`' && !literal) {
      const [, end] = naiveCode(src, j)
      if (end && !src.slice(j, end).includes('\n')) {
        j = end
        continue
      }
    }
    if (c === '[') depth++
    else if (c === ']') {
      depth--
      if (depth === 0) break
    }
    j++
  }
  if (depth !== 0 && !literal) return naiveLink(src, at, true)
  if (depth !== 0 || src[j + 1] !== '(') return null
  let k = j + 2
  let pdepth = 1
  while (k < src.length) {
    const c = src[k]
    if (c === '\\') {
      k += 2
      continue
    }
    if (c === '\n') return null
    if (c === '(') pdepth++
    else if (c === ')') {
      pdepth--
      if (pdepth === 0) break
    }
    k++
  }
  if (pdepth !== 0) return null
  return { label: src.slice(at + 1, j), dest: src.slice(j + 2, k).trim(), end: k + 1 }
}

function naiveCode(src: string, at: number): [string | null, number] {
  let n = 1
  while (src[at + n] === '`') n++
  let j = at + n
  while (j < src.length) {
    if (src[j] !== '`') {
      j++
      continue
    }
    let m = 1
    while (src[j + m] === '`') m++
    if (m === n) {
      let content = src.slice(at + n, j)
      if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim())
        content = content.slice(1, -1)
      return [content, j + m]
    }
    j += m
  }
  return [null, 0]
}

function naiveClose(src: string, from: number, marker: string): number {
  let i = from
  while (i < src.length) {
    const c = src[i]
    if (c === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
      i += 2
      continue
    }
    if (c === '`') {
      const [content, end] = naiveCode(src, i)
      if (content !== null) {
        i = end
        continue
      }
      while (src[i] === '`') i++
      continue
    }
    const m = c === '[' ? naiveLink(src, i) : naiveImageOrMention(src, i)
    if (m) {
      i = m.end
      continue
    }
    if (src.startsWith(marker, i)) return i
    i++
  }
  return -1
}

/* Whether the character at `p` follows an odd run of backslashes. */
const escapedAt = (src: string, p: number) => {
  let run = 0
  while (p - run - 1 >= 0 && src[p - run - 1] === '\\') run++
  return run % 2 === 1
}

describe('the parser tables', () => {
  // Brackets, parentheses, backtick runs, marks, escapes and line breaks,
  // including escaped line breaks inside a label and code spans entered
  // mid-run.
  const PIECES = [
    '[',
    ']',
    '(',
    ')',
    '![',
    '@[',
    '![a`b](i)',
    `@[A\`B](user:${UUID})`,
    '`',
    '``',
    '```',
    '\\',
    '\\\n',
    '*',
    '**',
    '***',
    '~~',
    '++',
    ' ',
    '\n',
    'a',
    '](u)',
  ]
  const text = fc.oneof(
    fc.string({ unit: fc.constantFrom(...'[]()!@`*~+\\\n a'), maxLength: 48 }),
    fc.array(fc.constantFrom(...PIECES), { maxLength: 24 }).map((parts) => parts.join('')),
  )

  it('answer as a scan ahead from each index does', async () => {
    await fc.assert(
      fc.property(text, (src) => {
        const forward = new Scan(src)
        const backward = new Scan(src)
        const indexes = Array.from({ length: src.length + 1 }, (_, i) => i)
        for (const at of indexes) {
          // a parse asks for a link only at an unescaped bracket
          if (src[at] === '[' && !escapedAt(src, at))
            expect(forward.link(at), `link at ${at}`).toEqual(naiveLink(src, at))
          if (src[at] === '`') expect(forward.code(at), `code at ${at}`).toEqual(naiveCode(src, at))
        }
        // a parse asks for a closer just after a mark, never inside a run of
        // backslashes; both orders exercise the memo of passed indexes
        for (const marker of ['***', '**', '~~', '*']) {
          for (const scan of [forward, backward]) {
            const order = scan === forward ? indexes : [...indexes].reverse()
            for (const from of order) {
              if (from > 0 && src[from - 1] === '\\') continue
              expect(scan.close(from, marker), `${marker} from ${from}`).toBe(
                naiveClose(src, from, marker),
              )
            }
          }
        }
      }),
      {
        numRuns: 3000,
        examples: [
          ['[![](](x))'],
          ['[![a[b]\\]c](https://i.io/p_(q)\\)x]y)](z)'],
          ['[@[`x](bad)`](inner)](outer)'],
          [`[@[[x]\`a](user:${UUID})\`](inner)](outer)`],
        ],
      },
    )
  })
})

describe('sanitizeHref', () => {
  it('allows http(s) and mailto only', () => {
    expect(sanitizeHref('https://a.io')).toBe('https://a.io')
    expect(sanitizeHref('http://a.io')).toBe('http://a.io')
    expect(sanitizeHref('mailto:a@b.c')).toBe('mailto:a@b.c')
    expect(sanitizeHref('javascript:alert(1)')).toBeNull()
    expect(sanitizeHref('data:text/html,x')).toBeNull()
    expect(sanitizeHref('/relative')).toBeNull()
  })
})

/* The toggleWrap/toggleLinePrefix/setHeading/toggleCodeBlock/insertLink
   suites left with the textarea editor's text transforms. */
