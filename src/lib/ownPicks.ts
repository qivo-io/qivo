import { useRef } from 'react'

/** A pick the picker made: `on` puts its id on the window's list, else it
    takes it off, and `shown` once the list showed it. */
type Pick = { on: boolean; shown: boolean }

/** A picker's own picks of what the window lists, for AnchoredPop's
    ownMoves. `listed` are the ids the window lists now. `expect(id, on)`,
    called as a pick or a create is sent and before React renders again,
    says that it puts `id` on the list or takes it off, and `landed` counts
    the renders in which the list changed by such picks alone, each pick
    once, whenever its change shows. It answers a call for a pick that
    started no write, which puts back what was recorded of `id` before, as
    an earlier pick of it whose write is still on its way. `refused(id, on)`,
    called as the store
    refuses that pick and before it takes the pick's paint back, drops a
    pick that has not shown, and makes the list taking back one that showed
    the picker's own change in turn. Nothing else counts as taking a pick
    back. A render whose change holds anything else, as another person's
    change, counts nothing. */
export function useOwnPicks(listed: Iterable<string>) {
  const picks = useRef(new Map<string, Pick>())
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
        const pick = picks.current.get(id)
        return !!pick && !pick.shown && pick.on === on
      })
      for (const [id, on] of changes) {
        const pick = picks.current.get(id)
        if (!pick) continue
        if (!pick.shown && pick.on === on) pick.shown = true
        else picks.current.delete(id)
      }
      if (own) landed.current += 1
    }
  }
  return {
    landed: landed.current,
    expect: (id: string, on: boolean) => {
      const before = picks.current.get(id)
      picks.current.set(id, { on, shown: false })
      return () => {
        if (before) picks.current.set(id, before)
        else picks.current.delete(id)
      }
    },
    refused: (id: string, on: boolean) => {
      const pick = picks.current.get(id)
      if (pick?.on !== on) return
      if (pick.shown) picks.current.set(id, { on: !on, shown: false })
      else picks.current.delete(id)
    },
  }
}
