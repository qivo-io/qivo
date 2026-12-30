/* Production-bundle loading and update drive against the localhost dev origin.
 * Usage: npm run build && node scripts/update-smoke.mjs [baseURL]
 * The dev server and Northstar Nora credentials must already exist. For a
 * disposable local backend seeded with marketing-demo.mjs --local, set
 * QIVO_FIXTURE_LOCAL=true, QIVO_LOCAL_ADMIN_KEY and QIVO_LOCAL_DEPLOYMENT
 * (browser-demo.mjs). Browser
 * routes serve dist/app.html + dist/assets and simulate version.json releases;
 * nothing is deployed, every editor draft is discarded without saving and
 * the person's saved view preferences are put back. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import {
  inspectBrowserDemo,
  loadBrowserDemo,
  restorePreferences,
  savedPreferences,
  signInDemo,
} from './browser-demo.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DIST = resolve(ROOT, 'dist')
const SHOTS = resolve(process.env.QIVO_SMOKE_ARTIFACTS ?? resolve(ROOT, '.local/update-review'))
mkdirSync(SHOTS, { recursive: true })
const demo = loadBrowserDemo(process.argv[2] ?? 'http://localhost:5199')
const before = await inspectBrowserDemo(demo)
let initialVersion
let appHtml
const assets = new Map()
function snapshotAssets(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) snapshotAssets(path)
    else assets.set(path, readFileSync(path))
  }
}
try {
  initialVersion = JSON.parse(readFileSync(resolve(DIST, 'version.json'), 'utf8')).buildId
  appHtml = readFileSync(resolve(DIST, 'app.html'), 'utf8')
  // Snapshot this artifact once so a separate local rebuild cannot remove a
  // lazy-loaded chunk midway through the drive.
  snapshotAssets(resolve(DIST, 'assets'))
} catch {
  throw new Error('Build artifacts are missing. Run npm run build before the update smoke.')
}
assert.match(initialVersion, /^[a-zA-Z0-9._-]{1,128}$/, 'Invalid build version manifest')

const log = (message) => console.log(`[update-smoke] ${message}`)
const QUIET_PROOF_MS = 6_000 // longer than the production monitor's five-second quiet period
const WAKE_GAP_MS = 2 * 60_000 + 1_000 // past the monitor's UPDATE_WAKE_MS
const STAMP = randomUUID().slice(0, 8)
const MIME = {
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
}
let servedVersion = initialVersion
let documentLoads = 0
let versionRequests = 0
let pageErrors = 0
const requestedAssets = new Set()
const blockedAssets = new Set()
const chunks = (name) =>
  [...assets.keys()]
    .map((asset) => basename(asset))
    .filter((asset) => asset.startsWith(`${name}-`) && asset.endsWith('.js'))
    .map((asset) => `/assets/${asset}`)

/** Waits until `ready()` holds, failing with `message` after 15 seconds. */
async function waitUntil(ready, message) {
  for (let waited = 0; !ready(); waited += 100) {
    assert.ok(waited < 15_000, message)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function assertChunkRequested(name, expected) {
  const paths = chunks(name)
  assert.ok(paths.length > 0, `The production build has no ${name} chunk`)
  assert.equal(
    paths.some((path) => requestedAssets.has(path)),
    expected,
    `${name} chunk ${expected ? 'was not requested when opened' : 'loaded before it was needed'}`,
  )
}

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
// The routes below serve the app document from this process, so Chromium's
// local network access checks no longer count it as a localhost page and
// block its calls to a backend on a loopback address. Allow them for the
// drive's own origin.
await context.grantPermissions(['local-network-access'], { origin: demo.base })
const page = await context.newPage()
// The page's clock runs at real speed, so publishVersion can move it past
// the monitor's two-minute wake gap (src/lib/appUpdates.ts UPDATE_WAKE_MS).
await page.clock.install()
page.setDefaultTimeout(15_000)
page.on('pageerror', () => pageErrors++)
const notice = page.locator('[data-app-update]')
const updateButton = notice.locator('[data-update-now]')
const hideButton = notice.locator('[data-hide-notice]')

// Keep auth and backend traffic on their usual origins. The app bundle and
// stylesheet are immutable artifacts, while only the simulated manifest moves.
await page.route(`${demo.base}/**`, async (route) => {
  const url = new URL(route.request().url())
  if (url.pathname === '/version.json') {
    versionRequests++
    await route.fulfill({
      contentType: 'application/json',
      headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify({ buildId: servedVersion }),
    })
    return
  }
  if (
    route.request().isNavigationRequest() &&
    (url.pathname === '/app' || url.pathname.startsWith('/app/'))
  ) {
    documentLoads++
    await route.fulfill({ contentType: 'text/html', body: appHtml })
    return
  }
  if (url.pathname.startsWith('/assets/')) {
    requestedAssets.add(url.pathname)
    if (blockedAssets.has(url.pathname)) {
      await route.abort('failed')
      return
    }
    const asset = resolve(DIST, `.${decodeURIComponent(url.pathname)}`)
    assert.ok(asset.startsWith(`${resolve(DIST, 'assets')}/`), 'Invalid asset path')
    assert.ok(assets.has(asset), 'Requested asset does not belong to the build under test')
    await route.fulfill({
      contentType: MIME[extname(asset)] || 'application/octet-stream',
      body: assets.get(asset),
    })
    return
  }
  await route.continue()
})

async function publishVersion(suffix) {
  servedVersion = `smoke-${STAMP}-${suffix}`
  const previousRequests = versionRequests
  // Focus is a real production check trigger; the regular poll stays at its
  // production interval rather than accelerating the code under test. Focus
  // checks only once the last check is two minutes old, so the page's clock
  // moves past that first.
  await page.clock.fastForward(WAKE_GAP_MS)
  const response = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/version.json',
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await response
  await notice.waitFor({ state: 'visible' })
  assert.ok(versionRequests > previousRequests, 'Focus did not fetch the version manifest')
}

async function blurEditor() {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
}

async function assertHeld(loads, message, noticeVisible = true) {
  if (noticeVisible)
    assert.equal(await updateButton.isDisabled(), true, `${message}: Update now must be disabled`)
  await page.waitForTimeout(QUIET_PROOF_MS)
  assert.equal(documentLoads, loads, `${message}: the draft was interrupted by a reload`)
  if (noticeVisible)
    assert.equal(await updateButton.isDisabled(), true, `${message}: Update now became enabled`)
  else assert.equal(await notice.count(), 0, `${message}: the hidden notice reappeared`)
}

async function expectOneReload(previousLoads) {
  await page.waitForEvent('domcontentloaded', { timeout: 15_000 })
  await page.locator('[data-all-nav]').waitFor({ timeout: 30_000 })
  assert.equal(documentLoads, previousLoads + 1, 'Expected exactly one document reload')
  await page.locator('[data-app-update="updateNow"]').waitFor({ state: 'visible' })
}

async function assertPhoneDialogBounds(width) {
  await page.setViewportSize({ width, height: 844 })
  try {
    await page.waitForFunction(() => {
      const dialog = document.querySelector('[data-modal-shell]')
      if (!(dialog instanceof HTMLElement) || dialog.style.width !== '100%') return false
      const rect = dialog.getBoundingClientRect()
      return (
        Math.abs(rect.left) <= 1 &&
        Math.abs(rect.width - window.innerWidth) <= 1 &&
        rect.top >= -1 &&
        rect.bottom <= window.innerHeight + 1
      )
    })
  } catch {
    const bounds = await page.locator('[data-modal-shell]').boundingBox()
    assert.fail(`New task dialog is clipped at ${width}px. Bounds ${JSON.stringify(bounds)}`)
  }
}

async function verifyResetLanguageRetry() {
  const token = `smoke-reset-${STAMP}`
  async function assertResetPrivate() {
    const url = new URL(page.url())
    assert.ok(
      !url.searchParams.has('reset') && !url.searchParams.has('token') && !url.href.includes(token),
      'Password reset details remained in the address bar',
    )
    const persisted = await page.evaluate(
      (value) => JSON.stringify([history.state, localStorage, sessionStorage]).includes(value),
      token,
    )
    assert.equal(persisted, false, 'Reset token persisted in browser history or storage')
    assertChunkRequested('App', false)
  }

  for (const path of chunks('common')) blockedAssets.add(path)
  await page.goto(`${demo.base}/app?reset=1&token=${token}`, { waitUntil: 'domcontentloaded' })
  const retry = page.locator('[data-language-retry]')
  await retry.waitFor()
  assertChunkRequested('common', true)
  await assertResetPrivate()

  for (const path of chunks('common')) blockedAssets.delete(path)
  const beforeRetry = documentLoads
  await retry.click()
  await page.locator('[data-auth-reset-password]').waitFor()
  assert.equal(documentLoads, beforeRetry, 'Language retry reloaded the password reset page')
  await assertResetPrivate()
}

async function verifyLazyLoading() {
  // Luma Sensor's Board, as no view shows a scope over all projects. The
  // page runs the production build, so the dev server's modules
  // (browser-demo.mjs navProject) would read with a client of their own,
  // signed out; Luma Sensor's row in the All projects directory the
  // sign-in opens gives its number, as its open moves the address there
  const row = page
    .locator('[data-directory-row]')
    .filter({ has: page.getByText('Luma Sensor', { exact: true }) })
    .first()
  await row.locator('[data-directory-open]').click()
  await page.waitForURL(/\/p\/\d+$/)
  const num = Number(new URL(page.url()).pathname.match(/\/p\/(\d+)$/)?.[1])
  assert.ok(Number.isInteger(num), 'Northstar holds no Luma Sensor')
  const boardURL = `${demo.base}/app/${demo.orgSlug}/board/p/${num}`
  // the sign-in document, the directory, downloaded every view already;
  // routing turns Playwright's cache off, so the cold Board requests its
  // own chunks again and only those count
  requestedAssets.clear()
  await page.goto(boardURL, { waitUntil: 'domcontentloaded' })
  await page.locator('[data-card]').first().waitFor()
  // a large Board mounts in slices; this one is small, so this only guards
  await page.waitForFunction(() => !document.querySelector('[data-board-mount="pending"]'))
  assertChunkRequested('Kanban', true)
  // After the first paint the workspace downloads the other views in the
  // background (lib/lazyModule preloadInBackground), so a later drop of the
  // connection finds their code already there.
  const background = ['Overview', 'Inbox', 'IssueDetail', 'Modals', 'Palette']
  await waitUntil(
    () => background.every((name) => chunks(name).some((path) => requestedAssets.has(path))),
    'The workspace did not download the other views after its first paint',
  )

  // Creation also loads the task window before submit can hand focus to it.
  // Luma Sensor holds several sub-projects, so the status column + of its
  // sub-project Electronics, which every layout shows, opens New task.
  await page.locator('aside').getByText('Electronics', { exact: true }).click()
  await page.locator('[data-status-add="todo"]').click()
  const creation = page.getByRole('dialog', { name: 'New task', exact: true })
  await creation.waitFor()
  assertChunkRequested('Modals', true)
  assertChunkRequested('IssueDetail', true)
  await creation.getByRole('button', { name: 'Cancel', exact: true }).click()
  await creation.waitFor({ state: 'detached' })

  const card = page.locator('[data-card]').first()
  const task = await card.getAttribute('data-card')
  const identity = await page.evaluate((id) => {
    const planner = window.PLANNER
    return { profile: planner.CURRENT_USER, ref: planner.anyTask(id).key.toLowerCase() }
  }, task)
  await card.click()
  await page.locator('[data-task-scrim]').waitFor()
  assertChunkRequested('IssueDetail', true)
  await page.locator('[data-task-close]').click()
  await page.locator('[data-task-scrim]').waitFor({ state: 'detached' })
  await page.locator('[data-sidebar-search]').click()
  await page.getByRole('combobox', { name: 'Search tasks and projects' }).waitFor()
  assertChunkRequested('Palette', true)
  await page.locator('[data-palette-close]').click()
  log(
    'Cold Board paints with its own chunk, then downloads the other views; task, creation and search open',
  )

  // An embedded Inbox task leaves Search reachable without bypassing a scrim.
  // A reply stays unsaved when focus moves; title edits intentionally save on blur.
  for (const path of chunks('Palette')) blockedAssets.add(path)
  requestedAssets.clear()
  await page.goto(`${demo.base}/app/${demo.orgSlug}/inbox/tasks/${identity.ref}`, {
    waitUntil: 'domcontentloaded',
  })
  const reply = page.getByRole('textbox', { name: 'Leave a comment', exact: true })
  await reply.waitFor()
  const draft = `Unsaved lazy-loading reply ${STAMP}`
  await reply.fill(draft)
  const taskTitle = await page.locator('[data-task-title]').innerText()
  await page.evaluate(() => {
    window.__smokeLazyPlanner = window.PLANNER
  })
  await page.locator('[data-sidebar-search]').click()
  const recovery = page.getByRole('dialog', { name: 'View unavailable', exact: true })
  await recovery.waitFor()
  assertChunkRequested('Palette', true)
  assert.equal(
    await recovery.getByRole('button', { name: 'Reload', exact: true }).isDisabled(),
    true,
  )
  // Radix hides the underlying Inbox from assistive technology while this
  // modal is open. Inspect its retained DOM without bypassing interaction guards.
  assert.equal(
    await page
      .locator('[data-composer] [role="textbox"][aria-label="Leave a comment"]')
      .innerText(),
    draft,
    'Failed search lost the task reply draft',
  )
  await page.keyboard.press('Escape')
  await recovery.waitFor({ state: 'detached' })
  assert.equal(await page.locator('[data-task-title]').innerText(), taskTitle)
  assert.equal(await reply.innerText(), draft, 'Closing recovery lost the task reply draft')
  assert.equal(await page.locator('[data-inbox]').isVisible(), true)
  assert.equal(await page.evaluate(() => window.PLANNER === window.__smokeLazyPlanner), true)
  await page
    .locator('[data-composer]')
    .getByRole('button', { name: 'Discard changes', exact: true })
    .click()
  assert.equal((await reply.innerText()).trim(), '', 'The temporary reply was not discarded')
  for (const path of chunks('Palette')) blockedAssets.delete(path)
  log('Failed search preserves the Inbox task and reply, guards reload and contains Escape')

  for (const name of ['App', 'common']) {
    for (const path of chunks(name)) blockedAssets.add(path)
    requestedAssets.clear()
    await page.goto(boardURL, { waitUntil: 'domcontentloaded' })
    if (name === 'common') {
      const retry = page.locator('[data-language-retry]')
      await retry.waitFor()
      const error = await page.getByRole('alert').innerText()
      assert.equal(error, 'Qivo couldn’t load its language files.')
      assertChunkRequested('App', false)
      await page.keyboard.press('Tab')
      assert.equal(await retry.evaluate((button) => document.activeElement === button), true)
    } else {
      await page.getByText("Couldn't load your workspace", { exact: true }).waitFor()
    }
    assertChunkRequested(name, true)
    assert.equal(await page.locator('[data-all-nav]').count(), 0)
    for (const path of chunks(name)) blockedAssets.delete(path)
    const beforeRetry = documentLoads
    await Promise.all([
      page.waitForEvent('domcontentloaded'),
      name === 'common'
        ? page.keyboard.press('Enter')
        : page.getByRole('button', { name: 'Try again', exact: true }).click(),
    ])
    await page.locator('[data-card]').first().waitFor({ timeout: 30_000 })
    assert.equal(documentLoads, beforeRetry + 1, `Retry after ${name} failed must reload once`)
    assert.equal(await page.evaluate(() => window.PLANNER.CURRENT_USER), identity.profile)
    assert.equal(await page.evaluate(() => window.PLANNER.org.slug), demo.orgSlug)
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.equal(await page.locator('html').getAttribute('dir'), 'ltr')
    log(`Retry after a failed ${name} import reloads the signed-in workspace`)
  }
}

// the person's saved view preferences as sign-in found them, which opening
// Luma Sensor's Board and Electronics change
let savedUI
let passed = false
try {
  await verifyResetLanguageRetry()
  await signInDemo(page, demo)
  savedUI = await savedPreferences(page)
  await verifyLazyLoading()
  const initialLoads = documentLoads
  assert.ok(versionRequests > 0, 'Production version monitor did not request version.json')
  await blurEditor()
  await page.waitForTimeout(QUIET_PROOF_MS)
  assert.equal(documentLoads, initialLoads, 'An unchanged version reloaded the app')
  assert.equal(await notice.count(), 0, 'An unchanged version displayed an update notice')
  log('Unchanged build stays open without a notice')

  await page.locator('aside').getByText('Luma Sensor', { exact: true }).click()
  await page.locator('aside').getByText('Electronics', { exact: true }).click()
  await page.locator('[data-status-add="todo"]').click()
  const newTask = page.getByRole('dialog', { name: 'New task', exact: true })
  const title = newTask.getByRole('textbox', { name: 'Title', exact: true })
  const draftTitle = `Unsaved update smoke ${STAMP}`
  await title.fill(draftTitle)
  await blurEditor()
  await publishVersion('task-draft')
  await assertHeld(initialLoads, 'Blurred new-task draft')
  // Inspect the actual production stylesheet, including the notice's portal
  // outside the app root. Theme probes change only this browser's DOM, over a
  // painted Canvas image: every theme floats the notice on 95% glass with a
  // 20px blur.
  const materials = await notice.evaluate((element) => {
    const html = document.documentElement
    const original = {
      appearance: html.dataset.appearance,
      backgroundState: html.dataset.backgroundState,
    }
    const results = {}
    try {
      html.dataset.backgroundState = 'ready'
      for (const mode of ['dark', 'light']) {
        html.dataset.appearance = mode
        const style = getComputedStyle(element)
        results[mode] = { background: style.backgroundColor, blur: style.backdropFilter }
      }
    } finally {
      for (const [key, value] of Object.entries(original))
        if (value === undefined) delete html.dataset[key]
        else html.dataset[key] = value
    }
    return results
  })
  for (const mode of ['dark', 'light']) {
    assert.equal(materials[mode].blur, 'blur(20px)', `${mode}: update notice must blur the photo`)
    assert.match(
      materials[mode].background,
      /[,/]\s*0\.95\)$/,
      `${mode}: update notice must use the 95% floating glass`,
    )
  }
  assert.equal(await title.inputValue(), draftTitle, 'The new-task title was lost')
  await page.screenshot({
    path: resolve(SHOTS, 'update-draft-desktop.png'),
    animations: 'disabled',
  })
  await assertPhoneDialogBounds(390)
  await notice.waitFor({ state: 'visible' })
  await page.screenshot({ path: resolve(SHOTS, 'update-draft-phone.png'), animations: 'disabled' })
  await assertPhoneDialogBounds(320)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.waitForFunction(
    () => document.querySelector('[data-modal-shell]')?.style.width !== '100%',
  )
  log('Blurred new-task draft survives a release and disables Update now')

  await hideButton.click()
  await notice.waitFor({ state: 'detached' })
  await assertHeld(initialLoads, 'New-task draft after hiding the notice', false)
  assert.equal(await title.inputValue(), draftTitle, 'Hiding the notice dismissed the task draft')
  log('Hiding the notice preserves the draft and keeps its update queued')

  await newTask.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expectOneReload(initialLoads)
  const afterAutomatic = documentLoads
  await page.waitForTimeout(QUIET_PROOF_MS)
  assert.equal(documentLoads, afterAutomatic, 'The stale artifact caused a reload loop')
  assert.equal(await updateButton.isEnabled(), true, 'A clean page should allow manual reload')
  log('Discarding the draft reloads once; a stale artifact pauses further automatic reloads')

  const manualReload = expectOneReload(afterAutomatic)
  await updateButton.click()
  await manualReload
  log('Update now explicitly retries a paused update')

  await page.locator('[data-card]').first().click()
  await page.locator('[data-task-scrim]').waitFor()
  const description = page.getByRole('textbox', { name: 'Task description', exact: true })
  const editDescription = page.getByRole('button', { name: 'Edit description', exact: true })
  await editDescription.click()
  const reply = page.getByRole('textbox', { name: 'Leave a comment', exact: true })
  await description.and(page.locator(':focus')).waitFor()
  const originalDescription = await description.innerText()
  const descriptionDraft = `Unsaved description ${STAMP}`
  const replyDraft = `Unsaved reply ${STAMP}`
  await description.fill(descriptionDraft)
  await reply.fill(replyDraft)
  await blurEditor()
  const beforeDescriptionReload = documentLoads
  await publishVersion('description-reply')
  await assertHeld(beforeDescriptionReload, 'Description and reply drafts')
  assert.equal(await description.innerText(), descriptionDraft, 'The description draft was lost')
  assert.equal(await reply.innerText(), replyDraft, 'The reply draft was lost')
  log('Description and reply drafts both survive a release after focus leaves the editors')

  await hideButton.click()
  await notice.waitFor({ state: 'detached' })
  await description
    .locator(
      'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " descfield ")]',
    )
    .getByRole('button', { name: 'Discard changes', exact: true })
    .click()
  await blurEditor()
  await assertHeld(beforeDescriptionReload, 'Remaining reply draft', false)
  await editDescription.click()
  assert.equal(await description.innerText(), originalDescription, 'Description discard failed')
  assert.equal(await reply.innerText(), replyDraft, 'Discarding the description cleared the reply')
  log('Discarding one editor keeps the remaining reply protected')

  await page
    .locator('[data-composer]')
    .getByRole('button', { name: 'Discard changes', exact: true })
    .click()
  await blurEditor()
  await expectOneReload(beforeDescriptionReload)
  assert.equal((await reply.innerText()).trim(), '', 'Discarded reply reappeared after reload')
  await editDescription.click()
  assert.equal(await description.innerText(), originalDescription, 'Draft description was saved')
  log('Discarding the last draft permits the update; saved task content stays unchanged')

  // Playwright takes the file chooser over, so no window loses focus and the
  // input's cancel stands in for a person closing the chooser
  await blurEditor()
  const beforeChooser = documentLoads
  await publishVersion('chooser')
  const chooser = page.waitForEvent('filechooser')
  await page
    .locator('[data-section="attachments"]')
    .getByRole('button', { name: 'browse', exact: true })
    .click()
  await chooser
  await assertHeld(beforeChooser, 'Open file chooser')
  const chooserReload = expectOneReload(beforeChooser)
  await page.locator('[data-section="attachments"] input[type="file"]').dispatchEvent('cancel')
  await chooserReload
  log('An open file chooser holds the update, and closing it without a file lets it through')

  await page.locator('[data-task-close]').click()
  await page.locator('[data-task-scrim]').waitFor({ state: 'detached' })
  await page.getByPlaceholder('Filter tasks…', { exact: true }).click()
  const beforeAway = documentLoads
  await publishVersion('away')
  await assertHeld(beforeAway, 'Focused filter field')
  // Playwright's Chromium always reports a focused, visible page, so the page
  // reports what a browser does once the person switches to another window or
  // tab. The field stays the active element, as in a browser.
  const awayReload = expectOneReload(beforeAway)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    window.dispatchEvent(new Event('blur'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await awayReload
  await page.screenshot({
    path: resolve(SHOTS, 'update-paused-desktop.png'),
    animations: 'disabled',
  })
  log('A hidden tab without focus updates, also with a filter field left focused')

  assert.equal(pageErrors, 0, 'The production bundle raised an uncaught browser error')
  const after = await inspectBrowserDemo(demo)
  assert.equal(after.anchor, before.anchor, 'The demo anchor changed during the update smoke')
  passed = true
} catch (error) {
  // Do not print browser payloads, source excerpts or authentication values.
  console.error('[update-smoke] FAIL:', error instanceof Error ? error.message : 'Unknown failure')
  process.exitCode = 1
} finally {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  try {
    await page.evaluate(() => window.PLANNER?.signOut())
  } catch {
    // The sign-out redirect can close its execution context. Closing the
    // isolated browser context also destroys the drive's remaining session.
  }
  // the page's context closes before the preferences go back, so that none
  // of its saves can come after that
  await context.close()
  if (savedUI)
    await restorePreferences(browser, demo, savedUI).catch((error) => {
      passed = false
      process.exitCode = 1
      console.error(
        '[update-smoke] preference restore failed:',
        error?.message || 'Unknown failure',
      )
    })
  await browser.close()
}
if (passed) log('PASS. Production lazy loading, update detection, draft protection and recovery')
