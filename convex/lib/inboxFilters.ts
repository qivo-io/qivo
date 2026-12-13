import { v } from 'convex/values'

export const vInboxFilters = v.object({
  unread: v.boolean(),
  mention: v.boolean(),
  change: v.boolean(),
  comment: v.boolean(),
  oldest: v.boolean(),
})
