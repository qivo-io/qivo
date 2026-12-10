import { useRef } from 'react'

type Pick = { on: boolean; waits: boolean; shown: boolean }

/** A picker's own picks of what the window lists, for AnchoredPop's
    ownMoves. `listed` are the ids the window lists now. `expect(id, on,
    answer)`, called as a pick or a create is sent, or as the server refuses
    a create the window showed, and before React renders again, says that
    it puts `id` on the list or takes it off, with the write's answer when
    one is coming. `landed` counts the renders in which the list changed by
    such picks alone, each change once. A pick that showed while its answer
    is on its way also counts when the list takes it back, as the window
    takes back the paint of a write the server refuses before the answer
    arrives. A pick goes once its answer arrived, or once it showed when no
    answer is coming. A render whose change holds anything else, as another
    person's change that arrives with the pick, counts nothing. */
export function useOwnPicks(listed: Iterable<string>) {
  const expected = useRef(new Map<string, Pick>())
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
      const own = changes.every(([id, on]) => {
        const pick = expected.current.get(id)
        return !!pick && (pick.shown ? on !== pick.on : on === pick.on)
      })
      for (const [id, on] of changes) {
        const pick = expected.current.get(id)
        if (!pick || (pick.shown ? on === pick.on : on !== pick.on)) continue
        if (!pick.shown && pick.waits) pick.shown = true
        else expected.current.delete(id)
      }
      if (own) landed.current += 1
    }
  }
  return {
    landed: landed.current,
    expect: (id: string, on: boolean, answer?: Promise<boolean>) => {
      const pick: Pick = { on, waits: !!answer, shown: false }
      expected.current.set(id, pick)
      void answer?.then(() => {
        if (expected.current.get(id) === pick) expected.current.delete(id)
      })
    },
  }
}
