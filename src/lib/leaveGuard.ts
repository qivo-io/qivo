import {
  createContext,
  type FocusEvent,
  type FormEvent,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { useUpdateBlocker } from './updateSafety'
import { useLatest } from './useLatest'

/* The warning before the page closes or reloads with work that is not saved.

   Nothing is saved locally, so closing the page loses a change the server
   has not confirmed and text typed into an editor that was never sent. The
   app's one `beforeunload` handler (installLeaveGuard) asks the browser to
   warn while either exists. Editors and uploads hold a lease while they
   have something unsent (holdUnsaved, useUnsaved). Convex's own warning is
   off (lib/convex.ts), because it misses writes made after the socket
   closed. The desktop app shows its own Leave or Stay dialog for the same
   warning (desktop/main.ts).

   A lease taken inside a window also counts in that window's UnsentScope,
   under a name such as "comment", so closing the window can ask before it
   throws the text away, or save it first (components/DiscardPrompt). */

const leases = new Set<symbol>()
// the leases of organization export saves (lib/orgExport.ts), so a
// sign-out can say what it would lose
const exportLeases = new Set<symbol>()
// set once the page leaves on purpose, after the person was told what it loses
let leaving = false
// when the page last heard beforeunload (pageLeaving)
let unloadAt = Number.NEGATIVE_INFINITY

/** How long after a beforeunload a failed request counts as cut off by the
    page's next load. WebKit 26.6 and Firefox 155 reject the session fetch
    right after it, before pagehide, well inside this time. */
export const LEAVING_MS = 1000

/** Whether a beforeunload came within LEAVING_MS: a request that fails now
    was most likely cut off by the page's own load, which is expected and
    no error to report. A page that stays counts as staying once that time
    has passed. */
export const pageLeaving = () => performance.now() - unloadAt < LEAVING_MS

/** Whether an editor or an upload holds something unsent. */
export const hasUnsaved = () => leases.size > 0

/** Holds a lease until the answered function is called. `kind` 'export'
    marks an organization export's save, which a sign-out names. */
export function holdUnsaved(kind?: 'export'): () => void {
  const lease = Symbol()
  leases.add(lease)
  if (kind === 'export') exportLeases.add(lease)
  return () => {
    leases.delete(lease)
    exportLeases.delete(lease)
  }
}

/** Whether the only unsent work is an organization export's save. */
export const onlyExportUnsaved = () => leases.size > 0 && exportLeases.size === leases.size

/** A holder's own save of its unsent text, which the close's question
    offers. `run` starts it as the holder's own button does, with that
    button's refusals and messages, and answers whether the text is saved
    or on its way as that button leaves it. The question runs each `run`
    once, however many leases carry it. `verb` is the button's word.
    `question` gives the question words of its own for this lease. */
export type UnsentSave = {
  run: () => boolean | Promise<boolean>
  verb: 'save' | 'send' | 'confirm'
  question?: OwnQuestion
}

/** A lease's own words in the question: its title, description and word
    for the Keep button while it is all the question asks about, and
    `among`, the sentence the question adds for it when it asks about
    other text too, given the word of the question's Save button, or null
    when the question offers none. */
export type OwnQuestion = {
  title: string
  body: string
  keep: string
  among: (verb: string | null) => string
}

/** The unsent text one window holds, so a close can ask first. A lease held
    in a window inside another one counts for both. */
export type UnsentScope = {
  /** What the window holds unsent, such as "comment", each name once. */
  held: () => string[]
  leaseIds: (what: string) => symbol[]
  /** The saves of the leases behind held, or null when one of them has none. */
  saves: () => UnsentSave[] | null
  /** The leases behind held whose save brings words of its own, each with
      its name. */
  questions: () => { what: string; question: OwnQuestion }[]
  /** Holds `what` until the answered function is called. `onDiscard` runs
      when a Discard on this window or one around it throws `what` away, for
      a holder that may outlive the close, so the text goes all the same. */
  hold: (what: string, onDiscard?: () => void, save?: UnsentSave, lease?: symbol) => () => void
  /** Lets the close the person chose to discard go ahead, which can land a
      moment later, after a history step: the window, and every window
      inside it, reports nothing for DISCARD_MS, or until a new lease
      begins. A window that stays open after all asks again from then on.
      Runs the leases' onDiscard. `how` is 'chosen' when the person chose
      Discard or a notice names what went, and 'unasked' for a close that
      goes ahead without the question, such as after the task was archived,
      whose editors still say what went. */
  discard: (how?: 'chosen' | 'unasked') => void
  /** Whether a Discard on this window or one around it is letting a close
      go ahead now, also while that close ends the window's leases. */
  discarded: () => boolean
  /** Whether that Discard was chosen (discard), so an editor that unmounts
      with the close says nothing more of its text. */
  chosen: () => boolean
}

/** How long a Discard lets the close it answered go ahead. */
export const DISCARD_MS = 1500

/** A window's scope, inside `parent` when the window opens in another. */
export function createUnsentScope(parent: UnsentScope | null = null): UnsentScope {
  const own = new Map<symbol, { what: string; onDiscard?: () => void; save?: UnsentSave }>()
  let discardedAt: number | null = null
  let chosenAt: number | null = null
  const lasts = (at: number | null) => at !== null && Date.now() - at < DISCARD_MS
  const discarded = () => lasts(discardedAt) || !!parent?.discarded()
  return {
    held: () => (discarded() ? [] : [...new Set([...own.values()].map((lease) => lease.what))]),
    leaseIds: (what) =>
      discarded() ? [] : [...own].flatMap(([id, lease]) => (lease.what === what ? [id] : [])),
    saves: () => {
      const saves: UnsentSave[] = []
      if (discarded()) return saves
      for (const { save } of own.values()) {
        if (!save) return null
        saves.push(save)
      }
      return saves
    },
    questions: () =>
      discarded()
        ? []
        : [...own.values()].flatMap(({ what, save }) =>
            save?.question ? [{ what, question: save.question }] : [],
          ),
    discarded,
    chosen: () => lasts(chosenAt) || !!parent?.chosen(),
    hold: (what, onDiscard, save, lease = Symbol()) => {
      own.set(lease, { what, onDiscard, save })
      discardedAt = null
      chosenAt = null
      // the window around runs it, as a Discard there throws `what` away too
      const outer = parent?.hold(what, onDiscard, save, lease)
      return () => {
        own.delete(lease)
        outer?.()
      }
    },
    discard: (how = 'chosen') => {
      if (!own.size) return
      discardedAt = Date.now()
      chosenAt = how === 'chosen' ? discardedAt : null
      for (const lease of Array.from(own.values())) lease.onDiscard?.()
    },
  }
}

/** The window whose scope the leases below it count in. */
export const UnsentScopeContext = createContext<UnsentScope | null>(null)

/** A scope for this component's window, inside the window around it. */
export function useUnsentScope() {
  const parent = useContext(UnsentScopeContext)
  const [scope] = useState(() => createUnsentScope(parent))
  return scope
}

/** Holds a lease while `unsaved` is true, for an editor with typed text it
    has not sent. `what` names the text in the window's question; null keeps
    the lease out of it, for a lease that only the page's close warns about.
    `within` holds it in a scope of the component's own inside the window's
    (useUnsentScope). `onDiscard` runs when the person chooses Discard for
    it (UnsentScope.hold). `save` and `verb` are the holder's own save
    (UnsentSave), which the question offers; `save` must keep its identity
    across renders (useLatest), or the lease begins again with each. */
export function useUnsaved(
  unsaved: boolean,
  what: string | null = 'text',
  within?: UnsentScope,
  onDiscard?: () => void,
  save?: UnsentSave['run'],
  verb: UnsentSave['verb'] = 'save',
) {
  const windowScope = useContext(UnsentScopeContext)
  const scope = within ?? windowScope
  const discarded = useLatest(() => onDiscard?.())
  useLayoutEffect(() => {
    if (!unsaved) return
    const release = holdUnsaved()
    const leave =
      what === null ? undefined : scope?.hold(what, discarded, save && { run: save, verb })
    return () => {
      release()
      leave?.()
    }
  }, [unsaved, scope, what, discarded, save, verb])
}

/** Lets the page leave without the warning, for a reload the person chose
    after Qivo said what it would lose, such as a confirmed sign-out. */
export function leaveDeliberately() {
  leaving = true
}

/** Warns before the page unloads while `unsaved()` holds, and notes each
    beforeunload for pageLeaving. Answers a function that removes the
    handler. */
export function installLeaveGuard(unsaved: () => boolean, win: Window = window) {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    unloadAt = performance.now()
    if (leaving || !unsaved()) return
    event.preventDefault()
    // older browsers show the warning only for a returnValue
    event.returnValue = ''
  }
  win.addEventListener('beforeunload', onBeforeUnload)
  return () => win.removeEventListener('beforeunload', onBeforeUnload)
}

