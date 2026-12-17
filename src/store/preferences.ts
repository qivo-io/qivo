import type { RoadmapWin } from '../lib/dates'

/** Known fields in the server's opaque per-profile preference object. An
    object an earlier app saved may still hold `scope`, its saved scope,
    All projects and My view included, or `syncScope`, Team sync's old
    scope; nothing reads either. */
export type UIPrefs = Partial<{
  view: string
  focus: boolean
  metaViz: string
  roadmapWin: RoadmapWin
  roadmapWinDefault: RoadmapWin
  /** whether the Roadmap draws Behind plan and Late tasks' projected
      finish as stripes; absent means it does */
  roadmapProjection: boolean
  /** The last project or sub-project shown in Overview, Board or Roadmap
      and confirmed by the project cache. A scope a task link chose does
      not count. A loss never clears it, but a project opened in its
      place at startup becomes the new remembered project. `top_id` is its
      top-level project, itself for a top-level project, which the sidebar
      expands on My view while the project cache has no facts of the
      project. An earlier app may have saved it without `top_id`. */
  lastProject: { org_id: string; project_id: string; top_id?: string }
  /** the Team sync scope the person last picked; only a pick writes it */
  teamSyncScope: string
}>

export type PreferencesRow = {
  profile_id: string
  prefs: UIPrefs
  updated_at: string
}

type Dependencies = {
  profileId: () => string
  read: (profileId?: string) => Promise<PreferencesRow | null>
  write: (profileId: string, preferences: UIPrefs) => Promise<unknown>
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  beginUpdate: () => () => void
}
type FailedRead = { epoch: number; error: unknown }
type BootRead = { epoch: number; row: PreferencesRow | null } | FailedRead

/** The server copy wins over local storage unless a newer edit overtook it.
 * Gesture writes debounce for 600ms. Decisions flush before navigation, and
 * both pending and active writes hold the app's update/reload blocker. A
 * save that failed, such as one refused while Qivo could not save, is sent
 * again on retry(). */
export function createPreferences(deps: Dependencies) {
  let row: PreferencesRow | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let releaseUpdate: (() => void) | undefined
  let dirty = false
  // the last save failed and nothing newer has been sent since
  let failed = false
  let epoch = 0
  const key = (profileId: string) => `planner.ui.v1:${profileId}`

  const load = (): UIPrefs => {
    let local: UIPrefs = {}
    try {
      // An old shared-browser blob cannot be attributed to the current account.
      deps.storage().removeItem('planner.ui.v1')
    } catch {
      // Reads may remain available when browser storage refuses a write.
    }
    try {
      const parsed: unknown = JSON.parse(deps.storage().getItem(key(deps.profileId())) || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) local = parsed
    } catch {
      // Corrupt or unavailable storage must not block the workspace.
    }
    return { ...local, ...(row?.profile_id === deps.profileId() ? row.prefs : null) }
  }

  const flush = () => {
    if (!dirty) return
    clearTimeout(timer)
    timer = undefined
    dirty = false
    const release = releaseUpdate
    releaseUpdate = undefined
    const profileId = deps.profileId()
    if (!profileId || !row || row.profile_id !== profileId) {
      release?.()
      return
    }
    const sent = epoch
    failed = false
    try {
      void deps
        .write(profileId, row.prefs)
        .catch((error) => {
          console.warn('[qivo] prefs save failed:', error)
          if (sent === epoch) failed = true
        })
        .finally(() => release?.())
    } catch (error) {
      console.warn('[qivo] prefs save failed:', error)
      failed = true
      release?.()
    }
  }

  const save = (patch: UIPrefs) => {
    const merged = { ...load(), ...patch }
    const profileId = deps.profileId()
    try {
      deps.storage().setItem(key(profileId), JSON.stringify(merged))
    } catch {
      // The server copy still saves if browser storage is unavailable or full.
    }
    if (profileId)
      row = { profile_id: profileId, prefs: merged, updated_at: new Date().toISOString() }
    releaseUpdate ??= deps.beginUpdate()
    dirty = true
    epoch++
    clearTimeout(timer)
    timer = setTimeout(flush, 600)
  }

  return {
    load,
    save,
    saveNow(patch: UIPrefs) {
      save(patch)
      flush()
    },
    /** Sends the preferences again when the last save failed. */
    retry() {
      if (!failed || dirty) return
      dirty = true
      flush()
    },
    async beginBoot(retry?: FailedRead): Promise<BootRead> {
      const atBoot = retry?.epoch ?? epoch
      try {
        return { epoch: atBoot, row: await deps.read(retry ? deps.profileId() : undefined) }
      } catch (error) {
        console.warn('[qivo] prefs load failed:', error)
        return { epoch: atBoot, error }
      }
    },
    adopt(read: BootRead) {
      if ('row' in read && read.epoch === epoch && !dirty)
        row = read.row?.profile_id === deps.profileId() ? read.row : null
    },
    dispose(forgetProfiles: Iterable<string> = []) {
      clearTimeout(timer)
      timer = undefined
      releaseUpdate?.()
      releaseUpdate = undefined
      dirty = false
      failed = false
      epoch++
      row = null
      for (const profileId of forgetProfiles) {
        try {
          deps.storage().removeItem(key(profileId))
        } catch {
          // Disposal still clears memory when browser storage is unavailable.
        }
      }
    },
  }
}
