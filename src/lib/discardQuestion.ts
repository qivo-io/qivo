import type { OwnQuestion, UnsentSave, UnsentScope } from '@/lib/leaveGuard'
import { OUT_OF_USE } from '@/lib/viewHidden'
import { currentLocale, messages, type TextKey } from '../i18n/text'

const t = messages('helpers')

/* The question before a window closes with text it has not sent.

   Nothing typed is kept anywhere, so closing a window that holds a comment,
   a title or another field's unsent text throws it away. Every close of
   such a window (its close button, Escape, a press outside it, Back, another
   task opened in it, a move elsewhere in the app) goes through closeOrAsk,
   which asks with Keep editing and Discard, and with Save when every text
   it names has a save of its own (UnsentSave). The editors' leases
   (lib/leaveGuard) say what each window holds. A lease can also stand for
   saved dates the person has not confirmed, a Roadmap planning session's
   (views/Roadmap.tsx), whose save brings the question's own words. One
   prompt, mounted once at the root, serves every window. */

// `field` is the field that held focus, which Keep editing returns to.
// `saves` is null when a text it names has no save of its own (savesIn).
// `own` holds the names in `what` whose lease brings words of its own.
type Ask = {
  what: string[]
  commentCount: number
  scopes: UnsentScope[]
  go: () => void
  saves: UnsentSave[] | null
  saved: (() => void) | null
  field: HTMLElement | null
  own: { what: string; question: OwnQuestion }[]
}

let asking: Ask | null = null
let saving = false
// ends the leases saveAndClose holds while its saves are awaited
let endSaving: (() => void) | null = null
// the field focus returns to once the question closes, unless Discard or a
// Save that ran the close
let returnTo: HTMLElement | null = null
// the last text field that had focus, for a close whose button press moved
// focus off it (DiscardPrompt records it through noteFocus)
let lastField: HTMLElement | null = null

/** Whether `el` takes typed text. */
export const typesText = (el: unknown): el is HTMLElement =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.matches(
      'textarea, input:not([type="button"], [type="checkbox"], [type="radio"], [type="submit"], [type="reset"], [type="file"])',
    ))
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}
const show = (next: Ask | null) => {
  if (next) returnTo = next.field
  asking = next
  saving = false
  endSaving?.()
  endSaving = null
  notify()
}
export const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const heldIn = (scopes: UnsentScope[]) => [...new Set(scopes.flatMap((scope) => scope.held()))]

/** The saves of what `scopes` hold, each once, or null when a text they
    hold has none. */
function savesIn(scopes: UnsentScope[]) {
  const all = new Map<UnsentSave['run'], UnsentSave>()
  for (const scope of scopes) {
    const saves = scope.saves()
    if (!saves) return null
    for (const save of saves) all.set(save.run, save)
  }
  return [...all.values()]
}

/** The leases of `scopes` that bring words of their own, each name once. */
function questionsIn(scopes: UnsentScope[]) {
  const all = new Map<string, OwnQuestion>()
  for (const scope of scopes)
    for (const { what, question } of scope.questions()) all.set(what, question)
  return [...all].map(([what, question]) => ({ what, question }))
}

/** Whether the question is open, for a window's own Escape and outside
    handlers, which must leave both to it. */
export const questionOpen = () => asking !== null

/** The dialog, window or pop `el` sits in. */
const layerOf = (el: Element) =>
  el.closest('[role="dialog"], [role="alertdialog"], [data-modal-shell], [data-task-scrim]')

/** The field Keep editing returns focus to: the focused one when it takes
    text, else the last text field, if it is in the same layer as the
    focused element, such as the window whose close button took focus. */
function returnFieldFor(focused: HTMLElement | null) {
  if (typesText(focused)) return focused
  const last = lastField
  if (
    last?.isConnected &&
    !last.closest(OUT_OF_USE) &&
    (!focused || focused === document.body || layerOf(last) === layerOf(focused))
  )
    return last
  return focused
}

/** Runs `then` once React has rendered what the current task scheduled:
    two macrotasks, so a render a timer of the first one posts commits. */
const afterRenders = (then: () => void) => setTimeout(() => setTimeout(then, 0), 0)

