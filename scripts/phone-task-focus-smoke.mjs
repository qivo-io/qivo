/* Keyboard focus in the phone's task window against the Northstar
 * development demo.
 * Usage: node scripts/phone-task-focus-smoke.mjs [baseURL]
 * Requires a running dev server. Never seeds, resets, edits tasks or saves
 * settings: view preferences stay in memory, opening a task reads no Inbox
 * item, and typed text is discarded. In the mobile layout the task window
 * makes the page behind it inert and gives Back focus.
 * Each case starts on a fresh page and checks where focus goes and what
 * stays usable when a task opens or the window switches to another task,
 * and when the screen's width crosses the phone's in either direction with
 * a menu, a picker or a window above the task open. The cases use one of
 * Northstar's task families. A failing case prints why, saves a screenshot
 * to scripts/shots/phone-task-focus-N.png and lets the next case run. */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { inspectBrowserDemo, loadBrowserDemo, signInDemo } from './browser-demo.mjs'

const demo = loadBrowserDemo(process.argv[2] ?? 'http://localhost:5199')
const before = await inspectBrowserDemo(demo)
const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1500, height: 1000 }
const FAMILY = {
  parent: 'Release PCB revision B',
  subtask: 'Review the revision B schematic and layout',
}
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: DESKTOP })
page.setDefaultTimeout(15000)
const errors = []
const failed = []
const log = (message) => console.log(`[phone-task-focus] ${message}`)
let savedPrefs
let passed = false

page.on('pageerror', (error) => errors.push(error.message))
// a case that fails before it discards its typed text leaves a page that
// asks before it unloads
page.on('dialog', (dialog) => dialog.accept().catch(() => {}))
// Installed before App mounts on every load, so its view-state saves stay
// local and no opened task marks its Inbox item read.
await page.addInitScript(() => {
  let planner
  Object.defineProperty(window, 'PLANNER', {
    configurable: true,
    get: () => planner,
    set: (value) => {
      planner = value
      if (!value || window.__phoneFocusOriginals) return
      const originals = Object.fromEntries(
        ['loadUI', 'saveUI', 'saveUINow', 'readOnOpen'].map((name) => [name, value[name]]),
      )
      window.__phoneFocusOriginals = originals
      let prefs
      const currentPrefs = () => {
        prefs ??= originals.loadUI()
        return prefs
      }
      value.loadUI = () => structuredClone(currentPrefs())
      value.saveUI = (patch) => Object.assign(currentPrefs(), patch)
      value.saveUINow = value.saveUI
      value.readOnOpen = () => false
      const watch = value.watchAppearance
      value.watchAppearance = (take, ...options) =>
        watch(
          (result, connection) => {
            const shown =
              'value' in result ? { value: { ...result.value, inbox_filters: undefined } } : result
            take(shown, connection)
          },
          ...options,
        )
    },
  })
})

const back = page.locator('[data-mobile-task-back]')
const comment = page.locator('[data-mobile-task] [role="textbox"][aria-label="Leave a comment"]')
const taskActions = page.locator('[aria-label="Task actions"]').first()
const copyLink = page.locator('[data-slot="popover-content"] button:has-text("Copy link")').first()
const newProject = page.locator('[data-modal-shell]')
const firstRow = page.locator('.inbox-list-scroll [data-message]').first()

/** Where keyboard focus is, in words for a failure message. */
function focus() {
  return page.evaluate(() => {
    const node = document.activeElement
    if (!node || node === document.body) return 'nothing'
    if (node.matches('[data-mobile-task-back]')) return 'Back'
    if (node.matches('[role="dialog"]')) return 'the task window'
    const name =
      node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.textContent
    return `${node.tagName.toLowerCase()} "${(name ?? '').trim().slice(0, 40)}"`
  })
}

/** Whether a person can reach `locator`: nothing makes it inert. */
const usable = (locator) => locator.evaluate((node) => !node.closest('[inert]'))

/** Waits until the window's focus step, a timer and a frame after a
    change, has run. */
