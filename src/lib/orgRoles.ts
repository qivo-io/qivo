import type { UserVM } from '../store/planner'

export const ORG_ROLE_LABELS: Record<UserVM['orgRole'], string> = {
  admin: 'Org admin',
  user: 'Standard user',
  viewer: 'Viewer',
  guest: 'Guest',
}
