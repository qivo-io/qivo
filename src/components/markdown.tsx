import React, { useId, useMemo } from 'react'
import { Input } from '@/components/ui/input'
import { ISSUE_PREFIX, parseIssueRef } from '../../convex/lib/taskRefs'
import { useText } from '../i18n/text'
import { useAppearance } from '../lib/appearanceContext'
import type { MdBlock, MdInline, MdList } from '../lib/md'
import { parseMdWithChecks, sanitizeHref } from '../lib/md'
import { addressedTask, issueLink } from '../lib/router'
import { taskRef } from '../lib/taskReference'
import { InlineImageBody } from './inlineImage'
import { Icon } from './qivo'

type MarkdownProps = {
  text: string
  orgId?: string
  onEdit?: (caret: MarkdownCaret) => void
  onChecklistChange?: (text: string) => void
  onOpenTask?: (handle: string) => void
}

export type MarkdownCaret = 'end' | { block: number; offset: number }

const TEXT_BLOCK = 'p, h1, h2, h3, blockquote, li:not([data-type="taskItem"]), th, td, pre'

function inlineCaret(element: Element, hit: Node, within: number) {
  let length = 0
  let offset = 0
  function visit(node: Node) {
    if (node === hit) offset = length + within
    if (node instanceof Text) length += node.length
    else if (node instanceof Element && node.matches('br, .mention, .mdimgwrap, .mdimgph')) length++
    else if (!(node instanceof Element && node.matches('ol, ul'))) {
      for (let i = 0; i < node.childNodes.length; i++) {
        visit(node.childNodes[i])
        if (node === hit && i + 1 === within) offset = length
      }
    }
  }
  visit(element)
  return offset
}

function clickedCaret(event: React.MouseEvent<HTMLDivElement>, target: Element): MarkdownCaret {
  const { currentTarget, clientX, clientY } = event
  const point = document.caretPositionFromPoint?.(clientX, clientY)
  const range = point ? null : document.caretRangeFromPoint?.(clientX, clientY)
  let hit = point?.offsetNode ?? range?.startContainer
  let within = point?.offset ?? range?.startOffset
  const hitElement = hit instanceof Element ? hit : hit?.parentElement
  const atom =
    target.closest('.mention') ??
    hitElement?.closest('.mention, .mdimgwrap') ??
    hitElement?.closest('.mdimgph')
  const row = hitElement?.matches('input[type="checkbox"]') ? hitElement.parentElement : hitElement
  const label = row?.matches('li[data-type="taskItem"]') && row.querySelector('p')
  if (!target.hasChildNodes() && target.matches(TEXT_BLOCK)) {
    hit = target
    within = 0
  } else if (label) {
    hit = label
    within = 0
  } else if (atom) {
    const { left, width } = atom.getBoundingClientRect()
    hit = atom
    within = clientX < left + width / 2 ? 0 : 1
  }
  if (!hit || within === undefined) return 'end'
  const element = (hit instanceof Element ? hit : hit.parentElement)?.closest(TEXT_BLOCK)
  if (!element || !currentTarget.contains(element)) return 'end'
  const blocks = currentTarget.querySelectorAll(`${TEXT_BLOCK}, [data-type="detailsContent"]:empty`)
  return { block: Array.from(blocks).indexOf(element), offset: inlineCaret(element, hit, within) }
}

