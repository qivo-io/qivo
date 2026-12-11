/* A large Board, driven in a real browser without a backend.
 * Usage: node scripts/board-large-smoke.mjs
 * Builds the benchmark page (scripts/perf/page.mjs) from this checkout,
 * serves it on loopback and opens the Board of one project at the design
 * size of a project with its sub-projects: 1,000 tasks, a fifth of them
 * Done, in three sub-projects. The Board opens on about 900 cards in three
 * lanes, over 80 of them in the first lane's To Do. With the CPU 4x
 * slower and the page's animation frames held from the Board's first
 * commit, so no slice mounts until the drive lets it, it checks the first
 * commit's size, the busy mark, Tab through the waiting space and focus
 * that follows a moved card; then, while slices go on, a drag and Ctrl+F.
 * Then, at full speed, a drag between statuses, keyboard focus through a
 * card and back from the task window, Find on the last card, scrolling
 * back into a lane that changed above the view and the owner picker on
 * the first tap of a touch screen. Last, it opens the pooled Board at 4x,
 * checks that the cards after its first screen mount in six slices or
 * more, none with more than half of them, and prints its longest frame.
 * No page may log an error. Writes go to the page's synthetic transport
 * only. */
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { buildPage, serve } from './perf/page.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/* The open and Done tasks of the design size's project at their sum, as
   the Board reads both, and one hidden sub-project. The checks need a
   Board that mounts in slices (over 300 cards; a parent of the generated
   workspace is no card of its own) whose first lane's cells reach past
   the first screen. */
const WORKSPACE = 'tasks=1000&programs=1&subprojects=3&done=0.2&hidden=1'
const slow = { timeout: 120_000 }
const log = (message) => console.log(`[board-large] ${message}`)
if (process.argv.length > 2) {
  console.error(
    `[board-large] takes no options, not ${process.argv.slice(2).join(' ')}. It drives one project at its design size, 800 open and 200 Done tasks.`,
  )
  process.exit(1)
}
// the most cards a first screen of 1000px and 500px more holds in each of
// five status columns, at the least a card takes (MIN_CARD_PITCH, 63px)
const FIRST_SCREEN_CARDS = 5 * Math.ceil(1500 / 63)
/* A slice mounts at most twice the cards of the slice before it, the first
   8 (src/lib/mountScheduler.ts), so however fast the machine, the 800 or
   so cards after the pooled Board's first screen take 7 slices or more,
   none of more than 40% of them. A Board that mounts them in one commit,
   in a few large ones or a cell at a time falls short of 6 slices or puts
   more than half of them in one. */
const LEAST_SLICES = 6
const pending = () => !!document.querySelector('[data-board-mount="pending"]')

const temporary = await mkdtemp(join(tmpdir(), 'qivo-board-large-'))
// Ctrl-C or a stop skips the finally below, so remove the build here.
for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
])
  process.once(signal, () => {
    rmSync(temporary, { recursive: true, force: true })
    process.exit(code)
  })
