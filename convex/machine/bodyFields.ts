/* The fields some REST bodies take, in the order a refusal of an unknown
 * field lists them (shared.ts refuseUnknownFields). scripts/staging-check.mjs
 * expects the same lists in the sentences the routes answer, and its test
 * holds them equal to these, so the end-to-end check cannot drift from the
 * contract. */

export const TEAM_ACCESS_PUT_FIELDS = ['level', 'expected'] as const
export const USER_ACCESS_PUT_FIELDS = [...TEAM_ACCESS_PUT_FIELDS, 'expected_recipient'] as const

export const TEAM_ACCESS_DELETE_FIELDS = ['on_held_tasks', 'expected_recipients'] as const
export const USER_ACCESS_DELETE_FIELDS = [
  ...TEAM_ACCESS_DELETE_FIELDS,
  'expected_recipient',
] as const

export const MEMBER_PUT_FIELDS = ['leader', 'expected_recipient'] as const
