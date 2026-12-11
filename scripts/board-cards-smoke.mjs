/* Grouped-card regression against the Northstar development demo.
 * Usage: node scripts/board-cards-smoke.mjs [baseURL]
 * Requires a running dev server. Creates one temporary parent with three
 * subtasks in Electronics and one task in Firmware; finally removes only
 * those tasks and puts back the person's saved view preferences, never
 * seeds or resets. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { ConvexHttpClient } from 'convex/browser'
import { makeFunctionReference } from 'convex/server'
import { chromium } from 'playwright'
import {
  inspectBrowserDemo,
  loadBrowserDemo,
  navProject,
  purgeDeletedTasks,
  signInDemo,
} from './browser-demo.mjs'

const demo = loadBrowserDemo(process.argv[2] ?? 'http://localhost:5199')
const before = await inspectBrowserDemo(demo)
const prefix = `Board cards ${randomUUID().slice(0, 8)}`
const fixtures = [
  { id: randomUUID(), title: `${prefix} parent` },
  { id: randomUUID(), title: `${prefix} owned child` },
  { id: randomUUID(), title: `${prefix} unassigned child` },
  { id: randomUUID(), title: `${prefix} review child` },
  // keeps Firmware's lane on the searched Board, which drops a lane with
  // no card, so the drag checks have another sub-project's cells
  { id: randomUUID(), title: `${prefix} other lane task` },
]
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(error.message))
const log = (message) => console.log(`[board-cards] ${message}`)
/* A Board that the drive opened stays loaded, hidden, while another view
   of its scope shows (KeptView), after the shown view: Board selectors look
   in the shown one, which alone has data-workspace-view. */
const SHOWN = '[data-workspace-view]'
const card = (id) => page.locator(`${SHOWN} [data-card="${id}"]`)
const family = (parentId) => page.locator(`${SHOWN} [data-parent-card="${parentId}"]`)
const lane = (id) =>
  page
    .locator(`${SHOWN} [data-swimlane-panel]`)
    .filter({ has: page.locator(`[data-lane="${id}"]`) })
const cell = (laneId, status) => lane(laneId).locator(`[data-board-cell][data-status="${status}"]`)
// the person's saved view preferences as sign-in found them (prefs.get),
// which the drive changes. Opening Luma Sensor's Board makes it the
// remembered project, and the drive switches the layout and Focus.
let initialUI
let passed = false

/* The desktop Board's slot, whose answer (tasks.board) brings the cards
   and their parents (views/board/useBoardView.ts BOARD_SLOTS). */
const BOARD = 'board:desktop'

/* The fixture's tasks as the Board's answer brings them (P.viewTask), once
   it brings all of them, in the fixture's order: the store holds no task
   list, so the drive reads the view's own models. */
async function boardTasks() {
  const uuids = fixtures.map((task) => task.id)
  await page.waitForFunction(
    ({ uuids, slot }) => uuids.every((uuid) => window.PLANNER.viewTask(slot, uuid)),
    { uuids, slot: BOARD },
    { timeout: 30000 },
  )
  return page.evaluate(
    ({ uuids, slot }) =>
      uuids.map((uuid) => {
        const it = window.PLANNER.viewTask(slot, uuid)
        return { id: it.id, status: it.status, parent: it.parent, project: it.project }
      }),
    { uuids, slot: BOARD },
  )
}

/* The fixture's tasks as the server stores them, read over `client`, an
   HTTP client signed in as the drive's person, through the task window's
   read of each by its uuid in organization `orgId` (taskWindow.task). A
   task the read does not answer `ok` is undefined. */
function storedTasks(client, orgId) {
  return Promise.all(
    fixtures.map(async ({ id }) => {
      const answer = await client.query(makeFunctionReference('taskWindow:task'), {
        org_id: orgId,
        ref: id,
      })
      return answer?.state === 'ok' ? answer.task : undefined
    }),
  )
}

async function assertActualCards(ids) {
  await page.waitForFunction(
    ({ ids, shown }) => {
      const actual = [...document.querySelectorAll(`${shown} [data-card]`)].map(
        (el) => el.dataset.card,
      )
      return actual.length === ids.length && ids.every((id) => actual.includes(id))
    },
    { ids, shown: SHOWN },
  )
  const actual = await page
    .locator(`${SHOWN} [data-card]`)
    .evaluateAll((els) => els.map((el) => el.dataset.card))
  assert.equal(new Set(actual).size, actual.length, 'An actual task appears more than once')
  assert.deepEqual(actual.sort(), [...ids].sort(), 'A filtered-out task entered the board')
}

