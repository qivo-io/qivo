import { useState } from 'react'

/** Whether the person hid a lasting notice that reports `about`, and the
    function that hides it. The notice shows again once it renders with
    another `about`, even if a later one is the same as the hidden one, and
    once the component unmounts, so a new or different problem always shows.
    Hiding changes nothing else. */
export function useHiddenNotice(about: string): [hidden: boolean, hide: () => void] {
  const [hidden, setHidden] = useState<string | null>(null)
  if (hidden !== null && hidden !== about) setHidden(null)
  return [hidden === about, () => setHidden(about)]
}
