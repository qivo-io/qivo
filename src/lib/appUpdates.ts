export type AppUpdateState = {
  available: boolean
  blocked: boolean
  reloading: boolean
  automaticPaused: boolean
  offline: boolean
}

type Options = {
  buildId: string
  fetchVersion: () => Promise<unknown>
  isBlocked: () => boolean
  isOnline: () => boolean
  reload: () => void
  onChange: (state: AppUpdateState) => void
  now?: () => number
  storage?: Pick<Storage, 'getItem' | 'setItem'>
}

export const UPDATE_QUIET_MS = 5_000

/** How old the last version check may grow while the tab is visible. Each
 * check is one Vercel request, so a tab open all working day makes about 50
 * instead of 480. */
export const UPDATE_CHECK_MS = 10 * 60_000

/** How old the last check must be before returning to the tab, focusing the
 * window or coming back online checks again, so switching windows often
 * cannot add a request each time. */
export const UPDATE_WAKE_MS = 2 * 60_000

/** How young the last answer of the site must be for a reload, else the
 * monitor asks again first. The browser reports online while a router has
 * lost its connection, and a reload then shows the browser's error page. */
export const UPDATE_FRESH_MS = 30_000
export const UPDATE_RETRY_MS = 60_000
export const UPDATE_RELOAD_KEY = 'qivo:update-reload'

/** What the update notice says, which also decides whether it can be
    hidden and for how long (lib/hiddenNotice). While Qivo is offline it
    says so, also during an edit, because the update cannot go ahead either
    way. */
export function updateNoticeTopic(
  state: AppUpdateState,
): 'updating' | 'offline' | 'edits' | 'updateNow' | 'soon' {
  if (state.reloading) return 'updating'
  if (state.offline) return 'offline'
  if (state.blocked) return 'edits'
  if (state.automaticPaused) return 'updateNow'
  return 'soon'
}

/** What a hidden update notice waits out, in updateNoticeTopic's order:
    the connection and the edits, each while it holds. The notice can be
    hidden while it says one of them, and shows again once the one it said
    when hidden ends. A press or a focused field counts as an edit while it
    lasts. */
export function updateNoticeHolds(state: AppUpdateState): ('offline' | 'edits')[] {
  const holds: ('offline' | 'edits')[] = []
  if (state.offline) holds.push('offline')
  if (state.blocked) holds.push('edits')
  return holds
}

export function createAppUpdateMonitor(options: Options) {
  const now = options.now ?? Date.now
  let target: string | null = null
  let quietSince = now()
  let reloading = false
  let disposed = false
  let automaticPaused = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let checking: Promise<void> | undefined
  let checkedAt: number | undefined
  let answeredAt: number | undefined
  // the last check while an update waited got no valid answer
  let unanswered = false
  let retry: ReturnType<typeof setTimeout> | undefined

  let published: AppUpdateState | undefined
  const offline = () => unanswered || !options.isOnline()
  const fresh = () => {
    const age = answeredAt === undefined ? Number.POSITIVE_INFINITY : now() - answeredAt
    return age >= 0 && age < UPDATE_FRESH_MS
  }

  // Every key press and input event ends here. A caller that renders on each
  // call renders before React handles that event, and React can then put a
  // text field's older value back and lose what the person entered.
  const publish = () => {
    if (disposed) return
    const state: AppUpdateState = {
      available: target !== null,
      blocked: options.isBlocked(),
      reloading,
      automaticPaused,
      offline: offline(),
    }
    if (
      published &&
      published.available === state.available &&
      published.blocked === state.blocked &&
      published.reloading === state.reloading &&
      published.automaticPaused === state.automaticPaused &&
      published.offline === state.offline
    )
      return
    published = state
    options.onChange(state)
  }
  const cancelTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const reload = (manual: boolean) => {
    if (disposed || !target || reloading) return
    if (options.isBlocked() || offline()) {
      publish()
      return
    }
    if (!manual && automaticPaused) return
    if (!fresh()) {
      // an automatic update reloads through the answer's reconsider
      void check().then(() => {
        if (manual && fresh()) reload(true)
      })
      return
    }
    try {
      options.storage?.setItem(UPDATE_RELOAD_KEY, `${options.buildId}:${target}`)
    } catch {
      // Without a durable tab-local attempt marker, require an explicit click
      // rather than risk a reload loop when a proxy serves inconsistent builds.
      if (!manual) {
        automaticPaused = true
        publish()
        return
      }
    }
    cancelTimer()
    reloading = true
    publish()
    options.reload()
  }
  const reconsider = () => {
    if (disposed || reloading) return
    cancelTimer()
    // the network the browser comes back on may not reach the site
    if (!options.isOnline()) answeredAt = undefined
    publish()
    if (!target || automaticPaused || options.isBlocked() || offline()) return
    const wait = UPDATE_QUIET_MS - (now() - quietSince)
    // No timer once the quiet time has passed: a hidden tab's timers run late,
    // and the answer that let the update through would be old again by then.
    if (wait <= 0) {
      reload(false)
      return
    }
    // The timer decides against live state, never the state captured by the
    // earlier version response or React render.
    timer = setTimeout(() => {
      timer = undefined
      reconsider()
    }, wait)
  }
  const activity = () => {
    quietSince = now()
    reconsider()
  }
  const check = (): Promise<void> => {
    if (disposed || reloading) return Promise.resolve()
    if (checking) return checking
    const previous = checkedAt
    checkedAt = now()
    checking = (async () => {
      // Normalize even a synchronous fetch adapter failure to a later turn,
      // so finally cannot clear the slot before this assignment completes.
      await Promise.resolve()
      let answered = false
      try {
        const value = await options.fetchVersion()
        if (disposed || !value || typeof value !== 'object' || !('buildId' in value)) return
        const id = value.buildId
        if (typeof id !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(id)) return
        answered = true
        answeredAt = now()
        unanswered = false
        clearTimeout(retry)
        const next = id === options.buildId ? null : id
        if (target !== next) {
          target = next
          quietSince = now()
          automaticPaused = false
          if (target) {
            try {
              automaticPaused =
                options.storage?.getItem(UPDATE_RELOAD_KEY) === `${options.buildId}:${target}`
            } catch {
              automaticPaused = true
            }
          }
        }
        reconsider()
      } catch {
        // Offline, a failed deploy, HTML fallbacks and proxy errors are not
        // evidence of a new version.
      } finally {
        if (!answered) {
          // a check without a valid answer does not count as one (checkIfOlder)
          checkedAt = previous
          if (target !== null && !disposed) {
            unanswered = true
            clearTimeout(retry)
            retry = setTimeout(() => void check(), UPDATE_RETRY_MS)
            publish()
          }
        }
        checking = undefined
      }
    })()
    return checking
  }
  return {
    check,
    /** Checks unless the last check with a valid answer started less than
     * `maxAgeMs` ago. A clock moved back behind that check counts as old. */
    checkIfOlder: (maxAgeMs: number) => {
      const age = checkedAt === undefined ? Number.POSITIVE_INFINITY : now() - checkedAt
      return age >= 0 && age < maxAgeMs ? Promise.resolve() : check()
    },
    reconsider,
    activity,
    reloadNow: () => reload(true),
    dispose: () => {
      disposed = true
      cancelTimer()
      clearTimeout(retry)
    },
  }
}
