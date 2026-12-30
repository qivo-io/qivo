/* The Usage view's columns, month picker and CSV export
   (views/Usage.tsx), kept apart so the view file exports only components. */
import { currentLocale, messages, type TextKey } from '@/i18n/text'
import { monthOf, retentionCutoff, type UsageField } from '../../convex/lib/usage'
import type { UsageMonth } from './api'

/** One column of the usage table, in the order shown. */
export type Column = { key: UsageField; label: string; bytes?: boolean; hint: string }

const t = messages('adminOps')

function column(
  key: UsageField,
  label: TextKey<'adminOps'>,
  hint: TextKey<'adminOps'>,
  bytes = false,
): Column {
  return {
    key,
    bytes,
    get label() {
      return t(label)
    },
    get hint() {
      return t(hint)
    },
  }
}

export const USAGE_COLUMNS: readonly Column[] = [
  column('billable', 'billable', 'billableHint'),
  column('guests', 'guests', 'guestsHint'),
  column('agents', 'agents', 'agentsHint'),
  column('active_people', 'activePeople', 'activePeopleHint'),
  column('active_tasks', 'activeTasks', 'activeTasksHint'),
  column('live_projects', 'liveProjects', 'liveProjectsHint'),
  column('changes', 'changes', 'changesHint'),
  column('comments', 'comments', 'commentsHint'),
  column('api_calls', 'apiCalls', 'apiCallsHint'),
  column('file_bytes', 'fileBytes', 'fileBytesHint', true),
  column('image_bytes', 'imageBytes', 'imageBytesHint', true),
  column('deleted_file_bytes', 'deletedFileBytes', 'deletedFileBytesHint', true),
  column('avatar_bytes', 'avatarBytes', 'avatarBytesHint', true),
  column('webhook_deliveries', 'webhookDeliveries', 'webhookDeliveriesHint'),
  column('webhook_attempts', 'webhookAttempts', 'webhookAttemptsHint'),
  column('mail_invitations', 'mailInvitations', 'mailInvitationsHint'),
  column('mail_billing_reminders', 'mailBillingReminders', 'mailBillingRemindersHint'),
  column('mail_deletion_notices', 'mailDeletionNotices', 'mailDeletionNoticesHint'),
  column('mail_notifications', 'mailNotifications', 'mailNotificationsHint'),
]

/** The months the picker offers, newest first: this month back to the
 * oldest one retention keeps (convex/lib/usage.ts retentionCutoff). */
export function pickerMonths(now: number): string[] {
  const d = new Date(now)
  const oldest = retentionCutoff(now)
  const months: string[] = []
  for (let i = 0; ; i++) {
    const month = monthOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1))
    if (month < oldest) return months
    months.push(month)
  }
}

export const fmtMonth = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(currentLocale(), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

/** The figures that belong to no organization, in the order shown. */
export const UNATTRIBUTED_COLUMNS = [
  'background_bytes',
  'held_file_bytes',
  'mail_verification',
  'mail_password_reset',
  'mail_account_notes',
] as const satisfies readonly (keyof UsageMonth['unattributed'])[]

/* Text a spreadsheet would read as a formula: an organization's name is
   chosen by its admins, and the operator opens the file. */
const FORMULA = /^[=+\-@\t\r]/

/** One CSV cell. Text that starts like a formula gets a leading
 * apostrophe, so a spreadsheet shows it as text. */
function cell(value: string | number | boolean | null): string {
  let text = value === null ? '' : String(value)
  if (typeof value === 'string' && FORMULA.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** The months the people breakdown offers, newest first: the picker's
 * months and any other month the organization's figures hold, such as a
 * month that began after the picker was built. */
export function peopleMonths(choices: readonly string[], months: readonly string[]): string[] {
  return [...new Set([...choices, ...months])].sort().reverse()
}

/** The month as CSV: one line per organization with every count in whole
 * units (bytes, not formatted sizes), one line without counts per
 * organization whose current figures failed to load (`failed`), then one
 * line for what belongs to no organization, in columns of its own.
 * `month_partial` marks a month whose counters began during it
 * (convex/model/usage.ts monthStatus) and `month_unfinished` a closed month
 * whose run has not finished, so some organizations may be missing. It
 * starts with a byte order mark, so a spreadsheet reads it as UTF-8. */
export function usageCsv(table: UsageMonth): string {
  const head = [
    'month',
    'org_id',
    'organization',
    ...USAGE_COLUMNS.map((c) => c.key),
    ...UNATTRIBUTED_COLUMNS,
    'api_estimated',
    'computed_at',
    'month_partial',
    'month_unfinished',
    'failed',
  ]
  const { partial, run } = table.status
  const unfinished = !table.current && run !== null && run.finished_at === null
  const blank = (n: number) => Array.from({ length: n }, () => null)
  const lines = table.rows.map((row) => [
    table.month,
    row.org_id,
    row.name,
    ...USAGE_COLUMNS.map((c) => row.counts[c.key]),
    ...blank(UNATTRIBUTED_COLUMNS.length),
    row.api_estimated,
    row.computed_at,
    partial,
    unfinished,
    false,
  ])
  for (const org of table.failed)
    lines.push([
      table.month,
      org.org_id,
      org.name,
      ...blank(USAGE_COLUMNS.length + UNATTRIBUTED_COLUMNS.length + 2),
      partial,
      unfinished,
      true,
    ])
  lines.push([
    table.month,
    null,
    'No organization',
    ...blank(USAGE_COLUMNS.length),
    ...UNATTRIBUTED_COLUMNS.map((key) => table.unattributed[key]),
    null,
    null,
    partial,
    unfinished,
    null,
  ])
  return `\ufeff${[head, ...lines].map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`
}
