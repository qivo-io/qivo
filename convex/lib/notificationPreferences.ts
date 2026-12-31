import type { Infer } from 'convex/values'
import { literals } from 'convex-helpers/validators'
import type { Doc } from '../_generated/dataModel'

export const NOTIFICATION_CATEGORIES = [
  'mention',
  'assignment',
  'own_agent_assignment',
  'review',
  'comment',
  'own_agent_comment',
  'done',
  'status',
  'other',
] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]
export const notificationCategoryValidator = literals(...NOTIFICATION_CATEGORIES)

export const notificationChangeValidator = literals(
  'assignee',
  'reviewer',
  'priority',
  'title',
  'description',
  'due_date',
  'schedule',
  'remaining_hours',
  'paused',
  'resumed',
  'moved',
  'attached',
  'detached',
  'archived',
  'restored',
)
export type NotificationChange = Infer<typeof notificationChangeValidator>

export function notificationPreferences(row: Doc<'account_notifications'> | null): {
  inbox: NotificationCategory[]
  email: NotificationCategory[]
} {
  return {
    inbox: row?.inbox ?? ['mention', 'assignment', 'review', 'comment'],
    email: row?.email ?? [],
  }
}

export function deliveryPreferences(row: Doc<'account_notifications'> | null) {
  const { inbox, email } = notificationPreferences(row)
  return {
    inbox,
    canEmail: (category: NotificationCategory, occurredAt: number) =>
      email.includes(category) && occurredAt >= (row?.email_since?.[category] ?? 0),
  }
}
