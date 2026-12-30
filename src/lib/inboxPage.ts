/* What the Inbox list (panels/Inbox.tsx) asks inbox.page and says about
   its answer, kept out of the panel so it stays pure: the page's
   arguments from the filters, the batch the page engine shows
   (lib/pagedList.ts usePagedPages), and the sentences of the notes and of
   the line that ends a page (components/pageFold.tsx PageFold), each only
   where the answer says it (convex/model/inboxPage.ts header). Nothing
   here filters, searches, sorts or counts rows. The server applies the
   order, the filters and the search before it cuts the page. Types come
   from inbox.page, so the list follows the server's answer. It imports
   nothing from the store. */

import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../convex/_generated/api'
import { currentLocale, messages } from '../i18n/text'

const t = messages('inbox')

/** One answer of inbox.page. */
export type InboxPageAnswer = FunctionReturnType<typeof api.inbox.page>
/** One row of it, a task group. */
export type InboxPageRow = InboxPageAnswer['rows'][number]
/** A kind of message, as the kind filter names it. */
export type InboxKind = InboxPageRow['kinds'][number]

export const KIND_LABELS: Record<InboxKind, string> = {
  get mention() {
    return t('mention')
  },
  get comment() {
    return t('comment')
  },
  get change() {
    return t('change')
  },
}

export type InboxFilters = {
  order: 'newest' | 'oldest'
  unreadOnly: boolean
  showSnoozed: boolean
  kinds: readonly InboxKind[]
  search: string
}

/** inbox.page's arguments for the page after `after` (null for the first)
    under `f`, in a fixed key order with empty fields left out, the kinds
    sorted and each once and the search only when it is not blank. It
    never sends `through`, since the list reads the page on screen open
    and moves Next at its live `next`. */
export function inboxArgs(f: InboxFilters, after: string | null) {
  const search = f.search.trim()
  return {
    order: f.order,
    unread_only: f.unreadOnly,
    include_snoozed: f.showSnoozed,
    kinds: [...new Set(f.kinds)].sort(),
    ...(search === '' ? {} : { search }),
    ...(after === null ? {} : { after }),
  }
}

/** The page an answer holds, or null for one that holds nothing to show
    and cannot say the Inbox is empty, which the engine shows as `held`:
    no rows, no `next`, and a seat whose messages are being prepared or a
    group a check left out. A stopped answer with no rows and a `next`
    stays a page, which pageEnd ends with Next. The page is the engine's
    batch (lib/pagedList.ts ListBatch). */
export function inboxBatch(
  answer: InboxPageAnswer,
): { rows: readonly InboxPageRow[]; next: string | null; stopped: boolean } | null {
  if (
    answer.rows.length === 0 &&
    answer.next === null &&
    (answer.not_ready.length > 0 || answer.unchecked)
  )
    return null
  return { rows: answer.rows, next: answer.next, stopped: answer.stopped }
}

export function inboxList(parts: readonly string[]): string {
  const language = currentLocale()
  return new Intl.ListFormat(language === 'en' ? 'en-GB' : language).format(parts)
}

/** The note for the seats whose messages the page leaves out while they
    are prepared, naming each organization by `nameOf`, or null for none. */
export function notReadyLine(
  answer: Pick<InboxPageAnswer, 'not_ready'> | null,
  nameOf: (org: string) => string,
): string | null {
  if (answer === null || answer.not_ready.length === 0) return null
  return t('preparing', { orgs: inboxList(answer.not_ready.map(nameOf)) })
}

/** What an answer with no rows says, and whether Retry shows beside it
    (components/pageFold.tsx HeldLine). */
type InboxHeldLine = { line: string; retry: boolean }

/** The sentences of a page's end (components/pageFold.tsx PageWords). */
type InboxWords = {
  loading: string
  failed: string
  none: string
  empty: string
  nomore: string
  stopped: string
  stoppedEmpty: string
  stuck: string
}

/** What an answer with no rows says in place of the page (`held`), its
    notes as one line, with Retry, which reads the page again. */
export function heldLine(
  answer: Pick<InboxPageAnswer, 'not_ready' | 'unchecked'> | null,
  nameOf: (org: string) => string,
): InboxHeldLine {
  const lines = [notReadyLine(answer, nameOf), answer?.unchecked ? t('unchecked') : null].filter(
    (line): line is string => line !== null,
  )
  return { line: lines.join(' ') || t('loadFailed'), retry: true }
}

/**
 * The sentences that end a page of the Inbox (PageFold), from the answer
 * on screen. A page the read budget stopped says how far back it looked,
 * or for Oldest first up to when, at `checked_to` written by `timeOf`, and
 * that Next looks further; one that cannot say how far, as when no group
 * it examined passed the kind filter and the access check, says it looked
 * through part of the Inbox. With a search it says it searched. A stopped
 * page with no rows says it has no match yet, or for a browse with no
 * filter, which never matches, nothing to list yet. `filtered` says a
 * search or a narrowing filter is on, which pageEnd answers `none` for;
 * `empty` is the sentence of an empty first page without one.
 */
export function inboxWords(
  answer: Pick<InboxPageAnswer, 'checked_to'> | null,
  o: {
    order: 'newest' | 'oldest'
    search: boolean
    filtered: boolean
    empty: string
    timeOf: (iso: string) => string
  },
): InboxWords {
  const checked = answer?.checked_to ?? null
  const back = o.order === 'newest'
  const time = checked === null ? null : o.timeOf(checked)
  return {
    loading: t('loadingMessages'),
    failed: t('loadFailed'),
    none: t('noMatches'),
    empty: o.empty,
    nomore: t('noMoreMessages'),
    stopped:
      time === null
        ? t('partial')
        : o.search
          ? t(back ? 'searchedBack' : 'searchedUp', { time })
          : t(back ? 'checkedBack' : 'checkedUp', { time }),
    stoppedEmpty:
      time === null
        ? t('partial')
        : o.filtered
          ? t(back ? 'noMatchBack' : 'noMatchUp', { time })
          : t(back ? 'nothingBack' : 'nothingUp', { time }),
    stuck: t('stuck'),
  }
}

/** The sentence of an empty first page with no search or narrowing
    filter: none yet, with `hint` when the person sees no project, unless
    Show snoozed is off and snoozed groups may exist (`snoozed`), which
    the page cannot list then, so it never calls the Inbox empty. */
export function emptyLine(o: { snoozed: boolean; hint: string | null }): string {
  if (o.snoozed) return t('emptySnoozed')
  return o.hint ? t('emptyHint', { hint: o.hint }) : t('empty')
}

/** Whether an answer of the first page read with Show snoozed on, while
    the list without it is empty, may hold a snoozed group: any row, a
    `next`, a stop, a seat being prepared or a group left out, since a
    page that cannot say none is never taken for none. */
export const maySnooze = (
  answer: Pick<InboxPageAnswer, 'rows' | 'next' | 'stopped' | 'not_ready' | 'unchecked'>,
): boolean =>
  answer.rows.length > 0 ||
  answer.next !== null ||
  answer.stopped ||
  answer.not_ready.length > 0 ||
  answer.unchecked
