/* Thin durable browser smoke against the dev server + Convex backend.
   Usage: node scripts/smoke.mjs [baseURL]     (default http://localhost:5199)
   Assumes `npm run dev` (convex dev + vite 5199) is already up — does NOT
   start vite. Two contexts: A (Nora, Northstar admin) signs in, opens a
   project by its address and the bare address, which must open it again
   after one projectNav.resolve with no project chooser but its checking
   line, creates an
   issue through the real New-task dialog, uploads an attachment through the
   Attachments drawer, and proves the minted /files/ URL serves the exact
   bytes; B (Leo, project lead) watches the issue arrive and leave WITHOUT
   reloading (realtime + fire-and-forget delete ordering). Cleanup deletes the
   smoke issue. A Team sync leg then edits the Remaining of a second
   temporary task, held by a temporary agent, from the agents step (the edit
   stamps only that agent) and deletes both; both contexts sign out. Deleted
   tasks wait in Deleted items, so the final cleanup deletes both tasks for
   good there (browser-demo.mjs purgeDeletedTasks). Once both contexts have
   closed, it puts back Nora's and Leo's saved view preferences as sign-in
   found them (browser-demo.mjs restorePreferences), also after a failure.
   Auto-fail on any console/page output
   matching /saving is disabled|uploads are disabled/i, any uncaught page
   exception, or the old disabled copy in the DOM. Exits non-zero on the
   first failure. Screenshots land in scripts/shots/. */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import zlib from 'node:zlib'
import { strFromU8, unzipSync } from 'fflate'
import { chromium } from 'playwright'
import {
  cleanupDemoArtifacts,
  inspectBrowserDemo,
  loadBrowserDemo,
  navProject,
  navRows,
  openSyncParticipant,
  restorePreferences,
  savedPreferences,
  signInDemo,
} from './browser-demo.mjs'

const demo = loadBrowserDemo(process.argv[2] ?? 'http://localhost:5199')
const BASE = demo.base
const before = await inspectBrowserDemo(demo)
const SHOTS = 'scripts/shots'
mkdirSync(SHOTS, { recursive: true })

const STAMP = randomUUID().slice(0, 8)
const TITLE = `Smoke ${STAMP}`
const PNG_NAME = `smoke-${STAMP}.png`
const AGENT_KEY_NAME = `Smoke key ${STAMP}`
const SYNC_AGENT = `Smoke agent ${STAMP}`
// the temporary tasks' uuids, for the final cleanup in Deleted items
const syncTaskId = randomUUID()
let smokeTaskId = null

// ---- deterministic small PNG (16x16 opaque red, < 16 KiB so compressImage's
// MIN_BYTES floor passes it through BYTE-IDENTICAL — known exact size e2e)
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
const makePng = (w, h) => {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2 // 8-bit RGB
  const raw = Buffer.alloc(h * (1 + w * 3))
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3)
    for (let x = 0; x < w; x++) {
      raw[row + 1 + x * 3] = 0xc8
    } // red
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const PNG = makePng(16, 16)

const log = (...a) => console.log('[smoke]', ...a)
let browser, pageA, pageB
/* The address of Northstar's Luma Sensor on `view`, a project whose Board
   holds cards for every person the smoke signs in, read from the signed-in
   `page`'s store: no view shows a scope over all projects, and an address
   that ended in /all now opens the startup rule's page. */
async function lumaPath(page, view = 'board') {
  const num = (await navProject(page, 'Luma Sensor')).num
  if (num == null) throw new Error('Northstar holds no Luma Sensor')
  return `${BASE}/app/${demo.orgSlug}/${view}/p/${num}`
}

const fail = async (msg) => {
  throw new Error(msg)
}
let passed = false
let appearanceBefore = null
let appearanceNeedsRestore = false
// the saved view preferences of each account the drive signs in, by its
// key, as sign-in found them, which the projects and views it opens change
const savedUI = {}

browser = await chromium.launch({ headless: true })

// -- console/error capture. Expected network-failure fixtures can log console
// errors, but disabled copies and every uncaught page exception fail the drive.
const badLogs = []
const BAD = /saving is disabled|uploads are disabled/i
const wire = (page, tag) => {
  page.on('console', (m) => {
    const t = m.text()
    if (m.type() === 'error' || m.type() === 'warning')
      console.log(`[${tag} console.${m.type()}]`, t.slice(0, 300))
    if (BAD.test(t)) badLogs.push(`${tag} console: ${t}`)
  })
  page.on('pageerror', (e) => {
    const t = String(e)
    console.log(`[${tag} pageerror]`, t.slice(0, 300))
    badLogs.push(`${tag} pageerror: ${t}`)
  })
}
const noDisabledCopy = async (page, where) => {
  for (const s of ['saving is disabled', 'file uploads are disabled']) {
    const n = await page.locator(`text=${s}`).count()
    if (n) await fail(`the old disabled copy "${s}" is on screen (${where})`)
  }
}

// Injected into Vite's real Convex singleton for this one reload. Auth and
// backend requests remain live; hold selected deliveries to inspect startup.
// The workspace arrives in live parts (src/lib/liveQueries.ts), so holding
// it holds the transitions its handler sees.
function deferWorkspaceBoot(convex, live, { appearance = false } = {}) {
  const originalUpdate = convex.onUpdate
  const originalQuery = convex.query
  const originalTransition = live.onTransition
  let holdSnapshot = true
  let holdPrefs = true
  let holdAppearance = appearance
  const snapshots = []
  const prefs = []
  const appearances = []
  const name = (reference) =>
    typeof reference === 'string' ? reference : reference[Symbol.for('functionName')]
  const gate = {
    snapshotHeld: false,
    prefsHeld: false,
    appearanceHeld: false,
    releaseSnapshot() {
      holdSnapshot = false
      for (const deliver of snapshots.splice(0)) deliver()
    },
    releasePrefs() {
      holdPrefs = false
      for (const release of prefs.splice(0)) release()
    },
    releaseAppearance() {
      holdAppearance = false
      for (const deliver of appearances.splice(0)) deliver()
    },
    restore() {
      live.onTransition = originalTransition
      convex.onUpdate = originalUpdate
      convex.query = originalQuery
      gate.releaseSnapshot()
      gate.releasePrefs()
      gate.releaseAppearance()
    },
  }
  live.onTransition = (handle) =>
    originalTransition.call(live, (transition) => {
      if (!holdSnapshot) return handle(transition)
      gate.snapshotHeld = true
      snapshots.push(() => handle(transition))
    })
  convex.onUpdate = (query, args, receive, onError) => {
    if (name(query) !== 'appearance:get')
      return originalUpdate.call(convex, query, args, receive, onError)
    let active = true
    const unsubscribe = originalUpdate.call(
      convex,
      query,
      args,
      (value) => {
        if (!holdAppearance) return receive(value)
        gate.appearanceHeld = true
        appearances.push(() => {
          if (active) receive(value)
        })
      },
      onError,
    )
    return () => {
      active = false
      unsubscribe()
    }
  }
  convex.query = async (...args) => {
    const result = await originalQuery.apply(convex, args)
    if (name(args[0]) === 'prefs:get' && holdPrefs) {
      gate.prefsHeld = true
      await new Promise((resolve) => prefs.push(resolve))
    }
    if (name(args[0]) === 'appearance:get' && holdAppearance) {
      gate.appearanceHeld = true
      await new Promise((resolve) => appearances.push(resolve))
    }
    return result
  }
  window.__smokeWorkspaceBoot = gate
}

// These drives keep the real account's upload intact. Only the browser's
// cached copy is cleared to exercise network failures and cold startup.
/* A Board that the drive opened stays loaded, hidden, while another view
   of its scope shows (KeptView), after the shown view, which alone has
   data-workspace-view: selectors for the Board or the phone task list look
   in the shown one. */
const SHOWN = '[data-workspace-view]'
const PHONE_LIST = `${SHOWN} .mobile-task-list`

/* A large Board mounts in slices. The smoke's Boards are small, so this
   only guards against a Board that has not finished. */
async function boardMounted(page) {
  await page.waitForFunction(
    () => !document.querySelector('[data-workspace-view] [data-board-mount="pending"]'),
  )
}

/* The task window's read of task `ref`, its key or uuid, in the
   organization the person signed in on `page` has open (taskWindow.task),
   as the window reads it: the store holds no task, so the drive reads a
   stored task through the reads the app uses. Asks again every 250 ms
   until `holds(answer)`, for up to 15 s, and answers the last answer. */
async function windowRead(page, ref, holds = (answer) => answer?.state === 'ok') {
  const deadline = Date.now() + 15000
  for (;;) {
    const answer = await page.evaluate(async (ref) => {
      const { convex } = await import('/src/lib/convex.ts')
      return convex.query('taskWindow:task', { org_id: window.PLANNER.org.id, ref })
    }, ref)
    if (holds(answer) || Date.now() > deadline) return answer
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/* Deletes task `uuid`, which the task window on `page` shows, as the
   window's Delete does (P.deleteIssue): once the window shows it from a
   current answer of its own read (P.editsFromAnswer) and knows its
   subtasks (P.familyOf), since a delete sends nothing before both.
   Answers whether the server deleted it. */
async function deleteShown(page, uuid) {
  await page.waitForFunction(
    (uuid) => {
      const P = window.PLANNER
      const shown = P.taskShown(uuid)
      return !!shown && P.editsFromAnswer(uuid) && P.familyOf(shown) !== null
    },
    uuid,
    { timeout: 30000 },
  )
  return page.evaluate((uuid) => window.PLANNER.deleteIssue(uuid), uuid)
}

async function storedBackground({ clear = false } = {}) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('qivo-background-image', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('current')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('current', clear ? 'readwrite' : 'readonly')
      const store = transaction.objectStore('current')
      const request = clear ? store.clear() : store.get('image')
      transaction.oncomplete = () => {
        const value = request.result
        resolve({
          key: value?.selection?.key,
          preview: value?.preview instanceof Blob && value.preview.size > 0,
          full: value?.full instanceof Blob && value.full.size > 0,
        })
      }
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

async function checkCompressedCanvas(page) {
  const fixture = await page.evaluate(async () => {
    const { convex } = await import('/src/lib/convex.ts')
    const { custom_image } = await convex.query('appearance:get', {})
    return custom_image
  })
  if (!fixture) {
    log('SKIP: no existing custom background for full-resolution loading checks')
    return
  }
  if (!fixture.preview_ready)
    await fail('The existing custom background needs its preview backfilled before this drive')

  const fullPath = `/backgrounds/${fixture.id}`
  const previewPath = `/background-previews/${fixture.id}`
  const matchesFull = (url) => url.pathname === fullPath
  const matchesConvex = (url) => url.pathname === '/src/lib/convex.ts'
  const held = []
  const requests = []
  let delivery = 'hold'
  let deferAppearance = false
  let recording = false
  const beginRecording = (frame) => {
    if (frame === page.mainFrame()) recording = true
  }
  const record = (request) => {
    if (!recording) return
    const path = new URL(request.url()).pathname
    if (path.startsWith('/backgrounds/') || path.startsWith('/background-previews/'))
      requests.push(path)
  }
  const serveFull = async (route) => {
    if (delivery === 'hold') held.push(route)
    else if (delivery === 'fail') await route.abort('failed')
    else await route.continue()
  }
  const delayBoot = async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      body: `${await response.text()}\n;(${deferWorkspaceBoot.toString()})(convex, live, { appearance: ${deferAppearance} });`,
    })
  }
  const waitForQuality = (quality) =>
    page.waitForFunction(
      (quality) => {
        const image = document.querySelector('[data-appearance-background]')
        return image?.dataset.backgroundQuality === quality && image.naturalWidth > 0
      },
      quality,
      { timeout: 20000 },
    )
  const waitForStored = async (full = false) => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      const value = await page.evaluate(storedBackground)
      if (value.key === `custom:${fixture.id}` && (full ? value.full : value.preview)) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await fail('Canvas did not persist its decoded background bytes for the next visit')
  }
  const coldCache = () => page.evaluate(storedBackground, { clear: true })
  await waitForQuality('full')
  await waitForStored(true)
  await coldCache()
  // Settings can still finish minting its thumbnail URL on the outgoing
  // page. Count only requests from the new document when checking startup.
  page.on('framenavigated', beginRecording)
  page.on('request', record)
  // Routing disables the HTTP cache. Cold-start scenarios also clear the app's
  // persistent byte cache; warm-start scenarios must reuse it without a fetch.
  await page.route(matchesFull, serveFull)
  await page.route(matchesConvex, delayBoot)
  try {
    const fullRequested = page
      .waitForRequest((request) => new URL(request.url()).pathname === fullPath)
      .catch(() => null)
    await page.reload({ waitUntil: 'domcontentloaded' })
    page.off('framenavigated', beginRecording)
    if (!(await fullRequested))
      await fail('Canvas did not request the full-size image during workspace startup')
    await page.waitForFunction(() => window.__smokeWorkspaceBoot?.snapshotHeld)
    if (held.length === 0) await fail('The cold-start fixture did not hold the original request')
    const loading = page.locator('[data-workspace-loading]')
    await loading.waitFor()
    const loadingPaint = await loading.evaluate((status) => ({
      card: status.parentElement.innerText,
      shellColor: getComputedStyle(status.parentElement.parentElement).backgroundColor,
      loaded: window.PLANNER.loaded,
      backgrounds: Array.from(
        document.querySelectorAll('[data-appearance-background]'),
        (image) => ({
          quality: image.dataset.backgroundQuality,
          restored: image.dataset.backgroundRestored === 'true',
          width: image.naturalWidth,
        }),
      ),
    }))
    const startupFailures = [
      loadingPaint.loaded && 'workspace loaded before its held snapshot',
      !loadingPaint.card.includes('Qivo') && 'Qivo loading card missing',
      loadingPaint.shellColor !== 'rgba(0, 0, 0, 0)' && 'loading shell is opaque',
      requests.includes(previewPath) && 'preview requested before the original finished',
      loadingPaint.backgrounds.length > 0 && 'background displayed while the original is held',
    ].filter(Boolean)
    if (startupFailures.length)
      await fail(
        `Workspace startup failed: ${startupFailures.join('; ')}. ${JSON.stringify({
          paint: loadingPaint,
          requests,
        })}`,
      )
    delivery = 'pass'
    await Promise.all(held.splice(0).map((route) => route.continue()))
    await waitForQuality('full')
    const startupImage = await page.locator('[data-appearance-background]').elementHandle()
    const startupSrc = await startupImage.getAttribute('src')
    await startupImage.evaluate((image) => image.decode())
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    const coversViewport = await startupImage.evaluate((image, width) => {
      const rect = image.getBoundingClientRect()
      return (
        image.naturalWidth === width &&
        rect.x === 0 &&
        rect.y === 0 &&
        rect.width >= innerWidth &&
        rect.height >= innerHeight
      )
    }, fixture.width)
    if (!coversViewport || !(await loading.isVisible()) || requests.includes(previewPath))
      await fail('The full-size startup background did not cover the loading screen directly')
    const startupMaterial = await loading.evaluate((element) => {
      const card = element.closest('[data-floating-surface]')
      if (!card) return null
      const style = getComputedStyle(card)
      return { background: style.backgroundColor, blur: style.backdropFilter }
    })
    // Over the photo every theme's windows are 95% glass with a 20px blur.
    if (
      !/[,/]\s*0\.95\)$/.test(startupMaterial?.background ?? '') ||
      startupMaterial?.blur !== 'blur(20px)'
    )
      await fail('The startup card does not use the translucent window material')
    await page.screenshot({ path: `${SHOTS}/smoke-loading-full.png` })
    await page.evaluate(() => window.__smokeWorkspaceBoot.releaseSnapshot())
    await page.waitForFunction(() => window.__smokeWorkspaceBoot.prefsHeld)
    if (!(await loading.isVisible()))
      await fail('Workspace startup ended before saved preferences arrived')
    await page.evaluate(() => window.__smokeWorkspaceBoot.releasePrefs())
    await loading.waitFor({ state: 'detached', timeout: 10000 })
    if (
      !(await startupImage.evaluate(
        (image, source) =>
          image.isConnected &&
          image === document.querySelector('[data-appearance-background]') &&
          image.getAttribute('src') === source &&
          image.dataset.backgroundQuality === 'full',
        startupSrc,
      ))
    )
      await fail('Workspace startup replaced the full-size background during the app handoff')
    await startupImage.dispose()
    await page.evaluate(() => window.__smokeWorkspaceBoot.restore())
    await page.unroute(matchesConvex, delayBoot)
    log('A: the original stays behind the Qivo loading card through workspace handoff')
    const thumbnail = page.locator('[data-appearance-preview]')
    await thumbnail.waitFor({ timeout: 20000 })
    const thumbnailImage = await thumbnail.evaluate(async (image) => {
      await image.decode()
      return { width: image.naturalWidth }
    })
    const backgroundImage = await page
      .locator('[data-appearance-background]')
      .evaluate((image) => ({
        source: image.currentSrc,
        width: image.naturalWidth,
        quality: image.dataset.backgroundQuality,
      }))
    if (
      thumbnailImage.width === 0 ||
      thumbnailImage.width > 960 ||
      backgroundImage.width !== fixture.width ||
      backgroundImage.quality !== 'full' ||
      !backgroundImage.source.startsWith('blob:') ||
      !requests.includes(previewPath)
    )
      await fail('Settings did not use the compressed preview while Canvas used the original')
    delivery = 'pass'
    log('A: settings uses a compressed thumbnail; Canvas paints the original directly')

    // After authentication, a warm visit restores the cached original before
    // appearance metadata arrives and reuses its bytes without a network fetch.
    await waitForStored(true)
    deferAppearance = true
    delivery = 'hold'
    await page.route(matchesConvex, delayBoot)
    const warmRequestCount = requests.length
    await page.goto(`${BASE}/app/${demo.orgSlug}/projects`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__smokeWorkspaceBoot?.appearanceHeld)
    await waitForQuality('full')
    const restoredFull = page.locator(
      '[data-appearance-background][data-background-restored="true"]',
    )
    await restoredFull.waitFor()
    if (
      !(await page.locator('[data-workspace-loading]').isVisible()) ||
      requests.length !== warmRequestCount ||
      !(await restoredFull.getAttribute('src')).startsWith('blob:')
    )
      await fail(
        'Warm startup did not restore the cached original before current appearance arrived',
      )
    await page.evaluate(() => window.__smokeWorkspaceBoot.releaseAppearance())
    await page.waitForFunction(() => window.__smokeWorkspaceBoot.snapshotHeld)
    await page.evaluate(() => window.__smokeWorkspaceBoot.releaseSnapshot())
    await page.waitForFunction(() => window.__smokeWorkspaceBoot.prefsHeld)
    await page.evaluate(() => window.__smokeWorkspaceBoot.releasePrefs())
    await page.locator('[data-all-nav]').waitFor({ timeout: 30000 })
    await waitForQuality('full')
    if (requests.length !== warmRequestCount || held.length)
      await fail('Warm Canvas downloaded unchanged background bytes again')
    await page.evaluate(() => window.__smokeWorkspaceBoot.restore())
    await page.unroute(matchesConvex, delayBoot)
    deferAppearance = false
    log('A: warm Canvas restores its cached original before appearance metadata')

    await coldCache()
    delivery = 'fail'
    const fullFailed = page
      .waitForEvent('requestfailed', {
        predicate: (request) => new URL(request.url()).pathname === fullPath,
      })
      .catch(() => null)
    await page.reload({ waitUntil: 'domcontentloaded' })
    if (!(await fullFailed)) await fail('The full-size failure fixture did not intercept a request')
    await waitForQuality('preview')
    if (
      (await page
        .locator('[data-appearance-background]')
        .evaluate((image) => image.naturalWidth)) !== thumbnailImage.width
    )
      await fail('Canvas did not use its compressed fallback when the original failed')
    log('A: Canvas uses the compressed fallback when the original cannot load')

    // A full-size request may be slow without blocking workspace access. Hold
    // it so only the startup time limit can reveal the app, then allow the
    // compressed derivative to serve as the documented failure fallback.
    await waitForStored()
    await coldCache()
    delivery = 'hold'
    await page.route(matchesConvex, delayBoot)
    const slowStart = requests.length
    const slowFullRequested = page
      .waitForRequest((request) => new URL(request.url()).pathname === fullPath)
      .catch(() => null)
    await page.goto(`${BASE}/app/${demo.orgSlug}/projects`, { waitUntil: 'domcontentloaded' })
    if (!(await slowFullRequested))
      await fail('The slow-original fixture did not receive a full-size request')
    await page.waitForFunction(() => window.__smokeWorkspaceBoot?.snapshotHeld)
    await page.evaluate(() => window.__smokeWorkspaceBoot.releaseSnapshot())
    await page.waitForFunction(() => window.__smokeWorkspaceBoot.prefsHeld)
    await page.evaluate(() => window.__smokeWorkspaceBoot.releasePrefs())
    await page.waitForFunction(() => window.PLANNER?.loaded, null, { timeout: 30000 })
    const workspaceReadyAt = Date.now()
    await page.locator('[data-all-nav]').waitFor({ timeout: 4500 })
    if (
      Date.now() - workspaceReadyAt > 4500 ||
      !held.length ||
      requests.slice(slowStart).includes(previewPath) ||
      (await page.locator('[data-appearance-background]').count()) ||
      (await page.locator('[data-workspace-loading]').count())
    )
      await fail('Slow background requests blocked the workspace after planner readiness')
    await page.evaluate(() => window.__smokeWorkspaceBoot.restore())
    await page.unroute(matchesConvex, delayBoot)
    delivery = 'fail'
    await Promise.all(held.splice(0).map((route) => route.abort('failed')))
    await waitForQuality('preview')
    log('A: the workspace opens as soon as planner data is ready while the original is held')

    // The planner has no settings thumbnail. Every theme paints the custom
    // image: switching theme keeps the painted image with no new request.
    const themeImage = await page.locator('[data-appearance-background]').elementHandle()
    const themeRequests = requests.length
    for (const mode of ['dark', 'light']) {
      await page.evaluate(
        (mode) => window.PLANNER.setAppearance({ mode, image_source: 'custom' }),
        mode,
      )
      await page.waitForFunction(
        (mode) => document.documentElement.dataset.appearance === mode,
        mode,
      )
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      if (
        requests.length !== themeRequests ||
        !(await themeImage.evaluate(
          (image) =>
            image === document.querySelector('[data-appearance-background]') &&
            document.documentElement.dataset.backgroundState === 'ready',
        ))
      )
        await fail(`${mode} replaced or requested the custom background image again`)
    }
    await themeImage.dispose()
    const preserved = await page.evaluate(async (id) => {
      const { convex } = await import('/src/lib/convex.ts')
      return (await convex.query('appearance:get', {})).custom_image?.id === id
    }, fixture.id)
    if (!preserved) await fail('Appearance checks changed the existing custom upload')
    // Later legs need a fresh document without the startup gate's patched
    // convex module, with the original served normally again.
    delivery = 'pass'
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-all-nav]').waitFor({ timeout: 30000 })
    log('A: every theme keeps the painted custom image without a request and preserves the upload')
  } finally {
    delivery = 'pass'
    await page.evaluate(() => window.__smokeWorkspaceBoot?.restore()).catch(() => {})
    await Promise.all(held.splice(0).map((route) => route.abort().catch(() => {})))
    await page.unroute(matchesFull, serveFull)
    await page.unroute(matchesConvex, delayBoot)
    page.off('framenavigated', beginRecording)
    page.off('request', record)
  }
}

