/* Inbox snooze regression against the Northstar development demo.
 * Usage: node scripts/inbox-snooze-smoke.mjs [baseURL]
 * Requires a running dev server whose backend carries the snooze functions
 * and the Inbox's pages (inbox.page, v0.1.123 on).
 * Drives the row menu's Hours/Days steppers, Snoozed, Unsnooze, a
 * two-window sync, the phone actions button and one REAL scheduled wake (a
 * 20-second snooze through the API). It reads the rows from the Inbox's
 * page as the list shows them (src/panels/Inbox.tsx), each by its task and
 * organization, and acts on an item as the row does (messages.snoozeItem,
 * readItem). Restores Nora's Inbox filters and puts her rows back,
 * unsnoozed and read again if they were read, then reads the server's
 * pages with snoozed rows included and fails if one of them stays
 * snoozed. */
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import {
  loadBrowserDemo,
  showAllInboxMessages,
  signInBrowser,
  signInDemo,
} from './browser-demo.mjs'

const SHOTS = 'scripts/shots'
mkdirSync(SHOTS, { recursive: true })
const demo = loadBrowserDemo(process.argv[2] ?? 'http://localhost:5199')
const BASE = demo.base
const log = (m) => console.log(`[inbox-snooze] ✔ ${m}`)
const fail = (m) => {
  console.error(`[inbox-snooze] ✘ ${m}`)
  process.exitCode = 1
  throw new Error(m)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* The rows the Inbox shows now, in its page's order: each task's uuid and
   organization, title, and whether it is read and snoozed. */
const groups = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-message-key]')].map((row) => ({
      id: row.dataset.message,
      org: row.dataset.messageOrg,
      title: row.querySelector('[data-msg-title]')?.textContent ?? '',
      read: !row.hasAttribute('data-unread'),
      snoozed: row.hasAttribute('data-snoozed'),
    })),
  )
/* Records each return time the Inbox's Snooze sends (P.snoozeItem), so
   the drive can check it, and passes the write on. */
const recordSnoozes = (page) =>
  page.evaluate(() => {
    const P = window.PLANNER
    const real = P.snoozeItem
    window.__snoozes = []
    P.snoozeItem = (target, until) => {
      window.__snoozes.push({ task: target.task, until })
      return real(target, until)
    }
  })
const rowOf = (g, list = '.inbox-list-scroll') =>
  `${list} [data-message="${g.id}"][data-message-org="${g.org}"]`
const showSnoozed = async (page, group) => {
  const disclosure = page.locator('[data-inbox-snoozed]')
  if ((await disclosure.getAttribute('aria-expanded')) !== 'false')
    fail('Snoozed was open on entry')
  await disclosure.click()
  const row = rowOf(group, '[data-snoozed-list]')
  await page.waitForSelector(`${row}[data-snoozed][data-unread]`, { timeout: 10000 })
  if ((await disclosure.getAttribute('aria-expanded')) !== 'true') fail('Snoozed did not expand')
  if (!/[1-9]/.test(await disclosure.textContent())) fail('Snoozed has no positive count')
  return row
}
/* The badge's count, the unread summary's (P.inboxSummary) once it is
   current, which the top bar's chip must show, as lib/inboxBadge.ts says. */
const unreadBadge = async (page) => {
  await page.waitForFunction(
    () => window.PLANNER.inboxSummary.state === 'ok' && window.PLANNER.inboxSummary.current,
    undefined,
    { timeout: 30000 },
  )
  const { count, more, complete, chip } = await page.evaluate(() => {
    const { answer } = window.PLANNER.inboxSummary
    return {
      count: answer.unread_count,
      more: answer.unread_more,
      complete: answer.complete,
      chip: document.querySelector('[data-inbox-badge]')?.textContent ?? null,
    }
  })
  const plus = complete ? '' : '+'
  const shown = count === 0 ? (complete ? null : '…') : `${count}${plus}`
  const want = more ? '99+' : shown
  if (chip !== want) fail(`the badge shows ${chip ?? 'nothing'} for ${count} unread`)
  return count
}
/* Waits until the summary counts `count`, as it does once the server
   answered a write. */
const badgeReaches = (page, count) =>
  page
    .waitForFunction(
      (n) => {
        const summary = window.PLANNER.inboxSummary
        return summary.state === 'ok' && summary.current && summary.answer.unread_count === n
      },
      count,
      { timeout: 10000 },
    )
    .catch(() => {})
