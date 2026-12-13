import { Button } from '@/components/ui/button'
import { HoverTooltip } from '@/components/ui/tooltip'
import { hasTooltip } from '@/lib/passEscapeOn'
/* Rich editor for the lib/md dialect; viewers use Markdown. Load through
   parseMd -> astToDoc, save through docToAst -> astToMd and reparse to a fixed
   point. The server's description saves settle images
   (convex/model/descriptionImages.ts).
   Editable users load this component lazily.

   Save commits; blur retains drafts and dirty unmount discards with a
   toast, unless the person chose Discard. Escape, in the text or on the
   editor's controls (toolbar, link pop, buttons), closes popovers, then,
   once the person chooses Discard in the question (DiscardPrompt), reverts
   dirty content and clears undo history so redo cannot resurrect reaped
   attachments, and takes a comment out of edit mode. Save there commits,
   as the editor's own Save does. Toolbar mousedown preserves selection. Remote edits replace
   only unfocused clean documents; matching echoes advance committed refs to
   keep finishUpload's text and document patches atomic.

   Comment mode shares Save/Discard and keys, but strips
   attachment images and rejects file paste/drop because comments own no files.
   A comment commit keeps the draft until the server saves it, and after a
   refusal. comment.reset clears a saved composer; edits retain the committed
   baseline. */

import type { Editor, EditorEvents, NodeViewProps } from '@tiptap/core'
import { Extension, findParentNode, markInputRule } from '@tiptap/core'
import Blockquote from '@tiptap/extension-blockquote'
import Bold, { starInputRegex as boldStar } from '@tiptap/extension-bold'
import Code from '@tiptap/extension-code'
import CodeBlock from '@tiptap/extension-code-block'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Heading from '@tiptap/extension-heading'
import Italic, { starInputRegex as italicStar } from '@tiptap/extension-italic'
import Link from '@tiptap/extension-link'
import Mention from '@tiptap/extension-mention'
import Paragraph from '@tiptap/extension-paragraph'
import Strike from '@tiptap/extension-strike'
import Text from '@tiptap/extension-text'
import { Dropcursor, Gapcursor, Placeholder, UndoRedo } from '@tiptap/extensions'
import { closeHistory, history, isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as PMDocNode } from '@tiptap/pm/model'
import { EditorState, Plugin, TextSelection } from '@tiptap/pm/state'
import { CellSelection, isInTable } from '@tiptap/pm/tables'
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  useEditorState,
} from '@tiptap/react'
import { ListChecks, ListIndentDecrease, ListIndentIncrease } from 'lucide-react'
import type React from 'react'
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownChevron } from '@/components/ui/select'
import { appScale } from '@/lib/appScale'
import { closeOrAsk, currentQuestion } from '@/lib/discardQuestion'
import { countText, limitSentence, nearLimit } from '@/lib/fieldLimits'
import { type Opened, openedFrom, scrollStrands } from '@/lib/openerScroll'
import { cn } from '@/lib/utils'
import { grouped, LIMITS, TEXT_MAX, trimMarkdown } from '../../convex/lib/limits'
import { compressImage } from '../lib/images'
import { useUnsaved, useUnsentScope } from '../lib/leaveGuard'
import { autoLinkAt, MAX_PARSE, parseMd, sanitizeHref } from '../lib/md'
import { astToMd } from '../lib/mdSerialize'
import { beginUpdateBlock, useUpdateBlocker } from '../lib/updateSafety'
import { useLatest } from '../lib/useLatest'
import { P, textRefusal } from '../store/planner'
import { DescBlockMenu } from './descBlockMenu'
import { descBlocks, outdent } from './descBlocks'
import type { PMNode } from './descDoc'
import { astToDoc, docToAst } from './descDoc'
import { descImage, filterPastedImages } from './descImage'
import { pasteBlocks } from './descListPaste'
import {
  clipboardHTML,
  clipboardText,
  inlineCodeLine,
  inlineCodeMarks,
  isSingleLineParagraph,
  originalListSlice,
  pastedContent,
} from './descPaste'
import { toast } from './imgActions'
import { InlineImageBody } from './inlineImage'
import { Markdown } from './markdown'
import { mentionSuggestion } from './mentionSuggestion'
import { Icon } from './qivo'
import './descEditor.css'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.platform)
const MOD = IS_MAC ? '⌘' : 'Ctrl+'

/* The loader's attachment for a blob: URL it made, for a pasted copy. */
const shownAttachment = (url: string) => P.inlineImages.attachmentOf(url)

const canonical = (text: string) => astToMd(parseMd(text))

/** How long typing rests before the editor counts its draft. */
const COUNT_DELAY_MS = 150
/** Commit form: canonical AND a parse fixpoint (one extra parse catches the
    cases docToAst can't know about, e.g. bare URLs autolinking on reparse).
    A draft past the parse cap would hit parseMd's literal fallback on the
    re-parse and re-escape everything, so the single-pass form is returned as
    is. commit then refuses it, because the parse cap is also the save cap
    (TEXT_MAX), and a kept draft (getText) stays as typed. */
const serialize = (editor: Editor) => {
  const md = astToMd(docToAst(editor.getJSON() as PMNode))
  return md.length > MAX_PARSE ? md : canonical(md)
}

function linkTypedUrls(state: EditorState, from: number) {
  const $from = state.doc.resolve(from)
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return
  const link = state.schema.marks.link
  const tr = state.tr
  let offset = from
  for (let i = $from.indexAfter() - 1; i >= 0; i--) {
    const node = $from.parent.child(i)
    if (!node.isText) break
    const text =
      i === $from.index() ? node.textContent.slice(0, $from.textOffset) : node.textContent
    offset -= text.length
    let start = text.length
    while (start > 0 && !/\s/.test(text[start - 1])) start--
    if (!node.marks.some((mark) => mark.type.excludes(link))) {
      for (let at = start; at < text.length; at++) {
        const href = autoLinkAt(text, at)
        if (!href) continue
        tr.addMark(offset + at, offset + at + href.length, link.create({ href }))
        at += href.length - 1
      }
    }
    if (start > 0) break
  }
  return tr.docChanged ? tr : undefined
}

type UploadedImage = { attId: string; alt: string }
type ImageChanges = Map<string, UploadedImage | null>

// Undo can restore an upload placeholder. Apply its result before the editor displays it.
function settleImages(state: EditorState, changes: ImageChanges) {
  const tr = state.tr
  state.doc.descendants((node, pos) => {
    if (node.type !== state.schema.nodes.image) return
    const image = changes.get(node.attrs.src)
    if (image === undefined) return
    const at = tr.mapping.map(pos)
    if (image && changes.get(`att:${image.attId}`) !== null) {
      tr.setNodeMarkup(at, undefined, { ...node.attrs, src: `att:${image.attId}`, alt: image.alt })
    } else tr.delete(at, at + node.nodeSize)
  })
  return tr.docChanged ? tr : undefined
}

/* An upload can outlive the editor that started it. Route completions
   through whichever live editor owns the task now, falling back to
   patching the committed text. Key by the task's uuid because a new task's
   handle can move to another task while an upload runs (P.watchHandles). */
const liveEditors = new Map<
  string,
  (src: string, repl: UploadedImage | null, org?: string) => boolean
>()

/** Settles one inline image upload for task `uuid`. The placeholder `src`
    becomes the attachment `attId`, shown with `alt`, in the live draft and
    in the committed description, wherever it still is. A failed upload (no
    `attId`), or a reference that would take the committed description over
    TEXT_MAX, removes the image instead, and the attachment is deleted again
    when no text keeps it, in the task's organization `org`, which the
    store may no longer know once the window that showed the task closed.
    The task is the one the window shows from its own answer (P.taskShown),
    whose committed text holds no placeholder, since a description with an
    upload under way waits for it before it saves (commit). */
