/* The avatar color palette. The app's add-user flow takes the entry its hash of
 * the new id picks (src/lib/labelColors.ts avatarColorFor), and the platform
 * operator's organization setup (adminOrgs.ts) the entry at the seat's roster
 * position. Hex on purpose, not tokens. The color is DATA, written to
 * profiles.color and read back by every client, so a var() would be stored as
 * a string no other client could resolve. The server stores only #rrggbb
 * values (model/people.ts avatarColor), and a test keeps every entry valid.
 * What a read sends for an older value (shownAvatarColor) is here too, free of
 * server runtime, so the stand-ins of the server send what it sends. */
export const AVATAR_COLORS = [
  '#0F766E',
  '#B45309',
  '#1D4ED8',
  '#6D28D9',
  '#9333EA',
  '#0891B2',
  '#BE123C',
  '#4D7C0F',
  '#A16207',
  '#0E7490',
] as const

export const agentPortraits = [
  { id: 1, name: 'Gizmo' },
  { id: 2, name: 'Blossom' },
  { id: 3, name: 'Orbit' },
  { id: 4, name: 'Chomp' },
  { id: 5, name: 'Disco' },
  { id: 7, name: 'Ollie' },
  { id: 8, name: 'Ace' },
  { id: 11, name: 'Pixel' },
  { id: 14, name: 'Buzz' },
  { id: 15, name: 'Snap' },
  { id: 16, name: 'Fin' },
  { id: 17, name: 'Punk' },
  { id: 18, name: 'Fennec' },
  { id: 19, name: 'Frost' },
  { id: 20, name: 'Baron' },
  { id: 21, name: 'Pearl' },
  { id: 22, name: 'Harbor' },
  { id: 23, name: 'Clay' },
  { id: 24, name: 'Sage' },
  { id: 25, name: 'Slate' },
  { id: 26, name: 'Dune' },
  { id: 27, name: 'Iris' },
  { id: 28, name: 'Sterling' },
  { id: 29, name: 'Ember' },
  { id: 30, name: 'Cove' },
] as const

export const agentPortraitIds: readonly number[] = agentPortraits.map(({ id }) => id)
export const defaultPortraitIds = [7, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30] as const

/** The gray a read sends in place of a stored color that breaks the rule. */
const FALLBACK_AVATAR_COLOR = '#8A8F98'

/** The color to send a client. Seats created before the `#rrggbb` rule may
 * hold any text, so every read that hands a profile to a client uses this and
 * sends gray instead. The stored value stays as it is. */
export function shownAvatarColor(stored: string): string {
  return /^#[0-9a-f]{6}$/i.test(stored) ? stored : FALLBACK_AVATAR_COLOR
}
