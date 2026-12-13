import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { grouped, TEXT_MAX } from '../../convex/lib/limits'
import {
  MAX_PARSE,
  type MdList,
  parseInline,
  parseMd,
  parseMdWithChecks,
  readableText,
  Scan,
  sanitizeHref,
} from './md'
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
    expect(parseInline('++u++')).toEqual([{ t: 'underline', children: [{ t: 'text', text: 'u' }] }])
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

  it('parses images, including att: sources', () => {
    expect(parseInline('![shot](att:0f4b)')).toEqual([{ t: 'image', alt: 'shot', src: 'att:0f4b' }])
  })

  it('autolinks bare URLs and trims trailing punctuation', () => {
    expect(parseInline('see https://a.io/x, ok')).toEqual([
      { t: 'text', text: 'see ' },
      { t: 'link', href: 'https://a.io/x', children: [{ t: 'text', text: 'https://a.io/x' }] },
      { t: 'text', text: ', ok' },
    ])
  })

  it.each([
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
  ])('keeps the names in "%s" literal regardless of a later link', (text) => {
    const url = 'https://a.io/docs'
    expect(parseInline(text)).toEqual([{ t: 'text', text }])
    for (const address of [url, `[docs](${url})`]) {
      expect(parseInline(`${text}: ${address}`)).toEqual([
        { t: 'text', text: `${text}: ` },
        { t: 'link', href: url, children: [{ t: 'text', text: address === url ? url : 'docs' }] },
      ])
    }
  })

  it.each([
    'Use C++17 and C++20',
    'Use C++17, C++20 and C++23',
    'Compile C++17 with clang++-16',
    'Edit C++17 in Notepad++',
    'Edit C++17 in Windows Notepad',
    'Use C++20 with option C',
    'Compile g++-12 using clang',
    'Use libc++abi and libc',
    'Use Notepad++ for C++17',
  ])('keeps the whole phrase "%s" underlined', (text) => {
    expect(parseInline(`++${text}++`)).toEqual([
      { t: 'underline', children: [{ t: 'text', text }] },
    ])
  })

  it('closes after the last name before a separate underline', () => {
    expect(parseInline('++Use C++17 and C++20 in Notepad++ then ++save++')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Use C++17 and C++20 in Notepad' }] },
      { t: 'text', text: ' then ' },
      { t: 'underline', children: [{ t: 'text', text: 'save' }] },
    ])
  })

  it('ends an underlined version list before a later version in prose', () => {
    expect(parseInline('++Use C++17 and C++20++. See C++23.')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Use C++17 and C++20' }] },
      { t: 'text', text: '. See C++23.' },
    ])
  })

  it('keeps the italic version inside the underline and the italic reference outside', () => {
    expect(parseInline('++Use *C++17*, then test++*1*. See C++23.')).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Use ' },
          { t: 'italic', children: [{ t: 'text', text: 'C++17' }] },
          { t: 'text', text: ', then test' },
        ],
      },
      { t: 'italic', children: [{ t: 'text', text: '1' }] },
      { t: 'text', text: '. See C++23.' },
    ])
  })

  it('keeps C++Builder underlined with the version before a linked reference', () => {
    expect(parseInline('++Use C++17 with C++Builder++[1](https://r.io). See C++23.')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Use C++17 with C++Builder' }] },
      { t: 'link', href: 'https://r.io', children: [{ t: 'text', text: '1' }] },
      { t: 'text', text: '. See C++23.' },
    ])
  })

  it('keeps /c++ and both names underlined before a reference and a separate note', () => {
    const url = 'https://a.io/c++'
    const source = `++See ${url} for C++17 with C++CLI++**1**. (++Important++) See C++23.`
    expect(parseInline(source)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ' for C++17 with C++CLI' },
        ],
      },
      { t: 'bold', children: [{ t: 'text', text: '1' }] },
      { t: 'text', text: '. (' },
      { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      { t: 'text', text: ') See C++23.' },
    ])
  })

  it('keeps a formatted version between /c++ and C++Builder inside the underline', () => {
    const url = 'https://a.io/c++'
    const source = `++See ${url} for *C++17* with C++Builder++[1](https://r.io). See C++23.`
    expect(parseInline(source)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ' for ' },
          { t: 'italic', children: [{ t: 'text', text: 'C++17' }] },
          { t: 'text', text: ' with C++Builder' },
        ],
      },
      { t: 'link', href: 'https://r.io', children: [{ t: 'text', text: '1' }] },
      { t: 'text', text: '. See C++23.' },
    ])
  })

  it('keeps the full address and version underlined before a linked reference', () => {
    const first = 'https://a.io'
    const last = 'https://b.io/c++'
    const source = `++See ${first} and ${last} for C++17++[1](https://r.io). See C++23.`
    expect(parseInline(source)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: first, children: [{ t: 'text', text: first }] },
          { t: 'text', text: ' and ' },
          { t: 'link', href: last, children: [{ t: 'text', text: last }] },
          { t: 'text', text: ' for C++17' },
        ],
      },
      { t: 'link', href: 'https://r.io', children: [{ t: 'text', text: '1' }] },
      { t: 'text', text: '. See C++23.' },
    ])
  })

  it('keeps a version list after /c++ separate from a reference and an underlined note', () => {
    const url = 'https://a.io/c++'
    const source = `++See ${url} for C++17 and C++20++**1**, see also [++Important++]`
    expect(parseInline(source)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ' for C++17 and C++20' },
        ],
      },
      { t: 'bold', children: [{ t: 'text', text: '1' }] },
      { t: 'text', text: ', see also [' },
      { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      { t: 'text', text: ']' },
    ])
  })

  it.each([
    [
      '[1](https://a.io)',
      { t: 'link', href: 'https://a.io', children: [{ t: 'text', text: '1' }] },
      '. (',
      ') See C++23.',
    ],
    ['*1*', { t: 'italic', children: [{ t: 'text', text: '1' }] }, '. “', '”'],
    ['~~1~~', { t: 'strike', children: [{ t: 'text', text: '1' }] }, ' (', ')'],
  ] as const)('leaves %s between the underlined version and note', (reference, node, gap, tail) => {
    expect(parseInline(`++C++17++${reference}${gap}++Important++${tail}`)).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'C++17' }] },
      node,
      { t: 'text', text: gap },
      { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      { t: 'text', text: tail },
    ])
  })

  it.each([
    [
      '[1](https://a.io)',
      { t: 'link', href: 'https://a.io', children: [{ t: 'text', text: '1' }] },
      'C++23',
    ],
    ['**1**', { t: 'bold', children: [{ t: 'text', text: '1' }] }, 'clang++-16'],
    ['*1*', { t: 'italic', children: [{ t: 'text', text: '1' }] }, 'libc++abi'],
    ['~~1~~', { t: 'strike', children: [{ t: 'text', text: '1' }] }, 'C++'],
  ] as const)('ends an underlined version before the reference %s', (reference, node, name) => {
    const source = `++C++17++${reference}. See ${name}`
    const version = { t: 'underline', children: [{ t: 'text', text: 'C++17' }] }
    expect(parseInline(`${source}.`)).toEqual([
      version,
      node,
      { t: 'text', text: `. See ${name}.` },
    ])
    expect(parseInline(`${source}. ++Now++`)).toEqual([
      version,
      node,
      { t: 'text', text: `. See ${name}. ` },
      { t: 'underline', children: [{ t: 'text', text: 'Now' }] },
    ])
    expect(parseInline(`${source} (++**Now**++)`)).toEqual([
      version,
      node,
      { t: 'text', text: `. See ${name} (` },
      { t: 'underline', children: [{ t: 'bold', children: [{ t: 'text', text: 'Now' }] }] },
      { t: 'text', text: ')' },
    ])
  })

  it('keeps a second underline that closes after a formatted note and a version', () => {
    expect(parseInline('++C++17++**note** for C++20++')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'C' }] },
      { t: 'text', text: '17' },
      {
        t: 'underline',
        children: [
          { t: 'bold', children: [{ t: 'text', text: 'note' }] },
          { t: 'text', text: ' for C++20' },
        ],
      },
    ])
  })

  it('keeps an underlined reference before another formatted underline in parentheses', () => {
    expect(parseInline('++C++17++**1**++(++**now**++)')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'C' }] },
      { t: 'text', text: '17' },
      { t: 'underline', children: [{ t: 'bold', children: [{ t: 'text', text: '1' }] }] },
      { t: 'text', text: '(' },
      { t: 'underline', children: [{ t: 'bold', children: [{ t: 'text', text: 'now' }] }] },
      { t: 'text', text: ')' },
    ])
  })

  it.each([
    ['Use C++17 and C++20', '. See C++ for details.'],
    ['Use C++17', ', see also clang++.'],
    ['Use g++-12 and clang++-16', ', see libc++ for details.'],
    ['Use C++20', '. Edit in Notepad++.'],
  ])('ends the underline after "%s" before plain text "%s"', (phrase, tail) => {
    expect(parseInline(`++${phrase}++${tail}`)).toEqual([
      { t: 'underline', children: [{ t: 'text', text: phrase }] },
      { t: 'text', text: tail },
    ])
  })

  it.each(['! (', '. See also ('])(
    'leaves "%s" plain between a version list and a parenthetical underline',
    (gap) => {
      expect(parseInline(`++Use C++17 and C++20++${gap}++**required**++)`)).toEqual([
        { t: 'underline', children: [{ t: 'text', text: 'Use C++17 and C++20' }] },
        { t: 'text', text: gap },
        {
          t: 'underline',
          children: [{ t: 'bold', children: [{ t: 'text', text: 'required' }] }],
        },
        { t: 'text', text: ')' },
      ])
    },
  )

  it('keeps a formatted version inside an underline before another compiler version', () => {
    expect(parseInline('++Use **C++17** for now++, then try g++-12 (++optional++)')).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Use ' },
          { t: 'bold', children: [{ t: 'text', text: 'C++17' }] },
          { t: 'text', text: ' for now' },
        ],
      },
      { t: 'text', text: ', then try g++-12 (' },
      { t: 'underline', children: [{ t: 'text', text: 'optional' }] },
      { t: 'text', text: ')' },
    ])
  })

  it.each([
    ['C++17 (', '**', 'bold', ')'],
    ['C++17 and C++20 (', '*', 'italic', ') and C++23'],
    ['g++-12,', '~~', 'strike', ''],
  ])('leaves "%s" between an underline and a separate %s mark', (between, marker, t, after) => {
    const source = `++Group C++ uses ${between}++${marker}required${marker}++${after}`
    expect(parseInline(source)).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Group C' }] },
      { t: 'text', text: ` uses ${between}` },
      {
        t: 'underline',
        children: [{ t, children: [{ t: 'text', text: 'required' }] }],
      },
      ...(after ? [{ t: 'text', text: after }] : []),
    ])
  })

  it.each([
    ['/', 'C++20'],
    [',', 'C++20 draft'],
    [':', 'g++-12'],
    [';', 'libstdc++fs'],
    ['/', 'Notepad++'],
  ])('leaves %s plain between underlined C++17 and %s', (separator, second) => {
    expect(parseInline(`++C++17++${separator}++${second}++`)).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'C++17' }] },
      { t: 'text', text: separator },
      { t: 'underline', children: [{ t: 'text', text: second }] },
    ])
  })

  it('keeps an earlier link from extending the underline into a second one around code', () => {
    const url = 'https://a.io/c++20'
    expect(parseInline(`++Read ${url} for Group C++ uses C++17 (++\`x++\`++)`)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Read ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ' for Group C' },
        ],
      },
      { t: 'text', text: ' uses C++17 (' },
      { t: 'underline', children: [{ t: 'code', text: 'x++' }] },
      { t: 'text', text: ')' },
    ])
  })

  it('keeps the last C++ link intact when an underline ends on a later group name', () => {
    const first = 'https://a.io'
    const url = 'https://b.io/c++'
    expect(parseInline(`++See ${first} and ${url} for Group C++ uses C++17 (++apply++)`)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: first, children: [{ t: 'text', text: first }] },
          { t: 'text', text: ' and ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ' for Group C' },
        ],
      },
      { t: 'text', text: ' uses C++17 (' },
      { t: 'underline', children: [{ t: 'text', text: 'apply' }] },
      { t: 'text', text: ')' },
    ])
  })

  it.each([
    ['Group C', 'https://a.io and '],
    ['Section C', ''],
    ['Appendix C', ''],
  ])('keeps /c++ in the address when the underline ends on %s', (label, before) => {
    const url = 'https://b.io/c++'
    const source = `++See ${before}${url} for ${label}++`
    const phrase = {
      t: 'underline',
      children: [
        { t: 'text', text: 'See ' },
        ...(before
          ? [
              { t: 'link', href: 'https://a.io', children: [{ t: 'text', text: 'https://a.io' }] },
              { t: 'text', text: ' and ' },
            ]
          : []),
        { t: 'link', href: url, children: [{ t: 'text', text: url }] },
        { t: 'text', text: ` for ${label}` },
      ],
    }
    expect(parseInline(source)).toEqual([phrase])
    expect(parseInline(`${source} (++Important++)`)).toEqual([
      phrase,
      { t: 'text', text: ' (' },
      { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      { t: 'text', text: ')' },
    ])
  })

  it.each(['for C++', 'to learn C++', 'in C++', 'for Visual C++'])(
    'ends the underline on /c before "%s" with or without a note',
    (words) => {
      const url = 'https://a.io/c'
      const source = `++See ${url}++ ${words}.`
      const phrase = {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
        ],
      }
      expect(parseInline(source)).toEqual([phrase, { t: 'text', text: ` ${words}.` }])
      expect(parseInline(`${source} ++Important++`)).toEqual([
        phrase,
        { t: 'text', text: ` ${words}. ` },
        { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      ])
    },
  )

  it.each(['C++', 'clang++', 'libc++'])(
    'keeps the link ending in /c and a literal %s before a separate underline',
    (name) => {
      const url = 'https://a.io/c'
      expect(parseInline(`++See ${url}++ and ${name}. ++Important++`)).toEqual([
        {
          t: 'underline',
          children: [
            { t: 'text', text: 'See ' },
            { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          ],
        },
        { t: 'text', text: ` and ${name}. ` },
        { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      ])
    },
  )

  it('keeps three adjacent versions underlined separately', () => {
    expect(parseInline('++C++17++/++C++20++/++C++23++')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'C++17' }] },
      { t: 'text', text: '/' },
      { t: 'underline', children: [{ t: 'text', text: 'C++20' }] },
      { t: 'text', text: '/' },
      { t: 'underline', children: [{ t: 'text', text: 'C++23' }] },
    ])
  })

  it('ends an underline before versions that have no later closer', () => {
    expect(parseInline('++Group C++ uses C++17 and C++20')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Group C' }] },
      { t: 'text', text: ' uses C++17 and C++20' },
    ])
  })

  it.each([
    ['**', 'bold', 'C++17', 'C++20'],
    ['*', 'italic', 'i++ loop', 'C++20 and C++23'],
    ['~~', 'strike', 'g++-12', 'g++-13'],
    ['**', 'bold', 'C++17', 'libc++abi'],
  ])('keeps %s for %s on "%s" before "%s" inside an underline', (marker, t, a, b) => {
    expect(parseInline(`++Use ${marker}${a}${marker} and ${b}++`)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Use ' },
          { t, children: [{ t: 'text', text: a }] },
          { t: 'text', text: ` and ${b}` },
        ],
      },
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
    ['Notepad++', 'bold', '**', '', ''],
    ['i++ loop', 'bold', '**', 'Run ', ' now'],
    ['x++', 'strike', '~~', 'a ', ' b'],
  ])('keeps "%s" in %s inside an underline', (text, t, marker, before, after) => {
    expect(parseInline(`++${before}${marker}${text}${marker}${after}++`)).toEqual([
      {
        t: 'underline',
        children: [
          ...(before ? [{ t: 'text', text: before }] : []),
          { t, children: [{ t: 'text', text }] },
          ...(after ? [{ t: 'text', text: after }] : []),
        ],
      },
    ])
  })

  it('keeps plus signs in two neighboring marks inside one underline', () => {
    expect(parseInline('++Run **i++ loop** and ~~x++~~ now++')).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Run ' },
          { t: 'bold', children: [{ t: 'text', text: 'i++ loop' }] },
          { t: 'text', text: ' and ' },
          { t: 'strike', children: [{ t: 'text', text: 'x++' }] },
          { t: 'text', text: ' now' },
        ],
      },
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
    ['(', ')'],
    ['(', ') and C++20'],
    ['(', ' for this build) and C++20'],
    ['[', '] and C++20'],
    ['“', '” and C++20'],
  ])('underlines only required in "Use C++17 %s++required++%s"', (before, after) => {
    expect(parseInline(`Use C++17 ${before}++required++${after}`)).toEqual([
      { t: 'text', text: `Use C++17 ${before}` },
      { t: 'underline', children: [{ t: 'text', text: 'required' }] },
      { t: 'text', text: after },
    ])
  })

  it.each([
    ['5*3', ' equals 15, and 2*4 = 8'],
    ['5*C', ' equals 15, and 2*4 = 8'],
    ['Do not delete *.log files', ' in /var/*/logs'],
    ['a**b', ' then c**d'],
    ['a~~b', ' then c~~d'],
  ])('ends the underline on "%s" before a matching marker later in the line', (text, rest) => {
    expect(parseInline(`++${text}++${rest}`)).toEqual([
      { t: 'underline', children: [{ t: 'text', text }] },
      { t: 'text', text: rest },
    ])
  })

  it('keeps a second underline separate after a formula with two multiplication signs', () => {
    expect(parseInline('++5*C++ equals 15, and 2*4 = 8,++later++')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: '5*C' }] },
      { t: 'text', text: ' equals 15, and 2*4 = 8,' },
      { t: 'underline', children: [{ t: 'text', text: 'later' }] },
    ])
  })

  it('distinguishes an explicit underline after C from adjacent marks and URL characters', () => {
    const url = 'https://a.io/c++'
    const source = `++Section C++ C++++17 and C++20 ++see Appendix C++++notes++ ${url}++read this++`
    expect(parseInline(source)).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Section C' }] },
      { t: 'text', text: ' C' },
      { t: 'underline', children: [{ t: 'text', text: '17 and C' }] },
      { t: 'text', text: '20 ' },
      { t: 'underline', children: [{ t: 'text', text: 'see Appendix C' }] },
      { t: 'underline', children: [{ t: 'text', text: 'notes' }] },
      { t: 'text', text: ' ' },
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t: 'underline', children: [{ t: 'text', text: 'read this' }] },
    ])
  })

  it('keeps adjacent underlines around a version and a parenthetical note', () => {
    expect(parseInline('++Use C++17++++(optional)++')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Use C++17' }] },
      { t: 'underline', children: [{ t: 'text', text: '(optional)' }] },
    ])
  })

  it('keeps an explicit underline before a selection within C2', () => {
    expect(parseInline('++Use C++17++++, then (++test C++2++)')).toEqual([
      { t: 'underline', children: [{ t: 'text', text: 'Use C' }] },
      { t: 'text', text: '17' },
      { t: 'underline', children: [{ t: 'text', text: ', then (' }] },
      { t: 'text', text: 'test C' },
      { t: 'underline', children: [{ t: 'text', text: '2' }] },
      { t: 'text', text: ')' },
    ])
  })

  it('keeps an underline within a word when a later address follows its last letter', () => {
    const url = 'https://example.org/report'
    expect(parseInline(`G++roup C++: ${url}`)).toEqual([
      { t: 'text', text: 'G' },
      { t: 'underline', children: [{ t: 'text', text: 'roup C' }] },
      { t: 'text', text: ': ' },
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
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

  it('underlines bold text and a link immediately after single letters', () => {
    expect(parseInline('c++**two words**++g++[more notes](https://a.io/c++)++')).toEqual([
      { t: 'text', text: 'c' },
      { t: 'underline', children: [{ t: 'bold', children: [{ t: 'text', text: 'two words' }] }] },
      { t: 'text', text: 'g' },
      {
        t: 'underline',
        children: [
          { t: 'link', href: 'https://a.io/c++', children: [{ t: 'text', text: 'more notes' }] },
        ],
      },
    ])
  })

  it('keeps a link and its trailing letter together in a word-adjacent underline', () => {
    expect(parseInline('g++[more notes](https://a.io/c++) C++')).toEqual([
      { t: 'text', text: 'g' },
      {
        t: 'underline',
        children: [
          { t: 'link', href: 'https://a.io/c++', children: [{ t: 'text', text: 'more notes' }] },
          { t: 'text', text: ' C' },
        ],
      },
    ])
  })

  it.each([
    ['**', 'bold', 'Q&A notes'],
    ['**', 'bold', 'API/SDK summary'],
    ['~~', 'strike', '#12 and #13'],
    ['**', 'bold', '2026: Q1 plan'],
    ['*', 'italic', ', the draft'],
    ['++', 'underline', 'read this'],
    ['++', 'underline', 'Q&A notes'],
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

  it.each(['c++20', '?q=c++20', 'libc++abi', 'c++', '?q=c++', 'C++Builder'])(
    'keeps %s in the link when the underline continues past it',
    (path) => {
      const url = `https://example.org/${path}`
      expect(parseInline(`++See ${url} for details++`)).toEqual([
        {
          t: 'underline',
          children: [
            { t: 'text', text: 'See ' },
            { t: 'link', href: url, children: [{ t: 'text', text: url }] },
            { t: 'text', text: ' for details' },
          ],
        },
      ])
    },
  )

  it('keeps a comma and bold text after a C++ address inside the underline', () => {
    const url = 'https://example.org/C++'
    expect(parseInline(`++See ${url}, then click **Next**++`)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ', then click ' },
          { t: 'bold', children: [{ t: 'text', text: 'Next' }] },
        ],
      },
    ])
  })

  it('keeps both C++ links in an underline and the next underline separate', () => {
    const first = 'https://a.io/c++'
    const second = 'https://b.io/?q=C++'
    expect(parseInline(`++Read ${first} and ${second} now++ or ++later++`)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Read ' },
          { t: 'link', href: first, children: [{ t: 'text', text: first }] },
          { t: 'text', text: ' and ' },
          { t: 'link', href: second, children: [{ t: 'text', text: second }] },
          { t: 'text', text: ' now' },
        ],
      },
      { t: 'text', text: ' or ' },
      { t: 'underline', children: [{ t: 'text', text: 'later' }] },
    ])
  })

  it.each(['. (', '. See also ('])('keeps the plus signs on the second link before "%s"', (gap) => {
    const first = 'https://a.io'
    const second = 'https://b.io/c++'
    expect(parseInline(`++See ${first} and ${second} for details++${gap}++Important++)`)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'See ' },
          { t: 'link', href: first, children: [{ t: 'text', text: first }] },
          { t: 'text', text: ' and ' },
          { t: 'link', href: second, children: [{ t: 'text', text: second }] },
          { t: 'text', text: ' for details' },
        ],
      },
      { t: 'text', text: gap },
      { t: 'underline', children: [{ t: 'text', text: 'Important' }] },
      { t: 'text', text: ')' },
    ])
  })

  it('skips C++ in prose, escapes, code and link destinations before a later closer', () => {
    const url = 'https://a.io/c++'
    const input = `++Read ${url} for C++ with \\++ \`x++\` [notes](https://b.io/x++) now++`
    expect(parseInline(input)).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'text', text: 'Read ' },
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
          { t: 'text', text: ' for C++ with ++ ' },
          { t: 'code', text: 'x++' },
          { t: 'text', text: ' ' },
          { t: 'link', href: 'https://b.io/x++', children: [{ t: 'text', text: 'notes' }] },
          { t: 'text', text: ' now' },
        ],
      },
    ])
  })

  it('keeps C++ in the prose after an explicit link inside an underline', () => {
    expect(parseInline('++[Ref](https://a.io/c++) for C++ users++')).toEqual([
      {
        t: 'underline',
        children: [
          { t: 'link', href: 'https://a.io/c++', children: [{ t: 'text', text: 'Ref' }] },
          { t: 'text', text: ' for C++ users' },
        ],
      },
    ])
  })

  it('closes on /c before a second underline even when punctuation joins them', () => {
    const url = 'https://a.io/c'
    expect(parseInline(`++${url}++,++read this++`)).toEqual([
      {
        t: 'underline',
        children: [{ t: 'link', href: url, children: [{ t: 'text', text: url }] }],
      },
      { t: 'text', text: ',' },
      { t: 'underline', children: [{ t: 'text', text: 'read this' }] },
    ])
  })

  it('closes on /c before a formatted underline ending in a lettered group', () => {
    const url = 'https://a.io/c'
    expect(parseInline(`++${url}++,++**note** for Group C++`)).toEqual([
      {
        t: 'underline',
        children: [{ t: 'link', href: url, children: [{ t: 'text', text: url }] }],
      },
      { t: 'text', text: ',' },
      {
        t: 'underline',
        children: [
          { t: 'bold', children: [{ t: 'text', text: 'note' }] },
          { t: 'text', text: ' for Group C' },
        ],
      },
    ])
  })

  it.each([
    ['**important**', { t: 'bold', children: [{ t: 'text', text: 'important' }] }],
    ['*important*', { t: 'italic', children: [{ t: 'text', text: 'important' }] }],
    ['~~important~~', { t: 'strike', children: [{ t: 'text', text: 'important' }] }],
    [
      '[guide](https://b.io)',
      { t: 'link', href: 'https://b.io', children: [{ t: 'text', text: 'guide' }] },
    ],
  ] as const)('closes on /c before an underlined %s followed by a version', (next, child) => {
    const url = 'https://a.io/c'
    expect(parseInline(`++${url}++,++${next} for C++20++`)).toEqual([
      {
        t: 'underline',
        children: [{ t: 'link', href: url, children: [{ t: 'text', text: url }] }],
      },
      { t: 'text', text: ',' },
      { t: 'underline', children: [child, { t: 'text', text: ' for C++20' }] },
    ])
  })

  it.each([
    ['**important**', { t: 'bold', children: [{ t: 'text', text: 'important' }] }],
    [
      '[guide](https://b.io)',
      { t: 'link', href: 'https://b.io', children: [{ t: 'text', text: 'guide' }] },
    ],
  ] as const)('closes on /c before a separate underline starting with %s', (next, child) => {
    const url = 'https://a.io/c'
    expect(parseInline(`++${url}++,++${next}++`)).toEqual([
      {
        t: 'underline',
        children: [{ t: 'link', href: url, children: [{ t: 'text', text: url }] }],
      },
      { t: 'text', text: ',' },
      { t: 'underline', children: [child] },
    ])
  })

  it.each([
    ['https://example.org/guide', 'read the guide'],
    ['https://a.io/report', 'Q3/Q4 numbers'],
    ['https://a.io/ref', 'Plan B'],
    ['https://a.io/ref', 'Option A'],
    ['https://a.io/ref', 'see Appendix C'],
  ])('ends %s before the underlined phrase "%s"', (url, text) => {
    expect(parseInline(`${url}++${text}++`)).toEqual([
      { t: 'link', href: url, children: [{ t: 'text', text: url }] },
      { t: 'underline', children: [{ t: 'text', text }] },
    ])
  })

  it('distinguishes plus signs in a URL from underline around it or next to it', () => {
    const url = 'https://example.org/c++/ref'
    const link = { t: 'link', href: url, children: [{ t: 'text', text: url }] }
    expect(parseInline(`See++${url}++now ${url}++note++ ++more words++`)).toEqual([
      { t: 'text', text: 'See' },
      { t: 'underline', children: [link] },
      { t: 'text', text: 'now ' },
      link,
      { t: 'underline', children: [{ t: 'text', text: 'note' }] },
      { t: 'text', text: ' ' },
      { t: 'underline', children: [{ t: 'text', text: 'more words' }] },
    ])
  })

  it.each([
    ['Docs', ': ', 'https://example.org/ref', ''],
    ['See', 'the docs at ', 'https://a.io/x', ''],
    ['Open “', '', 'https://a.io/x', '” first'],
    ['See ', 'the guide at ', 'https://a.io/guide', '—it covers setup'],
    ['', 'see ', 'https://a.io/x', 'now'],
    ['', '', 'https://a.io/c', ''],
    ['', 'See ', 'https://example.org/c', ' and C++'],
  ])('keeps the link inside "%s++%s%s++%s"', (before, words, url, after) => {
    expect(parseInline(`${before}++${words}${url}++${after}`)).toEqual([
      ...(before ? [{ t: 'text', text: before }] : []),
      {
        t: 'underline',
        children: [
          ...(words ? [{ t: 'text', text: words }] : []),
          { t: 'link', href: url, children: [{ t: 'text', text: url }] },
        ],
      },
      ...(after ? [{ t: 'text', text: after }] : []),
    ])
  })

  it.each(['c', 'c++20', 'g++/ref', 'libc++abi', 'search?q=c++20+modules'])(
    'keeps %s in the address before a separate underlined phrase',
    (path) => {
      const url = `https://example.org/${path}`
      expect(parseInline(`${url}++read this++ and C++`)).toEqual([
        { t: 'link', href: url, children: [{ t: 'text', text: url }] },
        { t: 'underline', children: [{ t: 'text', text: 'read this' }] },
        { t: 'text', text: ' and C++' },
      ])
    },
  )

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

function naiveLink(src: string, at: number) {
  let j = at + 1
  let depth = 1
  while (j < src.length) {
    const c = src[j]
    if (c === '\\') {
      j += 2
      continue
    }
    if (c === '\n') return null
    if (c === '[') depth++
    else if (c === ']') {
      depth--
      if (depth === 0) break
    }
    j++
  }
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
    if (c === '[' || (c === '!' && src[i + 1] === '[')) {
      const m = naiveLink(src, c === '[' ? i : i + 1)
      if (m) {
        i = m.end
        continue
      }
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

  it('answer as a scan ahead from each index does', () => {
    fc.assert(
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
        for (const marker of ['***', '**', '~~', '++', '*']) {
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
      { numRuns: 3000 },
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
