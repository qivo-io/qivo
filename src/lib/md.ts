/* The description markdown parser, which lives in convex/lib/md.ts so the
   server reads a description as the app shows it. */
export * from '../../convex/lib/md'

export function orderedListStart(value: number) {
  return Number.isFinite(value) ? Math.min(999, Math.max(0, Math.floor(value))) : 1
}
