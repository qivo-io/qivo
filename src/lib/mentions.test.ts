import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { mentionIds } from '../../convex/lib/mentions'
import { parseMd } from './md'
import { docArb } from './md.arb'
import { astToMd } from './mdSerialize'

const ANN = '9d0b7c3e-1111-4222-8333-444455556601'
const BO = '9d0b7c3e-1111-4222-8333-444455556602'
const CY = '9d0b7c3e-1111-4222-8333-444455556603'
const ann = `@[Ann](user:${ANN})`
const bo = `@[Bo](user:${BO})`
const cy = `@[Cy](user:${CY})`

/* The ids of every mention node the parse holds, wherever it sits, in
   document order: the chips the read view (src/components/markdown.tsx)
   draws. */
function shownMentions(text: string): string[] {
  const ids: string[] = []
  const visit = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(visit)
    else if (node !== null && typeof node === 'object') {
      if ('t' in node && node.t === 'mention' && 'id' in node) ids.push(String(node.id))
      Object.values(node).forEach(visit)
    }
  }
  visit(parseMd(text))
  return [...new Set(ids)]
}

describe('mentionIds', () => {
  it('counts only visible mentions in summaries, cells and nested items', () => {
    const text = `<details><summary>${ann}</summary>\n\n\`\`\`c++\n${cy}\n\`\`\`\n\n| \`${cy}\` | ${bo} |\n| --- | --- |\n\n- top\n  - [ ] ${cy}\n</details>`
    expect(mentionIds(text)).toEqual([ANN, BO, CY])
    expect(mentionIds(text, 2)).toEqual([ANN, BO])
  })

  it('reads the mentions the app shows, in text, a list and after code', () => {
    expect(mentionIds(`Plain ${ann}\n\n- item ${bo}\n\n\`code\` then ${cy}`)).toEqual([ANN, BO, CY])
  })

  it('reads no mention that the app shows as code', () => {
    // as the editor writes code that holds a backtick: two backticks
    expect(mentionIds(`\`\` ${ann} said \`ok\` \`\` and ${bo}`)).toEqual([BO])
    expect(mentionIds(`\`\`\`\`\n\`\`\`\n${ann}\n\`\`\`\`\n${bo}`)).toEqual([BO])
    expect(mentionIds(`\`\`\`js\u00a0\n${ann}\n\u00a0\`\`\`\`\u00a0\n${bo}`)).toEqual([BO])
  })

  it('reads exactly the mentions the app shows, in any text', async () => {
    const PIECES = [
      ann,
      bo,
      `@[Cy](USER:${CY.toUpperCase()})`,
      `@[Ann]( \tuser:${ANN} )`,
      '@[',
      `](user:${BO})`,
      '](https://a.io)',
      '![',
      '[',
      ']',
      '(',
      ')',
      '`',
      '``',
      '```',
      '````',
      '\\',
      '*',
      '**',
      '~~',
      ' ',
      'a',
      'https://a.io/',
      '\n',
      '\n\n',
      '\n```\n',
      '\n````\n',
      '\n# ',
      '\n> ',
      '\n- ',
      '\n1. ',
    ]
    const text = fc.oneof(
      fc.array(fc.constantFrom(...PIECES), { maxLength: 30 }).map((parts) => parts.join('')),
      docArb.map(astToMd),
    )
    await fc.assert(
      fc.property(text, fc.nat(3), (src, max) => {
        const shown = shownMentions(src)
        expect(mentionIds(src)).toEqual(shown)
        expect(mentionIds(src, max)).toEqual(shown.slice(0, max))
      }),
      { numRuns: 3000 },
    )
  })
})