/* A column's count on the shown Board. It shows … until the Board's answer
   for the filters on screen arrives (Kanban.tsx ColHeaderRow), which can
   come after the cards, since the Board narrows its last answer by the
   new text first. */
async function statusCount(status) {
  const selector = `${SHOWN} [data-status-count="${status}"]`
  await page.waitForFunction((selector) => {
    const text = document.querySelector(selector)?.textContent.trim()
    return text !== undefined && text !== '…'
  }, selector)
  return (await page.locator(selector).innerText()).trim()
}

async function assertGroup(parentId, laneId, status, children) {
  const wrapper = cell(laneId, status).locator(`[data-parent-card="${parentId}"]`)
  await wrapper.waitFor({ state: 'visible' })
  assert.equal(await wrapper.count(), 1, 'A parent has multiple cards in one column and swimlane')
  const actual = await wrapper
    .locator('[data-card]')
    .evaluateAll((els) => els.map((el) => el.dataset.card))
  assert.deepEqual(
    actual.sort(),
    [...children].sort(),
    'The family card has the wrong actual tasks',
  )
  assert.equal(
    await wrapper.locator('button[aria-expanded]:not([data-assignee-edit])').count(),
    0,
    'Family rows must not require expanding an overview',
  )
  assert.doesNotMatch(await wrapper.innerText(), /whole family/i)
  const heading = wrapper.locator(`[data-parent-heading="${parentId}"]`)
  assert.equal(
    await heading.getAttribute('draggable'),
    'false',
    'A parent heading can change status by drag',
  )
  assert.doesNotMatch(await heading.innerText(), /\b(Backlog|Todo|In progress|In review|Done)\b/)
  return wrapper
}

async function assertOpacities(ids) {
  const opacity = await page.evaluate((ids) => {
    return ids.map((id) => {
      let el = document.querySelector(`[data-card="${id}"]`)
      if (!el) throw new Error(`Missing actual task ${id}`)
      let product = 1
      while (el && el !== document.body) {
        product *= Number(getComputedStyle(el).opacity)
        el = el.parentElement
      }
      return product
    })
  }, ids)
  assert.ok(
    opacity.every((value) => value >= 0.99),
    'Hover dimmed another task or its family',
  )
}

async function openAndClose(id, target = card(id), hasStatus = true) {
  await target.click()
  await page.locator('[data-issue-key]').first().waitFor({ state: 'visible' })
  assert.equal((await page.locator('[data-issue-key]').first().textContent()).trim(), id)
  assert.match(page.url(), new RegExp(`/tasks/${id.toLowerCase()}$`))
  assert.equal(await page.locator('[aria-label="Status"]').count(), hasStatus ? 1 : 0)
  await page.keyboard.press('Escape')
  await page.locator('[data-issue-key]').waitFor({ state: 'detached' })
}

async function dragChild(id, laneId, status) {
  const target = cell(laneId, status)
  await target.scrollIntoViewIfNeeded()
  await card(id).dragTo(target, { targetPosition: { x: 12, y: 12 } })
  // the dragged card's task as the Board's answer brings it, painted
  await page.waitForFunction(({ id, status }) => window.PLANNER.anyTask(id)?.status === status, {
    id,
    status,
  })
}

async function waitForMutations() {
  await page.evaluate(async () => {
    const { convex } = await import('/src/lib/convex.ts')
    window.__boardSmokeConnectionState = () => convex.connectionState()
  })
  // Playwright polls only synchronous predicates; a Promise is immediately
  // truthy and would let this barrier finish while a write is still pending.
  await page.waitForFunction(() => window.__boardSmokeConnectionState().inflightMutations === 0)
  await page.evaluate(() => delete window.__boardSmokeConnectionState)
}