type TaskLinks = Pick<MarkdownProps, 'orgId' | 'onOpenTask'>
const MARKS = { bold: 'strong', italic: 'em', strike: 's' } as const
const TASK_KEY = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}_])${ISSUE_PREFIX}-\\d+(?![\\p{L}\\p{M}\\p{N}_])`,
  'giu',
)

function linkedText(text: string, links?: TaskLinks) {
  if (!links?.orgId) return text
  const { orgId, onOpenTask } = links
  const parts: React.ReactNode[] = []
  let rest = 0
  for (const match of text.matchAll(TASK_KEY)) {
    const ref = parseIssueRef(match[0])
    if (!ref || !('num' in ref)) continue
    const handle = taskRef({ org: orgId, num: ref.num })
    const href = issueLink(handle)
    if (!addressedTask(href, '')) continue
    parts.push(
      text.slice(rest, match.index),
      <a
        key={match.index}
        data-qivo-task-ref=""
        href={href}
        onClick={(event) => {
          if (
            !onOpenTask ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return
          event.preventDefault()
          onOpenTask(handle)
        }}
      >
        {match[0]}
      </a>,
    )
    rest = match.index + match[0].length
  }
  if (!rest) return text
  parts.push(text.slice(rest))
  return parts
}

/* Preserve the source and alt text on the wrapper so a copied image pastes
   into an editor even while the viewer is showing a placeholder. */
function MdImage({ alt, src }: { alt: string; src: string }) {
  const t = useText('editor')
  const attId = src.startsWith('att:') ? src.slice(4) : null
  if (src.startsWith('uploading:')) {
    return (
      <span className="mdimgph">
        <Icon name="paperclip" size={13} />
        {t('uploadingFile')}
      </span>
    )
  }
  const external = attId ? null : sanitizeHref(src)
  const source = attId ? `att:${attId}` : external
  // keyed by the source, so an edit that swaps it starts afresh
  return (
    <span
      className="mdimgwrap"
      {...(attId ? { 'data-att': attId } : {})}
      {...(source ? { 'data-qivo-src': source, 'data-qivo-alt': alt } : {})}
    >
      <InlineImageBody
        key={attId ?? external ?? ''}
        alt={alt}
        attId={attId}
        external={external}
        iconSize={13}
      />
    </span>
  )
}

function Inlines({ nodes, links }: { nodes: MdInline[]; links?: TaskLinks }) {
  return (
    <>
      {/* biome-ignore lint/suspicious/useIterableCallbackReturn: the switch is exhaustive over the MdInline union, which Biome cannot see */}
      {nodes.map((n, i) => {
        switch (n.t) {
          case 'text':
            // biome-ignore lint/suspicious/noArrayIndexKey: parseMd re-derives the whole run on every edit; position is a text fragment's only identity
            return <React.Fragment key={i}>{linkedText(n.text, links)}</React.Fragment>
          case 'br':
            // biome-ignore lint/suspicious/noArrayIndexKey: a break has no identity beyond its position in the re-derived run
            return <br key={i} />
          case 'code':
            // biome-ignore lint/suspicious/noArrayIndexKey: identical code spans may repeat; position is the only collision-free identity
            return <code key={i}>{n.text}</code>
          case 'bold':
          case 'italic':
          case 'strike': {
            const Mark = MARKS[n.t]
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: emphasis wraps re-derived children with no identity of their own
              <Mark key={i}>
                <Inlines nodes={n.children} links={links} />
              </Mark>
            )
          }
          case 'link': {
            const href = sanitizeHref(n.href)
            const kids = <Inlines nodes={n.children} />
            // the href is the identity; the index only disambiguates the same
            // link repeated in one run
            return href ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: see above — href carries the identity
              <a key={`${i}:${n.href}`} href={href} target="_blank" rel="noopener noreferrer">
                {kids}
              </a>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: see above — href carries the identity
              <span key={`${i}:${n.href}`}>{kids}</span>
            )
          }
          // keyed by src, not by position alone: swapping the image in a
          // paragraph remounts instead of reusing the instance, so the old
          // picture is never painted for the frame before the effect lands
          case 'image':
            // biome-ignore lint/suspicious/noArrayIndexKey: the src carries the identity; the index only disambiguates duplicates
            return <MdImage key={`${i}:${n.src}`} alt={n.alt} src={n.src} />
          // data-type/data-id/data-label are the editor Mention node's
          // parseHTML shape, so a copy from this rendered view pastes back
          // as a real mention node instead of degrading to plain text (the
          // SIGNED_ATT normalization is the image analog)
          case 'mention':
            return (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the user id carries the identity; the index only disambiguates duplicates
                key={`${i}:${n.id}`}
                className="mention"
                data-mention={n.id}
                data-type="mention"
                data-id={n.id}
                data-label={n.name}
              >
                @{n.name}
              </span>
            )
        }
      })}
    </>
  )
}

function CodeBlock({ text, language }: Extract<MdBlock, { t: 'codeblock' }>) {
  const t = useText('editor')
  const { preferences } = useAppearance()
  const lines = text.split('\n').length
  return (
    <details className="md-code" open={preferences?.collapse_code_blocks === false}>
      <summary>
        {language ? t('codeLanguage', { language }) : t('code')}
        <span className="ml-2 text-text-2">{t('lines', { count: lines })}</span>
      </summary>
      <pre>
        <code className={language ? `language-${language}` : undefined}>{text}</code>
      </pre>
    </details>
  )
}

function Table({ block, links }: { block: Extract<MdBlock, { t: 'table' }>; links: TaskLinks }) {
  const t = useText('editor')
  const [header, ...body] = block.rows
  const cells = (row: MdInline[][], Cell: 'th' | 'td') =>
    row.map((nodes, col) => (
      <Cell
        // biome-ignore lint/suspicious/noArrayIndexKey: cells have no identity beyond their column
        key={col}
        scope={Cell === 'th' ? 'col' : undefined}
        align={block.align[col] ?? undefined}
      >
        <Inlines nodes={nodes} links={links} />
      </Cell>
    ))
  return (
    <section
      className="tableWrapper"
      aria-label={t('table')}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table must scroll by keyboard
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>{cells(header, 'th')}</tr>
        </thead>
        <tbody>
          {body.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is identified by its position, including repeated rows
            <tr key={i}>{cells(row, 'td')}</tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function Markdown({ text, onEdit, onChecklistChange, ...links }: MarkdownProps) {
  const t = useText('editor')
  const id = useId()
  const { blocks, offsets } = useMemo(() => parseMdWithChecks(text), [text])
  const inline = (nodes: MdInline[]) => <Inlines nodes={nodes} links={links} />

  function toggle(offset: number, checked: boolean) {
    if (!onChecklistChange) return
    onChecklistChange(text.slice(0, offset) + (checked ? 'x' : ' ') + text.slice(offset + 1))
  }

  function list(block: MdList): React.ReactNode {
    const items = block.items.map((item, i) => {
      const offset = offsets.get(item)
      const children = item.nested.map((child, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: nested lists have no identity beyond their position
        <React.Fragment key={j}>{list(child)}</React.Fragment>
      ))
      if (offset === undefined)
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: identical list items can repeat
          <li key={i}>
            {inline(item.children)}
            {children}
          </li>
        )
      const label = `${id}-item-${offset}`
      return (
        <li key={label} data-type="taskItem" data-checked={item.checked}>
          <Input
            type="checkbox"
            checked={item.checked}
            aria-labelledby={item.children.length ? label : undefined}
            aria-label={
              item.children.length ? undefined : t('numberedChecklistItem', { number: i + 1 })
            }
            disabled={!onChecklistChange}
            onChange={(event) => toggle(offset, event.currentTarget.checked)}
          />
          <div>
            <p id={label}>{inline(item.children)}</p>
            {children}
          </div>
        </li>
      )
    })
    return block.t === 'ol' ? (
      <ol start={block.start}>{items}</ol>
    ) : (
      <ul data-type={block.t === 'checklist' ? 'taskList' : undefined}>{items}</ul>
    )
  }

  function blockView(b: MdBlock): React.ReactNode {
    switch (b.t) {
      case 'p':
        return <p>{inline(b.children)}</p>
      case 'h':
        return React.createElement(`h${b.level}`, null, inline(b.children))
      case 'quote':
        return <blockquote>{inline(b.children)}</blockquote>
      case 'ul':
      case 'ol':
      case 'checklist':
        return list(b)
      case 'hr':
        return <hr />
      case 'table':
        return <Table block={b} links={links} />
      case 'details':
        return (
          <details>
            <summary>{b.summary.length ? inline(b.summary) : t('details')}</summary>
            <div data-type="detailsContent">{renderBlocks(b.blocks)}</div>
          </details>
        )
      case 'codeblock':
        return <CodeBlock {...b} />
    }
  }

  function renderBlocks(content: MdBlock[]) {
    return content.map((b, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: blocks re-derive wholesale from the text and may repeat
      <React.Fragment key={i}>{blockView(b)}</React.Fragment>
    ))
  }

  function edit(event: React.MouseEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !(event.target instanceof Element) ||
      event.target.closest('a, button, input, summary, .mdimgwrap, .mdimgph')
    )
      return
    const selection = window.getSelection()
    if (
      selection?.rangeCount &&
      !selection.isCollapsed &&
      selection.getRangeAt(0).intersectsNode(event.currentTarget)
    )
      return
    onEdit?.(clickedCaret(event, event.target))
  }

  return (
    <div className={onEdit ? 'md cursor-text' : 'md'} onClick={onEdit && edit}>
      {renderBlocks(blocks)}
    </div>
  )
}

export { Markdown }
