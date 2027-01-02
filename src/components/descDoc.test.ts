/* Adapter contract: a doc built from an AST reads back as the same canonical
   markdown (astToMd is the equality), and astToDoc output is always shaped
   like what the editor schema accepts — setContent must never have to
   repair it. */

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { MdBlock } from '../lib/md'
import { parseMd } from '../lib/md'
import { docArb, RUNS, UUID } from '../lib/md.arb'
import { astToMd } from '../lib/mdSerialize'
import type { PMNode } from './descDoc'
import { astToDoc, docToAst } from './descDoc'

describe('astToDoc / docToAst round-trip', () => {
  it('doc → ast reads back the same canonical markdown', async () => {
    await fc.assert(
      fc.property(docArb, (blocks) => {
        expect(astToMd(docToAst(astToDoc(blocks)))).toBe(astToMd(blocks))
      }),
      { numRuns: RUNS },
    )
  })

  it('round-trips stored text through the editor path byte-identically', () => {
    const cases = [
      `![shot](att:${UUID})`,
      '![Uploading image…](uploading:ab12cd34)',
      '# H1\n\ntext with **bold** and `code`\n\n> quote\n> line\n\n- a\n- b\n\n3. x\n4. y\n\n```\nfence\n```',
      'a \\* b\nbreak **spanning\nbold**',
      '[label **bold**](https://a.io/x) and [https://a.io](https://a.io)',
    ]
    for (const s of cases) {
      const canonical = astToMd(parseMd(s))
      expect(astToMd(docToAst(astToDoc(parseMd(canonical))))).toBe(canonical)
    }
  })

  it('keeps a zero-based list on save, including indented reference numbers', () => {
    const doc = astToDoc(parseMd('  0. Success\n  1. Failure'))
    expect(doc.content![0]).toMatchObject({ type: 'orderedList', attrs: { start: 0 } })
    expect(astToMd(docToAst(doc))).toBe('0. Success\n1. Failure')
  })

  it('keeps the summary, column alignment, nested lists, checks and language on save', () => {
    const md = [
      '<details>',
      '<summary>Scope</summary>',
      '',
      '|Action|State|',
      '|:-|-:|',
      '|test|a\\|b|',
      '',
      '- parent',
      '  3. child',
      '    - [x] done',
      '    - [ ] next',
      '  - sibling',
      '',
      '---',
      '',
      '```objective-c',
      'example',
      '```',
      '',
      '</details>',
    ].join('\n')
    const doc = astToDoc(parseMd(md))
    const section = doc.content![0]
    expect(section.type).toBe('details')
    expect(section.content![0]).toEqual({
      type: 'detailsSummary',
      content: [{ type: 'text', text: 'Scope' }],
    })
    const body = section.content![1]
    expect(body.type).toBe('detailsContent')
    const [table, list, rule, code] = body.content!
    expect(table.content![0].content![0]).toMatchObject({
      type: 'tableHeader',
      attrs: { align: 'left' },
    })
    expect(table.content![1].content![1]).toMatchObject({
      type: 'tableCell',
      attrs: { align: 'right' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a|b' }] }],
    })
    expect(list.content![0].content!.map((n) => n.type)).toEqual([
      'paragraph',
      'orderedList',
      'bulletList',
    ])
    const ordered = list.content![0].content![1]
    expect(ordered.attrs?.start).toBe(3)
    expect(ordered.content![0].content![1]).toMatchObject({
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { checked: true } },
        { type: 'taskItem', attrs: { checked: false } },
      ],
    })
    expect(rule).toEqual({ type: 'horizontalRule' })
    expect(code.attrs?.language).toBe('objective-c')
    expect(astToMd(docToAst(doc))).toBe(md)
  })
})