/** Holds a lease from the person's first keystroke in a form until `reset`,
    for fields that keep typed text without a draft state of their own. Put
    `typed` on the form's `onInputCapture`. `held` says whether the lease is
    held. The text also holds back a version reload, which would otherwise
    stop at the close warning. `what` is as for useUnsaved, and so is
    `onDiscard`. */
export function useTypedUnsaved(what: string | null = 'text', onDiscard?: () => void) {
  const [typed, setTyped] = useState(false)
  useUnsaved(typed, what, undefined, onDiscard)
  useUpdateBlocker(typed)
  return { typed: () => setTyped(true), reset: () => setTyped(false), held: typed }
}

/** Props for an uncontrolled field that saves on blur and is keyed by its
    `saved` value. They hold a lease from the first keystroke until a blur
    leaves nothing unsent, which they check once the field's own blur
    handler has run. A blur keeps the lease while the field holds text the
    browser cannot read as a number (`validity.badInput`), which it reports
    as an empty value, and when the field still shows another value than
    the saved one and the save did not go out, either because `paused()`
    holds or because the field's handler refused the value and marked the
    field `aria-invalid`, such as a number out of range. A new saved value
    remounts the field and ends the draft, and the lease with it. A
    Discard puts the saved value back in the field, which can stay in the
    page, hidden, after the close (components/KeptView).
    `what` names the field in a window's question. The lease ends in the
    same task as the blur's check, so a close that left the field
    (DiscardPrompt) already finds it gone. `onReplaced` runs as a new saved
    value ends a draft, before the lease ends. The field's own save on blur
    gives a new saved value too, so the caller tells the cases apart, for
    example to say that the field's task went with the text. */
