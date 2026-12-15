import { unsentList } from './discardQuestion'
import type { UnsentScope } from './leaveGuard'
import { sameTask, type UiState } from './router'

/* Which windows a move in the app closes. The task window (floating, or the
   Inbox with its pane) and the page under it each keep the leases of the
   text typed in them (lib/leaveGuard), so App asks before a move that closes
   one of them while it holds unsent text (components/DiscardPrompt). */

function closesTaskWindow(here: UiState, next: UiState) {
  if (here.settingsPage || (!here.inboxOpen && !here.openIssue)) return false
  if (next.settingsPage || !!here.inboxOpen !== !!next.inboxOpen) return true
  if (!here.openIssue) return !!next.openIssue
  return !sameTask(here.openIssue, next.openIssue)
}

export const isPreferencesPage = (page: string) => page === 'account' || page.startsWith('account-')

export function settingsPageKey(page: string, narrow: boolean, keepProfile = false) {
  if (page !== 'menu' && !isPreferencesPage(page)) return page
  return !narrow || keepProfile ? 'account-profile' : page
}

/** The page a place shows under any task window. Each Team sync step shows
    its own cards. */
const pageAt = (p: UiState, narrow: boolean) =>
  p.settingsPage
    ? `settings:${settingsPageKey(p.settingsPage, narrow)}`
    : p.sync
      ? `sync:${p.sync.scope}:${p.sync.step}`
      : p.inboxOpen
        ? 'inbox'
        : p.projectsOpen
          ? 'projects'
          : `${p.scope}:${p.view}`

/** The scopes of the windows a move from `here` to `next` closes. */
export function closedBy(
  here: UiState,
  next: UiState,
  scopes: { task: UnsentScope; page: UnsentScope },
  narrow = true,
): UnsentScope[] {
  return [
    ...(closesTaskWindow(here, next) ? [scopes.task] : []),
    ...(pageAt(next, narrow) !== pageAt(here, narrow) ? [scopes.page] : []),
  ]
}

/** Lets the task window of `key`, a new task whose create the server
    refused, close with its unsent text: the task does not exist, so the
    text has nowhere to go. Answers the sentence that says what went with
    it, for a notice beside the refusal, or null when the window held none.
    The editors' own "discarded" toasts stay quiet, as after a Discard. */
export function dropRefusedTask(scope: UnsentScope, key: string): string | null {
  const lost = scope.held()
  if (!lost.length) return null
  scope.discard()
  return `${key} was not created, so its window closed and your unsent ${unsentList(lost)} went with it.`
}
