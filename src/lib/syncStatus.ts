import type { ConvexClient } from 'convex/browser'
import { api } from '../../convex/_generated/api'
import { watchVisibility } from './viewVisibility'

/* Whether Qivo can save right now.

   Convex keeps a write it cannot send in memory, with no time limit, and
   sends it when the socket comes back. Nothing is saved locally, and tasks
   can change by other people meanwhile, so while saving cannot happen Qivo
   pauses edits instead of queueing them (store/planner.ts, write()). Saving
   pauses when the browser reports it is offline, when the socket has been
   down for OFFLINE_DELAY_MS, or when a sent write has waited SLOW_SAVE_MS on
   a socket that counts as connected (a half-open socket can take Convex up
   to a minute to notice). The pause ends once the socket is back, every
   write waiting has settled, and the server has answered a probe query sent
   after the latest connect, `online` or `offline` event. The server answers
   queries in order, so by then the screen holds the new connection's
   delivery, and a socket that never noticed the drop has shown it still
   carries answers. The same answer after an `offline` event overrides a
   browser that reports offline while the socket works. */

/** How long the connection must stay down before edits pause, so a short
    blip does not flash a notice. */
export const OFFLINE_DELAY_MS = 2_000
const RETURN_NOTICE_DELAY_MS = 3_000
/** How long a sent write may wait on a connected socket before edits pause. */
export const SLOW_SAVE_MS = 10_000

/** Why saving pauses: `offline` while the connection is down, `slow` while a
    write takes longer than SLOW_SAVE_MS. `waiting` counts the changes sent
    before the pause that have not been confirmed yet. */
export type SavePause = { kind: 'offline' | 'slow'; waiting: number }

/** A time the socket was down, in ms since the epoch; `to` is null while it
    still is. */
export type OfflineWindow = { from: number; to: number | null }

/** What the status reads from the Convex socket. */
export type SocketState = { connected: boolean; everConnected: boolean }

/** A listener hears changes to the pause, its notice and its waiting count.
    When a pause ends, work resumes even if the recovery stays quiet. */
export type SyncListener = (ended: SavePause['kind'] | null, announceRecovery: boolean) => void

/** Creates the status. It starts as able to save, and learns about the
    connection only through setSocket, setOnline and the probe given to
    setProbe (watchConnection). Without a probe every proof is immediate. */
