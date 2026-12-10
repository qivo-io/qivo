import { useRef } from 'react'

/** A picker's own picks of what the window lists, for AnchoredPop's
    ownMoves. `listed` are the ids the window lists now. `expect(id, on)`,
    called before a pick is sent, says that the pick puts `id` on the list
    or takes it off, and `landed` counts the renders in which the list
    changed by expected picks alone, each pick once. A render whose change
    holds anything else, as another person's change that arrives with the
    pick, counts nothing. `refused(id)` drops the pick of `id` the server
    refused, so a change that someone else makes later is not taken for it. */
export function useOwnPicks(listed: Iterable<string>) {
  const expected = useRef(new Map<string, boolean>())
  const shown = useRef<ReadonlySet<string> | null>(null)
  const landed = useRef(0)
  const now = new Set(listed)
  const was = shown.current
  shown.current = now
  if (was) {
    const changes: [string, boolean][] = []
    for (const id of now) if (!was.has(id)) changes.push([id, true])
    for (const id of was) if (!now.has(id)) changes.push([id, false])
    if (changes.length > 0) {
      const own = changes.every(([id, on]) => expected.current.get(id) === on)
      for (const [id, on] of changes)
        if (expected.current.get(id) === on) expected.current.delete(id)
      if (own) landed.current += 1
    }
  }
  return {
    landed: landed.current,
    expect: (id: string, on: boolean) => {
      expected.current.set(id, on)
    },
    refused: (id: string) => {
      expected.current.delete(id)
    },
  }
}