export function useFieldUnsaved(
  paused: () => boolean,
  saved: string,
  what = 'text',
  onReplaced?: () => void,
) {
  // the field typed in, for a Discard
  const typedIn = useRef<HTMLInputElement | null>(null)
  const { typed, reset, held } = useTypedUnsaved(what, () => {
    if (typedIn.current) typedIn.current.value = typedIn.current.defaultValue
    reset()
  })
  // a new saved value is the trigger, not a hidden page shown again, whose
  // effects run again (components/KeptView)
  const savedFor = useRef(saved)
  useLayoutEffect(() => {
    if (savedFor.current === saved) return
    savedFor.current = saved
    if (held) onReplaced?.()
    reset()
  }, [saved])
  return {
    onInput: (event: FormEvent<HTMLInputElement>) => {
      typedIn.current = event.currentTarget
      typed()
    },
    onBlurCapture: (event: FocusEvent<HTMLInputElement>) => {
      const field = event.currentTarget
      setTimeout(() => {
        if (field.validity.badInput) return
        const same =
          field.value === field.defaultValue ||
          (field.type === 'number' &&
            field.value.trim() !== '' &&
            field.defaultValue.trim() !== '' &&
            Number(field.value) === Number(field.defaultValue))
        // the handler's refusal mark has rendered by now, because React
        // commits a blur's state update before this timer runs
        const refused = field.getAttribute('aria-invalid') === 'true'
        if (same || (!paused() && !refused)) flushSync(reset)
      }, 0)
    },
  }
}