const settled = () =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 300),
      ),
  )

async function focusedOn(target, message) {
  await settled()
  const on = await target
    .evaluate((node) => document.activeElement === node, null, { timeout: 2000 })
    .catch(() => null)
  if (on === null) assert.fail(`${message}; it has gone, and focus is on ${await focus()}`)
  if (!on) assert.fail(`${message}; focus is on ${await focus()}`)
}

async function backTakesFocus(message) {
  const took = await page
    .waitForFunction(() => document.activeElement?.matches('[data-mobile-task-back]'), null, {
      timeout: 5000,
    })
    .then(
      () => true,
      () => false,
    )
  if (!took) assert.fail(`${message}; focus is on ${await focus()}`)
}

async function fresh(viewport, path) {
  await page.setViewportSize(viewport)
  await page.goto(`${demo.base}/app/${demo.orgSlug}/${path}`, { waitUntil: 'domcontentloaded' })
}

/** Opens the family's task `which` by its address at `viewport`. */
async function openTask(viewport, which) {
  await fresh(viewport, `board/tasks/${family[which].handle.toLowerCase()}`)
  await page.locator('[data-task-title]').getByText(FAMILY[which], { exact: true }).waitFor()
}

/** The Inbox at desktop width with its first item's task in the pane. */
async function inboxPane() {
  await fresh(DESKTOP, 'inbox')
  await firstRow.click()
  await taskActions.waitFor()
  await settled()
}

/** The Inbox on a phone with its first item's task in the window. */
async function inboxWindow() {
  await fresh(PHONE, 'inbox')
  await firstRow.click()
  await back.waitFor()
  await backTakesFocus("The phone's Inbox opened a task without focus on Back")
}

async function openTaskActions() {
  await taskActions.click()
  await copyLink.waitFor()
  await copyLink.focus()
}

async function narrow() {
  await page.setViewportSize(PHONE)
  await back.waitFor()
}

async function widen() {
  await page.setViewportSize(DESKTOP)
  await back.waitFor({ state: 'detached' })
}

async function check(name, steps) {
  try {
    await steps()
    log(`${name}: passed`)
  } catch (error) {
    failed.push(name)
    console.error(`[phone-task-focus] FAIL ${name}: ${error?.message || 'the case failed'}`)
    mkdirSync('scripts/shots', { recursive: true })
    await page
      .screenshot({ path: `scripts/shots/phone-task-focus-${failed.length}.png` })
      .catch(() => {})
  }
}

