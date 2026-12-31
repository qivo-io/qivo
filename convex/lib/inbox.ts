/* The order of a recipient's inbox messages (newestFirst) and the rules of
 * an Inbox row's text and kinds (messageDetail, messageLine,
 * inboxSearchText, itemKinds, kindsMatch), which the Inbox page
 * (model/inboxPage.ts) applies on the server. The app's cached rows and
 * the page stand-in reuse these rules, so this module must stay free of
 * the server runtime. */

import type { Doc } from '../_generated/dataModel'
import type { MessageKind } from './enums'
import { MENTION_DETAILS } from './messageDetails'

export function inboxGeneration(
  task: Pick<Doc<'issues'>, 'inbox_offset'>,
  project: Pick<Doc<'projects'>, 'inbox_generation'> | null,
): number {
  return (task.inbox_offset ?? 0) + (project?.inbox_generation ?? 0)
}

/** The message fields the inbox orders by. */
type Ordered = Pick<Doc<'messages'>, 'id' | 'created_at'>

/** Newest first by created_at, the id breaking a tie, the total order the
 * prune uses. */
export const newestFirst = (a: Ordered, b: Ordered): number => {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1
  return a.id === b.id ? 0 : a.id < b.id ? 1 : -1
}

/* ------------------------------------------------------ an Inbox row's text */

/** What an inbox item counts of each kind of message (schema.ts
 * inbox_items). */
export type KindCounts = Pick<Doc<'inbox_items'>, 'mentions' | 'changes' | 'comments'>

/* The count of each kind, written in the order of lib/enums.ts
 * MESSAGE_KINDS, which this module cannot import, because lib/enums.ts
 * loads convex-helpers at run time. */
const KIND_COUNT = {
  mention: 'mentions',
  change: 'changes',
  comment: 'comments',
} as const satisfies Record<MessageKind, keyof KindCounts>

/** The kinds of an item's messages, those it counts at least one of, in
 * the order of MESSAGE_KINDS (lib/enums.ts), as the Inbox's pages
 * (model/inboxPage.ts) and their stand-in (src/store/inboxStandIn.setup.ts)
 * answer them. */
export const itemKinds = (counts: KindCounts): MessageKind[] =>
  (Object.keys(KIND_COUNT) as MessageKind[]).filter((kind) => counts[KIND_COUNT[kind]] > 0)

/** Whether an item passes the Inbox's kind filter `kinds`: it holds a
 * message of one of them, so a mention behind a newer change still
 * matches Mentions. An empty filter passes every item. */
export const kindsMatch = (counts: KindCounts, kinds: readonly MessageKind[]): boolean =>
  kinds.length === 0 || kinds.some((kind) => counts[KIND_COUNT[kind]] > 0)

/** A message's detail as the Inbox shows and searches it (messageLine,
 * inboxSearchText), on the server (model/inboxPage.ts), in the app's rows
 * (src/store/viewModels.ts shapeInboxRow) and in the page's stand-in
 * (src/store/inboxStandIn.setup.ts). Migration 0075 stored one
 * privacy-fenced fallback with the former noun, which reads "a task in
 * another project" here. */
export const messageDetail = (detail: string): string =>
  detail.replace('an issue in another project', 'a task in another project')

type PreviewMessage = { kind: MessageKind; detail: string; personal_agent?: true }

const descriptionPrefix = `${MENTION_DETAILS.description}. `

export function tellsChange(message: PreviewMessage): boolean {
  return (
    message.kind === 'change' ||
    (message.kind === 'mention' &&
      (message.detail === MENTION_DETAILS.description ||
        message.detail.startsWith(descriptionPrefix)))
  )
}

export function messagePreview(message: PreviewMessage, actorName: string | null) {
  if (message.kind === 'mention')
    return {
      sender: `from @${actorName ?? 'Someone'}`,
      detail: message.detail.startsWith(descriptionPrefix)
        ? messageDetail(message.detail.slice(descriptionPrefix.length))
        : '',
    }
  return {
    sender: message.personal_agent ? actorName : null,
    detail: message.kind === 'comment' ? 'New comment' : messageDetail(message.detail),
  }
}

/** Inbox search must match the preview the app shows for the newest message,
 * including the owner's name when a personal agent sent it. */
export function messageLine(message: PreviewMessage, actorName: string | null): string {
  const { sender, detail } = messagePreview(message, actorName)
  return sender && detail ? `${sender} · ${detail}` : sender || detail
}

/** What an Inbox search reads of one row. */
type InboxSearchFields = {
  /** the task's live title */
  title: string
  /** the task ID, such as QN-12 (lib/taskRefs.ts issueKey) */
  key: string
  /** the row's second line (messageLine) */
  line: string
  /** the names of the project above the task's project, if any, and of
   * the task's project */
  places: readonly (string | null | undefined)[]
  /** the item's messages, each with its actor's name, null where Qivo
   * cannot name one */
  messages: readonly { actor_name: string | null; detail: string }[]
}

/** The text an Inbox search matches against for one row, one field a line,
 * in the order src/panels/Inbox.tsx joins them: the title, the key, the
 * second line, the places and then each message as its actor's name
 * ("API" without one) and its detail. Empty fields are left out. A search
 * word holds no whitespace (lib/search.ts allWordsMatcher), so it never
 * spans two lines, and a caller may match the fields without the messages
 * first and add them only when those miss a word. */
export function inboxSearchText(o: InboxSearchFields): string {
  return [o.title, o.key, o.line, ...o.places]
    .concat(o.messages.map((m) => `${m.actor_name ?? 'API'}\n${messageDetail(m.detail)}`))
    .filter(Boolean)
    .join('\n')
}
