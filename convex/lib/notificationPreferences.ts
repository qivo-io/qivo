import { literals } from 'convex-helpers/validators'
import type { Doc } from '../_generated/dataModel'

export const NOTIFICATION_CATEGORIES = [
  'mention',
  'assignment',
  'review',
  'comment',
  'status',
  'other',
] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]
export const notificationCategoryValidator = literals(...NOTIFICATION_CATEGORIES)

export function notificationPreferences(row: Doc<'account_notifications'> | null): {
  inbox: NotificationCategory[]
  email: NotificationCategory[]
} {
  return {
    inbox: row?.inbox ?? ['mention', 'assignment', 'review', 'comment'],
    email: row?.email ?? [],
  }
}