function finishUpload(
  uuid: string,
  org: string | undefined,
  src: string,
  attId: string | null,
  alt: string,
) {
  const token = `![Uploading image…](${src})`
  // the task's handle and committed text now, as the handle may have
  // moved since the upload began, of the task's organization, as two
  // organizations can hold one task id
  const committedNow = () => {
    const issueKey = P.shownHandleOf(uuid, org)
    const it = issueKey ? P.taskShown(issueKey) : undefined
    const text = it && typeof it.description === 'string' ? it.description : ''
    return { issueKey, text, holds: text.includes(token) }
  }
  const patched = (text: string, repl: string) => text.split(token).join(repl).trim()
  const ref = attId ? `![${alt}](att:${attId})` : ''
  const before = committedNow()
  // the image reference is longer than its placeholder, so it can take saved
  // text over TEXT_MAX. Then the image leaves the draft and the saved text
  // alike, or the store would refuse the patch and leave the placeholder for
  // good, and the draft would keep an image it cannot save
  const overflow = before.holds && patched(before.text, ref).length > TEXT_MAX
  const live = liveEditors.get(uuid)
  const inDraft = live?.(src, attId && !overflow ? { attId, alt } : null, org)
  // Read again. The live editor may have saved a draft that waited for
  // this upload, whose paint shows at once and holds the image already,
  // and patching the text read before would overwrite that save.
  const { issueKey, text, holds: committed } = committedNow()
  if (committed && issueKey)
    P.updateIssue(issueKey, { description: patched(text, overflow ? '' : ref) || null })
  if (overflow) {
    toast(
      `Image not added. The description would go over the ${grouped(TEXT_MAX)} character limit.`,
    )
  }
  // in neither the draft nor the committed text (the paste was discarded
  // before the upload landed), or too long to keep, so drop the attachment
  if (attId && (overflow || (!inDraft && !committed)))
    void P.removeAttachment(attId, { deferWhilePaused: true, task: uuid, org })
}

/* Whether description text `text` still holds an image placeholder whose
   upload has not finished. */
const holdsUpload = (text: string) => text.includes('](uploading:')

/* ---- image node view ------------------------------------------------------ */

function ImageView({ node, selected }: NodeViewProps) {
  const src = String(node.attrs.src || '')
  const alt = String(node.attrs.alt || '')
  const attId = src.startsWith('att:') ? src.slice(4) : null
  const cls = `mdimgwrap${selected ? ' ProseMirror-selectednode' : ''}`
  if (src.startsWith('uploading:')) {
    return (
      <NodeViewWrapper as="span" className={cls} contentEditable={false}>
        <span className="mdimgph">
          <Icon name="paperclip" size={16} />
          Uploading image…
        </span>
      </NodeViewWrapper>
    )
  }
  const external = attId ? null : sanitizeHref(src)
  return (
    <NodeViewWrapper
      as="span"
      className={cls}
      contentEditable={false}
      data-att={attId || undefined}
    >
      <InlineImageBody
        key={attId ?? external ?? ''}
        alt={alt}
        attId={attId}
        external={external}
        editor
        iconSize={16}
      />
    </NodeViewWrapper>
  )
}

/* ---- editor --------------------------------------------------------------- */

// `opened` is the caret the pop points at and the editor's text element, as
// the pop opened; create-mode `href` carries the existing URL when Edit
// re-opens a view pop
type LinkPop = {
  x: number
  y: number
  opened: Opened
} & ({ mode: 'create'; withText: boolean; href?: string } | { mode: 'view'; href: string })

export type DescEditorHandle = {
  getText: () => string
  focus: () => void
}

export type DescriptionHistory = {
  text: string
  state: EditorState
  images: ImageChanges
}

/** What an editor gives the store with a save: `seen`, the text the person
    began from, and `keepDraft`, which the store runs when the server refuses
    the save because someone changed the text first. The draft then stays,
    and the text the server keeps becomes its baseline once it shows, so a
    second Save deliberately replaces it. */
export type DraftKeep = {
  seen: string
  keepDraft: (shown: unknown) => boolean
  /** For any other refusal or failure: the draft stays unsaved against
      `seen`. */
  keepUnsaved: () => void
}

/** Comment mode: commit goes to onCommit (the store's add/updateComment),
    not the issue description. onCommit resolves whether the server saved
    the text; the editor keeps the draft, locked, until it answers, and keeps
    it after a refusal. `reset` clears the doc after a saved
    commit (composer); `onClose` lets edit-in-place close on Esc/Discard and
    after a saved commit. `task` is the uuid of the task the comment goes
    to, where the editor names none (`issueKey` null), as the composer. */
export type CommentMode = {
  onCommit: (text: string, keep: DraftKeep) => Promise<boolean>
  onClose?: () => void
  reset?: boolean
  task?: string
}

type DescEditorProps = {
  issueKey: string | null
  /* which organization this text belongs to (0081): the @-mention picker
     must offer that org`s people — the server only delivers a mention to a
     recipient inside the task`s own org, so a foreign name would render as a
     mention and notify nobody. Defaults to the home organization. */
  org?: string
  /* the task this text belongs to, by uuid: its description or one of its
     comments. The @-mention picker offers the people with access to that
     task's project, and nobody for an editor that names none. */
  task?: string
  value: string
  placeholder?: string
  ariaLabel?: string
  autoFocus?: boolean
  onOpenTask?: (handle: string) => void
  descriptionHistory?: DescriptionHistory
  onCloseDescription?: (history?: DescriptionHistory) => void
  comment?: CommentMode
}