export function createSyncStatus(now = () => Date.now()) {
  let socket: SocketState = { connected: false, everConnected: false }
  let online = true
  let probe: (() => Promise<unknown>) | null = null
  // bumps on every event that makes an earlier probe's answer stale
  let edge = 0
  // whether the server answered a probe sent after the latest event
  let fresh = true
  // when the socket last became connected, so a write sent before a
  // reconnect waits SLOW_SAVE_MS from the reconnect, not from its send
  let connectedAt = Number.NEGATIVE_INFINITY
  let downSince: number | null = null
  // whether the connection counted as down at the last evaluation
  let isDown = false
  let kind: SavePause['kind'] | null = null
  let waiting = 0
  let visible = true
  let showOfflineAfter = 0
  let outage = 0
  let awaitingReconnect = false
  let checkingSocket = false
  let visibleWarnings = 0
  let warning: 'quiet' | 'requested' | 'ready' | 'shown' = 'quiet'
  const offlineDeferred = () => warning === 'quiet' || warning === 'requested'
  let timer: ReturnType<typeof setTimeout> | null = null
  // `offline` holds every time the socket was down while the write waited
  const writes = new Map<symbol, { sentAt: number; counted: boolean; offline: OfflineWindow[] }>()
  const listeners = new Set<SyncListener>()
  const downListeners = new Set<() => void>()
  // the time the socket has been down since, while it is
  let openDown: OfflineWindow | null = null

  const countWaiting = () => [...writes.values()].filter((write) => write.counted).length

  /** Sends a probe after an event that leaves the screen or the socket in
      doubt. Only the answer to the newest probe counts. */
  function prove() {
    const at = ++edge
    fresh = false
    const answered = () => {
      if (at !== edge) return
      fresh = true
      evaluate()
    }
    if (!probe) answered()
    else probe().then(answered, answered)
  }

  /** Works the pause out again, arms the timer for the next change that
      time alone can bring, and tells the listeners when anything changed. */
  function evaluate() {
    const at = now()
    // a browser that reports offline is believed until the server answers
    const down = (!online && !fresh) || (socket.everConnected && !socket.connected)
    if (!down) downSince = null
    else downSince ??= at
    const downChanged = down !== isDown
    isDown = down
    const before = kind
    let wake: number | null = null
    if (down) {
      if (at - (downSince ?? at) >= OFFLINE_DELAY_MS) kind = 'offline'
      else wake = (downSince ?? at) + OFFLINE_DELAY_MS
    } else if (writes.size && socket.connected) {
      // also after a reconnect, when the writes from before it stay unanswered
      const oldest = Math.min(...[...writes.values()].map((w) => Math.max(w.sentAt, connectedAt)))
      if (at - oldest >= SLOW_SAVE_MS) kind = 'slow'
      else wake = oldest + SLOW_SAVE_MS
    } else if (fresh) kind = null
    const ended = before && !kind ? before : null
    const announceRecovery = ended === 'slow' || (ended === 'offline' && warning === 'shown')
    const wasDeferred = offlineDeferred()
    const newOutage = down && !awaitingReconnect
    if (newOutage) {
      awaitingReconnect = true
      outage++
      if (!visibleWarnings) warning = 'quiet'
      showOfflineAfter = Math.max(showOfflineAfter, at + OFFLINE_DELAY_MS)
    }
    if (!socket.connected || fresh) checkingSocket = false
    // After a long idle outage, the first click can arrive during the check.
    if (!down && downChanged) showOfflineAfter = Math.max(showOfflineAfter, at)
    if (!down && (fresh || kind !== 'offline')) awaitingReconnect = false
    // A confirmed reconnect can leave edits paused until earlier saves settle.
    // Keep an existing warning then, but never start one.
    if (!visible || (!down && (kind !== 'offline' || (fresh && warning !== 'shown'))))
      warning = 'quiet'
    if (warning === 'requested' || warning === 'ready') {
      // Give the server time to answer from the later of the warning
      // deadline and the reconnect, even if nobody interacted until now.
      const deadline =
        down && !checkingSocket ? showOfflineAfter : showOfflineAfter + OFFLINE_DELAY_MS
      warning = at >= deadline ? 'ready' : 'requested'
      if (warning === 'requested') wake = Math.min(wake ?? deadline, deadline)
    }
    if (timer) clearTimeout(timer)
    timer = wake === null ? null : setTimeout(evaluate, Math.max(0, wake - at))
    const count = countWaiting()
    if (downChanged) for (const listener of downListeners) listener()
    // the count shows only during a pause
    if (
      kind === before &&
      !(newOutage && kind === 'offline') &&
      offlineDeferred() === wasDeferred &&
      (count === waiting || !kind)
    )
      return
    waiting = count
    for (const listener of listeners) listener(ended, announceRecovery)
  }

  function offlineReported() {
    if (warning === 'ready') warning = 'shown'
  }

  return {
    pause: (): SavePause | null => (kind ? { kind, waiting } : null),
    notice: () =>
      kind ? { kind, waiting, deferred: kind === 'offline' && offlineDeferred() } : null,
    offlineDeferred,
    noticeTopic: () => (kind === 'offline' ? `offline:${outage}` : kind),
    interact() {
      if (!visible || !awaitingReconnect || warning !== 'quiet') return
      warning = 'requested'
      evaluate()
    },
    offlineReported,
    offlineShown() {
      offlineReported()
      visibleWarnings++
      return () => {
        visibleWarnings--
      }
    },
    setVisible(next: boolean) {
      if (next === visible) return
      visible = next
      if (visible) showOfflineAfter = now() + RETURN_NOTICE_DELAY_MS
      evaluate()
    },
    /** Whether the connection is down now, before OFFLINE_DELAY_MS turns
        that into an `offline` pause: the socket dropped, or the browser
        reports offline and the server has not answered since. */
    down: () => isDown,
    /** How many changes are sent and not confirmed yet. */
    unconfirmed: countWaiting,
    /** Records the socket's state. */
    setSocket(next: SocketState) {
      const connecting = next.connected && !socket.connected
      if (connecting) {
        connectedAt = now()
        // The socket can reopen before the browser reports online.
        if (awaitingReconnect) {
          checkingSocket = true
          showOfflineAfter = Math.max(showOfflineAfter, connectedAt)
        }
      }
      if (connecting && openDown) {
        openDown.to = now()
        openDown = null
      }
      if (!next.connected && socket.connected) {
        const down: OfflineWindow = { from: now(), to: null }
        openDown = down
        for (const write of writes.values()) write.offline.push(down)
      }
      socket = next
      if (connecting) prove()
      evaluate()
    },
    /** Records whether the browser reports a network connection. */
    setOnline(next: boolean) {
      if (next === online) return
      online = next
      prove()
      evaluate()
    },
    /** Sets the query that proves the server still answers. */
    setProbe(next: () => Promise<unknown>) {
      probe = next
    },
    /** Records a write that was just sent and answers the function to call
        once it settles. `counted` says it is a change the person made, which
        the notice counts and the close warning protects. The function
        answers every time the socket was down while the write waited, oldest
        first, for "while you were offline", and may be called again. */
    track(counted: boolean): () => OfflineWindow[] {
      const id = Symbol()
      const write = { sentAt: now(), counted, offline: openDown ? [openDown] : [] }
      writes.set(id, write)
      evaluate()
      return () => {
        if (writes.delete(id)) evaluate()
        return write.offline.map((w) => ({ ...w }))
      }
    },
    /** Calls `listener` whenever `down()` changes. Answers a function that
        stops it. */
    subscribeDown(listener: () => void) {
      downListeners.add(listener)
      return () => {
        downListeners.delete(listener)
      }
    },
    /** Calls `listener` on every change (see SyncListener). */
    subscribe(listener: SyncListener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export type SyncStatus = ReturnType<typeof createSyncStatus>

/** The one status the app's store reads. */
export const syncStatus = createSyncStatus()

/** Feeds `status` from the Convex client's connection state, from the
    browser's `online` and `offline` events, which Convex does not read for
    going offline, and from a probe query. The probe is the console gate's
    bare query: one indexed read, false for anyone who is not an operator,
    and never an error, signed in or not. Convex sends a query it holds no
    subscription for to the server, and answers it only with the server's
    reply. Answers a function that stops it. */
export function watchConnection(
  status: SyncStatus,
  client: Pick<ConvexClient, 'connectionState' | 'subscribeToConnectionState' | 'query'>,
  win: Window = window,
) {
  status.setProbe(() => client.query(api.admin.isOperator, {}))
  const readSocket = () => {
    const state = client.connectionState()
    status.setSocket({
      connected: state.isWebSocketConnected,
      everConnected: state.hasEverConnected,
    })
  }
  const readOnline = () => status.setOnline(win.navigator.onLine !== false)
  const inputs = ['pointerdown', 'touchstart', 'click', 'keydown', 'wheel', 'drop'] as const
  const onInput = (event: Event) => {
    if (!event.isTrusted) return
    if (event.type === 'keydown') {
      const { key, altKey, ctrlKey, metaKey } = event as KeyboardEvent
      if (['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'].includes(key)) return
      if (key === 'Tab' && (altKey || ctrlKey || metaKey)) return
    }
    status.interact()
  }
  const stopVisibility = watchVisibility(({ visible }) => status.setVisible(visible))
  readSocket()
  readOnline()
  const stop = client.subscribeToConnectionState(readSocket)
  win.addEventListener('online', readOnline)
  win.addEventListener('offline', readOnline)
  // The window sees a press first so afterPress can hold layout changes.
  // Let input bubble so React reads the new value before any notice renders.
  const page = win.document
  page.addEventListener('input', onInput, { passive: true })
  for (const type of inputs) page.addEventListener(type, onInput, { capture: true, passive: true })
  return () => {
    stop()
    stopVisibility()
    win.removeEventListener('online', readOnline)
    win.removeEventListener('offline', readOnline)
    page.removeEventListener('input', onInput)
    for (const type of inputs) page.removeEventListener(type, onInput, { capture: true })
  }
}