async function assertDragBoundary(id, sourceProject, otherProject) {
  const selector = (project, status) =>
    `${SHOWN} [data-board-cell="${project}"][data-status="${status}"]`
  const source = selector(sourceProject, 'todo')
  const empty = selector(sourceProject, 'progress')
  const invalid = selector(otherProject, 'done')
  const transfer = await page.evaluateHandle(() => new DataTransfer())
  const hover = (target) =>
    page.locator(target).evaluate((el, dataTransfer) => {
      const event = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer })
      el.dispatchEvent(event)
      // Chromium can keep dropEffect read-only on a constructed DataTransfer.
      // Check acceptance and the rendered highlight instead of that synthetic value.
      return event.defaultPrevented
    }, transfer)
  const highlighted = (target, expected) =>
    page.waitForFunction(
      ({ target, expected }) =>
        document.querySelector(target)?.style.outline.includes('dashed') === expected,
      { target, expected },
    )
  try {
    await card(id).dispatchEvent('dragstart', { dataTransfer: transfer })
    await page.waitForFunction(
      (id) => document.querySelector(`[data-card="${id}"]`)?.classList.contains('opacity-40'),
      id,
    )
    assert.equal(await hover(source), true)
    await highlighted(source, false)
    assert.equal(await page.locator(empty).locator('[data-card]').count(), 0)
    assert.equal(await hover(empty), true)
    await highlighted(empty, true)
    await highlighted(source, false)

    // Returning to the source must clear the destination without advertising
    // a status change in the task's current column.
    assert.equal(await hover(source), true)
    await highlighted(source, false)
    await highlighted(empty, false)
    assert.equal(await hover(empty), true)
    await highlighted(empty, true)

    await page.locator(empty).dispatchEvent('dragleave', { dataTransfer: transfer })
    await highlighted(empty, false)
    assert.equal(await hover(empty), true)
    await highlighted(empty, true)
    assert.equal(await hover(invalid), false)
    await highlighted(invalid, false)
    await highlighted(empty, false)

    // Native dragging skips a rejected target's drop. Force the event too, so
    // the Board's drop handler itself must refuse another sub-project's cell,
    // which the caller's read of the stored tasks checks.
    await page.locator(invalid).dispatchEvent('drop', { dataTransfer: transfer })
  } finally {
    await card(id).dispatchEvent('dragend', { dataTransfer: transfer })
    await transfer.dispose()
  }
}

/* Puts back initialUI on `cleanupPage`, which shows no project, so its app
   saves no remembered project over it. The server stores the preferences
   as one object (prefs.save), so a key the drive added is cleared, in the
   page too, whose own saves would send it again. */
async function restorePreferences(cleanupPage) {
  const stored = await cleanupPage.evaluate(async (prefs) => {
    const P = window.PLANNER
    const added = Object.keys(P.loadUI()).filter((key) => !(key in prefs))
    P.saveUINow({ ...Object.fromEntries(added.map((key) => [key, undefined])), ...prefs })
    const { convex } = await import('/src/lib/convex.ts')
    await convex.mutation('prefs:save', { profile_id: P.CURRENT_USER, prefs })
    return (await convex.query('prefs:get', { profile_id: P.CURRENT_USER }))?.prefs
  }, initialUI)
  assert.deepEqual(stored, initialUI, 'The saved view preferences differ from what sign-in found')
}

async function cleanupFixture() {
  const context = await browser.newContext()
  const cleanupPage = await context.newPage()
  try {
    await signInDemo(cleanupPage, demo)
    if (initialUI)
      await restorePreferences(cleanupPage).catch((error) => {
        passed = false
        console.error(
          '[board-cards] preference restore failed:',
          error?.message || 'Unknown failure',
        )
      })
    await cleanupPage.evaluate(
      async ({ tasks, orgSlug }) => {
        const { convex } = await import('/src/lib/convex.ts')
        const org = window.PLANNER.orgs.find((candidate) => candidate.slug === orgSlug)
        if (!org) throw new Error('Cleanup organization is unavailable')
        const errors = []
        for (const task of [...tasks].reverse()) {
          // a task the drive made and did not delete answers the task
          // window's read (taskWindow.task)
          const read = await convex.query('taskWindow:task', { org_id: org.id, ref: task.id })
          if (read?.state !== 'ok') continue
          try {
            await convex.mutation('issues:deleteDeep', { org_id: org.id, id: task.id })
          } catch {
            errors.push(task.id)
          }
        }
        if (errors.length) throw new Error(`Could not remove ${errors.length} temporary tasks`)
      },
      { tasks: fixtures, orgSlug: demo.orgSlug },
    )
    // deleting moved them to Deleted items; delete them for good there
    await purgeDeletedTasks(
      demo,
      fixtures.map((task) => task.id),
    )
  } finally {
    // Successful sign-out can destroy its own JavaScript context during the
    // auth navigation. Task deletion above has already awaited the backend.
    await cleanupPage.evaluate(() => window.PLANNER?.signOut()).catch(() => {})
    await context.close()
  }
}