let server
let browser
try {
  const outDir = join(temporary, 'dist')
  await buildPage(root, outDir, temporary)
  server = await serve(outDir)
  // the handlers above stop the run; the browser goes with the process
  browser = await chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false })
  const errors = []
  /** A new page in its own context, its errors collected. */
  const open = async (options = {}) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      ...options,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(30_000)
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    const cdp = await context.newCDPSession(page)
    return { context, page, cpu: (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate }) }
  }
  const address = `${server.origin}/?${WORKSPACE}&view=overview&latency=0&mbps=10000`
  /** Opens the Board, noting how many cards its first commit held, the
      cards each task after it added, and every long animation frame from
      the first card on. With `hold`, the animation frame callbacks due
      from the first commit on wait in window.__frames until the drive
      runs them. */
  const openBoard = async (page, { hold = false } = {}) => {
    // a fast network: this checks the Board, not how long results take
    await page.goto(address)
    // the project the app opens, once startup's check let it (App.tsx)
    await page.locator('[data-workspace-view]').first().waitFor(slow)
    await page.evaluate((hold) => {
      const state = {
        first: null,
        firstAt: null,
        added: [],
        frames: [],
        observer: null,
        seen: null,
      }
      window.__boardOpen = state
      // held in the state, so the read below can take the frames it has
      // not delivered yet
      state.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) state.frames.push(entry)
      })
      state.observer.observe({ type: 'long-animation-frame' })
      // A callback asked for before the first commit is held too, as the
      // mount scheduler can ask for its first frame before the commit's
      // cards reach the observer below.
      if (hold) {
        const original = window.requestAnimationFrame
        const frames = { held: [], holding: false, original }
        window.__frames = frames
        window.requestAnimationFrame = (callback) =>
          original((time) => (frames.holding ? frames.held.push(callback) : callback(time)))
      }
      // A task's DOM changes reach the observer in one call after it, so
      // each call after the first commit's is one task: a slice, or what
      // the drive did.
      let cards = 0
      state.seen = new MutationObserver(() => {
        const count = document.querySelectorAll('.board-card').length
        if (count > cards && state.first === null) {
          state.first = count
          state.firstAt = performance.now()
          if (hold) window.__frames.holding = true
        } else if (count > cards) state.added.push(count - cards)
        cards = count
      })
      state.seen.observe(document.body, { childList: true, subtree: true })
    }, hold)
    await page
      .locator('[data-view-switch]')
      .getByRole('radio', { name: 'Board', exact: true })
      .click(slow)
    await page.locator('[data-card]').first().waitFor(slow)
  }
  /** What openBoard noted: the first commit's cards, the cards each task
      added since, and the long animation frames (over 50ms) after the
      first card, with those the observer has not delivered yet. Stops
      noting. */
  const boardOpening = (page) =>
    page.evaluate(() => {
      const { first, firstAt, added, frames, observer, seen } = window.__boardOpen
      seen.disconnect()
      frames.push(...observer.takeRecords())
      observer.disconnect()
      return {
        first,
        added,
        frames: frames.filter((f) => f.startTime > firstAt).map((f) => f.duration),
      }
    })

  const { page, cpu } = await open()
  await cpu(4)
  await openBoard(page, { hold: true })
  const { first: firstCommit } = await boardOpening(page)
  assert.ok(
    firstCommit > 0 && firstCommit <= FIRST_SCREEN_CARDS,
    `The first commit must hold the first screen only, not ${firstCommit} cards`,
  )
  const pane = page.locator('[data-workspace-view="kanban"] [data-scroll]')
  assert.equal(await pane.getAttribute('aria-busy'), 'true', 'A mounting Board must be busy')
  assert.equal(
    await page
      .locator('[data-deferred-block]')
      .first()
      .evaluate((block) => getComputedStyle(block).contentVisibility),
    'auto',
    'Blocks of cards must skip layout offscreen',
  )
  log(`the first commit held ${firstCommit} cards and the Board is busy`)

  // Tab from the last mounted card of a cell into its waiting space lands
  // on the next card's first control: a task's title, or a parent card's
  // heading. The page's animation frames are held from the first commit
  // until after the focus check below: the first slice waits for a frame
  // (src/lib/mountScheduler.ts), so every cell keeps the cards and the
  // waiting space of the first screen through both checks, however fast
  // the machine is.
  const lane = page.locator('.board-lane').first()
  const todo = lane.locator('[data-board-cell][data-status="todo"]')
  const progress = lane.locator('[data-board-cell][data-status="progress"]')
  // the first cell, in Board order, that holds cards and still waits for more
  const waiting = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('[data-board-cell]')]
    const cell = cells.find(
      (it) => it.querySelector('[data-board-pending]') && it.querySelector('.board-card'),
    )
    if (!cell) return null
    cell.setAttribute('data-smoke-cell', '')
    const keys = cell.querySelectorAll('[data-focus-key]')
    keys[keys.length - 1].focus()
    return cell.querySelectorAll('.board-card').length
  })
  assert.ok(waiting > 0, 'A cell must still wait for cards')
  await page.keyboard.press('Tab')
  assert.deepEqual(
    await page.evaluate(() => {
      const cell = document.querySelector('[data-smoke-cell]')
      const card = document.activeElement?.closest('.board-card')
      const first = [...(card?.querySelectorAll('[data-focus-key]') ?? [])].find(
        (element) => element.tabIndex >= 0,
      )
      return {
        index: [...cell.querySelectorAll('.board-card')].indexOf(card),
        first: !!first && first === document.activeElement,
      }
    }),
    { index: waiting, first: true },
    'Tab into the waiting space must land on the next card',
  )
  log('Tab through the waiting space lands on the next card')

  // Focus stays on a card that moves into a cell whose cards still wait:
  // the first waiting cell, and a card from another cell of its lane.
  const move = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('[data-board-cell]')]
    for (const to of cells) {
      if (!to.querySelector('[data-board-pending]')) continue
      const lane = to.getAttribute('data-board-cell')
      const from = cells.find(
        (cell) =>
          cell !== to &&
          cell.getAttribute('data-board-cell') === lane &&
          cell.querySelectorAll('[data-card]').length > 1,
      )
      const card = from?.querySelectorAll('[data-card]')[1]
      if (card)
        return { id: card.getAttribute('data-card'), status: to.getAttribute('data-status') }
    }
    return null
  })
  assert.ok(move, 'A waiting cell must have a card of its lane to take')
  await page.locator(`[data-card="${move.id}"] [data-focus-key="title"]`).focus()
  await page.evaluate(({ id, status }) => window.PLANNER.updateIssue(id, { status }), move)
  await page.waitForFunction(
    ({ id, status }) =>
      document.activeElement
        ?.closest(`[data-status="${status}"] [data-card]`)
        ?.getAttribute('data-card') === id,
    move,
    { polling: 20 },
  )
  log('focus follows a card into a waiting cell')
  // the frames go back, and the ones held run
  await page.evaluate(() => {
    const { held, original } = window.__frames
    window.__frames.holding = false
    window.requestAnimationFrame = original
    delete window.__frames
    for (const callback of held) requestAnimationFrame(callback)
  })

  // A drag while the Board mounts writes once. Each drag drops near the
  // top of the first lane's In Progress cell, which the lane's sticky
  // heading covers once the Board scrolled past the lane's top, as focus
  // that followed a card into a cell can scroll it.
  const toTop = () => pane.evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }))
  await toTop()
  const dragged = todo.locator('[data-card][draggable="true"]').first()
  const draggedId = await dragged.getAttribute('data-card')
  let writes = await page.evaluate(() => window.__perf.writes)
  assert.ok(await page.evaluate(pending), 'The Board must still be mounting')
  await dragged.dragTo(progress, { targetPosition: { x: 12, y: 12 } })
  await page.waitForFunction(
    (id) => window.PLANNER.anyTask(id)?.status === 'progress',
    draggedId,
    slow,
  )
  // the server counts a write once its results reach the page
  await page.waitForFunction((count) => window.__perf.writes > count, writes, slow)
  await page.waitForTimeout(500)
  assert.equal(
    await page.evaluate(() => window.__perf.writes),
    writes + 1,
    'The drag must write once',
  )
  log('a drag during slicing writes once')

  // Ctrl+F mounts every card before the browser searches.
  if (await page.evaluate(pending)) {
    await page.keyboard.press('Control+f')
    assert.equal(await page.evaluate(pending), false, 'Ctrl+F must complete the Board')
    log('Ctrl+F completes the Board')
  } else log('the Board finished before Ctrl+F; its unit test covers it')
  await page.waitForFunction(
    () => !document.querySelector('[data-board-mount="pending"]'),
    null,
    slow,
  )
  assert.equal(await pane.getAttribute('data-board-mount'), 'complete')
  assert.equal(await pane.getAttribute('aria-busy'), null, 'A complete Board must not be busy')
  await cpu(1)
  // every task but the parents, whose subtasks are their cards, as the
  // stand-in server counts them
  const boardCards = await page.evaluate(() => window.__perf.boardCards)
  assert.equal(
    await page.locator('[data-card]').count(),
    boardCards,
    'The Board must show every task',
  )
  log(`the Board shows all ${boardCards} of its tasks`)

  const first = todo.locator('[data-card][draggable="true"]').first()
  const id = await first.getAttribute('data-card')
  const title = await page.evaluate((id) => window.PLANNER.anyTask(id).title, id)
  const titleButton = first.getByRole('button', { name: title, exact: true })
  const focusedCard = () =>
    page.evaluate(() => ({
      card: document.activeElement?.closest('[data-card]')?.getAttribute('data-card') ?? null,
      owner: document.activeElement?.getAttribute('data-assignee-edit') ?? null,
      label: document.activeElement?.getAttribute('aria-label') ?? null,
    }))

  // Tab from a card's title reaches its owner, Enter on the title opens the
  // task and Escape brings focus back to the title.
  await titleButton.focus()
  await page.keyboard.press('Tab')
  assert.deepEqual(
    await focusedCard(),
    {
      card: id,
      owner: id,
      label: await first.locator('[data-assignee-edit]').getAttribute('aria-label'),
    },
    'Tab from the title must reach its owner button',
  )
  await titleButton.focus()
  await page.keyboard.press('Enter')
  await page.locator('[data-task-close]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-task-close]').waitFor({ state: 'detached' })
  await page.waitForFunction(
    (id) =>
      document.activeElement?.closest('[data-card]')?.getAttribute('data-card') === id &&
      document.activeElement.matches('button:not([data-assignee-edit])'),
    id,
  )
  log('focus moves through a card and returns from its task')

  // One drag from To Do into In Progress writes once.
  writes = await page.evaluate(() => window.__perf.writes)
  await toTop()
  await first.dragTo(progress, { targetPosition: { x: 12, y: 12 } })
  await page.waitForFunction((id) => window.PLANNER.anyTask(id)?.status === 'progress', id, slow)
  // the server counts a write once its results reach the page; then no
  // second write may follow
  await page.waitForFunction((count) => window.__perf.writes > count, writes, slow)
  await page.waitForTimeout(500)
  assert.equal(
    await page.evaluate(() => window.__perf.writes),
    writes + 1,
    'The drag must write once',
  )
  assert.equal(await progress.locator(`[data-card="${id}"]`).count(), 1)
  log('a drag between statuses writes once')

  // Find reaches the last card, wherever it is on the Board: the last task
  // of the Board's answer, which the Board shows without the workspace
  // holding its tasks (tasks load on demand).
  const last = await page.evaluate(() => {
    const answer = window.PLANNER.boardRead('board:desktop').value
    return answer?.state === 'ok' ? answer.rows.at(-1)?.title : null
  })
  assert.equal(
    await page.evaluate((text) => window.find(text, true), last),
    true,
    'Find must reach the last task',
  )
  log('Find reaches the last task')

  // A lane whose cards change while it is above the view: scrolling back
  // into it keeps the cards in view in place. A body the browser still
  // skipped would keep the height it last rendered at (Kanban).
  const changed = await page.evaluate(async () => {
    const frames = async (n) => {
      for (let i = 0; i < n; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    const pane = document.querySelector('[data-workspace-view="kanban"] [data-scroll]')
    const bodies = () => document.querySelectorAll('.board-lane-body')
    if (bodies().length < 3) return { lanes: bodies().length }
    const P = window.PLANNER
    const box = () => bodies()[1].getBoundingClientRect()
    const view = pane.getBoundingClientRect()
    // the lane's foot comes into view, then goes far above it
    pane.scrollTop += box().bottom - view.top - view.height / 2
    await frames(3)
    pane.scrollTop += view.height * 2
    await frames(3)
    const before = box().height
    // 40 of its cards move into its tallest column (the stand-in server
    // takes status changes, not moves between lanes)
    const cards = [...bodies()[1].querySelectorAll('[data-card]')].map((card) =>
      P.anyTask(card.getAttribute('data-card')),
    )
    const count = new Map()
    for (const it of cards) count.set(it.status, (count.get(it.status) ?? 0) + 1)
    const tallest = [...count].sort((a, b) => b[1] - a[1])[0][0]
    const moving = cards
      .filter((it) => it.status !== tallest && !it.parent && !it.children?.length)
      .slice(0, 40)
    const writes = window.__perf.writes
    for (const it of moving) P.setStatus(it.id, tallest)
    // the changes land while the lane is above the view: the server answered
    // each, and each card stands in its new column
    const landed = () =>
      window.__perf.writes >= writes + moving.length &&
      moving.every((it) =>
        bodies()[1].querySelector(`[data-status="${tallest}"] [data-card="${it.id}"]`),
      )
    for (let waited = 0; waited < 30_000 && !landed(); waited += 50)
      await new Promise((resolve) => setTimeout(resolve, 50))
    if (!landed()) throw new Error(`The ${moving.length} status changes did not land within 30 s`)
    await frames(3)
    // back up a step at a time: a card in view moves by the step alone
    let jump = 0
    for (let step = 0; step < 100 && box().bottom < view.top + view.height / 2; step++) {
      const card = document
        .elementFromPoint(view.left + view.width / 2, view.top + view.height * 0.6)
        ?.closest('[data-card]')
      const top = card?.getBoundingClientRect().top
      const from = pane.scrollTop
      pane.scrollTop = from - 150
      await frames(3)
      if (card?.isConnected && top !== undefined)
        jump = Math.max(
          jump,
          Math.abs(card.getBoundingClientRect().top - top - (from - pane.scrollTop)),
        )
    }
    return { lanes: bodies().length, before, after: box().height, jump }
  })
  assert.ok(changed.lanes >= 3, `The Board must have three lanes, not ${changed.lanes}`)
  assert.ok(
    changed.after - changed.before > 500,
    `The lane must grow, not go from ${changed.before}px to ${changed.after}px`,
  )
  assert.ok(changed.jump <= 100, `Scrolling back into the lane moved its cards ${changed.jump}px`)
  log(
    `scrolling back into a lane that changed above the view moved its cards ${Math.round(changed.jump)}px`,
  )

  // A tap on a card's owner button opens the picker on a touch screen.
  const touch = await open({ hasTouch: true })
  await openBoard(touch.page)
  const owner = touch.page.locator('.board-card [data-assignee-edit]').first()
  assert.equal(await owner.evaluate((el) => !!el.closest('[data-card-live]')), false)
  await owner.tap()
  await touch.page.getByRole('dialog').waitFor()
  assert.equal(
    await touch.page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),
    true,
    'The picker must take focus',
  )
  await touch.context.close()
  log('the owner picker opens on the first tap')

  // The pooled Board at 4x mounts the cards after its first screen in
  // slices. How many slices and how many cards each adds, unlike how long
  // they take, do not depend on the machine (LEAST_SLICES).
  const pooled = await open()
  await pooled.page.goto(address)
  await pooled.page.locator('[data-workspace-view]').first().waitFor(slow)
  await pooled.page.evaluate(() => window.PLANNER.saveUI({ metaViz: 'pool' }))
  await pooled.cpu(4)
  await openBoard(pooled.page)
  await pooled.page.waitForFunction(
    () => !document.querySelector('[data-board-mount="pending"]'),
    null,
    slow,
  )
  const mounted = await boardOpening(pooled.page)
  const after = mounted.added.reduce((sum, n) => sum + n, 0)
  const most = Math.max(0, ...mounted.added)
  const longest = Math.max(0, ...mounted.frames)
  assert.ok(
    mounted.added.length >= LEAST_SLICES && most <= after / 2,
    `The pooled Board must mount the ${after} cards after its first screen in ${LEAST_SLICES} slices or more, none with more than half of them, not ${mounted.added.length} of at most ${most}`,
  )
  await pooled.context.close()
  log(
    `the pooled Board at 4x mounted ${mounted.first} cards at once and ${after} in ${mounted.added.length} slices of at most ${most}, with ${mounted.frames.length} frames over 50ms, the longest ${Math.round(longest)}ms`,
  )

  assert.deepEqual(errors, [], 'The page logged errors')
  log('passed')
} finally {
  await browser?.close()
  await server?.close()
  await rm(temporary, { recursive: true, force: true })
}
