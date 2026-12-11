import { useState } from 'react'

/** Whether the person hid a lasting notice, and the function that hides it.
    `holds` lists what the notice waits on now, first what it says. A hide
    is for that first entry and lasts while the entry stays in the list, so
    the notice shows again once it ends, also when it later starts again,
    and once the component unmounts. Hiding changes nothing else. */
export function useHiddenNotice(holds: readonly string[]): [hidden: boolean, hide: () => void] {
  const [hidden, setHidden] = useState<string | null>(null)
  if (hidden !== null && !holds.includes(hidden)) setHidden(null)
  return [hidden !== null, () => setHidden(holds[0] ?? null)]
}