let family
try {
  await signInDemo(page, demo)
  savedPrefs = await page.evaluate(async () => {
    const { convex } = await import('/src/lib/convex.ts')
    return convex.query('prefs:get', { profile_id: window.PLANNER.CURRENT_USER })
  })
  // the family's two tasks by their titles, through main Search
  family = await page.evaluate(async (titles) => {
    const P = window.PLANNER
    const found = {}
    for (const [which, title] of Object.entries(titles)) {
      const answer = await P.fetchSearchPage(title, {
        includeArchived: false,
        scope: { org_id: P.org.id },
        cursor: null,
      })
      const row = answer.state === 'ok' && answer.rows.find((r) => r.title === title)
      if (row) found[which] = { handle: row.handle }
    }
    return found
  }, FAMILY)
  assert.ok(family.parent && family.subtask, 'Northstar does not hold the task family')

  await check('A phone opens a task, and Back has focus', async () => {
    await openTask(PHONE, 'subtask')
    await backTakesFocus('Back has no focus once the task shows')
  })

  await check('A sideways phone keeps the comment box usable above the keyboard', async () => {
    await openTask({ width: 568, height: 320 }, 'parent')
    await comment.click()
    await page.evaluate(() => {
      const viewport = window.visualViewport
      Object.defineProperty(viewport, 'height', { configurable: true, value: 160 })
      viewport.dispatchEvent(new Event('resize'))
    })
    await focusedOn(comment, 'The comment box lost focus when the keyboard opened')
    assert.ok(
      await comment.evaluate((node) => {
        const { top, bottom, left, width, height } = node.getBoundingClientRect()
        const viewport = window.visualViewport
        return (
          top >= viewport.offsetTop &&
          bottom <= viewport.offsetTop + viewport.height &&
          node.contains(document.elementFromPoint(left + width / 2, top + height / 2))
        )
      }),
      'The comment box is out of view when the keyboard opens',
    )
    await page.keyboard.type('Keyboard check')
    assert.equal(await comment.textContent(), 'Keyboard check')
    await page.locator('[data-composer]').getByRole('button', { name: 'Discard changes' }).click()
  })

  await check('The window switches to the parent from Details, and Back has focus', async () => {
    await openTask(PHONE, 'subtask')
    await page
      .locator('[data-mobile-task-sections]')
      .getByRole('radio', { name: 'Details', exact: true })
      .click()
    const parentRow = page.locator(`[data-related-task="${family.parent.handle}"] button`).first()
    await parentRow.focus()
    await page.keyboard.press('Enter')
    await page.locator('[data-task-title]').getByText(FAMILY.parent, { exact: true }).waitFor()
    await backTakesFocus('Back has no focus once the parent shows')
  })

  const widenAndNarrow = async () => {
    await widen()
    await settled()
    await narrow()
  }

  await check('Back regains focus after the task window widens and narrows', async () => {
    await openTask(PHONE, 'subtask')
    await backTakesFocus('Back has no focus once the task shows')
    await widenAndNarrow()
    await backTakesFocus('Back lost focus after the window narrowed')
  })

  await check('Back takes focus after resizing when nothing had focus', async () => {
    await openTask(PHONE, 'subtask')
    await backTakesFocus('Back has no focus once the task shows')
    await page.evaluate(() => document.activeElement?.blur())
    assert.equal(await focus(), 'nothing', 'The drive could not take focus off Back')
    await widenAndNarrow()
    await backTakesFocus('Back took no focus after the window narrowed')
  })

  await check(
    'A desktop window narrows with Task actions open, and the menu keeps focus',
    async () => {
      await openTask(DESKTOP, 'subtask')
      await openTaskActions()
      await narrow()
      await focusedOn(copyLink, 'The Task actions menu lost focus as the window narrowed')
      assert.ok(await usable(copyLink), 'The Task actions menu went inert as the window narrowed')
    },
  )

  await check(
    'The Inbox pane narrows with Task actions open, and the menu stays usable',
    async () => {
      await inboxPane()
      await openTaskActions()
      await narrow()
      await focusedOn(
        copyLink,
        "The pane's Task actions lost focus as it became the phone's window",
      )
      assert.ok(await usable(copyLink), "The pane's Task actions went inert as the window narrowed")
    },
  )

  await check('The Inbox pane narrows with Message order open, and Back takes focus', async () => {
    await inboxPane()
    await page.getByRole('button', { name: 'Message order' }).click()
    const oldest = page.locator('[data-slot="popover-content"] button:has-text("Oldest first")')
    await oldest.waitFor()
    await oldest.focus()
    await narrow()
    await backTakesFocus("Message order kept focus behind the phone's window")
    assert.ok(
      (await oldest.count()) === 0 || !(await usable(oldest)),
      "Message order stayed usable above the phone's window",
    )
  })

  await check('The Inbox pane narrows under New project with its Lead picker open', async () => {
    await inboxPane()
    await page.locator('aside [aria-label="New project"]').click()
    await newProject.waitFor()
    await newProject.locator('[data-project-lead-picker]').click()
    const search = page.locator('[data-lead-picker-search]')
    await search.waitFor()
    await search.focus()
    await narrow()
    await focusedOn(search, "The Lead picker lost focus as the pane became the phone's window")
    assert.ok(await usable(search), "The Lead picker went inert above the phone's window")
    assert.ok(await usable(newProject), "New project went inert above the phone's window")
    await page.keyboard.type('Nora')
    assert.equal(await search.inputValue(), 'Nora', 'The Lead picker took no typing')
    // Escape clears the search first, then closes the picker and New project
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await search.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await newProject.waitFor({ state: 'detached' })
  })

  await check('The Inbox pane narrows under New project with a name typed', async () => {
    await inboxPane()
    await page.locator('aside [aria-label="New project"]').click()
    const name = newProject.getByRole('textbox', { name: 'Name', exact: true })
    await name.click()
    await page.keyboard.type('Phone focus')
    await narrow()
    await focusedOn(name, "The Name field lost focus as the pane became the phone's window")
    const selected = await name.evaluate((node) => node.selectionEnd - node.selectionStart)
    assert.equal(selected, 0, 'Narrowing the window selected the typed name')
    await page.keyboard.type(' check')
    assert.equal(
      await name.inputValue(),
      'Phone focus check',
      'Typing after the narrowing replaced the name',
    )
    await page.keyboard.press('Escape')
    await page.locator('[data-discard-confirm]').click()
    await newProject.waitFor({ state: 'detached' })
  })

  await check(
    "The phone's Inbox window widens with Task actions open, and the menu stays usable",
    async () => {
      await inboxWindow()
      await openTaskActions()
      await widen()
      await focusedOn(copyLink, 'The Task actions menu lost focus as the window widened')
      assert.ok(await usable(copyLink), 'The Task actions menu went inert as the window widened')
      assert.ok(await usable(firstRow), 'The Inbox list stayed inert after the window widened')
    },
  )

  await check("The phone's Inbox window widens with focus in the comment box", async () => {
    await inboxWindow()
    await comment.click()
    // the box itself, as the locator's phone-only mark goes with the widening
    const box = await comment.elementHandle()
    await widen()
    await focusedOn(box, 'The comment box lost focus as the window widened')
  })

  await check("The phone's Inbox window widens and narrows again with focus on Back", async () => {
    await inboxWindow()
    await widen()
    await settled()
    const onRow = await page.evaluate(
      () => !!document.activeElement?.matches('[data-message] .inbox-message-open'),
    )
    if (!onRow) assert.fail(`Focus did not return to the Inbox list; it is on ${await focus()}`)
    assert.ok(await usable(firstRow), 'The Inbox list stayed inert after the window widened')
    await narrow()
    await backTakesFocus("Back took no focus as the pane became the phone's window again")
    assert.ok(!(await usable(firstRow)), "The Inbox list stayed usable behind the phone's window")
  })

  assert.deepEqual(errors, [], 'Uncaught browser errors')
  passed = failed.length === 0
} catch (error) {
  console.error('[phone-task-focus] FAIL:', error?.message || 'Browser drive failed')
  mkdirSync('scripts/shots', { recursive: true })
  await page.screenshot({ path: 'scripts/shots/phone-task-focus-failure.png' }).catch(() => {})
} finally {
  try {
    if (savedPrefs !== undefined) {
      const prefs = await page.evaluate(async () => {
        const { convex } = await import('/src/lib/convex.ts')
        return convex.query('prefs:get', { profile_id: window.PLANNER.CURRENT_USER })
      })
      assert.deepEqual(prefs, savedPrefs, 'The drive changed saved preferences')
      // The session's own sign-out, since PLANNER.signOut() reloads the
      // page, which can destroy the page's context before the evaluate
      // gets its answer
      await page.evaluate(async () => {
        const { signOut } = await import('/src/lib/auth.ts')
        await signOut()
      })
    }
    assert.deepEqual(await inspectBrowserDemo(demo), before, 'Northstar counts or anchor changed')
  } catch (error) {
    passed = false
    console.error('[phone-task-focus] cleanup failed:', error?.message || 'Unknown cleanup failure')
  }
  await browser.close()
}
if (failed.length) log(`${failed.length} of the cases failed`)
if (passed) log('PASS; no tasks edited, notification state and view preferences preserved')
process.exitCode = passed ? 0 : 1
