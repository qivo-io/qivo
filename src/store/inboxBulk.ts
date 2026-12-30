import type { FunctionArgs } from 'convex/server'
import type { api } from '../../convex/_generated/api'
import { currentLocale, messages } from '../i18n/text'
import { KEEP_OPEN, LANES_AT_ONCE } from '../lib/batchRunner'
import { inboxList } from '../lib/inboxPage'

const t = messages('inbox')

export type BulkAction = FunctionArgs<typeof api.messages.bulkReach>['action']

/** The most seats a bulk Inbox action sends batches to at once, the shared
    runner's lanes (lib/batchRunner.ts). Each seat's batches go one after
    another, so the action has at most this many writes in flight however
    many organizations the person belongs to, and a long one shares them
    with every other large action. */
export const BULK_SEATS = LANES_AT_ONCE

/** A seat a refusal stopped: its organization's id, the rows its accepted
    batches confirmed, the refusal's sentence, and whether the refusal was
    the pause (offline, a slow save, a lost seat or sign-in), which stops
    every seat at once. */
export type BulkStop = Readonly<{ org: string; done: number; reason: string; paused: boolean }>

/** Why an action needs the keep-open notice: a seat has more than one
    batch to do (`many`), or more seats have work than run at once
    (`seats`). */
type BulkWhy = 'many' | 'seats'

/** A bulk Inbox action (P.inboxBulk). It lives in the store, not in the
    Inbox, so leaving the Inbox loses nothing once the action runs. A press
    still waiting for its notice ends when no Inbox shows it
    (P.hostInboxNotice). */
export type InboxBulk = Readonly<{
  action: BulkAction
  /** `asking` waits for messages.bulkReach, `notice` for the person's answer
      to the keep-open notice (P.answerInboxNotice). `finished` says every
      seat with work answered that nothing is left; `stopped` that a refusal
      stopped at least one seat, after the others finished. */
  displayed?: number
  state: 'undo' | 'asking' | 'notice' | 'running' | 'finished' | 'stopped'
  /** Whether the action takes more than one round: it needed the notice, or
      a batch answered that more was left. Only such an action shows its
      progress and ends with a toast. */
  long: boolean
  /** Why the plan needed the notice, or null for an action of one round. */
  why: BulkWhy | null
  /** Rows the server confirmed, the sum of the answers' marked or removed. */
  done: number
  /** The seats with work, and how many of them answered that nothing is
      left. */
  seats: number
  seatsDone: number
  stops: readonly BulkStop[]
}>

/** Whether `bulk` still goes on, so neither action may start. */
export const bulkBusy = (bulk: InboxBulk | null): boolean =>
  bulk !== null &&
  (bulk.state === 'undo' ||
    bulk.state === 'asking' ||
    bulk.state === 'notice' ||
    bulk.state === 'running')

/** The action's name, as its toolbar button and menu item say it. */
export const bulkName = (action: BulkAction) => t(action === 'read' ? 'readAll' : 'removeAll')

/** What the keep-open notice says about `bulk`, for the reason it needs
    more than one round (InboxBulk.why). */
export function bulkNoticeText(bulk: InboxBulk): string {
  const read = bulk.action === 'read'
  const why =
    bulk.displayed !== undefined
      ? t(read ? 'noticeReadDisplayed' : 'noticeRemoveDisplayed', { total: bulk.displayed })
      : bulk.why === 'seats'
        ? t(read ? 'noticeReadOrgs' : 'noticeRemoveOrgs', { orgs: bulk.seats })
        : t(read ? 'noticeReadMany' : 'noticeRemoveMany')
  return `${why} ${KEEP_OPEN()}`
}

/** The Inbox's progress line while `bulk` runs, such as "Marking messages
    read, 512 done, 1 of 2 organizations finished". */
export function bulkProgressText(bulk: InboxBulk): string {
  const read = bulk.action === 'read'
  if (bulk.displayed !== undefined)
    return t(read ? 'progressReadDisplayed' : 'progressRemoveDisplayed', {
      done: bulk.done,
      total: bulk.displayed,
    })
  const done = bulk.done.toLocaleString(currentLocale())
  return bulk.seats > 1
    ? t(read ? 'progressReadOrgs' : 'progressRemoveOrgs', {
        done,
        finished: bulk.seatsDone,
        orgs: bulk.seats,
      })
    : t(read ? 'progressRead' : 'progressRemove', { done })
}

/** The toast of a long action that finished, such as "Marked 812 messages
    as read." */
export const bulkDoneText = (bulk: InboxBulk): string =>
  t(bulk.action === 'read' ? 'readDone' : 'removeDone', { count: bulk.done })

/** The toast of a press that could not learn how much `action` has to do
    (messages.bulkReach failed or did not answer in time), so it changed
    nothing. */
export function bulkUncheckedText(action: BulkAction): string {
  return t(action === 'read' ? 'readUnchecked' : 'removeUnchecked')
}

/** The sticky toast of the seats one refusal stopped, each with its
    organization's name and the rows done there: what was done, what was
    not, then the refusal's sentence. A refusal of one organization names
    it; the pause, which stops every seat, names those where something was
    done. */
export function bulkStopText(
  action: BulkAction,
  parts: readonly { orgName: string; done: number }[],
  reason: string,
): string {
  const read = action === 'read'
  const did = parts.filter((part) => part.done > 0)
  if (did.length === 0)
    return parts.length === 1
      ? t(read ? 'readNoneOrg' : 'removeNoneOrg', { org: parts[0].orgName, reason })
      : t(read ? 'readNone' : 'removeNone', { reason })
  const list = inboxList(
    did.map(({ orgName, done }) =>
      t(read ? 'readPart' : 'removePart', { count: done, org: orgName }),
    ),
  )
  return t(read ? 'readPartial' : 'removePartial', { list, reason })
}