describe('doc shape', () => {
  const walk = (n: PMNode, fn: (n: PMNode) => void) => {
    fn(n)
    for (const c of n.content || []) walk(c, fn)
  }

  it('always emits schema-valid structure', async () => {
    await fc.assert(
      fc.property(docArb, (blocks) => {
        const doc = astToDoc(blocks)
        expect(doc.type).toBe('doc')
        expect(doc.content!.length).toBeGreaterThan(0)
        walk(doc, (n) => {
          if (n.type === 'text') expect(n.text).not.toBe('')
          if (n.marks) {
            const types = n.marks.map((m) => m.type)
            expect(new Set(types).size).toBe(types.length) // no duplicate marks
          }
          if (n.type === 'listItem' || n.type === 'taskItem') {
            expect(n.content![0].type).toBe('paragraph')
            for (const list of n.content!.slice(1))
              expect(['bulletList', 'orderedList', 'taskList']).toContain(list.type)
          }
          if (n.type === 'blockquote') {
            expect(n.content!.every((c) => c.type === 'paragraph')).toBe(true)
          }
          if (n.type === 'heading') {
            expect([1, 2, 3]).toContain(n.attrs!.level)
          }
          if (n.type === 'codeBlock') {
            for (const c of n.content || []) expect(c.type).toBe('text')
          }
        })
      }),
      { numRuns: RUNS },
    )
  })
})

describe('docToAst degradations', () => {
  it('clamps out-of-dialect heading levels and drops unknown nodes', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 5 }, content: [{ type: 'text', text: 'h' }] },
        { type: 'unknown' },
        { type: 'paragraph', content: [{ type: 'text', text: 'x' }] },
      ],
    }
    expect(docToAst(doc)).toEqual([
      { t: 'h', level: 3, children: [{ t: 'text', text: 'h' }] },
      { t: 'p', children: [{ t: 'text', text: 'x' }] },
    ])
  })

  it('flattens forbidden multi-block list items and quotes onto breaks', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
              ],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'q1' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'q2' }] },
          ],
        },
      ],
    }
    // list item: breaks degrade to spaces in astToMd's line context;
    // blockquote: the paragraph gap becomes a blank quote line
    expect(astToMd(docToAst(doc))).toBe('- a b\n\n> q1\n>\n> q2')
  })

  it('reads flat editor marks into canonical nesting', () => {
    const doc: PMNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'b', marks: [{ type: 'italic' }, { type: 'bold' }] },
            { type: 'text', text: 'c', marks: [{ type: 'code' }, { type: 'bold' }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'd', marks: [{ type: 'link', attrs: { href: 'https://a.io' } }] },
            { type: 'image', attrs: { src: `att:${UUID}`, alt: 'shot' } },
          ],
        },
      ],
    }
    // canonical form closes and reopens delimiters at every mark-set change
    expect(astToMd(docToAst(doc))).toBe(
      `**a*****b*****\`c\`**\n[d](https://a.io)![shot](att:${UUID})`,
    )
    // …and those bytes read back as the same flat spans
    expect(astToMd(parseMd(astToMd(docToAst(doc))))).toBe(astToMd(docToAst(doc)))
  })
})

describe('editor-load guard', () => {
  it('empty and whitespace descriptions load as one empty paragraph', () => {
    expect(astToDoc(parseMd(''))).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
    expect(astToMd(docToAst(astToDoc(parseMd(''))))).toBe('')
  })
})

describe('literal editor text', () => {
  it('keeps separators, pipe rows, tags and indented markers as text', () => {
    const blocks: MdBlock[] = [
      '---',
      '  - [x] child',
      '  3. item',
      '+ list',
      '<details><summary>open</summary>body</details>',
    ].map((text) => ({
      t: 'p',
      children: [{ t: 'text', text }],
    }))
    blocks.push(
      {
        t: 'p',
        children: [{ t: 'text', text: 'a | b' }, { t: 'br' }, { t: 'text', text: '--- | ---' }],
      },
      { t: 'ul', items: [{ children: [{ t: 'text', text: '[x] plain' }], nested: [] }] },
      {
        t: 'details',
        summary: [{ t: 'text', text: '</summary>' }],
        blocks: [{ t: 'p', children: [{ t: 'text', text: '</details>' }] }],
      },
    )
    expect(parseMd(astToMd(docToAst(astToDoc(blocks))))).toEqual(blocks)
  })
})