try {
  await signInDemo(page, demo)
  initialUI = await page.evaluate(async () => {
    const { convex } = await import('/src/lib/convex.ts')
    const P = window.PLANNER
    return (await convex.query('prefs:get', { profile_id: P.CURRENT_USER }))?.prefs ?? {}
  })
  // Sign-in opens the project directory over the view saved last, and a
  // sidebar project keeps the view, so the drive opens Luma Sensor's Board
  // by its number
  // Luma Sensor and its sub-projects from the navigation reads, as the
  // store holds no project list
  const lumaProject = await navProject(page, 'Luma Sensor')
  const luma = lumaProject.num
  assert.ok(luma != null, 'Northstar holds no Luma Sensor')
  await page.goto(`${demo.base}/app/${demo.orgSlug}/board/p/${luma}`, {
    waitUntil: 'domcontentloaded',
  })
  await page.getByRole('heading', { name: 'Luma Sensor', exact: true }).waitFor()
  if (initialUI.focus) await page.locator('[data-filter-focus]').click()
  // a large Board mounts in slices; this one is small, so this only guards
  await page.waitForFunction(
    (shown) => !document.querySelector(`${shown} [data-board-mount="pending"]`),
    SHOWN,
  )
  // the closed switcher names the layout in a word
  if (!(await page.locator('[data-group-menu]').innerText()).includes('Project')) {
    await page.locator('[data-group-menu]').click()
    await page.getByRole('button', { name: 'Swimlanes by project', exact: true }).click()
  }

  const fixture = await page.evaluate(
    async ({ tasks, children }) => {
      const P = window.PLANNER
      const electronics = children.find((project) => project.name === 'Electronics')
      const firmware = children.find((project) => project.name === 'Firmware')
      // the store holds the signed-in person alone, so Leo is found through
      // API access's person filter, which the signed-in admin reads
      const nora = P.users.find((user) => user.id === P.CURRENT_USER)
      const found = await P.apiAccessPeople('Leo Martins', null)
      const leo =
        found?.state === 'ready' ? found.rows.find((row) => row.name === 'Leo Martins') : undefined
      if (!electronics || !firmware || !nora || !leo)
        throw new Error('Northstar fixture projects or assignees are unavailable')
      const { convex } = await import('/src/lib/convex.ts')
      const create = (task, extra) =>
        convex.mutation('issues:create', {
          org_id: P.org.id,
          id: task.id,
          title: task.title,
          project_id: electronics.id,
          status: 'todo',
          priority: 'high',
          ...extra,
        })
      await create(tasks[0], { status: 'done', assignee_id: nora.id })
      await create(tasks[1], {
        parent_id: tasks[0].id,
        assignee_id: nora.id,
        paused: true,
      })
      await create(tasks[2], { parent_id: tasks[0].id })
      await create(tasks[3], {
        parent_id: tasks[0].id,
        status: 'review',
        assignee_id: leo.id,
      })
      await create(tasks[4], { project_id: firmware.id })
      return {
        org: P.org.id,
        electronics: electronics.id,
        firmware: firmware.id,
        nora: nora.id,
        leo: leo.id,
      }
    },
    { tasks: fixtures, children: lumaProject.children },
  )
  // their handles, once the Board's answer brings all five
  const ids = (await boardTasks()).map((task) => task.id)
  const [parent, assigned, unassigned, reviewed] = ids
  const children = fixtures.slice(1, 4)
  const cardIds = ids.slice(1)
  const search = page.getByPlaceholder('Filter tasks…')
  await search.fill(prefix)
  await assertActualCards(cardIds)
  await assertGroup(parent, fixture.electronics, 'todo', [assigned, unassigned])
  await assertGroup(parent, fixture.electronics, 'review', [reviewed])
  assert.equal(
    await family(parent).count(),
    2,
    'Only columns with visible children need a family card',
  )
  assert.equal(await statusCount('todo'), '3')
  assert.equal(await statusCount('review'), '1')
  assert.equal(await statusCount('done'), '0')
  log('Siblings share one card per column; parent status contributes no card or count')

  await card(assigned).locator(`[data-avatar="${fixture.nora}"]`).waitFor({ state: 'visible' })
  await card(reviewed).locator(`[data-avatar="${fixture.leo}"]`).waitFor({ state: 'visible' })
  await card(unassigned).getByRole('img', { name: 'Unassigned', exact: true }).waitFor()
  await page.mouse.move(0, 0)
  await card(assigned).locator('[data-paused]').waitFor({ state: 'visible' })
  await assertOpacities(cardIds)
  await card(assigned).hover()
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    )
  })
  await assertOpacities(cardIds)
  await card(assigned).locator('[data-paused]').waitFor({ state: 'visible' })
  log('Each child shows its own assignee; paused glyph stays visible and hover dims no task')

  await openAndClose(assigned)
  // A repeated parent header is context, yet still opens the ordinary task.
  const repeatedHeader = cell(fixture.electronics, 'review').locator(
    `[data-parent-heading="${parent}"]`,
  )
  await openAndClose(parent, repeatedHeader, false)
  log('Child rows retain editable status; parent context opens details with no status control')

  await search.fill(fixtures[1].title)
  await assertActualCards([assigned])
  await assertGroup(parent, fixture.electronics, 'todo', [assigned])
  assert.equal(await family(parent).count(), 1)
  await search.fill(prefix)
  await assertActualCards(cardIds)
  log(
    'Search retains parent context while excluding unmatched parents and siblings as actual tasks',
  )

  const persistedClient = new ConvexHttpClient(demo.target.url, { logger: false })
  persistedClient.setAuth(
    await page.evaluate(async () => {
      const { authClient } = await import('/src/lib/auth.ts')
      const { data } = await authClient.convex.token()
      if (!data?.token) throw new Error('Could not authenticate the persistence check')
      return data.token
    }),
  )
  for (const layout of ['Swimlanes by project', 'Side-by-side boards']) {
    await page.locator('[data-group-menu]').click()
    await page.getByRole('dialog').getByRole('button', { name: layout, exact: true }).click()
    await assertDragBoundary(assigned, fixture.electronics, fixture.firmware)
    await waitForMutations()
    const stored = await storedTasks(persistedClient, fixture.org)
    assert.deepEqual(
      stored.map((task) => ({
        status: task?.status,
        assignee: task?.assignee_id ?? null,
        project: task?.project_id,
      })),
      [
        { status: 'done', assignee: fixture.nora, project: fixture.electronics },
        { status: 'todo', assignee: fixture.nora, project: fixture.electronics },
        { status: 'todo', assignee: null, project: fixture.electronics },
        { status: 'review', assignee: fixture.leo, project: fixture.electronics },
        { status: 'todo', assignee: null, project: fixture.firmware },
      ],
      `${layout} changed a task after a drop in another sub-project`,
    )
  }
  await page.locator('[data-group-menu]').click()
  await page.getByRole('button', { name: 'Swimlanes by project', exact: true }).click()
  log(
    'Swimlanes and Boards highlight only the current sub-project, clear exited targets and reject cross-project drops',
  )

  await dragChild(assigned, fixture.electronics, 'progress')
  await assertGroup(parent, fixture.electronics, 'progress', [assigned])
  await assertGroup(parent, fixture.electronics, 'todo', [unassigned])
  await assertGroup(parent, fixture.electronics, 'review', [reviewed])
  await dragChild(unassigned, fixture.electronics, 'review')
  await assertGroup(parent, fixture.electronics, 'review', [unassigned, reviewed])
  assert.equal(
    await cell(fixture.electronics, 'todo').locator(`[data-parent-card="${parent}"]`).count(),
    0,
    'An empty context-only family card survived moving its final child',
  )
  await assertActualCards(cardIds)

  // The subscribed query can return the optimistic local cache. Wait for the
  // mutation acknowledgement, then verify through an independent HTTP client
  // before reloading. Neither proof can be satisfied by optimistic paint.
  await waitForMutations()
  const stored = await storedTasks(persistedClient, fixture.org)
  assert.deepEqual(
    stored.map((task) => task?.status),
    ['done', 'progress', 'review', 'review', 'todo'],
    'Dragged statuses did not persist on the server',
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-group-menu]').waitFor({ state: 'visible' })
  await page.getByPlaceholder('Filter tasks…').fill(prefix)
  await assertActualCards(cardIds)
  // the fresh load's Board answer brings the stored statuses and parents
  const persisted = (await boardTasks()).map(({ status, parent, project }) => ({
    status,
    parent,
    project,
  }))
  assert.deepEqual(persisted, [
    { status: 'done', parent: null, project: fixture.electronics },
    { status: 'progress', parent, project: fixture.electronics },
    { status: 'review', parent, project: fixture.electronics },
    { status: 'review', parent, project: fixture.electronics },
    { status: 'todo', parent: null, project: fixture.firmware },
  ])
  await assertGroup(parent, fixture.electronics, 'progress', [assigned])
  await assertGroup(parent, fixture.electronics, 'review', [unassigned, reviewed])
  assert.deepEqual(pageErrors, [], 'Browser reported uncaught errors')
  log(
    'Child drag merges and creates family cards; parent, siblings and projects remain unchanged after reload',
  )

  // Removing children one at a time must restore the preserved status only
  // when the final child is detached. Keep every temporary issue for cleanup.
  for (const task of children) {
    await page.evaluate(async (id) => {
      const { convex } = await import('/src/lib/convex.ts')
      await convex.mutation('issues:update', {
        org_id: window.PLANNER.org.id,
        id,
        patch: { parent_id: null },
      })
    }, task.id)
    await page.waitForFunction(
      ({ uuid, slot }) => {
        const it = window.PLANNER.viewTask(slot, uuid)
        return !!it && !it.parent
      },
      { uuid: task.id, slot: BOARD },
    )
    if (task.id !== children.at(-1).id) {
      assert.equal(
        await card(parent).count(),
        0,
        'A parent appeared before its final child was removed',
      )
    }
  }
  await assertActualCards(ids)
  assert.equal(await family(parent).count(), 0)
  assert.equal(
    await cell(fixture.electronics, 'done').locator(`[data-card="${parent}"]`).count(),
    1,
  )
  assert.equal(await statusCount('done'), '1')
  await card(parent).click()
  const status = page.locator('[aria-label="Status"]')
  await status.waitFor({ state: 'visible' })
  assert.equal(await status.isEnabled(), true)
  assert.match(await status.innerText(), /Done/)
  await page.keyboard.press('Escape')
  await page.locator('[data-issue-key]').waitFor({ state: 'detached' })
  assert.deepEqual(pageErrors, [], 'Browser reported uncaught errors during parent restoration')
  log(
    'Removing the last subtask restores the saved Done status, ordinary card, count and editable status',
  )
  passed = true
} catch (error) {
  console.error('[board-cards] FAIL:', error?.message || 'Browser drive failed')
  mkdirSync('scripts/shots', { recursive: true })
  await page.screenshot({ path: 'scripts/shots/board-cards-failure.png' }).catch(() => {})
} finally {
  // this page signs out and closes before the cleanup puts the preferences
  // back, so that none of its saves can come after that
  await page.evaluate(() => window.PLANNER?.signOut()).catch(() => {})
  await page.context().close()
  // deleteDeep detaches children; remove all temporary children explicitly
  // before deleting the parent, including when setup failed halfway through.
  try {
    await cleanupFixture()
  } catch (error) {
    passed = false
    console.error('[board-cards] task cleanup failed:', error?.message || 'Unknown failure')
  }
  try {
    assert.deepEqual(await inspectBrowserDemo(demo), before, 'Northstar counts or anchor changed')
    log('Temporary family removed; Northstar counts and anchor preserved')
  } catch (error) {
    passed = false
    console.error('[board-cards] cleanup failed:', error?.message || 'Unknown cleanup failure')
  }
  await browser.close()
}
if (passed) log('PASS')
process.exitCode = passed ? 0 : 1
