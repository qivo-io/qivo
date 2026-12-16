import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSyncStatus, OFFLINE_DELAY_MS, SLOW_SAVE_MS, watchConnection } from './syncStatus'

const UP = { connected: true, everConnected: true }
const DOWN = { connected: false, everConnected: true }

/** Lets the probe's answer reach the status. */
const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

describe('sync status', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A connected status whose probes the test answers by hand, newest last. */
  async function connected() {
    const status = createSyncStatus()
    const heard = vi.fn()
    const probes: (() => void)[] = []
    status.setProbe(() => new Promise<void>((resolve) => probes.push(resolve)))
    status.subscribe(heard)
    status.setSocket(UP)
    probes.at(-1)?.()
    await settle()
    const answer = async () => {
      probes.at(-1)?.()
      await settle()
    }
    return { status, heard, probes, answer }
  }

  it('pauses only after the connection stays down, so a blip shows nothing', async () => {
    const { status, heard, answer } = await connected()
    status.setSocket(DOWN)
    status.interact()
    vi.advanceTimersByTime(OFFLINE_DELAY_MS - 1)
    status.setSocket(UP)
    await answer()
    vi.advanceTimersByTime(OFFLINE_DELAY_MS * 2)
    expect(status.pause()).toBeNull()
    expect(heard).not.toHaveBeenCalled()

    status.setSocket(DOWN)
    vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    expect(status.pause()).toEqual({ kind: 'offline', waiting: 0 })
    expect(status.notice()?.deferred).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('tells at once when the connection goes down and comes back, before any pause', async () => {
    const { status, heard, answer } = await connected()
    const down = vi.fn(() => status.down())
    status.subscribeDown(down)
    expect(status.down()).toBe(false)
    status.setSocket(DOWN)
    expect(status.down()).toBe(true)
    status.setSocket(UP)
    await answer()
    expect(status.down()).toBe(false)
    expect(down.mock.results.map((r) => r.value)).toEqual([true, false])
    expect(heard).not.toHaveBeenCalled()
    // a browser that reports offline counts until the server answers
    status.setOnline(false)
    expect(status.down()).toBe(true)
    await answer()
    expect(status.down()).toBe(false)
  })

  it('ends a browser-offline pause only once the server answers, also when the socket never dropped', async () => {
    const { status, answer } = await connected()
    status.setOnline(false)
    vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    expect(status.pause()?.kind).toBe('offline')
    status.setOnline(true)
    // the socket may be dead without knowing it
    expect(status.pause()?.kind).toBe('offline')
    await answer()
    expect(status.pause()).toBeNull()
  })

  it('believes the server over a browser that reports offline while the socket works', async () => {
    const { status, answer } = await connected()
    status.setOnline(false)
    await answer()
    vi.advanceTimersByTime(OFFLINE_DELAY_MS * 2)
    expect(status.pause()).toBeNull()
  })

  it('lets a reconnect at the end of the return delay finish its server check quietly', async () => {
    const { status, heard, answer } = await connected()
    status.setVisible(false)
    status.setSocket(DOWN)
    vi.advanceTimersByTime(5_000)
    status.setVisible(true)
    status.interact()
    vi.advanceTimersByTime(2_900)
    status.setSocket(UP)
    vi.advanceTimersByTime(300)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 0, deferred: true })
    await answer()
    expect(status.pause()).toBeNull()
    expect(heard).toHaveBeenLastCalledWith('offline', false)
  })

  it.each(['socket', 'browser'])(
    'lets the first click after a long idle outage wait for the %s reconnect check',
    async (source) => {
      const { status, heard, answer } = await connected()
      if (source === 'socket') status.setSocket(DOWN)
      else status.setOnline(false)
      vi.advanceTimersByTime(10_000)
      if (source === 'socket') status.setSocket(UP)
      else status.setOnline(true)
      vi.advanceTimersByTime(100)
      status.interact()
      vi.advanceTimersByTime(500)
      expect(status.notice()).toEqual({ kind: 'offline', waiting: 0, deferred: true })
      await answer()
      expect(status.pause()).toBeNull()
      expect(heard).toHaveBeenLastCalledWith('offline', false)
    },
  )

  it('lets a reopened socket answer while the browser still reports offline', async () => {
    const { status, heard, answer } = await connected()
    status.setVisible(false)
    status.setSocket(DOWN)
    status.setOnline(false)
    vi.advanceTimersByTime(5_000)
    status.setVisible(true)
    status.interact()
    vi.advanceTimersByTime(2_800)
    status.setSocket(UP)
    vi.advanceTimersByTime(400)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 0, deferred: true })
    await answer()
    expect(status.pause()).toBeNull()
    expect(heard).toHaveBeenLastCalledWith('offline', false)
  })

  it('rechecks the deadline if the socket returns before a requested warning is shown', async () => {
    const { status, heard, answer } = await connected()
    status.setSocket(DOWN)
    vi.advanceTimersByTime(4_000)
    status.interact()
    expect(status.notice()?.deferred).toBe(false)
    status.setSocket(UP)
    vi.advanceTimersByTime(300)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 0, deferred: true })
    await answer()
    expect(status.pause()).toBeNull()
    expect(heard).toHaveBeenLastCalledWith('offline', false)
  })

  it('explains a continuing pause if the new connection never answers', async () => {
    const { status } = await connected()
    status.setVisible(false)
    status.setSocket(DOWN)
    vi.advanceTimersByTime(5_000)
    status.setVisible(true)
    vi.advanceTimersByTime(2_900)
    status.setSocket(UP)
    status.interact()
    vi.advanceTimersByTime(2_100)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 0, deferred: false })
  })

  it('keeps the warning on screen through another drop while saving stays paused', async () => {
    const { status, heard, answer } = await connected()
    const saved = status.track(true)
    status.setSocket(DOWN)
    status.interact()
    vi.advanceTimersByTime(2_000)
    status.offlineShown()
    status.setSocket(UP)
    await answer()
    status.setSocket(DOWN)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 1, deferred: false })
    status.setSocket(UP)
    await answer()
    saved()
    expect(heard).toHaveBeenLastCalledWith('offline', true)
  })

  it('keeps a quick recovery quiet when the browser reports online after the server answers', async () => {
    const { status, heard, answer } = await connected()
    const saved = status.track(true)
    status.setVisible(false)
    status.setSocket(DOWN)
    status.setOnline(false)
    vi.advanceTimersByTime(5_000)
    status.setVisible(true)
    status.interact()
    vi.advanceTimersByTime(1_000)
    status.setSocket(UP)
    await answer()
    vi.advanceTimersByTime(3_000)
    status.setOnline(true)
    status.interact()
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 1, deferred: true })
    saved()
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 0, deferred: true })
    await answer()
    expect(status.pause()).toBeNull()
    expect(heard).toHaveBeenLastCalledWith('offline', false)
  })

  it('waits out a new blip while a save from a quick recovery is still pending', async () => {
    const { status, heard, answer } = await connected()
    const saved = status.track(true)
    status.setVisible(false)
    status.setSocket(DOWN)
    vi.advanceTimersByTime(5_000)
    status.setVisible(true)
    status.setSocket(UP)
    await answer()
    vi.advanceTimersByTime(4_000)
    status.setSocket(DOWN)
    status.interact()
    vi.advanceTimersByTime(OFFLINE_DELAY_MS - 1)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 1, deferred: true })
    vi.advanceTimersByTime(1)
    expect(status.notice()).toEqual({ kind: 'offline', waiting: 1, deferred: false })
    status.offlineShown()
    status.setSocket(UP)
    await answer()
    saved()
    expect(heard).toHaveBeenLastCalledWith('offline', true)
  })

  it('does not count a socket that never connected as offline', () => {
    const status = createSyncStatus()
    status.setSocket({ connected: false, everConnected: false })
    vi.advanceTimersByTime(OFFLINE_DELAY_MS * 2)
    expect(status.pause()).toBeNull()
  })

  it('counts the changes sent before the drop and ends once they settle and the server answers', async () => {
    const { status, heard, probes, answer } = await connected()
    const first = status.track(true)
    const second = status.track(true)
    const background = status.track(false)
    status.setSocket(DOWN)
    status.interact()
    vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    expect(status.pause()).toEqual({ kind: 'offline', waiting: 2 })
    status.offlineShown()
    expect(status.unconfirmed()).toBe(2)

    status.setSocket(UP)
    const reconnectProbe = probes.length
    first()
    second()
    background()
    // the writes settled, and the probe sent after the reconnect is unanswered
    expect(status.pause()?.kind).toBe('offline')
    // an answer to an older probe proves nothing about the new connection
    probes[reconnectProbe - 2]?.()
    await settle()
    expect(status.pause()?.kind).toBe('offline')
    await answer()
    expect(status.pause()).toBeNull()
    expect(heard).toHaveBeenLastCalledWith('offline', true)
  })

  it('pauses for a write that waits too long on a connected socket and ends when it settles', async () => {
    const { status, heard } = await connected()
    const settleWrite = status.track(true)
    vi.advanceTimersByTime(SLOW_SAVE_MS - 1)
    expect(status.pause()).toBeNull()
    vi.advanceTimersByTime(1)
    expect(status.pause()).toEqual({ kind: 'slow', waiting: 1 })
    settleWrite()
    expect(status.pause()).toBeNull()
    expect(heard).toHaveBeenLastCalledWith('slow', true)
  })

  it('times a write sent before a reconnect from the reconnect', async () => {
    const { status } = await connected()
    status.track(true)
    status.setSocket(DOWN)
    vi.advanceTimersByTime(SLOW_SAVE_MS * 3)
    expect(status.pause()?.kind).toBe('offline')
    status.setSocket(UP)
    vi.advanceTimersByTime(SLOW_SAVE_MS - 1)
    expect(status.pause()?.kind).toBe('offline')
    vi.advanceTimersByTime(1)
    expect(status.pause()?.kind).toBe('slow')
  })

  it('reads the Convex connection state and the browser events, and probes with a query', async () => {
    const status = createSyncStatus()
    const state = { isWebSocketConnected: true, hasEverConnected: true }
    let changed = () => {}
    const answers: (() => void)[] = []
    const client = {
      connectionState: () => state,
      subscribeToConnectionState: (cb: () => void) => {
        changed = cb
        return () => {}
      },
      query: vi.fn(() => new Promise<void>((resolve) => answers.push(resolve))),
    } as unknown as Parameters<typeof watchConnection>[1]
    const win = new EventTarget() as Window
    Object.defineProperty(win, 'navigator', { value: { onLine: true } })
    Object.defineProperty(win, 'document', { value: new EventTarget() })
    watchConnection(status, client, win)
    Object.assign(state, { isWebSocketConnected: false })
    changed()
    vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    expect(status.pause()?.kind).toBe('offline')
    Object.assign(state, { isWebSocketConnected: true })
    changed()
    expect(status.pause()?.kind).toBe('offline')
    // one probe for the first connect, one for the reconnect
    expect(client.query).toHaveBeenCalledTimes(2)
    answers[1]()
    await settle()
    expect(status.pause()).toBeNull()

    Object.defineProperty(win.navigator, 'onLine', { value: false })
    win.dispatchEvent(new Event('offline'))
    vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    expect(status.pause()?.kind).toBe('offline')
  })
})
