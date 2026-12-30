/* The label color palette for new labels and the Labels settings swatches.
 * Hex on purpose, not tokens. A picked color is DATA, written to labels.color
 * and read back by every client, so a var() would be stored as a string no
 * other client could resolve. Do not "migrate" these to tokens. The server
 * stores only #rrggbb values (convex/model/labels.ts), and a test keeps every
 * entry valid. */
import { AVATAR_COLORS } from '../../convex/lib/avatarColors'
import { slotOf } from '../../convex/lib/slotOf'
import { messages } from '../i18n/text'

const t = messages('helpers')

export const LABEL_COLORS = [
  {
    color: '#6D7BF2',
    get name() {
      return t('colorIndigo')
    },
  },
  {
    color: '#F0555D',
    get name() {
      return t('colorRed')
    },
  },
  {
    color: '#2FBE7A',
    get name() {
      return t('colorGreen')
    },
  },
  {
    color: '#F2994A',
    get name() {
      return t('colorOrange')
    },
  },
  {
    color: '#A78BFA',
    get name() {
      return t('colorPurple')
    },
  },
  {
    color: '#4C9AFF',
    get name() {
      return t('colorBlue')
    },
  },
  {
    color: '#E3C55A',
    get name() {
      return t('colorYellow')
    },
  },
  {
    color: '#0891B2',
    get name() {
      return t('colorTeal')
    },
  },
  {
    color: '#BE123C',
    get name() {
      return t('colorRose')
    },
  },
  {
    color: '#8A8F98',
    get name() {
      return t('colorGray')
    },
  },
] as const

/** The palette color of a new label `id`: a fixed hash (FNV-1a) of the
    id's characters onto LABEL_COLORS, so the same id always takes the
    same color, new labels spread over the whole palette, and the choice
    needs no catalogue of the organization's labels. */
export function labelColorFor(id: string): string {
  return LABEL_COLORS[slotOf(id, LABEL_COLORS.length)].color
}

/** The portrait color of a new person `id` (store/planner.ts P.addUser):
    the same hash onto the shared avatar palette, which holds only colors
    the server stores, so it needs no count of the organization's people. */
export function avatarColorFor(id: string): string {
  return AVATAR_COLORS[slotOf(id, AVATAR_COLORS.length)]
}