const openInbox = async (page) => {
  await page.goto(`${BASE}/app/~/inbox`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-workspace-bar="inbox"]', { timeout: 30000 })
}

// the full Chromium in its new headless mode, whose pages honour a granted
// notification permission; the headless shell denies every page's
const browser = await chromium.launch({ channel: 'chromium' })
const restore = [] // { org, task, read } for every row this drive touched
let ctxA
let ctxB
let ctxPhone
let pageA
let restoreFilters
try {
  ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
  // A's page shows desktop alerts, so the wake below raises one
  await ctxA.grantPermissions(['notifications'], { origin: BASE })
  const A = await ctxA.newPage()
  pageA = A
  await signInDemo(A, demo)
  await openInbox(A)
  restoreFilters = await showAllInboxMessages(A)
  await A.waitForSelector('.inbox-list-scroll [data-message]', { timeout: 30000 })
  await recordSnoozes(A)

  // ---- 1. snooze 2 days from the row menu (desktop) -----------------------
  let list = await groups(A)
  const target = list[0]
  restore.push({ org: target.org, task: target.id, read: target.read })
  const badgeBefore = await unreadBadge(A)
  await A.click(rowOf(target), { button: 'right' })
  await A.waitForSelector('[data-msg-menu]')
  if ((await A.locator('[data-msg-menu-snooze]').textContent())?.trim() !== 'Snooze')
    fail('the Snooze heading is missing or not sentence case')
  const days = A.locator('[data-msg-snooze-row="days"]')
  if ((await days.locator('[data-msg-snooze-count]').textContent()) !== '1')
    fail('Days does not start at 1')
  if (!(await days.locator('[data-msg-snooze-step="fewer"]').isDisabled()))
    fail('minus is not disabled at 1')
  const beforeStep = Date.now()
  await days.locator('[data-msg-snooze-step="more"]').click()
  if ((await days.locator('[data-msg-snooze-count]').textContent()) !== '2')
    fail('plus did not step Days to 2')
  if ((await A.locator('[data-msg-menu]').count()) !== 1) fail('stepping closed the menu')
  await days.locator('[data-msg-snooze-step="more"]').hover()
  await A.screenshot({ path: `${SHOTS}/inbox-snooze-1-menu.png` })
  await days.locator('[data-msg-snooze-go]').click()
  await A.waitForSelector(rowOf(target), { state: 'detached', timeout: 10000 })
  const sent = await A.evaluate(() => window.__snoozes.at(-1))
  const returns = Date.parse(sent?.until)
  const started = returns - 2 * 86_400_000
  if (sent?.task !== target.id || !(started >= beforeStep && started <= Date.now()))
    fail(`the snooze is not ~2 days out: ${JSON.stringify(sent)}`)
  if ((await A.locator('[data-msg-menu]').count()) !== 0) fail('the menu stayed open after Snooze')
  await badgeReaches(A, badgeBefore - (target.read ? 0 : 1))
  const badgeAfter = await unreadBadge(A)
  if (badgeAfter !== badgeBefore - (target.read ? 0 : 1))
    fail(`badge went ${badgeBefore} → ${badgeAfter}`)
  log(
    `snoozed "${target.title}" for 2 days: row hidden, unread, badge ${badgeBefore} → ${badgeAfter}`,
  )
  await A.screenshot({ path: `${SHOTS}/inbox-snooze-2-list.png` })

  const opening = Date.now()
  const reminder = await showSnoozed(A, target)
  const untilText = (await A.locator(`${reminder} [data-msg-until]`).textContent())?.trim()
  const daysLeft = (at) => (at - started < 60_000 ? '2d' : '1d')
  if (untilText !== daysLeft(opening) && untilText !== daysLeft(Date.now()))
    fail(`wrong time remaining for a two-day snooze: "${untilText}"`)
  await A.screenshot({ path: `${SHOTS}/inbox-snooze-3-show-snoozed.png` })
  log(`Snoozed lists it with "${untilText}" remaining`)
  // opening the sleeping row must not read it
  await A.click(`${reminder} .inbox-message-open`)
  await A.waitForSelector('.inbox-detail-frame [data-task-title]', { timeout: 10000 })
  await A.waitForFunction(
    (id) => {
      const item = window.PLANNER.inboxItem
      return item?.task === id && item.state === 'ok' && item.current
    },
    target.id,
    { timeout: 10000 },
  )
  list = await groups(A)
  if (list.find((g) => g.id === target.id).read) fail('opening a sleeping row marked it read')
  log('opening the sleeping row left it unread')
  // close the pane first, so the check below reads the row alone and not
  // what the pane does with the task it holds (an open task's news is read
  // as it arrives, unless this client marked it unread or snoozed it)
  await A.keyboard.press('Escape')
  await A.waitForFunction(() => !location.pathname.includes('/tasks/'))
  await A.click(reminder, { button: 'right' })
  await A.waitForSelector('[data-msg-menu-unsnooze]')
  const unsnoozeText = (await A.locator('[data-msg-menu-unsnooze]').textContent())?.trim()
  if (!/^Unsnooze\s*until /.test(unsnoozeText)) fail(`Unsnooze row reads "${unsnoozeText}"`)
  if ((await A.locator('[data-msg-snooze-row]').count()) !== 0)
    fail('steppers shown on a sleeping row')
  await A.screenshot({ path: `${SHOTS}/inbox-snooze-4-unsnooze.png` })
  await A.click('[data-msg-menu-unsnooze]')
  await A.waitForSelector(reminder, { state: 'detached', timeout: 10000 })
  await A.waitForSelector(`${rowOf(target)}:not([data-snoozed])`, { timeout: 10000 })
  list = await groups(A)
  const back = list.find((g) => g.id === target.id && g.org === target.org)
  if (!back || back.read || back.snoozed) fail('Unsnooze did not return the row unread and awake')
  if ((await A.evaluate(() => window.__snoozes.at(-1)?.until)) !== null)
    fail('Unsnooze did not send a return of null')
  log(`Unsnooze: "${unsnoozeText}" → back, unread`)
  await A.click('[data-inbox-snoozed]')
  await A.waitForSelector('[data-snoozed-list]', { state: 'detached' })

  // ---- 3. two windows: snooze in A, gone in B; unsnooze in B, back in A ----
  ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
  const B = await ctxB.newPage()
  await signInDemo(B, demo)
  await openInbox(B)
  const second = (await groups(A)).find((g) => !g.snoozed && g.id !== target.id) ?? target
  restore.push({ org: second.org, task: second.id, read: second.read })
  await B.waitForSelector(rowOf(second))
  await A.click(rowOf(second), { button: 'right' })
  await A.waitForSelector('[data-msg-snooze-row="hours"]')
  await A.locator('[data-msg-snooze-row="hours"] [data-msg-snooze-go]').click()
  await B.waitForSelector(rowOf(second), { state: 'detached', timeout: 15000 })
  log(`window B lost "${second.title}" when A snoozed it (no reload)`)
  const secondReminder = await showSnoozed(B, second)
  await B.click(secondReminder, { button: 'right' })
  await B.waitForSelector('[data-msg-menu-unsnooze]')
  await B.click('[data-msg-menu-unsnooze]')
  await A.waitForSelector(rowOf(second), { timeout: 15000 })
  log('window A regained it when B unsnoozed')
  await B.close()
  await ctxB.close()
  ctxB = null

  // ---- 4. the real scheduled wake: a 20-second snooze through the API ------
  const third = (await groups(A)).find((g) => !g.snoozed) ?? target
  if (!restore.some((r) => r.task === third.id && r.org === third.org))
    restore.push({ org: third.org, task: third.id, read: third.read })
  const wakeAt = new Date(Date.now() + 20_000).toISOString()
  await A.evaluate(
    async ({ org, task, until }) => {
      const { convex } = await import('/src/lib/convex.ts')
      await convex.mutation('messages:snoozeItem', { org_id: org, issue_id: task, until })
    },
    { org: third.org, task: third.id, until: wakeAt },
  )
  await A.waitForSelector(rowOf(third), { state: 'detached', timeout: 15000 })
  await A.evaluate(() => {
    window.__qivoNotes = []
  })
  const t0 = Date.now()
  await A.waitForSelector(rowOf(third), { timeout: 60000 })
  const woke = (await groups(A)).find((g) => g.id === third.id && g.org === third.org)
  if (woke.snoozed || woke.read) fail('the wake did not return the row unread')
  // the wake moves it to the top of Newest first, as its list time is the wake's
  if ((await groups(A))[0].id !== third.id) fail('the woken row is not at the top of the list')
  // the alert follows the Inbox feed's answer and its claim; where the
  // server handed delivery to A's session since its last claim, it comes
  // as the generic summary instead (src/lib/notificationFeed.ts)
  const announced = (notes) =>
    notes.find((n) => n.title.startsWith('Back from snooze, ') || n.tag === 'qivo:catch-up')
  let notes = []
  for (let i = 0; i < 40 && !announced(notes); i++) {
    await sleep(250)
    notes = await A.evaluate(() => window.__qivoNotes ?? [])
  }
  const note = announced(notes)
  if (!note) fail(`no wake notification: ${JSON.stringify(notes)}`)
  log(
    `server wake returned "${third.title}" ${Math.round((Date.now() - t0) / 1000)}s after the stamp: unread, on top, announced ${note.tag === 'qivo:catch-up' ? 'by the summary' : 'by its own alert'}`,
  )
  await A.screenshot({ path: `${SHOTS}/inbox-snooze-5-after-wake.png` })

  // ---- 5. phone layout: the row's actions button opens the same menu -------
  ctxPhone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
  })
  const M = await ctxPhone.newPage()
  await M.goto(`${BASE}/app/~/inbox`, { waitUntil: 'domcontentloaded' })
  await signInBrowser(M, demo.account('nora'))
  await M.waitForSelector('[data-message]', { timeout: 30000 })
  const first = (await groups(M)).find((g) => !g.snoozed)
  await M.locator(`${rowOf(first)} .inbox-message-actions`).click()
  await M.waitForSelector('[data-msg-snooze-row="days"]')
  await M.locator('[data-msg-snooze-row="days"]').locator('[data-msg-snooze-step="more"]').click()
  await M.screenshot({ path: `${SHOTS}/inbox-snooze-6-phone.png` })
  await M.keyboard.press('Escape')
  await M.waitForSelector('[data-msg-menu]', { state: 'detached' })
  log('phone: the actions button opens the menu with the steppers')
  await M.close()
  await ctxPhone.close()
  ctxPhone = null
} finally {
  // ---- restore, whatever happened above --------------------------------------
  if (pageA && restore.length) {
    try {
      await pageA.evaluate(async (entries) => {
        const { convex } = await import('/src/lib/convex.ts')
        for (const e of entries) {
          const item = { org_id: e.org, issue_id: e.task }
          await convex.mutation('messages:snoozeItem', { ...item, until: null })
          if (e.read) await convex.mutation('messages:readItem', item)
        }
      }, restore)
      const check = await pageA.evaluate(async (entries) => {
        const { convex } = await import('/src/lib/convex.ts')
        const left = new Set(entries.map((e) => `${e.org}:${e.task}`))
        const snoozed = []
        let after
        for (let n = 0; n < 40 && left.size > 0; n++) {
          const page = await convex.query('inbox:page', {
            order: 'newest',
            unread_only: false,
            include_snoozed: true,
            kinds: [],
            ...(after ? { after } : {}),
          })
          for (const row of page.rows)
            if (left.delete(`${row.org_id}:${row.issue_id}`) && row.snoozed_until !== null)
              snoozed.push(row.title)
          if (!page.next) break
          after = page.next
        }
        return { snoozed, unfound: left.size }
      }, restore)
      if (check.snoozed.length > 0) {
        console.error(`✘ still snoozed after restore: ${check.snoozed.join(', ')}`)
        process.exitCode = 1
      } else if (check.unfound > 0) {
        console.error(`✘ ${check.unfound} restored row(s) not found to check`)
        process.exitCode = 1
      } else log('restored: nothing snoozed, read state put back')
    } catch (e) {
      console.error('✘ restore failed:', e.message)
      process.exitCode = 1
    }
  }
  if (ctxB) await ctxB.close().catch(() => {})
  if (ctxPhone) await ctxPhone.close().catch(() => {})
  try {
    await restoreFilters?.()
  } catch (e) {
    console.error('✘ could not restore Inbox filters:', e.message)
    process.exitCode = 1
  }
  if (ctxA) await ctxA.close().catch(() => {})
  await browser.close()
}