const draftLabels = new Map<string, TextKey<'helpers'>>([
  ['text', 'draftText'],
  ['comment', 'draftComment'],
  ['title', 'draftTitle'],
  ['reason', 'draftReason'],
  ['name', 'draftName'],
  ['email', 'draftEmail'],
  ['address', 'draftAddress'],
  ['team name', 'draftTeamName'],
  ['label name', 'draftLabelName'],
  ['milestone name', 'draftMilestoneName'],
  ['organization name', 'draftOrganizationName'],
  ['attachment size', 'draftAttachmentSize'],
  ['plannable hours', 'draftPlannableHours'],
  ['review time', 'draftReviewTime'],
  ['remaining hours', 'draftRemainingHours'],
  ['description', 'draftDescription'],
  ['note', 'draftNote'],
  ['background image', 'draftBackgroundImage'],
  ['token name', 'draftTokenName'],
  ['agent name', 'draftAgentName'],
  ['key name', 'draftKeyName'],
  ['task', 'draftTask'],
])

export function unsentList(what: readonly string[], { commentCount = 0, unsent = false } = {}) {
  const locale = currentLocale()
  const labels = what.map((field, index) => {
    const key = draftLabels.get(field)
    const markUnsent = unsent && index === 0
    if (field === 'comment' && commentCount > 1)
      return t(markUnsent ? 'draftUnsentComments' : 'draftComments', { count: commentCount })
    const label = key ? t(key) : field
    return markUnsent ? t('draftUnsentField', { field: label }) : label
  })
  return labels.length
    ? new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale).format(labels)
    : t('draftText')
}

/** Runs `go`, the close of the windows `scopes` belong to, at once while
    they hold no unsent text, and answers true. Otherwise answers false and
    leaves the focused field, as a press on a close button would, so a field
    that saves when it loses focus saves and ends its lease. Once that has
    rendered it runs `go` if nothing is left, or asks the person and runs it
    only after Discard, or after a Save that left nothing unsent. `saved`
    runs in place of `go` after such a Save. Null keeps everything as it is
    and returns focus to the field, for a question whose Discard only clears
    the text, as Escape in an editor asks. While the question waits for its
    saves, it answers false and runs nothing. */
export function closeOrAsk(
  scopes: readonly (UnsentScope | null | undefined | false)[],
  go: () => void,
  saved: (() => void) | null = go,
): boolean {
  if (saving) return false
  const live = scopes.filter((scope): scope is UnsentScope => !!scope)
  if (!heldIn(live).length) {
    go()
    return true
  }
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const field = returnFieldFor(focused)
  focused?.blur()
  afterRenders(() => {
    const what = heldIn(live)
    if (!what.length) return go()
    const commentCount = new Set(live.flatMap((scope) => scope.leaseIds('comment'))).size
    show({
      what,
      commentCount,
      scopes: live,
      go,
      saves: savesIn(live),
      saved,
      field,
      own: questionsIn(live),
    })
  })
  return false
}

/** The open question, or null. */
export const currentQuestion = () => asking

/** Whether the open question waits for the saves its Save started. */
export const questionSaving = () => saving

/** Records `target` as the last text field, if it takes text. */
export function noteFocus(target: EventTarget | null) {
  if (typesText(target)) lastField = target
}

/** Closes the question. Unless Discard, or a Save that ran the close,
    closed it, focus then goes back to the field it was asked from
    (takeReturnField). */
export const closeQuestion = () => show(null)

/** The field focus returns to once the question closes, at most once. */
export function takeReturnField() {
  const field = returnTo
  returnTo = null
  return field
}

/** Discards the text `ask` was about and runs its close. */
export function discardAndClose(ask: Ask) {
  for (const scope of ask.scopes) scope.discard()
  returnTo = null
  show(null)
  ask.go()
}

/** Starts the saves `ask` offers, and waits for their answers with the
    question open. Once every one saved and the answers have rendered, it
    runs `ask.saved` if the windows hold nothing more. Otherwise, as after
    a refusal, which the holder's own message explains, the question closes
    and focus goes back to the field. A question closed meanwhile, as by
    Keep editing, ends it, and the saves go on without a close. */
export function saveAndClose(ask: Ask) {
  if (asking !== ask || saving || !ask.saves) return
  saving = true
  // A save on its way ends its holder's lease. These hold the windows until
  // the answers, so a Back meanwhile is refused as before the Save.
  const holds = ask.scopes.map((scope) => scope.hold(ask.what[0]))
  endSaving = () => {
    for (const release of holds) release()
  }
  notify()
  const settle = (allSaved: boolean) =>
    afterRenders(() => {
      if (asking !== ask) return
      endSaving?.()
      endSaving = null
      if (!allSaved || heldIn(ask.scopes).length || !ask.saved) return show(null)
      returnTo = null
      show(null)
      ask.saved()
    })
  void Promise.all(ask.saves.map((save) => save.run())).then(
    (answers) => settle(answers.every(Boolean)),
    () => settle(false),
  )
}