const DescEditorInner = forwardRef<DescEditorHandle, DescEditorProps>(function DescEditorInner(
  {
    issueKey,
    org,
    task,
    value,
    placeholder,
    ariaLabel,
    autoFocus,
    comment,
    descriptionHistory,
    onCloseDescription,
  },
  refHandle,
) {
  // mode never flips on a live instance (the composer/edit editors always
  // mount with it) — safe to capture for the editorProps closures below
  const isComment = !!comment
  const commentRef = useRef(comment)
  commentRef.current = comment
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const rawRef = useRef(value) // committed text, prop form
  const canonRef = useRef(canonical(value)) // its canonical bytes (commit compare)
  // a save refused over someone else's change: the next text shown that is
  // neither the old baseline nor the draft becomes the baseline (draftKeep)
  const rebaseRef = useRef(false)
  // the task this editor writes to, which a moving handle keeps: the
  // workspace's, or the one the window shows from its own answer
  const taskUuid = issueKey === null ? undefined : P.taskShown(issueKey)?.uuid
  // a save of text with an image still uploading, on a task the window
  // shows from its own answer, which waits for the upload (commit)
  const saveAfterUploadRef = useRef(false)
  const uploadPlaceholders = useRef(new Set<string>())
  const [uploading, setUploading] = useState(false)
  const uploadStatus = useRef<HTMLDivElement>(null)
  const moveUploadFocus = useRef(false)
  const imageChanges = useRef<ImageChanges>(new Map())
  const sessionUploadsRef = useRef<string[]>([])
  // the organization of each of them by its id, which their removal
  // still reaches once the store no longer holds or watches the task, as
  // after the window that showed it from its own answer closed
  const uploadOrgsRef = useRef(new Map<string, string>())
  // the cap this text saves under, and the draft's trimmed length as the
  // store sends it, taken once typing rests (a serialize per keystroke would
  // cost a long text too much)
  const limit = isComment ? LIMITS.comment : LIMITS.description
  const [count, setCount] = useState(() => trimMarkdown(value).length)
  const [linkPop, setLinkPop] = useState<LinkPop | null>(null)
  const [headMenu, setHeadMenu] = useState(false)
  const applyingStyle = useRef(false)
  const [dirty, setDirty] = useState(false)
  // comment mode: the draft holds no text, which commit refuses unsaid
  const [blank, setBlank] = useState(false)
  useUpdateBlocker(dirty || linkPop?.mode === 'create')
  const dirtyRef = useRef(false)
  const [sending, setSending] = useState(false)
  const commentLocked = isComment && sending
  const formattingLocked = commentLocked || uploading
  // this editor's own scope of unsent text, which Escape asks about
  const draft = useUnsentScope()
  const sendingRef = useRef(false)
  const pendingDescription = useRef<Promise<boolean> | null>(null)
  // Tiptap's isDestroyed reports unmount only a tick later.
  const closedRef = useRef(false)
  const linkUrlRef = useRef<HTMLInputElement | null>(null)
  const linkTextRef = useRef<HTMLInputElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const linkPopRef = useRef<LinkPop | null>(null)
  linkPopRef.current = linkPop
  // the document position the link pop was placed from, carried through
  // edits of the document while the pop is open
  const linkAt = useRef(0)

  // dirty ⇢ the Save/Discard bar; recomputed on every doc change and after
  // every committed-refs move (commit, revert, echo reconciliation). The
  // compare is doc.eq against the committed doc — cheap enough to run per
  // keystroke, unlike a full serialize round-trip — so a doc that differs
  // structurally but serializes identically still shows the bar; commit then
  // just realigns the baseline without writing.
  const committedDocRef = useRef<PMDocNode | null>(null)
  const refreshDirty = () => {
    const ed = editorRef.current
    const base = committedDocRef.current
    const d = !!ed && !ed.isDestroyed && !!base && !ed.state.doc.eq(base)
    dirtyRef.current = d
    setDirty(d)
    setBlank(!!ed && !ed.isDestroyed && !ed.state.doc.textContent.trim() && !serialize(ed).trim())
  }
  const refreshDirtyRef = useRef(refreshDirty)
  refreshDirtyRef.current = refreshDirty

  const openLinkPopover = () => {
    const editor = editorRef.current
    if (!editor?.isEditable) return false
    const { state, view } = editor
    // VIEWPORT coordinates: the popover is portaled to <body> and fixed, so it
    // is no longer measured against the wrapper — and no longer clipped by the
    // field's own scroll box. The permanent Link button makes the empty-
    // selection branch (URL + Text) the common case, and that is exactly the
    // one an absolutely positioned pop inside a 72px-floor field could not fit.
    // The height branches on MODE, not on selection.empty: a caret inside an
    // existing link is 'view' WITH an empty selection.
    linkAt.current = state.selection.head
    const coords = view.coordsAtPos(linkAt.current)
    const viewing = editor.isActive('link')
    const h = !viewing && state.selection.empty ? 82 : 46
    const scale = appScale()
    const x = Math.max(8, Math.min(coords.left / scale, window.innerWidth / scale - 254))
    const y = Math.min(coords.bottom / scale + 6, window.innerHeight / scale - 8 - h)
    // the position the pop is placed from, not the caret of the moment: the
    // caret may move within a link while its pop stays where it opened
    const opened = openedFrom(view.dom, () => {
      try {
        const { left, top } = view.coordsAtPos(linkAt.current)
        return { left, top }
      } catch {
        return null
      }
    })
    if (viewing) {
      setLinkPop({
        mode: 'view',
        x,
        y,
        opened,
        href: String(editor.getAttributes('link').href || ''),
      })
    } else {
      setLinkPop({ mode: 'create', x, y, opened, withText: state.selection.empty })
    }
    return true // Mod-K's binding: a falsy return un-consumes the key
  }
  const openLinkPopoverRef = useRef(openLinkPopover)
  openLinkPopoverRef.current = openLinkPopover
  const escapeTextRef = useRef<() => boolean>(() => false) // assigned below onKeyDown

  const extensions = useMemo(
    () => [
      Document,
      Paragraph,
      Text,
      UndoRedo,
      Gapcursor,
      Dropcursor.configure({ color: 'var(--primary)', width: 2 }),
      Placeholder.configure({
        placeholder: placeholder || '',
      }),
      Heading.configure({ levels: [1, 2, 3] }),
      Blockquote.extend({
        content: 'paragraph', // the dialect quote is one inline run with breaks
        addKeyboardShortcuts() {
          return {
            Enter: () => {
              const editor = this.editor
              const { $from, empty } = editor.state.selection
              if (!empty || $from.depth < 2 || $from.node(-1).type.name !== 'blockquote')
                return false
              const nb = $from.nodeBefore
              const atEnd = $from.parentOffset === $from.parent.content.size
              if (atEnd && nb && nb.type.name === 'hardBreak') {
                // Enter on an empty trailing quote line exits the quote
                return editor.commands.command(({ tr, state }) => {
                  const brFrom = $from.pos - nb.nodeSize
                  const after = $from.after(-1) - nb.nodeSize
                  tr.delete(brFrom, $from.pos)
                  tr.insert(after, state.schema.nodes.paragraph.create())
                  tr.setSelection(TextSelection.create(tr.doc, after + 1))
                  return true
                })
              }
              return editor.commands.setHardBreak()
            },
          }
        },
      }),
      ...descBlocks,
      CodeBlock,
      HardBreak.extend({
        addKeyboardShortcuts() {
          const guarded = () => {
            const { $from } = this.editor.state.selection
            for (let d = $from.depth; d > 0; d--) {
              const name = $from.node(d).type.name
              // per-line parse contexts: a break here would split the block on
              // reload, so it is a no-op
              if (
                [
                  'heading',
                  'listItem',
                  'taskItem',
                  'detailsSummary',
                  'tableCell',
                  'tableHeader',
                ].includes(name)
              )
                return true
            }
            return this.editor.commands.setHardBreak()
          }
          return { 'Shift-Enter': guarded, 'Mod-Enter': guarded }
        },
      }),
      Bold.extend({
        // dialect has no underscore emphasis (snake_case is everywhere)
        addInputRules() {
          return [markInputRule({ find: boldStar, type: this.type })]
        },
      }),
      Italic.extend({
        addInputRules() {
          return [markInputRule({ find: italicStar, type: this.type })]
        },
      }),
      Strike,
      Code,
      Link.configure({
        autolink: false, // linkify bare domains never; the input rule below handles http(s)
        openOnClick: false,
        linkOnPaste: false,
        HTMLAttributes: { rel: 'noopener noreferrer' },
      }),
      descImage(() =>
        ReactNodeViewRenderer(ImageView, {
          className: 'mdimgnv',
          stopEvent: ({ event }) => {
            const t = event.target as HTMLElement | null
            return !!t?.closest?.('button')
          },
        }),
      ),
      Mention.configure({
        HTMLAttributes: { class: 'mention' },
        renderText: ({ node }) => `@${node.attrs.label ?? node.attrs.id}`,
        deleteTriggerWithBackspace: true,
        suggestion: mentionSuggestion,
      }),
      Extension.create({
        name: 'uploadHistory',
        addProseMirrorPlugins() {
          if (isComment) return []
          return [
            new Plugin({
              appendTransaction(transactions, _before, state) {
                if (!imageChanges.current.size || !transactions.some(isHistoryTransaction)) return
                return settleImages(state, imageChanges.current)
              },
            }),
          ]
        },
      }),
      Extension.create({
        name: 'commentLock',
        // A comment commit waits for the server with the draft locked (see
        // commit). setEditable stops typing and paste, not commands, so this
        // refuses every change meanwhile: toolbar, link and mention picks.
        addProseMirrorPlugins() {
          if (!isComment) return []
          return [new Plugin({ filterTransaction: (tr) => !tr.docChanged || !sendingRef.current })]
        },
      }),
      Extension.create({
        name: 'descKeys',
        addKeyboardShortcuts() {
          return {
            'Mod-Shift-x': () => this.editor.commands.toggleStrike(),
            'Mod-k': () => openLinkPopoverRef.current(),
          }
        },
      }),
      Extension.create({
        name: 'descEscape',
        // below every other key handler, so an open @-mention list takes
        // Escape first
        priority: 1,
        addKeyboardShortcuts() {
          return { Escape: () => escapeTextRef.current() }
        },
      }),
    ],
    [placeholder],
  )

  const initialDoc = useMemo(() => astToDoc(parseMd(rawRef.current)), []) // eslint-disable-line
  const restored = descriptionHistory?.text === value ? descriptionHistory : undefined

  const editor = useEditor(
    {
      extensions,
      enablePasteRules: false,
      content: initialDoc,
      onBeforeCreate: ({ editor }) => {
        if (!restored) return
        // Undo steps refer to node and mark types by identity. Commands and
        // the new view must use the same schema as those steps.
        editor.schema = restored.state.schema
        editor.extensionManager.schema = restored.state.schema
      },
      onMount: ({ editor }) => {
        if (!restored) return
        imageChanges.current = new Map(restored.images)
        editor.view.updateState(restored.state.reconfigure({ plugins: editor.state.plugins }))
      },
      // edit-in-place opens with the caret at the end (mockup contract);
      // TipTap sequences this against its own deferred view mount
      autofocus: autoFocus ? 'end' : false,
      editorProps: {
        attributes: {
          class: 'md',
          role: 'textbox',
          'aria-multiline': 'true',
          // read back by the mention suggestion, which has no React context
          'data-qivo-org': org || P.homeOrg || '',
          'data-qivo-task': task || '',
          'aria-label': ariaLabel || 'Task description',
        },
        handleDOMEvents: {
          beforeinput: (_view, event) => {
            if (event.inputType === 'formatUnderline') event.preventDefault()
          },
        },
        handleTextInput: (view, from, _to, text) => {
          if (text !== ' ') return false
          const tr = linkTypedUrls(view.state, from)
          if (tr) view.dispatch(tr)
          return false
        },
        clipboardTextParser: clipboardText,
        transformPastedHTML: clipboardHTML,
        handlePaste: (view, event, slice) => {
          if (!view.editable) return true
          const text = event.clipboardData?.getData('text/plain') || ''
          if (text && view.state.selection.$from.parent.type.spec.code) return false
          const html = event.clipboardData?.getData('text/html')
          const line = text && html && inlineCodeLine(view.state, text)
          if (slice.content.firstChild?.type.name === 'table')
            return line ? pasteBlocks(view, event, slice, line) : false
          const files = Array.from(event.clipboardData?.files || []).filter((f) =>
            f.type.startsWith('image/'),
          )
          if (files.length) {
            event.preventDefault()
            addImagesRef.current(files)
            return true
          }
          if (!text) return false
          const { selection } = view.state
          if (selection instanceof CellSelection) {
            const value = slice.content.firstChild
            if (!value || slice.content.childCount !== 1 || !isSingleLineParagraph(value))
              return false
            const tr = view.state.tr
            const cells = [...selection.ranges].sort((a, b) => b.$from.pos - a.$from.pos)
            for (const { $from, $to } of cells) tr.replaceWith($from.pos, $to.pos, value)
            view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'))
            return true
          }
          if (html) return line ? pasteBlocks(view, event, slice, line) : false
          const url = text.trim()
          if (/^https?:\/\/\S+$/.test(url) && !view.state.selection.empty) {
            if (inlineCodeMarks(view.state)) return false
            editorRef.current?.chain().focus().setLink({ href: url }).run()
            return true
          }
          return false
        },
        handleDrop: (view, event) => {
          if (!view.editable) return true
          const files = Array.from(event.dataTransfer?.files || []).filter((f) =>
            f.type.startsWith('image/'),
          )
          if (!files.length) return false
          event.preventDefault()
          addImagesRef.current(files)
          return true
        },
        handleClick: (_view, pos, event) => {
          if (!(event.ctrlKey || event.metaKey)) return false
          const editor2 = editorRef.current
          if (!editor2) return false
          const $pos = editor2.state.doc.resolve(pos)
          const link =
            $pos.marks().find((m) => m.type.name === 'link') ||
            (editor2.state.doc.nodeAt(pos)?.marks || []).find((m) => m.type.name === 'link')
          const href = link && sanitizeHref(String(link.attrs.href || ''))
          if (!href) return false
          window.open(href, '_blank', 'noopener')
          return true
        },
        transformPasted: (slice, view, plain) => {
          const original = originalListSlice(view.state, plain)
          if (original) return original
          // an att: image pasted from another issue would die with that
          // issue's image, and the server refuses it, so strip it and say so
          // (uploading: placeholders are meaningless outside their source
          // editor too, and so is a blob: URL no attachment shows); the
          // sources a copy of the rendered view carries normalize back to
          // att: first (descImage.ts). Comment mode owns nothing: empty
          // baseline, so every image reference strips.
          const filtered = filterPastedImages(
            pastedContent(slice, view, plain),
            isComment ? '' : rawRef.current,
            isComment ? [] : sessionUploadsRef.current,
            shownAttachment,
          )
          if (filtered.stripped)
            setTimeout(
              () =>
                toast(
                  isComment
                    ? 'Attach images to the task instead of the comment.'
                    : 'Upload the image to this task before adding it here.',
                ),
              0,
            )
          return filtered.slice
        },
      },
    },
    // one editor per task: a new task's handle may move while it is open
    [taskUuid],
  )
  editorRef.current = editor

  const lockForUpload = (ed: Editor, lock: boolean) => {
    const from = lock ? ed.view.dom : uploadStatus.current
    moveUploadFocus.current = !!from?.contains(document.activeElement)
    ed.setEditable(!lock, false)
    setUploading(lock)
  }
  useLayoutEffect(() => {
    if (!moveUploadFocus.current || !editor) return
    moveUploadFocus.current = false
    const active = document.activeElement
    if (active && active !== document.body && !editor.view.dom.contains(active)) return
    if (uploading) uploadStatus.current?.focus({ preventScroll: true })
    else editor.view.focus()
  }, [editor, uploading])

  // Tiptap mounts synchronously in the browser, so this includes any restored
  // empty paragraphs that have no equivalent in the saved Markdown.
  if (editor && !committedDocRef.current) committedDocRef.current = editor.state.doc

  /* ---- committed-text plumbing ------------------------------------------- */

  const reapSessionUploads = () => {
    // Draft-only uploads die with their draft (revert, unmount).
    // Ids that ever reached committed text are pruned at commit/reconcile
    // time and belong to the server's description saves from then on
    // (convex/model/descriptionImages.ts) — but a
    // held echo can leave rawRef behind the store (finishUpload patches the
    // committed row mid-draft), so check BOTH texts before deleting anything.
    const it = issueKey !== null ? P.taskShown(issueKey) : null
    const storeDesc = it && typeof it.description === 'string' ? it.description : ''
    sessionUploadsRef.current = sessionUploadsRef.current.filter((id) => {
      if (!rawRef.current.includes(id) && !storeDesc.includes(id))
        void P.removeAttachment(id, {
          deferWhilePaused: true,
          task: it?.uuid ?? taskUuid,
          org: uploadOrgsRef.current.get(id),
        })
      uploadOrgsRef.current.delete(id)
      return false
    })
  }
  const reapRef = useRef(reapSessionUploads)
  reapRef.current = reapSessionUploads

  const setDocFromText = (ed: Editor, text: string) => {
    // a fresh EditorState resets plugin state — undo history included, so
    // redo can't resurrect nodes whose attachments a revert just reaped
    const doc = ed.schema.nodeFromJSON(astToDoc(parseMd(text)))
    ed.view.updateState(EditorState.create({ doc, plugins: ed.state.plugins }))
    if (uploadPlaceholders.current.size) {
      uploadPlaceholders.current.clear()
      lockForUpload(ed, false)
    }
    imageChanges.current.clear()
    committedDocRef.current = ed.state.doc
    setCount(trimMarkdown(text).length)
  }

  /* The DraftKeep of a save from baseline `seen`. Its keepDraft gets the
     text on screen once the refused save's paint has gone. That is the
     text the server keeps, which becomes the baseline, unless it is still
     `seen` because no delivery holds the other change yet. Then the
     baseline stays `seen` and reconcile moves it once the change shows.
     Either way the draft shows as unsaved, with its Save bar. */
  const draftKeep = (ed: Editor, seen: string): DraftKeep => ({
    seen,
    keepDraft: (shown) => {
      if (ed.isDestroyed) return false
      const text = typeof shown === 'string' ? shown : seen
      // the server's text becomes the baseline unless it is still `seen`;
      // when it reads as the draft already, the draft is simply saved
      const base = text !== seen ? text : seen
      rebaseRef.current = base === seen
      rawRef.current = base
      canonRef.current = canonical(base)
      committedDocRef.current = ed.schema.nodeFromJSON(astToDoc(parseMd(base)))
      refreshDirtyRef.current()
      return true
    },
    // a refusal for any other reason, such as an image the server refuses,
    // or a failure, such as a server fault, puts back the baseline the save
    // had moved, so the draft is unsaved
    // again; a later change by someone else still refuses the next save
    keepUnsaved: () => {
      if (ed.isDestroyed) return
      rebaseRef.current = false
      rawRef.current = seen
      canonRef.current = canonical(seen)
      committedDocRef.current = ed.schema.nodeFromJSON(astToDoc(parseMd(seen)))
      refreshDirtyRef.current()
    },
  })

  /* Saves the draft and answers whether the server saved it. */
  const commit = useLatest((): boolean | Promise<boolean> => {
    const ed = editorRef.current
    if (!ed || sendingRef.current) return false
    const cm = commentRef.current
    if (cm) {
      const text = serialize(ed)
      if (!text.trim()) return false // an empty comment isn't a thing, Discard is the way out
      // the server's caps, on the trimmed text the store sends; refusing
      // here keeps the draft and the edit mode
      const refusal = textRefusal(LIMITS.comment, text)
      if (refusal) {
        toast(refusal)
        return false
      }
      // while edits are paused (snapshot trouble) the draft and edit mode stay
      if (P.refusePausedEdit()) return false
      // The draft stays until the server answers, locked so nothing typed
      // meanwhile is cleared with it. A refusal (a body over the length cap,
      // lost access, a deleted task) keeps it dirty for another try.
      sendingRef.current = true
      setSending(true)
      setLinkPop(null)
      setHeadMenu(false)
      ed.setEditable(false, false)
      rebaseRef.current = false
      // the task it goes to, whose create the server may still refuse
      const task = cm.task ?? taskUuid
      return cm.onCommit(text, draftKeep(ed, rawRef.current)).then((saved) => {
        sendingRef.current = false
        setSending(false)
        if (closedRef.current || ed.isDestroyed) {
          // closed while it was sent: the unmount held back its discard
          // toast in case the save went through. A comment on a new task
          // whose create the server refused went with the task, which the
          // create's refusal said already (P.refusedCreate).
          if (!saved && !(task && P.refusedCreate(task))) toast('Unsaved comment discarded')
          return saved
        }
        ed.setEditable(true, false)
        // back to the text unless the reader has moved on meanwhile
        const at = document.activeElement
        const idle = !at || at === document.body || !!wrapRef.current?.contains(at)
        if (!saved) {
          // No reconcile here. The value prop may still hold the store's
          // optimistic paint of this very text, which would pass for an echo
          // and become the baseline. The rollback's own render reconciles,
          // and moves a kept draft's baseline (rebaseRef).
          if (idle) ed.commands.focus()
          return false
        }
        if (cm.reset) {
          // composer: posting clears the field for the next comment
          rawRef.current = ''
          canonRef.current = ''
          setDocFromText(ed, '')
          refreshDirtyRef.current()
          if (idle) ed.commands.focus()
        } else {
          // edit-in-place: the save is the new baseline, and a clean doc
          // keeps the unmount that closing starts silent. The store saves
          // the same body without a write, and that still closes.
          rawRef.current = text
          canonRef.current = text
          committedDocRef.current = ed.state.doc
          refreshDirtyRef.current()
          cm.onClose?.()
        }
        return true
      })
    }
    if (issueKey === null) return false
    const text = trimMarkdown(serialize(ed))
    let saved: boolean | Promise<boolean> = true
    if (text !== canonRef.current) {
      // no-op otherwise (undo-back-to-original too)
      const refusal = textRefusal(LIMITS.description, text)
      if (refusal) {
        // the server's caps. Returning before the baseline moves keeps the
        // draft dirty, with the Save bar up, as a refused comment does
        toast(refusal)
        return false
      }
      // A paused save would roll back to the stale text and, once the editor
      // blurs, replace the draft. Keep the draft dirty with the Save bar up,
      // as for a task shown from an answer that is not current.
      if (P.refusePausedEdit() || P.refuseStaleEdit(issueKey)) return false
      // A placeholder saved now could not become its image once the window
      // closes, so the draft waits, dirty, and saves as the upload finishes
      // (the upload routing below)
      if (holdsUpload(text) && P.taskShown(issueKey)) {
        saveAfterUploadRef.current = true
        toast('An image is still uploading. The description saves once it has finished.')
        return false
      }
      saveAfterUploadRef.current = false
      // the text this draft began from, sent as what the person saw
      const keep = draftKeep(ed, rawRef.current)
      rebaseRef.current = false
      rawRef.current = text
      canonRef.current = text
      // ids entering committed text are the server's from here on — its
      // description saves decide their lifetime, never this editor's reap
      const entering = sessionUploadsRef.current.filter((id) => text.includes(id))
      sessionUploadsRef.current = sessionUploadsRef.current.filter((id) => !text.includes(id))
      sendingRef.current = true
      setSending(true)
      saved = P.updateIssue(
        issueKey,
        { description: text || null },
        {
          seen: { description: keep.seen },
          keepDraft: keep.keepDraft,
          // a refused save leaves its uploads to this draft again, so a
          // discard still deletes the ones no saved text took
          keepUnsaved: () => {
            sessionUploadsRef.current = [...new Set([...sessionUploadsRef.current, ...entering])]
            keep.keepUnsaved()
          },
        },
      ).finally(() => {
        pendingDescription.current = null
        sendingRef.current = false
        setSending(false)
      })
      pendingDescription.current = saved
    }
    // the save is the new baseline; undo may cross it freely — an image the
    // save took out stays, uncounted, for a day, and a save that shows it
    // again brings it back (convex/model/descriptionImages.ts), so an att:
    // node an undo resurrects still has its attachment. No state reset: it
    // would also yank the caret to the doc start.
    committedDocRef.current = ed.state.doc
    refreshDirty()
    return saved
  })

  const saveAndClose = useLatest(async () => {
    const ed = editorRef.current
    if (!ed) return
    const doc = ed.state.doc
    if (!(await commit()) || !onCloseDescription) return
    if (closedRef.current || ed.isDestroyed || ed.state.doc !== doc || dirtyRef.current) return
    // Drop plugins bound to this view and never restore attachments that
    // unmount is about to remove. A new edit starts its own undo group.
    const saved = ed.state.reconfigure({ plugins: [history()] })
    const images = new Map(imageChanges.current)
    for (const src of uploadPlaceholders.current) images.set(src, null)
    for (const id of sessionUploadsRef.current) images.set(`att:${id}`, null)
    onCloseDescription({ text: rawRef.current, state: saved.apply(closeHistory(saved.tr)), images })
  })
  // the description or comment typed here and not sent yet. One on its way
  // is the store's to keep or report, so closing does not ask about it. It
  // counts in the window's question and in this editor's own, which Escape
  // asks before it throws the draft away.
  const save = useLatest(async () => {
    const pending = pendingDescription.current
    if (pending) {
      const question = currentQuestion()
      const ed = editorRef.current
      if (!question || !ed) return false
      const doc = ed.state.doc
      if (!(await pending) || question !== currentQuestion()) return false
      if (closedRef.current || ed.isDestroyed || ed !== editorRef.current || doc !== ed.state.doc)
        return false
    }
    return commit()
  })
  useUnsaved(
    dirty && !commentLocked,
    isComment ? 'comment' : 'description',
    draft,
    undefined,
    isComment && blank ? undefined : save,
  )

  const revert = () => {
    const ed = editorRef.current
    if (!ed || sendingRef.current) return
    // the echo effect may have held (focused + dirty) while finishUpload
    // advanced the committed row — revert to the store's truth, not the refs
    if (commentRef.current) {
      // comment truth is the value prop (held echoes included — the parent
      // re-renders it from the store, this editor may just not have applied it)
      const latest = valueRef.current
      rawRef.current = latest
      canonRef.current = canonical(latest)
    } else if (issueKey !== null) {
      const it = P.taskShown(issueKey)
      const latest = it && typeof it.description === 'string' ? it.description : ''
      rawRef.current = latest
      canonRef.current = canonical(latest)
    }
    // a discarded draft does not save once its upload finishes
    saveAfterUploadRef.current = false
    setDocFromText(ed, rawRef.current)
    // a discarded draft keeps no claim on the next text the server shows
    rebaseRef.current = false
    reapSessionUploads()
    refreshDirty()
    ed.commands.blur()
    const cm = commentRef.current
    if (cm?.onClose) cm.onClose() // edit-in-place closes on discard
  }

  useImperativeHandle(
    refHandle,
    () => ({
      getText: () => (editorRef.current ? serialize(editorRef.current) : rawRef.current),
      focus: () => {
        const ed = editorRef.current
        if (ed?.isEditable) ed.commands.focus('end')
      },
    }),
    [],
  ) // eslint-disable-line

  /* Reconcile the doc with the latest committed prop. A held echo must land
     as soon as holding it stops being justified, so this runs on prop
     echoes, on focus leaving the editor, and when an undo turns the draft
     clean again — not just on prop changes. */
  const valueRef = useRef(value)
  valueRef.current = value
  const reconcile = () => {
    const ed = editorRef.current
    const val = valueRef.current
    // a commit in flight paints its text optimistically, and a refusal
    // rolls it back; neither echo may move the baseline under the draft
    if (!ed || ed.isDestroyed || sendingRef.current || val === rawRef.current) return
    const canon = canonical(val)
    const text = serialize(ed)
    if (rebaseRef.current) {
      // a kept draft: the text shown is the refused save's own paint until
      // the rollback, then the server's text, which becomes the baseline
      if (text === canon) return
      rebaseRef.current = false
      rawRef.current = val
      canonRef.current = canon
      committedDocRef.current = ed.schema.nodeFromJSON(astToDoc(parseMd(val)))
      refreshDirty()
      return
    }
    if (text === canon) {
      // doc already matches (finishUpload patched both sides) — just advance
      rawRef.current = val
      canonRef.current = canon
      committedDocRef.current = ed.state.doc
      sessionUploadsRef.current = sessionUploadsRef.current.filter((id) => !val.includes(id))
      refreshDirty()
      return
    }
    if (ed.isFocused || (dirtyRef.current && text !== canonRef.current)) return
    setDocFromText(ed, val)
    rawRef.current = val
    canonRef.current = canon
    sessionUploadsRef.current = sessionUploadsRef.current.filter((id) => !val.includes(id))
    refreshDirty()
  }
  const reconcileRef = useRef(reconcile)
  reconcileRef.current = reconcile

  // remote echo reconciliation — the editor no longer unmounts on updates
  useEffect(() => {
    reconcileRef.current()
  }, [value, editor])

  /* A growing field must not push its own bottom out of the pane.
     The composer is the LAST thing inside the task window's spine scroller
     (deviation #71 — the box comes up to the conversation), so every line you
     add makes that scroller taller and slides the field's floor — the caret,
     and the Save bar under it — below the visible edge. You then had to
     scroll the pane by hand to see what you were typing.
     Only ever when it is actually cut off (`over > 0`), so reading back up
     the thread mid-draft is never yanked away, and only the overflow plus a
     small margin, never a scroll-to-bottom: the point is to keep the floor
     just in view, not to take the scroller somewhere. Inside a capped field
     the text is its own scroll box between the two rows (.mdscroll) and
     ProseMirror keeps the caret in view there itself: nothing is painted over
     that box, so what it can scroll to is exactly what is visible. */
  const keepFloorInView = () => {
    const el = wrapRef.current
    if (!el) return
    const box = (el.closest('.descfield, .mdeditfield') as HTMLElement | null) || el
    // the nearest scrolling ancestor ABOVE the field — the text's own scroll
    // is internal and ProseMirror's
    let n = box.parentElement
    while (n) {
      const oy = getComputedStyle(n).overflowY
      if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) break
      n = n.parentElement
    }
    if (!n) return
    const over = box.getBoundingClientRect().bottom - n.getBoundingClientRect().bottom
    if (over > 0) n.scrollBy(0, over / appScale() + 8)
  }
  const keepFloorRef = useRef(keepFloorInView)
  keepFloorRef.current = keepFloorInView

  // the Save/Discard bar tracks every doc change (typing, node-view patches);
  // a change landing back on the committed doc (undo) may unblock a held echo
  useEffect(() => {
    if (!editor) return
    let counting: ReturnType<typeof setTimeout> | undefined
    const onUpd = () => {
      refreshDirtyRef.current()
      if (!dirtyRef.current) reconcileRef.current()
      // after the browser has laid the new line out, not before it
      if (editor.isFocused) requestAnimationFrame(() => keepFloorRef.current())
      clearTimeout(counting)
      counting = setTimeout(() => {
        if (!editor.isDestroyed) setCount(trimMarkdown(serialize(editor)).length)
      }, COUNT_DELAY_MS)
    }
    editor.on('update', onUpd)
    return () => {
      clearTimeout(counting)
      editor.off('update', onUpd)
    }
  }, [editor])

  // caret inside a link opens the destination popover (Open/Edit/Remove);
  // it closes itself as soon as the selection leaves the link
  useEffect(() => {
    if (!editor) return
    const onSel = () => {
      const pop = linkPopRef.current
      if (editor.state.selection.empty && editor.isFocused && editor.isActive('link')) {
        if (!pop) openLinkPopoverRef.current()
      } else if (pop) {
        // any selection movement dismisses a stale popover (typing in its
        // inputs never touches the PM selection, so it stays while in use)
        setLinkPop(null)
      }
    }
    editor.on('selectionUpdate', onSel)
    return () => {
      editor.off('selectionUpdate', onSel)
    }
  }, [editor])

  // A fixed popover does not travel with its anchor, so close it rather than
  // leave it stranded pointing at nothing — the same answer AnchoredPop gives,
  // once a scroll moved the caret it points at (scrollStrands): the browser
  // also scrolls panes by itself as rows change, in a page behind too, and
  // lowers the text's own scroll when an image above it draws shorter.
  // Capture phase, or the inner scrollers (the field itself, the spine, a
  // modal body) never reach the listener: scroll does not bubble.
  // An edit of the document while the pop is open, such as a finished
  // upload replacing its placeholder above, moves the position with it.
  useEffect(() => {
    if (!linkPop) return
    const close = () => setLinkPop(null)
    const scrolled = (e: Event) => {
      if (scrollStrands(e.target, linkPop.opened)) close()
    }
    const edited = ({ transaction }: EditorEvents['transaction']) => {
      linkAt.current = transaction.mapping.map(linkAt.current)
    }
    window.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', close)
    editor?.on('transaction', edited)
    return () => {
      window.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', close)
      editor?.off('transaction', edited)
    }
  }, [linkPop, editor])

  // upload completion routing + discard-reap on unmount / issue switch
  useEffect(() => {
    const ed = editor
    const uuid = taskUuid
    if (!ed || !uuid) return
    const entry = (src: string, repl: UploadedImage | null, org?: string): boolean => {
      if (!uploadPlaceholders.current.delete(src)) return false
      const tr = settleImages(ed.state, new Map([[src, repl]]))
      imageChanges.current.set(src, tr ? repl : null)
      if (tr && repl) {
        sessionUploadsRef.current.push(repl.attId)
        if (org) uploadOrgsRef.current.set(repl.attId, org)
      }
      if (tr) ed.view.dispatch(tr.setMeta('addToHistory', false))
      if (!uploadPlaceholders.current.size) {
        lockForUpload(ed, false)
        if (saveAfterUploadRef.current) {
          saveAfterUploadRef.current = false
          void saveAndClose()
        }
      }
      return !!tr
    }
    liveEditors.set(uuid, entry)
    return () => {
      if (liveEditors.get(uuid) === entry) liveEditors.delete(uuid)
      // an unmount (modal closed, issue deleted remotely) drops any unsaved
      // draft — say so, since only the Save button persists now, unless the
      // person chose Discard in the close's question
      if (dirtyRef.current && !draft.chosen()) toast('Unsaved description changes discarded')
      reapRef.current()
    }
    // by the task, so a handle that moves keeps the routing and the draft
  }, [taskUuid, editor])

  // comment mode has no upload plumbing, but the same unmount contract: a
  // dirty draft (typed composer, half-edited comment) dies with the editor
  // (modal closed, comment deleted remotely), so say so, unless the person
  // chose Discard in the close's question. A draft still being sent may yet
  // be saved, so commit says so only after a refusal.
  useEffect(() => {
    closedRef.current = false
    return () => {
      closedRef.current = true
      if (isComment && dirtyRef.current && !sendingRef.current && !draft.chosen())
        toast('Unsaved comment discarded')
    }
  }, [isComment])

  /* ---- images -------------------------------------------------------------- */

  const addImages = (files: File[]) => {
    const ed = editorRef.current
    if (!ed?.isEditable || uploadPlaceholders.current.size) return
    if (isComment) {
      toast('Attach images to the task instead of the comment.')
      return
    }
    // the task's uuid, which an upload follows if the task's handle moves:
    // the workspace's task, or the one the window shows from its own answer,
    // and its organization, which its uploads' removal reaches
    const shown = issueKey === null ? undefined : P.taskShown(issueKey)
    const uuid = shown?.uuid
    const org = shown?.org
    if (!uuid) {
      toast('Create the task before adding images.')
      return
    }
    // While the window's own answer of the task is not current, a save
    // waits (commit), and so does an image. It says why before a
    // placeholder goes in, which the upload would take out again.
    if (issueKey !== null && P.refuseStaleEdit(issueKey)) return
    // One at a time. Every placeholder is inserted up front (below) so the
    // document looks right immediately, but the decodes are chained: eight
    // 12 MP phone photos dropped together would otherwise hold eight
    // full-resolution bitmaps AND eight canvas backing stores live at once —
    // hundreds of MB — and land eight drawImage calls on the main thread back
    // to back. On a constrained tab those decodes fail, which silently falls
    // back to uploading the originals: the feature defeating itself.
    // Uploads can outlive the editor. Hold through compression, queued files,
    // and each completion's description patch, even after it unmounts.
    const releaseUpdate = beginUpdateBlock()
    let queue: Promise<unknown> = Promise.resolve()
    for (const f of files) {
      const src = `uploading:${crypto.randomUUID().slice(0, 8)}`
      uploadPlaceholders.current.add(src)
      ed.commands.insertContent({ type: 'image', attrs: { src, alt: 'Uploading image…' } })
      // the placeholder goes in FIRST: re-encoding a large paste takes a
      // moment and the caret should not wait on it. Naming happens after, so
      // the name and the alt text describe the file that is actually stored
      // (a pasted PNG leaves here as .webp) rather than the clipboard's.
      queue = queue
        .then(() => compressImage(f))
        .then(async (c) => {
          // clipboard images are all called "image.png" — give them a real name
          const generic = !c.name || /^image\.\w+$/i.test(c.name)
          const ext = (c.type.split('/')[1] || 'png').replace(/[^\w]/g, '')
          const name = generic
            ? `pasted-image-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${ext}`
            : c.name
          const file = generic ? new File([c], name, { type: c.type }) : c
          // at most 60 code points, so a long file name adds little to the
          // description's length
          const alt = [...name.replace(/[[\]()\n\\]/g, '_')].slice(0, 60).join('')
          const key = P.shownHandleOf(uuid, org)
          const attId = key ? await P.addAttachment(key, file, { inline: true, org }) : null
          return { attId, alt }
        })
        .then(
          ({ attId, alt }) => finishUpload(uuid, org, src, attId, alt),
          () => {
            finishUpload(uuid, org, src, null, '')
            toast("Couldn't upload the image. Please try again.")
          },
        )
    }
    setLinkPop(null)
    setHeadMenu(false)
    lockForUpload(ed, true)
    void queue.finally(releaseUpdate)
  }
  const addImagesRef = useRef(addImages)
  addImagesRef.current = addImages

  /* ---- focus / keys ---------------------------------------------------------- */

  const onFocusOut = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null
    if (next && wrapRef.current?.contains(next)) return
    // the link popover is portaled to <body> to escape the field's overflow
    // clip, and its URL input deliberately TAKES focus — containment against
    // the wrapper alone would read that as a focus-out and close the popover
    // the instant it opened
    if (next instanceof Element && next.closest('[data-mdpop]')) return
    // popovers close with focus; the draft itself stays until Save/Discard
    setHeadMenu(false)
    setLinkPop(null)
    reconcile() // a clean editor catches up with any echo held while focused
  }

  /* The steps Escape takes in the text and on the controls alike: an open
     link popover or heading menu closes, a changed draft asks before it
     reverts, and a comment in edit mode leaves it. Returns whether a step
     took the key. */
  const escapeStep = () => {
    const ed = editorRef.current
    if (linkPopRef.current) {
      setLinkPop(null)
      ed?.commands.focus()
      return true
    }
    if (headMenu) {
      setHeadMenu(false)
      return true
    }
    if (sendingRef.current) return true
    if (ed && dirtyRef.current) {
      // a stray Escape must not throw a draft away unasked; the Discard
      // changes button stays the one-press way
      closeOrAsk([draft], revert, null)
      return true
    }
    if (commentRef.current?.onClose) {
      // edit-in-place: Esc exits edit mode even when clean, and the modal
      // only closes from the read view
      revert()
      return true
    }
    if (onCloseDescription) {
      onCloseDescription(descriptionHistory)
      return true
    }
    return false
  }

  /* Escape from the editor's controls. With no step to take, a clean editor
     blurs and the key bubbles on, so the modal closes. One pressed inside
     the text arrives with its default prevented (ProseMirror takes Escape)
     and was handled there (escapeTextRef). One that ends an input method's
     composition is the input method's: ProseMirror leaves it alone, and it
     stops here so the window does not close either. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    if (e.key !== 'Escape' || e.defaultPrevented || hasTooltip()) return
    if (escapeStep()) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    editorRef.current?.commands.blur() // clean: let it bubble; the modal closes
  }
  /* Escape inside the text, after ProseMirror's own handlers (an @-mention
     list closes first). It takes the same steps; with none to take, a clean
     editor only blurs, so the next Escape reaches the window. A tooltip,
     open or closing, takes this one and passes it on (passEscapeOn). */
  escapeTextRef.current = () => {
    if (hasTooltip()) return false
    if (!escapeStep()) editorRef.current?.commands.blur()
    return true
  }

  /* ---- formatting toolbar ---------------------------------------------------- */

  const active = useEditorState({
    editor,
    selector: (ctx) => {
      const ed = ctx.editor
      if (!ed) return null
      const list = findParentNode((node) => node.type.isInGroup('list'))(ed.state.selection)
      const item = list?.node.firstChild?.type.name
      return {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        strike: ed.isActive('strike'),
        code: ed.isActive('code'),
        link: ed.isActive('link'),
        quote: ed.isActive('blockquote'),
        list: list?.node.type.name,
        item,
        canIndent: !!item && ed.can().sinkListItem(item),
        table: isInTable(ed.state),
        summary: ed.isActive('detailsSummary'),
        codeBlock: ed.isActive('codeBlock'),
        h1: ed.isActive('heading', { level: 1 }),
        h2: ed.isActive('heading', { level: 2 }),
        h3: ed.isActive('heading', { level: 3 }),
      }
    },
  })

  const swallow = (e: React.MouseEvent) => e.preventDefault() // keep focus + selection in the editor
  const inlineOnly = active?.table || active?.summary
  const btn = (
    title: string,
    on: boolean | undefined,
    onClick: () => void,
    child: React.ReactNode,
    className = '',
    disabled = false,
  ) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={`text-text-1 aria-pressed:bg-primary-soft ${className}`}
      title={title}
      aria-label={title}
      aria-pressed={on}
      disabled={formattingLocked || disabled}
      onMouseDown={swallow}
      onClick={onClick}
    >
      {child}
    </Button>
  )
  const chain = () => editorRef.current!.chain().focus()
  // Tiptap's focus command can short-circuit while the DOM still has focus on
  // the body. The editor must own Escape after a toolbar action.
  const focusEditor = () => editorRef.current?.view.focus()
  const styleOption = (
    label: string,
    symbol: string,
    selected: boolean | undefined,
    apply: (ed: Editor) => boolean,
  ) => (
    <Button
      key={label}
      type="button"
      noTooltip
      variant="ghost"
      size="sm"
      className="w-full justify-start aria-pressed:bg-primary-soft"
      aria-pressed={selected}
      onClick={() => {
        if (!editor) return
        applyingStyle.current = true
        setHeadMenu(false)
        apply(editor)
        focusEditor()
      }}
    >
      <span aria-hidden className="w-5 text-center font-mono text-xs">
        {symbol}
      </span>
      {label}
    </Button>
  )
  const openLinkFromToolbar = () => {
    focusEditor() // the view-mode popover has no input to take focus for us
    openLinkPopover()
  }
  // "Text" is pressed for a plain paragraph only: a bare !h1 && !h2 && !h3 is
  // also true inside a quote or a list item, and while `active` is still null
  const plainBlock =
    !!active &&
    !active.h1 &&
    !active.h2 &&
    !active.h3 &&
    !active.codeBlock &&
    !active.quote &&
    !active.list &&
    !inlineOnly

  const applyLink = () => {
    const ed = editorRef.current
    const url = (linkUrlRef.current?.value || '').trim()
    const pop = linkPopRef.current
    if (!ed || !pop) return
    setLinkPop(null)
    if (!url) {
      ed.commands.focus()
      return
    }
    if (pop.mode === 'view' || !('withText' in pop) || !pop.withText) {
      ed.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    } else {
      const label = (linkTextRef.current?.value || '').trim() || url
      ed.chain()
        .focus()
        .insertContent({
          type: 'text',
          text: label,
          marks: [{ type: 'link', attrs: { href: url } }],
        })
        .unsetMark('link')
        .run()
    }
  }

  const preventDrop = uploading ? (event: React.DragEvent) => event.preventDefault() : undefined
  return (
    <div
      ref={wrapRef}
      className="mdwrap"
      onBlur={onFocusOut}
      onKeyDown={onKeyDown}
      onDragOver={preventDrop}
      onDrop={preventDrop}
    >
      {/* The formatting row is permanent and sits above the text — it
          replaced the selection bubble (deviation #71), so it has to work with
          nothing selected at all. It lives INSIDE wrapRef on purpose: onFocusOut
          bails only for a focus target the wrapper contains, and the mousedown
          swallow — on the row itself as well as on each button, so the dead
          space between them cannot collapse the selection either — is what
          keeps the caret alive across a press. It never scrolls with the text:
          in a capped field the text scrolls beneath it in its own box, and in
          an uncapped one (the create dialog, an edited comment) the whole field
          moves with the surrounding scroller. Buttons are grouped so a wrap
          moves a whole cluster down rather than orphaning one glyph. */}
      {editor && (
        <div
          className="mdtoolbar"
          data-mdtoolbar
          role="toolbar"
          aria-label="Formatting"
          onMouseDown={swallow}
        >
          <span className="mdgroup">
            <Popover
              open={headMenu && !inlineOnly}
              onOpenChange={(open) => {
                if (open) setLinkPop(null)
                setHeadMenu(open)
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="w-auto gap-1 px-1.5 text-text-1 aria-expanded:bg-primary-soft aria-pressed:bg-primary-soft"
                  title="Text style"
                  aria-label="Text style"
                  aria-pressed={active?.h1 || active?.h2 || active?.h3 || active?.codeBlock}
                  disabled={formattingLocked || inlineOnly}
                >
                  <span className="[font-size:var(--fs-sm)]">Aa</span>
                  <DropdownChevron />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                data-mdpop
                aria-label="Text style"
                align="start"
                collisionPadding={8}
                className="z-[120] flex max-h-[var(--popover-available-height)] w-max flex-col overflow-y-auto p-1"
                onCloseAutoFocus={(event) => {
                  if (applyingStyle.current) event.preventDefault()
                  applyingStyle.current = false
                }}
              >
                {styleOption('Text', '¶', plainBlock, (ed) => ed.commands.setParagraph())}
                {([1, 2, 3] as const).map((level) =>
                  styleOption(`Heading ${level}`, `H${level}`, active?.[`h${level}`], (ed) =>
                    ed.commands.toggleHeading({ level }),
                  ),
                )}
                {styleOption('Code block', '```', active?.codeBlock, (ed) =>
                  ed.commands.toggleCodeBlock(),
                )}
              </PopoverContent>
            </Popover>
            <DescBlockMenu
              editor={editor}
              disabled={formattingLocked}
              onOpen={() => {
                setHeadMenu(false)
                setLinkPop(null)
              }}
            />
          </span>
          <span className="mdgroup">
            {btn(`Bold (${MOD}B)`, active?.bold, () => chain().toggleBold().run(), <b>B</b>)}
            {btn(`Italic (${MOD}I)`, active?.italic, () => chain().toggleItalic().run(), <i>I</i>)}
            {btn(
              `Strikethrough (${MOD}Shift+X)`,
              active?.strike,
              () => chain().toggleStrike().run(),
              <s>S</s>,
            )}
          </span>
          <span className="mdgroup">
            {btn(
              `Link (${MOD}K)`,
              active?.link,
              openLinkFromToolbar,
              <Icon name="link" size={16} />,
            )}
            {btn(
              'Quote',
              active?.quote,
              () => chain().toggleBlockquote().run(),
              <span className="[font-size:var(--fs-md)] [font-weight:700] [line-height:10px] [height:10px]">
                ”
              </span>,
              '',
              inlineOnly,
            )}
            {btn(
              `Inline code (${MOD}E)`,
              active?.code,
              () => chain().toggleCode().run(),
              <span className="!font-mono [font-size:var(--fs-xs)]">{'</>'}</span>,
            )}
          </span>
          <span className="mdgroup">
            {btn(
              'Bulleted list',
              active?.list === 'bulletList',
              () => chain().toggleBulletList().run(),
              <Icon name="list" size={16} />,
              '',
              inlineOnly,
            )}
            {btn(
              'Numbered list',
              active?.list === 'orderedList',
              () => chain().toggleOrderedList().run(),
              <span className="!font-mono [font-size:var(--fs-xs)]">1.</span>,
              '',
              inlineOnly,
            )}
            {btn(
              'Checklist',
              active?.list === 'taskList',
              () => chain().toggleTaskList().run(),
              <ListChecks />,
              '',
              inlineOnly,
            )}
          </span>
          {active?.item && (
            <span className="mdgroup">
              {btn(
                'Outdent',
                undefined,
                () => chain().command(outdent).run(),
                <ListIndentDecrease />,
              )}
              {btn(
                'Indent',
                undefined,
                () => chain().sinkListItem(active.item).run(),
                <ListIndentIncrease />,
                '',
                !active.canIndent,
              )}
            </span>
          )}
        </div>
      )}
      <div className={uploading ? 'relative flex min-h-0 flex-1 flex-col' : 'contents'}>
        <EditorContent
          editor={editor}
          className={cn('mdscroll', uploading && 'blur-xs')}
          inert={uploading}
        />
        {uploading && (
          <div
            ref={uploadStatus}
            role="status"
            tabIndex={-1}
            className="absolute inset-0 -mx-(--mdpad-x) grid cursor-default select-none place-items-center bg-background/80 text-base font-semibold text-text-1"
          >
            Uploading file
          </div>
        )}
      </div>
      {onCloseDescription && !dirty && !sending && (
        <div className="mdactions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onCloseDescription(descriptionHistory)}
          >
            Done
          </Button>
        </div>
      )}
      {(comment && !comment.reset
        ? true
        : (isComment || issueKey !== null) && (dirty || sending)) && (
        <div className="mdactions animate-in fade-in zoom-in-95" data-mdactions>
          {nearLimit(limit, count) && (
            <span
              data-limit-count={count > limit.max ? 'over' : 'near'}
              className={cn(
                'mr-auto text-xs tabular-nums',
                count > limit.max ? 'text-danger' : 'text-text-3',
              )}
            >
              {countText(limit, count)}
              {count > limit.max && <span className="sr-only"> {limitSentence(limit)}</span>}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-control-sm [font-size:var(--fs-sm)]"
            title="Discard changes (Esc)"
            disabled={sending}
            onClick={() => {
              revert()
              onCloseDescription?.()
            }}
          >
            Discard changes
          </Button>
          <Button
            type="button"
            className="h-control-sm [font-size:var(--fs-sm)] [font-weight:600] [background:var(--primary)] [border-color:var(--primary)] [color:#fff]"
            title={comment ? undefined : 'Save description'}
            // off while the counted text is over the cap; commit refuses a
            // save of a text counted before the last keystrokes
            disabled={sending || count > limit.max}
            onClick={() => {
              if (onCloseDescription && !uploading) focusEditor()
              void saveAndClose()
            }}
          >
            {sending && !isComment ? 'Saving…' : 'Save'}
          </Button>
        </div>
      )}
      {/* Portaled to <body>, not left in the wrapper: .descfield clips, the
          text's own scroll box (.mdscroll) clips on both axes,
          and the task window's card carries a transform — which would capture
          a position:fixed child left inside it. React still routes events
          through the tree above, so wrapRef's onKeyDown/onBlur keep working,
          and [data-mdpop] rides the portaled node for ModalShell's Escape
          gate to find. */}
      {linkPop &&
        createPortal(
          <div
            className="mdmenu animate-in fade-in zoom-in-95 [min-width:230px] [padding:8px]"
            data-mdpop
            role="dialog"
            aria-label="Link"
            style={{ top: linkPop.y, left: linkPop.x }}
          >
            {linkPop.mode === 'view' ? (
              <div className="[display:flex] [align-items:center] [gap:6px]">
                <HoverTooltip content={linkPop.href}>
                  <span className="[font-size:var(--fs-sm)] [color:var(--text-2)] [max-width:150px] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]">
                    {linkPop.href}
                  </span>
                </HoverTooltip>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="aria-pressed:bg-primary-soft"
                  title="Open link"
                  aria-label="Open link"
                  onMouseDown={swallow}
                  onClick={() => {
                    const href = sanitizeHref(linkPop.href)
                    if (href) window.open(href, '_blank', 'noopener')
                  }}
                >
                  <Icon name="link" size={16} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="aria-pressed:bg-primary-soft"
                  onMouseDown={swallow}
                  onClick={() => setLinkPop({ ...linkPop, mode: 'create', withText: false })}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="aria-pressed:bg-primary-soft"
                  title="Remove link"
                  aria-label="Remove link"
                  onMouseDown={swallow}
                  onClick={() => {
                    setLinkPop(null)
                    chain().extendMarkRange('link').unsetLink().run()
                  }}
                >
                  <Icon name="close" size={16} />
                </Button>
              </div>
            ) : (
              <div className="[display:flex] [flex-direction:column] [gap:6px]">
                <Input
                  ref={linkUrlRef}
                  autoFocus
                  placeholder="https://…"
                  defaultValue={linkPop.href ?? ''}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      applyLink()
                    }
                  }}
                  className="h-control-sm w-[220px] border-border-strong bg-surface-2 px-2 py-0 text-sm text-text-1"
                />
                {linkPop.withText && (
                  <Input
                    ref={linkTextRef}
                    placeholder="Text"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        applyLink()
                      }
                    }}
                    className="h-control-sm w-[220px] border-border-strong bg-surface-2 px-2 py-0 text-sm text-text-1"
                  />
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  )
})

/** Outer guard: a stored text longer than the parse cap (lib/md.ts
    MAX_PARSE, TEXT_MAX) renders read-only, because the parser's literal
    fallback must never round-trip through a commit, which would escape all
    of its Markdown. New writes cannot pass TEXT_MAX; a text saved before the
    cap is shortened over REST or MCP (internal/overCapRows.ts reports it). */
const DescEditor = forwardRef<DescEditorHandle, DescEditorProps>(function DescEditor(props, ref) {
  if (props.value.length > MAX_PARSE) {
    const onClose = props.comment?.onClose
    return (
      <div>
        <Markdown text={props.value} orgId={props.org} onOpenTask={props.onOpenTask} />
        <div className="[font-size:var(--fs-sm)] [color:var(--text-3)] [margin-top:6px] [font-style:italic]">
          This {props.comment ? 'comment' : 'description'} is too long to edit.
        </div>
        {/* edit-in-place must stay exitable: without this the row is stuck in
            edit mode (its own Edit/Delete buttons hide while editing) */}
        {onClose && (
          <div className="[display:flex] [justify-content:flex-end] [margin-top:8px]">
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm [font-size:var(--fs-sm)]"
              onClick={onClose}
            >
              Close
            </Button>
          </div>
        )}
      </div>
    )
  }
  return <DescEditorInner {...props} ref={ref} />
})

export default DescEditor