const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } })
pageA = await ctxA.newPage()
pageB = await ctxB.newPage()
wire(pageA, 'A')
wire(pageB, 'B')

try {
  // The website's account links open /app#signup. Check that address and
  // both toggle directions without registering another account.
  await pageA.goto(`${BASE}/app#signup`, { waitUntil: 'domcontentloaded' })
  await pageA
    .getByRole('button', { name: 'Create account', exact: true })
    .waitFor({ timeout: 20000 })
  await pageA.locator('[data-auth-toggle]').click()
  await pageA.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
  await pageA.getByRole('button', { name: 'Create an account', exact: true }).click()
  await pageA.getByRole('button', { name: 'Create account', exact: true }).waitFor()
  log('The signup address and sign-in offer account creation without registering a test account')

  // ---- 1. context A signs in as Nora
  await signInDemo(pageA, demo, 'nora')
  savedUI.nora = await savedPreferences(pageA)
  await pageA.waitForSelector('text=Northstar Labs', { timeout: 10000 })
  log('A: Nora signed in, Northstar Labs board renders')

  // ---- 1b. startup: the project Nora opens by its address is remembered,
  // and the bare address opens it again as the scope at once, which the
  // project cache checks (projectNav.byIds), asking projectNav.resolve
  // nothing and showing no project chooser but its Opening line
  {
    // the first of Northstar's top-level projects in the sidebar's list
    // (projectNav.page), as the store holds no project list
    const [first] = await navRows(pageA, 'projectNav:page', {
      org_id: await pageA.evaluate(() => window.PLANNER.org.id),
    })
    const target = first ? { id: first.id, name: first.name, num: first.num } : null
    if (!target) await fail('Northstar has no visible project for the startup check')
    await pageA.goto(`${BASE}/app/${demo.orgSlug}/board/p/${target.num}`, {
      waitUntil: 'domcontentloaded',
    })
    await pageA.waitForFunction(
      (id) => window.PLANNER?.loadUI?.().lastProject?.project_id === id,
      target.id,
      { timeout: 30000 },
    )
    const resolves = []
    const byIds = []
    const watch = (ws) =>
      ws.on('framesent', ({ payload }) => {
        let message
        try {
          message = JSON.parse(String(payload))
        } catch {
          return
        }
        if (message.type !== 'ModifyQuerySet') return
        for (const change of message.modifications) {
          if (change.type !== 'Add') continue
          if (change.udfPath === 'projectNav:resolve') resolves.push(change.args)
          if (change.udfPath === 'projectNav:byIds') byIds.push(...(change.args ?? []))
        }
      })
    pageA.on('websocket', watch)
    await pageA.goto(`${BASE}/app/${demo.orgSlug}`, { waitUntil: 'domcontentloaded' })
    const states = new Set()
    const end = Date.now() + 30000
    for (;;) {
      const now = await pageA.evaluate(() => ({
        chooser: document
          .querySelector('[data-project-chooser]')
          ?.getAttribute('data-project-chooser-state'),
        heading: document.querySelector('[data-scope-crumb] h1')?.textContent?.trim(),
        path: location.pathname,
      }))
      if (now.chooser) states.add(now.chooser)
      if (now.heading === target.name && now.path.endsWith(`/p/${target.num}`)) break
      if (Date.now() > end) await fail(`The bare address did not open ${target.name}`)
      await pageA.waitForTimeout(50)
    }
    pageA.off('websocket', watch)
    if (resolves.length !== 0)
      await fail(`The bare address asked projectNav.resolve ${resolves.length} times`)
    if (!byIds.some((args) => Array.isArray(args?.ids) && args.ids.includes(target.id)))
      await fail(`The bare address read ${target.name} by id with no projectNav.byIds frame`)
    if ([...states].some((state) => state !== 'checking'))
      await fail(`The bare address showed the chooser as ${[...states].join(', ')}`)
    log(
      `A: the bare address opened the remembered ${target.name} from the project cache, asking projectNav.resolve nothing`,
    )
    await pageA.goto(await lumaPath(pageA), { waitUntil: 'domcontentloaded' })
    await pageA.locator('[data-filter-focus]').waitFor({ timeout: 30000 })
  }

  // A failed on-demand view keeps the running workspace and safe reload controls.
  const recoveryPage = await ctxA.newPage()
  wire(recoveryPage, 'route recovery')
  const settingsModule = '**/src/panels/Settings.tsx*'
  try {
    await recoveryPage.route(settingsModule, (route) => route.abort('failed'))
    await recoveryPage.goto(await lumaPath(pageA), {
      waitUntil: 'domcontentloaded',
    })
    await recoveryPage.locator('[data-filter-focus]').waitFor({ timeout: 30000 })
    await recoveryPage.evaluate(async () => {
      const { beginUpdateBlock } = await import('/src/lib/updateSafety.ts')
      window.__smokeRouteRelease = beginUpdateBlock()
      window.__smokeRouteStore = window.PLANNER
    })
    await recoveryPage.getByRole('button', { name: 'Settings', exact: true }).click()
    await recoveryPage
      .getByRole('alert')
      .filter({ hasText: 'This view could not be loaded' })
      .waitFor()
    if (!(await recoveryPage.getByRole('button', { name: 'Reload', exact: true }).isDisabled()))
      await fail('Failed view offered reload while a draft/save blocker was active')
    await recoveryPage.evaluate(() => window.__smokeRouteRelease())
    await recoveryPage.waitForFunction(() =>
      Array.from(document.querySelectorAll('button')).some(
        (button) => button.textContent.trim() === 'Reload' && !button.disabled,
      ),
    )
    await recoveryPage.getByRole('button', { name: 'Back to workspace', exact: true }).click()
    await recoveryPage.locator('[data-filter-focus]').waitFor()
    if (!(await recoveryPage.evaluate(() => window.PLANNER === window.__smokeRouteStore)))
      await fail('Failed view replaced the running planner store')
    await recoveryPage.unroute(settingsModule)
    await recoveryPage.reload({ waitUntil: 'domcontentloaded' })
    await recoveryPage.getByRole('button', { name: 'Settings', exact: true }).click()
    await recoveryPage.locator('[data-appearance-settings]').waitFor({ timeout: 30000 })
    log('A: failed view preserves the workspace, guards reload and recovers after reconnect')
  } finally {
    await recoveryPage.close()
  }

  // Hover help uses one portalled design; native titles must not produce a
  // second browser bubble. Keyboard focus and Escape keep the page intact.
  // The Board's Focus toggle is the trigger: the sidebar's own rows carry no
  // hover help at all (deviation #250), which the rail check below proves.
  const tooltip = pageA.locator('[data-slot="tooltip-content"]')
  const focusToggle = pageA.locator('[data-filter-focus]')
  await focusToggle.hover()
  await tooltip.filter({ hasText: 'Hide Backlog and Done' }).waitFor()
  const tooltipStyle = await tooltip.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      radius: style.borderRadius,
      padding: style.padding,
      size: style.fontSize,
      arrows: el.querySelectorAll('svg, [data-slot="tooltip-arrow"]').length,
      nativeTitles: document.querySelectorAll('[title]').length,
    }
  })
  if (
    tooltipStyle.radius !== '8px' ||
    tooltipStyle.padding !== '6px 12px' ||
    tooltipStyle.size !== '12px' ||
    tooltipStyle.arrows ||
    tooltipStyle.nativeTitles
  )
    await fail(`Shared tooltip design drifted: ${JSON.stringify(tooltipStyle)}`)
  // Cross the trigger/tooltip hover bridge as a pointer does in normal use.
  await pageA.mouse.move(0, 0, { steps: 10 })
  await pageA.mouse.move(4, 0)
  // Crossing another trigger can leave multiple closing tooltips briefly.
  // Require all of them to leave, without a single-element locator assumption.
  await pageA.waitForFunction(() => !document.querySelector('[data-slot="tooltip-content"]'))
  log('A: pointer tooltip uses the shared design and closes on leave')
  await focusToggle.focus()
  await tooltip.filter({ hasText: 'Hide Backlog and Done' }).waitFor()
  await pageA.keyboard.press('Escape')
  await pageA.waitForFunction(() => !document.querySelector('[data-slot="tooltip-content"]'))
  if (!(await focusToggle.evaluate((el) => document.activeElement === el)))
    await fail('Dismissing a tooltip moved keyboard focus away from its trigger')
  // The rail is tooltip-free: hovering its search box, personal rows, header
  // + and a project row's "…" must open nothing.
  for (const sel of [
    '[data-sidebar-search]',
    '[data-mine-nav]',
    '[data-all-nav]',
    '[data-sync-nav]',
    'aside [aria-label="New project"]',
    '.planner-project-list [aria-label="Project actions"]',
  ]) {
    const trigger = pageA.locator(sel).first()
    if (!(await trigger.count())) continue
    await trigger.hover()
    await pageA.waitForTimeout(500)
    if (await tooltip.count()) await fail(`Sidebar control ${sel} opened a tooltip`)
  }
  await pageA.mouse.move(0, 0)
  log('A: sidebar controls open no tooltip')
  log('A: shared tooltips match the approved design and preserve keyboard focus')

  // A top-level Dialog owns autofocus and Escape. This route has its own
  // page-level Escape handler, so it catches both focus regression and a
  // single keypress accidentally closing the dialog plus the Inbox beneath.
  await pageA.goto(`${BASE}/app/~/inbox`, { waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('h1:has-text("Inbox")', { timeout: 30000 })
  await pageA.click('button[aria-label="New project"]')
  const projectName = pageA
    .getByRole('dialog', { name: 'New project', exact: true })
    .getByRole('textbox', { name: 'Name', exact: true })
  await projectName.waitFor({ state: 'visible', timeout: 10000 })
  if (!(await projectName.evaluate((el) => el === document.activeElement))) {
    await fail('New project did not autofocus its name field')
  }
  const projectDialog = pageA.getByRole('dialog', { name: 'New project', exact: true })
  if ((await projectDialog.getByRole('button', { name: /project icon/i }).count()) !== 0) {
    await fail('New project still has a project icon chooser beside Name')
  }
  const projectLead = projectDialog.locator('[data-project-lead-picker]')
  if (
    (await projectDialog.getByRole('combobox', { name: 'Managing team', exact: true }).count()) !==
    0
  )
    await fail('New project still offers a managing-team selector')
  // the lead starts as the creator, and the Lead popover lists the server's
  // first batch of the people who may lead a new project
  const creator = await pageA.evaluate(() => window.PLANNER.CURRENT_USER)
  if ((await projectLead.getAttribute('data-project-lead-picker')) !== creator)
    await fail('New project did not start with its creator as lead')
  const leadBatch = await pageA.evaluate(async () => {
    const answer = await window.PLANNER.leadChoices({ org_id: window.PLANNER.homeOrg }, '', null)
    return answer?.state === 'ready' ? answer.rows.map((person) => person.id) : null
  })
  if (!leadBatch?.length) await fail('the lead choices of a new project did not load')
  await projectLead.click()
  const choices = pageA.locator('[data-lead-choice]')
  await choices.first().waitFor({ state: 'visible', timeout: 10000 })
  const offered = await choices.evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-lead-choice')),
  )
  if (JSON.stringify(offered) !== JSON.stringify(leadBatch))
    await fail("New project's Lead does not list the server's lead choices")
  await pageA.keyboard.press('Escape')
  await pageA.locator('[data-lead-choices]').waitFor({ state: 'detached', timeout: 5000 })
  log("A: New project is teamless and offers the server's lead choices, starting on its creator")
  await pageA.keyboard.press('Escape')
  await projectName.waitFor({ state: 'detached', timeout: 5000 })
  if (
    !pageA.url().endsWith('/app/~/inbox') ||
    (await pageA.locator('h1:has-text("Inbox")').count()) === 0
  ) {
    await fail('Escape from New project also dismissed the Inbox beneath it')
  }
  log('A: dialog autofocus and nested Escape preserve the Inbox beneath')

  // cmdk handles Home/End on its parent. Search inputs must keep the native
  // caret/selection behavior while arrows and Enter still operate the results.
  // Search matches whole words on the server, the last one also as the start
  // of a longer word, so the query is the start of a word that at least
  // three results hold: Northstar's "firm" finds the Firmware project and
  // its firmware tasks. Each word is asked of the search the palette shows
  // (P.fetchSearchPage, search:page): "firm" first, then the words of four
  // letters or more that most titles of a Board's answer hold, where a
  // Board's read holds one, as the store holds no task list.
  const paletteQuery = await pageA.evaluate(async () => {
    const P = window.PLANNER
    const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const rows = ['board:desktop', 'board:phone'].flatMap(
      (slot) => P.boardRead(slot).value?.rows ?? [],
    )
    const counts = new Map()
    for (const row of rows)
      for (const word of new Set(words(row.title)))
        if (word.length >= 4) counts.set(word, (counts.get(word) ?? 0) + 1)
    const common = [...counts].sort((a, b) => b[1] - a[1]).map(([word]) => word)
    for (const word of ['firm', ...common.slice(0, 5)]) {
      const found = await P.fetchSearchPage(word, { includeArchived: false })
      if (found.state === 'ok' && found.rows.length >= 3) return word
    }
    return null
  })
  if (!paletteQuery) await fail('Northstar has too few tasks for the search keyboard check')
  const searchButton = pageA.locator('button[data-sidebar-search]')
  const palette = pageA.getByRole('dialog', { name: 'Search tasks and projects', exact: true })
  const searchInput = palette.getByRole('combobox', { name: 'Search tasks and projects' })
  const closeSearch = palette.getByRole('button', { name: 'Close search', exact: true })
  const selectedResult = palette.locator('[cmdk-item][aria-selected="true"]')
  const openPalette = async () => {
    await searchButton.click()
    await searchInput.waitFor({ state: 'visible', timeout: 10000 })
    await searchInput.fill(paletteQuery)
    // the server answers once typing rests, which takes a round trip
    const shown = await pageA
      .waitForFunction(
        () =>
          document.querySelectorAll('[cmdk-item]').length >= 3 &&
          document.querySelector('[cmdk-item][aria-selected="true"]'),
        null,
        { timeout: 10000 },
      )
      .then(
        () => true,
        () => false,
      )
    if (!shown)
      await fail(
        `Search for "${paletteQuery}" showed ${await palette.locator('[cmdk-item]').count()} results with one selected; the keyboard check needs at least three`,
      )
  }
  await searchButton.click()
  await closeSearch.waitFor({ state: 'visible', timeout: 10000 })
  if ((await closeSearch.textContent()).trim() !== 'esc')
    await fail('Desktop Search dismiss button does not show esc')
  await closeSearch.click()
  await palette.waitFor({ state: 'detached', timeout: 5000 })
  if (
    !pageA.url().endsWith('/app/~/inbox') ||
    (await pageA.locator('h1:has-text("Inbox")').count()) === 0
  )
    await fail(`Clicking esc in Search also dismissed Inbox: ${pageA.url()}`)
  await openPalette()
  const firstResult = await selectedResult.getAttribute('data-value')
  await searchInput.press('ArrowDown')
  const secondResult = await selectedResult.getAttribute('data-value')
  if (!secondResult || secondResult === firstResult)
    await fail('ArrowDown in Search did not select the next result')
  await searchInput.press('ArrowUp')
  if ((await selectedResult.getAttribute('data-value')) !== firstResult)
    await fail('ArrowUp in Search did not restore the previous result')
  await searchInput.press('ArrowDown')

  const midpoint = Math.floor(paletteQuery.length / 2)
  for (const [key, start, end] of [
    ['Home', 0, 0],
    ['End', paletteQuery.length, paletteQuery.length],
    ['Shift+Home', 0, midpoint],
    ['Shift+End', midpoint, paletteQuery.length],
    ['Control+Home', 0, 0],
    ['Control+End', paletteQuery.length, paletteQuery.length],
    ['Control+Shift+Home', 0, midpoint],
    ['Control+Shift+End', midpoint, paletteQuery.length],
  ]) {
    await searchInput.evaluate(
      (input, position) => input.setSelectionRange(position, position),
      midpoint,
    )
    await searchInput.press(key)
    const selection = await searchInput.evaluate((input) => ({
      start: input.selectionStart,
      end: input.selectionEnd,
      value: input.value,
      focused: input === document.activeElement,
    }))
    if (
      selection.start !== start ||
      selection.end !== end ||
      selection.value !== paletteQuery ||
      !selection.focused ||
      (await selectedResult.getAttribute('data-value')) !== secondResult
    ) {
      await fail(
        `Search ${key} changed results or failed native selection: ${JSON.stringify(selection)}`,
      )
    }
  }
  await searchInput.press('Escape')
  await palette.waitFor({ state: 'detached', timeout: 5000 })
  if (
    !pageA.url().endsWith('/app/~/inbox') ||
    (await pageA.locator('h1:has-text("Inbox")').count()) === 0
  )
    await fail(`Escape from Search also dismissed Inbox: ${pageA.url()}`)

  await openPalette()
  // Opening a task marks its messages read. Pick an existing task with no
  // unread messages, so this regression does not alter the demo notification state.
  // The results' tasks come from the search the palette shows
  // (P.fetchSearchPage), by their rows' values, and the task's inbox item
  // says whether it holds an unread message.
  const enterTarget = await palette.locator('[cmdk-item]').evaluateAll(async (items, query) => {
    const { convex } = await import('/src/lib/convex.ts')
    const found = await window.PLANNER.fetchSearchPage(query, { includeArchived: false })
    if (found.state !== 'ok') return null
    const tasks = new Map(
      found.rows.filter((row) => row.kind === 'task').map((row) => [`issue-${row.handle}`, row]),
    )
    for (const [index, item] of items.entries()) {
      const value = item.getAttribute('data-value') || ''
      const task = tasks.get(value)
      if (!task) continue
      const read = await convex.query('inbox:item', { org_id: task.org_id, issue_id: task.id })
      if (read?.state === 'ok' && (read.item === null || read.item.unread_count === 0))
        return { index, value, key: task.key }
    }
    return null
  }, paletteQuery)
  if (!enterTarget)
    await fail('Search has no result safe to open without marking demo messages read')
  for (let index = 0; index < enterTarget.index; index++) await searchInput.press('ArrowDown')
  if ((await selectedResult.getAttribute('data-value')) !== enterTarget.value)
    await fail('Search arrows did not select the captured task for Enter')
  await searchInput.press('Enter')
  await palette.waitFor({ state: 'detached', timeout: 5000 })
  await pageA.locator('[data-task-scrim] [data-issue-key]').waitFor({ timeout: 10000 })
  if (
    (await pageA.locator('[data-task-scrim] [data-issue-key]').textContent()).trim() !==
    enterTarget.key
  )
    await fail('Enter from Search opened a different task than the selected result')
  // One Escape closes the task window, even while a tooltip shows: the
  // tooltip passes the press on once it has closed.
  await pageA.locator('[data-task-scrim] [data-task-close]').hover()
  const closeTip = tooltip.filter({ hasText: 'Close (esc)' })
  await closeTip.waitFor({ state: 'visible', timeout: 5000 })
  await pageA.keyboard.press('Escape')
  await pageA.locator('[data-task-scrim]').waitFor({ state: 'detached', timeout: 5000 })
  await closeTip.waitFor({ state: 'detached', timeout: 5000 })
  log('A: Search has clickable esc and preserves Home/End, arrows, Enter and one-press Escape')

  // Appearance applies immediately and persists. Dark and Light keep the
  // Canvas controls enabled and paint the chosen Canvas image behind them; No
  // image paints and requests nothing. Restore the demo account's original
  // choice after the check.
  await pageA.goto(`${BASE}/app/${demo.orgSlug}/settings/preferences`, {
    waitUntil: 'domcontentloaded',
  })
  await pageA.locator('[data-appearance-settings]').waitFor({ timeout: 30000 })
  await pageA.locator('[data-appearance-mode="dark"]').waitFor()
  const accountAppearance = () =>
    pageA.evaluate(async () => {
      const { convex } = await import('/src/lib/convex.ts')
      const { mode, image_source, custom_image } = await convex.query('appearance:get', {})
      return { mode, image_source, customImage: custom_image?.id ?? null }
    })
  const { customImage, ...originalAppearance } = await accountAppearance()
  appearanceBefore = originalAppearance
  appearanceNeedsRestore = true
  const waitChecked = (selector) =>
    pageA.waitForFunction((selector) => {
      const radio = document.querySelector(selector)
      return (
        radio?.checked &&
        !radio.matches(':disabled') &&
        radio.getAttribute('aria-disabled') !== 'true'
      )
    }, selector)
  const chooseTheme = async (mode) => {
    await pageA.locator(`[data-appearance-mode="${mode}"]`).click()
    await waitChecked(`[data-appearance-mode="${mode}"]`)
    await pageA.waitForFunction(
      (mode) => document.documentElement.dataset.appearance === mode,
      mode,
    )
  }
  // Settings and the provider subscribe separately. Wait for the selected
  // source's expected result, then read Canvas and panel styles in one turn.
  const settledCanvas = async ({ source, state, mode, image = null }) => {
    const sample = await pageA.waitForFunction(
      ({ source, state, mode, image }) => {
        const root = document.documentElement
        const radio = document.querySelector(`[data-appearance-source="${source}"]`)
        const canvas = document.querySelector('[data-appearance-background]')
        const preview = document.querySelector('[data-appearance-weekly-preview]')
        const frame = document.querySelector('.settings-content-frame')
        if (
          !frame ||
          !radio?.checked ||
          radio.matches(':disabled') ||
          radio.getAttribute('aria-disabled') === 'true' ||
          root.dataset.backgroundState !== state ||
          (mode && root.dataset.appearance !== mode)
        )
          return false
        if (
          state === 'ready'
            ? !canvas?.complete ||
              !canvas.naturalWidth ||
              canvas.dataset.backgroundRestored ||
              !preview?.complete ||
              !preview.naturalWidth
            : canvas
        )
          return false
        const style = getComputedStyle(frame)
        const sheet = getComputedStyle(frame.closest('.workspace-shell'), '::before')
        return {
          mode: root.dataset.appearance,
          layout: root.dataset.layout,
          cached: localStorage.getItem('qivo-appearance-mode'),
          background: getComputedStyle(document.body).backgroundColor,
          scheme: getComputedStyle(root).colorScheme,
          state: root.dataset.backgroundState,
          images: document.querySelectorAll('[data-appearance-background]').length,
          sameImage: !image || image === canvas,
          panel: { background: style.backgroundColor, blur: style.backdropFilter },
          sheet:
            sheet.content === 'none'
              ? null
              : { background: sheet.backgroundColor, blur: sheet.backdropFilter },
          canvasDisabled: document.querySelector('[data-appearance-image-controls]')?.disabled,
          sources: Array.from(
            document.querySelectorAll('[data-appearance-source]:enabled'),
            (radio) => radio.dataset.appearanceSource,
          ).join(),
        }
      },
      { source, state, mode, image },
      { timeout: 30000 },
    )
    try {
      return await sample.jsonValue()
    } finally {
      await sample.dispose()
    }
  }
  // Computed colors serialize as rgb(), rgba() or color(srgb … / alpha).
  const panelMaterial = ({ background, blur }) => {
    const alpha = Number(
      /^rgba\(.*,\s*([\d.]+)\)$/.exec(background)?.[1] ??
        /\/\s*([\d.]+)\)$/.exec(background)?.[1] ??
        1,
    )
    if (alpha === 1 && blur === 'none') return 'solid'
    if (alpha > 0 && alpha < 1 && blur === 'blur(20px)') return 'translucent'
    return `${background} with ${blur}`
  }
  // Canvas image traffic: custom originals and previews, and the week's
  // library image and preview served from Convex storage.
  const canvasRequests = []
  const recordCanvas = (request) => {
    const path = new URL(request.url()).pathname
    if (/\/(?:backgrounds|background-previews)\/|\/api\/storage\//.test(path))
      canvasRequests.push(path)
  }
  pageA.on('request', recordCanvas)

  // Resolve eligibility independently: a transient unavailable state from the
  // previous source must not turn a real image into a skipped assertion.
  const weeklyAvailable = await pageA.evaluate(async () => {
    const { convex } = await import('/src/lib/convex.ts')
    const date = document.querySelector('[data-background-date]').dataset.backgroundDate
    return Boolean((await convex.query('appearance:dailyImage', { date }))?.image_url)
  })
  const weeklyState = weeklyAvailable ? 'ready' : 'unavailable'
  await pageA.locator('[data-appearance-source="daily"]').click()
  await waitChecked('[data-appearance-source="daily"]')
  await settledCanvas({ source: 'daily', state: weeklyState })
  const painted = weeklyAvailable
  if (painted) log('A: the Canvas box previews the image of the week')
  else log('SKIP: no image of the week to preview or paint behind the theme checks')
  const paintedImage = painted
    ? await pageA.locator('[data-appearance-background]').elementHandle()
    : null
  const themeRequests = canvasRequests.length
  const modeBackgrounds = new Map()
  for (const mode of ['dark', 'light']) {
    await chooseTheme(mode)
    const paint = await settledCanvas({
      source: 'daily',
      state: weeklyState,
      mode,
      image: paintedImage,
    })
    modeBackgrounds.set(mode, paint.background)
    if (paint.scheme !== (mode === 'light' ? 'light' : 'dark'))
      await fail(`Native controls have incorrect color scheme for ${mode}`)
    if (paint.canvasDisabled !== false || paint.sources !== 'daily,custom,none')
      await fail(`Canvas controls are not all enabled in ${mode}: ${paint.sources}`)
    if (painted && (paint.images !== 1 || !paint.sameImage))
      await fail(`${mode} did not keep the painted Canvas image`)
    // Every theme's panels are translucent over an image, solid without one.
    const expected = painted ? 'translucent' : 'solid'
    const material = panelMaterial(paint.panel)
    if (material !== expected) await fail(`${mode} panels are ${material}, not ${expected}`)
  }
  await paintedImage?.dispose()
  if (canvasRequests.length !== themeRequests)
    await fail(`Switching theme requested Canvas images: ${canvasRequests.slice(themeRequests)}`)
  if (modeBackgrounds.get('light') === modeBackgrounds.get('dark')) {
    await fail('Light and Dark did not apply different palettes')
  }
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await waitChecked('[data-appearance-mode="light"]')
  const restored = await settledCanvas({ source: 'daily', state: weeklyState, mode: 'light' })
  if (
    restored.mode !== 'light' ||
    restored.cached !== 'light' ||
    (painted && (restored.state !== 'ready' || restored.images !== 1))
  )
    await fail('Light did not survive reload with its Canvas image')
  log(
    painted
      ? 'A: Dark/Light keep the painted Canvas image, its controls and translucent panels'
      : 'A: Dark/Light keep the Canvas controls and solid panels without an image',
  )

  // No image paints and requests nothing, including after a fresh visit, and
  // keeps the custom upload. Every theme lays the page out flat, where the
  // view's sheet is solid and the panels on it draw no fill of their own.
  const noneRequests = canvasRequests.length
  await pageA.locator('[data-appearance-source="none"]').click()
  await waitChecked('[data-appearance-source="none"]')
  await settledCanvas({ source: 'none', state: 'none' })
  for (const mode of ['dark', 'light']) {
    await chooseTheme(mode)
    const paint = await settledCanvas({ source: 'none', state: 'none', mode })
    if (paint.layout !== 'flat') await fail(`${mode} with No image is not the flat layout`)
    if (!paint.sheet) await fail(`${mode} with No image draws no sheet under the view`)
    const sheet = panelMaterial(paint.sheet)
    if (sheet !== 'solid') await fail(`${mode} sheet is ${sheet} with No image, not solid`)
    if (paint.panel.background !== 'rgba(0, 0, 0, 0)' || paint.panel.blur !== 'none')
      await fail(`${mode} Settings panel paints ${panelMaterial(paint.panel)} on the sheet`)
  }
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await waitChecked('[data-appearance-source="none"]')
  await settledCanvas({ source: 'none', state: 'none', mode: 'light' })
  await pageA.waitForLoadState('networkidle', { timeout: 10000 })
  if (
    canvasRequests.length !== noneRequests ||
    (await pageA.locator('[data-appearance-background]').count())
  )
    await fail('No image requested or rendered a Canvas image')
  if ((await accountAppearance()).customImage !== customImage)
    await fail('No image changed the existing custom upload')
  pageA.off('request', recordCanvas)
  log('A: No image paints and requests nothing; every theme lays Settings on a solid sheet')

  await pageA.locator('[data-appearance-source="custom"]').click()
  await waitChecked('[data-appearance-source="custom"]')
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await pageA.waitForFunction(
    () => document.querySelector('[data-appearance-source="custom"]')?.checked,
  )
  if (!(await pageA.locator('[data-appearance-mode="light"]').isChecked())) {
    await fail('Appearance choice did not survive reload')
  }
  await checkCompressedCanvas(pageA)
  await pageA.evaluate(async (original) => {
    const { convex } = await import('/src/lib/convex.ts')
    await convex.mutation('appearance:save', original)
  }, appearanceBefore)
  appearanceNeedsRestore = false
  log('A: Dark/Light and the Canvas image choices apply and persist')

  // Phone navigation keeps daily work reachable and gives each full-page
  // layer one Back step. This leg is read-only and preserves the task view.
  const originalViewport = pageA.viewportSize()
  const noPhonePageSearch = async (where, root = pageA) => {
    const fields = await root
      .locator('input[placeholder="Filter messages…"], input[placeholder="Filter tasks…"]')
      .count()
    if (fields) await fail(`Phone ${where} still mounts a page-level search field`)
  }
  const lumaBoard = await lumaPath(pageA)
  await pageA.goto(lumaBoard, { waitUntil: 'domcontentloaded' })
  const desktopTaskFilter = pageA.getByPlaceholder('Filter tasks…', { exact: true })
  await desktopTaskFilter.waitFor({ state: 'visible', timeout: 30000 })
  if ((await pageA.locator('[data-filter-focus]').count()) !== 1)
    await fail('The desktop Board does not render its Focus button')
  await pageA.locator('[data-card]').first().waitFor({ state: 'visible' })
  await boardMounted(pageA)
  const desktopOnlyQuery = `no-task-matches-${STAMP}`
  await desktopTaskFilter.fill(desktopOnlyQuery)
  await pageA.waitForFunction(() => document.querySelectorAll('[data-card]').length === 0)
  await pageA.setViewportSize({ width: 390, height: 844 })
  // the Board's own address, which the phone layout keeps
  await pageA.waitForURL(lumaBoard)
  const phoneNavigation = pageA.getByRole('navigation', { name: 'Main navigation', exact: true })
  const myTasks = phoneNavigation.getByRole('button', { name: 'My tasks', exact: true })
  await myTasks.focus()
  await pageA.keyboard.press('Enter')
  const myTasksURL = `${BASE}/app/~/board/mine`
  await pageA.waitForURL(myTasksURL)
  await pageA.locator(PHONE_LIST).waitFor({ state: 'visible' })
  if ((await myTasks.getAttribute('aria-current')) !== 'page')
    await fail('Phone navigation does not identify My tasks as the current page')
  const checkPhoneTaskSections = async () => {
    const sections = await pageA.locator(`${SHOWN} .mobile-task-section`).evaluateAll((elements) =>
      elements.map((element) => ({
        label: element.querySelector('h2')?.textContent,
        height: element.clientHeight,
        contentHeight: element.scrollHeight,
      })),
    )
    if (!sections.length) await fail('Phone My tasks has no task sections to check')
    const clipped = sections.filter((section) => section.contentHeight > section.height + 1)
    if (clipped.length)
      await fail(`Phone task sections clip their contents: ${JSON.stringify(clipped)}`)
  }
  // My tasks reads its own selection after the project's Board, so its
  // sections show once that answer is in
  await pageA.locator('.mobile-task-list [data-card]').first().waitFor({ state: 'visible' })
  await checkPhoneTaskSections()
  await noPhonePageSearch('My tasks')
  const filterLabelWithDesktopQuery = await pageA
    .locator('.mobile-task-tools')
    .getByRole('button', { name: /^Filters(?:, \d+)?$/ })
    .textContent()
  // Resizing back restores the desktop query. Clear it there, then prove its
  // presence had no effect on either phone tasks or the active-filter count.
  await pageA.setViewportSize(originalViewport)
  await desktopTaskFilter.waitFor({ state: 'visible' })
  if ((await desktopTaskFilter.inputValue()) !== desktopOnlyQuery)
    await fail('Switching to phone My tasks discarded the desktop text filter')
  if (await pageA.locator(`${SHOWN} [data-card]`).count())
    await fail('Returning to desktop did not restore its active text filter')
  await desktopTaskFilter.fill('')
  await pageA.locator('[data-card]').first().waitFor({ state: 'visible' })
  await boardMounted(pageA)
  await pageA.setViewportSize({ width: 390, height: 844 })
  await pageA.locator('.mobile-task-list [data-card]').first().waitFor({ state: 'visible' })
  if (
    (await pageA
      .locator('.mobile-task-tools')
      .getByRole('button', { name: /^Filters(?:, \d+)?$/ })
      .textContent()) !== filterLabelWithDesktopQuery
  )
    await fail('A desktop-only text query contributes to the phone active-filter badge')
  log(
    'A: desktop task query is ignored on phone, retained on resize, and cleared after verification',
  )

  const openPhoneSearch = async () => {
    await pageA.getByRole('button', { name: 'Search tasks and projects', exact: true }).click()
    await searchInput.waitFor({ state: 'visible', timeout: 10000 })
    if ((await closeSearch.textContent()).trim() !== 'Close')
      await fail('Phone Search dismiss button does not show Close')
  }
  const checkSearchReturnedToMyTasks = async () => {
    await palette.waitFor({ state: 'detached', timeout: 5000 })
    await pageA.waitForURL(myTasksURL)
    await pageA.locator(PHONE_LIST).waitFor({ state: 'visible' })
    if ((await myTasks.getAttribute('aria-current')) !== 'page')
      await fail('Dismissing phone Search changed the underlying My tasks view')
  }
  const checkNoSearchHistoryStep = async () => {
    // My tasks was entered from Luma Sensor's Board. A leftover same-URL
    // search entry would swallow this Back and leave the user on My tasks again.
    await pageA.goBack()
    await pageA.waitForURL(lumaBoard)
    await pageA.locator(PHONE_LIST).waitFor({ state: 'visible' })
    if (await palette.count()) await fail('Native Back reopened a dismissed phone Search')
    await myTasks.click()
    await pageA.waitForURL(myTasksURL)
  }
  await openPhoneSearch()
  await pageA.goBack()
  await checkSearchReturnedToMyTasks()
  await checkNoSearchHistoryStep()

  await openPhoneSearch()
  await closeSearch.click()
  await checkSearchReturnedToMyTasks()
  await checkNoSearchHistoryStep()

  // Reuse the captured task with no unread messages: viewing it must not
  // mark any seeded notification read. Both kinds of result consume Search
  // before navigating, so Back returns to its source page exactly once.
  await openPhoneSearch()
  await searchInput.fill(enterTarget.key)
  await palette.locator(`[cmdk-item][data-value="${enterTarget.value}"]`).click()
  await palette.waitFor({ state: 'detached', timeout: 5000 })
  const phoneTask = pageA.locator('[data-mobile-task-frame] [role="dialog"][aria-label="Task"]')
  await phoneTask.waitFor({ state: 'visible', timeout: 10000 })
  // Probed as Dark over a painted image: with No image its window is solid.
  const phoneWindowMaterial = await phoneTask.evaluate((element) => {
    const html = document.documentElement
    const original = {
      appearance: html.dataset.appearance,
      backgroundState: html.dataset.backgroundState,
    }
    try {
      html.dataset.appearance = 'dark'
      html.dataset.backgroundState = 'ready'
      const style = getComputedStyle(element)
      const frame = getComputedStyle(element.closest('[data-mobile-task-frame]'))
      return {
        background: style.backgroundColor,
        blur: style.backdropFilter,
        frame: frame.backgroundColor,
      }
    } finally {
      for (const [key, value] of Object.entries(original))
        if (value === undefined) delete html.dataset[key]
        else html.dataset[key] = value
    }
  })
  if (
    !/[,/]\s*0\.95\)$/.test(phoneWindowMaterial.background) ||
    phoneWindowMaterial.blur !== 'blur(20px)' ||
    phoneWindowMaterial.frame !== 'rgba(0, 0, 0, 0)'
  )
    await fail('The phone task window is hidden behind an opaque frame')
  if ((await phoneTask.locator('[data-issue-key]').textContent()).trim() !== enterTarget.key)
    await fail('Phone Search opened a different task than the selected result')
  await pageA.goBack()
  await phoneTask.waitFor({ state: 'detached', timeout: 5000 })
  await checkSearchReturnedToMyTasks()
  await checkNoSearchHistoryStep()

  // the first of Northstar's top-level projects in the sidebar's list
  const [listed] = await navRows(pageA, 'projectNav:page', {
    org_id: await pageA.evaluate(() => window.PLANNER.org.id),
  })
  const searchProject = listed ? { id: listed.id, name: listed.name, num: listed.num } : null
  if (!searchProject) await fail('Northstar has no visible project for the phone Search check')
  await openPhoneSearch()
  await searchInput.fill(searchProject.name)
  await palette.locator(`[cmdk-item][data-value="project-${searchProject.id}"]`).click()
  await palette.waitFor({ state: 'detached', timeout: 5000 })
  await pageA.waitForURL((url) => url.pathname.endsWith(`/board/p/${searchProject.num}`))
  if ((await pageA.locator('.mobile-page-title').textContent()).trim() !== searchProject.name)
    await fail('Phone Search opened a different project than the selected result')
  await pageA.goBack()
  await checkSearchReturnedToMyTasks()
  await checkNoSearchHistoryStep()
  log('A: phone Search Close/native Back and task/project results consume one history layer')

  const phoneTools = pageA.locator('.mobile-task-tools')
  await phoneTools.getByRole('button', { name: /^Filters(?:, \d+)?$/ }).click()
  const phoneFilters = pageA.locator('.mobile-filter-page')
  await phoneFilters.waitFor({ state: 'visible' })
  await noPhonePageSearch('task filters')
  await pageA.goBack()
  await phoneFilters.waitFor({ state: 'detached' })
  if (pageA.url() !== myTasksURL)
    await fail(`Native Back from phone filters left My tasks: ${pageA.url()}`)
  if (await pageA.getByRole('button', { name: 'New task', exact: true }).count())
    await fail('Phone My tasks offers New task, which names no sub-project')

  await phoneNavigation.locator('[data-inbox-nav]').click()
  await pageA.waitForURL(`${BASE}/app/~/inbox`)
  await pageA.locator('[data-inbox]').waitFor({ state: 'visible' })
  await noPhonePageSearch('Inbox')
  await pageA.goBack()
  await pageA.waitForURL(myTasksURL)

  await pageA.locator('[data-mobile-settings]').click()
  await pageA.locator('[data-settings-page="menu"]').waitFor({ state: 'visible' })
  const settingsMenuRadii = await pageA.locator('.settings-navigation').evaluate((element) => {
    const style = getComputedStyle(element)
    return [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomLeftRadius,
      style.borderBottomRightRadius,
    ].map(Number.parseFloat)
  })
  if (settingsMenuRadii.some((radius) => !Number.isFinite(radius) || radius <= 0))
    await fail(`Phone Settings menu lost its rounded outside edge: ${settingsMenuRadii}`)
  await pageA.locator('[data-settings-item="account"]').click()
  await pageA.locator('[data-settings-account-section="profile"]').click()
  await pageA.locator('[data-settings-page="account-profile"]').waitFor({ state: 'visible' })
  await pageA.goBack()
  await pageA.locator('[data-settings-page="account"]').waitFor({ state: 'visible' })
  await pageA.locator('[data-settings-account-section="profile"]').click()
  await pageA.locator('[data-settings-page="account-profile"]').waitFor({ state: 'visible' })
  await pageA.locator('[data-settings-back]').click()
  await pageA.locator('[data-settings-page="account"]').waitFor({ state: 'visible' })
  await pageA.goBack()
  await pageA.locator('[data-settings-page="menu"]').waitFor({ state: 'visible' })
  await pageA.locator('[data-settings-back]').click()
  await pageA.waitForURL(myTasksURL)
  await pageA.locator(PHONE_LIST).waitFor({ state: 'visible' })

  await phoneNavigation.getByRole('button', { name: 'Projects', exact: true }).click()
  const projectsURL = `${BASE}/app/~/projects`
  await pageA.waitForURL(projectsURL)
  await pageA.locator('.mobile-project-directory').waitFor({ state: 'visible' })
  // the directory searches the server, so the phone keeps its field, which
  // takes no focus as the page opens
  const directorySearch = pageA.locator('[data-directory-search]')
  if ((await directorySearch.count()) !== 1) await fail('Phone Projects has no search')
  if (await directorySearch.evaluate((field) => field === document.activeElement))
    await fail('Phone Projects gives its search focus as it opens')
  await pageA
    .locator('.mobile-project-card')
    .first()
    .getByRole('button', { name: / actions$/ })
    .click()
  // Archived tasks is a Settings page, and search is how a phone finds an
  // old task there too (it replaced the full-screen Archive)
  await pageA.getByRole('button', { name: 'Archived tasks', exact: true }).click()
  await pageA
    .locator('[data-settings-page="projects-archived-tasks"] [data-archived-tasks]')
    .waitFor({ state: 'visible' })
  if ((await pageA.locator('[data-archive-search]').count()) !== 1)
    await fail('Phone Archived tasks has no search')
  await pageA.locator('[data-settings-back]').click()
  await pageA.locator('[data-settings-page="menu"]').waitFor({ state: 'visible' })
  await pageA.locator('[data-settings-back]').click()
  await pageA.waitForURL(projectsURL)
  await pageA.locator('.mobile-project-directory').waitFor({ state: 'visible' })
  await pageA.goBack()
  await pageA.waitForURL(myTasksURL)
  await pageA.setViewportSize({ width: 320, height: 844 })
  await pageA.locator(PHONE_LIST).waitFor({ state: 'visible' })
  await checkPhoneTaskSections()
  await pageA.setViewportSize({ width: 390, height: 844 })

  // The Roadmap legs need Luma Sensor's dependency lines in view. The
  // fixture's dates stand around its anchor, so the window is the stock one
  // as of the anchor's week, whatever window Nora saved last and however
  // long ago the fixture was seeded
  const anchorWeek = (weeks) =>
    new Date(Date.parse(`${before.anchor}T00:00:00Z`) + weeks * 7 * 86_400_000)
      .toISOString()
      .slice(0, 10)
  await pageA.evaluate((roadmapWin) => window.PLANNER.saveUINow({ roadmapWin }), {
    start: { mode: 'date', value: anchorWeek(-2) },
    end: { mode: 'date', value: anchorWeek(6) },
  })
  // Timeline & team must open a landscape canvas even with portrait rotation
  // locked. Inspect its window controls without changing dates or preferences.
  const roadmapPreferences = () => {
    const ui = window.PLANNER.loadUI()
    return JSON.stringify({ window: ui.roadmapWin, default: ui.roadmapWinDefault })
  }
  const roadmapPreferencesBefore = await pageA.evaluate(roadmapPreferences)
  await pageA.locator('.mobile-view-switch').getByRole('radio', { name: 'Roadmap' }).click()
  const roadmapURL = `${BASE}/app/~/roadmap/mine`
  await pageA.waitForURL(roadmapURL)
  const agenda = pageA.locator('.mobile-roadmap-agenda')
  await agenda.waitFor({ state: 'visible' })
  await agenda.getByRole('button', { name: 'Task schedule', exact: true }).click()
  await agenda.getByRole('combobox', { name: 'Show', exact: true }).selectOption('planned')
  await noPhonePageSearch('Roadmap agenda')
  const landscape = pageA.locator('[data-roadmap-landscape]')
  const checkLandscape = async (mode) => {
    await pageA.locator(`[data-roadmap-landscape="${mode}"]`).waitFor({ state: 'visible' })
    await noPhonePageSearch(`${mode} Timeline & team`, landscape)
    const bounds = await landscape.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return {
        width: element.clientWidth,
        height: element.clientHeight,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      }
    })
    if (
      bounds.width <= bounds.height ||
      Math.abs(bounds.width - Math.max(bounds.viewportWidth, bounds.viewportHeight)) > 1 ||
      Math.abs(bounds.height - Math.min(bounds.viewportWidth, bounds.viewportHeight)) > 1 ||
      bounds.left < -1 ||
      bounds.top < -1 ||
      bounds.right > bounds.viewportWidth + 1 ||
      bounds.bottom > bounds.viewportHeight + 1
    )
      await fail(
        `Phone ${mode} timeline does not fit a landscape viewport: ${JSON.stringify(bounds)}`,
      )
  }
  const checkLandscapePopover = async (selector) => {
    const content = landscape.locator(selector)
    await content.waitFor({ state: 'visible' })
    const bounds = await content.evaluate(async (element) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const frame = element.closest('[data-roadmap-landscape]')
      const surface = element.closest('[data-floating-surface]')
      if (!frame || !surface) return null
      const rect = surface.getBoundingClientRect()
      const outer = frame.getBoundingClientRect()
      const rotated = frame.dataset.roadmapLandscape === 'rotated'
      return {
        left: rotated ? rect.top - outer.top : rect.left - outer.left,
        top: rotated ? outer.right - rect.right : rect.top - outer.top,
        right: rotated ? rect.bottom - outer.top : rect.right - outer.left,
        bottom: rotated ? outer.right - rect.left : rect.bottom - outer.top,
        width: frame.clientWidth,
        height: frame.clientHeight,
        clipped:
          surface.scrollHeight > surface.clientHeight + 1 &&
          !['auto', 'scroll'].includes(getComputedStyle(surface).overflowY),
      }
    })
    if (
      !bounds ||
      bounds.left < -1 ||
      bounds.top < -1 ||
      bounds.right > bounds.width + 1 ||
      bounds.bottom > bounds.height + 1 ||
      bounds.clipped
    )
      await fail(
        `Phone timeline ${selector} escapes its logical viewport: ${JSON.stringify(bounds)}`,
      )
  }
  const checkAgendaSelection = async () => {
    await landscape.waitFor({ state: 'detached' })
    await agenda.waitFor({ state: 'visible' })
    if (
      pageA.url() !== roadmapURL ||
      (await agenda
        .getByRole('button', { name: 'Task schedule', exact: true })
        .getAttribute('aria-pressed')) !== 'true' ||
      (await agenda.getByRole('combobox', { name: 'Show', exact: true }).inputValue()) !== 'planned'
    )
      await fail(
        'Closing Timeline & team changed the agenda route or Task schedule/Planned selection',
      )
    await pageA.waitForFunction(
      () =>
        document.querySelector('.mobile-roadmap-open-timeline > button') === document.activeElement,
      null,
      { timeout: 5000 },
    )
  }
  const openTimeline = () =>
    agenda.getByRole('button', { name: 'Timeline & team', exact: true }).click()
  await openTimeline()
  await checkLandscape('rotated')
  await landscape.locator('[data-win="menu"]').click()
  await checkLandscapePopover('[data-win-menu]')
  // Chromium's automatic click scrolling uses physical coordinates for a
  // transformed ancestor. Scroll the popup itself before targeting its tail.
  const scrollPopupToEnd = (element) => {
    const surface = element.closest('[data-floating-surface]')
    surface.scrollTop = surface.scrollHeight
  }
  await landscape.locator('[data-win-menu]').evaluate(scrollPopupToEnd)
  await landscape.locator('[data-win-custom]').click()
  await checkLandscapePopover('[data-win-picker]')
  await landscape.locator('[data-win-picker]').evaluate(scrollPopupToEnd)
  await checkLandscapePopover('[data-win-picker]')
  await pageA.keyboard.press('Escape')
  await pageA.locator('[data-win-picker]').waitFor({ state: 'detached' })
  await checkLandscape('rotated')
  await landscape.locator('[data-landscape-back]').click()
  await checkAgendaSelection()

  await openTimeline()
  await checkLandscape('rotated')
  await pageA.goBack()
  await checkAgendaSelection()

  await openTimeline()
  const frameBeforeRotation = await landscape.elementHandle()
  await pageA.setViewportSize({ width: 844, height: 390 })
  await checkLandscape('natural')
  if (!(await frameBeforeRotation.evaluate((element) => element.isConnected)))
    await fail('Physical phone rotation remounted the active timeline layer')
  await frameBeforeRotation.dispose()
  // each bar's task as the Roadmap's answer brings it (P.anyTask)
  const landscapeTask = await landscape.locator('[data-bar]').evaluateAll(async (items) => {
    const { convex } = await import('/src/lib/convex.ts')
    for (const element of items) {
      const id = element.getAttribute('data-bar')
      const issue = window.PLANNER.anyTask(id)
      if (!issue) continue
      // opening it must not mark an unread message read (inbox.item)
      const read = await convex.query('inbox:item', { org_id: issue.org, issue_id: issue.uuid })
      if (read?.state !== 'ok' || (read.item !== null && read.item.unread_count > 0)) continue
      const rect = element.getBoundingClientRect()
      const clip = element.parentElement.getBoundingClientRect()
      const left = Math.max(rect.left, clip.left, 0)
      const right = Math.min(rect.right, clip.right, innerWidth)
      const top = Math.max(rect.top, clip.top, 0)
      const bottom = Math.min(rect.bottom, clip.bottom, innerHeight)
      if (right <= left || bottom <= top) continue
      const x = (left + right) / 2
      const y = (top + bottom) / 2
      if (element.contains(document.elementFromPoint(x, y)))
        return { id, key: issue.key, start: issue.start, end: issue.end, x, y }
    }
    return null
  })
  if (landscapeTask) {
    // A click opens the task; there is no pointer movement or schedule edit.
    await pageA.mouse.click(landscapeTask.x, landscapeTask.y)
    const taskWindow = pageA.locator('[data-task-scrim]')
    const back = taskWindow.locator('[data-mobile-task-back]')
    await back.waitFor({ state: 'visible' })
    if ((await taskWindow.locator('[data-issue-key]').textContent()).trim() !== landscapeTask.key)
      await fail('The natural-landscape timeline opened a different task than the clicked bar')
    await back.click()
    await taskWindow.waitFor({ state: 'detached' })
    await pageA.waitForURL(roadmapURL)
    await checkLandscape('natural')
    const datesPreserved = await pageA.evaluate(({ id, start, end }) => {
      const issue = window.PLANNER.anyTask(id)
      return issue?.start === start && issue?.end === end
    }, landscapeTask)
    if (!datesPreserved) await fail('Opening a timeline task changed its schedule')
    // Closing the task consumes its entry. The next Back closes the landscape
    // layer; it must not reopen the task or swallow an extra same-URL step.
    await pageA.goBack()
  } else {
    log(
      'SKIP: saved roadmap window has no visible task without unread messages for task-close check',
    )
    await landscape.locator('[data-landscape-back]').click()
  }
  await checkAgendaSelection()
  await openTimeline()
  await checkLandscape('natural')
  await pageA.goBack()
  await checkAgendaSelection()
  if ((await pageA.evaluate(roadmapPreferences)) !== roadmapPreferencesBefore)
    await fail('Inspecting phone timeline menus changed saved roadmap windows')

  // A new desktop visit must return to the ordinary timeline, independent of
  // the phone flow retained while the same mounted screen rotates.
  await pageA.setViewportSize(originalViewport)
  await pageA.goto(await lumaPath(pageA, 'roadmap'), {
    waitUntil: 'domcontentloaded',
  })
  await pageA
    .locator('.roadmap-view [data-win="menu"]')
    .waitFor({ state: 'visible', timeout: 30000 })
  if ((await landscape.count()) || (await agenda.count()))
    await fail('A fresh desktop Roadmap still renders the phone agenda or landscape layer')
  // Focus is the Board's control (deviation #241): no button here, while the
  // Board check above proved the same page still renders its own.
  if (await pageA.locator('[data-filter-focus]').count())
    await fail('The desktop Roadmap still renders a Focus button')
  const roadmapScroll = await pageA.locator('.roadmap-view').evaluate(async (view) => {
    const header = view.querySelector('[data-roadmap-header]')
    const body = view.querySelector('[data-scroll]')
    if (!header || !body) return null
    const settle = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await settle()
    const before = header.getBoundingClientRect()
    const bodyRect = body.getBoundingClientRect()
    const originalTop = body.scrollTop
    const contentTop = body.firstElementChild.getBoundingClientRect().top
    body.scrollTop = originalTop > 0 ? 0 : body.scrollHeight
    await settle()
    const after = header.getBoundingClientRect()
    const paintedUnderHeader = [before.left + 100, (before.left + before.right) / 2].some((x) =>
      [before.top + before.height / 2, before.bottom - 2].some((y) =>
        body.contains(document.elementFromPoint(x, y)),
      ),
    )
    const result = {
      independent: !body.contains(header),
      bodyTop: bodyRect.top,
      headerBottom: before.bottom,
      headerWidth: header.clientWidth,
      bodyWidth: body.clientWidth,
      headerShift: after.top - before.top,
      scrollDelta: body.scrollTop - originalTop,
      contentShift: body.firstElementChild.getBoundingClientRect().top - contentTop,
      paintedUnderHeader,
    }
    body.scrollTop = originalTop
    await settle()
    return result
  })
  if (
    !roadmapScroll?.independent ||
    Math.abs(roadmapScroll.bodyTop - roadmapScroll.headerBottom) > 2 ||
    Math.abs(roadmapScroll.headerWidth - roadmapScroll.bodyWidth) > 1 ||
    Math.abs(roadmapScroll.headerShift) > 1 ||
    Math.abs(roadmapScroll.scrollDelta) < 1 ||
    Math.abs(roadmapScroll.contentShift + roadmapScroll.scrollDelta) > 1 ||
    roadmapScroll.paintedUnderHeader
  )
    await fail(
      `Roadmap task scrolling overlaps or moves its header: ${JSON.stringify(roadmapScroll)}`,
    )
  log('A: Roadmap scrolls below its fixed, width-aligned task and week header')
  const roadmapEdges = await pageA.locator('.roadmap-view').evaluate(async (view) => {
    const { convex } = await import('/src/lib/convex.ts')
    const { roadmap_hide_backlog } = await convex.query('appearance:get', {})
    const errors = []
    const near = (a, b) => Math.abs(a - b) <= 1
    const cells = [...view.querySelectorAll('[data-roadmap-header] [data-wkcell]')]
    const weeks = new Map(
      cells.map((cell) => [Number(cell.dataset.wkcell), cell.getBoundingClientRect()]),
    )
    const p = window.PLANNER
    const ui = p.loadUI()
    const { w0, w1 } = p.resolveWin(p.sanitizeWin(ui.roadmapWin || ui.roadmapWinDefault))
    if (cells.length !== w1 - w0 + 1 || !cells.length)
      errors.push('Week count differs from the saved window')
    cells.forEach((cell, i) => {
      const rect = cell.getBoundingClientRect()
      if (
        Number(cell.dataset.wkcell) !== w0 + i ||
        !near(rect.width, cells[0].getBoundingClientRect().width)
      )
        errors.push(`Week ${cell.dataset.wkcell}: unequal width or wrong window position`)
      if (i && !near(rect.left, cells[i - 1].getBoundingClientRect().right))
        errors.push('Week cells are not contiguous')
    })
    const columns = [...view.querySelectorAll('.roadmap-edge-column, .rs-gutter')]
    if (view.querySelectorAll('[data-roadmap-header] .roadmap-edge-column').length !== 2)
      errors.push('The week header is missing its two edge columns')
    if (columns.some((column) => !near(column.getBoundingClientRect().width, 56)))
      errors.push('A timeline or Team edge column is not 56px wide')
    const teamCells = [...view.querySelectorAll('[data-load-box]')]
    for (const cell of teamCells) {
      const header = weeks.get(Number(cell.dataset.loadBox))
      const rect = cell.closest('.rs-week-cell').getBoundingClientRect()
      if (!header || !near(rect.left, header.left) || !near(rect.width, header.width))
        errors.push(`Team week ${cell.dataset.loadBox} is not aligned with the week header`)
    }
    const rows = [
      ...new Set([...view.querySelectorAll('.roadmap-row-edge')].map((edge) => edge.parentElement)),
    ]
    if (!rows.length) errors.push('No roadmap rows were found for edge validation')
    let checkedMarkers = 0
    for (const row of rows) {
      const label = row.querySelector('[data-roadmap-task-open]')
      // a row's task by its handle, held or only in the Roadmap's answer
      const task = label && p.anyTask(label.dataset.roadmapTaskOpen)
      if (label && !task)
        errors.push(`Rendered task ${label.dataset.roadmapTaskOpen} is missing from the planner`)
      const done = task && p.isDone(task)
      if (
        task &&
        ((roadmap_hide_backlog !== false && !p.isGroup(task) && task.status === 'backlog') ||
          (done && (task.start == null || task.end == null || task.end < w0 || task.start > w1)))
      )
        errors.push(`${task.title}: task status and planned period exclude it from this roadmap`)
      const expected = []
      if (task && task.start != null && task.end != null) {
        const finish =
          ui.roadmapProjection !== false && p.delayColor(task) ? p.delayOf(task)?.fin : null
        const end = done ? task.end : Math.max(task.end, p.TODAY_WEEK, finish ?? task.end)
        if (end < w0) expected.push(['before', 'outside', w0 - end - 1])
        else if (task.start > w1) expected.push(['after', 'outside', task.start - w1 - 1])
        else {
          if (task.start < w0) expected.push(['before', 'continuation', w0 - task.start])
          if (end > w1) expected.push(['after', 'continuation', end - w1])
        }
      }
      const actual = [...row.querySelectorAll('[data-roadmap-edge]')]
      checkedMarkers += actual.length
      if (actual.length !== expected.length)
        errors.push(`${task?.title || 'Project heading'} has the wrong number of edge markers`)
      for (const [side, kind, count] of expected) {
        const marker = actual.find((item) => item.dataset.edgeSide === side)
        const badge = marker?.querySelector('.roadmap-week-count')
        if (
          !badge ||
          marker.dataset.roadmapEdge !== task.id ||
          marker.dataset.edgeKind !== kind ||
          !new RegExp(`\\b${count} weeks?\\b`).test(marker.getAttribute('aria-label')) ||
          marker.textContent.trim() !== ''
        ) {
          errors.push(`${task.title}: expected ${side} ${kind} ${count}w`)
          continue
        }
        const { backgroundColor, backgroundImage } = getComputedStyle(badge)
        const filled =
          backgroundImage !== 'none' ||
          (backgroundColor !== 'rgba(0, 0, 0, 0)' && backgroundColor !== 'transparent')
        if (filled !== (kind === 'continuation' || count === 0))
          errors.push(`${task.title}: ${side} ${kind} ${count}w has the wrong fill`)
        const arrow = badge.getBoundingClientRect()
        const parts = row.querySelectorAll(
          '.roadmap-bar-past, .roadmap-bar-now, .roadmap-bar-run, .roadmap-bar-stripes',
        )
        if (kind === 'outside') {
          if (parts.length)
            errors.push(`${task.title}: detached ${side} arrow beside a visible bar`)
        } else if (
          ![...parts].some((part) => {
            const bar = part.getBoundingClientRect()
            const gap = side === 'before' ? bar.left - arrow.right : arrow.left - bar.right
            return Math.abs(gap) < 0.5 && near(arrow.top, bar.top) && near(arrow.bottom, bar.bottom)
          })
        )
          errors.push(`${task.title}: ${side} arrow does not meet the bar`)
      }
    }
    return {
      errors,
      weeks: cells.length,
      rows: rows.length,
      markers: checkedMarkers,
      teamCells: teamCells.length,
    }
  })
  if (roadmapEdges.errors.length) await fail(`Roadmap edge badges: ${JSON.stringify(roadmapEdges)}`)
  log(
    `A: Roadmap has equal weeks and 56px edges; checked ${roadmapEdges.rows} rows, ${roadmapEdges.markers} markers and ${roadmapEdges.teamCells} aligned Team cells`,
  )
  const roadmapDependencyPin = await pageA.locator('.roadmap-view').evaluate(async (view) => {
    const body = view.querySelector('[data-scroll]')
    const overlay = body?.querySelector(':scope > div > div > svg')
    if (!body || !overlay) return { error: 'Roadmap dependency overlay is missing' }
    const settle = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const originalTop = body.scrollTop
    const originalLeft = body.scrollLeft
    const originalPointerEvents = overlay.style.pointerEvents
    const lines = Array.from(overlay.querySelectorAll(':scope > g > path:first-of-type'))
    const signature = () =>
      Array.from(overlay.querySelectorAll(':scope > g > path')).map((path) =>
        path.getAttribute('d'),
      )
    const originalPaths = JSON.stringify(signature())
    const pointAtY = (path, y) => {
      let lo = 0
      let hi = path.getTotalLength()
      const increasing = path.getPointAtLength(hi).y >= path.getPointAtLength(0).y
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2
        if (path.getPointAtLength(mid).y < y === increasing) lo = mid
        else hi = mid
      }
      return path.getPointAtLength((lo + hi) / 2)
    }
    try {
      body.scrollLeft = 0
      body.scrollTop = 0
      await settle()
      const bodyRect = body.getBoundingClientRect()
      let crossing = null
      // A project's Roadmap heads each of its sub-projects with a track
      // heading; only My view nests them under their project (data-subtrack).
      // Both kinds pin by the same rule, so either kind of heading serves.
      for (const heading of body.querySelectorAll('[data-roadmap-heading-top]')) {
        const naturalTop = Number(heading.dataset.roadmapHeadingTop)
        const stickyTop = Number.parseFloat(getComputedStyle(heading).top)
        const dock = naturalTop - stickyTop
        const height = heading.getBoundingClientRect().height
        if (
          dock <= 1 ||
          dock + 4 > body.scrollHeight - body.clientHeight ||
          heading.parentElement.clientHeight < height + 4
        )
          continue
        const railRight = heading.firstElementChild.getBoundingClientRect().right
        for (const path of lines) {
          const box = path.getBBox()
          if (box.y >= naturalTop || box.y + box.height <= naturalTop + height) continue
          const point = pointAtY(path, naturalTop + height / 2)
          const screen = new DOMPoint(point.x, point.y).matrixTransform(overlay.getScreenCTM())
          if (screen.x <= railRight + 3 || screen.x >= bodyRect.right - 20) continue
          crossing = { heading, path, dock, stickyTop }
          break
        }
        if (crossing) break
      }
      if (!crossing) return { error: 'No scrollable sub-project header with a dependency crossing' }
      const { heading, path, dock, stickyTop } = crossing
      // Enable stroke hit-testing only while inspecting paint order. The real
      // overlay ignores pointer events; this never edits a task or its links.
      overlay.style.pointerEvents = 'stroke'
      const inspect = async (scrollTop) => {
        body.scrollTop = scrollTop
        await settle()
        const rect = heading.getBoundingClientRect()
        const matrix = overlay.getScreenCTM()
        const localY = new DOMPoint(0, rect.top + rect.height / 2).matrixTransform(
          matrix.inverse(),
        ).y
        const point = pointAtY(path, localY)
        const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix)
        const hit = document.elementFromPoint(screen.x, screen.y)
        return {
          pinned: heading.dataset.roadmapPinned,
          headingZ: Number(getComputedStyle(heading).zIndex),
          overlayZ: Number(getComputedStyle(overlay).zIndex),
          headingTop: rect.top - body.getBoundingClientRect().top,
          arrowOnTop: overlay.contains(hit),
          headingOnTop: heading.contains(hit),
          pathsPreserved: JSON.stringify(signature()) === originalPaths,
          lineVisible:
            getComputedStyle(path).visibility === 'visible' &&
            getComputedStyle(path).display !== 'none' &&
            Number(getComputedStyle(path).opacity) > 0,
        }
      }
      const beforeTop = Math.max(0, dock - 64)
      return {
        stickyTop,
        before: await inspect(beforeTop),
        boundary: await inspect(dock),
        after: await inspect(dock + 4),
        restored: await inspect(beforeTop),
      }
    } finally {
      overlay.style.pointerEvents = originalPointerEvents
      body.scrollLeft = originalLeft
      body.scrollTop = originalTop
      await settle()
    }
  })
  const ordinaryDependencyCrossing = (stage) =>
    stage?.pinned === 'false' && stage.headingZ < stage.overlayZ && stage.arrowOnTop
  const pinnedDependencyCrossing = (stage) =>
    stage?.pinned === 'true' &&
    stage.headingZ > stage.overlayZ &&
    stage.headingOnTop &&
    Math.abs(stage.headingTop - roadmapDependencyPin.stickyTop) <= 1
  if (
    roadmapDependencyPin.error ||
    !ordinaryDependencyCrossing(roadmapDependencyPin.before) ||
    !pinnedDependencyCrossing(roadmapDependencyPin.boundary) ||
    !pinnedDependencyCrossing(roadmapDependencyPin.after) ||
    !ordinaryDependencyCrossing(roadmapDependencyPin.restored) ||
    !['before', 'boundary', 'after', 'restored'].every(
      (stage) =>
        roadmapDependencyPin[stage]?.pathsPreserved && roadmapDependencyPin[stage]?.lineVisible,
    )
  )
    await fail(
      `Roadmap dependency crossings do not follow pinned headers: ${JSON.stringify(roadmapDependencyPin)}`,
    )
  log(
    'A: dependency lines cross ordinary sub-project headings and disappear only behind pinned ones',
  )
  await pageA.goto(myTasksURL, { waitUntil: 'domcontentloaded' })
  await pageA.locator('[data-all-nav]').waitFor({ timeout: 30000 })
  log(
    'A: phone Timeline & team rotates immediately, bounds menus, retains agenda and survives rotation',
  )
  log('A: phone navigation, native/UI Back, and unclipped task sections at 320/390px')

  // Settings owns its screen, including the project modal it launches. Keep
  // this leg read-only: arm a delete but never send the confirming click.
  await pageA.goto(`${BASE}/app/${demo.orgSlug}/settings/projects`, {
    waitUntil: 'domcontentloaded',
  })
  await pageA.waitForSelector('[data-screen-label="Settings"]', { timeout: 30000 })
  const settingsBack = pageA.locator('[data-settings-back]')
  if (((await settingsBack.textContent()) || '').trim() !== 'Back') {
    await fail(`Settings exit label is not exactly "Back": ${await settingsBack.textContent()}`)
  }
  await pageA.locator('[data-new-settings-project]').click()
  await projectName.waitFor({ state: 'visible', timeout: 10000 })
  if (!(await projectName.evaluate((el) => el === document.activeElement))) {
    await fail('Settings New project did not autofocus its name field')
  }
  await pageA.keyboard.press('Escape')
  await projectName.waitFor({ state: 'detached', timeout: 5000 })
  if ((await pageA.locator('[data-screen-label="Settings"]').count()) === 0) {
    await fail('Escape from Settings New project also dismissed Settings')
  }

  // The list is the sidebar's tree (deviation #251): a project row opens its
  // branch and lights up, and its "…" menu is the way to the project's page.
  // The rows and an opened project's sub-projects come from the server's
  // lists (projectSettings.projects and subProjects), so the leg waits for
  // them.
  const firstProject = pageA.locator('[data-settings-projects] [data-project-row]').first()
  await firstProject.waitFor({ timeout: 30000 })
  await firstProject.click()
  if (!(await firstProject.evaluate((el) => el.hasAttribute('data-on'))))
    await fail('Opening a project row on the Projects page did not light it')
  const subprojectRow = pageA.locator('[data-subproject-list] [data-subproject-row]').first()
  if (
    !(await subprojectRow.waitFor({ timeout: 15000 }).then(
      () => true,
      () => false,
    ))
  )
    await fail('Opening a project row on the Projects page revealed no sub-project rows')
  await firstProject.getByRole('button', { name: 'Project actions', exact: true }).click()
  await pageA.getByRole('button', { name: 'Project settings', exact: true }).click()
  await pageA.waitForSelector('[data-add-project-user]', { timeout: 10000 })
  const addProjectUser = (
    (await pageA.locator('[data-add-project-user]').textContent()) || ''
  ).trim()
  if (addProjectUser !== '+ Add') {
    await fail(`project Users action reads "${addProjectUser}", expected "+ Add"`)
  }
  const projectSettings = pageA.locator('.settings-content-scroll')
  if (!(await projectSettings.getByRole('textbox', { name: 'Name', exact: true }).isVisible()))
    await fail('Project settings Name field is missing')
  if ((await projectSettings.getByRole('button', { name: /project icon/i }).count()) !== 0)
    await fail('Project settings still has a project icon chooser beside Name')
  const subprojectsSection = projectSettings.getByText('Sub-projects', { exact: true })
  const projectAccessSection = projectSettings.getByText('Project access', { exact: true })
  const subprojectsBox = await subprojectsSection.boundingBox()
  const projectAccessBox = await projectAccessSection.boundingBox()
  if (!subprojectsBox || !projectAccessBox || subprojectsBox.y >= projectAccessBox.y)
    await fail('Project settings Sub-projects does not precede Project access')
  // each is the name on the border of its own outlined box (design-spec §3.2)
  for (const section of [subprojectsSection, projectAccessSection]) {
    const boxed = await section.evaluate((el) => {
      const box = el.closest('fieldset.settings-section')
      if (!box || el.tagName !== 'LEGEND') return false
      const style = getComputedStyle(box)
      return parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderLeftWidth) > 0
    })
    if (!boxed) await fail('Project settings Sub-projects and Project access are not named boxes')
  }
  // the section that opens the Archive or delete window replaced the Danger zone
  const removal = projectSettings.locator('fieldset.settings-section[data-project-removal]')
  if (
    (await removal.count()) !== 1 ||
    (await removal.locator('legend').textContent()) !== 'Archive or delete' ||
    (await removal.getByRole('button', { name: 'Archive or delete…' }).count()) !== 1
  )
    await fail('Project settings has no Archive or delete box')
  log(
    'A: project forms use Name without an icon chooser; Sub-projects, Project access and Archive or delete are named boxes',
  )

  // Settings › Projects ends with Archived projects, Archived tasks and
  // Deleted items. The last page never names how long an item stays there
  // (only the guide does).
  const projectPages = await pageA
    .locator('.settings-navigation [data-settings-item^="projects"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-settings-item')))
  if (
    projectPages.slice(-3).join(',') !==
    'projects-archived,projects-archived-tasks,projects-deleted'
  )
    await fail(
      `Settings › Projects does not end with Archived projects, Archived tasks and Deleted items: ${projectPages.join(', ')}`,
    )
  await pageA.locator('[data-settings-item="projects-deleted"]').click()
  const deletedPage = pageA.locator('[data-settings-page="projects-deleted"]')
  await deletedPage.locator('[data-deleted-items]').waitFor({ state: 'visible', timeout: 10000 })
  if (((await deletedPage.locator('h1').textContent()) || '').trim() !== 'Deleted items')
    await fail('the Deleted items page has no Deleted items heading')
  if ((await deletedPage.getByText('30 days').count()) !== 0)
    await fail('the Deleted items page names the 30 days an item stays')
  log(
    'A: Settings › Projects lists Archived tasks before Deleted items, whose page names no retention period',
  )

  await pageA.goto(`${BASE}/app/${demo.orgSlug}/settings/org-billing`, {
    waitUntil: 'domcontentloaded',
  })
  await pageA.locator('[data-billing-subscription]').waitFor({ timeout: 30000 })
  // the counters from the live details, and each name list's first batch
  // as the page reads it (billing.accountList)
  const billing = await pageA.evaluate(async () => {
    const { api } = await import('/convex/_generated/api.js')
    const { convex } = await import('/src/lib/convex.ts')
    const org_id = window.PLANNER.org.id
    const [details, billable, nonBillable] = await Promise.all([
      convex.query(api.billing.details, { org_id }),
      convex.query(api.billing.accountList, { org_id, kind: 'billable' }),
      convex.query(api.billing.accountList, { org_id, kind: 'non_billable' }),
    ])
    return { ...details, lists: { billable, non_billable: nonBillable } }
  })
  const billableText = (await pageA.locator('[data-seat-count]').textContent()).trim()
  if (
    billableText !==
    `${billing.billable_users} active user${billing.billable_users === 1 ? '' : 's'}`
  )
    await fail(`Billing shows an incorrect active-user count: ${billableText}`)
  if (
    /\bof\b.*seats|seats used|No seats left/i.test(
      await pageA.locator('[data-billing-users]').innerText(),
    )
  )
    await fail('Billing still describes a purchased-seat cap')
  if (
    (await pageA.locator('[data-billing-checkout]').count()) !== Number(billing.checkout_available)
  )
    await fail('Billing checkout availability differs from the backend entitlement')
  if ((await pageA.locator('[data-billing-portal]').count()) !== Number(billing.portal_available))
    await fail('Billing portal availability differs from the backend subscription')
  /* Opens one name list and checks that it shows the first batch the
     server answers for its kind, names only, and then its end line or Load
     more. */
  const checkNames = async (summary, kind, mark) => {
    const first = billing.lists[kind]
    if (first.state !== 'ready') await fail(`Billing's ${kind} list answered ${first.state}`)
    await pageA.getByText(summary, { exact: true }).click()
    const list = pageA.locator(`[data-billing-names-list="${kind}"]`)
    // the list mounts as it opens, so wait for it to be there and loaded
    await pageA
      .waitForFunction(
        (k) => {
          const end = document
            .querySelector(`[data-billing-names-list="${k}"]`)
            ?.getAttribute('data-billing-names-end')
          return end !== undefined && end !== 'loading'
        },
        kind,
        { timeout: 15000 },
      )
      .catch(() => fail(`Billing's ${kind} list did not load its first batch`))
    const shown = await list
      .locator(`[${mark}]`)
      .evaluateAll(
        (rows, m) => rows.map((row) => [row.getAttribute(m), row.textContent.trim()]),
        mark,
      )
    const expected = first.rows.map((row) => [row.profile_id, row.name])
    if (JSON.stringify(shown) !== JSON.stringify(expected))
      await fail(`Billing's ${kind} list does not show the server's first batch by name only`)
    const end = await list.getAttribute('data-billing-names-end')
    if (end !== (first.next === null ? 'end' : 'more'))
      await fail(`Billing's ${kind} list ends with ${end} after its first batch`)
  }
  await checkNames('Who counts toward your bill', 'billable', 'data-billable-account')
  if (
    (await pageA.locator('[data-billing-inactive-count]').innerText()).trim() !==
    `${billing.inactive_users} inactive user${billing.inactive_users === 1 ? '' : 's'}`
  )
    await fail('Billing must always show the correct inactive-user counter, including zero')
  const ownBillingCount = pageA.locator('[data-billing-own-count]')
  if ((await ownBillingCount.count()) !== Number(billing.invited_users_with_own_billing > 0))
    await fail('Billing own-billing invitee counter must appear only above zero')
  if (
    billing.invited_users_with_own_billing > 0 &&
    (await ownBillingCount.innerText()).trim() !== String(billing.invited_users_with_own_billing)
  )
    await fail('Billing own-billing invitee counter is incorrect')
  await checkNames(
    'Who does not count toward your bill',
    'non_billable',
    'data-non-billable-account',
  )
  if (billing.plan) {
    await pageA.locator('[data-billing-usage]').waitFor({ timeout: 15000 })
    await pageA.getByRole('button', { name: 'Refresh', exact: true }).click()
    await pageA.getByRole('button', { name: 'Refresh', exact: true }).waitFor({ timeout: 15000 })
  }
  if (await pageA.getByRole('alert').count()) await fail('Billing rendered a load or usage error')
  await pageA.screenshot({ path: `${SHOTS}/billing.png` })
  log(
    'A: Billing shows user counters, names-only billing lists and provider availability without a seat cap',
  )

  await pageA.goto(`${BASE}/app/~/settings/org-users`, { waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('[data-org-users][data-users-state="ok"]', { timeout: 30000 })
  const newPersonName = pageA.getByRole('textbox', { name: 'New person name', exact: true })
  const newPersonEmail = pageA.locator('[data-add-email]')
  await newPersonName.fill(`Billing smoke ${STAMP}`)
  await newPersonEmail.fill(`billing-smoke-${STAMP}@example.test`)
  if (!(await pageA.locator('[data-add-user]').isEnabled()))
    await fail('Northstar still blocks a valid Add user form because no seats remain')
  await pageA.locator('[data-add-user]').hover()
  if (await pageA.getByText('No seats left — see Billing', { exact: true }).count())
    await fail('Northstar Add user still shows the obsolete no-seats message')
  await newPersonName.fill('')
  await newPersonEmail.fill('')
  log(
    'A: a valid Northstar user invitation can be added without buying seats first (not submitted)',
  )
  // Northstar has no permanent agent credential. Mint only this run's key;
  // its secret stays in the browser and cleanup revokes/deletes the row.
  // the store holds nobody but the signed-in person, so Atlas is found
  // through API access's person filter, an admin's read whose rows tell an
  // agent from a person
  const atlasId = await pageA.evaluate(async (name) => {
    const P = window.PLANNER
    const found = await P.apiAccessPeople('Atlas', null)
    const atlas =
      found?.state === 'ready'
        ? found.rows.find((row) => row.name === 'Atlas' && row.agent)
        : undefined
    if (!atlas) throw new Error('Northstar has no Atlas profile')
    const key = await window.PLANNER.createAgentKey(atlas.id, name)
    return key ? atlas.id : null
  }, AGENT_KEY_NAME)
  if (!atlasId) await fail('could not create the temporary Atlas key')
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('[data-org-users][data-users-state="ok"]', { timeout: 30000 })
  // Atlas's own line, which the page reads once (tokens.agentKeys); in name
  // order another agent, such as one a staging run left, can come first,
  // and a later page can hold Atlas, so search for it first
  const agentKeyline = pageA.locator(`[data-agent-keyline="${atlasId}"]`)
  if (!(await agentKeyline.count())) {
    await pageA.locator('[data-users-search]').fill('Atlas')
    await pageA.waitForFunction(
      (id) =>
        !!document.querySelector(`[data-agent-keyline="${id}"]`) &&
        document.querySelector('[data-org-users]')?.getAttribute('data-users-state') === 'ok',
      atlasId,
      { timeout: 30000 },
    )
  }
  await agentKeyline.waitFor({ state: 'visible', timeout: 30000 })
  await pageA.waitForFunction(
    (id) =>
      /^qva_[0-9a-f]{3}\.\.\.[0-9a-f]{5}(?:\s|,|$)/.test(
        document.querySelector(`[data-agent-keyline="${id}"]`)?.textContent?.trim() || '',
      ),
    atlasId,
    { timeout: 30000 },
  )
  const fingerprint = ((await agentKeyline.textContent()) || '').trim()
  if (!/^qva_[0-9a-f]{3}\.\.\.[0-9a-f]{5}(?:\s|,|$)/.test(fingerprint)) {
    await fail(`agent row has no first/last key fingerprint: "${fingerprint}"`)
  }
  // the alignment below compares people's rows with agents', so the first
  // page shows again after a search
  if (await pageA.locator('[data-users-search]').inputValue()) {
    await pageA.locator('[data-users-search]').fill('')
    await pageA.waitForFunction(
      () => document.querySelectorAll('[data-org-users] [data-user-email]').length > 0,
      undefined,
      { timeout: 30000 },
    )
  }
  const identityAlignment = await pageA.locator('[data-user-row]').evaluateAll((rows) =>
    rows.flatMap((row) => {
      const name = row.querySelector('[data-user-name]')
      const detail = row.querySelector('[data-user-email], [data-agent-keyline]')
      if (!name || !detail) return []
      const textLeft = (element) => {
        const style = getComputedStyle(element)
        return (
          element.getBoundingClientRect().left +
          Number.parseFloat(style.borderLeftWidth || '0') +
          Number.parseFloat(style.paddingLeft || '0')
        )
      }
      return [
        {
          kind: detail.hasAttribute('data-agent-keyline') ? 'agent key' : 'email',
          delta: Math.abs(textLeft(name) - textLeft(detail)),
        },
      ]
    }),
  )
  if (!identityAlignment.some(({ kind }) => kind === 'email')) {
    await fail('Settings Users alignment check found no person email row')
  }
  if (!identityAlignment.some(({ kind }) => kind === 'agent key')) {
    await fail('Settings Users alignment check found no agent key row')
  }
  for (const { kind, delta } of identityAlignment) {
    if (delta > 0.5) {
      await fail(`Settings Users ${kind} starts ${delta.toFixed(1)}px away from the user name`)
    }
  }

  await pageA.goto(`${BASE}/app/${demo.orgSlug}/settings/org-labels`, {
    waitUntil: 'domcontentloaded',
  })
  // a label's delete asks in a window, whose Delete is painted as a
  // delete that cannot be undone; Cancel leaves the label as it was
  const labelDelete = pageA.locator('[data-delete-label]').first()
  await labelDelete.waitFor({ state: 'visible', timeout: 30000 })
  await labelDelete.click()
  const labelWindow = pageA.locator('[data-modal-shell]')
  const windowButton = (name) =>
    labelWindow.locator('button').filter({ hasText: new RegExp(`^${name}$`) })
  await windowButton('Delete').waitFor({ state: 'visible', timeout: 10000 })
  const settledBackground = (el) =>
    Promise.all(el.getAnimations().map((animation) => animation.finished)).then(
      () => getComputedStyle(el).backgroundColor,
    )
  if (
    (await windowButton('Delete').evaluate(settledBackground)) ===
    (await windowButton('Cancel').evaluate(settledBackground))
  ) {
    await fail('the label delete window lost its danger-color Delete')
  }
  if (!((await labelWindow.textContent()) || '').includes('including archived tasks')) {
    await fail('the label delete window does not say it reaches archived tasks')
  }
  await windowButton('Cancel').click()
  await labelWindow.waitFor({ state: 'detached', timeout: 10000 })
  log(
    'A: Settings labels, project creation, aligned identities, + Add, key fingerprint and the label delete window verified',
  )

  await pageA.goto(await lumaPath(pageA), { waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('[data-card]', { timeout: 30000 })
  await boardMounted(pageA)
  await pageA.locator('aside').getByText('Luma Sensor', { exact: true }).click()
  // The scope heading is semantic only; the sidebar supplies visible context.
  await pageA
    .getByRole('heading', { name: 'Luma Sensor', exact: true })
    .waitFor({ state: 'attached' })
  log('A: on the Luma Sensor board')

  // ---- 2. context B signs in as Leo, who leads Luma Sensor, and opens its
  // Board, where A's new task arrives
  await signInDemo(pageB, demo, 'leo')
  savedUI.leo = await savedPreferences(pageB)
  await pageB.goto(await lumaPath(pageA), { waitUntil: 'domcontentloaded' })
  await pageB.waitForSelector('[data-card]', { timeout: 30000 })
  log('B: Leo signed in, and the Luma Sensor board renders')

  // ---- 3. create through the real UI in A. Luma Sensor holds several
  // sub-projects, so its status columns have no +; its sub-project
  // Electronics' own Board has one in every layout, and the task created
  // there shows on Luma Sensor's Board, where B waits for it.
  if (await pageA.locator('[data-status-add]').count())
    await fail("Luma Sensor's Board offers a status column + over several sub-projects")
  await pageA.locator('aside').getByText('Electronics', { exact: true }).click()
  const createButton = pageA.locator('[data-status-add="todo"]')
  await createButton.waitFor({ timeout: 30000 })
  const expectedStatus = 'todo'
  await createButton.click()
  const newTask = pageA.getByRole('dialog', { name: 'New task', exact: true })
  const taskTitle = newTask.getByRole('textbox', { name: 'Title', exact: true })
  await taskTitle.waitFor({ timeout: 10000 })
  // the window names Electronics under Luma Sensor and offers no other
  const subProj = await newTask
    .locator('[data-new-issue-subproject]')
    .getAttribute('data-new-issue-subproject')
  const place = (await newTask.locator('[data-new-issue-place]').textContent()) ?? ''
  if (place !== 'Luma Sensor, Electronics') await fail(`New task names its place as "${place}"`)
  if (
    (await newTask.locator('[data-target-picker], select').count()) ||
    (await newTask.getByRole('textbox', { name: 'Find a sub-project', exact: true }).count())
  )
    await fail('New task still offers a choice of sub-project')
  if (!(await taskTitle.evaluate((element) => element === document.activeElement))) {
    await fail('New task did not focus Title')
  }
  const submitTask = newTask.getByRole('button', { name: 'Create', exact: true })
  await taskTitle.fill('   ')
  if (!(await submitTask.isDisabled())) await fail('New task accepts a whitespace-only title')
  await taskTitle.fill(TITLE)
  // Create turns on once the project cache answers the sub-project writable
  await newTask.getByRole('button', { name: 'Create', exact: true, disabled: false }).waitFor()
  await submitTask.click()
  await newTask.waitFor({ state: 'detached' })
  await pageA.waitForSelector('[data-issue-key]', { timeout: 10000 })
  // Radix restores focus after the create dialog unmounts; wait for the
  // handoff to land in the task window instead of the covered Board button.
  await pageA.waitForFunction(() =>
    document.querySelector('[data-task-scrim]')?.contains(document.activeElement),
  )
  log(
    "A: a sub-project's status column + opened New task on that sub-project, which created and focused the task window",
  )

  await pageA.waitForSelector('text=/Created QN-\\d+/', { timeout: 10000 })
  const toastText = await pageA.locator('text=/Created QN-\\d+/').first().textContent()
  const key = (toastText.match(/QN-\d+/) || [])[0]
  if (!key) await fail(`create toast carried no QN key: ${toastText}`)
  log(`A: create toast, ${toastText.trim().slice(0, 60)} (key ${key})`)

  await pageA.waitForSelector(`text=${TITLE}`, { timeout: 10000 })
  const revertedA = await pageA.locator('text=reverted').count()
  if (revertedA) await fail('a "Change reverted" toast fired during the create')
  await noDisabledCopy(pageA, 'A after create')
  await pageA.screenshot({ path: `${SHOTS}/smoke-board.png` })
  log('A: created task window, screenshot smoke-board.png')

  // ---- 4. realtime leg: B sees the issue arrive WITHOUT reload
  await pageB.waitForSelector(`text=${TITLE}`, { timeout: 15000 })
  log('B: issue arrived without reload')

  // ---- 5. Create already opened the editor; its header and URL name the key
  await pageA.waitForSelector('[data-issue-key]', { timeout: 10000 })
  const shownKey = ((await pageA.locator('[data-issue-key]').first().textContent()) || '').trim()
  if (shownKey !== key) await fail(`detail shows ${shownKey}, toast said ${key}`)
  if (!pageA.url().toLowerCase().includes(`/tasks/${key.toLowerCase()}`)) {
    await fail(`task URL does not carry the key: ${pageA.url()}`)
  }
  log(`A: detail header shows ${shownKey}`)

  // ---- 6. persistence leg: reload lands on the same key
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('[data-issue-key]', { timeout: 30000 })
  const keyAfter = ((await pageA.locator('[data-issue-key]').first().textContent()) || '').trim()
  if (keyAfter !== key) await fail(`after reload the detail shows ${keyAfter}, expected ${key}`)
  log(`A: reload persisted ${key}`)

  const reporter = pageA.locator('[data-task-reporter]')
  await reporter.waitFor()
  if (
    (await pageA.getByText('Created by', { exact: true }).count()) ||
    (await pageA.getByRole('button', { name: 'Reporter', exact: true }).count()) ||
    (await pageA.getByRole('combobox', { name: 'Reporter', exact: true }).count()) ||
    (await reporter.locator('button, input, select, [role="combobox"]').count())
  ) {
    await fail('Task details show Created by or offer a Reporter editor')
  }
  // the stored task as the task window reads it (taskWindow.task), and its
  // creator among the signed-in person's own profiles, which the root part
  // sends (workspace.root)
  const saved = await windowRead(pageA, key)
  if (saved?.state !== 'ok' || saved.task.title !== TITLE)
    await fail(`The task window's read of ${key} answered ${saved?.state ?? 'nothing'}`)
  const savedTask = saved.task
  const savedReporter = await pageA.evaluate(async (task) => {
    const { convex } = await import('/src/lib/convex.ts')
    const root = await convex.query('workspace:root', {})
    const actor = root?.profiles?.find((row) => row.id === task.created_by)
    return {
      reporter: task.reporter_id,
      actor: actor?.id,
      name: actor?.name,
      project: task.project_id,
      status: task.status,
      priority: task.priority,
      assignee: task.assignee_id ?? null,
      reviewer: task.reviewer_id ?? null,
      remaining: task.remaining_hours ?? null,
      parent: task.parent_id ?? null,
      start: task.start_week ?? null,
      end: task.end_week ?? null,
      due: task.due_date ?? null,
      description: task.description,
    }
  }, savedTask)
  if (
    savedReporter.project !== subProj ||
    savedReporter.status !== expectedStatus ||
    savedReporter.priority !== 'low' ||
    savedReporter.assignee !== null ||
    savedReporter.reviewer !== null ||
    savedReporter.remaining !== null ||
    savedReporter.parent !== null ||
    savedReporter.start !== null ||
    savedReporter.end !== null ||
    savedReporter.due !== null ||
    savedReporter.description
  ) {
    await fail(
      'Created task did not persist the chosen destination, column status and empty defaults',
    )
  }
  log('A: new task destination, column status and defaults persisted')
  const currentProfile = await pageA.evaluate(() => window.PLANNER.CURRENT_USER)
  if (
    savedReporter.reporter !== currentProfile ||
    savedReporter.actor !== currentProfile ||
    !savedReporter.name ||
    (await reporter.getByText(savedReporter.name, { exact: true }).count()) !== 1
  ) {
    await fail('Reporter does not display the signed-in user saved at task creation')
  }
  log('A: Reporter is the saved signed-in user, read-only, with no Created by field')

  // Reviewer leg, on the temporary task only: the row follows Assignee, and
  // moving the task into Review hands it to the reviewer with the project's
  // review time. The signed-in user reviews it, so nobody else is messaged.
  const taskWindow = pageA.locator('[data-task-scrim]')
  const picker = (name) => taskWindow.getByRole('combobox', { name, exact: true })
  // Assignee and Reviewer open the shared owner list in a popover, which
  // reads its people from the server and searches them there. Their names
  // hold the holder too, so they are found by their field, among the field
  // selects, as an owner portrait carries data-owner-field too.
  const ownerField = (name) =>
    taskWindow.locator(`[data-fieldselect][data-owner-field="${name.toLowerCase()}"]`)
  const pickOwner = async (name, label) => {
    await ownerField(name).click()
    const list = pageA.locator(`[data-owner-list="${name.toLowerCase()}"]`)
    await list.locator('[data-owner-search]').fill(label)
    await list
      .locator('[data-owner-choice], [data-owner-holder]')
      .filter({ hasText: label })
      .first()
      .click()
    await list.waitFor({ state: 'detached', timeout: 5000 })
  }
  // A menu row's accessible name repeats its glyph's label, so pick by the
  // row's visible text instead.
  const pickFieldOption = async (name, label) => {
    await picker(name).click()
    const menu = pageA.locator('[data-fieldselect-menu]')
    await menu
      .getByRole('option')
      .filter({ has: pageA.getByText(label, { exact: true }) })
      .click()
    await menu.waitFor({ state: 'detached', timeout: 5000 })
  }
  if (
    (await ownerField('Assignee').count()) !== 1 ||
    (await ownerField('Reviewer').count()) !== 1
  ) {
    await fail('Task details do not show one Assignee and one Reviewer picker')
  }
  const reviewerFollowsAssignee = await pageA.evaluate(() => {
    const field = (name) =>
      document
        .querySelector(
          `[data-task-scrim] [data-fieldselect][data-owner-field="${name.toLowerCase()}"]`,
        )
        ?.closest('.task-field')
    const assignee = field('Assignee')
    return !!assignee && assignee.nextElementSibling === field('Reviewer')
  })
  if (!reviewerFollowsAssignee) await fail('The Reviewer row does not directly follow Assignee')
  log('A: Reviewer picker sits directly under Assignee')
  await pickOwner('Reviewer', savedReporter.name)
  log(`A: picked ${savedReporter.name} as reviewer`)
  await pickFieldOption('Status', 'In Review')
  log('A: moved the task to In Review')
  // the stored task as the task window reads it (taskWindow.task)
  const inReview = (answer) =>
    answer?.state === 'ok' &&
    answer.task.reviewer_id === currentProfile &&
    answer.task.status === 'review'
  const reviewedAnswer = await windowRead(pageA, key, inReview)
  const reviewed = inReview(reviewedAnswer)
    ? await pageA.evaluate(async (task) => {
        const { convex } = await import('/src/lib/convex.ts')
        // the sub-project's resolved Review time (projectNav.byIds), its
        // own, else its parent's, else the default
        const { rows } = await convex.query('projectNav:byIds', { ids: [task.project_id] })
        const sub = rows.find((row) => row.id === task.project_id)
        return {
          remaining: task.remaining_hours ?? null,
          stamped: !!task.remaining_set_at,
          expected: sub?.review_hours ?? null,
        }
      }, reviewedAnswer.task)
    : null
  if (!reviewed) await fail('The saved task never carried the chosen reviewer and In Review')
  log(`A: saved task is In Review with ${savedReporter.name} as reviewer`)
  if (reviewed.remaining !== reviewed.expected || !reviewed.stamped) {
    await fail(
      `Entering Review saved ${reviewed.remaining} h (stamped: ${reviewed.stamped}), expected the review time ${reviewed.expected} h`,
    )
  }
  const shownRemaining = await pageA.locator('[data-remaining-input]').inputValue()
  if (Number(shownRemaining) !== reviewed.expected || shownRemaining === '') {
    await fail(`Remaining shows "${shownRemaining}", expected ${reviewed.expected}`)
  }
  log(`A: entering Review set Remaining to the review time, ${reviewed.expected} h, with a stamp`)

  // A nested Select owns the first Escape. Radix portals its list outside the
  // task window, so this guards against one keypress dismissing both layers.
  const taskUrl = pageA.url()
  await pageA.locator('[data-fieldselect]').first().click()
  await pageA.waitForSelector('[data-fieldselect-menu]', { timeout: 5000 })
  await pageA.keyboard.press('Escape')
  await pageA.waitForSelector('[data-fieldselect-menu]', { state: 'detached', timeout: 5000 })
  if (pageA.url() !== taskUrl || (await pageA.locator('[data-issue-key]').count()) === 0) {
    await fail('Escape from a task field select also dismissed the task window')
  }
  log('A: nested Escape closed the field select and kept the task window open')

  // ---- 7a. upload through the REAL Attachments drawer input (the hidden
  // input[type=file][multiple] behind "browse" — IssueDetail AttachmentsSection)
  const uploadingSeen = pageA
    .waitForSelector('text=/Uploading .*…/', { timeout: 8000 })
    .then(() => true)
    .catch(() => false)
  await pageA.setInputFiles('input[type="file"][multiple]', {
    name: PNG_NAME,
    mimeType: 'image/png',
    buffer: PNG,
  })
  const sawUploading = await uploadingSeen
  await pageA.waitForSelector(`button[data-attachment-open="${PNG_NAME}"]`, { timeout: 20000 })
  log(
    `A: attachment row for ${PNG_NAME} rendered (transient "Uploading…" ${sawUploading ? 'seen' : 'too fast to catch'})`,
  )

  // the stored row, from the window's attachments read
  // (taskWindow.attachments): exact server-recorded size must equal the
  // bytes we sent
  const att = await pageA.evaluate(async (uuid) => {
    const { convex } = await import('/src/lib/convex.ts')
    const deadline = Date.now() + 15000
    for (;;) {
      const answer = await convex.query('taskWindow:attachments', {
        org_id: window.PLANNER.org.id,
        issue_id: uuid,
      })
      const a = answer?.state === 'ok' ? answer.rows[0] : undefined
      if (a) return { id: a.id, name: a.name, size: Number(a.size_bytes), mime: a.mime ?? null }
      if (Date.now() > deadline) return null
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }, savedTask.id)
  if (!att) await fail("no attachment row in the window's attachments read after upload")
  if (att.name !== PNG_NAME) await fail(`attachment name ${att.name}, expected ${PNG_NAME}`)
  if (att.size !== PNG.length)
    await fail(`server size_bytes ${att.size}, uploaded ${PNG.length} (byte identity broken)`)
  log(`A: stored row ${att.id}, name+size exact (${att.size} bytes, mime ${att.mime})`)
  await pageA.screenshot({ path: `${SHOTS}/smoke-attachment.png` })

  // ---- 7b. serve: minted /files/ URL answers 200 with the EXACT bytes
  // (cross-origin fetch from the app origin — this is also the CORS proof)
  const served = await pageA.evaluate(async (attId) => {
    const u = await window.PLANNER.attachmentUrl(attId)
    if (!u) return { err: 'attachmentUrl returned null' }
    const r = await fetch(u)
    const buf = await r.arrayBuffer()
    return {
      u,
      status: r.status,
      len: buf.byteLength,
      ct: r.headers.get('content-type'),
      cc: r.headers.get('cache-control'),
      bytes: Array.from(new Uint8Array(buf)),
    }
  }, att.id)
  if (served.err) await fail(served.err)
  if (!/\/files\//.test(served.u))
    await fail(`minted URL is not a /files/ gateway URL: ${served.u}`)
  if (served.status !== 200) await fail(`gateway answered ${served.status} for a fresh mint`)
  if (served.len !== PNG.length) await fail(`served ${served.len} bytes, uploaded ${PNG.length}`)
  if (served.ct !== 'image/png') await fail(`served content-type ${served.ct}`)
  if (Buffer.compare(Buffer.from(served.bytes), PNG) !== 0)
    await fail('served bytes are not the PNG we sent')
  log(`A: /files/ serve, 200, ${served.len} bytes exact, image/png, cache-control "${served.cc}"`)
  log(`   url ${served.u.slice(0, 110)}…`)

  // The organization export, prepared on the server's job, saved into a
  // chosen file and recorded, holds the task and its attachment record as
  // data, with no file contents and no personal data. A file of the
  // origin private file system stands in for the save picker, which a
  // headless browser cannot press, so the app's real createWritable,
  // pipeTo and close run; the stand-in answers only under its session
  // flag, which the step clears after.
  const PICKER_FLAG = 'smoke-export-picker'
  const EXPORT_FILE = 'smoke-org-export.zip'
  await ctxA.addInitScript(
    ([flag, name]) => {
      try {
        if (sessionStorage.getItem(flag) !== '1') return
      } catch {
        return
      }
      window.showSaveFilePicker = async () =>
        (await navigator.storage.getDirectory()).getFileHandle(name, { create: true })
    },
    [PICKER_FLAG, EXPORT_FILE],
  )
  await pageA.evaluate((flag) => sessionStorage.setItem(flag, '1'), PICKER_FLAG)
  try {
    await pageA.goto(`${BASE}/app/${demo.orgSlug}/settings/org-general`, {
      waitUntil: 'domcontentloaded',
    })
    const section = pageA.locator('[data-org-export][data-export-state]')
    await section.waitFor({ timeout: 60000 })
    await pageA.waitForFunction(
      () =>
        document.querySelector('[data-org-export]')?.getAttribute('data-export-state') !==
        'unknown',
      undefined,
      { timeout: 60000 },
    )
    if ((await section.getAttribute('data-export-delivery')) !== 'file')
      await fail('The export panel does not save into a chosen file in Chromium')
    await pageA.locator('[data-export-start]').click()
    // a failed save shows in the section, and a refused press toasts its
    // sentence as an error
    const exportAlert = pageA.locator('[data-org-export] [role="alert"]')
    const exportToast = pageA.locator('.planner-toast-host > [data-toast-tone="error"]').first()
    const outcome = await Promise.race([
      pageA
        .locator('[data-export-recorded]')
        .first()
        .waitFor({ timeout: 180000 })
        .then(() => 'saved'),
      exportAlert.waitFor({ state: 'visible', timeout: 180000 }).then(() => 'failed'),
      exportToast.waitFor({ state: 'visible', timeout: 180000 }).then(() => 'refused'),
    ])
    if (outcome === 'failed')
      await fail(`Organization export failed: ${(await exportAlert.textContent())?.trim()}`)
    if (outcome === 'refused')
      await fail(`Organization export failed: ${(await exportToast.textContent())?.trim()}`)
    if (
      (await pageA
        .locator('[data-export-recorded]')
        .first()
        .getAttribute('data-export-recorded')) !== 'true'
    )
      await fail('The saved export was not recorded')
    const bytes = Number(
      await pageA.locator('[data-export-bytes]').first().getAttribute('data-export-bytes'),
    )
    const saved = await pageA.evaluate(async (name) => {
      const file = await (
        await (await navigator.storage.getDirectory()).getFileHandle(name)
      ).getFile()
      const data = new Uint8Array(await file.arrayBuffer())
      let text = ''
      for (let i = 0; i < data.length; i += 0x8000)
        text += String.fromCharCode(...data.subarray(i, i + 0x8000))
      return btoa(text)
    }, EXPORT_FILE)
    const archive = Buffer.from(saved, 'base64')
    if (archive.length !== bytes)
      await fail(`The saved export holds ${archive.length} bytes, the archive ${bytes}`)
    const zip = unzipSync(archive)
    const names = Object.keys(zip)
    const rows = (folder) =>
      names
        .filter((name) => name.startsWith(`${folder}/`) && name.endsWith('.json'))
        .flatMap((name) => JSON.parse(strFromU8(zip[name])))
    const manifest = JSON.parse(strFromU8(zip['manifest.json']))
    const exportedTask = rows('data/tasks').find((task) => task.title === TITLE)
    const exportedAttachment = rows('data/task_attachments').find(
      (attachment) => attachment.id === att.id,
    )
    if (
      manifest.format !== 'qivo-organization-export' ||
      manifest.version !== 4 ||
      manifest.organization.slug !== demo.orgSlug ||
      !exportedTask ||
      exportedAttachment?.task_id !== exportedTask.id
    )
      await fail('Organization export did not hold its task and attachment record')
    if (names.some((name) => name.startsWith('files/')))
      await fail('Organization export held file contents')
    if (rows('data/profiles').some((profile) => 'auth_user_id' in profile))
      await fail('Organization export exposed account identity references')
    if (names.some((name) => /^data\/(messages|user_prefs|mcp_tokens)\//.test(name)))
      await fail('Organization export included private account data')
    await pageA.screenshot({ path: `${SHOTS}/smoke-export.png` })
    log(
      `A: organization export prepared on the server, saved (${bytes} bytes) and recorded; task and attachment record as data, no file contents, personal data excluded`,
    )
  } finally {
    await pageA
      .evaluate(
        async ([flag, name]) => {
          sessionStorage.removeItem(flag)
          try {
            await (await navigator.storage.getDirectory()).removeEntry(name)
          } catch {
            // nothing was saved
          }
        },
        [PICKER_FLAG, EXPORT_FILE],
      )
      .catch(() => {})
  }

  // ---- 8. cleanup: A deletes the smoke issue from its task window, opened
  // by its address, which moves it with its attachment to Deleted items
  // (the final cleanup deletes it for good by its uuid); B watches it leave
  // WITHOUT reload, so B's removal doubles as the ordering proof
  smokeTaskId = savedTask.id
  await pageA.goto(taskUrl, { waitUntil: 'domcontentloaded' })
  await pageA
    .locator('[data-task-scrim] [data-issue-key]')
    .filter({ hasText: key })
    .waitFor({ timeout: 30000 })
  if (!(await deleteShown(pageA, smokeTaskId))) await fail(`The task window did not delete ${key}`)
  await pageB.waitForFunction((t) => !document.body.innerText.includes(t), TITLE, {
    timeout: 15000,
  })
  log(`A deleted ${key}; B saw it leave without reload`)

  await pageB.goto(`${BASE}/app/${demo.orgSlug}/settings/org-general`, {
    waitUntil: 'domcontentloaded',
  })
  await pageB.locator('[data-settings-page]').waitFor({ state: 'visible', timeout: 30000 })
  if (await pageB.locator('[data-org-export]').count())
    await fail('A non-admin can see the organization export section')

  // ---- 8b. Team sync, on temporaries only. Every change made from a row
  // stamps the page owner's last sync (a sync_stamps row), and no client
  // write can put an older stamp back, so the stamp lands on a temporary
  // AGENT that the leg removes, with its stamp, afterwards: a real person's
  // stamp never moves. The agent joins every Northstar team (each meta
  // project grants its own team Edit) so it can hold an In Progress task,
  // which sits On it on the agents step. The first smoke task is gone, so
  // this one reuses TITLE; after a failure the finally cleanup deletes it
  // with the other temporaries and removes the agent by its run-unique name.
  const syncAgentId = randomUUID()
  const stampsBefore = await pageA.evaluate(
    async ({ id, agent, name, title, project }) => {
      const P = window.PLANNER
      const { convex } = await import('/src/lib/convex.ts')
      // the store holds only the signed-in person's own teams, so the home
      // organization's teams come from Team sync's scope menu's read
      // (teams.picker), batch by batch
      const teams = []
      for (let cursor = null, batches = 0; ; batches++) {
        const batch = await P.teamChoices({ org: P.org.id, search: '', cursor })
        if (batch?.state !== 'ready')
          throw new Error(`The team picker answered ${batch?.state ?? 'nothing'}`)
        teams.push(...batch.rows.map((row) => row.id))
        if (batch.next === null) break
        if (batches >= 40) throw new Error('The team picker did not end within 40 batches')
        cursor = batch.next
      }
      await convex.mutation('profiles:create', {
        org_id: P.org.id,
        id: agent,
        name,
        email: null,
        org_role: 'user',
        kind: 'agent',
        color: '#475569',
        teams,
      })
      await convex.mutation('issues:create', {
        org_id: P.org.id,
        id,
        project_id: project,
        title,
        status: 'progress',
        priority: 'low',
        assignee_id: agent,
      })
      // every walker's stamp, from the agenda Team sync reads for All
      // projects (teamSync.agenda), as the store holds nobody else
      const { syncRequest } = await import('/src/views/teamSync/syncArgs.ts')
      const agenda = await convex.query('teamSync:agenda', JSON.parse(syncRequest('all').key))
      if (agenda?.state !== 'ok')
        throw new Error(`The agenda answered ${agenda?.state ?? 'nothing'}`)
      return Object.fromEntries(
        agenda.people.map((p) => [p.id, `${p.stamp?.at ?? ''}|${p.stamp?.since ?? ''}`]),
      )
    },
    { id: syncTaskId, agent: syncAgentId, name: SYNC_AGENT, title: TITLE, project: subProj },
  )
  // The bare address opens the scope the user last picked on the team
  // opening, naming it in place, or asks to choose one when none is saved,
  // never All projects by default, with the sidebar row lit either way. A
  // saved scope that names a team or project gone since, as after another
  // drive's cleanup on the same backend, asks to select a project.
  await pageA.goto(`${BASE}/app/${demo.orgSlug}/sync`, { waitUntil: 'domcontentloaded' })
  await pageA
    .locator(
      '[data-sync-page]:is([data-sync-state="ok"], [data-sync-state="choose"], [data-sync-state="unavailable"])',
    )
    .waitFor({ timeout: 30000 })
  await pageA.waitForURL(new RegExp(`/app/${demo.orgSlug}/sync(/(all|p/\\d+|team/[0-9a-f-]+))?$`))
  if (!(await pageA.locator('[data-sync-nav][aria-current="page"]').count()))
    await fail('The sidebar Team sync row is not lit on the page')
  log('A: Team sync opened on its saved scope or asked to choose one')
  // All projects holds the task whatever scope is saved; opening it by
  // address saves nothing, so the user's saved scope stays as it was. The
  // page reads its meeting from the server, so the task is the agenda's
  // (P.syncTask).
  await pageA.goto(`${BASE}/app/${demo.orgSlug}/sync/all`, { waitUntil: 'domcontentloaded' })
  await pageA.locator('[data-sync-page][data-sync-state="ok"]').waitFor({ timeout: 30000 })
  const taskKey = await pageA.waitForFunction((id) => window.PLANNER.syncTask(id)?.id, syncTaskId, {
    timeout: 30000,
  })
  const syncKey = await taskKey.jsonValue()
  const depth = await pageA.evaluate(() => history.length)
  await openSyncParticipant(pageA, syncAgentId)
  const syncAgent = pageA.locator(`[data-sync-agent="${syncAgentId}"]`)
  await syncAgent
    .locator(`[data-sync-agent-toggle][aria-expanded="true"]`)
    .waitFor({ timeout: 10000 })
  await pageA.waitForURL(`**/app/${demo.orgSlug}/sync/all/agents`)
  if ((await pageA.evaluate(() => history.length)) !== depth)
    await fail('Stepping to the agents pushed a history entry instead of replacing the address')
  const syncCard = syncAgent.locator(`[data-sync-col="onit"] [data-sync-card="${syncKey}"]`)
  await syncCard.waitFor({ timeout: 15000 })
  if (!(await syncCard.getByText('no estimate', { exact: true }).count()))
    await fail('A task with Remaining unset is not marked "no estimate" on the sync')
  log(`A: Team sync opened the agents step in place with ${SYNC_AGENT} open and ${syncKey} On it`)
  const syncInput = syncCard.locator('[data-sync-input]')
  await syncInput.fill('4')
  await syncInput.press('Enter')
  // The edit stamps the agent, the page owner, not A who made it: a first
  // stamp carries the reading day it started from, and nobody else's stamp
  // moves.
  const synced = await pageA.evaluate(
    async ({ id, agent, before }) => {
      const { convex } = await import('/src/lib/convex.ts')
      const { syncRequest } = await import('/src/views/teamSync/syncArgs.ts')
      const stampOf = (p) => `${p.stamp?.at ?? ''}|${p.stamp?.since ?? ''}`
      const deadline = Date.now() + 15000
      for (;;) {
        // the stored task as the task window reads it (taskWindow.task)
        const read = await convex.query('taskWindow:task', {
          org_id: window.PLANNER.org.id,
          ref: id,
        })
        const task = read?.state === 'ok' ? read.task : null
        // the stamps are the agenda's walkers' (SyncPerson.stamp), as the
        // store holds nobody but the signed-in person
        const agenda = await convex.query('teamSync:agenda', JSON.parse(syncRequest('all').key))
        if (agenda?.state !== 'ok') return `The agenda answered ${agenda?.state ?? 'nothing'}`
        const stamp = agenda.people.find((p) => p.id === agent)?.stamp
        if (task?.remaining_hours === 4 && task.remaining_set_at && stamp?.at) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp.since ?? ''))
            return "The agent's first stamp does not carry its reading day"
          const moved = agenda.people.filter(
            (p) => p.id !== agent && p.id in before && before[p.id] !== stampOf(p),
          )
          return moved.length ? `The sync row edit stamped ${moved.map((p) => p.name)}` : ''
        }
        if (Date.now() > deadline)
          return 'The sync row edit did not save Remaining 4 h and stamp the agent'
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    },
    { id: syncTaskId, agent: syncAgentId, before: stampsBefore },
  )
  if (synced) await fail(synced)
  await syncCard.getByText('no estimate', { exact: true }).waitFor({ state: 'detached' })
  if ((await syncCard.locator('[data-sync-tick]').getAttribute('data-sync-reviewed')) !== '1')
    await fail('Editing Remaining on the sync did not tick the row')
  const syncProgress = ((await pageA.locator('[data-sync-progress]').textContent()) || '').trim()
  if (!/^1 of \d+ tasks? reviewed$/.test(syncProgress))
    await fail(`Team sync shows "${syncProgress}" after one edited row`)
  log('A: the row saved Remaining 4 h, ticked itself and stamped only the agent')
  // Delete the task from its window, which its card's title opens over
  // Team sync, then remove the agent and its stamp with it.
  await syncCard.locator(`[data-sync-open="${syncKey}"]`).click()
  await pageA
    .locator('[data-task-scrim] [data-issue-key]')
    .filter({ hasText: syncKey })
    .waitFor({ timeout: 15000 })
  if (!(await deleteShown(pageA, syncTaskId)))
    await fail(`The task window did not delete ${syncKey}`)
  await syncCard.waitFor({ state: 'detached', timeout: 15000 })
  const syncGone = await pageA.evaluate(
    async ({ id, agent, agentName }) => {
      const P = window.PLANNER
      const { convex } = await import('/src/lib/convex.ts')
      const until = async (test) => {
        const deadline = Date.now() + 15000
        for (;;) {
          if (await test()) return true
          if (Date.now() > deadline) return false
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
      }
      // a deleted task's window read answers unavailable (taskWindow.task)
      const taskGone = async () =>
        (await convex.query('taskWindow:task', { org_id: P.org.id, ref: id }))?.state ===
        'unavailable'
      // the store holds nobody but the signed-in person, so the agent is
      // looked for through API access's person filter (apiAccess.people)
      // by its run-unique name, every batch of it
      const agentListed = async () => {
        for (let cursor = null, batches = 0; ; batches++) {
          const found = await P.apiAccessPeople(agentName, cursor)
          if (found?.state !== 'ready')
            throw new Error(`The people read answered ${found?.state ?? 'nothing'}`)
          if (found.rows.some((row) => row.id === agent)) return true
          if (found.next === null) return false
          if (batches >= 40) throw new Error('The people read did not end within 40 batches')
          cursor = found.next
        }
      }
      if (!(await until(taskGone)))
        return 'The temporary Team sync task is still saved after its delete'
      if (!(await agentListed())) return 'The temporary Team sync agent was never listed'
      await convex.mutation('profiles:remove', { org_id: P.org.id, id: agent })
      if (!(await until(async () => !(await agentListed()))))
        return 'The temporary Team sync agent is still saved after its removal'
      return ''
    },
    { id: syncTaskId, agent: syncAgentId, agentName: SYNC_AGENT },
  )
  if (syncGone) await fail(syncGone)
  await syncAgent.waitFor({ state: 'detached', timeout: 15000 })
  log(`A deleted ${syncKey} and removed ${SYNC_AGENT}; both left the page and the server's reads`)

  // ---- 9. final sweeps + sign-out both
  await noDisabledCopy(pageA, 'A final')
  await noDisabledCopy(pageB, 'B final')
  if (badLogs.length) await fail(`bad console/page output:\n${badLogs.join('\n')}`)
  await pageA.evaluate(() => window.PLANNER.signOut())
  await pageA.waitForSelector('input[type="email"]', { timeout: 20000 })
  await pageB.evaluate(() => window.PLANNER.signOut())
  await pageB.waitForSelector('input[type="email"]', { timeout: 20000 })
  if (
    (await pageA.locator('[data-appearance-background]').count()) ||
    (await pageB.locator('[data-appearance-background]').count())
  )
    await fail('Signing out left an account background visible on the sign-in screen')
  log('both contexts signed out, AuthGate form back')
  passed = true
} catch (e) {
  console.error('[smoke] FAIL:', e?.message || 'Browser drive failed')
  await pageA.screenshot({ path: `${SHOTS}/smoke-failure.png` }).catch(() => {})
  await pageB.screenshot({ path: `${SHOTS}/smoke-failure-b.png` }).catch(() => {})
} finally {
  // both contexts close before the preferences go back, so that none of
  // their saves can come after that
  await ctxA.close()
  await ctxB.close()
  try {
    if (appearanceNeedsRestore && appearanceBefore) {
      const restoreContext = await browser.newContext()
      try {
        const restorePage = await restoreContext.newPage()
        await signInDemo(restorePage, demo, 'nora')
        await restorePage.evaluate(async (original) => {
          const { convex } = await import('/src/lib/convex.ts')
          await convex.mutation('appearance:save', original)
        }, appearanceBefore)
      } finally {
        await restoreContext.close()
      }
    }
    await cleanupDemoArtifacts(browser, demo, {
      issueTitle: TITLE,
      agentKeyName: AGENT_KEY_NAME,
      agentName: SYNC_AGENT,
      taskIds: [smokeTaskId, syncTaskId],
    })
    log('temporary tasks, attachment, agent key and agent removed, also from Deleted items')
  } catch (e) {
    passed = false
    console.error('[smoke] cleanup failed:', e?.message || 'Unknown cleanup failure')
  }
  for (const [key, saved] of Object.entries(savedUI))
    await restorePreferences(browser, demo, saved, key).catch((e) => {
      passed = false
      console.error('[smoke] preference restore failed:', e?.message || 'Unknown failure')
    })
  try {
    const after = await inspectBrowserDemo(demo)
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      passed = false
      console.error('[smoke] Northstar counts or anchor changed after cleanup')
    } else {
      log('Northstar counts and dates preserved')
    }
  } catch (e) {
    passed = false
    console.error('[smoke] cleanup failed:', e?.message || 'Unknown cleanup failure')
  }
  await browser.close()
}
if (passed) log('PASS')
process.exitCode = passed ? 0 : 1
