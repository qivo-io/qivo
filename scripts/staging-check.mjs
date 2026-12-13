#!/usr/bin/env node
/* End-to-end check of the REST API, the MCP server and OAuth consent on the
 * staging deployment, or on a disposable local backend (--local).
 *
 * It first calls the deployment's sign-in, OAuth token and metadata routes
 * as every build does after Convex pushes (scripts/auth-probe.mjs), which
 * names a runtime that refuses the sign-in handlers' import of
 * convex/auth.ts, and checks the CORS answers the app's sign-in relies on
 * (auth/routes). That step sends no credential and creates no session,
 * OAuth client or token. It runs before the sign-in at the API origin the
 * deployment URL gives. When it fails there and setup/target then finds the
 * app's MCP address on another host of the deployment, such as one with a
 * region label, it runs once more on that host, and that run's result
 * replaces the first one's.
 *
 * One run signs in as Nora Berg, the Northstar fixture admin, in a real
 * browser. In the app it creates a personal token that can make changes, a
 * read-only one, a Standard agent with two keys and a Viewer agent with one.
 * It approves two OAuth connections on the real consent screen, one with
 * Allow changes and one without. It refreshes the one without, which must
 * answer new tokens with the scope of its consent (setup/oauth/refresh),
 * sends the same refresh again at once, which must answer the same tokens
 * (setup/oauth/refresh-retry), and refreshes with the new refresh token,
 * which must answer other ones (setup/oauth/refresh-next). The retry
 * reports SKIP when the first refresh took over 30 seconds, and the last
 * refresh when the retry failed, since either request could then end the
 * connection. Every later step of that connection uses the newest of those
 * tokens. With every credential it checks that reads succeed over REST and
 * MCP, that writes succeed only where allowed, that refusals carry the
 * documented status and sentence, and that activity rows name the
 * credential. It uploads, downloads and deletes attachments, one of them at
 * the per-file limit, checks that an upload URL stores one file, checks the
 * text, name, list and request size limits, unknown arguments, comment
 * paging, cursor paging of the active and archived task lists, of the
 * workload's people (machine/workload-pages) and of the user, label, team
 * and member lists with their name search, with a label of its own that it
 * deletes in the app again (machine/people-lists), a task's details with the
 * first page of its subtasks, links, followers and files and those lists'
 * own pages over REST and MCP (machine/task-details), the project lists a
 * page at a time in tree order with their name and key search
 * (machine/project-lists), a project's details with the first page of its
 * milestones and grants, those lists' own pages and a project's users a
 * page at a time over REST and MCP (machine/project-details), the
 * Standard agent's inbox a page at a time over REST and MCP
 * (machine/inbox), task
 * progress, last
 * comment times, delay and project completion, which it waits to read whole
 * again after an archive or a restore regroups its counts, and the live
 * group rule. It fills one task with a
 * little more than a page of comments and of history, pages that history
 * over REST and MCP, and in the browser presses Show earlier comments and
 * Show earlier activity in its task window. It opens the Settings page
 * Archived tasks in the browser, and searches main Search there for an
 * active task it made, which must show with Include archived tasks off, and
 * for a task it archived, which must show only with it on, marked Archived,
 * and open read-only with its description and its history under All
 * (ui/search-archived), which checks that the deployment's search index
 * takes the absent archived_at filter and still returns active matches
 * (convex/lib/mainSearch.ts ARCHIVED_FILTER), and that the deployment
 * answers an archived task's text and history (taskWindow.task,
 * snapshot.threadHistory). In Archived tasks it also chooses through the
 * shared project picker on the deployment's navigation reads
 * (ui/project-picker): it finds its project by name, lists its two
 * sub-projects from projectNav.children and chooses both, which must list
 * exactly its three archived tasks, takes Zulu's chip off, finds Zulu by
 * name with its project from projectNav.search, and opens an archived task
 * over Settings, read-only with its description, which leaves the page as
 * it was. In Search it narrows to Zulu through the same picker, where
 * Include archived tasks must find exactly the task it archived there. It
 * opens task links in fresh loads: that
 * archived task's, which must show read-only with its note and title, a
 * number no task has, which must say it can't be opened, and an active
 * task's, which must show its title (ui/task-link), so the deployment
 * answers a number in the organization the address names and an archived
 * link opens. It opens the Board of the project it made and
 * waits for the deployment's answer for it (tasks.board), whose cards must
 * hold its two fixture tasks (ui/board). It opens the window of one fixture
 * task and, from the deployment's batches (taskWindow.relationCandidates),
 * finds the other one in Link task by its ID, a search with no match there
 * that ends the list, a task of its second project only after Search all
 * your projects, and the subtask it made as a current subtask in Add
 * subtask, with one task it makes over REST in its second project and
 * nothing written through the pickers (ui/relation-pickers). In the same
 * task's window it finds a label of its own, made over REST, through the
 * label picker's search on the deployment's batches (labels.picker), puts
 * it on and takes it off with the chip's ×, creates `<tag> Made in picker`
 * from the picker with Enter once Create new label shows, and in the
 * comment composer picks the Standard agent from the @ mention popup
 * (pickers.mentions) with Enter, then clears the draft so nothing posts
 * (ui/label-mention-pickers); each label change is checked over REST,
 * and the step deletes both labels in the app before it returns, so no
 * later search for the run tag lists them. It makes a
 * sub-project of its own
 * with an overdue task and a paused one, opens its Overview and waits for
 * the deployment's answers (overview.summary and needs), whose figures,
 * sentence and Needs attention list must count exactly those two, then
 * opens its project's Overview, whose Sub-projects (overview.needs) must
 * hold that sub-project's row with those two tasks' figures, and opens the
 * sub-project's Board from the row (ui/overview). It records the frames the
 * page sends on its sync socket and opens its project's Board, a fixture
 * task's address and its project's Roadmap in fresh loads, each of which
 * reads its tasks from its own read, the Roadmap subscribing its own read
 * (tasks.roadmap) and showing the task's row with no read of
 * planning.assigneeLoad (ui/own-reads). The relation pickers step waits
 * for each window's Link task and Add subtask to turn on, which they do
 * once the window's own read of its task has answered, since a task
 * address reads its task only through the window. It makes a label with
 * its run tag over REST and puts it on a fixture task, opens Settings ›
 * Labels on the deployment's live batches (labels.settingsPage), finds the
 * label by search with its count of active tasks, renames it in place and
 * deletes it in its window (ui/settings-labels). It makes a team with its
 * run tag over REST, finds it by search on Settings › Teams' live batches
 * (teams.settingsPage) with 0 members, adds the Standard agent on its page
 * through Add member's search (teams.get, members and addable), checks the
 * count over REST and on both pages, renames the team in place, removes
 * the agent and deletes the team from the list (ui/settings-teams). It
 * loads M's Board without the workspace's removed people and catalog
 * parts and with Nora's own seats alone in the store, finds Nora, whom it
 * gives a task there, in the Board's Assignee menu, which lists the owners
 * of the Board's tasks alone and so not Leo Martins, finds Leo, with Viewer
 * on the task's sub-project for the step, by his name in a task's follower
 * popover, and the run's team by its tag in Team sync's scope menu, each on
 * the server's reads (ui/roster-parts). It
 * searches Settings › Users for its Standard agent by name, which the deployment answers alone
 * with its key's fingerprint from a one-shot key read, opens its keys, and
 * checks that Organization › General's creators line names and counts what
 * GET /v1/users implies (ui/settings-users). It makes a sub-project of
 * its own under its second project with a task of the Standard agent's,
 * removes the agent's grant there in the app, whose removal window lists
 * the task from the deployment's preview (accessRemovals.preview), and
 * hands the task to Nora through the window's picker
 * (accessRemovals.reassignChoices) (ui/removal-window). It makes two
 * sub-projects there, a task in the first with a subtask the Standard
 * agent holds, and checks that moving the task to the second, where the
 * agent cannot work, is refused with the agent's name and the subtask's ID
 * over REST, MCP and in the Move window's toast, and that the move carries
 * the subtask once the agent can (ui/move-blockers). It
 * makes another
 * sub-project there, led by the Standard agent and shared with its team,
 * and on that sub-project's Settings page, from the deployment's reads
 * (projectSettings.get, users, teams and candidates), sets the team's
 * level to Viewer, adds Nora, who is not its lead, through the
 * Add team or user picker's search, and sets its Review time, each checked
 * over REST (ui/project-settings). In the New project dialog, from the
 * deployment's pickers (projectSettings.leadCandidates and candidates
 * without a project), it makes a project of its own led by the Standard
 * agent, shared with its team as Viewer and with Nora as User by the
 * automatic entry the dialog adds for a creator who names someone else as
 * lead, which she leaves as it is, and in New
 * sub-project opened from its first project's sidebar menu, after that
 * parent's check (projectSettings.get), a sub-project under the new
 * project, picked from the deployment's sub_project_parents list, led by
 * the Standard agent and without a starter task, each checked over REST
 * (ui/project-dialogs). Over REST it makes `<tag> Managed` led by the
 * Standard agent, takes Nora's automatic User grant away, and with the
 * agent's key adds a sub-project and a task there, then checks that Nora,
 * an admin who manages the project without taking part in it, reads its
 * row with read false, completion unavailable and no milestones, cannot
 * read the task, and changes its description, and in the app that
 * Settings › Projects lists it, that its Archived tasks says it can't show
 * the project's tasks and that Search finds a control task of the run and
 * not the managed one; the step deletes the project itself
 * (ui/admin-management). It makes a sub-project of its own under its
 * project with one task, uploads a file there over REST and opens Billing,
 * whose current storage must show a figure rather than Being counted
 * (billing.usageFigures) and whose Storage by project, searched for its run
 * tag and the word storage, must list that sub-project alone with the
 * file's size (billing.storageProjects), then deletes the file
 * (ui/billing-storage). It calls GET /v1/me once with each of its two
 * agent keys still in use, the Standard agent's named key and the Viewer
 * agent's key, and opens Billing again, whose API calls must show a
 * figure rather than Being counted (billing.usageFigures) and whose API
 * calls by account, searched for its run tag, must list its two agents
 * alone with their calls (billing.apiAccounts); the Standard agent's View
 * credentials must open API access on that agent and Billing's period,
 * and Who counts toward your bill, searched for the run tag, must list
 * both agents (billing.accountList) (ui/billing-accounts). It opens MCP
 * access, where Connected apps and Personal access tokens, searched for
 * its run tag when a list shows its search and read from its first batch
 * when not, must list the run's two connections and two tokens newest
 * first, and nothing else when it searched, from the deployment's batches
 * (connectedApps.list and tokens.personalTokens); a list without its
 * search must also answer those two rows alone to the store's read for
 * the run tag, and a token search that matches nothing must say so
 * (ui/mcp-access-lists). At phone size every closed dropdown of the Board,
 * the Roadmap and two Settings pages must show its
 * chosen text (ui/phone-selects). It makes a
 * project of its own with two sub-projects, finds it by its run tag in
 * Settings › Projects from the deployment's list (projectSettings.projects)
 * and opens its sub-projects (subProjects), archives one sub-project alone
 * and then the project over REST, finds the project in Archived projects
 * (archived), shows its sub-projects (archivedSubProjects), one carried and
 * one archived on its own, and restores it there, which must bring back the
 * project and the carried sub-project only, each checked over REST
 * (ui/settings-projects).
 * It opens All projects from the sidebar's Projects title, waits for its
 * browse list (projectNav.page), finds its project and Alpha by the run's
 * tag from the deployment's search (projectNav.search), stars the
 * project, which the server's answer puts under Favorites ahead of Alpha,
 * which sorts before it by name (projectNav.setFavorite), lists Alpha and
 * Zulu under it (projectNav.children), opens Zulu, and unstars the project
 * again (ui/project-directory).
 * It opens its project's Board by its address, waits for the sidebar's
 * tree from the deployment's navigation reads (projectNav.page) to light
 * the project wherever it sorts, with Alpha and Zulu under it
 * (projectNav.children), stars the project through the store, which the
 * server's answer moves into the tree's favorites, opens Zulu from the
 * tree, checks that the tree shows no scrollbar, and unstars the project
 * again (ui/sidebar-projects).
 * It makes a project of its own with a sub-project, opens the sub-project
 * by its address, which the app remembers, opens My view and All projects,
 * clears the browser's copy of the preferences and opens the bare address,
 * which must open the sub-project after the deployment's check
 * (projectNav.resolve) with no project chooser meanwhile; then it archives
 * the project, opens the bare address again, which must show the chooser
 * saying the project is no longer available, and opens the run's main
 * project from it (ui/startup-selection).
 * It opens /board/all, an address that once named all projects, which
 * must give way to the startup rule's page with the sidebar's Projects
 * title unlit, makes a project of its own that Nora only manages and opens its
 * numbered Settings address, which the deployment's projectSettings.get
 * answers by organization and number, through a reload, and a number no
 * project holds, which opens the account page (ui/old-paths).
 * It makes 26 tasks of its own in Alpha and deletes them over REST,
 * searches its tag in Settings › Projects › Deleted items, from the
 * deployment's page (deletedItems.page), and waits until the page answers
 * that nothing matches without projects, then picks its project and kind
 * Tasks, opens the folded run with Show all, selects the first page of 25
 * and the 26th on the next, restores them as one action of two calls
 * after the window says to keep Qivo open, and checks the 26 tasks live
 * over REST; then it makes a sub-project of its own with two tasks,
 * deletes it in the app, finds it among the deleted projects without a
 * scope, and deletes it for good from its row menu once Delete now counts
 * no earlier items (deletedItems.purgeSummary)
 * (ui/deleted-items).
 * It makes a task of its own in Alpha and deletes it over REST, then, with
 * an origin private file system file standing in for the save picker,
 * presses Export data in Settings › Organization › General as Nora, waits
 * up to five minutes for the deployment's export job to be ready, for the
 * automatic save into that file and its record, reads the file back,
 * unzips it and checks its format 4 manifest, t0 in data/tasks, its
 * deleted task in deleted/tasks and deleted/items, no file contents and
 * its size, and that the record line shows today; it deletes the file
 * and its Deleted item for good afterwards (ui/org-export). In a browser
 * without a save picker, Firefox and WebKit, the page saves by its
 * download link instead, so the step reads the file the browser
 * downloaded, checks the same archive, and checks that nothing recorded
 * the save, which the app cannot confirm.
 * It makes a milestone with its run tag over REST on its project, and
 * another in a week before the run's own, presses the first one's row on
 * the project's Overview, which opens the Milestones window on the
 * deployment's answer (milestones.get) with the milestone in its place in
 * Upcoming (milestones.section), expands Past, which must show the past
 * milestone only once expanded and not after it was deleted over REST, and
 * renames and deletes the first one there, each of which REST then shows
 * (ui/milestones). It makes another milestone over REST on its project in
 * a free week of the Roadmap's default window, and a task of Nora's in
 * Alpha, then a fresh load of the project's Roadmap must read the window's
 * flags from the deployment's range read (milestones.between) and show the
 * milestone in its header, where the store's flag move must move it a week
 * of the window later, which REST then shows, and a fresh load of My view's
 * Roadmap must show it on the project's own row with no header band, and
 * drop it once it is deleted over REST (ui/roadmap-milestones). It makes another milestone
 * over REST on its project from three weeks on, one in a past week and a
 * task of Nora's in Alpha, then a fresh load of the project's Overview
 * must read Upcoming from the deployment's section read
 * (milestones.section) with the milestone, show no past milestone until
 * Past is expanded and then the past one, and a fresh load of My view's
 * Overview must read it with `mine` and no projects, show the milestone
 * with the project's name and drop it once it is deleted over REST
 * (ui/overview-milestones). It makes a task of the Standard agent's in Alpha over
 * REST and opens Team sync on its project in a fresh load, which must
 * subscribe Team sync's agenda (teamSync.agenda), and
 * show the task's card on the agent's line from the rail (ui/team-sync).
 * It makes a sub-project under M led by Leo Martins, with a task in it, and
 * picks the task's assignee, reviewer and No reviewer in its window and its
 * owner on its Team sync card from the deployment's people pickers, each
 * checked over REST; then the card's Mention window picks Leo, the lead
 * goes back to Nora over REST and the User grant the handover left Leo
 * goes, until GET /projects/{ref}/users drops Leo, and Send must post
 * nothing and say Leo can no longer be mentioned (ui/owner-pickers).
 * It checks the top bar's Inbox badge against the deployment's unread
 * summary (inbox.summary), has the Standard agent mention Nora in a comment
 * on t0 over REST, which the badge must count, opens t0 at its address,
 * whose window must draw the New divider above that comment from its inbox
 * item (inbox.item) and read the item (messages.readItem), so the summary
 * drops back, and removes t0's item from Nora's Inbox with the row's own
 * action, messages.removeItem (ui/inbox-badge). With t0 open at its
 * address and the page hidden, the window's reads must leave the socket,
 * a mention from the Standard agent must reach the badge and no read go
 * out, and on show the reads must come back, the comment stand under the
 * New divider and one read go out (ui/hidden-task-window). It mentions
 * Nora on t0 again and opens the Inbox in a fresh load, which must list t0's row
 * from the deployment's pages (inbox.page) with M and Alpha in its crumb,
 * find it by a search on the server, send
 * the row's read, unread, snooze and remove by organization and task,
 * and open Alpha's Board on it (ui/inbox-list).
 * It reads the run's project, Alpha and Zulu, an id of no project and a
 * project the run archived by id through the store's read of
 * projectNav.byIds, and checks the level, the parent row and the ids left
 * out (ui/project-by-ids). A fresh load of M's Board must subscribe no
 * workspace projects part, read M by id and offer no status column + over
 * its sub-projects, and Team sync's scope menu must offer M from the home
 * organization's projectNav.page, found by the run's tag
 * (ui/projects-part). Granted notifications, a
 * fresh page takes its baseline, and one alert must follow the Standard
 * agent's next mention from the deployment's feed (inbox.feed) and a
 * granted notifications.claimAlerts, tagged with the message's id, with no
 * workspace.inbox subscribed; with its sync socket closed for one more
 * mention, one generic summary must follow, asked with
 * notifications.claimSummary before any claim (ui/inbox-feed). In a fresh
 * context of two pages, one must lead its browser profile, the
 * Notification delivery control must round-trip All enabled sessions and
 * back from the server, a mention must reach the leader's alerts alone,
 * and the other page must take over when the leader closes; the step puts
 * the mode back and signs its context out (ui/notification-delivery). Both
 * alert steps report SKIP in a browser whose pages get no notification
 * permission, which is Playwright's WebKit.
 * Every task, comment,
 * grant and file lives in projects the run creates and names with its run
 * tag. It revokes every credential in the app, checks that the next call is
 * refused, and removes everything it made, also after a failure
 * (try/finally, and --cleanup for a later sweep). The projects and tasks it
 * deletes go to Deleted items, where it deletes them for good as Nora, an
 * organization admin, and checks that Deleted items lists nothing with its
 * tag (cleanup/app/purge-deleted). The sweep does the same, except after a
 * run that completed with that check passed. On staging the sweep's token
 * also makes API calls. Only after removing it can the check confirm under
 * All in API access that none of the run's credentials left any usage.
 *
 * The steps between the setup and the archive of the run's project run in
 * parts side by side, PARTS of them unless --parts names another count from
 * 1 to PARTS_MAX, each part with a page of its own in a browser context
 * that takes the setup's session from its storage. Between its steps a
 * part's page is blank, once the writes it owed have landed, so it does
 * nothing on the deployment while no step uses it, and each step loads the
 * app it needs (leavePart). The app shows on a part's page only while its
 * step claims Nora's view preferences, which every load of the app saves,
 * and a load outside such a claim is a FAIL (appOutsideClaim). A part
 * whose page crashed takes a new blank one before its next step
 * (mendPart). Each step names the
 * steps it needs first and what it holds or shares on the deployment, such
 * as a list it checks whole, and runs beside no step it clashes with
 * (BODY_PLAN, runPlan). The billing pause runs alone. The cleanup's
 * revocations run side by side too, one kind of credential each, beside its
 * deletes of Deleted items (CLEANUP_PLAN). The parts share the run's tag,
 * its fixture, its tally and
 * its log, so one DONE line counts the whole run, and their requests share
 * each profile's budget. --parts 1 takes the steps one at a time in the
 * plan's order.
 *
 * Right before its DONE line, also after a failure or a first signal, the
 * run prints where its time went in NOTE lines whose ids start with times
 * (timeReport): how long each stretch of the run took, how long each part
 * stood idle while steps waited to start, each profile's requests and
 * their waits in pace(), the waits after a 429, and the ten longest plan
 * steps with what each waited for.
 *
 * The billing pause checks need an organization whose billing pauses
 * editing. Staging runs without billing, so they report SKIP there. A local
 * run given its backend's admin key in QIVO_LOCAL_ADMIN_KEY pauses billing
 * for those checks and lifts the pause again. It marks the pause in the
 * backend, so a later keyed local run or --cleanup lifts a pause that a
 * killed run left. --require turns that SKIP into a FAIL. --invert flips the expectation of a refusal group, so its checks
 * must fail; that proves they can catch a wrong permission.
 *
 * Secrets (passwords, tokens, keys, OAuth codes, upload and download links,
 * the Vercel bypass value) stay in this process's memory. They are never
 * printed, written to disk or passed as process arguments, and every output
 * line goes through redact(). Screenshots are off unless --shots names a
 * directory, and never taken while a secret or a password field is on screen.
 * With --shots each failed step leaves a picture of the app's page as
 * failed-<step>.png, with each / of the step as -, such as
 * failed-ui-org-export.png, and a step that timed out waiting for an
 * element names that element in its FAIL line.
 *
 *   staging, from the application checkout (qivo-internal docs/deployment.md):
 *     "${QIVO_INTERNAL_DIR:-$HOME/projects/qivo-internal}/scripts/with-staging" \
 *       node scripts/staging-check.mjs --staging
 *     ... node scripts/staging-check.mjs --staging --cleanup
 *   local, with QIVO_LOCAL_ADMIN_KEY in the environment for the billing
 *   pause checks:
 *     node scripts/staging-check.mjs --local --app-url http://localhost:5241 \
 *       --convex-url http://127.0.0.1:3236 --api-url http://127.0.0.1:3237 \
 *       --deployment local-name-3236
 *   A local run drives Chromium, or with --browser firefox or --browser
 *   webkit that Playwright browser. A staging run drives Chromium alone.
 *   --parts 1 to PARTS_MAX sets how many parts run side by side.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { probeAuthRoutes } from './auth-probe.mjs'
import { openSyncParticipant, showAllInboxMessages, signInBrowser } from './browser-demo.mjs'
import { inboxBadge } from './inboxBadge.mjs'
import { DEFAULT_PAGE_SIZE, LIMITS, MCP_TASK_PAGE_SIZE, MIB } from './limits.mjs'
import { fixtureDirectory, loadCredentials, resolveTarget } from './marketing-demo.mjs'
import { pngOf } from './perf/files.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** The body fields of the access and team member routes, in the order their
 * unknown-field refusals list them. The server keeps the same lists in
 * convex/machine/bodyFields.ts, and staging-check.test.mjs holds the two
 * equal, so this check follows the REST contract while plain Node reads no
 * TypeScript. */
export const REST_BODY_FIELDS = {
  accessPut: ['level', 'expected'],
  heldTasks: ['on_held_tasks'],
  memberPut: ['leader'],
}
const ORG_SLUG = 'northstar-labs'
/** Every name this script gives a record starts with the tag and a space. */
export const TAG_PREFIX = 'stgchk-'
export const TAG_ANY = /^stgchk-[0-9a-f]{6} /

/** Whether `name` carries the run tag `tag`, or any run's tag when `tag` is
 *  TAG_ANY. The tag and a space must start the name, so a sweep never
 *  touches a record that only contains a tag or carries a longer one. */
export const hasTag = (tag, name) =>
  typeof name === 'string' && (tag instanceof RegExp ? tag.test(name) : name.startsWith(`${tag} `))
/** Requests per profile in any 60 seconds (pace). The deployment allows
 *  300 in each minute of its clock and counts a request as it arrives,
 *  while pace counts it as it leaves. The 30 left over keep its minute
 *  under 300 unless 31 requests in a row reach it later than those that
 *  leave 60 seconds after them, by more than the time they took to leave,
 *  which each part's one request at a time makes several round trips. A
 *  budget nearer 300 loses that cover. */
export const RATE_BUDGET = 270
/** The second click of an in-place confirm must come 0.5 to 3.5 s after the first. */
const CONFIRM_PAUSE_MS = 800
const MCP_VERSION = '2026-07-28'
/** The one app origin a staging run accepts. */
export const STAGING_APP_ORIGIN = 'https://preview.qivo.io'
const PRODUCTION_HOSTS = new Set(['qivo.io', 'www.qivo.io', 'demo.qivo.io', 'api.qivo.io'])
/** The longest REST or MCP request body (convex/machine/shared.ts BODY_MAX_BYTES). */
const BODY_MAX = LIMITS.requestBody.max * MIB
/** The status the run's fixture tasks start in: one Focus keeps
 *  (convex/lib/viewReads.ts FOCUS_STATUSES), so ui/board finds their cards
 *  whether or not Nora saved Focus on. */
export const FIXTURE_STATUS = 'todo'
/** The rows one page of a task's thread holds: comments
 *  (convex/model/comments.ts COMMENT_PAGE_MAX), history over REST and MCP
 *  (convex/lib/activityVisibility.ts HISTORY_PAGE_MAX), which answer one
 *  page a call, and history in the task window (WINDOW_HISTORY_PAGE). The
 *  window opens with one page of comments, and loads one page of history
 *  once All is chosen. */
export const THREAD_PAGE = { comments: LIMITS.listComments.max, history: 500, windowHistory: 50 }
/** The comments the thread step posts on its task: a page and a little
 *  more, and no more than one profile may post on one task in 60 seconds
 *  (LIMITS.commentRate), so the step posts them without waiting. */
export const THREAD_COMMENTS = THREAD_PAGE.comments + 5

/** The sentences REST GET /v1/tasks and MCP list_tasks refuse a page's
 *  `offset` and `cursor` with, on active and archived lists alike for the
 *  cursor (convex/lib/listCursor.ts), which the script's tests pin. */
export const LIST_REFUSALS = {
  activeOffset: 'offset does not apply to active tasks; pass next_cursor as cursor',
  cursor: 'cursor must be the next_cursor of an earlier page',
}

/** The sentences REST GET /v1/workload and MCP get_workload refuse a page's
 *  `offset`, `limit` and `cursor` with (convex/lib/listCursor.ts and the
 *  limits registry's listWorkload), which the script's tests pin. */
export const WORKLOAD_REFUSALS = {
  offset: 'offset does not apply to workload; pass next_cursor as cursor',
  limit: LIMITS.listWorkload.refusal,
  cursor: LIST_REFUSALS.cursor,
}

/** The people one page of the workload step asks for over each surface:
 *  enough over REST that an organization with more people than the run's
 *  agents takes few requests, and two over MCP, so its pages follow a
 *  cursor however small the organization is. */
export const WORKLOAD_PAGE = { rest: 5, mcp: 2 }

/** The sentences REST GET /v1/users and MCP list_users refuse a page's
 *  `offset`, `limit` and `cursor` with (convex/lib/listCursor.ts and the
 *  limits registry's listUsers), which the script's tests pin. The label,
 *  team and member lists name their own rows in the first two. */
export const PEOPLE_REFUSALS = {
  offset: 'offset does not apply to users; pass next_cursor as cursor',
  limit: LIMITS.listUsers.refusal,
  cursor: LIST_REFUSALS.cursor,
}

/** The rows one page of the people-lists step asks for: users as the
 *  workload step asks for people, and one member a page, so the run's two
 *  members take a cursor. */
export const PEOPLE_PAGE = { rest: 5, mcp: 2, members: 1 }

/** A task's related lists, as MCP list_task_related names them and REST
 *  GET /v1/tasks/{ref}/<list> routes them, in the order the details answer
 *  them, which the script's tests pin. */
export const TASK_LISTS = ['subtasks', 'links', 'followers', 'attachments']

/** The sentences a page of a task's subtasks refuses its `offset`, `limit`
 *  and `cursor` with on REST and MCP (convex/lib/listCursor.ts and the
 *  limits registry's listSubtasks), which the script's tests pin. The
 *  other lists name their own rows in the first two. */
export const TASK_LIST_REFUSALS = {
  offset: 'offset does not apply to subtasks; pass next_cursor as cursor',
  limit: LIMITS.listSubtasks.refusal,
  cursor: LIST_REFUSALS.cursor,
}

/** The sentences REST GET /v1/projects and MCP list_projects refuse a
 *  page's `offset`, `limit` and `cursor` with (convex/lib/listCursor.ts and
 *  the limits registry's listProjects), and REST's unknown query parameter,
 *  which the script's tests pin. */
export const PROJECT_REFUSALS = {
  offset: 'offset does not apply to projects; pass next_cursor as cursor',
  limit: LIMITS.listProjects.refusal,
  cursor: LIST_REFUSALS.cursor,
  unknown:
    'unknown query parameter "page"; this request takes archived, search, limit, cursor, offset',
}

/** The sentences a page of a project's milestones and users refuse their
 *  `offset` and `limit` with on REST and MCP (convex/lib/listCursor.ts and
 *  the limits registry's listMilestones and listProjectUsers), the cursor
 *  sentence and REST's unknown query parameter, which the script's tests
 *  pin. The grant lists name their own rows in the first two. */
export const PROJECT_DETAIL_REFUSALS = {
  offset: 'offset does not apply to milestones; pass next_cursor as cursor',
  limit: LIMITS.listMilestones.refusal,
  usersOffset: 'offset does not apply to project users; pass next_cursor as cursor',
  usersLimit: LIMITS.listProjectUsers.refusal,
  cursor: LIST_REFUSALS.cursor,
  unknown: 'unknown query parameter "page"; this request takes limit, cursor, offset',
}

/** The sentences REST GET /v1/inbox and MCP list_inbox refuse a page's
 *  `offset`, `limit` and `cursor` with (convex/lib/listCursor.ts and the
 *  limits registry's listInbox), and REST's unknown query parameter, which
 *  the script's tests pin. */
export const INBOX_REFUSALS = {
  offset: 'offset does not apply to inbox items; pass next_cursor as cursor',
  limit: LIMITS.listInbox.refusal,
  cursor: LIST_REFUSALS.cursor,
  unknown:
    'unknown query parameter "page"; this request takes unread_only, include_snoozed, limit, cursor, offset',
}

/** A project's lists that its details hold a first page of, as MCP
 *  list_project_related names them, with the REST route and answer field
 *  of each, in the order the details read them, which the script's tests
 *  pin. */
export const PROJECT_LISTS = [
  { list: 'milestones', path: 'milestones', field: 'milestones' },
  { list: 'user_grants', path: 'access/users', field: 'user_grants' },
  { list: 'team_grants', path: 'access/teams', field: 'team_grants' },
]

/** The MCP tools that took no arguments before November 2026 and still
 *  answer a call that sends none of their own arguments, such as a
 *  placeholder alone, as a call of the older catalogue (convex/machine/mcp.ts
 *  FORMERLY_BARE), which the script's tests pin. */
export const FORMERLY_BARE = ['list_users', 'list_labels', 'list_teams']

/** Checks that need a condition the run cannot create everywhere, which
 *  report SKIP without it, or FAIL when --require names them. */
export const PROBES = ['billing-pause-leave']

/** The Playwright browsers a local run can drive. A staging run always
 *  drives Chromium. */
export const BROWSERS = ['chromium', 'firefox', 'webkit']
export const INVERT_GROUPS = [
  'read-token',
  'viewer-agent',
  'oauth-read',
  'other-project',
  'revoked',
]

/* ------------------------------------------------------------- arguments */

class UsageError extends Error {}

/** The usage error for an argument the script does not take. It names a
 *  plain option, but never repeats any other value, which could be a secret
 *  pasted by mistake. */
const unknownArgument = (arg) =>
  new UsageError(
    `${/^--[a-z][a-z-]{0,30}$/.test(arg) ? `Unknown argument ${arg}.` : 'Unknown argument (not shown, in case it is a secret).'} Secrets belong in the environment.`,
  )

/** Parses the command line. Secrets are never accepted as arguments, and a
 *  usage error never repeats a value. */
export function parseArgs(argv) {
  const o = {
    require: new Set(),
    invert: new Set(),
    cleanup: false,
  }
  const takes = new Set([
    '--site-url',
    '--app-url',
    '--convex-url',
    '--api-url',
    '--deployment',
    '--require',
    '--invert',
    '--run',
    '--shots',
    '--browser',
    '--parts',
  ])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--staging' || arg === '--local') {
      if (o.target) throw new UsageError('Choose either --staging or --local.')
      o.target = arg.slice(2)
    } else if (arg === '--cleanup') o.cleanup = true
    else if (takes.has(arg)) {
      const value = argv[++i]
      if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value.`)
      if (arg === '--require' || arg === '--invert') {
        const known = arg === '--invert' ? INVERT_GROUPS : PROBES
        const names = value === 'all' ? known : value.split(',')
        for (const name of names) {
          if (!known.includes(name))
            throw new UsageError(`${arg} takes all or a list of ${known.join(', ')}.`)
          o[arg.slice(2)].add(name)
        }
      } else if (arg === '--run') {
        if (!/^[0-9a-f]{6}$/.test(value)) throw new UsageError('--run takes six hex digits.')
        o.run = value
      } else if (arg === '--browser') {
        if (!BROWSERS.includes(value))
          throw new UsageError(`--browser takes one of ${BROWSERS.join(', ')}.`)
        o.browser = value
      } else if (arg === '--parts') {
        if (!/^[1-9][0-9]?$/.test(value) || Number(value) > PARTS_MAX)
          throw new UsageError(`--parts takes a whole number from 1 to ${PARTS_MAX}.`)
        o.parts = Number(value)
      } else o[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value
    } else throw unknownArgument(arg)
  }
  if (!o.target) throw new UsageError('Choose --staging or --local.')
  if (o.run && !o.cleanup) throw new UsageError('--run is for --cleanup.')
  if (o.browser && o.target !== 'local') throw new UsageError('--browser is for --local.')
  o.browser ??= 'chromium'
  o.parts ??= PARTS
  return o
}

const isLoopback = (url) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)

/** The exact origin of a URL argument, or a usage error. */
function origin(value, what) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new UsageError(`${what} must be a URL.`)
  }
  if (url.origin !== value.replace(/\/$/, '')) throw new UsageError(`${what} must be an origin.`)
  return url
}

/** Whether `url` is a Convex site URL of `deployment`, with or without a
 *  region label. */
export const isSiteOf = (url, deployment) =>
  url.protocol === 'https:' &&
  url.hostname.endsWith('.convex.site') &&
  url.hostname.split('.')[0] === deployment

/** Resolves where the run goes, refusing production and anything that is
 *  not the explicitly selected staging or local target. It fails closed:
 *  staging needs QIVO_ENVIRONMENT=staging, a prod: key for a deployment the
 *  fixture CLI accepts and the app at preview.qivo.io. */
export function resolveConfig(o, env) {
  // Playwright's and Node's debug output would print secrets past redact()
  for (const name of ['DEBUG', 'PWDEBUG', 'DEBUG_FILE', 'NODE_DEBUG'])
    if (env[name]) throw new UsageError(`Unset ${name}: its debug output bypasses redaction.`)
  if (o.target === 'staging') {
    if (env.QIVO_ENVIRONMENT !== 'staging')
      throw new UsageError('--staging needs QIVO_ENVIRONMENT=staging from the staging helper.')
    let target
    try {
      target = resolveTarget({ target: 'staging', siteUrl: o.siteUrl }, env)
    } catch (error) {
      throw new UsageError(error.message)
    }
    if (!target.url || !target.deployment)
      throw new UsageError('The staging deployment URL is unknown.')
    const app = origin(target.siteUrl, 'The staging site URL')
    if (PRODUCTION_HOSTS.has(app.hostname) || app.origin !== STAGING_APP_ORIGIN)
      throw new UsageError(`The staging check runs against ${STAGING_APP_ORIGIN} only.`)
    const api = o.apiUrl
      ? origin(o.apiUrl, '--api-url')
      : new URL(target.url.replace(/\.convex\.cloud\/?$/, '.convex.site'))
    if (!isSiteOf(api, target.deployment) || PRODUCTION_HOSTS.has(api.hostname))
      throw new UsageError('The API origin must be the Convex site URL of the staging deployment.')
    return {
      target,
      appOrigin: app.origin,
      apiOrigin: api.origin,
      bypass: env.QIVO_STAGING_PROTECTION_BYPASS || undefined,
    }
  }
  if (['staging', 'production', 'demo'].includes(env.QIVO_ENVIRONMENT))
    throw new UsageError(`--local refuses QIVO_ENVIRONMENT=${env.QIVO_ENVIRONMENT}.`)
  for (const name of ['appUrl', 'convexUrl', 'apiUrl', 'deployment'])
    if (!o[name])
      throw new UsageError('--local needs --app-url, --convex-url, --api-url and --deployment.')
  const app = origin(o.appUrl, '--app-url')
  const convex = origin(o.convexUrl, '--convex-url')
  const api = origin(o.apiUrl, '--api-url')
  if (![app, convex, api].every(isLoopback) || app.protocol !== 'http:')
    throw new UsageError('--local takes loopback HTTP origins only.')
  return {
    target: { target: 'local', deployment: o.deployment, url: convex.origin, siteUrl: app.origin },
    appOrigin: app.origin,
    apiOrigin: api.origin,
    // A local run can stand behind a protection emulator to try the header.
    bypass: env.QIVO_STAGING_PROTECTION_BYPASS || undefined,
  }
}

/* --------------------------------------------------------------- output */

const secrets = new Set()

/** Remembers a secret so redact() removes it from every output line. */
function keep(secret) {
  if (typeof secret === 'string' && secret.length >= 6) secrets.add(secret)
  return secret
}

/** Removes known secrets and anything shaped like a credential, an OAuth
 *  code, a signed link or a bearer header from a line of output. */
export function redact(text, known = secrets) {
  let s = String(text)
  for (const value of known) s = s.split(value).join('[redacted]')
  return s
    .replace(/\bqv[a-z]_[A-Za-z0-9_\-.~]{6,}/g, (m) => `${m.slice(0, 4)}[redacted]`)
    .replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(
      /([?&#](?:code|state|code_verifier|refresh_token|access_token|token|sig|ott|t)=)[^&\s"']+/gi,
      '$1[redacted]',
    )
}

/** The run's tally: the number of steps that passed, the names of those
 *  that failed or were skipped and the requests sent twice. The tests read
 *  it. */
export const results = { pass: 0, fail: [], skip: [], retried: 0 }

function say(kind, id, message = '') {
  console.log(redact(`${kind.padEnd(5)}${id}${message ? `  ${message}` : ''}`))
}

/** A failed expectation. Its message is written by this script and is
 *  safe to print once redacted. */
class CheckError extends Error {}
/** Stops the main flow; cleanup still runs. */
class Abort extends Error {}

function fail(message) {
  throw new CheckError(message)
}
function expect(condition, message) {
  if (!condition) fail(message)
}
const short = (value) => {
  const text =
    typeof value === 'string' ? JSON.stringify(value) : (JSON.stringify(value) ?? 'undefined')
  return text.length > 160 ? `${text.slice(0, 157)}...` : text
}
function eq(actual, expected, what) {
  if (actual !== expected) fail(`${what}: expected ${short(expected)}, got ${short(actual)}`)
}
/** JSON with sorted keys, so two values compare whatever their key order. */
const canonical = (value) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  )
function same(actual, expected, what) {
  if (canonical(actual) !== canonical(expected))
    fail(`${what}: expected ${short(expected)}, got ${short(actual)}`)
}

/** The lines of a Playwright timeout's call log that say what it waited
 *  for and why the element could not be used. */
const WAITED = /^- waiting for (?:locator|getBy)\w*\(/
const HELD =
  /^- (?:element is not (?:visible|enabled|stable|editable)|element is inert|element is outside of the viewport|.{0,160} intercepts pointer events)$/

/** What a Playwright timeout waited for, from its message's call log: the
 *  element it looked for, a locator this script wrote, and the last reason
 *  the log gives for not using it. An element in the way is not quoted,
 *  since the log prints its markup, which can hold what the page shows.
 *  '' for any other error. */
export function waitedFor(error) {
  if (error?.name !== 'TimeoutError') return ''
  const lines = String(error.message ?? '')
    .split('\n')
    .map((line) => line.trim())
  const waited = lines.find((line) => WAITED.test(line))
  const held = lines.findLast((line) => HELD.test(line))
  return [
    waited?.slice(2, 302),
    held?.endsWith('intercepts pointer events')
      ? 'another element intercepts pointer events'
      : held?.slice(2),
  ]
    .filter(Boolean)
    .join(', ')
}

/** A short, redacted description of an unexpected error. Raw Playwright and
 *  fetch errors can carry URLs, so only their first line is kept, and of a
 *  timeout's call log what waitedFor takes. */
function describe(error) {
  if (error instanceof CheckError || error instanceof Abort) return error.message
  const first = String(error?.message ?? error).split('\n')[0]
  const waited = waitedFor(error)
  return `${error?.name ?? 'Error'}: ${first.slice(0, 200)}${waited ? ` (${waited})` : ''}`
}

/** The file name, without .png, of the picture a failed step `id` leaves
 *  under --shots: `failed-` and the id with each / as -. */
export const failedShot = (id) => `failed-${id.replaceAll('/', '-')}`

/** Set by the first Ctrl-C, SIGTERM or SIGHUP: the run stops before its
 *  next check and goes on to cleanup. A second signal exits at once. */
let interrupted = false

/** Runs one check and records PASS or FAIL. The run continues either way.
 *  After a signal it throws without running `fn`, unless `afterSignal`
 *  says the check undoes something the step must not leave behind, and
 *  `fn` that a signal stopped with an Abort throws it on, as no failure of
 *  its own. */
async function check(id, fn, { afterSignal = false } = {}) {
  if (interrupted && !afterSignal) throw new Abort('interrupted by a signal')
  try {
    const note = await fn()
    results.pass++
    say('PASS', id, typeof note === 'string' ? note : '')
    return true
  } catch (error) {
    if (interrupted && error instanceof Abort) throw error
    results.fail.push(id)
    say('FAIL', id, describe(error))
    // the app's page as the step left it, with --shots
    await shot(part().page, failedShot(id)).catch(() => {})
    return false
  }
}

/** Like check(), but a failure stops the main flow, because later steps
 *  depend on this one. Returns the step's value, which is never printed:
 *  it can be a secret. `note` is an optional safe status text. */
async function must(id, fn, note) {
  let value
  const ok = await check(id, async () => {
    value = await fn()
    return typeof note === 'function' ? note(value) : ''
  })
  if (!ok) throw new Abort(`${id} failed, so the run cannot continue`)
  return value
}

function skip(id, reason) {
  results.skip.push(id)
  say('SKIP', id, reason)
}

/** skip() for a probe in PROBES, which --require turns into a failure. */
function skipProbe(id, reason) {
  if (!cfg.require.has(id)) return skip(id, reason)
  results.fail.push(id)
  say('FAIL', id, `required, but ${reason}`)
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Polls `fn` until it answers true, for at most `ms`. */
async function until(fn, ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    if (await fn()) return true
    if (Date.now() > end) return false
    await sleep(500)
  }
}

/** `target.evaluate(fn, arg)` on a page or a locator, which fails after `ms`.
 *  Playwright gives an evaluation no timeout, so a call that never settles,
 *  such as a fetch that hangs in the page, would otherwise hold up the run
 *  and its cleanup. */
export async function evaluate(target, fn, arg, ms = 30_000) {
  let timer
  try {
    return await Promise.race([
      target.evaluate(fn, arg),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`a call in the page gave no answer in ${ms / 1000} s`)),
          ms,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** `promise`, or a failure that says `what` once `ms` have passed. For a
 *  wait Playwright gives no timeout, such as a download's file or a count
 *  on a page that no longer answers, which would otherwise hold up the run
 *  and its cleanup. */
export async function within(promise, ms, what) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(what)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------------------------------------------ times */

/** A record of where a run's time goes, which timeReport turns into the
 *  NOTE lines before its DONE line. Times are milliseconds since begin(). */
function timeRecorder() {
  let clock
  let t0
  let r
  const at = () => clock() - t0
  // the time during which one or more waits of one kind were open
  const gauge = () => ({ open: 0, since: 0, ms: 0 })
  const open = (g) => {
    if (g.open++ === 0) g.since = at()
  }
  const shut = (g) => {
    if (--g.open === 0) g.ms += at() - g.since
  }
  const move = (state, why) => {
    if (state.why === why) return
    if (state.why) state.ms[state.why] = (state.ms[state.why] ?? 0) + at() - state.since
    state.why = why
    state.since = at()
  }
  const stateOf = (map, key) => {
    if (!map.has(key)) map.set(key, { why: null, since: 0, ms: {} })
    return map.get(key)
  }
  const profileOf = (name) => {
    if (!r.profiles.has(name)) r.profiles.set(name, { requests: 0, waits: 0, ms: 0, span: gauge() })
    return r.profiles.get(name)
  }
  const stretch = () => r.stretches.at(-1)?.name ?? 'run'
  const recorder = {
    /** Starts afresh, with `now` answering the time in milliseconds. */
    begin(now = () => Date.now()) {
      clock = now
      t0 = clock()
      r = {
        stretches: [],
        steps: [],
        queued: new Map(),
        idle: new Map(),
        profiles: new Map(),
        retries: new Map(),
      }
    },
    /** Starts the run's stretch `name`, which lasts until the next starts. */
    stretch(name) {
      r.stretches.push({ name, start: at() })
    },
    /** Says why plan step `name` waits to start: for steps it needs
     *  ('needs'), for a claim ('claim') or for a free part ('part'), or
     *  null once it waits no more. */
    queued(name, why) {
      move(stateOf(r.queued, name), why)
    },
    /** Says whether part number `part` stands idle while steps wait. */
    idle(part, idle) {
      move(stateOf(r.idle, part), idle ? 'idle' : null)
    },
    /** Ends every wait to start and every idle time now, for a plan that
     *  starts no more steps. */
    endWaits() {
      for (const state of [...r.queued.values(), ...r.idle.values()]) move(state, null)
    },
    /** Starts plan step `name`, and answers its record for ended and wait. */
    started(name) {
      recorder.queued(name, null)
      const step = {
        name,
        stretch: stretch(),
        start: at(),
        end: undefined,
        queued: r.queued.get(name).ms,
        during: { claim: gauge(), pace: gauge(), retry: gauge() },
      }
      r.steps.push(step)
      return step
    },
    ended(step) {
      step.end = at()
    },
    /** Counts a request that pace() let profile `name` send. */
    request(name) {
      profileOf(name).requests++
    },
    /** Starts a wait of `kind` in plan step `step` (started), if any:
     *  'claim', 'pace' for profile `name`, or 'retry' after a 429. Answers
     *  the function that ends it. */
    wait(kind, step, name) {
      const since = at()
      const g = step?.during[kind]
      const p = kind === 'pace' ? profileOf(name) : undefined
      if (g) open(g)
      if (p) open(p.span)
      return () => {
        if (g) shut(g)
        if (p) {
          shut(p.span)
          p.waits++
          p.ms += at() - since
        }
        if (kind === 'retry') {
          const where = step?.name ?? stretch()
          r.retries.set(where, (r.retries.get(where) ?? 0) + at() - since)
        }
      }
    },
    /** The times so far, as timeReport takes them. */
    snapshot() {
      return {
        end: at(),
        stretches: r.stretches.map((s) => ({ ...s })),
        steps: r.steps.map((s) => ({
          name: s.name,
          stretch: s.stretch,
          start: s.start,
          end: s.end,
          queued: { needs: 0, part: 0, claim: 0, ...s.queued },
          during: { claim: s.during.claim.ms, pace: s.during.pace.ms, retry: s.during.retry.ms },
        })),
        pace: Object.fromEntries(
          [...r.profiles].map(([name, p]) => [
            name,
            { requests: p.requests, waits: p.waits, ms: p.ms, span: p.span.ms },
          ]),
        ),
        idle: Object.fromEntries([...r.idle].map(([part, s]) => [part, s.ms.idle ?? 0])),
        retries: Object.fromEntries(r.retries),
      }
    },
  }
  recorder.begin()
  return recorder
}

export const times = timeRecorder()

/**
 * The NOTE lines, each [id, message], that say where a run's time went,
 * from `t`, a snapshot of its times (timeRecorder), in whole seconds since
 * the run's start: `times`, each stretch of the run and the plan step that
 * ended last in it; `times/parts`, how long each part stood idle while
 * steps waited to start; `times/pace`, each profile's requests and their
 * waits in pace(), in all and as time of the run during which one or more
 * waited; `times/rate-limit`, the waits after a 429, by step or stretch;
 * and `times/longest`, the `top` longest plan steps, longest first, each
 * with when it ran and what it waited for before it started and while it
 * ran. A wait under half a second is left out.
 */
export function timeReport(t, top = 10) {
  const s = (ms) => Math.round(ms / 1000)
  // from the rounded ends, so that the seconds shown add up
  const span = (from, to) => s(to) - s(from)
  const lasting = (step) => step.end - step.start
  const listed = (waits) =>
    waits
      .filter(([, ms]) => s(ms) > 0)
      .map(([what, ms]) => `${s(ms)} s ${what}`)
      .join(', ')
  const stretches = t.stretches.map((stretch, i) => {
    const end = t.stretches[i + 1]?.start ?? t.end
    const last = t.steps
      .filter((step) => step.stretch === stretch.name)
      .toSorted((a, b) => b.end - a.end)[0]
    return `${stretch.name} ${span(stretch.start, end)} s${last ? ` (${last.name} ended last)` : ''}`
  })
  const lines = [['times', `${stretches.join(', ')}; ${s(t.end)} s in all`]]
  const idle = Object.entries(t.idle)
  if (idle.length > 0)
    lines.push([
      'times/parts',
      `idle while steps waited to start: ${idle.map(([part, ms]) => `part ${part} ${s(ms)} s`).join(', ')}`,
    ])
  const profiles = Object.entries(t.pace).toSorted(([a], [b]) => (a < b ? -1 : 1))
  if (profiles.length > 0)
    lines.push([
      'times/pace',
      profiles
        .map(
          ([name, p]) =>
            `${name} ${p.requests} requests, ${p.waits ? `${p.waits} waited, ${s(p.ms)} s in all within ${s(p.span)} s of the run` : 'none waited'}`,
        )
        .join('; '),
    ])
  const retries = Object.entries(t.retries)
  if (retries.length > 0)
    lines.push([
      'times/rate-limit',
      `waited after a 429: ${retries.map(([where, ms]) => `${where} ${s(ms)} s`).join(', ')}`,
    ])
  const longest = t.steps.toSorted((a, b) => lasting(b) - lasting(a) || a.start - b.start)
  for (const step of longest.slice(0, top)) {
    const { queued: q, during: d } = step
    const waits = [
      [
        'waited to start',
        listed([
          ['for steps it needs', q.needs],
          ['for a claim', q.claim],
          ['for a free part', q.part],
        ]),
      ],
      [
        'while running',
        listed([
          ['for a claim', d.claim],
          ['in pace', d.pace],
          ['after a 429', d.retry],
        ]),
      ],
    ]
      .filter(([, text]) => text)
      .map(([when, text]) => `${when} ${text}`)
    lines.push([
      'times/longest',
      `${step.name}  ${s(step.start)}-${s(step.end)} s, ${span(step.start, step.end)} s; ${waits.join('; ') || 'no waits'}`,
    ])
  }
  return lines
}

/* ------------------------------------------------------------------ parts */

/** How many parts take the run's steps side by side, each with a browser
 *  page of its own, unless --parts names another count. */
export const PARTS = 4

/** The most parts --parts takes. */
export const PARTS_MAX = 8

/** The step that runs now and its part: `step`, its entry in the plan,
 *  `part`, the part's browser context and page, `claim`, what the step
 *  holds and shares (runPlan), `acquire`, the plan's way to claim more
 *  while the step runs, and `timing`, its record in the run's times. */
const stepStore = new AsyncLocalStorage()

/** The part that signs in, sets up, archives and cleans up, and whose page
 *  is one of the parts a plan takes. */
const mainPart = { context: undefined, page: undefined, open: new Set() }

/** The part of the step that calls it, else the main part. */
export const part = () => stepStore.getStore()?.part ?? mainPart

/** What is wrong with `plan`, a list of steps runPlan takes, as lines: a
 *  name that comes twice, a step that runs after a step that does not come
 *  before it, and a claim that is not a list of names. Empty when nothing
 *  is. */
export function planProblems(plan) {
  const problems = []
  const before = new Set()
  for (const step of plan) {
    if (before.has(step.name)) problems.push(`${step.name} comes twice`)
    for (const name of step.after ?? [])
      if (!before.has(name))
        problems.push(`${step.name} runs after ${name}, which does not come before it`)
    for (const kind of ['holds', 'shares'])
      if (!(step[kind] ?? []).every((name) => typeof name === 'string' && name !== ''))
        problems.push(`${step.name} ${kind} something that is not a name`)
    before.add(step.name)
  }
  return problems
}

/** Whether two claims on the run's shared state, each `{ holds, shares,
 *  alone }`, keep their steps from running at the same time: one runs
 *  alone, or one holds a name the other holds or shares. */
function clash(a, b) {
  if (a.alone || b.alone) return true
  const touches = (claim, name) =>
    (claim.holds ?? []).includes(name) || (claim.shares ?? []).includes(name)
  return (
    (a.holds ?? []).some((name) => touches(b, name)) ||
    (b.holds ?? []).some((name) => touches(a, name))
  )
}

/**
 * Runs the steps of `plan` in `parts`, side by side. Each step is
 * `{ name, fn, after, holds, shares, alone }` (planProblems), and runs in
 * the part it starts in, which part() answers. A step starts once every
 * step its `after` names has ended, passed or failed, and while its claim
 * clashes with no running step's (clash). Steps start in the plan's order.
 * A step whose `after` has ended but whose claim clashes keeps every later
 * step that clashes with it from starting, so a step that holds what many
 * steps share gets its turn, except a step that runs alone, which starts
 * once nothing runs. A running step can claim more (holding, sharing).
 * Once `stopped()` answers true no step starts. An error a step throws,
 * such as the Abort of a failed must(), also stops the plan: the running
 * steps end, and then the first such error is thrown, an unexpected one
 * before an Abort. A plan that stopped before all its steps started
 * throws an Abort too, as check() does after a signal. With one part the
 * steps run one at a time in the plan's order. `prepare(part, step)`, when
 * given, runs in the step's part right before it, and the step waits for
 * it when it answers a promise. `release(part, step)`, when given, runs in
 * the step's part once the step ended, passed or failed, before its claims
 * go and before the part takes another step. The run's times (timeRecorder)
 * get each step's start and end, why each step waits to start, its waits
 * for claims while it runs, and how long each part stands idle while steps
 * wait to start.
 */
export async function runPlan(plan, parts, { stopped = () => false, prepare, release } = {}) {
  const problems = planProblems(plan)
  if (problems.length > 0) throw new Error(`the run's plan is wrong: ${problems.join('; ')}`)
  const ended = new Set()
  const started = new Set()
  const running = new Map()
  // claims steps asked for while they run, which no new step may clash with
  const asked = new Set()
  let failure = null
  let wake
  let changed
  const renew = () => {
    changed = new Promise((done) => {
      wake = done
    })
  }
  renew()
  const change = () => {
    wake()
    renew()
  }
  const acquire = (own, timing) => async (kind, names) => {
    const want = { holds: kind === 'holds' ? names : [], shares: kind === 'shares' ? names : [] }
    asked.add(want)
    // the steps it now keeps from starting wait for a claim; once given, the
    // claim keeps the same steps back until its release wakes the loop
    noteWaits()
    let waited
    try {
      while ([...running.values()].some((r) => r.claim !== own && clash(r.claim, want))) {
        waited ??= times.wait('claim', timing)
        await changed
      }
    } finally {
      asked.delete(want)
      waited?.()
    }
    own[kind].push(...names)
    return () => {
      for (const name of names) own[kind].splice(own[kind].indexOf(name), 1)
      change()
    }
  }
  const start = (step, p) => {
    started.add(step.name)
    const timing = times.started(step.name)
    const claim = {
      holds: [...(step.holds ?? [])],
      shares: [...(step.shares ?? [])],
      alone: step.alone === true,
    }
    running.set(p, { claim })
    stepStore
      .run({ step, part: p, claim, acquire: acquire(claim, timing), timing }, async () => {
        // awaited only when it has work, so a step that claims more as it
        // starts does so before the plan starts the next step
        const ready = prepare?.(p, step)
        if (ready) await ready
        try {
          return await step.fn()
        } finally {
          await release?.(p, step)
        }
      })
      .catch((error) => {
        if (failure === null || (failure instanceof Abort && !(error instanceof Abort)))
          failure = error
      })
      .finally(() => {
        times.ended(timing)
        running.delete(p)
        ended.add(step.name)
        change()
      })
  }
  // why each step that has not started waits, by the rules of the loop
  // below, so the two change together: for steps it needs, else for a
  // claim, as a running or asking step or an earlier step waiting for a
  // claim clashes with it, else for a free part
  const noteWaits = () => {
    const open = failure === null && !stopped()
    const claims = [...[...running.values()].map((r) => r.claim), ...asked]
    let waits = false
    for (const step of plan) {
      if (started.has(step.name)) continue
      let why = null
      if (open) {
        waits = true
        if (!(step.after ?? []).every((name) => ended.has(name))) why = 'needs'
        else if (step.alone ? running.size > 0 : claims.some((c) => clash(step, c))) why = 'claim'
        else why = 'part'
        if (why === 'claim' && !step.alone) claims.push(step)
      }
      times.queued(step.name, why)
    }
    for (const [i, p] of parts.entries()) times.idle(i + 1, waits && !running.has(p))
  }
  for (;;) {
    if (failure === null && !stopped()) {
      const waiting = []
      for (const step of plan) {
        const free = parts.find((p) => !running.has(p))
        if (free === undefined) break
        if (started.has(step.name) || !(step.after ?? []).every((name) => ended.has(name))) continue
        if (step.alone) {
          if (running.size === 0) start(step, free)
          continue
        }
        const claims = [...[...running.values()].map((r) => r.claim), ...asked, ...waiting]
        if (claims.some((claim) => clash(step, claim))) waiting.push(step)
        else start(step, free)
      }
    }
    noteWaits()
    if (running.size === 0) break
    await changed
  }
  if (failure !== null) throw failure
  if (started.size < plan.length) throw new Abort('interrupted by a signal')
}

/** Runs `fn` while the calling step of a plan holds `names` too (runPlan),
 *  once no other running step holds or shares one of them, for a step that
 *  needs a thing whole only for part of its time. Outside a plan it runs
 *  `fn` at once. */
export const holding = (names, fn) => claimWhile('holds', names, fn)

/** Runs `fn` while the calling step of a plan shares `names` too, once no
 *  other running step holds one of them (holding). */
export const sharing = (names, fn) => claimWhile('shares', names, fn)

/** Makes the calling step of a plan hold or share (`kind`) `names` too,
 *  as holding and sharing do, until it awaits the answered function, for a
 *  stretch that no one function wraps. A stretch that claimed Nora's
 *  preferences ends with its part's page blank (leavePart) when the step
 *  does not claim them otherwise (claimsPrefs), as the app on the page
 *  saves them. Outside a plan it answers a function that does nothing. */
async function claim(kind, names) {
  const store = stepStore.getStore()
  if (!store) return async () => {}
  const release = await store.acquire(kind, names)
  return async () => {
    try {
      if (names.includes(SHARED.prefs)) {
        const left = [...store.claim[kind]]
        left.splice(left.indexOf(SHARED.prefs), 1)
        if (!claimsPrefs({ ...store.claim, [kind]: left })) await leavePart(store.part, store.step)
      }
    } finally {
      release()
    }
  }
}

async function claimWhile(kind, names, fn) {
  const release = await claim(kind, names)
  try {
    return await fn()
  } finally {
    await release()
  }
}

/* ------------------------------------------------------------ HTTP clients */

let cfg
const windows = new Map()

/** Keeps each profile under RATE_BUDGET requests in any 60 seconds, which
 *  with RATE_BUDGET's margin also keeps it under the deployment's fixed
 *  minute window. */
export async function pace(profile) {
  let waited
  for (;;) {
    const now = Date.now()
    const recent = (windows.get(profile) ?? []).filter((t) => now - t < 60_000)
    if (recent.length < RATE_BUDGET) {
      recent.push(now)
      windows.set(profile, recent)
      times.request(profile)
      waited?.()
      return
    }
    windows.set(profile, recent)
    waited ??= times.wait('pace', stepStore.getStore()?.timing, profile)
    await sleep(60_000 - (now - recent[0]) + 100)
  }
}

/** The MCP tools that only read (their registry access is read), whose
 *  calls are safe to send twice. */
const READ_TOOLS = new Set([
  'get_me',
  'get_project',
  'get_task',
  'get_workload',
  'list_comments',
  'list_inbox',
  'list_labels',
  'list_project_related',
  'list_project_users',
  'list_projects',
  'list_task_activity',
  'list_task_related',
  'list_tasks',
  'list_team_members',
  'list_teams',
  'list_users',
])

/** A request that never follows a redirect. Request bodies carry OAuth codes,
 *  verifiers and refresh tokens, and Node's fetch drops the Authorization
 *  header on a cross-origin redirect but still sends the body, so every
 *  request refuses a redirect instead. It ends after `timeoutMs`, reading
 *  the body included, so a stalled request cannot hold up a stop or the
 *  cleanup. The error names no URL. */
export async function request(url, init = {}, timeoutMs = 120_000) {
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    if (/redirect/i.test(String(error?.cause?.message ?? error?.message)))
      fail('a request was answered with a redirect, which this check never follows')
    if (error?.name === 'TimeoutError')
      throw new Error(`network error: no answer in ${timeoutMs / 1000} s`, { cause: error })
    const code = error?.cause?.code
    throw new Error(`network error${code ? ` ${code}` : ''}`, { cause: error })
  }
}

/** How many milliseconds send() waits before it sends a request again after
 *  a 429 at most, after a read's server or network error, and after a write
 *  conflict or time out. Tests lower them. */
export const WAITS = { rateLimit: 61_000, readRetry: 2_000, conflictRetry: 1_000 }

/** The milliseconds to wait after a 429 whose Retry-After header is
 *  `header`: the seconds it names, which are those left in the server's
 *  minute, plus one, or WAITS.rateLimit when it names no whole number of
 *  seconds from 1 to 60. */
export function rateLimitWait(header) {
  const seconds = header === null || header.trim() === '' ? Number.NaN : Number(header)
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= 60
    ? (seconds + 1) * 1000
    : WAITS.rateLimit
}

/** One authenticated request. A 429 waits once, for its Retry-After seconds
 *  and one more (rateLimitWait), at most WAITS.rateLimit (61 seconds). That
 *  happens only when something else uses the same profile at the same time,
 *  the deployment's own limit is reached, or a profile posts more than
 *  LIMITS.commentRate.max comments on one task in 60 seconds, the comment
 *  posting rate, whose Retry-After is the seconds until its oldest post
 *  there stops counting. A read that answers a
 *  server error (5xx) or fails on the network is sent once more after
 *  WAITS.readRetry (two seconds), with a NOTE, because a read changes
 *  nothing. A write answered with the 503 of a write conflict or time out,
 *  which changed nothing, is sent once more after WAITS.conflictRetry (a
 *  second). Any other server error of a write is reported as it is. */
export async function send(profile, url, init, { read = false } = {}) {
  let retried = false
  let waited = false
  const again = async (why) => {
    retried = true
    results.retried++
    say('NOTE', 'server-error', `a read ${why}; sending it once more`)
    await sleep(WAITS.readRetry)
  }
  for (;;) {
    await pace(profile)
    let response
    try {
      response = await request(url, init)
    } catch (error) {
      if (!read || retried || error instanceof CheckError) throw error
      await again(`hit a ${error.message}`)
      continue
    }
    if (response.status === 429 && !waited) {
      waited = true
      const wait = Math.min(WAITS.rateLimit, rateLimitWait(response.headers.get('Retry-After')))
      say('NOTE', 'rate-limit', `${profile} hit a rate limit; waiting ${wait / 1000} seconds`)
      await response.arrayBuffer().catch(() => {})
      const waitEnds = times.wait('retry', stepStore.getStore()?.timing)
      await sleep(wait)
      waitEnds()
      continue
    }
    if (response.status >= 500 && read && !retried) {
      await response.arrayBuffer().catch(() => {})
      await again(`answered HTTP ${response.status}`)
      continue
    }
    if (response.status === 503 && !read && !retried) {
      const error = await response
        .clone()
        .json()
        .then((body) => body?.error)
        .catch(() => null)
      if (changedNothing(error)) {
        await response.arrayBuffer().catch(() => {})
        retried = true
        results.retried++
        say(
          'NOTE',
          'write-conflict',
          error === WRITE_TIMEOUT
            ? 'a write ran out of time and changed nothing; sending it once more'
            : 'a write conflicted and changed nothing; sending it once more',
        )
        await sleep(WAITS.conflictRetry)
        continue
      }
    }
    return response
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** A REST request as `cred`. `raw` sends `body` as given. */
async function rest(cred, method, path, body, { raw = false } = {}) {
  const headers = { Authorization: `Bearer ${cred.secret}` }
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = raw ? body : JSON.stringify(body)
  }
  const response = await send(
    cred.profile,
    `${cfg.apiOrigin}/v1${path}`,
    { method, headers, body: payload },
    { read: method === 'GET' },
  )
  const text = await response.text()
  return { status: response.status, json: parseJson(text), headers: response.headers }
}

let rpcId = 0

/** The JSON-RPC request body of one MCP call. The modern leg carries the
 *  2026-07-28 envelope; the legacy leg is a 2025-era request. */
function rpcBody(method, params, legacy = false) {
  const p = { ...params }
  if (!legacy)
    p._meta = {
      'io.modelcontextprotocol/protocolVersion': MCP_VERSION,
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'qivo-staging-check', version: '1' },
    }
  return { jsonrpc: '2.0', id: ++rpcId, method, params: p }
}

/** One MCP JSON-RPC request. The legacy leg answers with SSE framing. */
async function mcp(cred, method, params, { legacy = false, bodyText } = {}) {
  const headers = {
    Authorization: `Bearer ${cred.secret}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  if (!legacy) {
    headers['Mcp-Method'] = method
    if (method === 'tools/call') headers['Mcp-Name'] = params.name
  }
  const read =
    bodyText === undefined &&
    (method === 'tools/list' || (method === 'tools/call' && READ_TOOLS.has(params.name)))
  const response = await send(
    cred.profile,
    cfg.mcpUrl,
    {
      method: 'POST',
      headers,
      body: bodyText ?? JSON.stringify(rpcBody(method, params, legacy)),
    },
    { read },
  )
  const text = await response.text()
  const data = text.startsWith('event:')
    ? text
        .split('\n')
        .find((l) => l.startsWith('data: '))
        ?.slice(6)
    : text
  return { status: response.status, headers: response.headers, json: parseJson(data ?? '') }
}

/** Calls an MCP tool. `data` is the parsed result of a successful call. */
async function tool(cred, name, args = {}, opts = {}) {
  const r = await mcp(cred, 'tools/call', { name, arguments: args }, opts)
  const result = r.json?.result
  const text = result?.content?.[0]?.text
  const isError = result?.isError === true
  return {
    status: r.status,
    headers: r.headers,
    json: r.json,
    isError,
    text,
    data: result && !isError ? parseJson(text) : null,
  }
}

/** A successful tool call's data, or a check failure naming the tool. */
async function toolOk(cred, name, args) {
  const r = await tool(cred, name, args)
  expect(r.status === 200, `${name}: HTTP ${r.status}`)
  expect(r.json?.result && !r.isError, `${name} refused: ${short(r.text ?? r.json?.error)}`)
  return r.data
}

/** A refused tool call's sentence, or a check failure. */
async function toolRefusal(cred, name, args) {
  const r = await tool(cred, name, args)
  expect(r.status === 200 && r.isError, `${name} was not refused: HTTP ${r.status}, a result`)
  return r.text
}

/** A successful REST response's JSON. */
async function restOk(cred, method, path, body, status = method === 'POST' ? 201 : 200) {
  const r = await rest(cred, method, path, body)
  if (r.status !== status)
    fail(
      `${method} ${path.split('?')[0]}: expected ${status}, got ${r.status} ${short(r.json?.error)}`,
    )
  return r.json
}

/** A REST refusal with `status` and the exact `sentence`. */
async function restRefusal(cred, method, path, body, status, sentence) {
  const r = await rest(cred, method, path, body)
  expect(
    r.status === status && r.json?.error === sentence,
    `${method} ${path.split('?')[0]}: wanted ${status} ${short(sentence)}, got ${r.status} ${short(r.json?.error)}`,
  )
}

/** A GET that must answer 200. A server failure is tried twice more, so a
 *  cleanup read never takes a failed answer for an empty list. */
async function readOk(cred, path) {
  for (let attempt = 0; ; attempt++) {
    const r = await rest(cred, 'GET', path)
    if (r.status === 200) return r.json
    if (r.status < 500 || attempt >= 2)
      fail(`GET ${path.split('?')[0]}: HTTP ${r.status} ${short(r.json?.error)}`)
    await sleep(2000)
  }
}

/** The most pages a check reads of one task list, so a next_cursor that
 *  never ends fails the check instead of holding up the run. */
export const TASK_PAGES_MAX = 200

/** The people of an organization at the design size, agents and
 *  invitations included, which the workload checks page through. */
export const WORKLOAD_PEOPLE = 1000

/** The most pages a workload check reads, at any page size. A page can
 *  end before `limit` people once busy people spend the call's room, or
 *  list none, but it always reads the first person after its cursor
 *  (convex/planning.ts workloadPage), so every page moves on by one person
 *  at least. A page for each person of an organization at the design size,
 *  and two more, so a correct deployment never fails it and a next_cursor
 *  that never ends still fails the check. */
export const WORKLOAD_PAGES_MAX = WORKLOAD_PEOPLE + 2

/**
 * Every row of one REST or MCP list that pages with a cursor, read page by
 * page. `read(cursor)` answers the page after `cursor`, or the first page
 * for null. Each page must be `{next_cursor, <field>}`, and paging goes on
 * until next_cursor is null, because a page can hold fewer than `limit`
 * rows, or none, while it is set. `what` names the list in a failure.
 * Fails on any other answer and past `most` pages.
 */
export async function listPages(read, what, field, most = TASK_PAGES_MAX) {
  const rows = []
  let cursor = null
  for (let n = 0; n < most; n++) {
    const page = await read(cursor)
    expect(
      Array.isArray(page?.[field]) &&
        (page.next_cursor === null || typeof page.next_cursor === 'string'),
      `${what} answered no {next_cursor, ${field}} page`,
    )
    rows.push(...page[field])
    if (page.next_cursor === null) return rows
    cursor = page.next_cursor
  }
  fail(`${what} still had a next_cursor after ${most} pages`)
}

/** Every task of one REST or MCP task list, active or archived
 *  (listPages over `tasks`). */
export const taskPages = (read, what) => listPages(read, what, 'tasks')

/** Every row of a REST or MCP list that pages with a cursor (listPages
 *  over `field`, at most `most` pages). A next_cursor equal to the cursor
 *  the page was read with fails at once. Every page moves on, and a cursor
 *  that names the same position seals to the same text
 *  (convex/lib/archiveCursorSeal.ts), so that answer means a stuck list. */
export const movingPages = (read, what, field, most) =>
  listPages(
    async (cursor) => {
      const page = await read(cursor)
      expect(
        cursor === null || page?.next_cursor !== cursor,
        `${what} answered the cursor it was read with as its next_cursor`,
      )
      return page
    },
    what,
    field,
    most,
  )

/** Every person of the REST or MCP workload (movingPages over `people`, at
 *  most WORKLOAD_PAGES_MAX pages). */
export const workloadPeople = (read, what) => movingPages(read, what, 'people', WORKLOAD_PAGES_MAX)

/** The most pages a check reads of a user, label, team or member list at
 *  `limit` rows a page, the pages of an organization's people at the design
 *  size (WORKLOAD_PEOPLE) and two more. Each page reads its first row
 *  whatever its read budget says (convex/lib/listCursor.ts namedListPage),
 *  and these lists' rows are few beside that budget, so a correct
 *  deployment never fails it and a next_cursor that never ends still fails
 *  the check. */
export const peoplePagesMax = (limit) => Math.ceil(WORKLOAD_PEOPLE / limit) + 2

/** The projects of an organization at the design size, live and archived,
 *  top-level and sub-projects, which the project list checks page
 *  through. */
export const PROJECTS_MAX = 2000

/** The most pages a check reads of a project list at `limit` rows a page,
 *  the pages of PROJECTS_MAX projects and two more. Each page reads its
 *  first row whatever its read budget says (convex/machine/projects.ts
 *  projectPage), so a correct deployment never fails it and a next_cursor
 *  that never ends still fails the check. */
export const projectPagesMax = (limit) => Math.ceil(PROJECTS_MAX / limit) + 2

/** The most pages of 200 a check reads to take in a whole Inbox, so a
 *  next_cursor that never ends fails the check instead of holding up the
 *  run. */
export const INBOX_PAGES_MAX = TASK_PAGES_MAX

/** Every item of one Inbox, `read(cursor)` answering the page of 200 after
 *  `cursor` (movingPages over `items`, at most INBOX_PAGES_MAX pages), with
 *  how many pages that took. */
export async function inboxWhole(read, what) {
  let pages = 0
  const items = await movingPages(
    (cursor) => {
      pages += 1
      return read(cursor)
    },
    what,
    'items',
    INBOX_PAGES_MAX,
  )
  return { items, pages }
}

/** The most pages a walk of the Inbox `whole` took in reads at a smaller
 *  limit: one for each item, one for each page of 200, and two more. A
 *  page ends short or empty where its read budget ran out among items the
 *  caller cannot see, and a walk at any limit meets at most as many of
 *  those as the pages of 200 did, since each of its pages starts with the
 *  whole budget. */
export const inboxPagesMax = (whole) => whole.items.length + whole.pages + 2

/** `path` with the query parameters of `q` that are set, URL-encoded. */
export const withQuery = (path, q) => {
  const set = Object.entries(q).filter(([, value]) => value !== undefined && value !== null)
  if (!set.length) return path
  const query = set.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')
  return `${path}${path.includes('?') ? '&' : '?'}${query}`
}

/** The search a sweep for `tag` sends the user, label and team lists: the
 *  run's tag, or for any run's tag (TAG_ANY) the prefix they share. The
 *  sweep still keeps only the rows hasTag names. */
export const searchOf = (tag) => (typeof tag === 'string' ? tag : TAG_PREFIX)

/** `path`, a REST task list query, with `cursor` added unless it is null. */
const withCursor = (path, cursor) =>
  cursor === null ? path : `${path}&cursor=${encodeURIComponent(cursor)}`

/** Every row under `field` of the REST list `path` (`/users`, `/labels`,
 *  `/teams`, `/teams/{id}/members` or `/projects`), with `search` when it
 *  is set, in pages of `limit`, each read with readOk, so a cleanup read
 *  never takes a failed answer for an empty list, at most `most` pages. */
const restRows = (cred, path, field, { search, limit = 200, most = peoplePagesMax(limit) } = {}) =>
  movingPages(
    (cursor) => readOk(cred, withQuery(path, { search, limit, cursor })),
    `GET /v1${path.split('?')[0]}`,
    field,
    most,
  )

/** Every row under `field` of the MCP list tool `name` for `args`, at most
 *  `most` pages. */
const mcpRows = (cred, name, field, args = {}, most = peoplePagesMax(args.limit ?? 50)) =>
  movingPages(
    (cursor) => toolOk(cred, name, cursor === null ? args : { ...args, cursor }),
    name,
    field,
    most,
  )

/** Every project of REST GET /v1/projects on one side of the archive,
 *  with `search` when it is set, a page of 200 at a time. */
const projectRows = (cred, { archived = false, search } = {}) =>
  restRows(cred, archived ? '/projects?archived=true' : '/projects', 'projects', {
    search,
    most: projectPagesMax(200),
  })

/** Every milestone of project `ref`'s top-level project over REST, a page
 *  of 200 at a time (GET /v1/projects/{ref}/milestones). */
const projectMilestones = (cred, ref) => restRows(cred, `/projects/${ref}/milestones`, 'milestones')

/** Every user (`users`) or team (`teams`) grant of project `ref` over
 *  REST, a page of 200 at a time (GET /v1/projects/{ref}/access/users or
 *  /access/teams). */
const projectGrants = (cred, ref, kind) =>
  restRows(
    cred,
    `/projects/${ref}/access/${kind}`,
    kind === 'users' ? 'user_grants' : 'team_grants',
  )

/** projectRows over MCP list_projects. */
const mcpProjectRows = (cred, { archived = false, search } = {}) =>
  mcpRows(
    cred,
    'list_projects',
    'projects',
    { ...(archived ? { archived: true } : {}), ...(search ? { search } : {}), limit: 200 },
    projectPagesMax(200),
  )

/** Every file of `task` over REST, a page at a time
 *  (GET /v1/tasks/{ref}/attachments), each page read with readOk. */
const taskFiles = (cred, task) => restRows(cred, `/tasks/${task.key}/attachments`, 'attachments')

/** Every file of `task` over MCP: get_task's first page, which for the
 *  run's few files is the whole list, then list_task_related's pages past
 *  its cursor, if any. */
async function mcpTaskFiles(cred, task) {
  const read = await toolOk(cred, 'get_task', { ref: task.key })
  if (read.attachments_next_cursor === null) return read.attachments
  expect(
    typeof read.attachments_next_cursor === 'string',
    'get_task answered no attachments_next_cursor',
  )
  return [
    ...read.attachments,
    ...(await mcpRows(cred, 'list_task_related', 'attachments', {
      ref: task.key,
      list: 'attachments',
      limit: 200,
      cursor: read.attachments_next_cursor,
    })),
  ]
}

/** Fails unless `page` is one page of a list, `{next_cursor, <field>}`. */
function expectPage(page, field, what) {
  expect(
    Array.isArray(page?.[field]) &&
      (page.next_cursor === null || typeof page.next_cursor === 'string'),
    `${what} answered no {next_cursor, ${field}} page`,
  )
}

/** Every task the REST task list `path` (`/tasks?…`) holds, each page read
 *  with restOk. */
const restTasks = (cred, path) =>
  taskPages((cursor) => restOk(cred, 'GET', withCursor(path, cursor)), 'GET /v1/tasks')

/** Every task MCP list_tasks holds for `args`. */
const mcpTasks = (cred, args) =>
  taskPages(
    (cursor) => toolOk(cred, 'list_tasks', cursor === null ? args : { ...args, cursor }),
    'list_tasks',
  )

/** The MCP schema refusal text for `tool`. */
const schemaText = (name, issues) =>
  `Input validation error: Invalid arguments for tool ${name}: ${issues}`

/* --------------------------------------------------------- refusal checks */

const restOutcome = (r, status, sentence) => ({
  ok: r.status >= 200 && r.status < 300,
  matches: r.status === status && r.json?.error === sentence,
  seen: `${r.status} ${short(r.json?.error)}`,
  want: `${status} ${short(sentence)}`,
})
const toolOutcome = (r, sentence) => ({
  ok: r.status === 200 && !!r.json?.result && !r.isError,
  matches: r.status === 200 && r.isError && r.text === sentence,
  // a result can hold links and tickets, so only a refusal's text is shown
  seen: r.isError ? `${r.status} isError ${short(r.text)}` : `${r.status} a result`,
  want: `isError ${short(sentence)}`,
})
const scopeOutcome = (r) => ({
  ok: r.status === 200 && !!r.json?.result && !r.isError,
  matches:
    r.status === 403 &&
    r.json?.error === 'insufficient_scope' &&
    (r.headers.get('www-authenticate') ?? '').includes('error="insufficient_scope"') &&
    (r.headers.get('www-authenticate') ?? '').includes('scope="qivo:read qivo:write"'),
  seen: `${r.status} ${short(r.json?.error)}`,
  want: '403 insufficient_scope with a scope="qivo:read qivo:write" challenge',
})
const mcp401Outcome = (r, sentence) => ({
  ok: r.status === 200,
  matches:
    r.status === 401 &&
    r.json?.error === sentence &&
    (r.headers.get('www-authenticate') ?? '').startsWith('Bearer'),
  seen: `${r.status} ${short(r.json?.error)}`,
  want: `401 ${short(sentence)}`,
})

/** A refusal check. Normally the call must be refused with the documented
 *  status and sentence. When its group is inverted the call is expected to
 *  succeed instead, so a correct deployment makes the check fail. */
async function refused(id, group, call) {
  const inverted = cfg.invert.has(group)
  await check(`${id}${inverted ? ' (inverted)' : ''}`, async () => {
    const outcome = await call()
    if (inverted) expect(outcome.ok, `inverted expectation: wanted success, got ${outcome.seen}`)
    else expect(!outcome.ok && outcome.matches, `wanted ${outcome.want}, got ${outcome.seen}`)
  })
}

/* ------------------------------------------------------------------ OAuth */

let oauth

/** Whether `value` is on the API: its origin, or on staging the same
 *  deployment's Convex site under another spelling, such as with or without
 *  a region label. */
function onApi(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    url.origin === cfg.apiOrigin ||
    (cfg.target.target === 'staging' && isSiteOf(url, cfg.target.deployment))
  )
}

/** The headers a list header such as Access-Control-Allow-Headers names,
 *  in lower case. */
const listed = (headers, name) =>
  (headers.get(name) ?? '')
    .split(',')
    .map((each) => each.trim().toLowerCase())
    .filter(Boolean)

/** What is wrong with the CORS answers the app's sign-in relies on, given
 *  `preflight`, the answer to an OPTIONS of /api/auth/sign-in/email from
 *  `appOrigin` that asks for POST with content-type and better-auth-cookie,
 *  and `session`, the answer to a GET of /api/auth/get-session from it.
 *  Empty when the app can sign in and read its session from that origin. */
export function authCorsProblems(preflight, session, appOrigin) {
  const problems = []
  if (preflight.status !== 204)
    problems.push(`the sign-in preflight answered ${preflight.status}, not 204`)
  if (preflight.headers.get('Access-Control-Allow-Origin') !== appOrigin)
    problems.push('the sign-in preflight does not echo the app origin')
  if (preflight.headers.get('Access-Control-Allow-Credentials') !== 'true')
    problems.push('the sign-in preflight does not allow credentials')
  for (const header of ['content-type', 'better-auth-cookie'])
    if (!listed(preflight.headers, 'Access-Control-Allow-Headers').includes(header))
      problems.push(`the sign-in preflight does not allow ${header}`)
  if (session.headers.get('Access-Control-Allow-Origin') !== appOrigin)
    problems.push('the session read does not echo the app origin')
  if (!listed(session.headers, 'Access-Control-Expose-Headers').includes('set-better-auth-cookie'))
    problems.push('the session read does not expose Set-Better-Auth-Cookie')
  return problems
}

/** Calls the sign-in, OAuth token and metadata routes of the deployment at
 *  `api` as every build does after Convex pushes (auth-probe.mjs), which
 *  fail with a 5xx when the runtime refuses the handlers' import of
 *  convex/auth.ts, then checks the CORS answers the app at `appOrigin`
 *  relies on to sign in (authCorsProblems). With `local`, `api` may be a
 *  loopback http: origin. It sends no credential and creates no session, OAuth client or
 *  token, so it may run before setup/target proves the API origin. Its
 *  failure names `api`. */
async function checkAuthRoutes(api, { appOrigin, local }) {
  try {
    // The probe's message names every route that failed and how, and quotes
    // no body or header value, so it stays whole instead of being cut to the
    // 200 characters describe() keeps of an unexpected error.
    await probeAuthRoutes(api, {
      local,
      log: (line) => console.log(redact(line)),
    }).catch((error) => fail(String(error?.message ?? error).split('\n')[0]))
    const preflight = await request(
      `${api}/api/auth/sign-in/email`,
      {
        method: 'OPTIONS',
        headers: {
          Origin: appOrigin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,better-auth-cookie',
        },
      },
      30_000,
    )
    const session = await request(
      `${api}/api/auth/get-session`,
      { headers: { Origin: appOrigin } },
      30_000,
    )
    await session.text()
    const problems = authCorsProblems(preflight, session, appOrigin)
    expect(problems.length === 0, problems.join('; '))
  } catch (error) {
    fail(`at ${api}: ${describe(error)}`)
  }
  return `the sign-in, token and metadata routes and their CORS answer at ${api}`
}

/**
 * Runs the auth/routes step (checkAuthRoutes at `api`) and returns the
 * origin it called and whether it passed. The run calls it before the
 * sign-in at the origin resolveConfig derived, which can lack the region
 * label of the host the deployment answers on, and again after setup/target
 * with the first call's result as `earlier`. The second call runs the step
 * only when `earlier` failed at another origin than `api`, and its result
 * then replaces the earlier one. A pass drops the earlier failure, with a
 * NOTE, and a failure counts once. Otherwise it returns `earlier`.
 */
export async function authRoutesStep(api, { appOrigin, local = false, earlier } = {}) {
  if (earlier && (earlier.passed || earlier.origin === api)) return earlier
  const passed = await check('auth/routes', () => checkAuthRoutes(api, { appOrigin, local }))
  if (earlier) {
    results.fail.splice(results.fail.indexOf('auth/routes'), 1)
    if (passed)
      say(
        'NOTE',
        'auth/routes',
        `its failure at ${earlier.origin} no longer counts, because setup/target found the API at ${api}, where the step passed`,
      )
  }
  return { origin: api, passed }
}

/** Discovers the authorization server from MCP's 401 challenge and keeps
 *  every endpoint on the deployment's own API origin. The backend's own
 *  resource URL becomes the API origin, because file links and token
 *  audiences use that spelling. */
async function discoverOAuth() {
  const challenge = await request(cfg.mcpUrl, { method: 'POST' })
  eq(challenge.status, 401, 'unauthenticated MCP status')
  const header = challenge.headers.get('www-authenticate') ?? ''
  const metadataUrl = header.match(/resource_metadata="([^"]+)"/)?.[1]
  expect(metadataUrl, 'the challenge names no protected-resource metadata')
  eq(
    header.match(/\bscope="([^"]+)"/)?.[1],
    'qivo:read qivo:write offline_access',
    'challenge scope',
  )
  expect(onApi(metadataUrl), 'metadata is on another origin')
  const resource = await (await request(metadataUrl)).json()
  expect(
    onApi(resource.resource) && new URL(resource.resource).pathname === '/mcp',
    `the protected resource ${short(resource.resource)} is not this deployment's MCP`,
  )
  if (resource.resource !== cfg.mcpUrl) {
    cfg.apiOrigin = new URL(resource.resource).origin
    cfg.mcpUrl = resource.resource
    say('NOTE', 'setup/oauth', `the backend names itself ${cfg.apiOrigin}; using that`)
  }
  const issuer = new URL(resource.authorization_servers[0])
  expect(onApi(issuer.href), 'the issuer is on another origin')
  const meta = await (
    await request(
      `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/, '')}`,
    )
  ).json()
  for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'])
    expect(onApi(meta[key]), `${key} is on another origin`)
  return { meta, resource: resource.resource, scopes: 'qivo:read qivo:write offline_access' }
}

async function registerClient(name, redirectUri) {
  const response = await request(oauth.meta.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: oauth.scopes,
    }),
  })
  expect(
    response.status === 200 || response.status === 201,
    `registration: HTTP ${response.status}`,
  )
  const body = await response.json()
  expect(typeof body.client_id === 'string', 'registration returned no client id')
  return body.client_id
}

async function tokenRequest(clientId, fields) {
  const response = await request(oauth.meta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, resource: oauth.resource, ...fields }),
  })
  const body = parseJson(await response.text())
  if (body) for (const key of ['access_token', 'refresh_token']) keep(body[key])
  return { status: response.status, body }
}

/* ------------------------------------------------------------ the browser */

let browser
let consent
let callbacks
let callbackServer
let redirectUri
/** The WebSocket URLs the main part's page opened, which name its Convex
 *  backend. */
let appSockets = []

/** The page of the calling step's part (part()). Parts run side by side,
 *  each on a page of its own, and every step names its page `app`, so this
 *  stands in for the page of whichever part the step runs in. */
const app = new Proxy(
  {},
  {
    get(_, key) {
      const page = part().page
      if (!page) throw new Error('the part has no browser page')
      const value = Reflect.get(page, key)
      return typeof value === 'function' ? value.bind(page) : value
    },
  },
)

/** The size of every part's page. */
const VIEWPORT = { width: 1440, height: 900 }

/** A new page in part `p`'s context, with the run's timeouts, whose open
 *  WebSockets `p.open` keeps for recordFrames, which marks the part lost
 *  (`p.lost`) when it crashes, and which reports the step that runs in
 *  the part (`p.running`, startPart) when it loads the app outside a claim
 *  on Nora's preferences (appOutsideClaim). */
async function partPage(p) {
  const page = await p.context.newPage()
  page.setDefaultTimeout(30_000)
  page.setDefaultNavigationTimeout(90_000)
  page.on('websocket', (ws) => {
    p.open.add(ws)
    ws.on('close', () => p.open.delete(ws))
  })
  page.on('crash', () => {
    if (p.page === page) p.lost = true
  })
  page.on('framenavigated', (frame) => {
    const running = p.running
    if (
      frame === page.mainFrame() &&
      running &&
      appOutsideClaim(frame.url(), cfg.appOrigin, running.claim)
    )
      unclaimedApp(running.name)
  })
  return page
}

/** Whether claim `claim` ({ holds, shares, alone }, runPlan) covers Nora's
 *  view preferences (SHARED.prefs): it runs alone, or holds or shares
 *  them. */
const claimsPrefs = (claim) =>
  claim.alone === true ||
  (claim.holds ?? []).includes(SHARED.prefs) ||
  (claim.shares ?? []).includes(SHARED.prefs)

/** Whether address `url` shows the app of `appOrigin` while the claim
 *  `claim` of the step on that page does not cover Nora's preferences
 *  (claimsPrefs), which every load of the app saves whole, so that the
 *  page could undo what a step that holds them set. */
export function appOutsideClaim(url, appOrigin, claim) {
  let at
  try {
    at = new URL(url)
  } catch {
    return false
  }
  const shows =
    at.origin === appOrigin && (at.pathname === '/app' || at.pathname.startsWith('/app/'))
  return shows && !claimsPrefs(claim)
}

/** The steps the run reported for a load of the app outside a claim on
 *  Nora's preferences, each once (unclaimedApp). */
const unclaimed = new Set()

function unclaimedApp(name) {
  if (unclaimed.has(name)) return
  unclaimed.add(name)
  const label = `${name}/prefs-claim`
  results.fail.push(label)
  say(
    'FAIL',
    label,
    "loaded the app on its part's page while it claimed no share of Nora's preferences (SHARED.prefs); share them in its plan entry or around its use of the app",
  )
}

/** Readies part `p` for step `step` (runPlan's prepare): the part's page
 *  knows the step and its claim (partPage), and a lost page is replaced
 *  (mendPart). Answers nothing while the page lives, so the step starts at
 *  once. */
function startPart(p, step) {
  p.running = { name: step.name, claim: stepStore.getStore().claim }
  return mendPart(p, step)
}

/** Ends step `step` in part `p` (runPlan's release): its page goes blank
 *  (leavePart), and then no step runs in the part. */
async function endPart(p, step) {
  try {
    await leavePart(p, step)
  } finally {
    p.running = undefined
  }
}

/** Gives part `p` a new blank page when its page is lost, crashed, closed or
 *  not left blank (leavePart), before step `step` runs in it, so the loss
 *  fails the step it hit and not every later step of the part. The step
 *  loads the app itself. A part whose new page could not open stays lost,
 *  with a FAIL, so its next step tries again. Answers nothing while the
 *  page lives. */
function mendPart(p, step) {
  if (!p.lost && !p.page.isClosed()) return undefined
  return newPartPage(p, step)
}

async function newPartPage(p, step) {
  try {
    // bounded, as a page that leavePart could not close would hold the plan
    await within(p.page.close(), 30_000, 'the page did not close in 30 s').catch(() => {})
    p.page = await partPage(p)
    p.lost = false
    say('NOTE', 'parts', `a part's page was lost, so it took a new one before ${step.name}`)
  } catch (error) {
    p.lost = true
    results.fail.push('parts/page')
    say('FAIL', 'parts/page', `a part could not open a new page: ${describe(error)}`)
  }
}

/** Waits until the writes the app on `page` owes have landed: its waiting
 *  preference save goes at once (P.saveUINow), as the app sends it 600 ms
 *  after a change, and every write the store sent has answered
 *  (P.roadmapUndo.busy). A page without the app owes nothing. */
async function owedWrites(page) {
  const app = await evaluate(page, () => {
    const P = window.PLANNER
    if (typeof P?.saveUINow !== 'function' || !P.roadmapUndo) return false
    P.saveUINow({})
    return true
  })
  if (app)
    await page.waitForFunction(() => !window.PLANNER.roadmapUndo.busy, undefined, {
      timeout: 30_000,
    })
}

/** Leaves part `p`'s page blank once step `step` ended, passed or failed,
 *  after its owed writes landed (owedWrites), so it does nothing on the
 *  deployment until the part's next step loads what it needs: no task
 *  window reads Nora's messages, no subscription answers and no preference
 *  is saved. A warning before the page goes, for text a failed step left
 *  unsent, is accepted. A page that crashed or cannot be left so is
 *  closed, as one left open could still do those things once its
 *  connection came back, and the part is marked lost, so its next step
 *  gets a new page (mendPart). A page that does not close is a FAIL. */
async function leavePart(p, step) {
  const page = p.page
  if (page.isClosed()) return
  let why = null
  if (!p.lost) {
    const leave = (dialog) =>
      (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()).catch(() => {})
    page.on('dialog', leave)
    try {
      if (page.url() !== 'about:blank') {
        if (new URL(page.url()).origin === cfg.appOrigin) await owedWrites(page)
        await page.goto('about:blank', { timeout: 30_000 })
      }
      return
    } catch (error) {
      why = describe(error)
    } finally {
      page.off('dialog', leave)
    }
  }
  p.lost = true
  const unclosed = await within(page.close(), 30_000, 'the page did not close in 30 s').then(
    () => null,
    (error) => describe(error),
  )
  if (why)
    say(
      'NOTE',
      'parts',
      `a part's page was not left blank after ${step.name}, so it was closed and its next step gets a new one: ${why}`,
    )
  if (unclosed) {
    results.fail.push('parts/page')
    say('FAIL', 'parts/page', `a part's page could not be closed after ${step.name}: ${unclosed}`)
  }
}

/** A part for a plan beside the main part: a browser context of its own
 *  that takes the main part's session from its storage, kept in memory,
 *  with a page on the app. */
async function openPart() {
  const storageState = await mainPart.context.storageState()
  const p = { open: new Set() }
  p.context = await browser.newContext({ viewport: VIEWPORT, storageState })
  try {
    await routeBypass(p.context)
    p.page = await partPage(p)
    p.lost = false
    // the session works in the new context, proved before the plan starts,
    // while no step holds anything
    await p.page.goto(`${cfg.appOrigin}/app/~/projects`, { waitUntil: 'domcontentloaded' })
    await p.page.waitForSelector('[data-all-nav]', { timeout: 60_000 })
    return p
  } catch (error) {
    await p.context.close().catch(() => {})
    throw error
  }
}

/** The main part and `count - 1` parts beside it (openPart), each page left
 *  blank (leavePart). A part that does not open is left out with a FAIL,
 *  so its steps run in the others. */
async function openParts(count) {
  const opened = await Promise.all(
    Array.from({ length: count - 1 }, () =>
      openPart().catch((error) => {
        results.fail.push('parts/open')
        say('FAIL', 'parts/open', describe(error))
        return null
      }),
    ),
  )
  const parts = [mainPart, ...opened.filter(Boolean)]
  for (const p of parts) await leavePart(p, { name: 'the setup' })
  say(
    'NOTE',
    'parts',
    parts.length === 1
      ? 'one part takes the steps one at a time'
      : `${parts.length} parts take the steps side by side`,
  )
  return parts
}

/** Closes the parts beside the main part. */
async function closeParts(parts) {
  for (const p of parts)
    if (p !== mainPart)
      await within(p.context.close(), 30_000, 'the context did not close in 30 s').catch(() => {})
}

/** Starts the loopback OAuth callback. Codes stay in memory. */
async function startCallback() {
  callbacks = new Map()
  callbackServer = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname !== '/callback') {
      response.writeHead(404).end()
      return
    }
    callbacks.set(url.searchParams.get('state'), url.searchParams)
    keep(url.searchParams.get('code'))
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'",
    })
    response.end('<!doctype html><title>Staging check</title><p>Returned to the test client.</p>')
  })
  await new Promise((done) => callbackServer.listen(0, '127.0.0.1', done))
  redirectUri = `http://127.0.0.1:${callbackServer.address().port}/callback`
}

/** The environment variables the browser gets. Without an explicit list,
 *  Playwright hands the browser this whole process environment, which the
 *  staging helper fills with the deploy key and the other staging values. */
const BROWSER_ENV = [
  'HOME',
  'PATH',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TZ',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'FONTCONFIG_PATH',
  'FONTCONFIG_FILE',
]

async function openBrowser() {
  const engine = (await import('playwright'))[cfg.browser]
  // Playwright's own signal handlers would close the browser and exit at
  // the first Ctrl-C, before the sweep. The browser runs in its own process
  // group, so a terminal's Ctrl-C reaches only this process, whose handler
  // lets the run clean up.
  browser = await engine.launch({
    // the full Chromium in its new headless mode, whose pages honour a
    // granted notification permission, which the alert steps need; the
    // headless shell reports every page's permission as denied
    ...(cfg.browser === 'chromium' ? { channel: 'chromium' } : {}),
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    env: Object.fromEntries(
      BROWSER_ENV.filter((name) => process.env[name] !== undefined).map((name) => [
        name,
        process.env[name],
      ]),
    ),
  })
  say('NOTE', 'browser', `${cfg.browser} ${browser.version()}`)
  mainPart.context = await browser.newContext({ viewport: VIEWPORT })
  await routeBypass(mainPart.context)
  mainPart.open = new Set()
  mainPart.page = await partPage(mainPart)
  mainPart.lost = false
  // recorded from the first navigation on, because the app's Convex client
  // connects as soon as the page loads, before verifyTarget runs
  appSockets = []
  mainPart.page.on('websocket', (ws) => appSockets.push(ws.url()))
}

/** Routes the Vercel bypass on browser context `target`, when the run has
 *  one. Vercel Deployment Protection: the bypass header goes to app origin
 *  requests only, never to Convex. Playwright keeps headers set here on the
 *  redirects such a request follows, so this relies on the app origin never
 *  redirecting elsewhere. A request a redirect from another origin makes,
 *  such as the OAuth authorization endpoint's redirect to the consent page,
 *  is not routed, so the header also asks Vercel for its bypass cookie,
 *  which the browser keeps for the app origin alone. */
async function routeBypass(target) {
  if (!cfg.bypass) return
  await target.route(
    (url) => url.origin === cfg.appOrigin,
    (route) =>
      route.continue({
        headers: {
          ...route.request().headers(),
          'x-vercel-protection-bypass': cfg.bypass,
          'x-vercel-set-bypass-cookie': 'true',
        },
      }),
  )
}

/** How long a failure's screenshot waits for the page, so a page that no
 *  longer answers never holds up the next step or the cleanup. */
const SHOT_MS = 15_000

/** Screenshot for a failure, only with --shots and never while a secret or
 *  password field is on screen. */
async function shot(page, name) {
  if (!cfg.shots || !page || page.isClosed()) return
  // a page that does not answer within SHOT_MS gets no picture, since
  // whether it shows a secret is then unknown
  let revealing
  try {
    revealing = await within(
      page
        .locator(
          '[data-fresh-token], [data-fresh-key], [data-fresh-agent], [data-new-mcp-token="created"], input[type="password"]',
        )
        .count(),
      SHOT_MS,
      'the page gave no answer',
    )
  } catch {
    say('NOTE', 'screenshot', `${name} skipped because the page could not be read`)
    return
  }
  if (revealing) {
    say('NOTE', 'screenshot', `${name} skipped because a secret or password field is on screen`)
    return
  }
  mkdirSync(cfg.shots, { recursive: true })
  // with Playwright's own timeout, which ends the picture, so none is
  // taken later of a page the next step has changed
  await page.screenshot({ path: join(cfg.shots, `${name}.png`), timeout: SHOT_MS }).catch(() => {})
}

async function signIn(account) {
  const response = await app.goto(`${cfg.appOrigin}/app/~/projects`, {
    waitUntil: 'domcontentloaded',
  })
  if (response && response.status() === 401)
    fail('the app answered 401; set QIVO_STAGING_PROTECTION_BYPASS for Vercel protection')
  // the password goes only into the app's own sign-in form
  await app.waitForSelector('input[type="email"]', { timeout: 45_000 })
  eq(new URL(app.url()).origin, cfg.appOrigin, 'the sign-in page origin')
  await signInBrowser(app, account)
  await app.waitForSelector('[data-all-nav]', { timeout: 60_000 })
  eq(await evaluate(app, () => window.PLANNER.org?.slug), ORG_SLUG, 'signed-in organization')
}

/** Whether one of `sockets`, the WebSocket URLs a page opened, is a Convex
 *  client's sync connection to `backend`: the same host and port, ws: for
 *  http: or wss: for https:, on /api/<version>/sync. */
export function syncsWith(sockets, backend) {
  const want = new URL(backend)
  const protocol = want.protocol === 'https:' ? 'wss:' : 'ws:'
  return sockets.some((value) => {
    let url
    try {
      url = new URL(value)
    } catch {
      return false
    }
    return (
      url.protocol === protocol &&
      url.host === want.host &&
      /^\/api\/[^/]+\/sync$/.test(url.pathname)
    )
  })
}

/** Proves the API origin belongs to the app the run signed in to, before any
 *  credential is sent there. The MCP address the app shows is its own
 *  backend. A staging app must also name itself staging in version.json. A
 *  local app must sync with the --convex-url backend, which later gets the
 *  local admin key. */
async function verifyTarget() {
  let commit = 'unknown'
  if (cfg.target.target === 'staging') {
    const manifest = await evaluate(app, async () => {
      const r = await fetch('/version.json', { cache: 'no-store' })
      return r.ok ? r.json().catch(() => null) : null
    })
    eq(manifest?.environment, 'staging', 'the app manifest environment')
    commit = String(manifest.commit ?? 'unknown').slice(0, 12)
  }
  await openAccountMcp()
  if (cfg.target.target === 'local' && !syncsWith(appSockets, cfg.target.url)) {
    // only origins, because a URL's query can hold a token
    const opened = [
      ...new Set(
        appSockets.map((value) => {
          try {
            return new URL(value).origin
          } catch {
            return 'a URL that does not parse'
          }
        }),
      ),
    ]
    fail(
      `the app at ${cfg.appOrigin} does not sync with ${cfg.target.url}, the backend --convex-url names; ${opened.length ? `it opened WebSockets to ${opened.join(', ')}` : 'it opened no WebSocket'}`,
    )
  }
  const shown = (
    (await app.locator('[data-mcp-server-address] span[translate="no"]').first().textContent()) ??
    ''
  ).trim()
  let url
  try {
    url = new URL(shown)
  } catch {
    fail('the app shows no MCP server address')
  }
  if (cfg.target.target === 'staging' && url.origin !== cfg.apiOrigin) {
    // The same deployment under another host spelling, such as a region label.
    expect(
      isSiteOf(url, cfg.target.deployment),
      "the app's MCP address is not on the staging deployment",
    )
    cfg.apiOrigin = url.origin
    cfg.mcpUrl = `${url.origin}/mcp`
  }
  eq(shown, cfg.mcpUrl, "the app's MCP server address")
  return `commit ${commit}, API ${cfg.apiOrigin}`
}

/** Waits until the app has saved every change it painted ahead of the
 *  server (the store's in-flight writes), so a navigation cannot drop one. */
async function settled() {
  await app.waitForFunction(() => !window.PLANNER.roadmapUndo.busy, undefined, { timeout: 30_000 })
}

/** Clicks an in-place confirm control twice, with the pause it needs. */
async function confirmTwice(first, armed) {
  await first.click()
  await armed.waitFor()
  await sleep(CONFIRM_PAUSE_MS)
  await armed.click()
}

/** The marks MCP access's two lists carry (src/panels/ConnectedApps.tsx
 *  and src/panels/settings/PersonalTokens.tsx), which ui/mcp-access-lists
 *  and the credential helpers read. */
export const MCP_ACCESS_MARKS = {
  app: 'data-oauth-connection',
  appsSearch: 'data-connected-apps-search',
  appsEnd: 'data-connected-apps-end',
  appsSettledSearch: 'data-connected-apps-settled-search',
  token: 'data-mcp-token',
  tokensSearch: 'data-mcp-tokens-search',
  tokensEnd: 'data-mcp-tokens-end',
  tokensSettledSearch: 'data-mcp-tokens-settled-search',
  tokensNote: 'data-mcp-tokens-note',
  newToken: 'data-mcp-new-token',
}

/** Each MCP access list's search box, its end line, and the mark on the
 *  end line that names the search the list on screen answers. */
const MCP_LISTS = {
  apps: {
    box: MCP_ACCESS_MARKS.appsSearch,
    end: MCP_ACCESS_MARKS.appsEnd,
    settled: MCP_ACCESS_MARKS.appsSettledSearch,
  },
  tokens: {
    box: MCP_ACCESS_MARKS.tokensSearch,
    end: MCP_ACCESS_MARKS.tokensEnd,
    settled: MCP_ACCESS_MARKS.tokensSettledSearch,
  },
}

/** Whether an MCP access list whose end line says `end` and names the
 *  search `settled` has answered the search `text`: the list on screen is
 *  the one for `text`, and it says anything but loading. Until a typed
 *  search rests and its list opens, the end line still names the earlier
 *  search, whose list may have ended. */
export const mcpListSettled = (end, settled, text) =>
  end !== null && end !== 'loading' && settled === text.trim()

/** Opens MCP access and waits until both lists hold their first batch. */
async function openAccountMcp() {
  await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/account`, {
    waitUntil: 'domcontentloaded',
  })
  await app
    .getByRole('heading', { name: 'Your preferences', exact: true })
    .waitFor({ timeout: 45_000 })
  const section = app.locator('[data-settings-account-section="mcp"]')
  if (await section.count()) await section.first().click()
  await app.locator(`[${MCP_ACCESS_MARKS.newToken}]`).waitFor()
  await listSettled(MCP_LISTS.apps)
}

/** Waits until MCP access's list `list` (MCP_LISTS) has answered the
 *  search `text` (mcpListSettled), reading its end line's two marks at
 *  once. Given `holds` (typeSearch), each look first checks that the
 *  list's box still holds `text`. */
async function listSettled(list, text = '', holds = null) {
  const line = app.locator(`[${list.end}]`)
  expect(
    await until(async () => {
      if (holds !== null && !(await holds())) return false
      const [end, settled] = await evaluate(
        line,
        (element, marks) => marks.map((mark) => element.getAttribute(mark)),
        [list.end, list.settled],
      )
      return mcpListSettled(end, settled, text)
    }, 30_000),
    'an MCP access list is still loading',
  )
}

/** Searches MCP access's list `list` (MCP_LISTS) for `text` when its box
 *  shows, and waits until the list on screen answers that search. A list
 *  shows its box only once it holds more than one batch, so a list
 *  without one holds every row on screen. Answers whether it searched. */
async function searchMcpList(list, text) {
  const box = app.locator(`[${list.box}]`)
  if (!(await box.count())) return false
  await listSettled(list, text, await typeSearch(box, text, 'an MCP access search'))
  return true
}

/** Creates a personal token through the New token dialog and returns its
 *  secret, read from the one-time reveal and kept in memory only. */
async function createTokenInUi(name, allowChanges) {
  await openAccountMcp()
  await app.locator('[data-mcp-new-token]').click()
  const dialog = app.getByRole('dialog')
  const form = dialog.locator('[data-new-mcp-token="form"]')
  await form.waitFor()
  const nameBox = form.getByRole('textbox', { name: 'Name', exact: true })
  await nameBox.fill(name)
  const box = form.locator('[data-new-mcp-token-changes]')
  eq(await box.getAttribute('data-state'), 'checked', 'Allow changes starts on')
  if (!allowChanges) await box.click()
  eq(await box.getAttribute('data-state'), allowChanges ? 'checked' : 'unchecked', 'Allow changes')
  eq(
    await form.locator('[data-new-mcp-token-expires="never"]').isChecked(),
    true,
    'expiry starts at Never',
  )
  await dialog.getByRole('button', { name: 'Create token', exact: true }).click()
  const shown = app.locator('[data-new-mcp-token="created"]')
  await shown.waitFor()
  eq(
    (await app.locator('[data-new-mcp-token-summary]').textContent())?.trim(),
    `${allowChanges ? 'Can make changes' : 'Read only'}, never expires`,
    'the reveal summary',
  )
  const secret = keep(
    ((await shown.locator('[data-fresh-token] span[translate="no"]').textContent()) ?? '').trim(),
  )
  expect(/^qvt_[0-9a-f]{20,}$/.test(secret), 'the revealed token has the qvt_ shape')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await shown.waitFor({ state: 'detached' })
  await searchMcpList(MCP_LISTS.tokens, name)
  const row = app.locator('[data-mcp-token]').filter({ hasText: name })
  await row.waitFor()
  eq(
    (await row.locator('[data-mcp-token-cell="access"]').textContent())
      ?.replace('Access ', '')
      .trim(),
    allowChanges ? 'Can make changes' : 'Read only',
    'the token list access cell',
  )
  return secret
}

/** Revokes a personal token on MCP access and waits for the revoked mark. */
async function revokeTokenInUi(name) {
  await openAccountMcp()
  await searchMcpList(MCP_LISTS.tokens, name)
  const row = app.locator('[data-mcp-token]').filter({ hasText: name })
  await confirmTwice(
    row.getByRole('button', { name: 'Revoke this token', exact: true }),
    row.getByRole('button', { name: /^Confirm revocation/ }),
  )
  await row.getByText('revoked', { exact: true }).waitFor()
}

async function deleteTokenInUi(name) {
  await openAccountMcp()
  await searchMcpList(MCP_LISTS.tokens, name)
  const row = app.locator('[data-mcp-token]').filter({ hasText: name })
  await confirmTwice(
    row.getByRole('button', { name: 'Delete revoked token', exact: true }),
    row.getByRole('button', { name: 'Confirm token deletion', exact: true }),
  )
  await row.waitFor({ state: 'detached' })
}

async function openUsers() {
  await app.goto(`${cfg.appOrigin}/app/~/settings/org-users`, { waitUntil: 'domcontentloaded' })
  await app.locator('[data-add-user]').waitFor({ timeout: 45_000 })
  // the page holds the deployment's first page of people (people.settingsPage)
  await app.locator('[data-org-users][data-users-state="ok"]').waitFor({ timeout: 45_000 })
}

/** Types `text` into the search `field`, which `what` names, and answers
 *  `holds`, a check for the waits that follow. In some runs a search field
 *  is empty again a moment after the typing, in Chromium and in WebKit, on
 *  Settings › Users, in a team's Add member picker, on Deleted items and
 *  in Storage by project on Settings › Billing, for a cause not found. It
 *  was seen where the step types as soon as a page or a picker shows.
 *  `holds` answers whether the field still holds the text. When it does
 *  not, it types the text again, once, and says so in a NOTE, with whether
 *  the field is still the element it typed into, so each time leaves its
 *  evidence. A field that loses its text a second time fails the step. */
export async function typeSearch(field, text, what) {
  let retyped = false
  const type = async () => {
    await field.fill(text)
    await field.evaluate((el) => {
      el.stgchkTyped = true
    })
  }
  await type()
  return async () => {
    const now = await field.evaluate((el) => ({ value: el.value, same: el.stgchkTyped === true }))
    if (now.value === text) return true
    expect(!retyped, `${what} lost its typed text twice`)
    retyped = true
    say(
      'NOTE',
      SEARCH_LOST,
      `${what} lost its text, ${now.same ? 'in the same field' : 'in a field the page made anew'}, and the step typed it again`,
    )
    await type()
    return false
  }
}

/** The NOTE a step prints when a search field lost its typed text
 *  (typeSearch), or when a guarded press showed no sign of taking and the
 *  step pressed again (pressFor). The WebKit workflow's summary lists these
 *  lines. */
export const SEARCH_LOST = 'search-lost'

/** Searches Settings › Users for `text` and waits for the page the
 *  deployment answers for it, whose every row names the text, or whose end
 *  says nothing matches. The search goes to the server once typing rests. */
async function searchUsers(text) {
  const holds = await typeSearch(app.locator('[data-users-search]'), text, 'the Users search')
  expect(
    await until(async () => {
      if (!(await holds())) return false
      return evaluate(
        app,
        (want) => {
          const list = document.querySelector('[data-org-users]')
          if (list?.getAttribute('data-users-state') !== 'ok') return false
          if (document.querySelector('[data-users-end="none"]')) return true
          const rows = [...document.querySelectorAll('[data-org-users] [data-users-page-row]')]
          return (
            rows.length > 0 &&
            rows.every((row) => (row.textContent ?? '').toLowerCase().includes(want))
          )
        },
        text.toLowerCase(),
      )
    }),
    `a search of Users for ${text} did not settle`,
  )
}

/** `text` as the server compares names: without accents and in lower case. */
const folded = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

/** Whether an open picker's list shows the answer of the search `text`:
 *  it has rows, and each row's text holds every word of the search, in any
 *  order and whatever the accents and the case, as the server matches a
 *  name (convex/lib/search.ts). A row the server found by an address or by
 *  initials alone does not count, so the step searches by names. */
export const listAnswers = (texts, text) => {
  const words = folded(text).split(/\s+/).filter(Boolean)
  return texts.length > 0 && texts.every((row) => words.every((word) => folded(row).includes(word)))
}

/** Whether `frames`, as recordFrames records them, hold a read of query
 *  `udfPath` with `search` as its search argument that the server has
 *  answered: the page subscribed it (an Add in a ModifyQuerySet), and later
 *  on the same socket, before the page removed it, a transition updated or
 *  failed it. A transition in parts (TransitionChunk) counts once all its
 *  parts have come. A read the app makes once, such as a picker's batch,
 *  subscribes its query until the first answer as a live list does. */
export function searchRead(frames, udfPath, search) {
  const asked = new Map()
  const parts = new Map()
  for (const { socket, out, text } of frames) {
    let message
    try {
      message = JSON.parse(text)
    } catch {
      continue
    }
    if (!asked.has(socket)) asked.set(socket, new Set())
    const ids = asked.get(socket)
    if (out) {
      if (message?.type !== 'ModifyQuerySet' || !Array.isArray(message.modifications)) continue
      for (const m of message.modifications) {
        if (m?.type === 'Add' && m.udfPath === udfPath && m.args?.[0]?.search === search)
          ids.add(m.queryId)
        else if (m?.type === 'Remove') ids.delete(m.queryId)
      }
      continue
    }
    if (message?.type === 'TransitionChunk') {
      const held = message.partNumber === 0 ? [] : parts.get(socket)
      if (held?.length !== message.partNumber) {
        parts.delete(socket)
        continue
      }
      held.push(message.chunk)
      parts.set(socket, held)
      if (held.length < message.totalParts) continue
      parts.delete(socket)
      try {
        message = JSON.parse(held.join(''))
      } catch {
        continue
      }
    }
    if (message?.type !== 'Transition' || !Array.isArray(message.modifications)) continue
    const answered = (m) =>
      (m?.type === 'QueryUpdated' || m?.type === 'QueryFailed') && ids.has(m.queryId)
    if (message.modifications.some(answered)) return true
  }
  return false
}

/** Types `text` into `search`, the search field of an open picker or of a
 *  list on a page, and waits until `rows`, the list's choices, show the
 *  search's answer (listAnswers). Such a list keeps the rows of the text
 *  before until typing has rested, then replaces them with the answer,
 *  emptying the list in between, and a press that lands on a row as it
 *  goes is lost. Chromium and Firefox press before the list changes.
 *  Playwright's WebKit presses about as late as the search rests, and lost
 *  such presses. A list whose rows are off until the search is answered,
 *  such as the Board's Assignee menu, needs no such wait, since a press
 *  waits for its row to be on.
 *
 *  The rows alone tell the answer only while some row before the search
 *  does not name it. Where every row before may name it, as in a list
 *  that holds only the person searched for, the caller passes `read`:
 *  `query`, the query the list reads its answer with, and `busy`, what the
 *  list shows while that read is on its way or typing has not rested. The
 *  wait then also needs the server's answer to a read of `query` for
 *  `text` (searchRead, on the frames from before the typing) and no
 *  `busy`, so the rows it reads are that answer's. `what` names the field
 *  in a NOTE and in the failure. */
async function searchAnswered(search, text, rows, what = "a picker's search", read = null) {
  const record = read === null ? null : recordFrames()
  try {
    const holds = await typeSearch(search, text, what)
    const answered = async () =>
      record === null ||
      (searchRead(record.frames, read.query, text.trim()) && (await read.busy.count()) === 0)
    expect(
      await until(
        async () =>
          (await holds()) && (await answered()) && listAnswers(await rows.allTextContents(), text),
        30_000,
      ),
      `${what} did not settle on its answer for ${text}`,
    )
  } finally {
    record?.stop()
  }
}

/** Types `text` into an open picker's `search` and presses `choice` once
 *  `rows`, the list's choices, show the search's answer (searchAnswered,
 *  which takes `read`). */
async function pressSearched(search, text, rows, choice, read = null) {
  await searchAnswered(search, text, rows, undefined, read)
  await choice.click({ timeout: 30_000 })
}

/** How long a guarded press waits for its sign before it may press again
 *  (pressFor). */
export const PRESS_AGAIN_MS = 5_000

/** The most presses one guarded press makes (pressFor). */
export const PRESS_TRIES = 3

/** `n` presses in words. */
const pressCount = (n) => `${n} ${n === 1 ? 'press' : 'presses'}`

/** Presses `target` and waits until `done` answers true within `ms` of
 *  the first press, else fails the step with `what`, a line that says what
 *  is still missing. The first press waits up to 30 s for `target` and
 *  fails the step when it finds none. A press can be lost on a page that
 *  redraws under it, as a list does when a search's answer replaces its
 *  rows (searchAnswered), and a lost press leaves nothing to wait for.
 *  When `done` has not come `again` ms after a press and `lost` answers
 *  true, it presses again, at most PRESS_TRIES presses in all, and says so
 *  in a NOTE (SEARCH_LOST). Such a press waits for `target` only for what
 *  is left of `ms`, and a `done` that answers once `ms` is up fails the
 *  step too. `lost` must answer true only while the page shows no sign
 *  that the press reached it, so a press that took is never repeated and
 *  a toggle it set is never set back. Without `lost`, `done` must be that
 *  sign, shown as soon as a press takes, and a press counts as lost while
 *  `done` does not answer. A toggle that can go back by itself, as a star
 *  does when the server refuses it, shows no such sign and is pressed
 *  once, without this guard. */
export async function pressFor(
  target,
  done,
  what,
  { lost = null, ms = 30_000, again = PRESS_AGAIN_MS } = {},
) {
  let end = 0
  for (let presses = 1; ; presses++) {
    if (presses === 1) {
      await target.click({ timeout: 30_000 })
      end = Date.now() + ms
    } else {
      const left = end - Date.now()
      expect(left > 0, `${what}, after ${pressCount(presses - 1)}`)
      try {
        await target.click({ timeout: left })
      } catch (error) {
        if (error?.name !== 'TimeoutError') throw error
        fail(`${what}, and press ${presses} found nothing to press in the time left`)
      }
    }
    const next = Date.now() + again
    for (;;) {
      const shown = await done()
      // a sign that answers past the limit fails, as one that never answers
      expect(Date.now() < end, presses > 1 ? `${what}, after ${pressCount(presses)}` : what)
      if (shown) return
      if (presses < PRESS_TRIES && Date.now() >= next && (lost === null || (await lost()))) break
      await sleep(500)
    }
    say(
      'NOTE',
      SEARCH_LOST,
      `${what} after a press, which left no sign, and the step pressed again`,
    )
  }
}

/** Records the frames the app page passes on its WebSockets, those open
 *  now and those it opens later, each `{ socket, out, text }` in the order
 *  they pass (`out` for a frame the page sent), until `stop`. Answers the
 *  growing list as `frames`. */
function recordFrames() {
  const frames = []
  const offs = []
  const listen = (ws) => {
    const sent = (frame) => frames.push({ socket: ws, out: true, text: String(frame.payload) })
    const received = (frame) => frames.push({ socket: ws, out: false, text: String(frame.payload) })
    ws.on('framesent', sent)
    ws.on('framereceived', received)
    offs.push(() => {
      ws.off('framesent', sent)
      ws.off('framereceived', received)
    })
  }
  for (const ws of part().open) listen(ws)
  app.on('websocket', listen)
  return {
    frames,
    stop: () => {
      app.off('websocket', listen)
      for (const off of offs) off()
    },
  }
}

/** Adds an agent with the given role on the Users page and returns its id
 *  and the secret of the key the page creates with it. */
async function createAgentInUi(name, role) {
  await openUsers()
  await app.getByRole('radio', { name: 'Agent', exact: true }).click()
  await app.getByRole('textbox', { name: 'New agent name', exact: true }).fill(name)
  await app.locator('[data-add-role]').selectOption(role)
  await app.locator('[data-add-user]').click()
  const fresh = app.locator('[data-fresh-agent]')
  await fresh.waitFor()
  expect(
    (await fresh.textContent())?.includes(`“${name}” created`),
    'the created notice names the agent',
  )
  const secret = keep(
    ((await fresh.locator('[data-fresh-key] span[translate="no"]').textContent()) ?? '').trim(),
  )
  expect(/^qva_[0-9a-f]{20,}$/.test(secret), 'the revealed key has the qva_ shape')
  await fresh.getByRole('button', { name: 'Done', exact: true }).click()
  await fresh.waitFor({ state: 'detached' })
  // the page keeps a person added on this visit at the top, Added, until a
  // page holds them, so the agent shows whichever page is on screen
  const row = app.locator('[data-user-row]').filter({ hasText: name }).first()
  await row.waitFor()
  const id = await row.getAttribute('data-user-row')
  expect(id, 'the agent row has an id')
  return { id, secret }
}

/** Opens agent `agent`'s key panel on the Users page, after a search for
 *  its name, since the first page need not hold it. `agent` holds its id
 *  and name. */
async function openAgentKeys(agent) {
  await openUsers()
  await searchUsers(agent.name)
  const panel = app.locator(`[data-agent-keys="${agent.id}"]`)
  if (!(await panel.count())) {
    await app
      .locator(`[data-user-row="${agent.id}"]`)
      .getByRole('button', { name: "Manage this agent's keys", exact: true })
      .click()
  }
  await panel.waitFor()
  // the panel reads the agent's keys once when it opens (tokens.agentKeys)
  await app.locator(`[data-agent-keys="${agent.id}"][data-agent-keys-state="ok"]`).waitFor()
  return panel
}

async function createAgentKeyInUi(agent, keyName) {
  const panel = await openAgentKeys(agent)
  await panel.getByPlaceholder('Key name, e.g. CI runner').fill(keyName)
  await panel.locator(`[data-new-agent-key="${agent.id}"]`).click()
  const fresh = panel.locator('[data-fresh-key]')
  await fresh.waitFor()
  const secret = keep(((await fresh.locator('span[translate="no"]').textContent()) ?? '').trim())
  expect(/^qva_[0-9a-f]{20,}$/.test(secret), 'the revealed key has the qva_ shape')
  await panel.getByRole('button', { name: 'Done', exact: true }).click()
  await fresh.waitFor({ state: 'detached' })
  await panel.getByText(keyName, { exact: true }).waitFor()
  return secret
}

/** The row of one key in an agent's open key panel: the innermost element
 *  that holds both the key's name and a button. */
const keyRow = (panel, keyName) =>
  panel
    .locator('div')
    .filter({ hasText: keyName })
    .filter({ has: app.locator('button') })
    .last()

async function revokeAgentKeyInUi(agent, keyName) {
  const row = keyRow(await openAgentKeys(agent), keyName)
  await confirmTwice(
    row.getByRole('button', { name: 'Revoke this key', exact: true }),
    row.getByRole('button', { name: /^Confirm revocation/ }),
  )
  await row.getByText('revoked', { exact: true }).waitFor()
}

async function deleteAgentKeyInUi(agent, keyName) {
  const panel = await openAgentKeys(agent)
  const row = keyRow(panel, keyName)
  await confirmTwice(
    row.getByRole('button', { name: 'Delete this revoked key', exact: true }),
    row.getByRole('button', { name: 'Confirm key deletion', exact: true }),
  )
  await panel.getByText(keyName).waitFor({ state: 'detached' })
}

async function removeAgentInUi(agent) {
  await openUsers()
  await searchUsers(agent.name)
  const row = app.locator(`[data-user-row="${agent.id}"]`)
  await confirmTwice(
    row.getByRole('button', { name: /^Remove from the organization/ }),
    row.getByRole('button', { name: 'Click again to confirm removal', exact: true }),
  )
  await row.waitFor({ state: 'detached' })
  // The removal paints at once and saves in the background; a reload before
  // it is saved would drop it, so wait, then prove it with a cold reload and
  // a search the deployment answers with no one.
  await settled()
  await openUsers()
  await searchUsers(agent.name)
  eq(await row.count(), 0, 'agent rows after a reload')
  eq(
    ((await app.locator('[data-users-end]').textContent()) ?? '').trim(),
    SETTINGS_USERS_EXPECTED.none,
    "the search's end",
  )
}

/** Deletes one OAuth connection on Connected apps, searching for it
 *  first when the list shows its search. */
async function deleteConnectionInUi(clientName) {
  await openAccountMcp()
  await searchMcpList(MCP_LISTS.apps, clientName)
  await app.getByRole('group', { name: 'Connected apps', exact: true }).scrollIntoViewIfNeeded()
  const rows = app.locator('[data-oauth-connection]').filter({ hasText: clientName })
  await rows.first().waitFor()
  while (await rows.count()) {
    const id = await rows.first().getAttribute('data-oauth-connection')
    const row = app.locator(`[data-oauth-connection="${id}"]`)
    await row.getByRole('button', { name: 'Delete', exact: true }).click()
    await app
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete connection', exact: true })
      .click()
    await row.waitFor({ state: 'detached' })
  }
}

/** How deleteProjectInApp deletes a project of the run, from `current`,
 *  the server's answer to GET /v1/projects/{id}. One the caller reads
 *  ('archive') is archived over REST first and deleted once REST shows it
 *  archived. Any other ('direct'), one Nora only manages, is deleted as it
 *  is, live or archived. The app holds no project, so only the server's
 *  answer decides. */
export const projectDeleteRoute = (current) =>
  current?.json?.access?.read === true ? 'archive' : 'direct'

/** Deletes a project of the run with the app's own store, which takes its
 *  sub-projects, tasks, comments, files, grants and milestones, then waits
 *  until REST no longer finds it. It shows the app first when the page has
 *  none (inApp), as a step's cleanup can run before the step's own load. It goes the way projectDeleteRoute
 *  answers, by the organization `shown` names (P.removeProject's third
 *  argument), Nora's home one unless it says another. A direct delete that
 *  fails leaves the project as it was, live or archived, where the
 *  sweep's managed projects and managed archived projects find it; REST's
 *  lists leave it out. */
async function deleteProjectInApp(cred, project, shown) {
  const current = await rest(cred, 'GET', `/projects/${project.id}`)
  if (current.status === 404) return
  if (projectDeleteRoute(current) === 'archive') {
    if (!current.json?.archived)
      await restOk(cred, 'PATCH', `/projects/${project.id}`, { archived: true })
    // the app holds no project, so REST says when the archive landed
    const archived = await rest(cred, 'GET', `/projects/${project.id}`)
    expect(archived.json?.archived === true, `${project.name} did not archive`)
  }
  const removed = await inApp(
    ([id, orgId]) =>
      window.PLANNER.removeProject(id, undefined, { orgId: orgId ?? window.PLANNER.homeOrg }),
    [project.id, shown?.orgId ?? null],
  )
  expect(removed, `the app could not delete ${project.name}`)
  await settled()
  expect(
    await until(async () => (await rest(cred, 'GET', `/projects/${project.id}`)).status === 404),
    `project ${project.name} is still there`,
  )
}

/** Runs `call(arg)` in the app and collects the toasts and console errors
 *  it causes, which hold a refusal's sentence. It waits up to 15 seconds for
 *  the first one, because a refusal comes after the server round trip.
 *  Nothing collected is printed, and a secret `call` answers stays in memory. */
async function appMessages(call, arg) {
  await evaluate(app, () => {
    const hooks = { show: window.showToast, error: console.error, seen: [] }
    window.__stgchk = hooks
    window.showToast = (msg, tone) => {
      hooks.seen.push(String(msg))
      return hooks.show?.(msg, tone)
    }
    console.error = (...parts) => {
      hooks.seen.push(parts.map((p) => String(p?.data?.message ?? p?.message ?? p)).join(' '))
      return hooks.error(...parts)
    }
  })
  try {
    const value = (await evaluate(app, call, arg)) ?? null
    if (value?.secret) keep(value.secret)
    await until(async () => (await evaluate(app, () => window.__stgchk.seen.length)) > 0, 15_000)
    await sleep(500)
    return { value, seen: await evaluate(app, () => window.__stgchk.seen) }
  } finally {
    await evaluate(app, () => {
      window.showToast = window.__stgchk.show
      console.error = window.__stgchk.error
      delete window.__stgchk
    })
  }
}

/* --------------------------------------------------------------- cleanup */

/** The most batches appBatches reads of one list, MCP access's cap of
 *  2,000 rows (src/lib/credentialLists.ts). */
export const APP_BATCHES_MAX = 80

/** Every row of `what`, a list the app reads a batch at a time, such as
 *  MCP access's personal tokens and connected apps, from its first batch
 *  to its end. `read(cursor)` answers one batch, the first for a null
 *  cursor, or null when the app could not read it, which fails the list,
 *  never reads as an empty one. A stopped batch goes on from its `next`. It
 *  reads at most APP_BATCHES_MAX batches. */
export async function appBatches(what, read) {
  const rows = []
  let cursor = null
  for (let n = 0; n < APP_BATCHES_MAX; n++) {
    const batch = await read(cursor)
    expect(batch && Array.isArray(batch.rows), `the app could not list ${what}`)
    rows.push(...batch.rows)
    if (batch.next === null) return rows
    cursor = batch.next
  }
  return fail(`the app listed more than ${APP_BATCHES_MAX} batches of ${what}`)
}

// A lost create response can leave the sweep without the id of a token
// that the server saved. The sweep already cleared its tag before minting.
export const ownCleanupTokens = (tokens, { id, name }) =>
  tokens.filter((t) => (id ? t.id === id : t.name === name))

export function usageBatchOf(answer) {
  switch (answer?.state) {
    case 'ready':
      return { rows: answer.rows, next: answer.next }
    case 'unknown_person':
    case 'period_unavailable':
      return { rows: [], next: null }
    case 'not_ready':
      return fail('API access is not ready, so it cannot show what usage is left')
    default:
      return null
  }
}

export const usageKey = (row) => `${row.table}:${row.id}`

// Default keys carry no tag. After the agents are gone only their profile
// ids distinguish their keys from those of other removed accounts.
export function runUsageOf(rows, { tag, agents = [], before = new Set() }) {
  const found = new Map()
  for (const row of rows) {
    const key = usageKey(row)
    if (before.has(key) || found.has(key)) continue
    if (hasTag(tag, row.name) || agents.includes(row.profile_id)) found.set(key, row)
  }
  return [...found.values()]
}

/** How long one deletion of Deleted items for good (purgeDeleted) and one
 *  look for what is left there (deletedLeft) may take, from opening the
 *  page to its last call. A sweep of every run's leftovers that meets
 *  more items than fit stops there and says so, and the next --cleanup
 *  goes on where it stopped. */
export const DELETED_PURGE_MS = 10 * 60_000

/** What one page of Settings › Projects › Deleted items holds for `tag` (a
 *  run's tag, or TAG_ANY), from `rows` as the page shows them, each
 *  `{ id, hit, kind, key, title, state, menu }`: its item id (null for a
 *  line the page lists inside another item), whether it is such a line,
 *  its kind, its task or project key, its title or name (null when the row
 *  shows none, as for a task whose project the admin cannot read), its
 *  state and whether its menu offers Delete now. A row counts as the tag's
 *  only by its shown name (hasTag), never by the search that listed it.
 *  It answers
 *  - `purge`, the tag's rows Delete now takes now, ready or stuck, once
 *    each;
 *  - `waiting`, the tag's rows that still move into Deleted items or
 *    restore, which Delete now refuses until they are ready;
 *  - `blocked`, the tag's rows whose menu offers no Delete now, as in an
 *    organization that is read-only;
 *  - `inside`, the tag's lines the page lists inside another item, with
 *    or without the tag, which only that item's own deletion takes;
 *  - `unnamed`, the rows that show no name, which nobody can tell from
 *    another run's or a person's, so nothing deletes them. */
export function deletedRowsOf(rows, tag) {
  const out = { purge: [], waiting: [], blocked: [], inside: [], unnamed: [] }
  const seen = new Set()
  for (const row of rows) {
    if (row.hit) {
      if (hasTag(tag, row.title)) out.inside.push(row)
      continue
    }
    if (!row.id || typeof row.title !== 'string') {
      out.unnamed.push(row)
      continue
    }
    if (!hasTag(tag, row.title) || seen.has(row.id)) continue
    seen.add(row.id)
    if (row.state === 'moving' || row.state === 'restoring') out.waiting.push(row)
    else if ((row.state === 'ready' || row.state === 'stuck') && row.menu) out.purge.push(row)
    else out.blocked.push(row)
  }
  return out
}

/** What one Delete now of the ids `sent` did, from the store's answer
 *  `outcome` (P.purgeDeletedItems): `done`, the ids deleted for good,
 *  `again`, those refused while they move or restore, which go again once
 *  they are ready, `gone`, those the server no longer holds, and `problem`,
 *  a line that is safe to print for anything else, or null. */
export function purgeAnswerOf(outcome, sent) {
  if (!outcome || !Array.isArray(outcome.done))
    return { done: [], again: [], gone: [], problem: 'the app gave no answer to Delete now' }
  const done = new Set(outcome.done)
  const again = []
  const gone = []
  const refused = []
  for (const { id, reason } of outcome.refused ?? []) {
    if (reason === 'moving' || reason === 'restoring') again.push(id)
    else if (reason === 'not_found') gone.push(id)
    else refused.push(reason)
  }
  const answered = new Set([...done, ...again, ...gone])
  const unanswered = sent.filter(
    (id) => !answered.has(id) && !(outcome.refused ?? []).some((r) => r.id === id),
  )
  let problem = null
  if (outcome.error) problem = `Delete now answered “${outcome.error}”`
  else if (refused.length)
    problem = `Delete now refused ${refused.length} item(s): ${refused.join(', ')}`
  else if (unanswered.length) problem = `Delete now did not answer for ${unanswered.length} item(s)`
  return { done: sent.filter((id) => done.has(id)), again, gone, problem }
}

/** A Deleted items row's name in a line: a task's key and title, a
 *  project's name. */
const deletedName = (row) =>
  row.kind === 'task' ? `task ${row.key} ${row.title}` : `project ${row.title}`

/** Opens Settings › Projects › Deleted items as Nora with All projects of
 *  her home organization as its scope, kind `kind` (All, Projects or Tasks)
 *  and `search`, and waits for its answer. It answers null once the page
 *  shows them, or the reason, safe to print, why this deployment has no
 *  such page to read: an app without Delete now in its store, read once
 *  the page shows the app (inApp), or a page whose rows carry no title
 *  marks (before the release after v0.1.161), whose rows nobody could
 *  tell apart. Fails when the page does not show
 *  or does not take the scope, since an app that has Delete now has the
 *  page, and a page that fails to load is no missing feature. */
async function openDeletedItems(kind, search) {
  const m = DELETED_ITEMS_MARKS
  if (!(await inApp(() => typeof window.PLANNER?.purgeDeletedItems === 'function')))
    return 'the app has no Delete now'
  await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects-deleted`, {
    waitUntil: 'domcontentloaded',
  })
  expect(
    await app
      .locator(`[${m.page}]`)
      .waitFor({ timeout: 60_000 })
      .then(
        () => true,
        () => false,
      ),
    'the Deleted items page did not show within a minute',
  )
  const org = await evaluate(app, () => window.PLANNER.homeOrg)
  const trigger = app.locator(`[${m.scope}]`)
  await settledPicker(trigger)
  const all = app.locator(`[data-project-pick-all="${org}"]`)
  const field = app.locator('[data-project-picker-search]')
  // a press on the trigger can be lost as the page redraws, and the picker
  // then stays shut, so the trigger is pressed again only while it is
  await pressFor(trigger, () => all.isVisible(), 'the scope picker shows no All projects row', {
    lost: async () => (await field.count()) === 0,
  })
  if ((await all.getAttribute('aria-checked')) !== 'true') await all.click()
  if ((await field.count()) > 0) await field.press('Escape')
  await field.waitFor({ state: 'detached', timeout: 10_000 })
  await app.getByRole('radio', { name: kind, exact: true }).click()
  const holds = await typeSearch(app.locator(`[${m.search}]`), search, "Deleted items' search")
  // the page sends a search once typing rests, and a new filter opens its
  // first page afresh, so what shows after that is the search's answer
  // a text lost while the page answered is typed again, and the page read
  // again
  let page
  do {
    await sleep(1000)
    page = await deletedPageNow()
  } while (!(await holds()))
  expect(
    ((await trigger.textContent()) ?? '').trim().startsWith('All projects') && !page.unscoped,
    'Deleted items did not take All projects as its scope',
  )
  if (page.rows.some((row) => !row.hit) && !page.marked)
    return 'its Deleted items rows carry no title marks'
  return null
}

/** The page of Deleted items on screen once it has answered and no move
 *  runs, with every folded run shown (Show all): its rows as
 *  deletedRowsOf reads them, its end (lib/pagedList.ts PageEnd, `end` when
 *  the page shows no end line), whether Next shows, whether its end line
 *  offers Retry, whether it answered without a scope, and whether any row
 *  carries a title mark. Fails when
 *  the page does not settle within a minute. */
async function deletedPageNow() {
  const m = DELETED_ITEMS_MARKS
  const read = () =>
    evaluate(
      app,
      (m) => {
        const list = document.querySelector(`[${m.state}]`)
        const busy = document.querySelector(
          `[${m.next}][aria-disabled], [${m.previous}][aria-disabled]`,
        )
        const endMark = document.querySelector(`[${m.end}]`)
        const end = endMark?.getAttribute(m.end) ?? 'end'
        // a page whose roles failed shows no end line
        if (list?.getAttribute(m.state) === 'failed')
          return {
            rows: [],
            end: 'failed',
            next: false,
            retry: true,
            unscoped: false,
            marked: true,
          }
        if (list?.getAttribute(m.state) !== 'ok' || busy || end === 'loading') return null
        const folds = document.querySelectorAll(`[${m.showAll}]`)
        if (folds.length > 0) {
          for (const fold of folds) fold.click()
          return null
        }
        const rows = [...document.querySelectorAll(`[${m.line}]`)].map((el) => {
          const hit = el.getAttribute(m.hit)
          const key = el.querySelector(`[${m.key}]`)
          return {
            id: el.getAttribute(m.row),
            hit: hit !== null,
            kind: key === null ? 'project' : 'task',
            key: key?.textContent?.trim() ?? null,
            title: el.querySelector(`[${m.title}]`)?.textContent?.trim() ?? null,
            state: el.getAttribute(m.rowState),
            menu: el.querySelector(`[${m.menu}]`) !== null,
          }
        })
        return {
          rows,
          end,
          next: document.querySelector(`[${m.next}]`) !== null,
          retry: document.querySelector(`[${m.end}] [${m.retry}]`) !== null,
          unscoped: document.querySelector(`[${m.note}="scope"]`) !== null,
          marked: document.querySelector(`[${m.title}], [${m.hidden}]`) !== null,
        }
      },
      m,
    )
  let page = null
  expect(
    await until(async () => {
      page = await read()
      return page !== null
    }, 60_000),
    'Deleted items did not settle within a minute',
  )
  return page
}

/** What `page` (deletedPageNow) says is wrong, in a line that is safe to
 *  print, or null for a page that answered and can be read on from: a
 *  failed read, an answer that holds no rows, a read that stopped without
 *  moving, and a move to another page that failed. After a failed move
 *  the page keeps its rows and its end, shows Retry and takes its Next
 *  button away (src/components/pageFold.tsx), so a page that says more
 *  follows and offers no Next, or one that offers Retry, is no end of the
 *  list. */
export function deletedPageProblem(page) {
  const said = {
    failed: 'Deleted items could not load',
    held: 'Deleted items could not list this scope',
    stuck: 'Deleted items could not check part of the list',
  }[page.end]
  if (said) return said
  if (page.retry || (page.end === 'more' && !page.next))
    return 'Deleted items could not load another page'
  return null
}

/** Deletes for good, as Nora, an organization admin, in the signed-in app,
 *  every item Settings › Projects › Deleted items shows with `tag` (a
 *  run's tag, or TAG_ANY) at the start of its name, by the rule of
 *  deletedRowsOf, with All projects of her home organization as its scope
 *  and the tag as its search. Project items go first: deleting one also
 *  deletes the items deleted from its projects earlier
 *  (convex/model/deletedItems.ts beginPurge, phase purge_dependents), so
 *  the task items are read only after them, on a page of their own. It
 *  works a page at a time, at most 25 items one Delete now
 *  (P.purgeDeletedItems on the store's runner), and stays on a page until
 *  it holds nothing more of the tag to delete, then goes Next. An item
 *  that still moves into Deleted items or restores is waited for and sent
 *  again. It never deletes a row whose shown name lacks the tag, nor one
 *  that shows no name; those, a row Delete now is not offered for and
 *  anything left at DELETED_PURGE_MS become problem lines. `noted` hears
 *  of each item it deleted, in a line that names it (deletedName). Answers
 *  `{ absent }`, why this deployment has no Deleted items to read, which
 *  only its first page decides, or `{ problems }`, each one line that is
 *  safe to print. */
async function purgeDeleted(tag, noted) {
  const end = Date.now() + DELETED_PURGE_MS
  const problems = []
  for (const kind of ['Projects', 'Tasks']) {
    const absent = await openDeletedItems(kind, searchOf(tag))
    // the first page decides whether the app has Deleted items to read; a
    // later one that says so keeps what the passes before it found
    if (absent !== null && kind === 'Projects') return { absent }
    if (absent !== null) {
      problems.push(`Deleted items could not be read for its ${kind.toLowerCase()}: ${absent}`)
      break
    }
    for (;;) {
      if (Date.now() > end) {
        problems.push(
          `Deleted items still listed ${kind.toLowerCase()} with the tag after ${DELETED_PURGE_MS / 60_000} minutes; run --cleanup again`,
        )
        return { problems }
      }
      const page = await deletedPageNow()
      const said = deletedPageProblem(page)
      if (said) {
        problems.push(said)
        break
      }
      const rows = deletedRowsOf(page.rows, tag)
      if (rows.purge.length > 0) {
        // the store refuses a second action while one runs
        await until(
          async () =>
            !(await evaluate(app, () => window.PLANNER.deletedAction?.state === 'running')),
          60_000,
        )
        const ids = rows.purge.map((row) => row.id)
        const outcome = await evaluate(
          app,
          (ids) =>
            window.PLANNER.purgeDeletedItems(
              ids.map((id) => ({ id, org_id: window.PLANNER.homeOrg })),
            ),
          ids,
          120_000,
        )
        const answer = purgeAnswerOf(outcome, ids)
        for (const id of answer.done)
          noted(`${deletedName(rows.purge.find((row) => row.id === id))} in Deleted items`)
        if (answer.problem) {
          problems.push(answer.problem)
          return { problems }
        }
        // the live page drops what went and fills itself from the next one
        const left = [...answer.done, ...answer.gone]
        await until(
          async () =>
            await evaluate(
              app,
              ([attr, ids]) => ids.every((id) => !document.querySelector(`[${attr}="${id}"]`)),
              [DELETED_ITEMS_MARKS.row, left],
            ),
          60_000,
        )
        if (answer.again.length > 0) await sleep(2000)
        continue
      }
      if (rows.waiting.length > 0) {
        await sleep(2000)
        continue
      }
      if (rows.blocked.length > 0)
        problems.push(
          `Delete now is not offered for ${rows.blocked.map(deletedName).join(', ')} in Deleted items`,
        )
      if (rows.unnamed.length > 0)
        problems.push(
          `Deleted items lists ${rows.unnamed.length} row(s) without a name for the search, which it left`,
        )
      if (!page.next) break
      await app.locator(`[${DELETED_ITEMS_MARKS.next}]`).click()
      await sleep(500)
    }
  }
  return { problems }
}

/** What Settings › Projects › Deleted items still lists with `tag` at the
 *  start of a name, read as Nora with All projects of her home
 *  organization, kind All and the tag as its search, every page to its
 *  end: `{ absent }` as purgeDeleted answers it, or `{ left }`, the lines
 *  that are safe to print, one for each kind of row it found (deletedRowsOf
 *  but `blocked`, which counts with the rest), empty when nothing is left. */
async function deletedLeft(tag) {
  const absent = await openDeletedItems('All', searchOf(tag))
  if (absent !== null) return { absent }
  const end = Date.now() + DELETED_PURGE_MS
  const found = { items: 0, inside: 0, unnamed: 0 }
  for (;;) {
    const page = await deletedPageNow()
    const said = deletedPageProblem(page)
    if (said) return { left: [said] }
    const rows = deletedRowsOf(page.rows, tag)
    found.items += rows.purge.length + rows.waiting.length + rows.blocked.length
    found.inside += rows.inside.length
    found.unnamed += rows.unnamed.length
    if (!page.next) break
    if (Date.now() > end) return { left: ['Deleted items did not end within the time it has'] }
    await app.locator(`[${DELETED_ITEMS_MARKS.next}]`).click()
    await sleep(500)
  }
  return {
    left: [
      [found.items, 'Deleted item(s)'],
      [found.inside, 'task(s) with the tag inside a Deleted item'],
      [found.unnamed, 'Deleted items row(s) without a name'],
    ]
      .filter(([n]) => n > 0)
      .map(([n, what]) => `${n} ${what}`),
  }
}

/** Finds and removes everything whose name carries `tag` (a run's tag, or
 *  TAG_ANY for every run), in phases that each run whatever an earlier one
 *  did:
 *
 *  1. OAuth connections, personal tokens and agent keys, which need only
 *     the signed-in app, so no credential of a run outlives a REST outage;
 *     the agents come from API access's person filter (apiAccess.people),
 *     an organization admin's read whose rows tell an agent from a person,
 *     as the store holds nobody but Nora;
 *  2. with a temporary token for REST reads, projects (with their tasks,
 *     comments, files, grants and milestones), those REST lists and those
 *     Nora only manages, live and archived, from Settings' lists, tasks
 *     elsewhere and teams, deleted with the name REST gives; then, with
 *     or without that token, labels, which only the app deletes, found
 *     through the label picker's read (labels.picker), as the store holds
 *     no label, and then the Deleted items with the tag, which it deletes
 *     for good in the app (purgeDeleted), the projects and tasks just
 *     deleted and those the run deleted itself;
 *  3. the agents, each confirmed gone, over REST with the token, else by
 *     a mention search that no longer lists it;
 *  4. the temporary token, then a fresh read of every list, Settings'
 *     project lists and Deleted items included (deletedLeft), to prove
 *     that nothing with the tag is left. A failed request to create or
 *     remove the temporary token still fails the sweep even if the last
 *     check finds and removes that token.
 *
 *  Given `purged`, which a completed run passes once its own check deleted
 *  its Deleted items for good and found none left (purgeDeletedCheck), it
 *  reads Deleted items neither to delete nor to look, unless it removed
 *  something before them, which can have gone there, or a step before them
 *  failed, whose delete can have reached the server. A deployment whose
 *  app has no Deleted items to read (openDeletedItems) gets a NOTE instead,
 *  and its deleted projects and tasks stay there until the deployment's own
 *  expiry.
 *
 *  OAuth client registrations cannot be deleted and stay. Answers how many
 *  records it removed and the problems it met, each one line that is safe
 *  to print. No phase stops another. */
async function sweep(tag, label, { purged = false } = {}) {
  const matches = (name) => hasTag(tag, name)
  let removed = 0
  const problems = []
  // why the deployment has no Deleted items to read, once purgeDeleted said
  let deletedAbsent = null
  let readDeleted = true
  const note = (what) => {
    removed++
    say('NOTE', `${label}/removed`, what)
  }
  /** Runs one step; its failure is recorded and the sweep goes on. */
  const step = async (what, fn) => {
    try {
      await fn()
    } catch (error) {
      problems.push(`${what}: ${describe(error)}`)
      say('NOTE', `${label}/problem`, `${what}: ${describe(error)}`)
    }
  }
  /** The rows of `what`, an MCP access list `call` reads a batch at a time
   *  in the page for a search and a cursor, searched for the sweep's tag
   *  (appBatches); a failed read is a failure. */
  const appList = (what, call) =>
    appBatches(what, (cursor) => evaluate(app, call, [searchOf(tag), cursor]))
  /** The live top-level projects with the tag that Nora manages, from
   *  Settings' list of the parents she manages (projectSettings.projects
   *  with sub_project_parents), which also holds those she only manages; a
   *  failed read is a failure. */
  const managedLive = async () =>
    (
      await appBatches('managed projects', (cursor) =>
        evaluate(
          app,
          ([search, after]) =>
            window.PLANNER.subProjectParents(window.PLANNER.homeOrg, search, after),
          [searchOf(tag), cursor],
        ),
      )
    ).filter((p) => matches(p.name))
  /** The archived projects with the tag that Nora manages, from Settings ›
   *  Archived projects (projectSettings.archived), its entries alone, as a
   *  row beneath an archived parent goes with that parent; a failed read
   *  is a failure. */
  const managedArchived = async () =>
    (
      await appBatches('managed archived projects', (cursor) =>
        evaluate(
          app,
          ([search, after]) =>
            window.PLANNER.settingsArchivedProjects(window.PLANNER.homeOrg, search, after),
          [searchOf(tag), cursor],
        ),
      )
    ).filter((p) => !p.under && matches(p.name))
  /** The agents with the tag in Nora's organization, from API access's
   *  person filter (P.apiAccessPeople, apiAccess.people), which Nora reads
   *  as an organization admin and whose rows tell an agent from a person,
   *  a batch at a time, as the store holds nobody but Nora; a failed read
   *  is a failure. */
  const taggedAgents = async () => {
    const org = await evaluate(app, () => window.PLANNER.homeOrg)
    return (
      await appBatches('agents', (cursor) =>
        evaluate(app, ([search, after]) => window.PLANNER.apiAccessPeople(search, after), [
          searchOf(tag),
          cursor,
        ]),
      )
    )
      .filter((p) => p.agent && matches(p.name))
      .map((p) => ({ id: p.id, name: p.name, org }))
  }
  /** The keys of `agents`, read once in each agent's organization
   *  (tokens.agentKeys); a failed read is a failure, never no keys. */
  const agentKeysOf = async (agents) => {
    const byOrg = new Map()
    for (const a of agents) byOrg.set(a.org, [...(byOrg.get(a.org) ?? []), a.id])
    const keys = []
    for (const [org, ids] of byOrg) {
      const answer = await evaluate(app, ([o, list]) => window.PLANNER.agentKeys(o, list), [
        org,
        ids,
      ])
      expect(answer, 'the app could not list agent keys')
      for (const agent of answer.agents) keys.push(...agent.keys)
    }
    return keys
  }

  // 1. credentials, through the app alone
  await step('OAuth connections', async () => {
    const rows = await appList('OAuth connections', ([search, cursor]) =>
      window.PLANNER.connectedApps(search, cursor),
    )
    for (const c of rows.filter((c) => matches(c.clientName)))
      await step(`OAuth connection ${c.clientName}`, async () => {
        expect(
          await evaluate(app, (id) => window.PLANNER.revokeOAuthConnection(id), c.id),
          'the app could not delete it',
        )
        note(`OAuth connection ${c.clientName}`)
      })
  })
  await step('personal tokens', async () => {
    const rows = await appList('personal tokens', ([search, cursor]) =>
      window.PLANNER.personalTokens(search, cursor),
    )
    for (const t of rows.filter((t) => matches(t.name)))
      await step(`personal token ${t.name}`, async () => {
        expect(
          await removeTokenInApp(t.id, !!t.revokedAt),
          'the app could not revoke and delete it',
        )
        note(`personal token ${t.name}`)
      })
  })
  const agentIds = new Set()
  await step('agent keys', async () => {
    const agents = await taggedAgents()
    for (const a of agents) agentIds.add(a.id)
    if (!agents.length) return
    const keys = await agentKeysOf(agents)
    for (const key of keys.filter((k) => agentIds.has(k.agentId))) {
      const agent = agents.find((a) => a.id === key.agentId)
      await step(`agent key ${key.name} of ${agent.name}`, async () => {
        expect(
          await evaluate(
            app,
            async ({ id, revoked }) =>
              (revoked || (await window.PLANNER.revokeAgentKey(id))) &&
              (await window.PLANNER.deleteAgentKey(id)),
            { id: key.id, revoked: !!key.revokedAt },
          ),
          'the app could not revoke and delete it',
        )
        note(`agent key ${key.name} of ${agent.name}`)
      })
    }
  })

  // 2. records found over REST, with a temporary token minted in the app
  // like the New token dialog does. It ends after a day, should a killed
  // sweep never remove it.
  const tokenName = `${typeof tag === 'string' ? tag : `${TAG_PREFIX}000000`} cleanup token`
  let minted = null
  let cleaner = null
  let cleanupTokenRemoved = false
  await step('creating the temporary cleanup token', async () => {
    minted = await evaluate(
      app,
      async ([name, expiresAt]) =>
        window.PLANNER.createMcpToken(name, { access: 'write', expiresAt }),
      [tokenName, new Date(Date.now() + 86_400_000).toISOString()],
    )
    expect(minted?.secret, 'the app could not create it')
    cleaner = {
      secret: keep(minted.secret),
      profile: 'nora',
      label: 'cleanup token',
    }
  })
  try {
    if (cleaner) {
      await step('projects', async () => {
        const search = searchOf(tag)
        const projects = [
          ...(await projectRows(cleaner, { search })),
          ...(await projectRows(cleaner, { archived: true, search })),
        ].filter((p) => matches(p.name))
        // the app deletes a top-level project with its sub-projects
        for (const p of projects.filter((p) => !projects.some((q) => q.id === p.parent_id)))
          await step(`project ${p.name}`, async () => {
            await deleteProjectInApp(cleaner, p)
            note(`project ${p.name}`)
          })
      })
      // a live top-level project Nora only manages, such as
      // ui/admin-management's, which REST's lists leave out since the admin
      // access split, from Settings' list of the parents she manages
      // (projectSettings.projects with sub_project_parents)
      await step('managed projects', async () => {
        for (const p of await managedLive())
          await step(`managed project ${p.name}`, async () => {
            await deleteProjectInApp(cleaner, p)
            note(`project ${p.name}`)
          })
      })
      // an archived project Nora only manages, such as one a cleanup left
      // archived after her access went, which REST's archived list and the
      // store leave out, from Settings › Archived projects
      await step('managed archived projects', async () => {
        for (const p of await managedArchived())
          await step(`managed archived project ${p.name}`, async () => {
            await deleteProjectInApp(cleaner, p)
            note(`project ${p.name}`)
          })
      })
      await step('tasks', async () => {
        for (const task of await findTasks(cleaner, tag))
          await step(`task ${task.key}`, async () => {
            const r = await rest(cleaner, 'DELETE', `/tasks/${task.id}`)
            expect(r.status === 200 || r.status === 404, `DELETE answered HTTP ${r.status}`)
            note(`task ${task.key} ${task.title}`)
          })
      })
      await step('teams', async () => {
        const tagged = await restRows(cleaner, '/teams', 'teams', { search: searchOf(tag) })
        for (const team of tagged.filter((t) => matches(t.name)))
          await step(`team ${team.name}`, async () => {
            // with the organization and the name the REST row says, as
            // Settings › Teams presses it; the server refuses the last team
            expect(
              await evaluate(app, deleteTeamInApp, { id: team.id, name: team.name }),
              'the app could not delete it',
            )
            note(`team ${team.name}`)
          })
      })
    }
    // labels, which only the app deletes, so they go without the token too,
    // found through the label picker's read (P.labelChoices, labels.picker)
    // a batch at a time, as the store holds no label
    await step('labels', async () => {
      const labels = (
        await appBatches('labels', (cursor) =>
          evaluate(
            app,
            ([search, after]) =>
              window.PLANNER.labelChoices({ org: window.PLANNER.homeOrg, search, cursor: after }),
            [searchOf(tag), cursor],
          ),
        )
      ).filter((l) => matches(l.name))
      for (const label of labels)
        await step(`label ${label.name}`, async () => {
          // the app's delete sends the label as the picker's row shows it
          expect(
            await evaluate(app, removeLabelInApp, {
              id: label.id,
              name: label.name,
              color: label.color,
            }),
            'the app could not delete it',
          )
          note(`label ${label.name}`)
        })
    })

    // the projects and tasks deleted above, and those the run deleted
    // itself, which wait in Deleted items until an admin deletes them for
    // good, through the app alone, so they go without the token too
    readDeleted = !purged || removed > 0 || problems.length > 0
    if (readDeleted)
      await step('Deleted items', async () => {
        const done = await purgeDeleted(tag, note)
        if (done.absent) {
          deletedAbsent = done.absent
          say(
            'NOTE',
            `${label}/deleted-items`,
            `${done.absent}, so nothing went from Deleted items`,
          )
        } else for (const problem of done.problems) problems.push(`Deleted items: ${problem}`)
      })

    // 3. the agents, whose keys went in phase 1. The app removes an agent
    // in the background, so each removal is confirmed on the server.
    await step('agents', async () => {
      for (const agent of await taggedAgents()) {
        agentIds.add(agent.id)
        await step(`agent ${agent.name}`, async () => {
          // in the agent's own organization, which the server removes it from
          await evaluate(app, (a) => window.PLANNER.removeUser(a.id, { orgId: a.org }), agent)
          await settled()
          // over REST with the token, else by API access's person
          // filter, which no longer lists a removed agent
          expect(
            await until(async () =>
              cleaner
                ? (await rest(cleaner, 'GET', `/users/${agent.id}`)).status === 404
                : !(await taggedAgents()).some((a) => a.id === agent.id),
            ),
            'it is still in the organization',
          )
          note(`agent ${agent.name}`)
        })
      }
    })

    // what REST can see must be gone before the token goes
    if (cleaner)
      await step('the check for leftovers over REST', async () => {
        const search = searchOf(tag)
        const projects = [
          ...(await projectRows(cleaner, { search })),
          ...(await projectRows(cleaner, { archived: true, search })),
        ].filter((p) => matches(p.name))
        const tasks = await findTasks(cleaner, tag)
        const teams = (await restRows(cleaner, '/teams', 'teams', { search })).filter((t) =>
          matches(t.name),
        )
        const labels = (await restRows(cleaner, '/labels', 'labels', { search })).filter((l) =>
          matches(l.name),
        )
        const users = (await restRows(cleaner, '/users', 'users', { search })).filter(
          (u) => u.kind === 'agent' && matches(u.name),
        )
        const left = [
          [projects.length, 'project'],
          [tasks.length, 'task'],
          [teams.length, 'team'],
          [labels.length, 'label'],
          [users.length, 'agent'],
        ].filter(([n]) => n > 0)
        expect(
          !left.length,
          `still there: ${left.map(([n, what]) => `${n} ${what}(s)`).join(', ')}`,
        )
      })
  } finally {
    // 4. the temporary token, then a fresh look at every app list
    if (minted?.id)
      await step('removing the temporary cleanup token', async () => {
        expect(await removeTokenInApp(minted.id, false), 'the app could not revoke and delete it')
        cleanupTokenRemoved = true
      })
  }
  await step('the check for leftovers in the app', async () => {
    // a cold reload, so no list comes from what this page painted
    await openUsers()
    const readTokens = async () =>
      (
        await appList('personal tokens', ([search, cursor]) =>
          window.PLANNER.personalTokens(search, cursor),
        )
      ).filter((t) => matches(t.name))
    let tokens = await readTokens()
    if (!cleanupTokenRemoved) {
      const own = ownCleanupTokens(tokens, { id: minted?.id, name: tokenName })
      for (const t of own)
        if (await removeTokenInApp(t.id, !!t.revokedAt))
          note(`personal token ${t.name}, on the last look`)
      tokens = await readTokens()
    }
    const connections = (
      await appList('OAuth connections', ([search, cursor]) =>
        window.PLANNER.connectedApps(search, cursor),
      )
    ).filter((c) => matches(c.clientName))
    const agents = await taggedAgents()
    const keys = (await agentKeysOf(agents)).filter((k) => agentIds.has(k.agentId))
    // the projects Nora only manages, which no REST list holds
    const managed = [...(await managedLive()), ...(await managedArchived())]
    // Deleted items, read afresh, unless the deployment has none to read
    const deleted = readDeleted && deletedAbsent === null ? await deletedLeft(tag) : { left: [] }
    const left = [
      [tokens.length, 'personal token'],
      [connections.length, 'OAuth connection'],
      [agents.length, 'agent'],
      [keys.length, 'agent key'],
      [managed.length, 'managed project'],
    ]
      .filter(([n]) => n > 0)
      .map(([n, what]) => `${n} ${what}(s)`)
    // a second look that could not read Deleted items proves nothing
    left.push(...(deleted.absent ? [`Deleted items unread (${deleted.absent})`] : deleted.left))
    expect(!left.length, `still there: ${left.join(', ')}`)
  })
  return { removed, problems }
}

/** Revokes (unless it already is) and deletes one of Nora's personal
 *  tokens through the app's store, which it shows first when the page has
 *  none (inApp). Answers whether both were accepted. */
async function removeTokenInApp(id, revoked) {
  return await inApp(
    async ({ id, revoked }) =>
      (revoked || (await window.PLANNER.revokeMcpToken(id))) &&
      (await window.PLANNER.deleteMcpToken(id)),
    { id, revoked },
  )
}

/** Deletes team `team` (its REST row's id and name) in the app, as
 *  Settings › Teams presses it with the home organization and the name it
 *  showed (P.removeAccess), and answers whether the server deleted it. It
 *  runs in the page through evaluate, so it names nothing outside itself.
 *  The store holds only Nora's own teams, so the name is the row's. */
function deleteTeamInApp(team) {
  return window.PLANNER.removeAccess(
    { kind: 'deleteTeam', teamId: team.id, orgId: window.PLANNER.homeOrg, label: team.name },
    { to: null },
  )
}

/** Tasks whose title carries the tag, active and archived. The default
 *  list holds the active tasks of active projects only, so the active tasks
 *  of each archived project, a sub-project archived on its own included, are
 *  read by naming that project. Archived tasks are listed one top-level
 *  project at a time, active and archived ones. */
async function findTasks(cred, tag) {
  const fragment = typeof tag === 'string' ? tag : TAG_PREFIX
  const found = new Map()
  const take = (rows) => {
    for (const row of rows ?? []) if (hasTag(tag, row.title)) found.set(row.id, row)
  }
  const search = encodeURIComponent(fragment)
  /** Reads one task list to its end with readOk, so a server failure is
   *  tried again. */
  const readAll = async (path) =>
    take(await taskPages((cursor) => readOk(cred, withCursor(path, cursor)), 'GET /v1/tasks'))
  await readAll(`/tasks?search=${search}&limit=200`)
  const archivedProjects = await projectRows(cred, { archived: true })
  for (const p of archivedProjects)
    await readAll(`/tasks?project=${p.id}&search=${search}&limit=200`)
  const projects = [...(await projectRows(cred)), ...archivedProjects].filter(
    (p) => p.parent_id === null,
  )
  for (const p of projects)
    await readAll(`/tasks?archived=true&project=${p.id}&search=${search}&limit=200`)
  return [...found.values()]
}

/* ------------------------------------------------------------- the checks */

const PERSON_READ_ONLY = 'this credential can only read'
const VIEWER_READ_ONLY = 'this agent is a Viewer and can only read'
const AGENT_NO_WRITE = 'this agent has no write access to that project'
const MCP_NO_WRITE = 'your account has no write access to that project'
const REST_MISSING = 'missing agent key (Authorization: Bearer qva_…)'
const OAUTH_GONE = 'OAuth connection is invalid, expired or disconnected'
/** A write that kept conflicting, or kept running out of time, and changed
 *  nothing (convex/machine/shared.ts WRITE_CONFLICT_MESSAGE and
 *  WRITE_TIMEOUT_MESSAGE): REST's 503 error and MCP's tool error. */
export const WRITE_CONFLICT =
  'the request conflicted with other changes made at the same time and changed nothing; send it again'
const WRITE_TIMEOUT =
  'the request took too long and changed nothing; send it again, or change less at once if it keeps happening'
const changedNothing = (error) => error === WRITE_CONFLICT || error === WRITE_TIMEOUT
const NOT_SAME_FAMILY = 'a subtask must be in the same sub-project as its parent task'
/** The refusal of a move of a subtask that keeps its parent
 *  (convex/model/issues.ts MOVE_SUBTASK_RULE). */
const MOVE_OUT_OF_FAMILY =
  "a subtask stays in its parent task's sub-project; to move it to another sub-project, detach it from its parent in the same change"
const UPLOAD_MISSING = 'upload not found or expired; start a new upload'
const UPLOAD_URL_USED = 'this upload URL has already been used; start a new upload'
const UNKNOWN_PROJECT = 'project must name a project by uuid, number or key'
const GROUP_STATUS = 'status cannot be set on a task with subtasks, so update its subtasks instead'

/** The state the checks share. */
const run = {}

/** What the run's steps share on the deployment, as the plan's claims name
 *  it (runPlan). A step holds a thing when it checks it whole, as a count
 *  or a full list, or would race another step over it, and shares it when
 *  it changes it in a way only a step that holds it notices. */
export const SHARED = {
  mTasks: "the active tasks of the run's project",
  mArchived: "the archived tasks of the run's project",
  mMilestones: "the milestones of the run's project",
  taggedProjects: 'the live projects with the run tag that the Standard agent reads',
  taggedTeams: 'the teams with the run tag',
  runTeam: "the run's team, its members and its grants on the run's project",
  labels: "the organization's labels and the tasks they are on",
  alphaGrants: "Alpha's grants and the people who read it",
  tokens: "Nora's personal tokens with the run tag",
  deleted: "Deleted items of the run's project",
  counts: "the organization's overview counts, which an archive, a restore or a delete regroups",
  favorites: "Nora's star on the run's project",
  prefs: "Nora's view preferences, which every load of the app saves whole, as it read them",
  noraInbox: "Nora's Inbox and her item of t0",
  t0Files: "t0's files, which its window shows above Linked tasks",
  stdInbox: "the Standard agent's Inbox",
  secondProject: "the run's second project, or the project a step makes in its place",
}

/** Whether `cred` may write `project` (one of run.projects). */
function writes(cred, project) {
  const inverted = cred.group && cfg.invert.has(cred.group)
  const credentialWrites = cred.canWrite !== !!inverted
  if (!credentialWrites) return false
  if (cred.who === 'std') {
    if (project === 'A') return true
    return project === 'Z' && cfg.invert.has('other-project')
  }
  return cred.who !== 'viewer'
}

/** `GET /v1/me` and `get_me` describe the credential and its user. */
async function checkIdentity(cred) {
  const expectedAccess = cred.canWrite !== (cred.group ? cfg.invert.has(cred.group) : false)
  const verify = (me, surface) => {
    eq(me.user.name, cred.actor, `${surface} user name`)
    eq(me.user.kind, cred.who === 'nora' ? 'person' : 'agent', `${surface} user kind`)
    eq(me.organization.slug, ORG_SLUG, `${surface} organization`)
    eq(me.credential.kind, cred.kind, `${surface} credential kind`)
    eq(me.credential.access, expectedAccess ? 'write' : 'read', `${surface} credential access`)
    eq(me.credential.name, cred.name, `${surface} credential name`)
    eq(me.credential.expires_at, null, `${surface} expiry`)
    eq(me.billing.read_only, false, `${surface} billing pause`)
  }
  if (cred.kind !== 'oauth') {
    await check(`${cred.id}/rest/me`, async () => verify(await restOk(cred, 'GET', '/me'), 'REST'))
  } else {
    await check(`${cred.id}/rest/refused`, async () => {
      const r = await rest(cred, 'GET', '/me')
      expect(
        r.status === 401 && r.json?.error === REST_MISSING,
        `wanted 401 ${short(REST_MISSING)}, got ${r.status} ${short(r.json?.error)}`,
      )
    })
  }
  await check(`${cred.id}/mcp/get_me`, async () => verify(await toolOk(cred, 'get_me'), 'MCP'))
}

/** Reads every credential should manage over REST and MCP. */
async function checkReads(cred) {
  const { M, A, Z } = run.projects
  const flagsOk = (rows, surface) => {
    for (const [key, p] of Object.entries({ M, A, Z })) {
      const row = rows.find((r) => r.id === p.id)
      expect(row, `${surface} project list lacks ${p.name}`)
      eq(row.access.read, true, `${surface} read flag on ${key}`)
      eq(row.access.write, writes(cred, key), `${surface} write flag on ${key}`)
    }
  }
  if (cred.kind !== 'oauth') {
    await check(`${cred.id}/rest/reads`, async () => {
      flagsOk(await projectRows(cred, { search: run.tag }), 'REST')
      const detail = await restOk(cred, 'GET', `/projects/${A.id}`)
      eq(detail.lead_name, run.nora.name, 'project lead')
      const tasks = await restTasks(cred, `/tasks?project=${M.id}&limit=200`)
      expect(
        tasks.some((t) => t.id === run.t0.id),
        'the task list lacks the fixture task',
      )
      eq((await restOk(cred, 'GET', `/tasks/${run.t0.key}`)).title, run.t0.title, 'task title')
      expect(Array.isArray(await restOk(cred, 'GET', `/tasks/${run.t0.key}/comments`)), 'comments')
      expect(Array.isArray(await restOk(cred, 'GET', `/tasks/${run.t0.key}/activity`)), 'activity')
      expectPage(
        await restOk(cred, 'GET', `/tasks/${run.t0.key}/attachments`),
        'attachments',
        'GET /v1/tasks/{ref}/attachments',
      )
      const users = await restRows(cred, '/users', 'users', { search: run.tag })
      expect(
        users.some((u) => u.id === run.agents.std.id),
        'the roster lacks the Standard agent',
      )
      eq(
        (await restOk(cred, 'GET', `/users/${run.agents.std.id}`)).id,
        run.agents.std.id,
        'GET /v1/users/{id}',
      )
      expectPage(await restOk(cred, 'GET', '/labels?limit=1'), 'labels', 'GET /v1/labels')
      expectPage(await restOk(cred, 'GET', '/teams?limit=1'), 'teams', 'GET /v1/teams')
      await restOk(cred, 'GET', '/workload?weeks=1')
      return 'me, projects, project, tasks, task, comments, activity, attachments, users, labels, teams, workload'
    })
  }
  await check(`${cred.id}/mcp/reads`, async () => {
    flagsOk(await mcpProjectRows(cred, { search: run.tag }), 'MCP')
    eq((await toolOk(cred, 'get_project', { project: A.id })).id, A.id, 'get_project')
    const tasks = await mcpTasks(cred, { project: M.id, limit: 200 })
    expect(
      tasks.some((t) => t.id === run.t0.id),
      'list_tasks lacks the fixture task',
    )
    eq((await toolOk(cred, 'get_task', { ref: run.t0.key })).title, run.t0.title, 'get_task')
    expect(Array.isArray(await toolOk(cred, 'list_comments', { ref: run.t0.key })), 'list_comments')
    expect(Array.isArray(await toolOk(cred, 'list_task_activity', { ref: run.t0.key })), 'activity')
    expect(
      (await mcpRows(cred, 'list_users', 'users', { search: run.tag })).some(
        (u) => u.id === run.agents.std.id,
      ),
      'list_users',
    )
    expectPage(await toolOk(cred, 'list_teams', { limit: 1 }), 'teams', 'list_teams')
    await toolOk(cred, 'get_workload', { weeks: 1 })
    return 'list_projects, get_project, list_tasks, get_task, list_comments, list_task_activity, list_users, list_teams, get_workload'
  })
}

/** The workload pages people with a cursor on both surfaces (#workload):
 *  pages of WORKLOAD_PAGE people hold every person once, the run's agents
 *  among them with one week of hours, the same over REST and MCP, and a
 *  cursor of another window, an offset and a limit out of range are
 *  refused. Every page names from_week, so a run that crosses into a new
 *  week keeps one window. */
async function workloadPageChecks() {
  const w = run.creds.writeToken
  await check('machine/workload-pages', async () => {
    const me = await restOk(w, 'GET', '/me')
    const week = weekOf(todayUtc(), me.organization.week_start)
    const q = `/workload?weeks=1&from_week=${week}`
    const rest = await workloadPeople(
      (cursor) => restOk(w, 'GET', withCursor(`${q}&limit=${WORKLOAD_PAGE.rest}`, cursor)),
      'GET /v1/workload',
    )
    const ids = rest.map((p) => p.id)
    expect(new Set(ids).size === ids.length, 'the REST pages list a person twice')
    for (const agent of [run.agents.std, run.agents.viewer]) {
      const rows = rest.filter((p) => p.id === agent.id)
      eq(rows.length, 1, `${agent.name} in the REST pages`)
      eq(rows[0].status, 'ok', `${agent.name}'s status`)
      eq(rows[0].hours?.length, 1, `${agent.name}'s weeks of hours`)
    }
    const mcp = await workloadPeople(
      (cursor) =>
        toolOk(w, 'get_workload', {
          weeks: 1,
          from_week: week,
          limit: WORKLOAD_PAGE.mcp,
          ...(cursor === null ? {} : { cursor }),
        }),
      'get_workload',
    )
    same(
      mcp.map((p) => p.id),
      ids,
      'the people of get_workload pages',
    )
    const first = await restOk(w, 'GET', `${q}&limit=1`)
    expect(typeof first?.next_cursor === 'string', 'a workload page of one ended the list')
    const cursor = encodeURIComponent(first.next_cursor)
    await restRefusal(
      w,
      'GET',
      `/workload?weeks=2&from_week=${week}&limit=1&cursor=${cursor}`,
      undefined,
      400,
      WORKLOAD_REFUSALS.cursor,
    )
    await restRefusal(w, 'GET', `${q}&offset=5`, undefined, 400, WORKLOAD_REFUSALS.offset)
    await restRefusal(w, 'GET', `${q}&limit=0`, undefined, 400, WORKLOAD_REFUSALS.limit)
    eq(
      await toolRefusal(w, 'get_workload', { weeks: 1, from_week: week, offset: 3 }),
      WORKLOAD_REFUSALS.offset,
      'get_workload offset 3',
    )
    return `${ids.length} people in REST pages of ${WORKLOAD_PAGE.rest} and MCP pages of ${WORKLOAD_PAGE.mcp}; another window's cursor, an offset and limit=0 refused`
  })
}

/** The user, label, team and member lists page with a cursor and search by
 *  name on both surfaces (#users, #teams, #labels). Pages of PEOPLE_PAGE
 *  users hold every user once, the run's agents among them, the same over
 *  REST and MCP, and a search with the run's tag finds exactly those
 *  agents. The run's team, with the two agents put in it for the step, has
 *  a member_count equal to the members its pages list one a page on both
 *  surfaces, and they leave it again, so later steps find it as before. A
 *  label the step makes is found by a search without its accent, and the
 *  step deletes it again in the app, the only place a label is deleted, so
 *  the run leaves nothing to its sweep. An offset, a limit out of range, a
 *  cursor of another search and a users cursor sent to the teams list are
 *  refused, and a users cursor of REST continues on MCP. */
async function peopleListChecks() {
  const w = run.creds.writeToken
  await check('machine/people-lists', async () => {
    const agents = [run.agents.std, run.agents.viewer]
    const agentIds = agents.map((a) => a.id).sort()
    const ids = (rows) => rows.map((r) => r.id)
    const users = await restRows(w, '/users', 'users', { limit: PEOPLE_PAGE.rest })
    expect(new Set(ids(users)).size === users.length, 'the REST pages list a user twice')
    for (const agent of agents)
      eq(users.filter((u) => u.id === agent.id).length, 1, `${agent.name} in the REST pages`)
    same(
      ids(await mcpRows(w, 'list_users', 'users', { limit: PEOPLE_PAGE.mcp })),
      ids(users),
      'the users of list_users pages',
    )
    same(
      ids(await restRows(w, '/users', 'users', { search: run.tag })).sort(),
      agentIds,
      'the users GET /v1/users finds by the run tag',
    )
    same(
      ids(await mcpRows(w, 'list_users', 'users', { search: run.tag.toUpperCase() })).sort(),
      agentIds,
      'the users list_users finds by the run tag',
    )
    // the run's team with the two agents in it, then without them again
    const team = run.team
    expect(team, 'the run has no team')
    for (const agent of agents) await restOk(w, 'PUT', `/teams/${team.id}/members/${agent.id}`, {})
    try {
      const summary = await restOk(w, 'GET', `/teams/${team.id}`)
      eq(summary.member_count, 2, 'the team member_count')
      expect(!('members' in summary), 'GET /v1/teams/{id} still answers members')
      const paged = { limit: PEOPLE_PAGE.members }
      const restMembers = await restRows(w, `/teams/${team.id}/members`, 'members', paged)
      same(ids(restMembers).sort(), agentIds, "the team's members over REST")
      const mcpMembers = await mcpRows(w, 'list_team_members', 'members', {
        team_id: team.id,
        ...paged,
      })
      same(ids(mcpMembers), ids(restMembers), "the team's members over MCP")
      const page = await toolOk(w, 'list_team_members', { team_id: team.id, limit: 1 })
      eq(page.team.member_count, restMembers.length, 'member_count beside the member pages')
      same(
        await restRows(w, '/teams', 'teams', { search: run.tag }),
        [{ id: team.id, name: summary.name, member_count: 2 }],
        'the teams GET /v1/teams finds by the run tag',
      )
    } finally {
      for (const agent of agents)
        await rest(w, 'DELETE', `/teams/${team.id}/members/${agent.id}`, {
          on_held_tasks: 'leave',
        })
    }
    eq((await restOk(w, 'GET', `/teams/${team.id}`)).member_count, 0, 'the team after the step')
    // a label of the step's own, found without its accent
    const label = await restOk(w, 'POST', '/labels', {
      name: `${run.tag} Étiquette`,
      color: '#2563EB',
    })
    same(
      ids(await restRows(w, '/labels', 'labels', { search: `etiquette ${run.tag}` })),
      [label.id],
      'the label GET /v1/labels finds without its accent',
    )
    same(
      ids(await mcpRows(w, 'list_labels', 'labels', { search: `${run.tag} ETIQUETTE` })),
      [label.id],
      'the label list_labels finds without its accent',
    )
    await showApp()
    expect(
      await evaluate(app, removeLabelInApp, { id: label.id, name: label.name, color: label.color }),
      'the app could not delete the label',
    )
    expect(
      await until(async () =>
        (await restRows(w, '/labels', 'labels', { search: run.tag })).every(
          (l) => l.id !== label.id,
        ),
      ),
      'GET /v1/labels still lists the deleted label',
    )
    // the refusals, and a REST cursor that MCP continues
    await restRefusal(w, 'GET', '/users?offset=1', undefined, 400, PEOPLE_REFUSALS.offset)
    await restRefusal(w, 'GET', '/users?limit=0', undefined, 400, PEOPLE_REFUSALS.limit)
    eq(
      await toolRefusal(w, 'list_users', { offset: 1 }),
      PEOPLE_REFUSALS.offset,
      'list_users offset 1',
    )
    const first = await restOk(w, 'GET', '/users?limit=1')
    expect(typeof first?.next_cursor === 'string', 'a users page of one ended the list')
    await restRefusal(
      w,
      'GET',
      withQuery('/users', { limit: 1, search: run.tag, cursor: first.next_cursor }),
      undefined,
      400,
      PEOPLE_REFUSALS.cursor,
    )
    await restRefusal(
      w,
      'GET',
      withQuery('/teams', { cursor: first.next_cursor }),
      undefined,
      400,
      PEOPLE_REFUSALS.cursor,
    )
    const second = await toolOk(w, 'list_users', { limit: 1, cursor: first.next_cursor })
    eq(second.users[0]?.id, ids(users)[1], 'list_users after a cursor of GET /v1/users')
    return `${users.length} users in REST pages of ${PEOPLE_PAGE.rest} and MCP pages of ${PEOPLE_PAGE.mcp}, the run's agents by its tag, its team's 2 members one a page and its label without the accent on both surfaces; offset, limit=0 and other lists' cursors refused`
  })
}

/** machine/task-details: a group of the run's own, named with its tag in
 *  Alpha, with three subtasks, links to the run's two fixture tasks, the
 *  write token's person and the Standard agent following it and two text
 *  files. REST GET /v1/tasks/{ref} and MCP get_task must answer each list
 *  whole on its first page, every cursor null, `following` true, the
 *  cursor before its array in MCP's text and a download link on each file.
 *  Each list then pages at limit 1 over REST GET /v1/tasks/{ref}/<list> and
 *  MCP list_task_related to its end, within its rows and two pages more,
 *  every page moving on, in the details' order, and a REST cursor continues
 *  on MCP. Then the refusals: an offset, a limit of 0, a subtasks cursor
 *  sent to the links route, a cursor of another task and an unknown query
 *  parameter, each with its sentence. A backend before the paged details
 *  answers no cursors and 404 for the new routes, so the step fails there.
 *  The rows are left to the run's sweep. */
async function taskDetailChecks() {
  const w = run.creds.writeToken
  const s = run.creds.stdKey
  await check('machine/task-details', async () => {
    const A = run.projects.A
    const group = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} details group`,
    })
    run.created.push(group)
    const kids = []
    for (let i = 0; i < 3; i++) {
      const kid = await restOk(w, 'POST', '/tasks', {
        project: A.id,
        title: `${run.tag} details subtask ${i}`,
        parent: group.key,
      })
      run.created.push(kid)
      kids.push(kid)
    }
    for (const other of [run.t0, run.tz])
      await restOk(w, 'POST', `/tasks/${group.key}/links`, { task: other.key, kind: 'relates' })
    for (const cred of [w, s]) await restOk(cred, 'PUT', `/tasks/${group.key}/following`)
    const files = []
    for (let i = 0; i < 2; i++)
      files.push(
        await toolOk(w, 'attach_text_file', {
          ref: group.key,
          name: `${run.tag} details note ${i}.txt`,
          text: `Note ${i} of the task details step.`,
        }),
      )
    const ids = (rows) => rows.map((r) => r.id)
    const want = {
      subtasks: ids(kids),
      links: ids([run.t0, run.tz].toSorted((a, b) => a.num - b.num)),
      followers: [w.userId, run.agents.std.id].toSorted(),
      attachments: ids(files),
    }
    const details = {
      REST: await restOk(w, 'GET', `/tasks/${group.key}`),
      MCP: await toolOk(w, 'get_task', { ref: group.key }),
    }
    for (const [surface, d] of Object.entries(details)) {
      for (const list of TASK_LISTS) {
        eq(d[`${list}_next_cursor`], null, `${surface} ${list}_next_cursor`)
        const got = ids(d[list] ?? [])
        same(list === 'followers' ? got.toSorted() : got, want[list], `${surface} ${list}`)
      }
      eq(d.following, true, `${surface} following`)
      eq(d.has_more_subtasks, false, `${surface} has_more_subtasks`)
      expect(
        d.attachments.every((a) => typeof a.url === 'string'),
        `${surface} attachments without a download link`,
      )
    }
    const keys = Object.keys(details.MCP)
    for (const list of TASK_LISTS)
      eq(keys.indexOf(`${list}_next_cursor`) + 1, keys.indexOf(list), `${list}_next_cursor's place`)
    let pages = 0
    for (const list of TASK_LISTS) {
      const order = ids(details.REST[list])
      const most = order.length + 2
      const restPaged = await movingPages(
        (cursor) => readOk(w, withQuery(`/tasks/${group.key}/${list}`, { limit: 1, cursor })),
        `GET /v1/tasks/{ref}/${list}`,
        list,
        most,
      )
      same(ids(restPaged), order, `the ${list} of GET /v1/tasks/{ref}/${list}`)
      const mcpPaged = await movingPages(
        (cursor) =>
          toolOk(w, 'list_task_related', {
            ref: group.key,
            list,
            limit: 1,
            ...(cursor === null ? {} : { cursor }),
          }),
        `list_task_related ${list}`,
        list,
        most,
      )
      same(ids(mcpPaged), order, `the ${list} of list_task_related`)
      const first = await restOk(w, 'GET', `/tasks/${group.key}/${list}?limit=1`)
      expect(typeof first.next_cursor === 'string', `a ${list} page of one ended the list`)
      const next = await toolOk(w, 'list_task_related', {
        ref: group.key,
        list,
        limit: 1,
        cursor: first.next_cursor,
      })
      eq(next[list][0]?.id, order[1], `list_task_related ${list} after a REST cursor`)
      pages += order.length
    }
    // the refusals
    const path = `/tasks/${group.key}`
    await restRefusal(
      w,
      'GET',
      `${path}/subtasks?offset=1`,
      undefined,
      400,
      TASK_LIST_REFUSALS.offset,
    )
    await restRefusal(
      w,
      'GET',
      `${path}/subtasks?limit=0`,
      undefined,
      400,
      TASK_LIST_REFUSALS.limit,
    )
    eq(
      await toolRefusal(w, 'list_task_related', { ref: group.key, list: 'subtasks', offset: 1 }),
      TASK_LIST_REFUSALS.offset,
      'list_task_related offset 1',
    )
    const cursor = (await restOk(w, 'GET', `${path}/subtasks?limit=1`)).next_cursor
    await restRefusal(
      w,
      'GET',
      withQuery(`${path}/links`, { cursor }),
      undefined,
      400,
      TASK_LIST_REFUSALS.cursor,
    )
    await restRefusal(
      w,
      'GET',
      withQuery(`/tasks/${run.t0.key}/subtasks`, { cursor }),
      undefined,
      400,
      TASK_LIST_REFUSALS.cursor,
    )
    await restRefusal(
      w,
      'GET',
      `${path}/followers?page=2`,
      undefined,
      400,
      'unknown query parameter "page"; this request takes limit, cursor, offset',
    )
    return `a group with ${want.subtasks.length} subtasks, ${want.links.length} links, ${want.followers.length} followers and ${want.attachments.length} files, whole with null cursors on both surfaces, ${pages} pages of one over each, a REST cursor on MCP; offset, limit=0, another list's and another task's cursors and an unknown parameter refused`
  })
}

/** machine/project-lists: REST GET /v1/projects and MCP list_projects page
 *  the run's projects, found by the run's tag, at limit 1 to their ends
 *  with the Standard agent's key, in tree order: M first, then its tagged
 *  sub-projects in key order, Alpha and Zulu among them (the name caps
 *  step leaves a tagged sub-project of M too), the same rows on both
 *  surfaces, every page moving on, and a REST cursor goes on over MCP. A
 *  search for the tag with `project` lists M alone, so a matching parent
 *  brings none of its sub-projects, one with `Alpha` lists Alpha alone, and
 *  Alpha's key finds Alpha. The agent's flags are the run's (writes). Then
 *  the refusals: an offset, a limit of 0, an active list's cursor sent with
 *  archived=true, a users cursor and an unknown query parameter, each with
 *  its sentence. A backend before the paged lists answers an array, so the
 *  step fails there. */
async function projectListChecks() {
  const s = run.creds.stdKey
  await check('machine/project-lists', async () => {
    const { M, A, Z } = run.projects
    const search = run.tag
    const ids = (rows) => rows.map((p) => p.id)
    const most = projectPagesMax(1)
    const viaRest = await movingPages(
      (cursor) => readOk(s, withQuery('/projects', { search, limit: 1, cursor })),
      'GET /v1/projects',
      'projects',
      most,
    )
    const viaMcp = await movingPages(
      (cursor) =>
        toolOk(
          s,
          'list_projects',
          cursor === null ? { search, limit: 1 } : { search, limit: 1, cursor },
        ),
      'list_projects',
      'projects',
      most,
    )
    same(ids(viaMcp), ids(viaRest), 'the same pages on both surfaces')
    eq(viaRest[0]?.id, M.id, 'M comes first')
    const subs = viaRest.slice(1)
    expect(
      subs.every((p) => p.parent_id === M.id),
      "a row after M is not one of M's sub-projects",
    )
    const keys = subs.map((p) => p.key)
    same(
      keys,
      [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      "M's sub-projects in key order",
    )
    for (const p of [A, Z])
      expect(
        subs.some((r) => r.id === p.id),
        `the pages lack ${p.name}`,
      )
    for (const [key, p] of Object.entries({ M, A, Z }))
      eq(
        viaRest.find((r) => r.id === p.id)?.access.write,
        writes(s, key),
        `the Standard agent's write flag on ${key}`,
      )
    // a REST cursor goes on over MCP
    const first = await readOk(s, withQuery('/projects', { search, limit: 1 }))
    expect(typeof first?.next_cursor === 'string', 'a projects page of one ended the list')
    const rest = await movingPages(
      (cursor) =>
        toolOk(s, 'list_projects', { search, limit: 1, cursor: cursor ?? first.next_cursor }),
      'list_projects after GET /v1/projects',
      'projects',
      most,
    )
    same(ids([...first.projects, ...rest]), ids(viaRest), 'a REST cursor continued on MCP')
    // a project's own name or its key
    same(
      ids(await restRows(s, '/projects', 'projects', { search: `${run.tag} project`, most })),
      [M.id],
      'a matching parent brings its sub-projects',
    )
    same(
      ids(await mcpRows(s, 'list_projects', 'projects', { search: `${run.tag} Alpha` }, most)),
      [A.id],
      'a matching sub-project shows alone',
    )
    expect(
      (await restRows(s, '/projects', 'projects', { search: A.key, most })).some(
        (p) => p.id === A.id,
      ),
      "Alpha's key does not find Alpha",
    )
    // the refusals
    await restRefusal(s, 'GET', '/projects?offset=1', undefined, 400, PROJECT_REFUSALS.offset)
    await restRefusal(s, 'GET', '/projects?limit=0', undefined, 400, PROJECT_REFUSALS.limit)
    eq(
      await toolRefusal(s, 'list_projects', { offset: 1 }),
      PROJECT_REFUSALS.offset,
      'list_projects offset 1',
    )
    const active = await readOk(s, '/projects?limit=1')
    expect(typeof active?.next_cursor === 'string', 'a projects page of one ended the list')
    await restRefusal(
      s,
      'GET',
      withQuery('/projects', { archived: 'true', cursor: active.next_cursor }),
      undefined,
      400,
      PROJECT_REFUSALS.cursor,
    )
    const users = await readOk(s, '/users?limit=1')
    expect(typeof users?.next_cursor === 'string', 'a users page of one ended the list')
    await restRefusal(
      s,
      'GET',
      withQuery('/projects', { cursor: users.next_cursor }),
      undefined,
      400,
      PROJECT_REFUSALS.cursor,
    )
    await restRefusal(s, 'GET', '/projects?page=2', undefined, 400, PROJECT_REFUSALS.unknown)
    return `${viaRest.length} tagged projects in ${viaRest.length} pages of one on both surfaces, M first and its sub-projects in key order, a REST cursor on MCP, the search by name and by key; offset, limit=0, the active list's cursor with archived=true, a users cursor and an unknown parameter refused`
  })
}

/** machine/project-details: two milestones of the run's own on M, in weeks
 *  M holds none, then REST GET /v1/projects/{M} and MCP get_project must
 *  answer every list of M whole on its first page with every cursor null,
 *  the milestones in date order, and on MCP each cursor right before what it
 *  continues. Each of M's lists then pages at limit 1 over REST GET
 *  /v1/projects/{ref}/milestones, /access/users and /access/teams and MCP
 *  list_project_related to its end, within its rows and two pages more,
 *  every page moving on, in the details' order, a REST cursor continuing on
 *  MCP, and so do Alpha's user grants. Alpha's users page at 50 over
 *  /users and list_project_users, the same rows on both surfaces, the
 *  Standard agent assignable and every Viewer and inactive row not, and a
 *  REST cursor of one row continues on MCP. Then the refusals: an offset,
 *  a limit of 0, a milestones cursor sent to the user grants route, a
 *  cursor of M's milestones sent for Alpha and an unknown query parameter,
 *  each with its sentence. The step deletes its milestones at the end. A
 *  backend before the paged details answers 404 for the new routes, so the
 *  step fails there. */
async function projectDetailChecks() {
  const w = run.creds.writeToken
  await check('machine/project-details', async () => {
    const { M, A } = run.projects
    const me = await restOk(w, 'GET', '/me')
    const held = await projectMilestones(w, M.id)
    const first = freeMilestoneWeek(
      held.map((m) => m.date),
      todayUtc(),
      me.organization.week_start,
    )
    const made = []
    try {
      made.push(
        await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
          name: `${run.tag} details one`,
          date: first,
        }),
      )
      const second = freeMilestoneWeek(
        [...held.map((m) => m.date), first],
        todayUtc(),
        me.organization.week_start,
      )
      made.push(
        await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
          name: `${run.tag} details two`,
          date: second,
        }),
      )
      const ids = (rows) => rows.map((r) => r.id)
      const whole = {
        milestones: await projectMilestones(w, M.id),
        user_grants: await projectGrants(w, M.id, 'users'),
        team_grants: await projectGrants(w, M.id, 'teams'),
      }
      for (const m of made)
        expect(
          whole.milestones.some((r) => r.id === m.id),
          `M's milestones lack ${m.name}`,
        )
      const dates = whole.milestones.map((m) => m.date)
      same(dates, [...dates].sort(), "M's milestones in date order")
      const detail = await restOk(w, 'GET', `/projects/${M.id}`)
      const viaMcp = await tool(w, 'get_project', { project: M.id })
      expect(!viaMcp.isError, 'get_project refused')
      const keys = Object.keys(JSON.parse(viaMcp.text))
      same(
        keys.slice(-6),
        [
          'completion',
          'milestones_next_cursor',
          'milestones',
          'user_grants_next_cursor',
          'team_grants_next_cursor',
          'grants',
        ],
        "get_project's cursors before their lists",
      )
      const mcpDetail = viaMcp.data
      for (const d of [detail, mcpDetail]) {
        same(ids(d.milestones), ids(whole.milestones), "the details' milestones")
        same(ids(d.grants.users), ids(whole.user_grants), "the details' user grants")
        same(ids(d.grants.teams), ids(whole.team_grants), "the details' team grants")
        for (const c of [
          'milestones_next_cursor',
          'user_grants_next_cursor',
          'team_grants_next_cursor',
        ])
          eq(d[c], null, `the details' ${c} on the run's small project`)
      }
      // each list at limit 1 to its end on both surfaces, a REST cursor on MCP
      let pages = 0
      for (const [project, lists] of [
        [M, PROJECT_LISTS],
        [A, PROJECT_LISTS.filter((l) => l.list === 'user_grants')],
      ])
        for (const { list, path, field } of lists) {
          const want = project === M ? whole[list] : await projectGrants(w, A.id, 'users')
          const most = want.length + 2
          const viaRest = await movingPages(
            (cursor) =>
              readOk(w, withQuery(`/projects/${project.id}/${path}`, { limit: 1, cursor })),
            `GET /v1/projects/{ref}/${path}`,
            field,
            most,
          )
          const viaTool = await movingPages(
            (cursor) =>
              toolOk(w, 'list_project_related', {
                project: project.id,
                list,
                limit: 1,
                ...(cursor === null ? {} : { cursor }),
              }),
            'list_project_related',
            field,
            most,
          )
          same(ids(viaRest), ids(want), `${project.name} ${list} over REST`)
          same(ids(viaTool), ids(want), `${project.name} ${list} over MCP`)
          if (want.length > 1) {
            const one = await readOk(w, withQuery(`/projects/${project.id}/${path}`, { limit: 1 }))
            const rest = await movingPages(
              (cursor) =>
                toolOk(w, 'list_project_related', {
                  project: project.id,
                  list,
                  limit: 1,
                  cursor: cursor ?? one.next_cursor,
                }),
              'list_project_related after REST',
              field,
              most,
            )
            same(ids([...one[field], ...rest]), ids(want), `${list} with a REST cursor on MCP`)
          }
          pages += viaRest.length + viaTool.length
        }
      // Alpha's users on both surfaces
      const users = await movingPages(
        (cursor) => readOk(w, withQuery(`/projects/${A.id}/users`, { limit: 50, cursor })),
        'GET /v1/projects/{ref}/users',
        'users',
        peoplePagesMax(50),
      )
      const mcpUsers = await mcpRows(w, 'list_project_users', 'users', { project: A.id, limit: 50 })
      same(ids(mcpUsers), ids(users), "Alpha's users on both surfaces")
      eq(users.find((u) => u.id === run.agents.std.id)?.assignable, true, 'the Standard agent')
      for (const u of users)
        if (u.org_role === 'viewer' || !u.active)
          eq(u.assignable, false, `${u.name}, a Viewer or inactive, is assignable`)
      const oneUser = await readOk(w, withQuery(`/projects/${A.id}/users`, { limit: 1 }))
      if (oneUser.next_cursor !== null) {
        const next = await toolOk(w, 'list_project_users', {
          project: A.id,
          limit: 1,
          cursor: oneUser.next_cursor,
        })
        eq(next.users[0]?.id, users[1]?.id, 'list_project_users after a REST cursor')
      }
      // the refusals
      await restRefusal(
        w,
        'GET',
        `/projects/${M.id}/milestones?offset=1`,
        undefined,
        400,
        PROJECT_DETAIL_REFUSALS.offset,
      )
      await restRefusal(
        w,
        'GET',
        `/projects/${M.id}/milestones?limit=0`,
        undefined,
        400,
        PROJECT_DETAIL_REFUSALS.limit,
      )
      await restRefusal(
        w,
        'GET',
        `/projects/${A.id}/users?offset=1`,
        undefined,
        400,
        PROJECT_DETAIL_REFUSALS.usersOffset,
      )
      eq(
        await toolRefusal(w, 'list_project_users', { project: A.id, limit: 0 }),
        PROJECT_DETAIL_REFUSALS.usersLimit,
        'list_project_users limit 0',
      )
      const cursor = (await readOk(w, `/projects/${M.id}/milestones?limit=1`)).next_cursor
      expect(typeof cursor === 'string', "M's milestones ended after one")
      await restRefusal(
        w,
        'GET',
        withQuery(`/projects/${M.id}/access/users`, { cursor }),
        undefined,
        400,
        PROJECT_DETAIL_REFUSALS.cursor,
      )
      await restRefusal(
        w,
        'GET',
        withQuery(`/projects/${A.id}/milestones`, { cursor }),
        undefined,
        400,
        PROJECT_DETAIL_REFUSALS.cursor,
      )
      await restRefusal(
        w,
        'GET',
        `/projects/${M.id}/access/teams?page=2`,
        undefined,
        400,
        PROJECT_DETAIL_REFUSALS.unknown,
      )
      return `M's ${whole.milestones.length} milestones, ${whole.user_grants.length} user and ${whole.team_grants.length} team grants whole in its details on both surfaces, ${pages} pages of one over the list routes and list_project_related, Alpha's ${users.length} users on both surfaces; offset, limit=0, another list's and another project's cursors and an unknown parameter refused`
    } finally {
      for (const m of made) await rest(w, 'DELETE', `/projects/${M.id}/milestones/${m.id}`)
    }
  })
}

/** The Standard agent's inbox a page at a time over REST GET /v1/inbox and
 *  MCP list_inbox (machine/inbox). With the run's write token it makes
 *  three tagged tasks in Alpha and mentions the agent in a comment on each,
 *  so the agent holds three unread items. With the agent's key it pages
 *  GET /v1/inbox at limit 200 to its end for the count (inboxWhole), then
 *  pages both surfaces at limit 1 to their ends, within inboxPagesMax of
 *  that count, every page moving on, and checks that each of the three tasks comes exactly once on
 *  each surface, in the same order, newest first, and that a REST cursor
 *  continues on MCP. unread_only lists the three; after POST
 *  /v1/inbox/read with their keys an unread_only list holds none of them.
 *  Then the refusals: offset=1, limit=0 on both surfaces, an unread_only
 *  cursor sent without unread_only, a GET /v1/users cursor and an unknown
 *  query parameter, each with its sentence. A backend before the paged
 *  Inbox answers {items, truncated} without next_cursor, so the step fails
 *  there. The tasks, and with them their messages, are left to the run's
 *  sweep. */
async function inboxChecks() {
  const w = run.creds.writeToken
  const s = run.creds.stdKey
  await check('machine/inbox', async () => {
    const A = run.projects.A
    const std = run.agents.std
    const keys = []
    for (let i = 0; i < 3; i++) {
      const task = await restOk(w, 'POST', '/tasks', {
        project: A.id,
        title: `${run.tag} inbox ${i}`,
      })
      run.created.push(task)
      await restOk(w, 'POST', `/tasks/${task.key}/comments`, {
        body: `${run.tag} inbox ${i} for @[${std.name}](user:${std.id})`,
      })
      keys.push(task.key)
    }
    const newest = [...keys].reverse()
    const ours = (items) => items.map((i) => i.task.key).filter((key) => keys.includes(key))
    const whole = await inboxWhole(
      (cursor) => readOk(s, withQuery('/inbox', { limit: 200, cursor })),
      'GET /v1/inbox at 200',
    )
    const most = inboxPagesMax(whole)
    const viaRest = await movingPages(
      (cursor) => readOk(s, withQuery('/inbox', { limit: 1, cursor })),
      'GET /v1/inbox',
      'items',
      most,
    )
    const viaTool = await movingPages(
      (cursor) => toolOk(s, 'list_inbox', { limit: 1, ...(cursor === null ? {} : { cursor }) }),
      'list_inbox',
      'items',
      most,
    )
    same(ours(viaRest), newest, "the run's three items over REST, newest first")
    same(ours(viaTool), newest, "the run's three items over MCP, newest first")
    same(
      viaTool.map((i) => i.task.key),
      viaRest.map((i) => i.task.key),
      'the inbox on both surfaces',
    )
    for (const key of keys)
      eq(viaRest.filter((i) => i.task.key === key).length, 1, `${key} on the REST pages`)
    const first = await readOk(s, '/inbox?limit=1')
    expect(typeof first.next_cursor === 'string', 'the inbox ended after one item')
    const next = await toolOk(s, 'list_inbox', { limit: 1, cursor: first.next_cursor })
    eq(next.items[0]?.task.key, viaRest[1]?.task.key, 'list_inbox after a REST cursor')
    const unread = () =>
      movingPages(
        (cursor) => readOk(s, withQuery('/inbox', { unread_only: true, limit: 50, cursor })),
        'GET /v1/inbox?unread_only=true',
        'items',
        most,
      )
    same(ours(await unread()), newest, "the run's three items, unread")
    const unreadCursor = (await readOk(s, '/inbox?unread_only=true&limit=1')).next_cursor
    expect(typeof unreadCursor === 'string', 'the unread inbox ended after one item')
    const marked = await restOk(s, 'POST', '/inbox/read', { tasks: keys }, 200)
    same([...marked.tasks].sort(), [...keys].sort(), 'POST /v1/inbox/read names the three')
    same(ours(await unread()), [], 'unread_only after marking the three read')
    // the refusals
    await restRefusal(s, 'GET', '/inbox?offset=1', undefined, 400, INBOX_REFUSALS.offset)
    await restRefusal(s, 'GET', '/inbox?limit=0', undefined, 400, INBOX_REFUSALS.limit)
    eq(await toolRefusal(s, 'list_inbox', { limit: 0 }), INBOX_REFUSALS.limit, 'list_inbox limit 0')
    eq(
      await toolRefusal(s, 'list_inbox', { offset: 1 }),
      INBOX_REFUSALS.offset,
      'list_inbox offset 1',
    )
    await restRefusal(
      s,
      'GET',
      withQuery('/inbox', { cursor: unreadCursor }),
      undefined,
      400,
      INBOX_REFUSALS.cursor,
    )
    const usersCursor = (await readOk(s, '/users?limit=1')).next_cursor
    expect(typeof usersCursor === 'string', 'the users ended after one')
    await restRefusal(
      s,
      'GET',
      withQuery('/inbox', { cursor: usersCursor }),
      undefined,
      400,
      INBOX_REFUSALS.cursor,
    )
    await restRefusal(s, 'GET', '/inbox?page=2', undefined, 400, INBOX_REFUSALS.unknown)
    return `the Standard agent's ${viaRest.length} items a page of one on both surfaces, the run's three once each, newest first, a REST cursor on MCP, unread_only before and after marking them read; offset, limit=0, an unread_only cursor, a users cursor and an unknown parameter refused`
  })
}

/** Activity rows of a task: each is signed by the actor and ends with the
 *  credential's provenance, and the lifecycle wrote each verb. */
function verifyActivity(rows, cred, provenance) {
  const verbs = rows.map((r) => r.verb)
  for (const verb of ['created', 'changed', 'archived', 'restored'])
    expect(verbs.includes(verb), `no ${verb} activity row (rows: ${short(verbs)})`)
  for (const row of rows) {
    eq(row.actor_name, cred.actor, `actor of the ${row.verb} row`)
    expect(
      row.detail === provenance || row.detail?.endsWith(`, ${provenance}`),
      `the ${row.verb} row detail ${short(row.detail)} does not end with ${short(provenance)}`,
    )
  }
  eq(rows.find((r) => r.verb === 'created').detail, provenance, 'created row detail')
}

/** Create, update, comment, edit the comment, archive with a reason and
 *  restore a task over REST, then check the activity attribution. */
async function restLifecycle(cred, label) {
  const id = `${cred.id}/rest/lifecycle`
  const title = `${run.tag} ${label} REST task`
  let task
  await check(`${id}/create`, async () => {
    task = await restOk(cred, 'POST', '/tasks', {
      project: run.projects.A.id,
      title,
      description: `Created by the staging check with the ${label}.`,
      priority: 'medium',
      remaining_hours: 3,
    })
    eq(task.title, title, 'title')
    eq(task.project_id, run.projects.A.id, 'project')
    eq(task.reporter_id, cred.userId, 'reporter')
    eq(task.reporter_name, cred.actor, 'reporter name')
  })
  if (!task) return null
  run.created.push(task)
  await check(`${id}/update`, async () => {
    const t = await restOk(cred, 'PATCH', `/tasks/${task.key}`, {
      status: 'progress',
      priority: 'high',
      remaining_hours: 5,
    })
    eq(t.status, 'progress', 'status')
    eq(t.priority, 'high', 'priority')
    eq(t.remaining_hours, 5, 'remaining hours')
  })
  await check(`${id}/comment`, async () => {
    const comment = await restOk(cred, 'POST', `/tasks/${task.key}/comments`, {
      body: `${run.tag} comment by the ${label}`,
    })
    eq(comment.author_id, cred.userId, 'comment author')
    eq(comment.author_name, cred.actor, 'comment author name')
    const edited = await restOk(cred, 'PATCH', `/comments/${comment.id}`, {
      body: `${run.tag} comment by the ${label}, edited`,
    })
    eq(edited.edited_by_id, cred.userId, 'editor')
    expect(edited.edited_at, 'edited_at is set')
  })
  const reason = `${run.tag} archived by the ${label}`
  await check(`${id}/archive`, async () => {
    const t = await restOk(cred, 'PATCH', `/tasks/${task.key}`, {
      archived: true,
      archive_reason: reason,
    })
    eq(t.archived, true, 'archived')
    const active = await restTasks(cred, `/tasks?project=${run.projects.M.id}&limit=200`)
    expect(!active.some((r) => r.id === task.id), 'an archived task is in the active list')
    const comments = await restOk(cred, 'GET', `/tasks/${task.key}/comments`)
    const posted = comments.find((c) => c.body === reason)
    expect(posted, 'the archive reason was not posted as a comment')
    eq(posted.author_name, cred.actor, 'archive reason author')
  })
  await check(`${id}/restore`, async () => {
    const t = await restOk(cred, 'PATCH', `/tasks/${task.key}`, { archived: false })
    eq(t.archived, false, 'archived after restore')
    const active = await restTasks(cred, `/tasks?project=${run.projects.M.id}&limit=200`)
    expect(
      active.some((r) => r.id === task.id),
      'a restored task is missing from the active list',
    )
  })
  await check(`${id}/activity`, async () => {
    verifyActivity(
      await restOk(cred, 'GET', `/tasks/${task.key}/activity`),
      cred,
      cred.restProvenance,
    )
    return `actor ${cred.actor}, ${cred.restProvenance}`
  })
  return task
}

/** The same lifecycle over MCP, signed `via MCP`. */
async function mcpLifecycle(cred, label) {
  const id = `${cred.id}/mcp/lifecycle`
  const title = `${run.tag} ${label} MCP task`
  let task
  await check(`${id}/create`, async () => {
    const made = await toolOk(cred, 'create_task', {
      project: run.projects.A.id,
      title,
      priority: 'medium',
      remaining_hours: 3,
    })
    expect(made.id && made.key, 'create_task returned no id and key')
    task = await toolOk(cred, 'get_task', { ref: made.key })
    eq(task.title, title, 'title')
    eq(task.reporter_id, cred.userId, 'reporter')
  })
  if (!task) return null
  run.created.push(task)
  await check(`${id}/update`, async () => {
    await toolOk(cred, 'update_task', { ref: task.key, status: 'progress', priority: 'high' })
    const t = await toolOk(cred, 'get_task', { ref: task.key })
    eq(t.status, 'progress', 'status')
    eq(t.priority, 'high', 'priority')
  })
  await check(`${id}/comment`, async () => {
    const made = await toolOk(cred, 'add_comment', {
      ref: task.key,
      body: `${run.tag} comment by the ${label}`,
    })
    expect(made.id, 'add_comment returned no id')
    await toolOk(cred, 'update_comment', {
      comment: made.id,
      body: `${run.tag} comment by the ${label}, edited`,
    })
    const thread = await toolOk(cred, 'list_comments', { ref: task.key })
    const c = thread.find((x) => x.id === made.id)
    expect(c, 'the comment is missing from list_comments')
    eq(c.author_name, cred.actor, 'comment author')
    eq(c.edited_by_id, cred.userId, 'editor')
  })
  const reason = `${run.tag} archived by the ${label} over MCP`
  await check(`${id}/archive`, async () => {
    await toolOk(cred, 'update_task', { ref: task.key, archived: true, archive_reason: reason })
    expect((await toolOk(cred, 'get_task', { ref: task.key })).archived_at, 'archived_at is set')
    const active = await mcpTasks(cred, { project: run.projects.M.id, limit: 200 })
    expect(!active.some((r) => r.id === task.id), 'an archived task is in list_tasks')
    const thread = await toolOk(cred, 'list_comments', { ref: task.key })
    eq(thread.find((c) => c.body === reason)?.author_name, cred.actor, 'archive reason author')
  })
  await check(`${id}/restore`, async () => {
    await toolOk(cred, 'update_task', { ref: task.key, archived: false })
    eq((await toolOk(cred, 'get_task', { ref: task.key })).archived_at, null, 'archived_at')
  })
  await check(`${id}/activity`, async () => {
    verifyActivity(await toolOk(cred, 'list_task_activity', { ref: task.key }), cred, 'via MCP')
    return `actor ${cred.actor}, via MCP`
  })
  return task
}

/** Every write a read-only credential tries is refused with its sentence,
 *  before any reference is resolved, and leaves the task as it was. */
async function checkReadOnly(cred, sentence) {
  const g = cred.group
  const t0 = run.t0
  if (cred.kind !== 'oauth') {
    const restCases = [
      ['create', 'POST', '/tasks', { project: run.projects.A.id, title: `${run.tag} refused` }],
      ['update', 'PATCH', `/tasks/${t0.key}`, { title: `${run.tag} refused title` }],
      ['update-unknown-ref', 'PATCH', '/tasks/QN-99999999', { title: 'x' }],
      ['comment', 'POST', `/tasks/${t0.key}/comments`, { body: `${run.tag} refused comment` }],
      ['archive', 'PATCH', `/tasks/${t0.key}`, { archived: true }],
      ['delete', 'DELETE', `/tasks/${t0.key}`, undefined],
      ['follow', 'PUT', `/tasks/${t0.key}/following`, undefined],
      ['project-create', 'POST', '/projects', { name: `${run.tag} refused project` }],
    ]
    for (const [name, method, path, body] of restCases)
      await refused(`${cred.id}/rest/refuse/${name}`, g, async () =>
        restOutcome(await rest(cred, method, path, body), 403, sentence),
      )
  }
  const mcpCases = [
    ['create_task', { project: run.projects.A.id, title: `${run.tag} refused` }],
    ['update_task', { ref: t0.key, title: `${run.tag} refused title` }],
    ['update_task', { ref: 'QN-99999999', title: 'x' }, 'update_task-unknown-ref'],
    ['add_comment', { ref: t0.key, body: `${run.tag} refused comment` }],
    ['update_task', { ref: t0.key, archived: true }, 'archive'],
    ['delete_task', { ref: t0.key }],
    ['set_following', { ref: t0.key, following: true }],
  ]
  for (const [name, args, label = name] of mcpCases)
    await refused(`${cred.id}/mcp/refuse/${label}`, g, async () =>
      cred.kind === 'oauth'
        ? scopeOutcome(await tool(cred, name, args))
        : toolOutcome(await tool(cred, name, args), sentence),
    )
  if (cred.kind === 'oauth')
    await refused(`${cred.id}/mcp-legacy/refuse/create_task`, g, async () =>
      scopeOutcome(
        await tool(
          cred,
          'create_task',
          { project: run.projects.A.id, title: `${run.tag} refused` },
          { legacy: true },
        ),
      ),
    )
  await check(`${cred.id}/refusals-changed-nothing`, async () => {
    const t = await restOk(run.creds.writeToken, 'GET', `/tasks/${t0.key}`)
    eq(t.title, t0.title, 'title')
    eq(t.archived, false, 'archived')
    const comments = await restOk(run.creds.writeToken, 'GET', `/tasks/${t0.key}/comments`)
    expect(!comments.some((c) => c.body.includes('refused comment')), 'a refused comment landed')
    const tasks = await restTasks(
      run.creds.writeToken,
      `/tasks?project=${run.projects.M.id}&limit=200`,
    )
    expect(!tasks.some((x) => x.title === `${run.tag} refused`), 'a refused task was created')
  })
}

/** A Standard agent with only a viewer role on Zulu may not write there. */
async function checkOtherProject(cred) {
  const g = 'other-project'
  const tz = run.tz
  await refused(`${cred.id}/rest/refuse/create-in-viewer-project`, g, async () =>
    restOutcome(
      await rest(cred, 'POST', '/tasks', {
        project: run.projects.Z.id,
        title: `${run.tag} refused in Zulu`,
      }),
      403,
      AGENT_NO_WRITE,
    ),
  )
  await refused(`${cred.id}/rest/refuse/update-in-viewer-project`, g, async () =>
    restOutcome(
      await rest(cred, 'PATCH', `/tasks/${tz.key}`, { title: `${run.tag} refused` }),
      403,
      AGENT_NO_WRITE,
    ),
  )
  await refused(`${cred.id}/mcp/refuse/create-in-viewer-project`, g, async () =>
    toolOutcome(
      await tool(cred, 'create_task', {
        project: run.projects.Z.id,
        title: `${run.tag} refused in Zulu`,
      }),
      MCP_NO_WRITE,
    ),
  )
  await refused(`${cred.id}/mcp/refuse/update-in-viewer-project`, g, async () =>
    toolOutcome(
      await tool(cred, 'update_task', { ref: tz.key, title: `${run.tag} refused` }),
      MCP_NO_WRITE,
    ),
  )
  await check(`${cred.id}/reads-viewer-project`, async () => {
    eq((await restOk(cred, 'GET', `/tasks/${tz.key}`)).title, tz.title, 'REST read in Zulu')
    eq((await toolOk(cred, 'get_task', { ref: tz.key })).title, tz.title, 'MCP read in Zulu')
  })
}

/** After revocation the next REST and MCP calls answer 401. */
async function checkRevoked(cred, restSentence, mcpSentence) {
  if (cred.kind !== 'oauth')
    await refused(`${cred.id}/revoked/rest`, 'revoked', async () =>
      restOutcome(await rest(cred, 'GET', '/me'), 401, restSentence),
    )
  await refused(`${cred.id}/revoked/mcp`, 'revoked', async () =>
    mcp401Outcome(await mcp(cred, 'tools/call', { name: 'get_me', arguments: {} }), mcpSentence),
  )
}

/* ---------------------------------------------------------- attachments */

/** Refuses an upload URL that is not this deployment's single-use Qivo
 *  upload URL, /attachment-uploads/{ticket} on the API origin (#166). */
function checkUploadUrl(value) {
  keep(value)
  let u
  try {
    u = new URL(value)
  } catch {
    fail('the upload URL is not a URL')
  }
  expect(
    onApi(value) && u.pathname.startsWith('/attachment-uploads/'),
    'the upload URL is not on this deployment',
  )
}

/** POSTs `bytes` to a ticket's upload URL and answers the status and the
 *  JSON body. A large body gets `timeoutMs` to arrive. */
async function postUpload(uploadUrl, bytes, type, timeoutMs) {
  checkUploadUrl(uploadUrl)
  const r = await request(
    uploadUrl,
    { method: 'POST', headers: { 'Content-Type': type }, body: bytes },
    timeoutMs,
  )
  return { status: r.status, json: await r.json().catch(() => null) }
}

/** Sends the bytes to a ticket's upload URL and answers the storage id. */
async function putBytes(uploadUrl, bytes, type, timeoutMs) {
  const r = await postUpload(uploadUrl, bytes, type, timeoutMs)
  expect(
    r.status === 200,
    `the upload answered HTTP ${r.status}${r.json?.error ? ` ${short(r.json.error)}` : ''}`,
  )
  const storageId = r.json?.storageId
  expect(typeof storageId === 'string', 'the upload answered no storageId')
  return storageId
}

/** Downloads an attachment link, which must be on the API origin. A server
 *  error or a network failure is tried once more, like any other read. A
 *  file at the per-file limit gets five minutes to arrive. */
async function download(url) {
  keep(url)
  const u = new URL(url)
  expect(onApi(url) && u.pathname.startsWith('/files/'), 'a file link is not on this API origin')
  for (let attempt = 0; ; attempt++) {
    let r
    try {
      r = await request(url, {}, 300_000)
    } catch (error) {
      if (attempt > 0 || error instanceof CheckError) throw error
    }
    if (r && (r.status < 500 || attempt > 0))
      return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) }
    await r?.arrayBuffer().catch(() => {})
    results.retried++
    say('NOTE', 'server-error', 'a download failed; sending it once more')
    await sleep(2000)
  }
}

/** The attachment's stored bytes equal `bytes`. */
async function sameBytes(att, bytes, type) {
  eq(att.size_bytes, bytes.length, 'size_bytes')
  eq(att.content_type, type, 'content_type')
  eq(att.inline, false, 'inline')
  const got = await download(att.url)
  eq(got.status, 200, 'download status')
  eq(
    createHash('sha256').update(got.bytes).digest('hex'),
    createHash('sha256').update(bytes).digest('hex'),
    'downloaded bytes',
  )
}

const sampleFile = () => ({ bytes: randomBytes(3000), type: 'application/octet-stream' })

/** Uploads over REST with the three requests, downloads and compares.
 *  `confirmed(att)` runs as soon as the file is attached, so a later failed
 *  comparison still leaves it to delete. */
async function restUpload(cred, task, name, confirmed) {
  const { bytes, type } = sampleFile()
  const start = await restOk(cred, 'POST', `/tasks/${task.key}/attachments`, {
    name,
    content_type: type,
    size: bytes.length,
  })
  expect(start.ticket && start.upload_url && start.expires_at, 'the start answered no ticket')
  const storage_id = await putBytes(start.upload_url, bytes, type)
  const att = await restOk(cred, 'POST', `/tasks/${task.key}/attachments/${start.ticket}`, {
    storage_id,
  })
  confirmed(att)
  eq(att.name, name, 'name')
  eq(att.uploaded_by_id, cred.userId, 'uploaded by')
  await sameBytes(att, bytes, type)
  const listed = await taskFiles(cred, task)
  expect(
    listed.some((a) => a.id === att.id),
    'the attachment list lacks the file',
  )
  return att
}

/** Uploads over MCP: start_attachment_upload, the bytes, then the confirm.
 *  `confirmed` as for restUpload. */
async function mcpUpload(cred, task, name, confirmed) {
  const { bytes, type } = sampleFile()
  const start = await toolOk(cred, 'start_attachment_upload', {
    ref: task.key,
    name,
    size: bytes.length,
    content_type: type,
  })
  expect(start.ticket && start.upload_url && start.expires_at, 'the start answered no ticket')
  const storage_id = await putBytes(start.upload_url, bytes, type)
  const att = await toolOk(cred, 'confirm_attachment_upload', {
    ref: task.key,
    ticket: start.ticket,
    storage_id,
  })
  confirmed(att)
  eq(att.name, name, 'name')
  eq(att.uploaded_by_id, cred.userId, 'uploaded by')
  await sameBytes(att, bytes, type)
  const listed = await mcpTaskFiles(cred, task)
  expect(
    listed.some((a) => a.id === att.id),
    'get_task lacks the file',
  )
  return att
}

/** Uploads with every credential that may, refuses the others and deletes
 *  every file again. */
async function uploadChecks() {
  const { writeToken: w, stdKey: s, oauthWrite: o, readToken, viewerKey, oauthRead } = run.creds
  const task = await must('uploads/task', () =>
    restOk(w, 'POST', '/tasks', { project: run.projects.A.id, title: `${run.tag} uploads` }),
  )
  run.created.push(task)
  const made = []
  const keepFile = (att, cred, surface) => {
    if (att) made.push({ att, cred, surface })
    return att
  }
  for (const [cred, surface] of [
    [w, 'rest'],
    [w, 'mcp'],
    [s, 'mcp'],
    [o, 'mcp'],
  ]) {
    await check(`${cred.id}/${surface}/upload`, async () => {
      const name = `${run.tag} ${cred.id} ${surface}.bin`
      const confirmed = (att) => keepFile(att, cred, surface)
      await (surface === 'rest' ? restUpload : mcpUpload)(cred, task, name, confirmed)
      return 'uploaded, downloaded and compared'
    })
  }
  // An upload URL stores one file (#166): a body of another size stores
  // nothing and leaves it usable, a second POST is refused, and once the
  // upload is confirmed the URL is gone.
  await check('write-token/rest/upload-url-once', async () => {
    const { bytes, type } = sampleFile()
    const start = await restOk(w, 'POST', `/tasks/${task.key}/attachments`, {
      name: `${run.tag} once.bin`,
      content_type: type,
      size: bytes.length,
    })
    const wrong = await postUpload(start.upload_url, bytes.subarray(1), type)
    eq(wrong.status, 400, 'a body one byte short')
    eq(wrong.json?.error, `the upload must be exactly the ${bytes.length} bytes declared`, 'error')
    const storage_id = await putBytes(start.upload_url, bytes, type)
    const again = await postUpload(start.upload_url, bytes, type)
    eq(again.status, 409, 'a second POST')
    eq(again.json?.error, UPLOAD_URL_USED, 'error')
    const att = await restOk(w, 'POST', `/tasks/${task.key}/attachments/${start.ticket}`, {
      storage_id,
    })
    keepFile(att, w, 'rest')
    await sameBytes(att, bytes, type)
    const after = await postUpload(start.upload_url, bytes, type)
    eq(after.status, 404, 'a POST after the confirm')
    eq(after.json?.error, UPLOAD_MISSING, 'error')
    return 'a short body 400, a second POST 409, after the confirm 404'
  })
  // One file at the organization's per-file limit through the REST ticket,
  // which shows whether the deployment takes a body that large in an HTTP
  // action. It is deleted again at once.
  await check('write-token/rest/upload-at-cap', async () => {
    const mb = (await restOk(w, 'GET', '/me')).organization.max_attachment_mb
    expect(Number.isInteger(mb) && mb > 0, 'max_attachment_mb is not a positive integer')
    const bytes = randomBytes(mb * 1024 * 1024)
    const type = 'application/octet-stream'
    const start = await restOk(w, 'POST', `/tasks/${task.key}/attachments`, {
      name: `${run.tag} at the cap.bin`,
      content_type: type,
      size: bytes.length,
    })
    const began = Date.now()
    const storage_id = await putBytes(start.upload_url, bytes, type, 600_000)
    const seconds = Math.round((Date.now() - began) / 1000)
    const att = await restOk(w, 'POST', `/tasks/${task.key}/attachments/${start.ticket}`, {
      storage_id,
    })
    // kept for uploads/delete until its own delete below succeeds
    const entry = { att, cred: w, surface: 'rest' }
    made.push(entry)
    try {
      await sameBytes(att, bytes, type)
    } finally {
      eq(
        (await restOk(w, 'DELETE', `/tasks/${task.key}/attachments/${att.id}`)).deleted,
        true,
        'deleted',
      )
      made.splice(made.indexOf(entry), 1)
    }
    return `${bytes.length} bytes (${mb} MiB) uploaded in ${seconds} s, confirmed, downloaded and deleted`
  })
  const text = `Staging check ${run.tag}\nGrüße aus Göteborg, 東京, 🙂\nline 3\n`
  for (const cred of [o, w]) {
    await check(`${cred.id}/mcp/attach_text_file`, async () => {
      const att = await toolOk(cred, 'attach_text_file', {
        ref: task.key,
        name: `${run.tag} ${cred.id} notes.txt`,
        text,
      })
      keepFile(att, cred, 'mcp')
      await sameBytes(att, Buffer.from(text, 'utf8'), 'text/plain; charset=utf-8')
    })
  }
  await check('write-token/mcp/attach_text_file-too-long', async () => {
    const before = (await mcpTaskFiles(w, task)).length
    eq(
      await toolRefusal(w, 'attach_text_file', {
        ref: task.key,
        name: `${run.tag} too long.txt`,
        text: 'x'.repeat(LIMITS.textFile.max * 1024 + 1),
      }),
      LIMITS.textFile.refusal,
      'refusal',
    )
    eq((await mcpTaskFiles(w, task)).length, before, 'files')
  })
  // a ticket belongs to the user: started over MCP, confirmed over REST
  await check('write-token/mcp-then-rest/upload', async () => {
    const { bytes, type } = sampleFile()
    const start = await toolOk(w, 'start_attachment_upload', {
      ref: task.key,
      name: `${run.tag} across surfaces.bin`,
      size: bytes.length,
      content_type: type,
    })
    const storage_id = await putBytes(start.upload_url, bytes, type)
    // another user's confirm finds no such upload
    eq(
      await toolRefusal(s, 'confirm_attachment_upload', {
        ref: task.key,
        ticket: start.ticket,
        storage_id,
      }),
      UPLOAD_MISSING,
      "the Standard agent confirming Nora's ticket",
    )
    const att = await restOk(w, 'POST', `/tasks/${task.key}/attachments/${start.ticket}`, {
      storage_id,
    })
    keepFile(att, w, 'rest')
    await sameBytes(att, bytes, type)
  })
  // A confirm sent again after its answer was lost answers the attachment
  // the first one made, over REST and MCP alike, attaches the file once,
  // and another user still finds no such upload on either surface.
  await check('uploads/confirm-retry', async () => {
    const { bytes, type } = sampleFile()
    const start = await restOk(w, 'POST', `/tasks/${task.key}/attachments`, {
      name: `${run.tag} sent twice.bin`,
      content_type: type,
      size: bytes.length,
    })
    const storage_id = await putBytes(start.upload_url, bytes, type)
    const path = `/tasks/${task.key}/attachments/${start.ticket}`
    const att = await restOk(w, 'POST', path, { storage_id })
    keepFile(att, w, 'rest')
    eq((await restOk(w, 'POST', path, { storage_id })).id, att.id, 'the REST confirm sent again')
    const confirm = { ref: task.key, ticket: start.ticket, storage_id }
    eq((await toolOk(w, 'confirm_attachment_upload', confirm)).id, att.id, 'the MCP one')
    await restRefusal(s, 'POST', path, { storage_id }, 404, UPLOAD_MISSING)
    eq(
      await toolRefusal(s, 'confirm_attachment_upload', confirm),
      UPLOAD_MISSING,
      "the Standard agent sending Nora's confirm again",
    )
    const rows = (await taskFiles(w, task)).filter((a) => a.id === att.id)
    eq(rows.length, 1, 'rows of the file')
    await sameBytes(att, bytes, type)
    return 'the same attachment over REST and MCP, one row, and for another user a REST 404 and the MCP refusal'
  })
  await check('write-token/mcp/upload-activity', async () => {
    const rows = await toolOk(w, 'list_task_activity', { ref: task.key })
    const attached = rows.filter((r) => r.verb === 'attached a file to')
    expect(
      attached.length >= made.length,
      `${attached.length} attach rows for ${made.length} files`,
    )
    expect(
      attached.some((r) => r.actor_name === s.actor && r.detail?.endsWith('via MCP')),
      'no attach row signed by the Standard agent via MCP',
    )
    expect(
      attached.some((r) => r.actor_name === w.actor && r.detail?.endsWith('via the REST API')),
      'no attach row signed via the REST API',
    )
  })
  // refusals: a ticket Nora started, which her read-only credentials try to confirm
  let pending = null
  let pendingStorage = null
  await check('uploads/pending-ticket', async () => {
    const { bytes, type } = sampleFile()
    pending = await toolOk(w, 'start_attachment_upload', {
      ref: task.key,
      name: `${run.tag} pending.bin`,
      size: bytes.length,
      content_type: type,
    })
    pendingStorage = await putBytes(pending.upload_url, bytes, type)
  })
  const start = { name: `${run.tag} refused.bin`, size: 10, content_type: 'text/plain' }
  for (const [cred, sentence] of [
    [readToken, PERSON_READ_ONLY],
    [viewerKey, VIEWER_READ_ONLY],
  ]) {
    await refused(`${cred.id}/rest/refuse/upload`, cred.group, async () =>
      restOutcome(await rest(cred, 'POST', `/tasks/${task.key}/attachments`, start), 403, sentence),
    )
    await refused(`${cred.id}/mcp/refuse/start_attachment_upload`, cred.group, async () =>
      toolOutcome(
        await tool(cred, 'start_attachment_upload', { ref: task.key, ...start }),
        sentence,
      ),
    )
    await refused(`${cred.id}/mcp/refuse/attach_text_file`, cred.group, async () =>
      toolOutcome(
        await tool(cred, 'attach_text_file', { ref: task.key, name: start.name, text: 'refused' }),
        sentence,
      ),
    )
  }
  await refused('read-token/mcp/refuse/confirm_attachment_upload', 'read-token', async () =>
    toolOutcome(
      await tool(readToken, 'confirm_attachment_upload', {
        ref: task.key,
        ticket: pending?.ticket ?? randomUUID(),
        storage_id: pendingStorage ?? 'none',
      }),
      PERSON_READ_ONLY,
    ),
  )
  for (const [name, args] of [
    ['start_attachment_upload', { ref: task.key, ...start }],
    ['attach_text_file', { ref: task.key, name: start.name, text: 'refused' }],
    [
      'confirm_attachment_upload',
      { ref: task.key, ticket: pending?.ticket ?? randomUUID(), storage_id: pendingStorage ?? 'x' },
    ],
  ])
    await refused(`oauth-read/mcp/refuse/${name}`, 'oauth-read', async () =>
      scopeOutcome(await tool(oauthRead, name, args)),
    )
  for (const [label, method, path, body] of [
    ['list', 'GET', `/tasks/${task.key}/attachments`, undefined],
    ['upload', 'POST', `/tasks/${task.key}/attachments`, start],
  ])
    await check(`oauth-write/rest/refuse/attachments-${label}`, async () => {
      const r = await rest(o, method, path, body)
      expect(
        r.status === 401 && r.json?.error === REST_MISSING,
        `wanted 401 ${short(REST_MISSING)}, got ${r.status} ${short(r.json?.error)}`,
      )
    })
  await check('uploads/refusals-attached-nothing', async () => {
    const files = (await taskFiles(w, task)).map((a) => a.id)
    same(files.toSorted(), made.map((m) => m.att.id).toSorted(), 'the task files')
  })
  // The refused confirms left the ticket usable. Confirming it attaches the
  // bytes, so the delete below removes them instead of the weekly sweep.
  if (pending && pendingStorage)
    await check('write-token/mcp/confirm-after-refusals', async () => {
      keepFile(
        await toolOk(w, 'confirm_attachment_upload', {
          ref: task.key,
          ticket: pending.ticket,
          storage_id: pendingStorage,
        }),
        w,
        'mcp',
      )
    })
  // delete every file, each with the credential and surface that made it
  // Every file is tried, so one failed delete does not keep the others on
  // the task, and deleteOutcome decides what each answer means.
  await check('uploads/delete', async () => {
    const failed = []
    for (const { att, cred, surface } of made) {
      let r
      try {
        r =
          surface === 'rest'
            ? await rest(cred, 'DELETE', `/tasks/${task.key}/attachments/${att.id}`)
            : await tool(cred, 'delete_attachment', { ref: task.key, attachment: att.id })
      } catch (error) {
        r = { status: 0, error: describe(error) }
      }
      const outcome = deleteOutcome(r, surface, att.id, task.key)
      if (outcome === 'deleted') continue
      if (outcome !== 'unsure') {
        failed.push(`${att.name}: ${outcome}`)
        continue
      }
      const said = r.error ?? `HTTP ${r.status} ${short(r.isError ? r.text : r.json?.error)}`
      try {
        const left = await taskFiles(w, task)
        if (left.some((a) => a.id === att.id)) failed.push(`${att.name}: ${said}`)
      } catch (error) {
        failed.push(`${att.name}: ${said}, and the file list could not be read: ${describe(error)}`)
      }
    }
    expect(failed.length === 0, `not deleted: ${failed.join('; ')}`)
    eq((await taskFiles(w, task)).length, 0, 'files left')
    if (made[0]) eq((await download(made[0].att.url)).status, 404, 'a deleted file downloads')
    return `${made.length} files deleted`
  })
}

/* ------------------------------------------------------ merged features */

const schemaOf = (name) => run.tools.get(name)?.inputSchema?.properties ?? {}

/** A name of `n` UTF-16 code units, the run tag and a space followed by
 *  `fill` repeated. Most emoji are two code units. */
const nameOf = (n, fill = 'n') => {
  const name = `${run.tag} ${fill.repeat((n - run.tag.length - 1) / fill.length)}`
  eq(name.length, n, 'the built name length')
  return name
}

/** The limits of titles, descriptions, comments and archive reasons, counted
 *  in UTF-16 code units once trimmed (convex/lib/limits.ts). */
async function textCapChecks() {
  const w = run.creds.writeToken
  const A = run.projects.A
  const TEXT = LIMITS.description.max
  const over = 'a'.repeat(TEXT + 1)
  const title = `${run.tag} text caps`
  let key
  await check('text-caps/title', async () => {
    // padded with spaces past the limit, but within it once trimmed
    const atCap = nameOf(LIMITS.title.max)
    const made = await restOk(w, 'POST', '/tasks', { project: A.id, title: `  ${atCap}  ` })
    run.created.push(made)
    eq(made.title, atCap, 'the trimmed REST title')
    const viaMcp = await toolOk(w, 'create_task', { project: A.id, title: ` ${atCap} ` })
    run.created.push(viaMcp)
    eq((await restOk(w, 'GET', `/tasks/${viaMcp.key}`)).title, atCap, 'the trimmed MCP title')
    const long = `${atCap}x`
    await restRefusal(
      w,
      'POST',
      '/tasks',
      { project: A.id, title: long },
      400,
      LIMITS.title.refusal,
    )
    await restRefusal(w, 'PATCH', `/tasks/${made.key}`, { title: long }, 400, LIMITS.title.refusal)
    eq(
      await toolRefusal(w, 'create_task', { project: A.id, title: long }),
      LIMITS.title.refusal,
      'create_task',
    )
    eq(
      await toolRefusal(w, 'update_task', { ref: made.key, title: long }),
      LIMITS.title.refusal,
      'update_task',
    )
  })
  await check('text-caps/rest/description', async () => {
    await restRefusal(
      w,
      'POST',
      '/tasks',
      { project: A.id, title, description: over },
      400,
      LIMITS.description.refusal,
    )
    const made = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title,
      description: 'a'.repeat(TEXT),
    })
    run.created.push(made)
    key = made.key
    const titled = (await restTasks(w, `/tasks?project=${A.id}&limit=200`)).filter(
      (t) => t.title === title,
    )
    eq(titled.length, 1, 'tasks with the cap title (only the one at the limit)')
    await restRefusal(
      w,
      'PATCH',
      `/tasks/${key}`,
      { description: over },
      400,
      LIMITS.description.refusal,
    )
  })
  if (!key) return
  await check('text-caps/rest/comment', async () => {
    await restRefusal(
      w,
      'POST',
      `/tasks/${key}/comments`,
      { body: 'b'.repeat(TEXT + 1) },
      400,
      LIMITS.comment.refusal,
    )
    const c = await restOk(w, 'POST', `/tasks/${key}/comments`, { body: 'b'.repeat(TEXT) })
    await restRefusal(
      w,
      'PATCH',
      `/comments/${c.id}`,
      { body: 'c'.repeat(TEXT + 1) },
      400,
      LIMITS.comment.refusal,
    )
  })
  await check('text-caps/rest/archive-reason', async () => {
    await restRefusal(
      w,
      'PATCH',
      `/tasks/${key}`,
      { archived: true, archive_reason: 'c'.repeat(LIMITS.archiveReason.max + 1) },
      400,
      LIMITS.archiveReason.refusal,
    )
    eq((await restOk(w, 'GET', `/tasks/${key}`)).archived, false, 'archived after the refusal')
  })
  await check('text-caps/mcp/description', async () => {
    eq(
      await toolRefusal(w, 'create_task', {
        project: A.id,
        title: `${title} MCP`,
        description: over,
      }),
      LIMITS.description.refusal,
      'refusal',
    )
    const listed = await mcpTasks(w, { project: A.id, limit: 200 })
    expect(!listed.some((t) => t.title === `${title} MCP`), 'MCP created the over-long task')
  })
  await check('text-caps/mcp/comment', async () => {
    eq(
      await toolRefusal(w, 'add_comment', { ref: key, body: 'b'.repeat(TEXT + 1) }),
      LIMITS.comment.refusal,
      'refusal',
    )
  })
  await check('text-caps/mcp/archive-reason', async () => {
    eq(
      await toolRefusal(w, 'update_task', {
        ref: key,
        archived: true,
        archive_reason: 'c'.repeat(LIMITS.archiveReason.max + 1),
      }),
      LIMITS.archiveReason.refusal,
      'refusal',
    )
    eq((await restOk(w, 'GET', `/tasks/${key}`)).archived, false, 'archived after the refusal')
  })
}

/** Page sizes and searches past their limits are refused on REST and MCP
 *  alike, never moved into range, and a list without a limit holds
 *  DEFAULT_PAGE_SIZE tasks at most on REST and MCP_TASK_PAGE_SIZE on MCP. */
async function listLimitChecks() {
  const w = run.creds.writeToken
  const { M } = run.projects
  await check('list-limits/rest', async () => {
    for (const limit of ['0', '-5', 'abc', String(LIMITS.listTasks.max + 1), '500'])
      await restRefusal(
        w,
        'GET',
        `/tasks?project=${M.id}&limit=${limit}`,
        undefined,
        400,
        LIMITS.listTasks.refusal,
      )
    const search = 's'.repeat(LIMITS.search.max + 1)
    for (const archived of ['', '&archived=true'])
      await restRefusal(
        w,
        'GET',
        `/tasks?project=${M.id}${archived}&search=${search}`,
        undefined,
        400,
        LIMITS.search.refusal,
      )
    const page = await restOk(w, 'GET', `/tasks?project=${M.id}`)
    expect(Array.isArray(page?.tasks), 'an active list answered no {next_cursor, tasks} page')
    expect(page.tasks.length <= DEFAULT_PAGE_SIZE, `a default page held ${page.tasks.length} tasks`)
  })
  await check('list-limits/mcp', async () => {
    for (const limit of [0, LIMITS.listTasks.max + 1])
      eq(
        await toolRefusal(w, 'list_tasks', { project: M.id, limit }),
        LIMITS.listTasks.refusal,
        `limit ${limit}`,
      )
    const search = 's'.repeat(LIMITS.search.max + 1)
    for (const archived of [false, true])
      eq(
        await toolRefusal(w, 'list_tasks', { project: M.id, archived, search }),
        LIMITS.search.refusal,
        `search, archived ${archived}`,
      )
    const page = await toolOk(w, 'list_tasks', { project: M.id })
    expect(Array.isArray(page?.tasks), 'list_tasks answered no {next_cursor, tasks} page')
    expect(
      page.tasks.length <= MCP_TASK_PAGE_SIZE,
      `a default page held ${page.tasks.length} tasks`,
    )
  })
}

/** Comment paging with limit and before on a small thread (#118). */
async function commentPageChecks() {
  const w = run.creds.writeToken
  let task
  const ids = []
  const made = await check('comment-pages/setup', async () => {
    task = await restOk(w, 'POST', '/tasks', {
      project: run.projects.A.id,
      title: `${run.tag} comment pages`,
    })
    run.created.push(task)
    for (const n of [1, 2, 3])
      ids.push(
        (await restOk(w, 'POST', `/tasks/${task.key}/comments`, { body: `${run.tag} page ${n}` }))
          .id,
      )
    return `${task.key} with 3 comments`
  })
  if (!made) {
    for (const id of ['rest', 'mcp'])
      skip(`comment-pages/${id}`, 'the task and its three comments could not be made')
    return
  }
  const fixtureComment = run.fixtureComment
  await check('comment-pages/rest', async () => {
    const newest = await restOk(w, 'GET', `/tasks/${task.key}/comments?limit=2`)
    same(
      newest.map((c) => c.id),
      ids.slice(1),
      'newest two, oldest first',
    )
    const before = await restOk(w, 'GET', `/tasks/${task.key}/comments?limit=2&before=${ids[1]}`)
    same(
      before.map((c) => c.id),
      ids.slice(0, 1),
      'the page before',
    )
    eq(
      (await restOk(w, 'GET', `/tasks/${task.key}/comments?limit=2&before=${ids[0]}`)).length,
      0,
      'the end',
    )
    eq((await restOk(w, 'GET', `/tasks/${task.key}/comments`)).length, 3, 'default page')
    for (const limit of ['0', String(LIMITS.listComments.max + 1), 'x'])
      await restRefusal(
        w,
        'GET',
        `/tasks/${task.key}/comments?limit=${limit}`,
        undefined,
        400,
        LIMITS.listComments.refusal,
      )
    await restOk(w, 'GET', `/tasks/${task.key}/comments?limit=${LIMITS.listComments.max}`)
    for (const other of [randomUUID(), fixtureComment?.id].filter(Boolean))
      await restRefusal(
        w,
        'GET',
        `/tasks/${task.key}/comments?before=${other}`,
        undefined,
        400,
        'before must be the id of a comment on this task',
      )
  })
  await check('comment-pages/mcp', async () => {
    const newest = await toolOk(w, 'list_comments', { ref: task.key, limit: 2 })
    same(
      newest.map((c) => c.id),
      ids.slice(1),
      'newest two',
    )
    const before = await toolOk(w, 'list_comments', { ref: task.key, limit: 2, before: ids[1] })
    same(
      before.map((c) => c.id),
      ids.slice(0, 1),
      'the page before',
    )
    eq(
      await toolRefusal(w, 'list_comments', { ref: task.key, before: randomUUID() }),
      'before must be the id of a comment on this task',
      'foreign before',
    )
    eq(
      await toolRefusal(w, 'list_comments', { ref: task.key, limit: LIMITS.listComments.max + 1 }),
      LIMITS.listComments.refusal,
      'a limit over the most',
    )
  })
}

/* ---------------------------------------------------------- thread pages */

/** Fills one task with a page and a little more of comments and of history,
 *  then reads its history back over REST and MCP with `before` down to the
 *  empty page, and in the task window uses Show earlier comments and Show
 *  earlier activity until the first comment and the created row appear,
 *  then, past the task window's budget (LIMITS.threadRows), Show newer
 *  activity until it goes, every change after its first place back once
 *  and in order. */
async function threadPageChecks() {
  const w = run.creds.writeToken
  let task
  const comments = []
  let changes = 0
  const made = await check('thread-pages/setup', async () => {
    task = await sharing([SHARED.mTasks], () =>
      restOk(w, 'POST', '/tasks', {
        project: run.projects.A.id,
        title: `${run.tag} thread pages`,
      }),
    )
    run.created.push(task)
    for (let n = 1; n <= THREAD_COMMENTS; n++) {
      if (interrupted) throw new Abort('interrupted by a signal')
      comments.push(
        (await restOk(w, 'POST', `/tasks/${task.key}/comments`, { body: `${run.tag} thread ${n}` }))
          .id,
      )
    }
    // Each label a PATCH adds or removes writes its own history row, so
    // putting all of them on and taking them off again fills the history
    // with few requests. The labels stay held meanwhile: a label another
    // step deletes would fail a PATCH, and one whose tasks a step counts
    // would count this one.
    changes = await holding([SHARED.labels], async () => {
      const labels = (await readOk(w, `/labels?limit=${LIMITS.labels.max}`)).labels.map((l) => l.id)
      expect(labels.length > 0, 'the organization has no labels to put on the task')
      const rounds = Math.ceil((THREAD_PAGE.history + 10) / (2 * labels.length))
      for (let i = 0; i < rounds; i++) {
        await restOk(w, 'PATCH', `/tasks/${task.key}`, { add_labels: labels })
        await restOk(w, 'PATCH', `/tasks/${task.key}`, { remove_labels: labels })
      }
      return 1 + rounds * 2 * labels.length
    })
    return `${task.key} with ${THREAD_COMMENTS} comments and ${changes} changes`
  })
  if (!made) {
    for (const id of [
      'rest',
      'mcp',
      'ui/earlier-comments',
      'ui/earlier-activity',
      'ui/newer-activity',
    ])
      skip(`thread-pages/${id}`, 'the task could not be filled')
    return
  }
  // every page, newest first, until the empty one
  const walk = async (read) => {
    const pages = []
    let before
    for (let i = 0; i < 5; i++) {
      const page = await read(before)
      if (page.length === 0) return pages
      pages.push(page)
      before = page[0].id
    }
    fail('paging did not end')
  }
  /** The created row's id, the newest row's, the row count and every
   *  row's id, oldest first, of the history `read` pages. */
  const history = async (read) => {
    const rows = historyRows(await walk(read), changes)
    return {
      created: rows[0].id,
      newest: rows.at(-1).id,
      count: rows.length,
      ids: rows.map((r) => r.id),
    }
  }
  let created
  let newest
  let ids
  await check('thread-pages/rest', async () => {
    const r = await history((before) =>
      restOk(w, 'GET', `/tasks/${task.key}/activity${before ? `?before=${before}` : ''}`),
    )
    created = r.created
    newest = r.newest
    ids = r.ids
    return `${r.count} rows in 2 pages`
  })
  await check('thread-pages/mcp', async () => {
    const r = await history((before) =>
      toolOk(w, 'list_task_activity', { ref: task.key, ...(before ? { before } : {}) }),
    )
    if (created) eq(r.created, created, 'the created row REST answered')
    return `${r.count} rows in 2 pages`
  })
  await sharing([SHARED.prefs], () =>
    earlierThreadChecks(task, comments, { created, newest, ids }, changes),
  )
}

/** Whether a task's thread of `comments` comments and `changes` changes
 *  fits the comments and changes the task window keeps loaded
 *  (LIMITS.threadRows), so the window never lets rows go and never shows
 *  Show newer activity. */
export function threadFitsBudget(comments, changes, budget = LIMITS.threadRows.max) {
  return comments + changes <= budget
}

/** Where a press of a task window thread control stands after one look at
 *  the page, `seen`, which holds the control's state (its data attribute,
 *  `more`, `loading` or `failed`, or null once it went) and `place`, the
 *  row the press moves, read together, against `before`, that row before
 *  the press. While the page loads its loading row stands in for the
 *  control's button, so a press counts only once that row went and the
 *  place moved or the control went. Answers `wait` until then, then
 *  `done`, or `failed` when the load failed. */
export function pressSettled(seen, before) {
  if (seen.state === 'failed') return 'failed'
  if (seen.state === null) return 'done'
  return seen.state === 'more' && seen.place !== before ? 'done' : 'wait'
}

/** Checks the changes Show newer activity brought back, press by press, in
 *  the order they showed (`met`), against the task's history `ids`, oldest
 *  first. They must be every change after `start`, the last change above
 *  the control before the first press, through the newest, each once and
 *  in order. */
export function newerWalk(start, met, ids) {
  const from = ids.indexOf(start)
  expect(from !== -1, `the change above Show newer activity, ${start}, is not in the history`)
  same(met, ids.slice(from + 1), 'the changes Show newer activity brought back')
}

/** The rows of a task's history, oldest first, from `pages`, the pages
 *  REST or MCP answered newest first with `before` down to the empty one.
 *  A task with `total` rows, a page and a little more, must answer a full
 *  page and then the rest, every row once, starting with the created row. */
export function historyRows(pages, total) {
  eq(pages.length, 2, 'pages before the empty one')
  eq(pages[0].length, THREAD_PAGE.history, 'the newest page')
  const rows = pages.toReversed().flat()
  eq(new Set(rows.map((r) => r.id)).size, rows.length, 'distinct rows across pages')
  eq(rows.length, total, 'rows across pages')
  eq(rows[0].verb, 'created', 'the first row')
  for (let i = 1; i < rows.length; i++)
    expect(rows[i - 1].created_at <= rows[i].created_at, 'pages overlap or skip')
  return rows
}

/** The task window opens at the newest page of comments, and under All
 *  at the newest page of history too. Under Comments, Show earlier comments
 *  loads the rest of the comments, and under All, Show earlier activity
 *  loads the rest of the thread, each until the control goes. Past the
 *  comments and changes the window keeps loaded (LIMITS.threadRows), a
 *  press lets as many rows go at the newest end as it loads, so a press
 *  counts as progress once its loading row went and the thread's first row
 *  moved, not its row count (pressSettled). Show newer activity then stands
 *  where the rows went and is pressed until it goes, each press bringing
 *  the changes right under the row above it, until together they are every
 *  change after the first press's place through the newest, each once and
 *  in order (newerWalk), with Show earlier activity at the top again. The
 *  live comments can be hidden then, beside the history's released start,
 *  so only the comments that show are checked, the newest ones in order.
 *  The Comments and All checks each open the task afresh, so one can fail
 *  without the other; the newer check goes on in the window the All check
 *  walked back. `comments` are the task's comment ids, oldest first, `ends`
 *  the ids of its created row, its newest change and its whole history,
 *  oldest first, and `changes` the number of rows in its history. */
async function earlierThreadChecks(task, comments, ends, changes) {
  const { created, newest, ids } = ends
  const more = app.locator('[data-earlier-comments="more"] button')
  const newer = app.locator('[data-newer-comments="more"] button')
  /** The ids the thread shows in the attribute `name`, top to bottom. */
  const shown = (name) =>
    app.locator(`[${name}]`).evaluateAll((els, n) => els.map((el) => el.getAttribute(n)), name)
  /** The state of the control `attr` names (its value, or null once it
   *  went) and the id of the row a press of it moves, the thread's first
   *  row (`first`) or the row right above the control (`above`), in one
   *  look, so both come from one render. */
  const look = (attr, which) =>
    app
      .locator('[data-spine-feed]')
      .evaluate(
        (feed, { attr, which }) => {
          const control = feed.querySelector(`[${attr}]`)
          let row = null
          if (which === 'first') row = feed.querySelector('[data-comment], [data-event]')
          else if (control) {
            row = control.previousElementSibling
            while (row && !row.matches('[data-comment], [data-event]'))
              row = row.previousElementSibling
          }
          return {
            state: control?.getAttribute(attr) ?? null,
            place: row?.getAttribute('data-comment') ?? row?.getAttribute('data-event') ?? null,
          }
        },
        { attr, which },
      )
      .catch(() => ({ state: 'unread', place: null }))
  /** The ids of the changes the thread shows after the row `before`, down
   *  to Show newer activity or, once it went, to the end, top to bottom,
   *  or null when `before` does not show. */
  const changesAfter = (before) =>
    app.locator('[data-spine-feed]').evaluate((feed, before) => {
      const rows = [...feed.querySelectorAll('[data-comment], [data-event], [data-newer-comments]')]
      const at = rows.findIndex(
        (r) => (r.getAttribute('data-comment') ?? r.getAttribute('data-event')) === before,
      )
      if (at === -1) return null
      const out = []
      for (const row of rows.slice(at + 1)) {
        if (row.hasAttribute('data-newer-comments')) break
        const id = row.getAttribute('data-event')
        if (id) out.push(id)
      }
      return out
    }, before)
  /** The id of the last change above Show newer activity, or null. */
  const lastChangeAboveNewer = () =>
    app.locator('[data-newer-comments]').evaluate((control) => {
      let row = control.previousElementSibling
      while (row && !row.hasAttribute('data-event')) row = row.previousElementSibling
      return row?.getAttribute('data-event') ?? null
    })
  /** Presses the control `attr` names until it goes, at most `most` times,
   *  and answers the number of presses. Each press counts once its loading
   *  row went and the row `which` names moved or the control went
   *  (pressSettled); `after`, when given, runs after each press with the
   *  row that stood there before it. */
  const pressUntilGone = async (attr, which, most, label, after) => {
    const control = app.locator(`[${attr}="more"] button`)
    let clicks = 0
    while ((await control.count()) > 0) {
      expect(clicks < most, `${label} did not go after ${clicks} presses`)
      const before = (await look(attr, which)).place
      await control.click()
      clicks++
      let settled = 'wait'
      await until(async () => {
        settled = pressSettled(await look(attr, which), before)
        return settled !== 'wait'
      }, 20_000)
      expect(settled !== 'failed', `${label} failed to load after ${clicks} presses`)
      expect(settled === 'done', `${label} loaded nothing after ${clicks} presses`)
      if (after) await after(before)
    }
    return clicks
  }
  /** Opens the task window under Comments and waits for its first page. */
  const open = async () => {
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${task.key.toLowerCase()}`, {
      waitUntil: 'domcontentloaded',
    })
    await app.locator('[data-comment]').first().waitFor({ timeout: 45_000 })
  }
  await check('thread-pages/ui/earlier-comments', async () => {
    await open()
    await more.waitFor({ timeout: 20_000 })
    eq((await more.textContent())?.trim(), 'Show earlier comments', 'the control under Comments')
    eq((await shown('data-comment')).length, THREAD_PAGE.comments, 'comments the task opens with')
    expect(
      !(await shown('data-comment')).includes(comments[0]),
      'the first comment is already shown',
    )
    const clicks = await pressUntilGone(
      'data-earlier-comments',
      'first',
      2,
      'Show earlier comments',
    )
    same(
      (await shown('data-comment')).toSorted(),
      comments.toSorted(),
      'the comments after Show earlier comments',
    )
    eq((await shown('data-comment'))[0], comments[0], 'the first comment shown')
    return `${THREAD_PAGE.comments} at first, then ${clicks} press to the first comment`
  })
  if (created)
    await check('thread-pages/ui/earlier-activity', async () => {
      await open()
      await app.getByRole('radio', { name: 'All', exact: true }).click()
      await more.waitFor({ timeout: 20_000 })
      eq((await more.textContent())?.trim(), 'Show earlier activity', 'the control under All')
      expect(!(await shown('data-event')).includes(created), 'the created row is already shown')
      // pages of history, then the comments older than the oldest loaded
      // one: a press loads at least one page of either
      const most =
        Math.ceil(changes / THREAD_PAGE.windowHistory) +
        Math.ceil(comments.length / THREAD_PAGE.comments)
      const clicks = await pressUntilGone(
        'data-earlier-comments',
        'first',
        most,
        'Show earlier activity',
      )
      const first = await app
        .locator('[data-spine-feed]')
        .locator('[data-comment], [data-event]')
        .first()
        .getAttribute('data-event')
      eq(first, created, 'the first row under All')
      expect((await shown('data-comment')).includes(comments[0]), 'the first comment under All')
      return `${clicks} presses to the created row`
    })
  else skip('thread-pages/ui/earlier-activity', 'REST did not answer the created row')
  if (!created || !newest || !ids)
    skip('thread-pages/ui/newer-activity', 'REST did not answer the created row')
  else if (threadFitsBudget(comments.length, changes))
    skip('thread-pages/ui/newer-activity', "the thread fits the task window's budget")
  else
    await check('thread-pages/ui/newer-activity', async () => {
      await newer.waitFor({ timeout: 20_000 })
      eq((await newer.textContent())?.trim(), 'Show newer activity', 'the newer control under All')
      // the live comment window stays through every release, so what went
      // shows as changes missing
      expect(
        (await shown('data-event')).length < changes,
        'every change shows while Show newer activity stands',
      )
      const most =
        Math.ceil(changes / THREAD_PAGE.windowHistory) +
        Math.ceil(comments.length / THREAD_PAGE.comments)
      // each press brings the changes right under the row above the control
      const start = await lastChangeAboveNewer()
      const met = []
      const clicks = await pressUntilGone(
        'data-newer-comments',
        'above',
        most,
        'Show newer activity',
        async (before) => {
          const rows = await changesAfter(before)
          expect(rows !== null, `${before}, the row above Show newer activity, went`)
          met.push(...rows)
        },
      )
      newerWalk(start, met, ids)
      // the comments that show, if the history's released start hides none
      const shownComments = await shown('data-comment')
      same(
        shownComments,
        comments.slice(comments.length - shownComments.length),
        'the comments that show after Show newer activity',
      )
      await more.waitFor({ timeout: 20_000 })
      eq((await more.textContent())?.trim(), 'Show earlier activity', 'the control at the top')
      return `${clicks} presses back to the newest change, ${met.length} changes in order`
    })
  // leave the task, so its thread is not open while the run changes it
  await check('thread-pages/ui/leave', async () => {
    await app.goto(`${cfg.appOrigin}/app/~/projects`, { waitUntil: 'domcontentloaded' })
    await app.waitForSelector('[data-all-nav]', { timeout: 60_000 })
  })
}

/** Whether `seen`, the app's messages, holds `sentence` in any case, as the
 *  app shows a refusal with a capital letter. */
const showed = (seen, sentence) =>
  seen.some((m) => m.toLowerCase().includes(sentence.toLowerCase()))

/** 80 UTF-16 code units on project, sub-project, milestone, team,
 *  organization, agent key and personal token names, where most emoji count
 *  as two (convex/lib/limits.ts). Creates the run's team. */
async function nameCapChecks() {
  const w = run.creds.writeToken
  const M = run.projects.M
  const PROJECT = LIMITS.projectName.refusal
  const over = nameOf(81)
  // the tag, a space and 33 emoji are 80 code units
  const emoji = nameOf(80, '🙂')
  // 34 emoji are 82
  const emojiOver = `${emoji}🙂`
  let sub
  await check('name-caps/rest/project', async () => {
    await restRefusal(w, 'POST', '/projects', { name: over }, 400, PROJECT)
    await restRefusal(w, 'POST', '/projects', { name: over, parent: M.id }, 400, PROJECT)
    await restRefusal(w, 'POST', '/projects', { name: emojiOver, parent: M.id }, 400, PROJECT)
    sub = await restOk(w, 'POST', '/projects', { name: ` ${emoji} `, parent: M.id })
    eq(sub.name, emoji, 'the 80 code unit name, trimmed')
    await restRefusal(w, 'PATCH', `/projects/${sub.id}`, { name: over }, 400, PROJECT)
    eq((await restOk(w, 'PATCH', `/projects/${sub.id}`, { name: emoji })).name, emoji, 'resent')
  })
  await check('name-caps/mcp/project', async () => {
    eq(
      await toolRefusal(w, 'create_project', { name: over, parent: M.id }),
      PROJECT,
      'create_project',
    )
    if (sub) {
      eq(
        await toolRefusal(w, 'update_project', { project: sub.id, name: emojiOver }),
        PROJECT,
        'update_project',
      )
      const party = nameOf(80, '🎉')
      eq(
        (await toolOk(w, 'update_project', { project: sub.id, name: `${party}  ` })).name,
        party,
        'update_project with 80 code units, trimmed',
      )
    }
  })
  await check('name-caps/milestone', async () => {
    const MILESTONE = LIMITS.milestoneName.refusal
    await restRefusal(
      w,
      'POST',
      `/projects/${M.id}/milestones`,
      { name: over, date: '2026-11-02' },
      400,
      MILESTONE,
    )
    eq(
      await toolRefusal(w, 'set_milestone', { project: M.id, name: over, date: '2026-11-02' }),
      MILESTONE,
      'set_milestone',
    )
    const made = await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
      name: nameOf(80),
      date: '2026-11-02',
    })
    eq(made.name, nameOf(80), 'the 80 character milestone')
    const listed = await projectMilestones(w, M.id)
    same(
      listed.map((m) => m.name),
      [nameOf(80)],
      'milestones on the project',
    )
    eq(
      (await restOk(w, 'DELETE', `/projects/${M.id}/milestones/${made.id}`)).deleted,
      true,
      'deleted',
    )
  })
  await check('name-caps/team', async () => {
    const TEAM = LIMITS.teamName.refusal
    await restRefusal(w, 'POST', '/teams', { name: over }, 400, TEAM)
    eq(await toolRefusal(w, 'set_team', { name: over }), TEAM, 'set_team')
    run.team = await restOk(w, 'POST', '/teams', { name: `${run.tag} team` })
    await restRefusal(w, 'PATCH', `/teams/${run.team.id}`, { name: over }, 400, TEAM)
    const teams = await restRows(w, '/teams', 'teams', { search: run.tag })
    eq(teams.filter((t) => t.name.startsWith(`${run.tag} `)).length, 1, 'teams of this run')
  })
  await check('name-caps/app/organization', async () => {
    await showApp()
    const out = await appMessages(
      (name) => window.PLANNER.setOrg({ name }),
      `${run.orgName} ${'n'.repeat(LIMITS.orgName.max)}`,
    )
    expect(showed(out.seen, LIMITS.orgName.refusal), 'the app showed no organization name refusal')
    eq((await restOk(w, 'GET', '/me')).organization.name, run.orgName, 'the organization name')
    expect(
      await until(
        async () => (await evaluate(app, () => window.PLANNER.org?.name)) === run.orgName,
      ),
      'the app did not revert the organization name',
    )
  }).then(async (ok) => {
    // a deployment that took the name gets Northstar's name back at once
    if (ok) return
    const name = async () => (await rest(w, 'GET', '/me')).json?.organization?.name
    // a failed read goes on to the check, so it cannot end the run
    if ((await name().catch(() => null)) === run.orgName) return
    await check('name-caps/app/organization-restored', async () => {
      await inApp((name) => window.PLANNER.setOrg({ name }), run.orgName)
      expect(
        await until(async () => (await name()) === run.orgName),
        "Northstar's name was not restored",
      )
    })
  })
  await check('name-caps/app/token', async () => {
    const out = await appMessages(
      (name) => window.PLANNER.createMcpToken(name, { access: 'read' }),
      over,
    )
    eq(out.value, null, 'the app answer')
    expect(showed(out.seen, LIMITS.tokenName.refusal), 'the app logged no token name refusal')
    const made = await evaluate(
      app,
      (name) => window.PLANNER.createMcpToken(name, { access: 'read' }),
      nameOf(80),
    )
    expect(made?.id, 'an 80 character token name was refused')
    keep(made.secret)
    expect(
      await evaluate(
        app,
        async (id) =>
          (await window.PLANNER.revokeMcpToken(id)) && window.PLANNER.deleteMcpToken(id),
        made.id,
      ),
      'could not remove the 80 character token',
    )
  })
  await check('name-caps/app/agent-key', async () => {
    const out = await appMessages(
      ([agent, name]) => window.PLANNER.createAgentKey(agent, name),
      [run.agents.viewer.id, over],
    )
    eq(out.value, null, 'the app answer')
    expect(showed(out.seen, LIMITS.keyName.refusal), 'the app logged no key name refusal')
    const answer = await evaluate(
      app,
      (agent) => window.PLANNER.agentKeys(window.PLANNER.homeOrg, [agent]),
      run.agents.viewer.id,
    )
    expect(answer, 'the app could not list the agent keys')
    const keys = answer.agents.flatMap((a) => a.keys)
    expect(!keys.some((k) => k.name === over), 'the over-long key exists')
  })
}

/** Writes `size` bytes exactly: `make(padding)` with ASCII padding. */
function sized(size, make) {
  const base = Buffer.byteLength(make(''))
  expect(size >= base, 'the base body is longer than the size')
  const text = make('p'.repeat(size - base))
  eq(Buffer.byteLength(text), size, 'the built body size')
  return text
}

/** Request bodies over 1 MiB answer 413 after authentication (#127). */
async function bodyCapChecks() {
  const w = run.creds.writeToken
  // a project that does not exist, so a body that reaches the route creates nothing
  const project = randomUUID()
  // padded with JSON whitespace, because POST /v1/tasks refuses a field it does not take
  const restBody = (pad) =>
    `${JSON.stringify({ project, title: `${run.tag} body cap` })}${' '.repeat(pad.length)}`
  const envelope = rpcBody('tools/call', { name: 'get_me' })
  const mcpBody = (pad) =>
    JSON.stringify({ ...envelope, params: { ...envelope.params, arguments: { padding: pad } } })
  await check('body-cap/rest', async () => {
    const over = await rest(w, 'POST', '/tasks', sized(BODY_MAX + 1, restBody), { raw: true })
    eq(over.status, 413, 'a body one byte over the cap')
    eq(over.json?.error, LIMITS.requestBody.refusal, 'the 413 sentence')
    // at the cap the route reads the body and refuses the unknown project
    const at = await rest(w, 'POST', '/tasks', sized(BODY_MAX, restBody), {
      raw: true,
    })
    expect(
      at.status === 400 && at.json?.error === UNKNOWN_PROJECT,
      `a body at the cap: wanted 400 ${short(UNKNOWN_PROJECT)}, got ${at.status} ${short(at.json?.error)}`,
    )
    // chunked, without a Content-Length
    const bytes = Buffer.from(sized(BODY_MAX + 1000, restBody))
    await pace(w.profile)
    const chunked = await request(`${cfg.apiOrigin}/v1/tasks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${w.secret}`, 'Content-Type': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 65536)
            controller.enqueue(bytes.subarray(i, i + 65536))
          controller.close()
        },
      }),
      duplex: 'half',
    })
    eq(chunked.status, 413, 'a chunked body over the cap')
    const anonymous = await request(`${cfg.apiOrigin}/v1/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: sized(BODY_MAX + 1, restBody),
    })
    eq(anonymous.status, 401, 'an unauthenticated body over the cap')
  })
  await check('body-cap/mcp', async () => {
    const over = await mcp(
      w,
      'tools/call',
      { name: 'get_me' },
      {
        bodyText: sized(BODY_MAX + 1, mcpBody),
      },
    )
    eq(over.status, 413, 'MCP status')
    same(
      over.json,
      {
        jsonrpc: '2.0',
        error: { code: -32600, message: `Bad Request: ${LIMITS.requestBody.refusal}` },
        id: null,
      },
      'the 413 body',
    )
    const at = await mcp(
      w,
      'tools/call',
      { name: 'get_me' },
      { bodyText: sized(BODY_MAX, mcpBody) },
    )
    eq(at.status, 200, 'a body at the cap')
    expect(at.json?.result && !at.json.result.isError, 'get_me at the cap was refused')
    const anonymous = await request(cfg.mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: sized(BODY_MAX + 1, mcpBody),
    })
    eq(anonymous.status, 401, 'an unauthenticated body over the cap')
  })
}

/** Every MCP tool that takes arguments refuses an unknown one, and the six
 *  REST access routes refuse unknown body fields (#134). */
async function unknownArgumentChecks() {
  const w = run.creds.writeToken
  const { M, A } = run.projects
  const std = run.agents.std
  await check('unknown-args/mcp/every-tool', async () => {
    let refusing = 0
    let ignoring = 0
    let formerly = 0
    const refused = (r, name) =>
      expect(
        r.isError &&
          r.text?.startsWith(schemaText(name, '')) &&
          r.text.endsWith('Unrecognized key: "stgchk_probe"'),
        `${name} did not refuse an unknown argument: ${r.isError ? short(r.text) : 'a result'}`,
      )
    for (const [name, def] of run.tools) {
      const takes = Object.keys(def.inputSchema?.properties ?? {}).length > 0
      const r = await tool(w, name, { stgchk_probe: true })
      if (takes && FORMERLY_BARE.includes(name)) {
        // a probe alone is a call of the older catalogue, answered; beside
        // one of the tool's own arguments it is refused
        expect(!r.isError && r.json?.result, `${name} refused a placeholder sent alone`)
        refused(await tool(w, name, { stgchk_probe: true, limit: 1 }), name)
        formerly++
      } else if (takes) {
        refused(r, name)
        refusing++
      } else {
        expect(!r.isError && r.json?.result, `${name} refused an argument it ignores`)
        ignoring++
      }
    }
    expect(
      refusing > 20 && ignoring === 1 && formerly === FORMERLY_BARE.length,
      `${refusing} refusing, ${formerly} formerly without arguments and ${ignoring} ignoring tools`,
    )
    return `${refusing} tools refuse an unknown argument, ${formerly} that took none before answer one alone and refuse it beside a real one, ${ignoring} without arguments ignores it`
  })
  await check('unknown-args/mcp/shapes', async () => {
    eq(
      await toolRefusal(w, 'get_task', { ref: run.t0.key, aa: 1, bb: 2 }),
      schemaText('get_task', 'Unrecognized keys: "aa", "bb"'),
      'two unknown arguments',
    )
    const r = await mcp(w, 'tools/call', { name: 'list_tasks', arguments: 'all' })
    eq(
      r.json?.result?.content?.[0]?.text,
      schemaText('list_tasks', 'Invalid input: expected object, received string'),
      'arguments that are a string',
    )
  })
  await check('unknown-args/mcp/changes-nothing', async () => {
    eq(
      await toolRefusal(w, 'set_project_access', {
        project: A.id,
        user_id: std.id,
        level: null,
        on_held_task: 'keep_as_viewer',
      }),
      schemaText('set_project_access', 'Unrecognized key: "on_held_task"'),
      'misspelled on_held_tasks',
    )
    const grants = await projectGrants(w, A.id, 'users')
    eq(grants.find((g) => g.id === std.id)?.level, 'user', 'the grant is still there')
    eq(
      await toolRefusal(w, 'update_task', {
        ref: run.t0.key,
        title: `${run.tag} renamed`,
        estimate_hours: 3,
      }),
      schemaText('update_task', 'Unrecognized key: "estimate_hours"'),
      'the old hours name',
    )
    eq((await restOk(w, 'GET', `/tasks/${run.t0.key}`)).title, run.t0.title, 'the title')
  })
  const granted = await restoreStandardGrant('fixture/standard-grant')
  const team = run.team
  const nora = run.nora.id
  const routes = [
    [
      'PUT',
      `/projects/${A.id}/access/users/${std.id}`,
      { level: 'user', levle: 'user' },
      'levle',
      REST_BODY_FIELDS.accessPut,
    ],
    [
      'DELETE',
      `/projects/${A.id}/access/users/${std.id}`,
      { on_held_task: 'keep_as_viewer' },
      'on_held_task',
      REST_BODY_FIELDS.heldTasks,
    ],
    ...(team
      ? [
          [
            'PUT',
            `/projects/${M.id}/access/teams/${team.id}`,
            { level: 'viewer', levle: 'viewer' },
            'levle',
            REST_BODY_FIELDS.accessPut,
          ],
          [
            'DELETE',
            `/projects/${M.id}/access/teams/${team.id}`,
            { on_held_task: 'leave' },
            'on_held_task',
            REST_BODY_FIELDS.heldTasks,
          ],
          [
            'PUT',
            `/teams/${team.id}/members/${nora}`,
            { leadr: true },
            'leadr',
            REST_BODY_FIELDS.memberPut,
          ],
          [
            'DELETE',
            `/teams/${team.id}/members/${nora}`,
            { on_held_task: 'leave' },
            'on_held_task',
            REST_BODY_FIELDS.heldTasks,
          ],
        ]
      : []),
  ]
  if (!granted)
    skip(
      'unknown-args/rest/access-routes',
      "the Standard agent's User grant on Alpha could not be restored",
    )
  else
    await check('unknown-args/rest/access-routes', async () => {
      for (const [method, path, body, field, takes] of routes)
        await restRefusal(
          w,
          method,
          path,
          body,
          400,
          `unknown field "${field}"; this request takes ${takes.join(', ')}`,
        )
      await restRefusal(
        w,
        'PUT',
        `/projects/${A.id}/access/users/${std.id}`,
        { level: 'user', aa: 1, bb: 2 },
        400,
        `unknown fields "aa", "bb"; this request takes ${REST_BODY_FIELDS.accessPut.join(', ')}`,
      )
      const project = await restOk(w, 'GET', `/projects/${A.id}`)
      eq(project.grants.users.find((g) => g.id === std.id)?.level, 'user', "the agent's grant")
      eq((await projectGrants(w, M.id, 'teams')).length, 0, 'team grants on the project')
      // without the run's team only the user routes could be checked
      expect(team, `the run has no team, so only ${routes.length} routes were checked`)
      eq((await restRows(w, `/teams/${team.id}/members`, 'members')).length, 0, 'team members')
      return `${routes.length} routes`
    })
  run.standardGrant = await restoreStandardGrant('fixture/standard-grant-after-routes')
}

/** Gives the Standard agent its User grant on Alpha back, should a refusal
 *  check on a deployment without the rule have removed it, so later checks
 *  keep their fixture. Runs as check `id` and answers whether the agent has
 *  the grant, so a caller can skip the checks that need it. */
async function restoreStandardGrant(id) {
  const w = run.creds.writeToken
  const { A } = run.projects
  return await check(id, async () => {
    const grants = await projectGrants(w, A.id, 'users')
    if (grants.find((g) => g.id === run.agents.std.id)?.level === 'user')
      return "the Standard agent's grant on Alpha is in place"
    const r = await restOk(w, 'PUT', `/projects/${A.id}/access/users/${run.agents.std.id}`, {
      level: 'user',
    })
    eq(r.level, 'user', 'the restored level')
    return "restored the Standard agent's grant on Alpha"
  })
}

/** Active lists come in creation order over MCP as over REST (#128), and
 *  page with next_cursor alone: small pages, and a limit that changes
 *  between pages, hold the whole list once in order, an offset other than 0
 *  is refused, and a cursor opens only for the list it came from. */
async function listOrderChecks() {
  const w = run.creds.writeToken
  const M = run.projects.M
  const list = `/tasks?project=${M.id}`
  let ids = []
  const ordered = await check('task-lists/creation-order', async () => {
    const restRows = await restTasks(w, `/tasks?project=${M.id}&limit=200`)
    const mcpRows = await mcpTasks(w, { project: M.id, limit: 200 })
    same(
      mcpRows.map((t) => t.id),
      restRows.map((t) => t.id),
      'MCP order',
    )
    for (let i = 1; i < restRows.length; i++)
      expect(restRows[i - 1].created_at <= restRows[i].created_at, 'rows not oldest first')
    ids = restRows.map((t) => t.id)
    const later = restRows.find(
      (t) => t.project_id === run.projects.A.id && t.created_at > run.tz.created_at,
    )
    expect(later, 'no Alpha task created after the Zulu one')
    expect(
      ids.indexOf(run.t0.id) < ids.indexOf(run.tz.id) &&
        ids.indexOf(run.tz.id) < ids.indexOf(later.id),
      'creation order does not cross the sub-projects',
    )
    return `${ids.length} tasks`
  })
  if (!ordered) {
    skip('task-lists/cursor-pages', 'the creation order check failed')
    skip('task-lists/paging-refusals', 'the creation order check failed')
    return
  }
  await check('task-lists/cursor-pages', async () => {
    expect(ids.length >= 3, `${M.name} holds ${ids.length} active tasks, too few to page`)
    // a page holds at most `limit` tasks, and pages of two hold the list once
    const sizes = []
    const twos = await taskPages(async (cursor) => {
      const page = await restOk(w, 'GET', withCursor(`${list}&limit=2`, cursor))
      sizes.push(page?.tasks?.length)
      return page
    }, 'GET /v1/tasks')
    expect(
      sizes.every((n) => n <= 2),
      `pages of two held ${sizes.join(', ')} tasks`,
    )
    same(
      twos.map((t) => t.id),
      ids,
      'REST pages of two',
    )
    same(
      (await mcpTasks(w, { project: M.id, limit: 2 })).map((t) => t.id),
      ids,
      'list_tasks pages of two',
    )
    // a first page of one, then the rest with limit=200 from its cursor
    const first = await restOk(w, 'GET', `${list}&limit=1`)
    expect(typeof first?.next_cursor === 'string', 'a page of one ended the list')
    const rest = await taskPages(
      (cursor) => restOk(w, 'GET', withCursor(`${list}&limit=200`, cursor ?? first.next_cursor)),
      'GET /v1/tasks',
    )
    same(
      [...first.tasks, ...rest].map((t) => t.id),
      ids,
      'a page of one, then the rest with a larger limit',
    )
    return `${ids.length} tasks in ${sizes.length} REST pages of two`
  })
  await check('task-lists/paging-refusals', async () => {
    for (const offset of ['1', '-1', 'abc'])
      await restRefusal(
        w,
        'GET',
        `${list}&offset=${offset}`,
        undefined,
        400,
        LIST_REFUSALS.activeOffset,
      )
    for (const offset of [1, -1])
      eq(
        await toolRefusal(w, 'list_tasks', { project: M.id, offset }),
        LIST_REFUSALS.activeOffset,
        `list_tasks offset ${offset}`,
      )
    const zero = await restOk(w, 'GET', `${list}&limit=1&offset=0`)
    same(
      zero.tasks.map((t) => t.id),
      ids.slice(0, 1),
      'offset=0, the first page',
    )
    same(
      (await toolOk(w, 'list_tasks', { project: M.id, limit: 1, offset: 0 })).tasks.map(
        (t) => t.id,
      ),
      ids.slice(0, 1),
      'list_tasks offset 0, the first page',
    )
    expect(typeof zero.next_cursor === 'string', 'a page of one ended the list')
    const cursor = encodeURIComponent(zero.next_cursor)
    // another filter, another project or the other surface starts a new list
    await restRefusal(
      w,
      'GET',
      `${list}&limit=1&priority=high&cursor=${cursor}`,
      undefined,
      400,
      LIST_REFUSALS.cursor,
    )
    await restRefusal(
      w,
      'GET',
      `/tasks?project=${run.projects.A.id}&limit=1&cursor=${cursor}`,
      undefined,
      400,
      LIST_REFUSALS.cursor,
    )
    eq(
      await toolRefusal(w, 'list_tasks', { project: M.id, limit: 1, cursor: zero.next_cursor }),
      LIST_REFUSALS.cursor,
      'a REST cursor on list_tasks',
    )
    // the same list named by key takes the cursor of the list named by uuid
    same(
      (await restOk(w, 'GET', `/tasks?project=${M.key}&limit=1&cursor=${cursor}`)).tasks.map(
        (t) => t.id,
      ),
      ids.slice(1, 2),
      'the project named by key',
    )
    return 'offset other than 0 refused, cursors kept to their list'
  })
}

/** The step that reads the run's subtask over REST and MCP and sends its
 *  parent back as `expected` (subtaskRuleChecks). */
export const PARENT_READ_STEP = 'subtask-rule/parent-read'

/** The refusal of `expected.has_hidden_parent`, a key tasks no longer have,
 *  over REST and MCP (convex/model/expected.ts parseExpected over
 *  convex/model/issues.ts TASK_FIELDS). */
export const HIDDEN_PARENT_REFUSED =
  'unknown field "expected.has_hidden_parent"; expected takes title, description, status, priority, assignee_id, reviewer_id, start_week, end_week, due_date, remaining_hours, paused, parent_id, project_id'

/** What is wrong with how `read`, a task as REST GET /v1/tasks/{ref} or MCP
 *  get_task answers it, names its parent, the task with id `parentId` in
 *  its own sub-project: `parent_id` names it, and from the release after
 *  v0.1.171 the answer has no `has_hidden_parent`. Empty when nothing is. */
export function parentReadFaults(read, parentId) {
  const faults = []
  if (read?.parent_id !== parentId)
    faults.push(`parent_id is ${short(read?.parent_id)}, not the parent's id`)
  if (read != null && Object.hasOwn(read, 'has_hidden_parent'))
    faults.push(`has_hidden_parent is still in the answer, as ${short(read.has_hidden_parent)}`)
  return faults
}

/** A subtask stays in its parent's own sub-project (the release after
 *  v0.1.168), reads name its parent by `parent_id` alone, and `expected`
 *  refuses `has_hidden_parent` (the release after v0.1.171). Makes the
 *  run's second project, which the facts checks use. */
async function subtaskRuleChecks() {
  const w = run.creds.writeToken
  const { A, Z } = run.projects
  await check('subtask-rule/same-family', async () => {
    run.parent = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} parent`,
      remaining_hours: 6,
    })
    run.created.push(run.parent)
    run.child = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} subtask in Alpha`,
      parent: run.parent.key,
      remaining_hours: 2,
    })
    run.created.push(run.child)
    eq(run.child.parent_id, run.parent.id, "the subtask's parent")
    eq((await restOk(w, 'GET', `/tasks/${run.parent.key}`)).is_group, true, 'the parent is a group')
    // a subtask in Zulu, a sibling sub-project of the parent's, is refused
    await restRefusal(
      w,
      'POST',
      '/tasks',
      { project: Z.id, title: `${run.tag} refused sibling subtask`, parent: run.parent.key },
      400,
      NOT_SAME_FAMILY,
    )
    eq(
      await toolRefusal(w, 'create_task', {
        project: Z.id,
        title: `${run.tag} refused sibling subtask`,
        parent: run.parent.key,
      }),
      NOT_SAME_FAMILY,
      'create_task in a sibling sub-project',
    )
    // and so is a move of the subtask there that keeps the parent
    await restRefusal(
      w,
      'PATCH',
      `/tasks/${run.child.key}`,
      { project: Z.id },
      400,
      MOVE_OUT_OF_FAMILY,
    )
    eq(
      (await restOk(w, 'GET', `/tasks/${run.child.key}`)).project_id,
      A.id,
      "the subtask's project",
    )
    return `a subtask in ${A.name} with its parent; refused in ${Z.name} over REST and MCP, and a move there that keeps the parent refused`
  })
  if (!run.child) return
  await check(PARENT_READ_STEP, async () => {
    const reads = {
      REST: await restOk(w, 'GET', `/tasks/${run.child.key}`),
      MCP: await toolOk(w, 'get_task', { ref: run.child.key }),
    }
    for (const [surface, read] of Object.entries(reads)) {
      const faults = parentReadFaults(read, run.parent.id)
      expect(faults.length === 0, `${surface} read of ${run.child.key}: ${faults.join('; ')}`)
    }
    // has_hidden_parent beside parent_id, as earlier clients sent it, is
    // refused on both surfaces with the rename beside it, which saves nothing
    const stale = {
      parent: run.parent.key,
      title: `${run.tag} refused rename`,
      expected: { parent_id: run.parent.id, has_hidden_parent: false },
    }
    await restRefusal(w, 'PATCH', `/tasks/${run.child.key}`, stale, 400, HIDDEN_PARENT_REFUSED)
    eq(
      await toolRefusal(w, 'update_task', { ref: run.child.key, ...stale }),
      HIDDEN_PARENT_REFUSED,
      'update_task with expected.has_hidden_parent',
    )
    // the parent as both reads name it, sent alone as expected, matches
    const parent = { parent: run.parent.key, expected: { parent_id: run.parent.id } }
    const patched = await restOk(w, 'PATCH', `/tasks/${run.child.key}`, parent)
    eq(patched.parent_id, run.parent.id, "the PATCH answer's parent")
    eq(patched.title, run.child.title, 'the title after the refused renames')
    await toolOk(w, 'update_task', { ref: run.child.key, ...parent })
    return `${run.child.key} names ${run.parent.key} by parent_id alone over REST and MCP, both refuse expected.has_hidden_parent, and both take expected.parent_id alone`
  })
  await check('subtask-rule/other-project', async () => {
    const N = await restOk(w, 'POST', '/projects', { name: `${run.tag} second project` })
    run.projects.N = N
    const N1 = await restOk(w, 'POST', '/projects', { name: `${run.tag} second sub`, parent: N.id })
    run.projects.N1 = N1
    await restRefusal(
      w,
      'POST',
      '/tasks',
      { project: N1.id, title: `${run.tag} refused subtask`, parent: run.parent.key },
      400,
      NOT_SAME_FAMILY,
    )
    eq(
      await toolRefusal(w, 'create_task', {
        project: N1.id,
        title: `${run.tag} refused subtask`,
        parent: run.parent.key,
      }),
      NOT_SAME_FAMILY,
      'create_task',
    )
    await restRefusal(
      w,
      'PATCH',
      `/tasks/${run.child.key}`,
      { project: N1.id },
      400,
      MOVE_OUT_OF_FAMILY,
    )
    eq(
      (await restOk(w, 'GET', `/tasks/${run.child.key}`)).project_id,
      A.id,
      "the subtask's project",
    )
  })
}

/** The Board of the run's project, M, opens on the deployment's answer for
 *  it (convex/tasks.ts board): the Board reaches its ok state and shows the
 *  cards of the two fixture tasks, in Alpha and Zulu, in whatever layout
 *  Nora chose, with Focus on or off (FIXTURE_STATUS). Only reads. It runs
 *  before the run archives M. */
async function boardCheck() {
  const { M } = run.projects
  await check('ui/board', async () => {
    expect(Number.isInteger(M.num), 'the run project has no number')
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
      waitUntil: 'domcontentloaded',
    })
    const ok = app.locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
    await ok.waitFor({ timeout: 60_000 })
    for (const t of [run.t0, run.tz]) {
      const card = app
        .locator('[data-workspace-view] [data-card]')
        .filter({ hasText: t.title })
        .first()
      expect(
        await until(async () => (await card.count()) === 1),
        `the Board does not show ${t.key}`,
      )
    }
    return `opened the Board of ${M.key} on the deployment's answer, with ${run.t0.key} and ${run.tz.key}`
  })
}

/** The step that opens the task window's relation pickers
 *  (relationPickersCheck). */
export const RELATION_STEP = 'ui/relation-pickers'

/** What the Linked tasks picker says (src/panels/RelationPicker.tsx): at
 *  the end of the task's own project, before Search all your projects,
 *  and once the whole list ended without a match. */
export const RELATION_EXPECTED = {
  family: 'No matching tasks in this project.',
  more: 'Search all your projects',
  none: 'No matching tasks.',
}

/** The task window's relation pickers on the deployment's batches
 *  (convex/taskWindow.ts relationCandidates). The window of run.t0 offers
 *  run.tz in Link task by its typed ID, a search with no match says so at
 *  the end of the project and once Search all your projects ended too, a
 *  task of the second project (N1, made here over REST and pushed to
 *  run.created) shows only after Search all your projects, and the window
 *  of run.parent lists run.child in Add subtask as a current subtask,
 *  checked. Escape closes each picker, so nothing is written. Without N1
 *  the continuation is left out, and without run.child the Subtasks part,
 *  as subtaskRuleChecks makes both. It runs before the run archives M. */
async function relationPickersCheck() {
  const w = run.creds.writeToken
  await check(RELATION_STEP, async () => {
    // made inside the step, so a refused POST fails this step alone
    const far = run.projects.N1
      ? await restOk(w, 'POST', '/tasks', {
          project: run.projects.N1.id,
          title: `${run.tag} far link target`,
        })
      : null
    if (far) run.created.push(far)
    const at = (ref) => `${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${ref.toLowerCase()}`
    const openWindow = async (t) => {
      await app.goto(at(t.key), { waitUntil: 'domcontentloaded' })
      const title = app.locator('[role="dialog"] [data-task-title]')
      await title.waitFor({ timeout: 60_000 })
      expect(
        await until(async () => ((await title.textContent()) ?? '').trim() === t.title),
        `the window of ${t.key} does not show its title`,
      )
    }
    const openPicker = async (label, kind) => {
      const press = app.locator(`[role="dialog"] button[aria-label="${label}"]`)
      expect(await until(async () => await press.isEnabled()), `${label} stays disabled`)
      await press.click()
      const picker = app.locator(`[data-relation-picker="${kind}"]`)
      await picker.waitFor({ timeout: 20_000 })
      return picker
    }
    /** Types `text` into `picker`'s search and answers its holds check
     *  (typeSearch). */
    const typeInto = (picker, text) =>
      typeSearch(picker.locator('input'), text, 'a relation picker search')
    const shows = async (picker, text, holds = async () => true) =>
      await until(
        async () => (await holds()) && ((await picker.textContent()) ?? '').includes(text),
        30_000,
      )
    /** Whether `row` shows within 30 s while the search holds. */
    const listed = (row, holds) =>
      until(async () => (await holds()) && (await row.isVisible()), 30_000)
    await openWindow(run.t0)
    const link = await openPicker('Link task', 'link')
    // the other fixture task by its ID, from the deployment's batch
    const byKey = await typeInto(link, run.tz.key)
    expect(
      await listed(link.locator(`[data-picker-row="${run.tz.id}"]`), byKey),
      `Link task does not list ${run.tz.key} for its ID`,
    )
    // a search with no match, at the project's end and at the list's end
    const noMatch = await typeInto(link, `${run.tag} nothing`)
    expect(await shows(link, RELATION_EXPECTED.family, noMatch), 'no end of the project')
    await link.locator('[data-picker-all]').click()
    expect(await shows(link, RELATION_EXPECTED.none), 'no end of the list')
    expect(
      await until(async () => (await link.getAttribute('data-picker-end')) === ''),
      'the list does not end',
    )
    // a task of the second project only after Search all your projects
    if (far) {
      const byTitle = await typeInto(link, far.title)
      expect(await shows(link, RELATION_EXPECTED.more, byTitle), 'no Search all your projects')
      eq(await link.locator(`[data-picker-row="${far.id}"]`).count(), 0, 'a far task too soon')
      await link.locator('[data-picker-all]').click()
      await link.locator(`[data-picker-row="${far.id}"]`).waitFor({ timeout: 30_000 })
    }
    await app.keyboard.press('Escape')
    await link.waitFor({ state: 'detached', timeout: 10_000 })
    // the subtask as a current subtask, checked
    if (run.child) {
      await openWindow(run.parent)
      const sub = await openPicker('Add subtask', 'subtask')
      const childKey = await typeInto(sub, run.child.key)
      const kid = sub.locator(`[data-picker-row="${run.child.id}"][data-picker-current]`)
      expect(
        await listed(kid, childKey),
        `Add subtask does not list ${run.child.key} as a current subtask`,
      )
      eq(await kid.getAttribute('aria-pressed'), 'true', 'the current subtask is not checked')
      await app.keyboard.press('Escape')
      await sub.waitFor({ state: 'detached', timeout: 10_000 })
    }
    return `found ${run.tz.key} by its ID, the ends of an empty search${far ? `, ${far.key} after Search all your projects` : ''}${run.child ? ` and ${run.child.key} as a current subtask` : ''}`
  })
}

/** The step that checks the task label picker and the editor's mention
 *  suggestions (labelMentionPickersCheck). */
export const LABEL_MENTION_STEP = 'ui/label-mention-pickers'

/** What the step's two labels are called after the run tag: the one it
 *  makes over REST for the picker to find, and the one the picker makes.
 *  Neither holds the word "label", which ui/settings-labels searches for
 *  with the run tag and must find its own label alone. */
export const LABEL_MENTION_NAMES = { found: 'Found in picker', made: 'Made in picker' }

/** The task label picker and the @ mention popup on the deployment's reads
 *  (labels.picker and pickers.mentions), in the window of run.t0. The run
 *  makes `<tag> Found in picker` over REST; Add label's search for the run tag
 *  lists it from the deployment's batch, a press puts it on the task, which
 *  GET /tasks/{ref} then lists, and the chip's × takes it off again. Typing
 *  `<tag> Made in picker` waits for Create new label, which shows only once
 *  the deployment's answer says the name is free and the run may create
 *  labels, and Enter makes it and puts it on the task, both checked over
 *  REST, before its chip's × takes it off. In the comment composer "@" and
 *  the Standard agent's name list the agent from the deployment's answer,
 *  which offers only the people with access to the task's project, as the
 *  agent has on Alpha, Enter puts the mention in the draft, and the step then clears the
 *  draft and presses Escape, so nothing posts and nobody is notified. The
 *  step deletes both labels in the app before it returns, also after a
 *  failure, so a later step's search for the run tag lists neither; the
 *  sweep deletes them by the run tag only when that failed too. A backend
 *  before the release that gave pickers.mentions its task fails the mention
 *  part. */
async function labelMentionPickersCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  await check(LABEL_MENTION_STEP, async () => {
    const found = await restOk(w, 'POST', '/labels', {
      name: `${run.tag} ${LABEL_MENTION_NAMES.found}`,
      color: '#2563EB',
    })
    const madeName = `${run.tag} ${LABEL_MENTION_NAMES.made}`
    /** Deletes the step's labels in the app, which alone deletes labels,
     *  and waits until GET /labels lists neither. */
    const dropLabels = async () => {
      const names = [found.name, madeName]
      const mine = async () =>
        (await restRows(w, '/labels', 'labels', { search: run.tag })).filter((l) =>
          names.includes(l.name),
        )
      for (const label of await mine())
        expect(
          await inApp(removeLabelInApp, {
            id: label.id,
            name: label.name,
            color: label.color,
          }),
          `the app could not delete ${label.name}`,
        )
      expect(
        await until(async () => (await mine()).length === 0),
        `GET /labels still lists ${names.join(' or ')}`,
      )
    }
    // a failure of the step itself is the one it reports
    let passed = false
    try {
      const said = await pickBothWays(found, madeName)
      passed = true
      return said
    } finally {
      await dropLabels().catch((error) => {
        if (passed) throw error
      })
    }
  })

  /** The step's checks in the app, on label `found` and the label named
   *  `madeName` it makes, and what it says when they pass. */
  async function pickBothWays(found, madeName) {
    const carried = async () =>
      (await restOk(w, 'GET', `/tasks/${run.t0.key}`)).labels.map((l) => l.id)
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${run.t0.key.toLowerCase()}`, {
      waitUntil: 'domcontentloaded',
    })
    const dialog = app.locator('[role="dialog"]')
    await dialog.locator('[data-task-title]').waitFor({ timeout: 60_000 })
    /** Opens Add label, types `text` into its search and answers the
     *  picker with the search's holds check (typeSearch). */
    const pickerFor = async (text) => {
      const add = dialog.locator('button[aria-label="Add label"]')
      expect(await until(async () => await add.isEnabled()), 'Add label stays disabled')
      await add.click()
      const picker = app.locator('[data-label-picker]')
      await picker.waitFor({ timeout: 20_000 })
      const holds = await typeSearch(
        picker.locator('input[aria-label="Search labels"]'),
        text,
        "Add label's search",
      )
      return { picker, holds }
    }
    /** Whether `target` shows within 30 s while the search holds. */
    const shown = (target, holds) =>
      until(async () => (await holds()) && (await target.isVisible()), 30_000)
    /** Closes the picker and takes `label` off with its chip's ×. */
    const takeOff = async (picker, label) => {
      await app.keyboard.press('Escape')
      await picker.waitFor({ state: 'detached', timeout: 10_000 })
      await dialog.locator(`button[aria-label="Remove label “${label.name}”"]`).click()
      expect(
        await until(async () => !(await carried()).includes(label.id)),
        `GET /tasks/${run.t0.key} still lists ${label.name}`,
      )
    }
    // a label of its own, from the deployment's batch, on and off
    const { picker, holds } = await pickerFor(run.tag)
    const option = picker.locator(`[data-label-option="${found.id}"]`)
    expect(await shown(option, holds), `Add label does not list ${found.name} for the run tag`)
    await option.click()
    expect(
      await until(async () => (await carried()).includes(found.id)),
      `GET /tasks/${run.t0.key} does not list ${found.name}`,
    )
    eq(await option.getAttribute('aria-pressed'), 'true', 'the picked label is not checked')
    await takeOff(picker, found)
    // a new label from the picker, once the deployment says it is free
    const { picker: maker, holds: makerHolds } = await pickerFor(madeName)
    expect(
      await shown(maker.locator('[data-label-create]'), makerHolds),
      `Add label does not offer to create ${madeName}`,
    )
    await maker.locator('input[aria-label="Search labels"]').press('Enter')
    let made = null
    expect(
      await until(async () => {
        made =
          (await restRows(w, '/labels', 'labels', { search: run.tag })).find(
            (l) => l.name === madeName,
          ) ?? null
        return made !== null && (await carried()).includes(made.id)
      }),
      `GET /labels and GET /tasks/${run.t0.key} do not list ${madeName}`,
    )
    await takeOff(maker, made)
    // the Standard agent from the @ mention popup, never posted
    const composer = dialog.locator('[role="textbox"][aria-label="Leave a comment"]')
    await composer.click()
    await app.keyboard.type(`@${std.name}`)
    const row = app.locator(`[data-mention-popup] [data-mention-id="${std.id}"]`)
    await row.waitFor({ timeout: 30_000 })
    for (let n = 0; n < 8 && !(await row.evaluate((el) => el.classList.contains('active'))); n++)
      await app.keyboard.press('ArrowDown')
    await app.keyboard.press('Enter')
    const mention = composer.locator(`[data-type="mention"][data-id="${std.id}"]`)
    expect(
      await until(async () => (await mention.count()) === 1),
      `the composer holds no mention of ${std.name}`,
    )
    await app.keyboard.press('ControlOrMeta+A')
    await app.keyboard.press('Backspace')
    await app.keyboard.press('Escape')
    expect(
      await until(async () => (await mention.count()) === 0),
      'the mention stayed in the composer',
    )
    return `put ${found.name} on ${run.t0.key} from the picker's search and took it off, made ${madeName} from the picker with Enter, and picked ${std.name} from the @ mention popup without posting`
  }
}

/** The step that checks over the socket that the Board, a task's address
 *  and the Roadmap read their tasks from their own reads (ownReadsCheck). */
export const OWN_READS_STEP = 'ui/own-reads'

/** The Roadmap's own read (convex/tasks.ts roadmap), which it subscribes
 *  for its tasks. */
export const ROADMAP_QUERY = 'tasks:roadmap'

/** The planning panel's one-shot read before it read the owner loads,
 *  which no page of the app may ask for now (planning.ts assigneeLoad, kept
 *  for older apps). */
export const ASSIGNEE_LOAD_QUERY = 'planning:assigneeLoad'

/** Whether a frame `text` the page sent on its sync socket subscribes the
 *  query `udfPath`: a ModifyQuerySet with an Add of it. Any other frame,
 *  also one that is no JSON, does not. */
export function addsQuery(text, udfPath) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return false
  }
  return (
    message?.type === 'ModifyQuerySet' &&
    Array.isArray(message.modifications) &&
    message.modifications.some((m) => m?.type === 'Add' && m.udfPath === udfPath)
  )
}

/** The pages read their tasks from their own reads, over the deployment's
 *  socket: a fresh load of the run project's Board by its address, as
 *  ui/board reads it, reaches its ok state, a fresh load of run.t0's
 *  address shows its title, and a fresh load of the run project's Roadmap
 *  by its address reaches its ok state and shows run.t0's row (an
 *  unscheduled To Do task has one), having subscribed its own read
 *  (ROADMAP_QUERY) and never the planning panel's old read
 *  (ASSIGNEE_LOAD_QUERY). It reads only, and leaves the saved view on the
 *  Board for the steps after it. It runs before the run archives M. */
async function ownReadsCheck() {
  const { M } = run.projects
  await check(OWN_READS_STEP, async () => {
    expect(Number.isInteger(M.num), 'the run project has no number')
    // the frames each fresh load sends on its sync socket
    let sent = []
    const record = (ws) => ws.on('framesent', (frame) => sent.push(String(frame.payload)))
    app.on('websocket', record)
    try {
      const fresh = async (url) => {
        sent = []
        await app.goto(url, { waitUntil: 'domcontentloaded' })
      }
      const adds = (query) => sent.filter((f) => addsQuery(f, query)).length
      await fresh(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`)
      await app
        .locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
        .waitFor({ timeout: 60_000 })
      await fresh(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${run.t0.key.toLowerCase()}`)
      const title = app.locator('[role="dialog"] [data-task-title]')
      await title.waitFor({ timeout: 60_000 })
      expect(
        await until(async () => ((await title.textContent()) ?? '').trim() === run.t0.title),
        `the window of ${run.t0.key} does not show its title`,
      )
      // the Roadmap reads its tasks from the server, asking for no task
      await fresh(`${cfg.appOrigin}/app/${ORG_SLUG}/roadmap/p/${M.num}`)
      await app
        .locator('[data-workspace-view] [data-roadmap-root][data-roadmap-state="ok"]')
        .waitFor({ timeout: 60_000 })
      await app
        .locator('[data-roadmap-task-open]')
        .filter({ hasText: run.t0.title })
        .first()
        .waitFor({ timeout: 60_000 })
      expect(adds(ROADMAP_QUERY) > 0, 'the Roadmap did not subscribe its read')
      eq(adds(ASSIGNEE_LOAD_QUERY), 0, "the Roadmap asked for the planning panel's old read")
      const view = (name) =>
        app.locator('[data-view-switch]').getByRole('radio', { name, exact: true })
      await view('Board').click()
      return `opened the Board, ${run.t0.key} and the Roadmap, the Roadmap on its own read`
    } finally {
      app.off('websocket', record)
    }
  })
}

/** The step that creates a task through the Board and changes it in its
 *  window before its create answers (createAnswerCheck). */
export const CREATE_ANSWER_STEP = 'ui/create-answer'

/** The create the Board's New task dialog sends (convex/issues.ts create). */
export const CREATE_MUTATION = 'issues:create'

/** The reads a task window makes of a task the server holds: its own read,
 *  its thread and its Inbox item, which the window of a new task makes only
 *  once the server took its create (src/store/planner.ts tookCreate). */
export const NEW_TASK_READS = ['taskWindow:task', 'snapshot:threadComments', 'inbox:item']

/** The request id of frame `text`, a message the page sent on its sync
 *  socket, when it runs the mutation `udfPath`; else null. */
export function mutationRequest(text, udfPath) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return null
  }
  return message?.type === 'Mutation' && message.udfPath === udfPath
    ? (message.requestId ?? null)
    : null
}

/** The first argument object of mutation frame `text`, or null. */
export function mutationArgs(text) {
  try {
    const message = JSON.parse(text)
    return message?.type === 'Mutation' && Array.isArray(message.args)
      ? (message.args[0] ?? null)
      : null
  } catch {
    return null
  }
}

/** Whether frame `text`, a message the page received on its sync socket,
 *  answers the mutation of request `requestId` (a MutationResponse). */
export function answersMutation(text, requestId) {
  try {
    const message = JSON.parse(text)
    return message?.type === 'MutationResponse' && message.requestId === requestId
  } catch {
    return false
  }
}

/** The task number a create's answer frame `text` names, the number the
 *  server stored the task with (convex/issues.ts create answers the stored
 *  row), or null for a refusal or a frame that names none. */
export function answeredNum(text) {
  try {
    const message = JSON.parse(text)
    const num = message?.type === 'MutationResponse' && message.success ? message.result?.num : null
    return Number.isInteger(num) ? num : null
  } catch {
    return null
  }
}

/** Whether frame `text` the page sent subscribes query `udfPath` with
 *  arguments that name task `uuid`. */
export function addsQueryFor(text, udfPath, uuid) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return false
  }
  return (
    message?.type === 'ModifyQuerySet' &&
    Array.isArray(message.modifications) &&
    message.modifications.some(
      (m) => m?.type === 'Add' && m.udfPath === udfPath && JSON.stringify(m.args).includes(uuid),
    )
  )
}

/** The order rule of a create on the socket, over the frames of one page in
 *  the order they passed, each `{ out, text }` (`out` for a frame the page
 *  sent): the new task's uuid from the create's request, whether a frame
 *  answers it and the number that answer stored the task with (`num`), and
 *  the frames sent before that answer that subscribe a read of the new task
 *  (NEW_TASK_READS), which a correct app never sends. Null when no create
 *  went out. */
export function createOrder(frames) {
  const at = frames.findIndex((f) => f.out && mutationRequest(f.text, CREATE_MUTATION) !== null)
  if (at < 0) return null
  const request = mutationRequest(frames[at].text, CREATE_MUTATION)
  const uuid = String(mutationArgs(frames[at].text)?.id ?? '')
  const answered = frames.findIndex((f, n) => n > at && !f.out && answersMutation(f.text, request))
  const before = frames.slice(0, answered < 0 ? frames.length : answered)
  return {
    uuid,
    answered: answered >= 0,
    num: answered >= 0 ? answeredNum(frames[answered].text) : null,
    early: before
      .filter((f) => f.out && NEW_TASK_READS.some((query) => addsQueryFor(f.text, query, uuid)))
      .map((f) => f.text),
  }
}

/** Creates a task through the Board, over the deployment's socket, in a
 *  sub-project of its own under the run project, so no later step meets
 *  an active task it did not make, with one task over REST so its Board
 *  shows its columns: from a fresh load of that sub-project's Board it
 *  presses New task in To Do, types the run's tagged title, presses
 *  Create, and once the window shows it renames the task in the window at
 *  once. On the frames of that load it checks that no read of the new task
 *  (NEW_TASK_READS) was subscribed before the create's answer arrived
 *  (createOrder). It knows the task by the uuid its create sent and its key
 *  by the number that answer stored, since another create in the
 *  organization meanwhile can move the key the window showed first. It then
 *  checks that the window and the card show that key, that the window
 *  shows the new title and, over REST by the uuid, that the task holds the
 *  title under that key. The run's sweep removes the task and the
 *  sub-project by their tag. It runs before the run archives M. */
async function createAnswerCheck() {
  const w = run.creds.writeToken
  const { M } = run.projects
  await check(CREATE_ANSWER_STEP, async () => {
    const sub = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Create answer`,
      parent: M.id,
    })
    expect(Number.isInteger(sub.num), 'the sub-project has no number')
    // one task over REST, so its Board shows its columns, whose + it presses
    run.created.push(
      await restOk(w, 'POST', '/tasks', {
        project: sub.id,
        title: `${run.tag} create answer column`,
        status: 'todo',
      }),
    )
    // the frames the fresh load passes on its sync socket, in order
    let frames = []
    const record = (ws) => {
      ws.on('framesent', (frame) => frames.push({ out: true, text: String(frame.payload) }))
      ws.on('framereceived', (frame) => frames.push({ out: false, text: String(frame.payload) }))
    }
    app.on('websocket', record)
    try {
      frames = []
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${sub.num}`, {
        waitUntil: 'domcontentloaded',
      })
      await app
        .locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
        .waitFor({ timeout: 60_000 })
      await app.getByRole('button', { name: 'New task in To Do', exact: true }).first().click()
      const field = app.locator('input[aria-label="Title"]')
      await field.waitFor({ timeout: 30_000 })
      const title = `${run.tag} create answer`
      await field.fill(title)
      await app.getByRole('button', { name: 'Create', exact: true }).click()
      const shown = app.locator('[role="dialog"] [data-task-title]')
      await shown.waitFor({ timeout: 30_000 })
      expect(
        await until(async () => ((await shown.textContent()) ?? '').trim() === title),
        'the window does not show the new task',
      )
      // renamed in the window at once, before or after the create answered
      const renamed = `${run.tag} create answer renamed`
      await shown.click()
      const editor = app.locator('[role="dialog"] textarea[aria-label="Task title"]')
      await editor.fill(renamed)
      await editor.press('Enter')
      const order = await (async () => {
        let found = null
        await until(async () => {
          found = createOrder(frames)
          return !!found?.answered
        })
        return found
      })()
      expect(order, 'no create went out on the socket')
      expect(order.answered, "the create's answer did not arrive")
      eq(order.early.length, 0, 'a read of the new task went out before its create answered')
      expect(order.num !== null, "the create's answer names no number")
      // the key the server stored it under, which the window and the card
      // show once the create answered
      const key = `QN-${order.num}`
      const windowKey = app.locator('[role="dialog"] [data-issue-key]').first()
      expect(
        await until(async () => ((await windowKey.textContent()) ?? '').trim() === key),
        `the window does not name ${key}`,
      )
      await app
        .locator(`[data-workspace-view] [data-card="${key}"]`)
        .first()
        .waitFor({ timeout: 30_000 })
      expect(
        await until(async () => ((await shown.textContent()) ?? '').trim() === renamed),
        'the window does not show the new title',
      )
      expect(
        await until(async () => {
          const task = await restOk(w, 'GET', `/tasks/${order.uuid}`)
          return task.title === renamed && task.key === key
        }),
        `${key} does not hold the new title`,
      )
      return `created ${key} through the Board in ${sub.name} and renamed it in its window at once, with no read of it before its create answered`
    } finally {
      app.off('websocket', record)
    }
  })
}

/** The step that uploads a file through a task window
 *  (attachmentUploadCheck). */
export const UPLOAD_STEP = 'ui/attachment-upload'

/** A file sent through the task window of run.t0, as a person attaches one
 *  (src/panels/IssueDetail.tsx). Its upload goes on a ticket, so the POST
 *  must go to /attachment-uploads/ on the API origin and answer 200, the
 *  window must list the file, and its download must match the bytes. It
 *  deletes the file again over REST. The app on the deployment must send
 *  the file's size (files.uploadUrl), and the hosted receiver must answer
 *  the app's origin, which every upload of the app depends on. It runs
 *  before the run archives M. */
async function attachmentUploadCheck() {
  const w = run.creds.writeToken
  await check(UPLOAD_STEP, async () => {
    const task = run.t0
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${task.key.toLowerCase()}`, {
      waitUntil: 'domcontentloaded',
    })
    await app.locator('[role="dialog"] [data-task-title]').waitFor({ timeout: 60_000 })
    const bytes = randomBytes(2048)
    const type = 'application/octet-stream'
    const name = `${run.tag} window upload.bin`
    const posted = app.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname.startsWith('/attachment-uploads/'),
      { timeout: 60_000 },
    )
    await app
      .locator('[role="dialog"] input[type="file"][multiple]')
      .setInputFiles({ name, mimeType: type, buffer: bytes })
    const res = await posted
    expect(onApi(res.url()), 'the upload went to another origin than the API')
    eq(res.status(), 200, 'the upload POST')
    await app
      .locator(`[role="dialog"] [data-attachment-open="${name}"]`)
      .waitFor({ timeout: 60_000 })
    const att = (await taskFiles(w, task)).find((a) => a.name === name)
    expect(att, 'the task lacks the file')
    try {
      await sameBytes(att, bytes, type)
    } finally {
      eq(
        (await restOk(w, 'DELETE', `/tasks/${task.key}/attachments/${att.id}`)).deleted,
        true,
        'deleted',
      )
    }
    return `the POST went to /attachment-uploads/ and answered 200, and ${bytes.length} bytes downloaded the same`
  })
}

/** The step that loads a description's images as they come near view
 *  (descriptionImagesCheck). */
export const DESCRIPTION_IMAGES_STEP = 'ui/description-images'

/** What the text between the step's images says: about 600 characters, so
 *  each image stands a few hundred pixels of text below the one before at
 *  phone size, and the last lies more than two screens below the first. */
export const IMAGE_SPACER =
  'The bench rig ran the full thermal cycle overnight. Each probe logged its reading every ten seconds, and the enclosure held its seal through all twelve cycles. The fan curve kept the regulator under its limit, and the logs show no brown-out on any rail. The next run adds the humidity chamber and the second firmware build, so the results can be compared side by side before the review. Keep the cables routed behind the rack, as the photos show, and label each probe before the next run starts. Note any reading that drifts from nominal in the log, with the time and the rail it was on.'

/** The most description and comment images the app downloads at once
 *  (src/lib/inlineImages.ts INLINE_IMAGES.downloads). */
export const IMAGE_DOWNLOADS = 4

/** How long ui/description-images holds each of its files' gateway answers,
 *  so the app's downloads overlap and its cap shows. */
export const IMAGE_ANSWER_DELAY_MS = 1500

/** Counts the downloads in flight of the files `ids` names, from the
 *  browser's request events: `start` and `end` take a request's file id
 *  (null for any other request), and `most` answers the most at once. */
export function imageDownloads(ids) {
  const wanted = new Set(ids)
  const open = new Set()
  let most = 0
  return {
    start(id) {
      if (!wanted.has(id)) return
      open.add(id)
      most = Math.max(most, open.size)
    },
    end(id) {
      open.delete(id)
    },
    most: () => most,
  }
}

/** A task's description images load as they come near view, from the
 *  deployment's gateway through fetch, at most IMAGE_DOWNLOADS at once. Over
 *  REST it makes a task in A with six small PNG attachments and a
 *  description that shows them one a paragraph with IMAGE_SPACER between
 *  (a description save shows the task's own files,
 *  model/descriptionImages.ts settleDescriptionImages). Each gateway answer
 *  for those files waits IMAGE_ANSWER_DELAY_MS, so downloads overlap. In
 *  the app at 390 by 844 it opens the task and its Details. The first image
 *  must show (naturalWidth above 0) from bytes, a blob: src, which only a
 *  fetch the gateway answers with the app's origin gives, while the last
 *  has asked the gateway for nothing yet. As the window scrolls to each in
 *  turn all six must show from blob: srcs. An image scrolled far away shows
 *  its placeholder again, so each is checked in its place. Then it opens
 *  the task afresh at 1440 by 8000, where the description's box (32vh, its
 *  cap on a wide window) is tall enough that all six are near at once, and
 *  the most downloads in flight must be IMAGE_DOWNLOADS, reached and not
 *  passed. A phone's box is at most 400 pixels tall, which holds two. It deletes the task over REST. */
async function descriptionImagesCheck() {
  const w = run.creds.writeToken
  const { A } = run.projects
  await check(DESCRIPTION_IMAGES_STEP, async () => {
    const task = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} description images`,
      status: 'progress',
    })
    run.created.push(task)
    const ids = []
    for (let n = 0; n < 6; n++) {
      const bytes = pngOf(320, 240, 0.05, n + 1)
      const start = await restOk(w, 'POST', `/tasks/${task.key}/attachments`, {
        name: `${run.tag} photo ${n + 1}.png`,
        content_type: 'image/png',
        size: bytes.length,
      })
      const storage_id = await putBytes(start.upload_url, bytes, 'image/png')
      const att = await restOk(w, 'POST', `/tasks/${task.key}/attachments/${start.ticket}`, {
        storage_id,
      })
      ids.push(att.id)
    }
    await restOk(w, 'PATCH', `/tasks/${task.key}`, {
      description: ids
        .map((id, n) => `${IMAGE_SPACER}\n\n![Photo ${n + 1}](att:${id})`)
        .join('\n\n'),
    })
    // the gateway's downloads of these files, and the most at once
    const asked = new Set()
    let downloads = imageDownloads(ids)
    const fileOf = (request) => {
      const { pathname } = new URL(request.url())
      return pathname.startsWith('/files/') ? pathname.slice('/files/'.length) : null
    }
    const started = (request) => {
      const id = fileOf(request)
      if (id && ids.includes(id)) asked.add(id)
      downloads.start(id)
    }
    const ended = (request) => downloads.end(fileOf(request))
    // each answer waits, so the downloads the app keeps in flight overlap
    const hold = async (route) => {
      if (ids.includes(fileOf(route.request()))) await sleep(IMAGE_ANSWER_DELAY_MS)
      await route.continue()
    }
    await app.route('**/files/**', hold)
    app.on('request', started)
    app.on('requestfinished', ended)
    app.on('requestfailed', ended)
    const open = async (phone) => {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${task.key.toLowerCase()}`, {
        waitUntil: 'domcontentloaded',
      })
      // a phone's task window opens on Activity; its description is under
      // Details
      await app.locator('[role="dialog"] [data-task-title]').first().waitFor({ timeout: 60_000 })
      if (!phone) return
      const details = app.locator('[role="dialog"]').getByText('Details', { exact: true })
      if (await details.count()) await details.first().click()
    }
    const image = (id) => app.locator(`[role="dialog"] [data-att="${id}"]:visible img`)
    const shows = (id) =>
      image(id).evaluate((img) => img.naturalWidth > 0 && img.src.startsWith('blob:'))
    await app.setViewportSize({ width: 390, height: 844 })
    try {
      await open(true)
      await image(ids[0]).waitFor({ timeout: 60_000 })
      expect(
        await until(() => shows(ids[0])),
        'the first image does not show from bytes the app fetched',
      )
      const last = ids[ids.length - 1]
      expect(!asked.has(last), 'the last image was asked for before it came near view')
      // each image shows once it comes near; one scrolled far away shows
      // its placeholder again, so each is checked in its place
      for (const id of ids) {
        await app.locator(`[role="dialog"] [data-att="${id}"]:visible`).scrollIntoViewIfNeeded()
        await image(id).waitFor({ timeout: 60_000 })
        expect(await until(() => shows(id)), `image ${ids.indexOf(id) + 1} does not show`)
      }
      eq(asked.size, 6, 'images downloaded')
      // all six near at once in a fresh page, which holds no bytes yet
      downloads = imageDownloads(ids)
      await app.setViewportSize({ width: 1440, height: 8000 })
      await open(false)
      for (const id of ids) {
        await image(id).waitFor({ timeout: 60_000 })
        expect(await until(() => shows(id)), `image ${ids.indexOf(id) + 1} does not show at once`)
      }
      eq(downloads.most(), IMAGE_DOWNLOADS, 'description image downloads at once, the cap')
      eq((await restOk(w, 'DELETE', `/tasks/${task.key}`)).deleted, true, 'deleted')
      return `the first image showed from a blob: URL before the last was asked for, each of the six in its place, and with all six near at once ${downloads.most()} downloads ran at once`
    } finally {
      app.off('request', started)
      app.off('requestfinished', ended)
      app.off('requestfailed', ended)
      await app.unroute('**/files/**', hold)
      await app.setViewportSize(VIEWPORT)
    }
  })
}

/** The step that reads the closed dropdowns at phone size
 *  (phoneSelectsCheck). */
export const PHONE_SELECTS_STEP = 'ui/phone-selects'

/** The pages whose closed dropdowns the step reads, as paths under the
 *  organization's address, for the run project numbered `num`. `press`
 *  names a control the step presses first, where the page has it. An
 *  Overview holds no native dropdown, so none is among them. */
export const phoneSelectPages = (num) => [
  { name: 'the Board', path: `board/p/${num}` },
  { name: 'the Roadmap', path: `roadmap/p/${num}`, press: 'Task schedule' },
  { name: 'Settings › Users', path: 'settings/org-users' },
  { name: 'Settings › General', path: 'settings/org-general' },
]

/** What is wrong with the closed dropdowns `rows` the step read on the page
 *  `name`, as lines, none when each shows its chosen text. A row holds the
 *  dropdown's `label`, the chosen option's `text`, the `shown` text of the
 *  label the app draws where the browser lets a page style a dropdown (null
 *  where the browser draws the field itself) and whether the closed field
 *  `paints` its text. A dropdown whose chosen option has no text is passed
 *  over. A page without a dropdown is a problem, since the step would
 *  otherwise pass on a page that did not load. */
export function selectProblems(name, rows) {
  if (rows.length === 0) return [`${name} shows no dropdown`]
  const out = []
  for (const row of rows) {
    if (row.text.trim() === '') continue
    const what = `${name}'s dropdown ${row.label || '(unnamed)'}`
    if (row.shown !== null && row.shown.trim() !== row.text.trim())
      out.push(`${what} shows "${row.shown.trim()}" for "${row.text.trim()}"`)
    else if (!row.paints) out.push(`${what} shows no text for "${row.text.trim()}"`)
  }
  return out
}

/** A phone shows what each closed dropdown holds. Playwright's WebKit once
 *  drew the app's dropdowns as empty fields at phone width, where the app
 *  put its own label inside a dropdown the browser drew itself
 *  (src/components/ui/native-select.tsx), and no other check looked at a
 *  closed dropdown. At 390 by 844 the step opens each page of
 *  phoneSelectPages for the run project M and reads every dropdown in view:
 *  the chosen option's text, the app's label where it has one, and whether
 *  the closed field paints text, by taking the field's picture as it is and
 *  again with its text made transparent, which must differ. It runs in
 *  every browser the check drives. */
async function phoneSelectsCheck() {
  const { M } = run.projects
  await check(PHONE_SELECTS_STEP, async () => {
    const problems = []
    let read = 0
    await app.setViewportSize({ width: 390, height: 844 })
    try {
      for (const { name, path, press } of phoneSelectPages(M.num)) {
        await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/${path}`, {
          waitUntil: 'domcontentloaded',
        })
        const selects = app.locator('select[data-slot="native-select"]:visible')
        if (press) {
          const control = app
            .getByRole('radio', { name: press, exact: true })
            .or(app.getByRole('button', { name: press, exact: true }))
            .first()
          if (await until(async () => (await control.count()) > 0, 30_000)) await control.click()
        }
        // the dropdowns come with the page's answers, a moment after the page
        await until(async () => (await selects.count()) > 0, 30_000)
        await sleep(1_000)
        const rows = []
        for (const select of await selects.all()) {
          const row = await select.evaluate((s) => ({
            label: s.getAttribute('aria-label') ?? s.labels?.[0]?.textContent?.trim() ?? '',
            text: s.selectedOptions[0]?.textContent ?? '',
            shown:
              s.querySelector(':scope > button[data-select-label] [data-select-value]')
                ?.textContent ?? null,
          }))
          await select.scrollIntoViewIfNeeded()
          const before = await select.screenshot()
          // through the style objects, which a content security policy allows
          await select.evaluate((s) => {
            for (const el of [s, ...s.querySelectorAll('*')]) {
              el.style.setProperty('color', 'transparent', 'important')
              el.style.setProperty('-webkit-text-fill-color', 'transparent', 'important')
            }
          })
          await sleep(150)
          const after = await select.screenshot()
          await select.evaluate((s) => {
            for (const el of [s, ...s.querySelectorAll('*')]) {
              el.style.removeProperty('color')
              el.style.removeProperty('-webkit-text-fill-color')
            }
          })
          rows.push({ ...row, paints: !before.equals(after) })
        }
        read += rows.length
        const found = selectProblems(name, rows)
        // at phone size, since the step's own picture comes after the
        // viewport went back
        if (found.length > 0)
          await shot(part().page, `${failedShot(PHONE_SELECTS_STEP)}-${path.replaceAll('/', '-')}`)
        problems.push(...found)
      }
      expect(problems.length === 0, problems.join('; '))
      return `${read} closed dropdowns on ${phoneSelectPages(M.num).length} pages show their chosen text at phone size`
    } finally {
      await app.setViewportSize(VIEWPORT)
    }
  })
}

/** The step that opens Team sync on the deployment's agenda
 *  (teamSyncCheck). */
export const TEAM_SYNC_STEP = 'ui/team-sync'

/** The query Team sync subscribes for its meeting (convex/teamSync.ts
 *  agenda), which reads no task window. */
export const AGENDA_QUERY = 'teamSync:agenda'

/** Team sync reads its meeting from the deployment: a task of the Standard
 *  agent's, In Progress in Alpha, made over REST, shows on the agent's
 *  line of a fresh load of Team sync for the run project M by its address,
 *  on ui/task-link's fresh-load approach. The load's frames must add
 *  AGENDA_QUERY at least once, as a reconnect or a new day or week grid
 *  during the load adds it again on a correct app, and the page must reach
 *  its ok state (data-sync-state). It
 *  writes nothing in the app: the address saves no scope and opening a step
 *  stamps no one.
 *  The cleanup, which deletes M, removes the task. It runs before the run
 *  archives M. */
async function teamSyncCheck() {
  const w = run.creds.writeToken
  const { M, A } = run.projects
  const std = run.agents.std
  await check(TEAM_SYNC_STEP, async () => {
    expect(Number.isInteger(M.num), 'the run project has no number')
    const t = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} team sync`,
      status: 'progress',
      assignee_id: std.id,
    })
    run.created.push(t)
    eq(t.assignee_id, std.id, "the task's assignee")
    const sent = []
    const record = (ws) => ws.on('framesent', (frame) => sent.push(String(frame.payload)))
    app.on('websocket', record)
    try {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/sync/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
      const page = app.locator('[data-workspace-view] [data-sync-page][data-sync-state="ok"]')
      await page.waitFor({ timeout: 60_000 })
      const adds = (query) => sent.filter((f) => addsQuery(f, query)).length
      expect(adds(AGENDA_QUERY) >= 1, 'the load did not subscribe the agenda')
      await openSyncParticipant(app, std.id)
      await page.locator(`[data-sync-card="${t.key}"]`).waitFor({ timeout: 60_000 })
      return `opened ${M.key}'s meeting on the agenda, with ${t.key} on its agent's line`
    } finally {
      app.off('websocket', record)
    }
  })
}

/** The step that drives a task's owner lists and Team sync's Mention
 *  window on the deployment's people pickers (ownerPickersCheck). */
export const OWNER_PICKERS_STEP = 'ui/owner-pickers'

/** The fixture person the step hands a sub-project's lead to and back. */
export const OWNER_PICKERS_PERSON = 'Leo Martins'

/** What the step's sub-project and task are called after the run tag. */
export const OWNER_PICKERS_NAMES = { project: 'Owners', task: 'owner pickers' }

/** The line the Mention window shows when Send finds that the chosen person
 *  can no longer be mentioned. */
export const MENTION_GONE = 'can no longer be mentioned on this task'

/** The read of the Mention window's people (convex/pickers.ts
 *  syncRecipients), whose answer for a search the step waits for. */
export const MENTION_PEOPLE_QUERY = 'pickers:syncRecipients'

/** A task's owner lists and Team sync's Mention window read their people
 *  from the deployment (pickers.taskOwners, syncRecipients and canOwn). Over
 *  REST as Nora the step makes `<tag> Owners` under the run project M with
 *  Leo Martins as its lead, grants the Standard agent User on it, and makes
 *  `<tag> owner pickers` there, In Progress and unassigned. In the task's
 *  window, Assignee searches the agent's name and picks the agent from the
 *  deployment's batch, Reviewer searches Nora's and picks her, then No
 *  reviewer clears it, each checked with GET /tasks/{ref}. In Team sync for
 *  M by its address, the task's card on the agent's line opens its owner
 *  list, which finds and picks Nora, also checked over REST. On the card,
 *  now on Nora's line, the Mention window searches "Leo", waits for the
 *  deployment's answer to that search (MENTION_PEOPLE_QUERY), which must
 *  list only people named Leo, picks him from it and takes a note. The
 *  sub-project's lead then goes back to Nora over REST, the User grant a
 *  handover leaves the outgoing lead is removed, and GET
 *  /projects/{ref}/users must stop listing Leo, so he can no longer see the
 *  task. Send must then show that Leo can no longer be mentioned, keep the
 *  note and post nothing (GET /tasks/{ref}/comments unchanged), and Cancel
 *  closes the window. It assigns only the run's own agent and Nora, who does
 *  the picking, and posts no comment. It notifies only the run's own
 *  Standard agent, which follows the task once it is assigned and gets the
 *  task's later changes, such as its handover to Nora, in its Inbox. No
 *  fixture person is notified, since a lead change and a removed grant send
 *  no Inbox message. The cleanup, which deletes M, removes the sub-project
 *  and the task. It needs a backend from v0.1.147 on, which answers the
 *  pickers and people.byIds. */
async function ownerPickersCheck() {
  const w = run.creds.writeToken
  const { M } = run.projects
  const std = run.agents.std
  const nora = run.nora
  await check(OWNER_PICKERS_STEP, async () => {
    const leo = (await restRows(w, '/users', 'users', { search: OWNER_PICKERS_PERSON })).find(
      (u) => u.name === OWNER_PICKERS_PERSON,
    )
    expect(leo, `the organization has no ${OWNER_PICKERS_PERSON}`)
    const sub = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} ${OWNER_PICKERS_NAMES.project}`,
      parent: M.id,
      lead_id: leo.id,
    })
    eq(sub.lead_id, leo.id, "the sub-project's lead")
    await restOk(w, 'PUT', `/projects/${sub.id}/access/users/${std.id}`, { level: 'user' })
    const t = await restOk(w, 'POST', '/tasks', {
      project: sub.id,
      title: `${run.tag} ${OWNER_PICKERS_NAMES.task}`,
      status: 'progress',
    })
    run.created.push(t)
    const task = async () => restOk(w, 'GET', `/tasks/${t.key}`)
    /** Opens list `list`'s trigger `trigger`, searches `text` and picks
     *  `id` from the deployment's batch. */
    const pick = async (trigger, text, id) => {
      await trigger.click()
      const list = app.locator('[data-owner-list]')
      await list.waitFor({ timeout: 20_000 })
      const holds = await typeSearch(
        list.locator('[data-owner-search]'),
        text,
        "an owner list's search",
      )
      const row = list.locator(`[data-owner-choice="${id}"]`)
      expect(
        await until(async () => (await holds()) && (await row.isVisible()), 30_000),
        `a search of the owner list for ${text} does not list its choice`,
      )
      await row.click()
      await list.waitFor({ state: 'detached', timeout: 10_000 })
    }
    // the task window's Assignee and Reviewer
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${t.key.toLowerCase()}`, {
      waitUntil: 'domcontentloaded',
    })
    const dialog = app.locator('[role="dialog"]')
    await dialog.locator('[data-task-title]').waitFor({ timeout: 60_000 })
    // the fields' names hold their holder too, so they are found by field,
    // among the field selects, as an owner portrait carries data-owner-field
    const field = (label) =>
      dialog.locator(`[data-fieldselect][data-owner-field="${label.toLowerCase()}"]`)
    await pick(field('Assignee'), std.name, std.id)
    expect(
      await until(async () => (await task()).assignee_id === std.id),
      `GET /tasks/${t.key} does not name ${std.name} as the assignee`,
    )
    await pick(field('Reviewer'), nora.name.split(' ')[0], nora.id)
    expect(
      await until(async () => (await task()).reviewer_id === nora.id),
      `GET /tasks/${t.key} does not name ${nora.name} as the reviewer`,
    )
    await field('Reviewer').click()
    const clear = app.locator('[data-owner-list] [cmdk-item]', { hasText: 'No reviewer' })
    await clear.first().click()
    expect(
      await until(async () => !(await task()).reviewer_id),
      `GET /tasks/${t.key} still names a reviewer`,
    )
    // Team sync's card owner
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/sync/p/${M.num}`, {
      waitUntil: 'domcontentloaded',
    })
    const page = app.locator('[data-workspace-view] [data-sync-page][data-sync-state="ok"]')
    await page.waitFor({ timeout: 60_000 })
    await openSyncParticipant(app, std.id)
    const card = page.locator(`[data-sync-card="${t.key}"]`)
    await card.waitFor({ timeout: 60_000 })
    await pick(card.locator('[data-assignee-edit]'), nora.name.split(' ')[0], nora.id)
    expect(
      await until(async () => (await task()).assignee_id === nora.id),
      `GET /tasks/${t.key} does not name ${nora.name} as the assignee`,
    )
    // the Mention window on the card, now on Nora's line
    await openSyncParticipant(app, nora.id)
    await card.waitFor({ timeout: 60_000 })
    // the task's newest 50 comments, which hold all of its few
    const comments = async () => (await restOk(w, 'GET', `/tasks/${t.key}/comments`)).length
    const before = await comments()
    await card.locator(`[data-sync-mention="${t.key}"]`).click()
    const mention = app.locator(`[data-sync-mention-window="${t.key}"]`)
    await mention.waitFor({ timeout: 20_000 })
    // the window lists its first people until the search rests, and they
    // can be Leo alone, so the rows alone cannot tell the answer. Leo is
    // pressed once the window shows the server's answer for his name, where
    // his row shows the choice at once. A choice stays on whatever a later
    // read lists, so this is also where a failed search fails the step.
    await searchAnswered(
      mention.locator('[data-sync-mention-search]'),
      'Leo',
      mention.locator('[data-sync-mention-person]'),
      "the Mention window's search",
      {
        query: MENTION_PEOPLE_QUERY,
        // the list's Loading and held lines
        busy: mention.locator('[data-sync-mention-list] [role="status"]'),
      },
    )
    const person = mention.locator(`[data-sync-mention-person="${leo.id}"]`)
    await pressFor(
      person,
      async () => (await person.getAttribute('aria-pressed')) === 'true',
      'Leo is not chosen',
    )
    const note = `${run.tag} never sent`
    await mention.locator('textarea[aria-label="Note"]').fill(note)
    // Leo loses sight of the task before Send. The lead goes back to Nora,
    // and then the User grant a handover leaves the outgoing lead goes
    await restOk(w, 'PATCH', `/projects/${sub.id}`, { lead_id: nora.id })
    await restOk(w, 'DELETE', `/projects/${sub.id}/access/users/${leo.id}`)
    // the people who can read the sub-project, read a page at a time
    const reaches = async () =>
      (await restRows(w, `/projects/${sub.id}/users`, 'users')).some((u) => u.id === leo.id)
    expect(
      await until(async () => !(await reaches())),
      `GET /projects/${sub.key}/users still lists ${leo.name}`,
    )
    await mention.locator('[data-sync-mention-send]').click()
    const line = mention.locator('[data-sync-mention-line]')
    await line.waitFor({ timeout: 30_000 })
    expect(
      (await line.textContent())?.includes(MENTION_GONE),
      `Send said "${await line.textContent()}"`,
    )
    eq(
      await mention.locator('textarea[aria-label="Note"]').inputValue(),
      note,
      'the note after a refused Send',
    )
    eq(await comments(), before, `comments on ${t.key} after the refused Send`)
    await mention.getByRole('button', { name: 'Cancel', exact: true }).click()
    await mention.waitFor({ state: 'detached', timeout: 10_000 })
    return `picked ${std.name}, ${nora.name} and No reviewer in ${t.key}'s window and ${nora.name} on its Team sync card from the deployment's lists, and Send posted nothing once ${leo.name} lost sight of the task`
  })
}

/** The step that holds the Inbox badge to the deployment's unread summary
 *  and reads a mentioned task on opening it (inboxBadgeCheck). */
export const INBOX_BADGE_STEP = 'ui/inbox-badge'

/** The Inbox badge counts from the deployment's unread summary
 *  (inbox.summary), and opening a task reads its inbox item (inbox.item)
 *  and marks it read with messages.readItem. As Nora it first opens t0 at
 *  its address, so whatever of t0 was unread is read. On the project's
 *  Board it waits for the summary's current answer, whose chip, state and
 *  tab name must be what inboxBadge gives for it. The Standard agent then
 *  mentions Nora in a comment on t0 over REST, after which the summary must
 *  count one more, or stay more than 99, with the chip agreeing. A fresh
 *  load of t0's address must draw the New divider right above the agent's
 *  comment, and once the window read the item, the item must read 0 unread
 *  and the summary its count from before. Last, Remove notification in the
 *  Inbox row's menu removes t0's item, so Nora's Inbox is as the run found
 *  it. The cleanup, which deletes M, removes the comment with t0. It runs
 *  before the run archives M, which holds t0. */
async function inboxBadgeCheck() {
  const s = run.creds.stdKey
  const { t0, nora } = run
  const { M } = run.projects
  await check(INBOX_BADGE_STEP, async () => {
    const taskAddress = `${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${t0.key.toLowerCase()}`
    /** The store's unread summary, once it holds a current answer. */
    const summary = async () => {
      const now = await evaluate(app, () => window.PLANNER?.inboxSummary ?? null)
      return now?.state === 'ok' && now.current ? now : null
    }
    /** The store's inbox item of t0, once it holds a current answer. */
    const item = async () => {
      const now = await evaluate(app, () => window.PLANNER?.inboxItem ?? null)
      return now?.task === t0.id && now.state === 'ok' && now.current ? now : null
    }
    /** What the top bar's Inbox tab shows now. */
    const shown = () =>
      evaluate(app, () => {
        const tab = document.querySelector('[data-view-switch] [aria-label^="Inbox"]')
        const chip = tab?.querySelector('[data-inbox-badge]')
        return {
          name: tab?.getAttribute('aria-label') ?? null,
          chip: chip ? chip.textContent : null,
          state: chip?.getAttribute('data-inbox-badge-state') ?? null,
        }
      })
    /** Waits until the top bar shows what inboxBadge gives for `answer`. */
    const shows = async (answer, what) => {
      const want = inboxBadge(answer)
      const agrees = async () => {
        const got = await shown()
        return got.name === want.tabName && got.chip === want.chip && got.state === want.state
      }
      expect(
        await until(agrees, 30_000),
        `the badge does not show ${what}: ${JSON.stringify(await shown())}`,
      )
    }
    /** Whether `after` counts one more than `before`, or both more than 99. */
    const oneMore = (before, after) =>
      before.answer.unread_more
        ? after.answer.unread_more
        : after.answer.unread_count === before.answer.unread_count + 1 ||
          (before.answer.unread_count === 99 && after.answer.unread_more)
    // whatever of t0 was unread is read once its window opens
    await app.goto(taskAddress, { waitUntil: 'domcontentloaded' })
    expect(await until(async () => (await item()) !== null, 60_000), "t0's item did not answer")
    expect(
      await until(async () => ((await item())?.item?.unread_count ?? 0) === 0, 60_000),
      'opening t0 did not read its item',
    )
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
      waitUntil: 'domcontentloaded',
    })
    expect(await until(async () => (await summary()) !== null, 60_000), 'no summary answered')
    const before = await summary()
    await shows(before, 'the summary before the mention')
    const comment = await restOk(s, 'POST', `/tasks/${t0.key}/comments`, {
      body: `${run.tag} inbox badge for @[${nora.name}](user:${nora.id})`,
    })
    let after = null
    expect(
      await until(async () => {
        after = await summary()
        return after !== null && oneMore(before, after)
      }, 60_000),
      `the summary did not count the mention: ${JSON.stringify(after?.answer ?? null)}`,
    )
    await shows(after, 'the count with the mention')
    // a fresh load of t0 draws the New divider right above the comment
    await app.goto(taskAddress, { waitUntil: 'domcontentloaded' })
    const above = () =>
      evaluate(
        app,
        (id) => {
          const mark = document.querySelector('[data-spine] > [data-unread-divider="mark"]')
          return mark?.nextElementSibling?.getAttribute('data-comment') === id
        },
        comment.id,
      )
    expect(await until(above, 60_000), "the New divider is not above the agent's comment")
    expect(
      await until(async () => (await item())?.item?.unread_count === 0, 60_000),
      "the window did not read t0's item",
    )
    let back = null
    expect(
      await until(async () => {
        back = await summary()
        if (back === null || back.answer.unread_more !== before.answer.unread_more) return false
        return before.answer.unread_more || back.answer.unread_count === before.answer.unread_count
      }, 60_000),
      `the summary did not drop back: ${JSON.stringify(back?.answer ?? null)}`,
    )
    await removeInboxRow(app, t0)
    return `the badge counted ${before.answer.unread_count} and then ${after.answer.unread_count} from the summary, the New divider stood above the mention, and opening ${t0.key} read it`
  })
}

/** The step that holds an open task window's reads to a hidden page
 *  (hiddenTaskWindowCheck). */
export const HIDDEN_TASK_WINDOW_STEP = 'ui/hidden-task-window'

/** The task window's reads the step watches leave a hidden page and come
 *  back on show: its thread, its inbox item and its own read of the task. */
export const HIDDEN_WINDOW_READS = ['snapshot:threadComments', 'inbox:item', 'taskWindow:task']

/** The queries that frames `frames` a page sent on its sync sockets add
 *  and remove, in order, each `{ change, query }`. A frame is `{ socket,
 *  text }`, `socket` a number for each connection. A Remove carries only
 *  its queryId, so it is named by the Add of that id on the same socket,
 *  and is null when the frames hold none. Any other frame, also one that
 *  is no JSON, changes nothing. */
export function querySetChanges(frames) {
  const names = new Map()
  const changes = []
  for (const { socket, text } of frames) {
    let message
    try {
      message = JSON.parse(text)
    } catch {
      continue
    }
    if (message?.type !== 'ModifyQuerySet' || !Array.isArray(message.modifications)) continue
    for (const m of message.modifications) {
      const id = `${socket}:${m?.queryId}`
      if (m?.type === 'Add') {
        names.set(id, m.udfPath)
        changes.push({ change: 'add', query: m.udfPath })
      } else if (m?.type === 'Remove')
        changes.push({ change: 'remove', query: names.get(id) ?? null })
    }
  }
  return changes
}

/** An open task window stops its reads while its page is hidden and reads
 *  again on return. As Nora it opens t0 at its address, waits for the
 *  item's current answer, records the page's socket frames, and hides the
 *  page by overriding document.visibilityState and dispatching
 *  visibilitychange. The frames must then remove HIDDEN_WINDOW_READS. The
 *  Standard agent mentions Nora on t0 over REST, the unread summary must
 *  count it, and no messages.readItem may leave in the next 15 s. It then
 *  shows the page, and the frames must add those reads again, the agent's
 *  comment must stand right under the New divider, one messages.readItem
 *  must leave and the summary must drop back. Its cleanup shows the page
 *  and removes t0's notification from the Inbox row's menu, as
 *  ui/inbox-badge does, so the next step finds Nora's Inbox as this one
 *  did. It runs after ui/inbox-badge, while t0 is active. */
async function hiddenTaskWindowCheck() {
  const s = run.creds.stdKey
  const { t0, nora } = run
  await check(HIDDEN_TASK_WINDOW_STEP, async () => {
    const taskAddress = `${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${t0.key.toLowerCase()}`
    /** The store's unread summary, once it holds a current answer. */
    const summary = async () => {
      const now = await evaluate(app, () => window.PLANNER?.inboxSummary ?? null)
      return now?.state === 'ok' && now.current ? now : null
    }
    /** The store's inbox item of t0, once it holds a current answer. */
    const item = async () => {
      const now = await evaluate(app, () => window.PLANNER?.inboxItem ?? null)
      return now?.task === t0.id && now.state === 'ok' && now.current ? now : null
    }
    /** Hides or shows the page as the browser does for a background tab. */
    const setHidden = (hidden) =>
      evaluate(
        app,
        (on) => {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: () => (on ? 'hidden' : 'visible'),
          })
          document.dispatchEvent(new Event('visibilitychange'))
        },
        hidden,
      )
    const frames = []
    let sockets = 0
    const record = (ws) => {
      const socket = ++sockets
      ws.on('framesent', (frame) => frames.push({ socket, text: String(frame.payload) }))
    }
    /** The queries changed `change` ('add' or 'remove') since frame `from`. */
    const changed = (change, from) =>
      querySetChanges(frames)
        .slice(querySetChanges(frames.slice(0, from)).length)
        .filter((c) => c.change === change)
        .map((c) => c.query)
    const reads = (from) =>
      frames.slice(from).filter((f) => sentMutation(f.text, 'messages:readItem') !== null).length
    /** Whether `after` counts one more than `before`, or both more than 99. */
    const oneMore = (before, after) =>
      before.answer.unread_more
        ? after.answer.unread_more
        : after.answer.unread_count === before.answer.unread_count + 1 ||
          (before.answer.unread_count === 99 && after.answer.unread_more)
    let mentionAttempted = false
    let failed = false
    app.on('websocket', record)
    try {
      await app.goto(taskAddress, { waitUntil: 'domcontentloaded' })
      expect(await until(async () => (await item()) !== null, 60_000), "t0's item did not answer")
      expect(
        await until(async () => ((await item())?.item?.unread_count ?? 0) === 0, 60_000),
        'opening t0 did not read its item',
      )
      expect(await until(async () => (await summary()) !== null, 60_000), 'no summary answered')
      const before = await summary()
      const hiddenAt = frames.length
      await setHidden(true)
      expect(
        await until(
          async () => HIDDEN_WINDOW_READS.every((q) => changed('remove', hiddenAt).includes(q)),
          30_000,
        ),
        `the hidden page kept the window's reads: ${JSON.stringify(changed('remove', hiddenAt))}`,
      )
      mentionAttempted = true
      const comment = await restOk(s, 'POST', `/tasks/${t0.key}/comments`, {
        body: `${run.tag} hidden window for @[${nora.name}](user:${nora.id})`,
      })
      let after = null
      expect(
        await until(async () => {
          after = await summary()
          return after !== null && oneMore(before, after)
        }, 60_000),
        `the summary did not count the mention while hidden: ${JSON.stringify(after?.answer ?? null)}`,
      )
      await sleep(15_000)
      eq(reads(hiddenAt), 0, 'reads of the item sent while the page was hidden')
      const shownAt = frames.length
      await setHidden(false)
      expect(
        await until(
          async () => HIDDEN_WINDOW_READS.every((q) => changed('add', shownAt).includes(q)),
          30_000,
        ),
        `the shown page did not read the window again: ${JSON.stringify(changed('add', shownAt))}`,
      )
      const under = () =>
        evaluate(
          app,
          (id) => {
            const mark = document.querySelector('[data-spine] > [data-unread-divider="mark"]')
            return mark?.nextElementSibling?.getAttribute('data-comment') === id
          },
          comment.id,
        )
      expect(await until(under, 60_000), "the agent's comment is not under the New divider")
      expect(await until(async () => reads(shownAt) === 1, 60_000), 'the return sent no read')
      let back = null
      expect(
        await until(async () => {
          back = await summary()
          if (back === null || back.answer.unread_more !== before.answer.unread_more) return false
          return (
            before.answer.unread_more || back.answer.unread_count === before.answer.unread_count
          )
        }, 60_000),
        `the summary did not drop back: ${JSON.stringify(back?.answer ?? null)}`,
      )
      eq(reads(shownAt), 1, 'reads of the item sent on return')
      return `the hidden page removed ${HIDDEN_WINDOW_READS.join(', ')}, the badge counted the mention with no read for 15 s, and the return added them again, drew New above the comment and sent one read`
    } catch (error) {
      failed = true
      throw error
    } finally {
      app.off('websocket', record)
      await setHidden(false).catch(() => {})
      if (mentionAttempted)
        await removeInboxRow(app, t0).catch((error) => {
          if (!failed) throw error
          say('NOTE', HIDDEN_TASK_WINDOW_STEP, `Inbox cleanup failed: ${describe(error)}`)
        })
    }
  })
}

/** The step that lists Nora's Inbox from the deployment's pages and acts
 *  on a row by its organization and task (inboxListCheck). */
export const INBOX_LIST_STEP = 'ui/inbox-list'

/** The read the Inbox lists its pages from (convex/inbox.ts page). */
export const INBOX_PAGE_QUERY = 'inbox:page'

export const INBOX_LIST_MARKS = {
  row: 'data-message',
  rowOrg: 'data-message-org',
  crumb: 'data-msg-crumb',
  until: 'data-msg-until',
  search: 'data-inbox-search',
  pageState: 'data-inbox-page-state',
  saved: 'data-inbox-page-saved',
  snoozed: 'data-inbox-snoozed',
  snoozedList: 'data-snoozed-list',
  menu: 'data-msg-menu',
  board: 'data-msg-menu-board',
  unsnooze: 'data-msg-menu-unsnooze',
  snoozeGo: 'data-msg-snooze-go',
  next: 'data-inbox-page-next',
  previous: 'data-inbox-page-previous',
}

/** The arguments of mutation `udfPath` that a frame `text` the page sent
 *  on its sync socket runs, or null for any other frame, also one that is
 *  no JSON. */
export function sentMutation(text, udfPath) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return null
  }
  if (message?.type !== 'Mutation' || message.udfPath !== udfPath) return null
  const [args] = Array.isArray(message.args) ? message.args : []
  return args !== null && typeof args === 'object' ? args : null
}

/** The Inbox lists its pages from the deployment (INBOX_PAGE_QUERY) and
 *  acts on a row by its organization and task with the row's cutoff. As
 *  Nora, after the Standard agent mentions her in a comment on t0 over
 *  REST, a fresh load of /app/~/inbox must show t0's row, by its task and
 *  organization, on the first page with M's name and then Alpha's in its
 *  crumb, having subscribed the page. A search by t0's key, and then by M's
 *  name, must subscribe the page with that search and hold t0's row. Once
 *  the search is cleared and the page read again without it, from the
 *  row's menu it sends Mark as read (messages.readItem with t0's
 *  organization, task and a cutoff), Mark as
 *  unread (messages.unreadItem), Snooze for an hour (messages.snoozeItem
 *  with a time), after which the row moves to Snoozed with its remaining
 *  time, and Unsnooze (messages.snoozeItem with null).
 *  Open task in board must show Alpha's Board with t0's window over it and
 *  its card ringed. Back in the Inbox, when the first page has a Next, Next
 *  and Previous must show t0's row again; else it notes one page. Last,
 *  Remove notification (messages.removeItem with the cutoff) leaves Nora's
 *  Inbox as the step found it. It runs after ui/hidden-task-window, which removed
 *  t0's item, and before the run archives M, which holds t0; the cleanup,
 *  which deletes M, removes the comment with t0. */
async function inboxListCheck() {
  const s = run.creds.stdKey
  const { t0, nora } = run
  const { M, A } = run.projects
  const m = INBOX_LIST_MARKS
  await check(INBOX_LIST_STEP, async () => {
    await restOk(s, 'POST', `/tasks/${t0.key}/comments`, {
      body: `${run.tag} inbox list for @[${nora.name}](user:${nora.id})`,
    })
    const sent = []
    const record = (ws) => ws.on('framesent', (frame) => sent.push(String(frame.payload)))
    app.on('websocket', record)
    let restoreFilters
    try {
      await app.goto(`${cfg.appOrigin}/app/~/inbox`, { waitUntil: 'domcontentloaded' })
      restoreFilters = await showAllInboxMessages(app, evaluate)
      const active = app.locator('.inbox-list-scroll')
      const message = active.locator(`[${m.row}="${t0.id}"]`).first()
      await message.waitFor({ timeout: 60_000 })
      // the row names its group by the organization of Nora's seat, her home
      // organization once the store has loaded
      const org = await message.getAttribute(m.rowOrg)
      eq(org, await evaluate(app, () => window.PLANNER?.homeOrg ?? null), "t0's row's organization")
      const selector = `[${m.row}="${t0.id}"][${m.rowOrg}="${org}"]`
      const row = active.locator(selector)
      same(
        await row.locator(`[${m.crumb}]`).allTextContents(),
        [M.name, A.name],
        "t0's row's crumb",
      )
      const pages = () =>
        sent.flatMap((f) => addedArgs(f, INBOX_PAGE_QUERY)).filter((args) => !args.snoozed_only)
      expect(pages().length >= 1, 'the load did not subscribe the Inbox page')
      // the search goes to the server, by t0's key and by M's name
      const search = app.locator(`[data-workspace-bar="inbox"] [${m.search}]`)
      for (const text of [t0.key, M.name]) {
        const holds = await typeSearch(search, text, "the Inbox's search")
        expect(
          await until(
            async () => (await holds()) && pages().some((args) => args.search === text),
            30_000,
          ),
          `the Inbox did not search the server for ${text}`,
        )
        expect(
          await until(async () => (await holds()) && (await row.isVisible()), 60_000),
          `the Inbox does not list t0 for a search of ${text}`,
        )
      }
      // the list shows the searched page until the cleared text rests and
      // then reads its page afresh, so the menus below, which press t0's
      // row, wait for that page's answer
      const unsearched = () => pages().filter((args) => args.search === undefined).length
      const before = unsearched()
      await search.fill('')
      expect(
        await until(async () => unsearched() > before, 30_000),
        'the Inbox did not read its page again once the search was cleared',
      )
      await app.locator(`[${m.pageState}="ok"]`).waitFor({ timeout: 60_000 })
      await row.waitFor({ timeout: 60_000 })
      /** The arguments of the first `udfPath` sent after frame `from`. */
      const wrote = async (udfPath, from, what) => {
        let args = null
        expect(
          await until(async () => {
            args =
              sent
                .slice(from)
                .map((f) => sentMutation(f, udfPath))
                .find(Boolean) ?? null
            return args !== null
          }, 30_000),
          `${what} sent no ${udfPath}`,
        )
        eq(args.org_id, org, `${what}'s organization`)
        eq(args.issue_id, t0.id, `${what}'s task`)
        return args
      }
      /** Opens t0's row menu and presses `item`, answering what it sent. */
      const fromMenu = async (item, udfPath, target = row) => {
        const from = sent.length
        await target.click({ button: 'right' })
        await item(app.locator(`[${m.menu}]`)).click()
        return wrote(udfPath, from, udfPath)
      }
      const byText = (text) => (menu) => menu.locator('button', { hasText: text }).first()
      const read = await fromMenu(byText('Mark as read'), 'messages:readItem')
      expect(Number.isFinite(read.through), 'Mark as read sent no cutoff')
      await fromMenu(byText('Mark as unread'), 'messages:unreadItem')
      const beforeSnooze = Date.now()
      const snooze = await fromMenu(
        (menu) => menu.locator(`[${m.snoozeGo}]`).first(),
        'messages:snoozeItem',
      )
      expect(typeof snooze.until === 'string', 'Snooze sent no return time')
      const returns = Date.parse(snooze.until)
      expect(
        returns >= beforeSnooze + 3_600_000 && returns <= Date.now() + 3_600_000,
        'Snooze did not send one hour',
      )
      expect(await until(async () => (await row.count()) === 0, 30_000), 'the snoozed row stayed')
      const snoozed = app.locator(`[${m.snoozed}]`)
      eq(await snoozed.getAttribute('aria-expanded'), 'false', 'Snoozed before opening')
      const opening = Date.now()
      await snoozed.click()
      const reminder = app.locator(`[${m.snoozedList}] ${selector}`)
      const remaining = reminder.locator(`[${m.until}]`)
      await remaining.waitFor({ timeout: 60_000 })
      eq(await snoozed.getAttribute('aria-expanded'), 'true', 'Snoozed after opening')
      const label = (await remaining.textContent()).trim()
      const minutes =
        label === '1h' ? 60 : /^[1-5]?\dm$/.test(label) ? Number.parseInt(label, 10) : 0
      expect(
        minutes > 0 &&
          minutes >= Math.ceil((returns - Date.now()) / 60_000) &&
          minutes <= Math.ceil((returns - opening) / 60_000),
        `the snoozed row's remaining time was ${label}`,
      )
      const woke = await fromMenu(
        (menu) => menu.locator(`[${m.unsnooze}]`),
        'messages:snoozeItem',
        reminder,
      )
      eq(woke.until, null, "Unsnooze's return time")
      await reminder.waitFor({ state: 'detached', timeout: 30_000 })
      await row.waitFor({ timeout: 60_000 })
      // Open task in board: Alpha's Board, t0's window over it, its card ringed
      await row.click({ button: 'right' })
      await app.locator(`[${m.board}]`).click()
      expect(
        await until(
          () =>
            evaluate(
              app,
              (key) =>
                !!document
                  .querySelector(`[data-card="${key}"]`)
                  ?.closest('.board-card')
                  ?.hasAttribute('data-board-revealed'),
              t0.key,
            ),
          60_000,
        ),
        "Open task in board did not ring t0's card",
      )
      // the Board of Alpha, which the app remembers as the project the
      // person opened last
      const scope = await evaluate(app, () => window.PLANNER?.loadUI?.() ?? null)
      eq(scope?.lastProject?.project_id, A.id, "the Board's project")
      expect(
        await until(
          () =>
            evaluate(
              app,
              (title) =>
                [...document.querySelectorAll('[data-task-title]')].some(
                  (el) => el.textContent === title,
                ),
              t0.title,
            ),
          60_000,
        ),
        "t0's window is not over the Board",
      )
      // back in the Inbox, Next and Previous show t0's row again
      await app.goto(`${cfg.appOrigin}/app/~/inbox`, { waitUntil: 'domcontentloaded' })
      await row.waitFor({ timeout: 60_000 })
      eq(await snoozed.getAttribute('aria-expanded'), 'false', 'Snoozed on return')
      let paging = 'one page'
      if ((await active.locator(`[${m.next}]`).count()) > 0) {
        await active.locator(`[${m.next}]`).click()
        await active.locator(`[${m.previous}]`).click()
        await row.waitFor({ timeout: 60_000 })
        paging = 'Next and Previous'
      }
      const removed = await fromMenu(byText('Remove notification'), 'messages:removeItem')
      expect(Number.isFinite(removed.through), 'Remove notification sent no cutoff')
      await checkInboxRemoval(app, t0)
      return `listed ${t0.key} on the deployment's pages with ${M.name} and ${A.name}, searched it by key and project, acted on it by organization and task, opened it on ${A.name}'s Board and paged with ${paging}`
    } finally {
      app.off('websocket', record)
      await restoreFilters?.()
    }
  })
}

/** Why the alert steps report SKIP in a browser whose pages do not get the
 *  notification permission. */
const NO_NOTIFICATIONS =
  'this browser gives its pages no notification permission, so no page leads the alerts'

/** Whether a page of `browser` gets the notification permission a context
 *  grants `origin`, read on a page of that origin in a context of its own.
 *  False for a browser that knows no such permission and for a page that
 *  reads its permission as not granted, as in Playwright's WebKit, which
 *  keeps a page's permission at its default whatever the context grants.
 *  Any other failure is thrown, since it says nothing about the browser. */
export async function notificationPermission(browser, origin) {
  const own = await browser.newContext()
  try {
    try {
      await own.grantPermissions(['notifications'], { origin })
    } catch (error) {
      if (/unknown permission/i.test(String(error?.message))) return false
      throw error
    }
    const page = await own.newPage()
    await page.goto(`${origin}/app`, { waitUntil: 'domcontentloaded' })
    return await evaluate(
      page,
      () => typeof Notification === 'function' && Notification.permission === 'granted',
    )
  } finally {
    await own.close().catch(() => {})
  }
}

let notifications

/** Whether the alert step `id` can run, which needs a page that leads the
 *  alerts, and only a page with the notification permission does
 *  (src/lib/notify.ts canNotify). Chromium is taken to give it, so a
 *  Chromium that does not fails the step as before. Another browser is
 *  asked once (notificationPermission). Without the permission the step
 *  reports SKIP. When the permission could not be read the step reports
 *  FAIL, and the next alert step asks again. */
async function alertsCan(id) {
  if (cfg.browser === 'chromium') return true
  if (notifications === undefined) {
    try {
      notifications = await notificationPermission(browser, cfg.appOrigin)
    } catch (error) {
      results.fail.push(id)
      say(
        'FAIL',
        id,
        `this browser's notification permission could not be read: ${describe(error)}`,
      )
      return false
    }
  }
  if (!notifications) skip(id, NO_NOTIFICATIONS)
  return notifications
}

/** The step that checks a desktop alert from the deployment's Inbox feed
 *  and the catch-up summary after a dropped socket (inboxFeedCheck). */
export const INBOX_FEED_STEP = 'ui/inbox-feed'

/** The read the desktop alerts come from (convex/inbox.ts feed) and the
 *  workspace part no app subscribes any more. */
export const INBOX_FEED_QUERY = 'inbox:feed'
export const INBOX_PART_QUERY = 'workspace:inbox'

/** The marks the step reads the alerts by: the page's mirror of every
 *  would-be notification (src/lib/notify.ts) and the generic summary's tag
 *  (src/lib/notificationFeed.ts SUMMARY_TAG). */
export const INBOX_FEED_MARKS = { notes: '__qivoNotes', summaryTag: 'qivo:catch-up' }

/** The names of the notification mutations frame `text` the page sent on
 *  its sync socket runs, with their arguments, or null for any other. */
export function notificationCall(text) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return null
  }
  if (message?.type !== 'Mutation' || !String(message.udfPath).startsWith('notifications:'))
    return null
  const [args] = Array.isArray(message.args) ? message.args : []
  return { name: message.udfPath, args: args ?? {} }
}

/** A desktop alert from the deployment's feed. Nora's context is granted
 *  notifications for the app's origin, and the part's own page stays
 *  blank meanwhile, so no other tab of her session claims the alerts. A
 *  new page,
 *  whose Convex sync socket the step can close (page.routeWebSocket, set
 *  before it loads, since it reaches only new sockets), loads Alpha's
 *  Board; once it sent its fresh start's beat, its baseline claim with no
 *  event and any claimSummary that led to, and then nothing for three
 *  seconds, its notes are cleared. The Standard agent mentions Nora in a
 *  comment on t0 over REST: one note must carry the message's id, the
 *  newest of t0's item in Nora's Inbox over REST with her read token, as
 *  its tag and `${agent} mentioned you, ${t0 title}` as its title, and the
 *  page must have subscribed inbox:feed, sent notifications:beat and
 *  notifications:claimAlerts, and never subscribed workspace:inbox. Then
 *  the step closes the socket once and refuses the page's reconnects until
 *  the agent mentioned Nora again, and once the socket is back one note
 *  must carry the summary's tag, none the second mention's id, and
 *  notifications:claimSummary must go before the next claimAlerts. Last it
 *  removes t0's item with the Inbox row's Remove notification, so Nora's
 *  Inbox is as the step found it, takes the permission back and closes the
 *  page. It needs a backend from the release after v0.1.161 on. */
async function inboxFeedCheck() {
  const s = run.creds.stdKey
  const { t0, nora } = run
  const { M } = run.projects
  const marks = INBOX_FEED_MARKS
  if (!(await alertsCan(INBOX_FEED_STEP))) return
  await check(INBOX_FEED_STEP, async () => {
    const origin = cfg.appOrigin
    await part().context.grantPermissions(['notifications'], { origin })
    await app.goto('about:blank')
    const page = await part().context.newPage()
    let note = null
    const sent = []
    // the page's newest sync socket, and whether a new one is refused
    let socket = null
    let refusing = false
    try {
      await page.routeWebSocket(
        (url) => url.pathname.endsWith('/sync'),
        (ws) => {
          if (refusing) {
            ws.close()
            return
          }
          const server = ws.connectToServer()
          ws.onMessage((message) => {
            sent.push(String(message))
            server.send(message)
          })
          socket = ws
        },
      )
      const calls = () => sent.map(notificationCall).filter(Boolean)
      const notes = () => evaluate(page, (name) => window[name] ?? [], marks.notes)
      await page.goto(`${origin}/app/${ORG_SLUG}/board/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
      expect(
        await until(
          async () =>
            calls().some(
              (c) => c.name === 'notifications:claimAlerts' && c.args.events?.length === 0,
            ),
          60_000,
        ),
        `the page took no baseline: ${JSON.stringify(calls().map((c) => c.name))}`,
      )
      // the fresh start's chain, which a summarize_first answer lengthens
      let quiet = calls().length
      expect(
        await until(async () => {
          await new Promise((resolve) => setTimeout(resolve, 3_000))
          const now = calls().length
          const settled = now === quiet
          quiet = now
          return settled
        }, 60_000),
        'the fresh start did not settle',
      )
      await evaluate(
        page,
        (name) => {
          window[name] = []
        },
        marks.notes,
      )
      await restOk(s, 'POST', `/tasks/${t0.key}/comments`, {
        body: `${run.tag} inbox feed for @[${nora.name}](user:${nora.id})`,
      })
      /** The id of t0's newest message to Nora, from her Inbox over REST. */
      const newest = async () => {
        const inbox = await restOk(run.creds.readToken, 'GET', '/inbox?limit=100')
        const item = inbox.items.find((it) => it.task.id === t0.id)
        return item?.messages.at(-1)?.id ?? null
      }
      const title = `${run.agents.std.name} mentioned you, ${t0.title}`
      let first = null
      expect(
        await until(async () => {
          first = (await notes()).find((note) => note.title === title) ?? null
          return first !== null
        }, 60_000),
        `no alert for the mention: ${JSON.stringify(await notes())}`,
      )
      eq(first.tag, await newest(), "the alert's tag")
      eq((await notes()).length, 1, 'the alerts for one mention')
      expect(
        sent.some((frame) => addsQuery(frame, INBOX_FEED_QUERY)),
        'the page did not subscribe inbox:feed',
      )
      expect(
        !sent.some((frame) => addsQuery(frame, INBOX_PART_QUERY)),
        'the page subscribed workspace:inbox',
      )
      const names = calls().map((c) => c.name)
      expect(names.includes('notifications:beat'), 'the page sent no beat')
      expect(names.includes('notifications:claimAlerts'), 'the page sent no claim')
      // a dropped socket, a mention meanwhile, and the summary after it
      const from = calls().length
      refusing = true
      socket?.close()
      await restOk(s, 'POST', `/tasks/${t0.key}/comments`, {
        body: `${run.tag} inbox feed again for @[${nora.name}](user:${nora.id})`,
      })
      const second = await newest()
      refusing = false
      let summary = null
      expect(
        await until(async () => {
          summary = (await notes()).find((note) => note.tag === marks.summaryTag) ?? null
          return summary !== null
        }, 90_000),
        `no summary after the dropped socket: ${JSON.stringify(await notes())}`,
      )
      expect(second !== first.tag, 'the second mention stored no new message')
      expect(
        !(await notes()).some((note) => note.tag === second),
        'the second mention raised its own alert',
      )
      const after = calls()
        .slice(from)
        .map((c) => c.name)
      const asked = after.indexOf('notifications:claimSummary')
      const claimed = after.indexOf('notifications:claimAlerts')
      expect(asked >= 0, 'the page asked no claimSummary after the socket came back')
      expect(claimed < 0 || asked < claimed, 'the page claimed before it asked claimSummary')
      // Nora's Inbox as the step found it
      await removeInboxRow(page, t0)
      note = `one alert for the mention from ${INBOX_FEED_QUERY}, tagged with its message, and one summary after the dropped socket, asked before any claim`
    } finally {
      await part().context.clearPermissions()
      // while the step still shares Nora's preferences
      await owedWrites(page).catch(() => {})
      await page.close()
    }
    return note
  })
}

/** Loads the app on the calling part's page and waits until it shows, for
 *  a step that uses the app on a page the plan left blank (leavePart), for
 *  a cleanup on a page without it (appShown) and for the sweep. */
async function showApp() {
  await app.goto(`${cfg.appOrigin}/app/~/projects`, { waitUntil: 'domcontentloaded' })
  await app.waitForSelector('[data-all-nav]', { timeout: 60_000 })
}

/** Makes the calling part's page show the app, signed in, for a cleanup
 *  that uses the app's store and may run on a page without it: after a
 *  step failed before its own load of the app, or once the plan left the
 *  page blank. A lost page is replaced first (mendPart), and a page whose
 *  store knows no home organization loads the app (showApp). */
async function appShown() {
  const p = part()
  await mendPart(p, { name: `the cleanup of ${stepStore.getStore()?.step.name ?? 'the run'}` })
  if (p.lost) throw new Error("the part's page was lost, and no new page opened")
  const signedIn = await evaluate(
    app,
    () => Boolean(window.PLANNER?.homeOrg),
    undefined,
    10_000,
  ).catch(() => false)
  if (!signedIn) await showApp()
}

/** `fn(arg)` in the app's store on the calling part's page, as evaluate
 *  runs it, once the page shows the app (appShown). */
async function inApp(fn, arg, ms) {
  await appShown()
  return await evaluate(app, fn, arg, ms)
}

async function checkInboxRemoval(page, task) {
  const saved = page.locator(`.inbox-list-scroll[${INBOX_LIST_MARKS.saved}]`)
  expect(
    await evaluate(saved, (list, id) => !list.querySelector(`[data-message="${id}"]`), task.id),
    `${task.key}'s row stayed in the Inbox`,
  )
}

/** Removes task `task`'s item from the Inbox page `page` shows, with its
 *  row's Remove notification, so Nora's Inbox is as a step found it. */
async function removeInboxRow(page, task) {
  await page.goto(`${cfg.appOrigin}/app/~/inbox`, { waitUntil: 'domcontentloaded' })
  const restoreFilters = await showAllInboxMessages(page, evaluate)
  try {
    const row = page.locator(`.inbox-list-scroll [data-message="${task.id}"]`)
    await row.waitFor({ timeout: 60_000 })
    await row.click({ button: 'right' })
    await page.locator('[data-msg-menu] button', { hasText: 'Remove notification' }).click()
    await checkInboxRemoval(page, task)
  } finally {
    await restoreFilters?.()
  }
}

/** The step that checks the leader tab of a browser profile and the
 *  Notification delivery control (notificationDeliveryCheck). */
export const NOTIFICATION_DELIVERY_STEP = 'ui/notification-delivery'

/** The marks the step reads: the page's mirror of its part in the
 *  profile's alerts (src/lib/notificationLeader.ts), the alert mirror, the
 *  control and its state (src/panels/settings/NotificationDeliveryField.tsx)
 *  and the generic summary's tag. */
export const NOTIFICATION_DELIVERY_MARKS = {
  mirror: '__qivoNotify',
  notes: '__qivoNotes',
  control: 'data-notification-delivery',
  state: 'data-notification-delivery-state',
  summaryTag: 'qivo:catch-up',
}

/** The mode the Notification delivery control on `page` shows once it is
 *  ready, the server's answer, or null while it loads, refreshes or saves,
 *  since the select shows a choice while it saves. */
function deliveryShown(page) {
  return evaluate(
    page,
    (m) => {
      const field = document.querySelector(`[${m.state}]`)
      if (field?.getAttribute(m.state) !== 'ready') return null
      return document.querySelector(`select[${m.control}]`)?.value ?? null
    },
    NOTIFICATION_DELIVERY_MARKS,
  )
}

/** Sets Notification delivery to `mode` through the control on `page` and
 *  answers whether the control then shows it ready from the server within
 *  30 seconds. */
async function restoreDelivery(page, mode) {
  await page.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/account`, {
    waitUntil: 'domcontentloaded',
  })
  const select = page.locator(`select[${NOTIFICATION_DELIVERY_MARKS.control}]`)
  await select.waitFor({ timeout: 60_000 })
  if (!(await until(async () => (await deliveryShown(page)) !== null, 60_000))) return false
  if ((await deliveryShown(page)) !== mode) await select.selectOption(mode)
  return await until(async () => (await deliveryShown(page)) === mode, 30_000)
}

/** The leader tab of a browser profile and the Notification delivery
 *  control on the deployment. A fresh browser context for Nora, with the
 *  run's bypass route and notifications granted for the app's origin,
 *  signs in and opens the app in two pages; exactly one must lead and the
 *  other follow. In the follower, Settings › Your preferences ›
 *  Notifications must show the server's mode, which the step notes, then
 *  All enabled sessions once chosen and back from the server, then Most
 *  recently active session. With the pointer moved across the leader in
 *  front, the Standard agent mentions Nora on t0 over REST, and one note
 *  must land in the leader and none in the follower, tagged with the
 *  mention's message, or with the generic summary's tag where the server
 *  answered the handoff to this new session with summarize_first. Then the
 *  leader page closes and the other must lead. A finally sets the mode back
 *  to the one it noted through the control and waits for the control to
 *  show it ready from the server, once the control showed it,
 *  removes t0's item from Nora's Inbox once the agent mentioned her, signs
 *  the context out from any of its pages once its sign-in went through,
 *  also when the app then never loaded, so no session or notification row
 *  stays behind, and closes the context. It signs out with the account
 *  page's Sign out, or with the app's own sign-out request where that page
 *  does not render. A cleanup
 *  that could not do one of those fails a step that passed, and is noted
 *  beside a failure. It needs a backend from the release
 *  after v0.1.161 on, since the leader's note comes from inbox.feed;
 *  v0.1.154 first shipped only the session calls it makes. */
async function notificationDeliveryCheck() {
  const s = run.creds.stdKey
  const { t0, nora } = run
  const marks = NOTIFICATION_DELIVERY_MARKS
  if (!(await alertsCan(NOTIFICATION_DELIVERY_STEP))) return
  await check(NOTIFICATION_DELIVERY_STEP, async () => {
    const origin = cfg.appOrigin
    const own = await browser.newContext({ viewport: VIEWPORT })
    await routeBypass(own)
    await own.grantPermissions(['notifications'], { origin })
    let noted = null
    let control = null
    // the sign-in went through, which may have made a session even when
    // the app then never loads
    let authenticated = false
    let mentioned = false
    // the step's note once it passed, and what its cleanup could not do
    let result = null
    const left = []
    try {
      const first = await own.newPage()
      await first.goto(`${origin}/app/~/projects`, { waitUntil: 'domcontentloaded' })
      await signInBrowser(first, cfg.nora)
      authenticated = true
      await first.waitForSelector('[data-all-nav]', { timeout: 60_000 })
      const second = await own.newPage()
      await second.goto(`${origin}/app/~/projects`, { waitUntil: 'domcontentloaded' })
      await second.waitForSelector('[data-all-nav]', { timeout: 60_000 })
      const role = (page) => evaluate(page, (name) => window[name]?.role ?? null, marks.mirror)
      const roles = async () => [await role(first), await role(second)]
      expect(
        await until(async () => {
          const [a, b] = await roles()
          return (a === 'leader' && b === 'follower') || (a === 'follower' && b === 'leader')
        }, 60_000),
        `no one leader of two pages: ${JSON.stringify(await roles())}`,
      )
      const [leader, follower] =
        (await role(first)) === 'leader' ? [first, second] : [second, first]
      // the control's round trip in the follower
      control = follower
      await follower.goto(`${origin}/app/${ORG_SLUG}/settings/account`, {
        waitUntil: 'domcontentloaded',
      })
      const select = follower.locator(`select[${marks.control}]`)
      await select.waitFor({ timeout: 60_000 })
      const shown = () => deliveryShown(follower)
      expect(await until(async () => (await shown()) !== null, 60_000), 'the control never showed')
      noted = await shown()
      for (const mode of ['all', 'recent']) {
        await select.selectOption(mode)
        expect(
          await until(async () => (await shown()) === mode, 30_000),
          `the control did not show ${mode} from the server`,
        )
      }
      // the leader in front, used, then a mention
      await leader.bringToFront()
      await leader.mouse.move(200, 200)
      await leader.mouse.move(400, 300, { steps: 5 })
      for (const page of [leader, follower])
        await evaluate(
          page,
          (name) => {
            window[name] = []
          },
          marks.notes,
        )
      await restOk(s, 'POST', `/tasks/${t0.key}/comments`, {
        body: `${run.tag} notification delivery for @[${nora.name}](user:${nora.id})`,
      })
      mentioned = true
      const inbox = await restOk(run.creds.readToken, 'GET', '/inbox?limit=100')
      const message = inbox.items.find((it) => it.task.id === t0.id)?.messages.at(-1)?.id
      const notes = (page) => evaluate(page, (name) => window[name] ?? [], marks.notes)
      let note = null
      expect(
        await until(async () => {
          note = (await notes(leader))[0] ?? null
          return note !== null
        }, 90_000),
        'no note in the leader for the mention',
      )
      expect(
        note.tag === message || note.tag === marks.summaryTag,
        `the leader's note has tag ${note.tag}, neither the mention's nor the summary's`,
      )
      eq((await notes(leader)).length, 1, "the leader's notes for one mention")
      eq((await notes(follower)).length, 0, "the follower's notes")
      // the leader closes, and the other page takes over
      await leader.close({ runBeforeUnload: true })
      expect(
        await until(async () => (await role(follower)) === 'leader', 30_000),
        `the follower did not take over: ${await role(follower)}`,
      )
      result = `one leader of two pages, the control round trip from ${noted}, one note in the leader tagged ${note.tag === message ? "with the mention's message" : 'as the summary'}, and a takeover`
    } finally {
      try {
        if (control && !control.isClosed() && noted !== null) {
          const restored = await restoreDelivery(control, noted).catch(() => false)
          if (!restored) left.push(`Nora's mode was not set back to ${noted}`)
        }
        // the session's cookie signs in every page of the context, so any
        // open page, or a new one, signs it out, wherever the step stopped,
        // also after a sign-in whose app never loaded
        const open = own.pages().find((page) => !page.isClosed())
        const page = !authenticated
          ? null
          : control && !control.isClosed()
            ? control
            : (open ?? (await own.newPage()))
        if (page) {
          if (mentioned)
            await removeInboxRow(page, t0).catch(() => left.push(`${t0.key}'s Inbox item stayed`))
          await page.goto(`${origin}/app/${ORG_SLUG}/settings/account`, {
            waitUntil: 'domcontentloaded',
          })
          const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
          const shown = await signOut.waitFor({ timeout: 60_000 }).then(
            () => true,
            () => false,
          )
          if (shown) {
            await signOut.click()
            await page.waitForSelector('input[type="email"]', { timeout: 60_000 })
          } else {
            // the app's own sign-out request, as the run's last cleanup
            // sends it, which needs the app's code but not its workspace
            const answered = page
              .waitForResponse((r) => r.url().includes('/sign-out'), { timeout: 10_000 })
              .then(
                (r) => r.ok(),
                () => false,
              )
            await evaluate(page, () => window.PLANNER?.signOut?.()).catch(() => {})
            if (!(await answered))
              left.push(
                "Nora's session stayed, since the account page did not render and the app's sign-out request got no answer",
              )
          }
        }
      } catch (error) {
        left.push(`the sign-out failed: ${describe(error)}`)
      } finally {
        await own.close()
      }
      if (left.length > 0 && result === null)
        say('NOTE', NOTIFICATION_DELIVERY_STEP, `the cleanup left: ${left.join('; ')}`)
    }
    // reached only once the step passed, which a cleanup that failed fails
    expect(left.length === 0, `the cleanup left: ${left.join('; ')}`)
    return result
  })
}

/** What the Overview of the run's own sub-project shows once the
 *  deployment answered (overviewCheck): its two tasks, one To do and due
 *  OVERVIEW_OVERDUE_DAYS ago, one paused with no due date, neither assigned,
 *  so no projection reads anyone's work. */
export const OVERVIEW_OVERDUE_DAYS = 70
export const OVERVIEW_EXPECTED = {
  tasksLeft: 'Tasks left2',
  sentence: '1 task is overdue.',
  kinds: ['overdue', 'paused'],
}

/** What the run's sub-project's row in its project's Sub-projects says
 *  (overviewCheck), as its accessible name: two tasks left, no remaining
 *  hours, no task behind plan and the paused one. It counts the overdue
 *  task as Late where the sub-project tracks delay, which the REST
 *  answer's track_delay says, and none where it does not. */
export const overviewSubLabel = (name, lead, tracksDelay) =>
  `${name}, ${lead === null ? 'No lead assigned' : `${lead}, Lead`}, 2 tasks left, 0 hours left, ${tracksDelay ? 1 : 0} late, 0 behind plan, 1 paused`

/** The Overview of a sub-project the run makes under its project M, with an
 *  overdue task and a paused one, opens on the deployment's answers
 *  (convex/overview.ts): the root reaches its ok state, Tasks left reads 2,
 *  the sentence names the one overdue task, and Needs attention holds the
 *  overdue task under Overdue and then the paused one under Paused. Then
 *  M's own Overview answers its Sub-projects, whose row for the
 *  sub-project reads overviewSubLabel, among M's few sub-projects, which
 *  all fit its first 10 rows, and a press on the row opens the
 *  sub-project's Board on the deployment's answer, which leaves the run's
 *  saved view on a Board for the steps after it. It makes the sub-project
 *  and its tasks over REST and pushes the tasks to run.created, so the
 *  cleanup, which deletes M, removes them, and only reads in the app. It
 *  runs before the run archives M. */
async function overviewCheck() {
  const w = run.creds.writeToken
  const { M } = run.projects
  await check('ui/overview', async () => {
    const sub = await restOk(w, 'POST', '/projects', { name: `${run.tag} Overview`, parent: M.id })
    expect(Number.isInteger(sub.num), 'the sub-project has no number')
    const make = async (title, fields) => {
      const t = await restOk(w, 'POST', '/tasks', {
        project: sub.id,
        title: `${run.tag} ${title}`,
        status: 'todo',
        ...fields,
      })
      eq(t.assignee_id, null, `${title} has no assignee`)
      run.created.push(t)
      return t
    }
    const late = await make('overview overdue', {
      due_date: addDays(todayUtc(), -OVERVIEW_OVERDUE_DAYS),
    })
    const held = await make('overview paused', { paused: true })
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/overview/p/${sub.num}`, {
      waitUntil: 'domcontentloaded',
    })
    const root = app.locator('[data-workspace-view] [data-overview-root][data-overview-state="ok"]')
    await root.waitFor({ timeout: 60_000 })
    const bar = app.locator('[data-workspace-bar="overview"]:visible')
    await root.locator('[data-ov-needs] [data-ov-needs-state="ok"]').waitFor({ timeout: 60_000 })
    const tasks = await bar.locator('[data-ov-figure="tasks-left"]').textContent()
    const sentence = await root.locator('[data-ov-sentence]').textContent()
    eq(tasks?.trim(), OVERVIEW_EXPECTED.tasksLeft, 'Tasks left')
    eq(sentence?.trim(), OVERVIEW_EXPECTED.sentence, 'the sentence')
    const rows = root.locator('[data-ov-needs] [data-need]')
    expect(
      await until(async () => (await rows.count()) === OVERVIEW_EXPECTED.kinds.length),
      'Needs attention does not hold the two tasks',
    )
    eq(
      (await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')))).join(', '),
      OVERVIEW_EXPECTED.kinds.join(', '),
      "the rows' kinds",
    )
    expect(
      ((await rows.nth(0).textContent()) ?? '').includes(late.title),
      `the Overdue row is not ${late.key}`,
    )
    expect(
      ((await rows.nth(1).textContent()) ?? '').includes(held.title),
      `the Paused row is not ${held.key}`,
    )
    // M's Sub-projects: the sub-project's row among M's sub-projects
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/overview/p/${M.num}`, {
      waitUntil: 'domcontentloaded',
    })
    const project = app.locator(
      '[data-workspace-view] [data-overview-root][data-overview-state="ok"]',
    )
    await project.waitFor({ timeout: 60_000 })
    const subRow = project.locator(`[data-ov-subs] [data-ov-sub="${sub.id}"]`)
    expect(
      await until(async () => (await subRow.count()) === 1),
      `Sub-projects holds no row for ${sub.name}`,
    )
    // the row names its lead once the lead's name has loaded
    const label = overviewSubLabel(sub.name, sub.lead_name ?? null, sub.track_delay === true)
    const said = async () => (await subRow.getAttribute('aria-label')) ?? ''
    expect(
      await until(async () => (await said()) === label),
      `the sub-project's row reads "${await said()}", not "${label}"`,
    )
    // the row opens the sub-project's Board
    await subRow.click()
    await app
      .locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
      .waitFor({ timeout: 60_000 })
    expect(
      await until(async () => app.url().includes(`/board/p/${sub.num}`)),
      `the Sub-projects row did not open the Board of ${sub.name}`,
    )
    return `opened the Overview of ${sub.name} on the deployment's answers, with ${late.key} overdue and ${held.key} paused, and its row in ${M.key}'s Sub-projects, which opened its Board`
  })
}

/** The step that checks the Milestones window opened on a milestone, with
 *  its Upcoming and Past sections (milestoneWindowCheck). */
export const MILESTONE_STEP = 'ui/milestones'

/** The first week, from three weeks after the run's own on, that
 *  `milestones` (YYYY-MM-DD days) leaves free, in an organization whose
 *  weeks start on `weekStart`, so a milestone made there shows among the
 *  Overview's upcoming milestones. */
export function freeMilestoneWeek(milestones, today, weekStart) {
  const taken = new Set(milestones.map((day) => weekOf(day, weekStart)))
  let week = addDays(weekOf(today, weekStart), 21)
  while (taken.has(week)) week = addDays(week, 7)
  return week
}

/** The first week before the run's own that `milestones` (YYYY-MM-DD days)
 *  leaves free, going back from the week before last, in an organization
 *  whose weeks start on `weekStart`, so a milestone made there shows in the
 *  Milestones window's Past. `today` is the run's UTC day, while the
 *  browser places weeks by the runner's local day, which can still be in
 *  the week before the UTC one, so the UTC week before could be the
 *  browser's current week. */
export function freePastMilestoneWeek(milestones, today, weekStart) {
  const taken = new Set(milestones.map((day) => weekOf(day, weekStart)))
  let week = addDays(weekOf(today, weekStart), -14)
  while (taken.has(week)) week = addDays(week, -7)
  return week
}

/** The Milestones window on the deployment's answers (milestones.get and
 *  section): the run makes `<tag> Milestone` over REST on its project M in
 *  a week M leaves free after the run's own, and `<tag> Past milestone` in
 *  the first week M leaves free from the week before last back
 *  (freePastMilestoneWeek), then in the app M's Overview
 *  reaches its ok state, a press on the first milestone's row opens the
 *  window, which reads the milestone and shows its editor with its name in
 *  its place in Upcoming once that section's read answered, so the
 *  deployment's milestones.section answered. Past, collapsed, does not show
 *  the past milestone until it is expanded, then shows it, and no longer
 *  shows it once the run deleted it over REST. A rename of the first one
 *  saved with Save reaches GET /projects/M, and its Delete, pressed twice,
 *  leaves GET /projects/M without it. The milestones live on M, so the
 *  cleanup that deletes M removes any a failure left. It runs while M is
 *  active. */
async function milestoneWindowCheck() {
  const w = run.creds.writeToken
  const { M } = run.projects
  await check(MILESTONE_STEP, async () => {
    const me = await restOk(w, 'GET', '/me')
    const held = await projectMilestones(w, M.id)
    const date = freeMilestoneWeek(
      held.map((m) => m.date),
      todayUtc(),
      me.organization.week_start,
    )
    const made = await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
      name: `${run.tag} Milestone`,
      date,
    })
    const past = await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
      name: `${run.tag} Past milestone`,
      date: freePastMilestoneWeek(
        held.map((m) => m.date),
        todayUtc(),
        me.organization.week_start,
      ),
    })
    const listed = async () => await projectMilestones(w, M.id)
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/overview/p/${M.num}`, {
      waitUntil: 'domcontentloaded',
    })
    await app
      .locator('[data-workspace-view] [data-overview-root][data-overview-state="ok"]')
      .waitFor({ timeout: 60_000 })
    const row = app.locator(`[data-workspace-view] [data-overview-milestone="${made.id}"]`)
    await row.waitFor({ timeout: 60_000 })
    await row.click()
    const window = app.locator('[data-modal-shell] [data-milestone-window]')
    await window.waitFor({ timeout: 10_000 })
    const upcoming = window.locator(
      '[data-milestone-section="upcoming"][data-milestone-section-state="ok"]',
    )
    await upcoming.waitFor({ timeout: 60_000 })
    const editor = upcoming.locator(`[data-milestone-editor="${made.id}"]`)
    await editor.waitFor({ timeout: 10_000 })
    const name = editor.locator('input[aria-label="Name"]')
    eq(await name.inputValue(), made.name, "the editor's name")
    // Past reads nothing until it is expanded, then shows the past one
    const pastRow = window.locator(
      `[data-milestone-section="past"] [data-milestone-row="${past.id}"]`,
    )
    const toggle = window.locator('[data-milestone-past-toggle]')
    await toggle.waitFor({ timeout: 10_000 })
    eq(await toggle.getAttribute('aria-expanded'), 'false', "Past's disclosure")
    eq(await pastRow.count(), 0, 'past milestones shown before Past was expanded')
    await toggle.click()
    await pastRow.waitFor({ timeout: 60_000 })
    // and drops it once it is deleted over REST
    await restOk(w, 'DELETE', `/projects/${M.id}/milestones/${past.id}`)
    await pastRow.waitFor({ state: 'detached', timeout: 60_000 })
    // rename it there
    const renamed = `${run.tag} Milestone renamed`
    await name.fill(renamed)
    await editor
      .locator('button')
      .filter({ hasText: /^Save$/ })
      .click()
    expect(
      await until(async () => (await listed()).some((m) => m.id === made.id && m.name === renamed)),
      `GET /projects/${M.key} does not name ${made.name} renamed`,
    )
    // and delete it there, a press to arm and, past the window that ignores
    // a second press, one on Confirm delete
    const opened = window.locator(`[data-milestone-row="${made.id}"]`)
    await opened.waitFor({ timeout: 10_000 })
    await opened.locator('button[aria-label^="Edit"]').click()
    await editor.waitFor({ timeout: 10_000 })
    await confirmTwice(
      editor.locator('button').filter({ hasText: /^Delete$/ }),
      editor.locator('button').filter({ hasText: /^Confirm delete$/ }),
    )
    expect(
      await until(async () => !(await listed()).some((m) => m.id === made.id)),
      `GET /projects/${M.key} still lists ${renamed}`,
    )
    await app
      .locator('[data-modal-shell] button')
      .filter({ hasText: /^Done$/ })
      .click()
    return `opened ${made.name} from ${M.key}'s Overview in its place in Upcoming on the deployment's answers, showed ${past.name} in Past once expanded and dropped it once deleted over REST, renamed ${made.name} and deleted it in its window`
  })
}

/** The step that checks the Roadmap's milestone flags on the deployment's
 *  range read (roadmapMilestonesCheck). */
export const ROADMAP_MILESTONES_STEP = 'ui/roadmap-milestones'

/** The Roadmap's read of the flags of the weeks on screen
 *  (convex/milestones.ts between), which it subscribes in place of the
 *  workspace's milestones. */
export const MILESTONES_BETWEEN_QUERY = 'milestones:between'

/** Whether `week` (a YYYY-MM-DD day) is in the Roadmap's default window,
 *  two weeks before the week of `today` to six weeks after it, in an
 *  organization whose weeks start on `weekStart`, with a week to spare at
 *  either end, since the browser places weeks by the runner's local day,
 *  whose week can be one away from the UTC day's. */
export function inDefaultWindow(week, today, weekStart) {
  const now = weekOf(today, weekStart)
  return week >= addDays(now, -7) && week <= addDays(now, 35)
}

/** The Roadmap's flags on the deployment's range read. The run makes
 *  `<tag> Roadmap milestone` over REST on M in the first week from three
 *  weeks on that M leaves free (freeMilestoneWeek), which must be in the
 *  default window, and a To Do task of Nora's in Alpha, which she owns by
 *  the Reviewer rule as its assignee, so M is a row of her My view. It
 *  sets her Roadmap window to the default. A fresh load of M's Roadmap by
 *  its address must subscribe MILESTONES_BETWEEN_QUERY, reach its ok state
 *  with its flags ok (data-roadmap-milestones) and show the milestone in
 *  the header's band, and no frame of either fresh load may add the
 *  removed projects part (PROJECTS_PART). The store's flag move
 *  (P.setMilestone, as a drag sends it) then moves it to the next week M
 *  leaves free, also in the
 *  window. The write takes the milestone's row from the Roadmap's range
 *  read and its organization from the store's project, as the workspace
 *  holds no milestone, so the flag must move later on the timeline and
 *  REST must show the new date. A fresh load of My view's Roadmap must
 *  reach the same states and show it inside M's row, with no band in the
 *  header, and drop it once the run deleted it over REST. It deletes the
 *  task at the end, and the cleanup that deletes M removes whatever a
 *  failure left. It runs while M is active, after ui/milestones, and leaves
 *  the saved view on M's Board. */
async function roadmapMilestonesCheck() {
  const w = run.creds.writeToken
  const { M, A } = run.projects
  await check(ROADMAP_MILESTONES_STEP, async () => {
    expect(Number.isInteger(M.num), 'the run project has no number')
    const me = await restOk(w, 'GET', '/me')
    const held = await projectMilestones(w, M.id)
    const date = freeMilestoneWeek(
      held.map((m) => m.date),
      todayUtc(),
      me.organization.week_start,
    )
    // the week the store's flag move takes it to
    const moved = freeMilestoneWeek(
      [...held.map((m) => m.date), date],
      todayUtc(),
      me.organization.week_start,
    )
    for (const week of [date, moved])
      expect(
        inDefaultWindow(week, todayUtc(), me.organization.week_start),
        `${M.key} leaves no two weeks free from three weeks on in the Roadmap's default window (${week})`,
      )
    const made = await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
      name: `${run.tag} Roadmap milestone`,
      date,
    })
    const task = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} roadmap milestone`,
      status: 'todo',
      assignee_id: run.nora.id,
    })
    run.created.push(task)
    eq(task.assignee_id, run.nora.id, "the task's assignee")
    const sent = []
    const record = (ws) => ws.on('framesent', (frame) => sent.push(String(frame.payload)))
    app.on('websocket', record)
    try {
      await showApp()
      await evaluate(app, () =>
        window.PLANNER.saveUINow({ roadmapWin: window.PLANNER.DEFAULT_WIN }),
      )
      const fresh = async (url) => {
        sent.length = 0
        await app.goto(url, { waitUntil: 'domcontentloaded' })
        await app
          .locator(
            '[data-workspace-view] [data-roadmap-root][data-roadmap-state="ok"][data-roadmap-milestones="ok"]',
          )
          .waitFor({ timeout: 60_000 })
      }
      const flag = `[data-msflag="${made.id}"]`
      await fresh(`${cfg.appOrigin}/app/${ORG_SLUG}/roadmap/p/${M.num}`)
      expect(
        sent.some((f) => addsQuery(f, MILESTONES_BETWEEN_QUERY)),
        "M's Roadmap did not subscribe the range read",
      )
      expect(
        !sent.some((f) => addsQuery(f, PROJECTS_PART)),
        `M's Roadmap subscribed ${PROJECTS_PART}`,
      )
      const banded = app.locator(`[data-workspace-view] [data-msband] ${flag}`)
      await banded.waitFor({ timeout: 60_000 })
      // a flag's move through the store, from the range read's row and the
      // store's project's organization, as a drag sends it. The flag's
      // diamond sits at the start of its box, or at its end where the name
      // runs to the left (data-msflag-side), so its place on the timeline
      // is that edge, whichever side the name takes in the new week.
      const left = async () => {
        const box = await banded.boundingBox()
        if (!box) return Number.NaN
        return (await banded.getAttribute('data-msflag-side')) === 'left'
          ? box.x + box.width
          : box.x
      }
      const before = await left()
      await evaluate(
        app,
        ({ id, day }) => window.PLANNER.setMilestone(id, window.PLANNER.isoToWeek(day)),
        {
          id: made.id,
          day: moved,
        },
      )
      expect(
        await until(async () => (await left()) > before + 10, 30_000),
        `the flag of ${made.name} did not move later on M's Roadmap`,
      )
      expect(
        await until(
          async () =>
            (await projectMilestones(w, M.id)).some((m) => m.id === made.id && m.date === moved),
          30_000,
        ),
        `GET /projects/${M.key} does not show ${made.name} on ${moved}`,
      )
      await fresh(`${cfg.appOrigin}/app/~/roadmap/mine`)
      const row = app.locator(`[data-workspace-view] [data-track="${M.id}"] ${flag}`)
      await row.waitFor({ timeout: 60_000 })
      expect(
        !sent.some((f) => addsQuery(f, PROJECTS_PART)),
        `My view's Roadmap subscribed ${PROJECTS_PART}`,
      )
      eq(
        await app.locator('[data-workspace-view] [data-msband]').count(),
        0,
        "My view's header bands",
      )
      await restOk(w, 'DELETE', `/projects/${M.id}/milestones/${made.id}`)
      await row.waitFor({ state: 'detached', timeout: 60_000 })
      return `showed ${made.name} in ${M.key}'s header and on its row in My view from the deployment's range read, moved it from ${date} to ${moved} through the store's flag move, which REST then showed, and dropped it once deleted over REST`
    } finally {
      app.off('websocket', record)
      await rest(w, 'DELETE', `/tasks/${task.key}`)
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
    }
  })
}

/** The step that checks the Overview's milestone sections on the
 *  deployment's section read (overviewMilestonesCheck). */
export const OVERVIEW_MILESTONES_STEP = 'ui/overview-milestones'

/** The section read the Overview's Upcoming and Past subscribe
 *  (convex/milestones.ts section), in place of the workspace's
 *  milestones. */
export const MILESTONES_SECTION_QUERY = 'milestones:section'

/** The arguments of every subscription to the query `udfPath` that a frame
 *  `text` the page sent on its sync socket adds, as addsQuery finds them.
 *  None for any other frame, also one that is no JSON. */
export function addedArgs(text, udfPath) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return []
  }
  if (message?.type !== 'ModifyQuerySet' || !Array.isArray(message.modifications)) return []
  return message.modifications.flatMap((m) =>
    m?.type === 'Add' && m.udfPath === udfPath && Array.isArray(m.args) ? m.args : [],
  )
}

/** Presses Load more in the section `section` until it shows `row`, as an
 *  Upcoming of 10 at first grows by 10 for each press up to its 100 rows.
 *  Fails when the row is not there once nothing more loads. */
async function loadUntil(section, row, what) {
  const more = section.locator('[data-milestone-more]:not([aria-busy])')
  for (let press = 0; press < 10; press++) {
    expect(
      await until(async () => (await row.count()) > 0 || (await more.count()) > 0, 60_000),
      `${what} neither showed nor offered Load more`,
    )
    if ((await row.count()) > 0) return
    await more.click()
  }
  await row.waitFor({ timeout: 60_000 })
}

/** My view's Your work, which My view's Overview subscribes. */
export const WORK_QUERY = 'overview:work'

/** A day in the week the Overview step plans its task in, before any week
 *  real work is planned in. */
const FIRST_IN_NEXT = '2000-01-03'

/** The Overview's milestones on the deployment's section read. The run
 *  makes `<tag> Overview milestone` over REST on M in the first week from
 *  three weeks on that M leaves free (freeMilestoneWeek), `<tag> Overview
 *  past milestone` in the first past week M leaves free
 *  (freePastMilestoneWeek), and a To Do task of Nora's in Alpha, which she
 *  owns by the Reviewer rule as its assignee, so M is one of her My view's
 *  projects. The task is planned in the first week of 2000
 *  (FIRST_IN_NEXT), as Next lists the earliest planned start first and
 *  stops at 1,000 rows, while Nora can hold any number of other To Do
 *  tasks on a deployment that keeps its data, those of this run's earlier
 *  steps and of a killed run among them. A fresh load of M's Overview must subscribe
 *  MILESTONES_SECTION_QUERY and reach Upcoming's ok state with the
 *  milestone's row (loadUntil), ask nothing for Past and show no past row
 *  until Past's disclosure is pressed, and then show the past milestone. A
 *  fresh load of My view's Overview must ask the section with `mine` and
 *  no projects, show the milestone among Upcoming's rows (pressing Load
 *  more, as Nora's other projects' milestones can come first), then M's
 *  name on it, which the project cache reads after the row shows, and drop
 *  it once the run deleted it over REST. That load must also subscribe
 *  WORK_QUERY and show the task in Your work's Next from its answer
 *  (pressing Next's Load more, as a killed run's task planned in the same
 *  week comes first). It deletes
 *  the past milestone and the task at the end, and the cleanup that
 *  deletes M removes whatever a failure left. It runs while M is active,
 *  after ui/roadmap-milestones, and leaves the saved view on M's Board. */
async function overviewMilestonesCheck() {
  const w = run.creds.writeToken
  const { M, A } = run.projects
  await check(OVERVIEW_MILESTONES_STEP, async () => {
    expect(Number.isInteger(M.num), 'the run project has no number')
    const me = await restOk(w, 'GET', '/me')
    const held = (await projectMilestones(w, M.id)).map((m) => m.date)
    const weekStart = me.organization.week_start
    const made = await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
      name: `${run.tag} Overview milestone`,
      date: freeMilestoneWeek(held, todayUtc(), weekStart),
    })
    const past = await restOk(w, 'POST', `/projects/${M.id}/milestones`, {
      name: `${run.tag} Overview past milestone`,
      date: freePastMilestoneWeek(held, todayUtc(), weekStart),
    })
    const first = weekOf(FIRST_IN_NEXT, weekStart)
    const task = await restOk(w, 'POST', '/tasks', {
      project: A.id,
      title: `${run.tag} overview milestone`,
      status: 'todo',
      assignee_id: run.nora.id,
      start_week: first,
      end_week: first,
    })
    run.created.push(task)
    eq(task.assignee_id, run.nora.id, "the task's assignee")
    const sent = []
    const record = (ws) => ws.on('framesent', (frame) => sent.push(String(frame.payload)))
    app.on('websocket', record)
    try {
      const root = app.locator('[data-workspace-view] [data-overview-milestones]')
      const upcoming = root.locator(
        '[data-milestone-section="upcoming"][data-milestone-section-state="ok"]',
      )
      const asked = () => sent.flatMap((f) => addedArgs(f, MILESTONES_SECTION_QUERY))
      const fresh = async (url) => {
        sent.length = 0
        await app.goto(url, { waitUntil: 'domcontentloaded' })
        await upcoming.waitFor({ timeout: 60_000 })
      }
      // M's Overview: Upcoming from the deployment, Past only once expanded
      await fresh(`${cfg.appOrigin}/app/${ORG_SLUG}/overview/p/${M.num}`)
      expect(
        sent.some((f) => addsQuery(f, MILESTONES_SECTION_QUERY)),
        "M's Overview did not subscribe the section read",
      )
      await loadUntil(
        upcoming,
        upcoming.locator(`[data-overview-milestone="${made.id}"]`),
        made.name,
      )
      const toggle = root.locator('[data-milestone-past-toggle]')
      await toggle.waitFor({ timeout: 10_000 })
      eq(await toggle.getAttribute('aria-expanded'), 'false', "Past's disclosure")
      const pastRow = root.locator(
        `[data-milestone-section="past"] [data-overview-milestone="${past.id}"]`,
      )
      eq(await pastRow.count(), 0, 'past milestones shown before Past was expanded')
      eq(
        asked().filter((a) => a.side === 'past').length,
        0,
        'section reads of Past before it was expanded',
      )
      await toggle.click()
      await pastRow.waitFor({ timeout: 60_000 })
      // My view's Overview: `mine` with no projects, M's milestone with its name
      await fresh(`${cfg.appOrigin}/app/~/overview/mine`)
      const args = asked()
      expect(
        args.some((a) => a.mine === true && Array.isArray(a.projects) && a.projects.length === 0),
        "My view's Overview did not ask the section read with mine",
      )
      expect(
        args.every((a) => a.mine === true),
        "My view's Overview named projects in a section read",
      )
      const mine = upcoming.locator(`[data-overview-milestone="${made.id}"]`)
      await loadUntil(upcoming, mine, made.name)
      // Your work: the task in Next, from the deployment's work read
      expect(
        sent.some((f) => addsQuery(f, WORK_QUERY)),
        "My view's Overview did not subscribe Your work",
      )
      const next = app.locator('[data-workspace-view] [data-ov-group="next"]')
      const own = next.locator(`[data-work-id="${task.id}"]`)
      const more = next.locator('[data-ov-more]:not([aria-disabled])')
      for (let press = 0; press < 100; press++) {
        expect(
          await until(async () => (await own.count()) > 0 || (await more.count()) > 0, 60_000),
          `Your work's Next neither showed ${task.key} nor offered Load more`,
        )
        if ((await own.count()) > 0) break
        await more.click()
      }
      expect(
        ((await own.textContent()) ?? '').includes(task.title),
        `Your work's row of ${task.key} does not name it`,
      )
      // the row shows first and M's name after it, once the project cache
      // has read the projects the section's answer names
      expect(
        await until(async () => (await mine.innerText()).includes(M.name), 30_000),
        `My view's row does not name ${M.name}`,
      )
      await restOk(w, 'DELETE', `/projects/${M.id}/milestones/${made.id}`)
      await mine.waitFor({ state: 'detached', timeout: 60_000 })
      return `showed ${made.name} in ${M.key}'s Upcoming and ${past.name} only once Past was expanded, from the deployment's section read, and in My view from a read with mine and no projects, with ${M.key}'s name, until it was deleted over REST, and ${task.key} in My view's Next from the deployment's work read`
    } finally {
      app.off('websocket', record)
      await rest(w, 'DELETE', `/projects/${M.id}/milestones/${past.id}`)
      await rest(w, 'DELETE', `/tasks/${task.key}`)
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
    }
  })
}

/** Deletes label `label` (its id, name and color, as a REST row or the
 *  label picker's row says) in the app, as Settings › Labels shows it in
 *  the home organization (P.removeLabel), and answers whether the server
 *  deleted it. It runs in the page through evaluate, so it names nothing
 *  outside itself. The store holds no label, so nothing waits for it. */
function removeLabelInApp(label) {
  return window.PLANNER.removeLabel(label.id, {
    orgId: window.PLANNER.homeOrg,
    name: label.name,
    color: label.color,
  })
}

/** The step that checks Settings › Labels (settingsLabelsCheck). */
export const LABELS_STEP = 'ui/settings-labels'

/** What Settings › Labels shows for the run's label on its one fixture
 *  task (settingsLabelsCheck): its count of active tasks, the sentence of
 *  its delete window, what New label says beside Add for a name a label
 *  holds, and the palette a new label's color comes from
 *  (src/lib/labelColors.ts LABEL_COLORS). */
export const LABELS_EXPECTED = {
  count: '1 active task',
  confirm:
    'Used by 1 active task. Deleting this label removes it from all tasks, including archived tasks. This cannot be undone.',
  taken: 'A label with that name already exists',
  palette: [
    '#6D7BF2',
    '#F0555D',
    '#2FBE7A',
    '#F2994A',
    '#A78BFA',
    '#4C9AFF',
    '#E3C55A',
    '#0891B2',
    '#BE123C',
    '#8A8F98',
  ],
}

/** Settings › Labels on the deployment's live batches (labels.settingsPage):
 *  the run makes `<tag> Label` over REST and puts it on its fixture task
 *  Alpha, then in the app the page reaches its ok state, a search for the
 *  label lists it alone, from the deployment's answer rather than kept in
 *  the page, with LABELS_EXPECTED.count. New label typed with the label's
 *  name in upper case keeps Add label off and says LABELS_EXPECTED.taken
 *  beside it once the deployment's answer of labels.picker names the label
 *  (`exact`), and typed with `<tag> Label made` turns Add on, whose new
 *  label GET /labels then lists with one of LABELS_EXPECTED.palette's
 *  colors, and which the step deletes in the app. A rename in place with
 *  Enter reaches GET /labels, and its delete window says
 *  LABELS_EXPECTED.confirm and deletes it, which GET /labels then no
 *  longer lists. A count reads Counting… only while a label count backfill
 *  runs on the deployment, and the step then fails with that reason. The
 *  sweep finds a label a failure left by its tag. It runs while the run's
 *  tasks are active. */
async function settingsLabelsCheck() {
  const w = run.creds.writeToken
  await check(LABELS_STEP, async () => {
    const label = await restOk(w, 'POST', '/labels', {
      name: `${run.tag} Label`,
      color: '#2563EB',
    })
    await restOk(w, 'PATCH', `/tasks/${run.t0.key}`, { add_labels: [label.id] })
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/org-labels`, {
      waitUntil: 'domcontentloaded',
    })
    await app.locator('[data-org-labels][data-labels-state="ok"]').waitFor({ timeout: 60_000 })
    const holds = await typeSearch(
      app.locator('[data-labels-search]'),
      label.name,
      'the Labels search',
    )
    const rows = app.locator('[data-org-labels] [data-label-row]')
    const row = app.locator(`[data-org-labels] [data-label-row="${label.id}"]`)
    expect(
      await until(
        async () => (await holds()) && (await rows.count()) === 1 && (await row.count()) === 1,
      ),
      `a search for ${label.name} does not list it alone`,
    )
    eq(await row.locator('[data-label-kept]').count(), 0, 'kept rows')
    const count = async () =>
      ((await row.locator('[data-label-count]').first().textContent()) ?? '').trim()
    expect(
      (await count()) !== 'Counting…',
      'the counts read Counting…, so a label count backfill runs on this deployment',
    )
    expect(
      await until(async () => (await count()) === LABELS_EXPECTED.count),
      `its count reads ${short(await count())}, not ${LABELS_EXPECTED.count}`,
    )
    // New label checks the typed name on the deployment's `exact`, in any
    // case, and keeps Add off while a label holds it
    const newName = app.locator('input[placeholder="New label name"]')
    const add = app.locator('button[data-label-add]')
    const nameCheck = app.locator('[data-label-name-check]')
    await newName.fill(label.name.toUpperCase())
    await app.locator('[data-label-name-check="taken"]').waitFor({ timeout: 30_000 })
    eq(((await nameCheck.textContent()) ?? '').trim(), LABELS_EXPECTED.taken, 'New label says')
    expect(await add.isDisabled(), 'Add label is on for a name a label holds')
    // a free name turns Add on, and the new label takes a palette color
    const madeName = `${run.tag} Label made`
    await newName.fill(madeName)
    expect(await until(async () => await add.isEnabled()), 'Add label stays off for a free name')
    await add.click()
    let made = null
    expect(
      await until(async () => {
        made =
          (await restRows(w, '/labels', 'labels', { search: run.tag })).find(
            (l) => l.name === madeName,
          ) ?? null
        return made !== null
      }),
      `GET /labels does not list ${madeName}`,
    )
    expect(
      LABELS_EXPECTED.palette.map((c) => c.toLowerCase()).includes(made.color.toLowerCase()),
      `${madeName} has ${made.color}, not a palette color`,
    )
    expect(
      await evaluate(app, removeLabelInApp, { id: made.id, name: made.name, color: made.color }),
      `the app could not delete ${madeName}`,
    )
    const renamed = `${run.tag} Label renamed`
    const name = row.locator('[data-label-name]')
    await name.fill(renamed)
    await name.press('Enter')
    expect(
      await until(async () =>
        (await restRows(w, '/labels', 'labels', { search: run.tag })).some(
          (l) => l.id === label.id && l.name === renamed,
        ),
      ),
      'GET /labels does not name it renamed',
    )
    await row.locator('[data-delete-label]').click()
    const window = app.locator('[data-modal-shell]')
    await window.waitFor({ timeout: 10_000 })
    eq(
      ((await window.locator('[data-label-delete-sentence]').textContent()) ?? '').trim(),
      LABELS_EXPECTED.confirm,
      'the delete window',
    )
    await window
      .locator('button')
      .filter({ hasText: /^Delete$/ })
      .click()
    expect(await until(async () => (await row.count()) === 0), 'its row did not go')
    expect(
      await until(
        async () =>
          !(await restRows(w, '/labels', 'labels', { search: run.tag })).some(
            (l) => l.id === label.id,
          ),
      ),
      'GET /labels still lists it',
    )
    return `found ${label.name} by search with ${LABELS_EXPECTED.count}, kept Add off for its name in upper case, made ${madeName} in a palette color, renamed ${label.name} in place and deleted it in its window`
  })
}

/** The step that checks the workspace's parts without the people and the
 *  catalog, and the reads that took their place (rosterPartsCheck). */
export const ROSTER_PARTS_STEP = 'ui/roster-parts'

/** The workspace parts no page subscribes from this release on
 *  (convex/workspace.ts): the root part carries the caller's own
 *  profiles, memberships and teams, and every other person, team and
 *  label is read by id or through a picker. */
export const REMOVED_PARTS = ['workspace:people', 'workspace:catalog']

/** The queries the step's menus read their rows from. */
export const ROSTER_READS = {
  teams: 'teams:picker',
  people: 'pickers:viewOwners',
  followers: 'pickers:taskFollowers',
  board: 'tasks:board',
}

/** The mutation that saves a person's view preferences (convex/prefs.ts
 *  save). */
const PREFS_SAVE_MUTATION = 'prefs:save'

/** Whether frame `text`, a message the page received on its sync socket,
 *  says the deployment ran the mutation of request `requestId`. */
export function tookMutation(text, requestId) {
  try {
    const message = JSON.parse(text)
    return (
      message?.type === 'MutationResponse' &&
      message.requestId === requestId &&
      message.success === true
    )
  } catch {
    return false
  }
}

/** The workspace without its people and catalog parts on the deployment,
 *  as Nora. A fresh load of M's Board passes no subscription of
 *  REMOVED_PARTS on its sync socket, and the store holds Nora's own seats
 *  alone (P.users). Team sync's scope menu finds the run's team by its
 *  tag through teams.picker, a pick names it on the trigger, and the
 *  agenda answers for its scope. M's Board's Assignee menu lists the
 *  owners of M's tasks alone, through pickers.viewOwners: the step makes
 *  one task in Alpha that Nora holds, which goes with the run's project,
 *  and the menu finds her and not OWNER_PICKERS_PERSON, who holds none
 *  there. A pick sends the Board's read with Nora's id in its owners, and
 *  the filter's × clears it.
 *  The follower Add list offers only people who see the task's project,
 *  so the step gives him Viewer on Alpha, run.t0's sub-project, which the
 *  run otherwise shares with its agents alone, and run.t0's follower
 *  popover finds him by his name, since no read gives the run his
 *  address, under + Add through pickers.taskFollowers and closes
 *  without adding anyone. The grant goes once the follower half is done,
 *  and a failure clears the filter and Team sync's scope in a `finally`.
 *  There a grant the step may have left goes as a check of its own
 *  (`ui/roster-parts/revoke`), so the run counts a grant it could not
 *  remove among its failures. It writes that one task. It runs before the
 *  run archives M, and needs a backend from this release on. */
async function rosterPartsCheck() {
  const w = run.creds.writeToken
  const { M, A } = run.projects
  await check(ROSTER_PARTS_STEP, async () => {
    expect(run.team, 'the run made no team')
    expect(Number.isInteger(M.num), 'the run project has no number')
    const leo = (await restRows(w, '/users', 'users', { search: OWNER_PICKERS_PERSON })).find(
      (u) => u.name === OWNER_PICKERS_PERSON,
    )
    expect(leo, `the organization has no ${OWNER_PICKERS_PERSON}`)
    const team = await restOk(w, 'GET', `/teams/${run.team.id}`)
    const sent = []
    const answers = []
    const record = (ws) => {
      ws.on('framesent', (frame) => sent.push(String(frame.payload)))
      ws.on('framereceived', (frame) => answers.push(String(frame.payload)))
    }
    app.on('websocket', record)
    const board = `${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`
    let filtered = false
    let scoped = false
    let granted = false
    let earlier = null
    let unrestored = false
    let releasePrefs = () => {}
    // The pick below is saved as Nora's own and the run deletes its team,
    // so her earlier pick goes back, or none where she had none.
    const restorePick = async () => {
      const from = sent.length
      const answeredFrom = answers.length
      await evaluate(
        app,
        (scope) => window.PLANNER.saveUINow({ teamSyncScope: scope ?? undefined }),
        earlier,
      )
      // Request ids start again with each page, so only answers received
      // since this save count. A save of the pick itself can go out again
      // after a reconnect, so a save is found by the scope it holds, and
      // the app sends a refused save again, so any of them may be taken.
      const taken = () => {
        const requests = sent
          .slice(from)
          .filter((f) => {
            const args = sentMutation(f, PREFS_SAVE_MUTATION)
            return (
              args?.profile_id === run.nora.id && (args.prefs?.teamSyncScope ?? null) === earlier
            )
          })
          .map((f) => mutationRequest(f, PREFS_SAVE_MUTATION))
        return answers
          .slice(answeredFrom)
          .some((f) => requests.some((request) => tookMutation(f, request)))
      }
      expect(
        await until(async () => taken(), 30_000),
        "the deployment did not save Nora's earlier Team sync scope again",
      )
      unrestored = false
    }
    try {
      // a fresh load subscribes neither removed part, and the store holds
      // Nora's own seats alone
      await app.goto(board, { waitUntil: 'domcontentloaded' })
      const root = app.locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
      await root.waitFor({ timeout: 60_000 })
      for (const part of REMOVED_PARTS)
        eq(sent.filter((f) => addsQuery(f, part)).length, 0, `the load subscribed ${part}`)
      const seats = await evaluate(app, () => ({
        users: window.PLANNER.users.map((u) => u.id).sort(),
        mine: [...window.PLANNER.myProfileIds].sort(),
      }))
      same(seats.users, seats.mine, "the store's people")

      // the Board's Assignee menu lists the owners of M's tasks alone: a
      // person who holds one, whom a pick sends the Board's read for, and
      // not Leo, who holds none there
      const held = await restOk(w, 'POST', '/tasks', {
        project: A.id,
        title: `${run.tag} roster holder`,
        status: 'todo',
        assignee_id: run.nora.id,
      })
      run.created.push(held)
      eq(held.assignee_id, run.nora.id, "the task's assignee")
      const holder = await restOk(w, 'GET', `/users/${run.nora.id}`)
      // the Board was loaded before the task, so the menu reads after it
      await app.locator('[data-filter-assignee-menu]').first().click()
      const search = app.locator('[data-filter-assignee-search]')
      await search.fill(holder.name)
      const choice = app.locator(`[data-filter-assignee="${holder.id}"]`).first()
      await choice.waitFor({ timeout: 30_000 })
      eq(sent.filter((f) => addsQuery(f, ROSTER_READS.people)).length > 0, true, 'the menu read')
      const nobody = await typeSearch(search, OWNER_PICKERS_PERSON, "the Assignee menu's search")
      const noMatch = app.getByText('No matching people.').first()
      expect(
        await until(
          async () =>
            (await nobody()) && (await choice.count()) === 0 && (await noMatch.isVisible()),
          30_000,
        ),
        `the Assignee menu does not answer No matching people for ${OWNER_PICKERS_PERSON}`,
      )
      eq(
        await app.locator(`[data-filter-assignee="${leo.id}"]`).count(),
        0,
        `${leo.name} is listed`,
      )
      await search.fill(holder.name)
      await choice.waitFor({ timeout: 30_000 })
      const before = sent.length
      await choice.click()
      filtered = true
      expect(
        await until(async () =>
          sent
            .slice(before)
            .some(
              (f) => addsQueryFor(f, ROSTER_READS.board, holder.id) || isOneShotFor(f, holder.id),
            ),
        ),
        `the Board did not read ${holder.name}'s tasks`,
      )
      await app.keyboard.press('Escape')
      await app.locator('[data-filter-x="assignee"]').first().click()
      filtered = false
      await app.locator('[data-filter-x="assignee"]').first().waitFor({ state: 'detached' })

      // run.t0's follower popover finds Leo by his name under + Add, once
      // he sees Alpha
      // the removal duty starts before the grant is sent, so a grant the
      // server committed whose answer was lost goes too
      granted = true
      const grant = await restOk(w, 'PUT', `/projects/${A.id}/access/users/${leo.id}`, {
        level: 'viewer',
      })
      eq(grant.level, 'viewer', `${leo.name}'s level on ${A.key}`)
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${run.t0.key.toLowerCase()}`, {
        waitUntil: 'domcontentloaded',
      })
      await app.locator('[role="dialog"] [data-task-title]').waitFor({ timeout: 60_000 })
      await app.locator('[data-task-subscribe]').first().click()
      await app.locator('[data-task-subscriber-add-open]').first().click()
      const follower = await typeSearch(
        app.locator('[data-task-subscriber-search]').first(),
        leo.name,
        "the follower popover's search",
      )
      const addLeo = app.locator(`[data-task-subscriber-add="${leo.id}"]`).first()
      expect(
        await until(async () => (await follower()) && (await addLeo.isVisible()), 30_000),
        `+ Add does not list ${leo.name} for a search of ${leo.name}`,
      )
      await app.keyboard.press('Escape')
      await app.keyboard.press('Escape')
      // a refused removal fails the step, so Leo never keeps Viewer on
      // Alpha through the later steps
      await restOk(w, 'DELETE', `/projects/${A.id}/access/users/${leo.id}`)
      granted = false

      // Team sync's scope menu finds the run's team by its tag on the
      // server, and a pick names it and reads its agenda
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/sync/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
      await app
        .locator('[data-workspace-view] [data-sync-page][data-sync-state="ok"]')
        .waitFor({ timeout: 60_000 })
      await app.locator('[data-sync-scope-trigger]').first().click()
      const scopeHolds = await typeSearch(
        app.locator('[data-sync-scope-search]').first(),
        run.tag,
        "Team sync's scope search",
      )
      const pick = app.locator(`[data-sync-scope-choice="team:${team.id}"]`).first()
      expect(
        await until(async () => (await scopeHolds()) && (await pick.isVisible()), 30_000),
        `Team sync's scope menu does not list ${team.name} for the run tag`,
      )
      eq(sent.filter((f) => addsQuery(f, ROSTER_READS.teams)).length > 0, true, 'the scope read')
      // held from the read of her earlier scope until it is saved again, so
      // no other page loads the app meanwhile, reads the run's team as her
      // scope and saves it after the restore
      releasePrefs = await claim('holds', [SHARED.prefs])
      earlier = await evaluate(app, () => window.PLANNER.loadUI().teamSyncScope ?? null)
      // a saved team that no longer exists is no scope to put back
      const savedTeam = /^team:(.+)$/.exec(earlier ?? '')?.[1]
      if (savedTeam) {
        const found = await rest(w, 'GET', `/teams/${encodeURIComponent(savedTeam)}`)
        if (found.status === 404) earlier = null
        else eq(found.status, 200, "the read of Nora's saved Team sync team")
      }
      const picked = sent.length
      await pick.click()
      scoped = true
      unrestored = true
      expect(
        await until(
          async () =>
            ((await app
              .locator('[data-sync-scope-trigger]')
              .first()
              .getAttribute('data-sync-scope-trigger')) ?? '') === team.name,
        ),
        `the trigger does not name ${team.name}`,
      )
      expect(
        await until(async () =>
          sent.slice(picked).some((f) => addsQueryFor(f, AGENDA_QUERY, team.id)),
        ),
        "the agenda was not read for the team's scope",
      )
      await restorePick()
      return `loaded ${M.key}'s Board without ${REMOVED_PARTS.join(' or ')} and with Nora's own seats alone, found ${holder.name}, who holds a task there, and not ${leo.name} in its Assignee menu, ${leo.name} by his name in ${run.t0.key}'s follower popover, and found ${team.name} by its tag in Team sync's scope menu`
    } finally {
      // a failure leaves the Board's filter and Team sync's scope as they
      // were: the filter's × on M's Board, and M's meeting by its address
      if (filtered)
        await app
          .goto(board, { waitUntil: 'domcontentloaded' })
          .then(() => app.locator('[data-filter-x="assignee"]').first().click({ timeout: 30_000 }))
          .catch(() => {})
      // a scope the step could not put back goes as a check of its own, so
      // the run counts it among its failures, and also after a signal, as
      // the run's cleanup then deletes the team the scope names
      if (unrestored)
        await check(
          `${ROSTER_PARTS_STEP}/restore`,
          async () => {
            await restorePick()
            return "saved Nora's earlier Team sync scope again after the step failed"
          },
          { afterSignal: true },
        )
      await releasePrefs()
      if (scoped)
        await app
          .goto(`${cfg.appOrigin}/app/${ORG_SLUG}/sync/p/${M.num}`, {
            waitUntil: 'domcontentloaded',
          })
          .catch(() => {})
      app.off('websocket', record)
      // a grant the step may have left goes as a check of its own, so the
      // run counts a grant it could not remove among its failures. A
      // removal of a grant that is not there answers 200, removed false
      if (granted)
        await check(`${ROSTER_PARTS_STEP}/revoke`, async () => {
          const r = await restOk(w, 'DELETE', `/projects/${A.id}/access/users/${leo.id}`)
          return r.removed
            ? `removed ${leo.name}'s Viewer grant on ${A.key} after the step failed`
            : `${leo.name} held no grant on ${A.key} after the step failed`
        })
    }
  })
}

/** Whether frame `text` the page sent is a one-shot read that names
 *  `id`, as the Board's read goes when its subscription is already open
 *  with other arguments. */
function isOneShotFor(text, id) {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return false
  }
  return message?.type === 'Query' && JSON.stringify(message.args ?? '').includes(id)
}

/** The step that checks Settings › Teams and a team's page
 *  (settingsTeamsCheck). */
export const TEAMS_STEP = 'ui/settings-teams'

/** What Settings › Teams and the run's team page say of its members
 *  (settingsTeamsCheck): none, and the Standard agent alone. */
export const TEAMS_EXPECTED = { none: '0 members', one: '1 member' }

/** Settings › Teams and a team's page on the deployment's reads
 *  (teams.settingsPage, get, members and addable): the run makes
 *  `<tag> Settings team` over REST, a team with no shares, so no removal
 *  window opens. In the app Settings › Teams reaches its ok state, and a
 *  search for the team's full name lists its row with TEAMS_EXPECTED.none,
 *  from the deployment's answer rather than kept in the page; `<tag> team`
 *  is listed too while it lives, so the step looks for its own row. On the
 *  team's page Add member's search finds the Standard agent and Add adds
 *  them, which GET /teams/{id} then counts and its members page holds, and
 *  the page's count line and the list's row read TEAMS_EXPECTED.one. It
 *  renames the team in place, which GET /teams/{id} names, removes the
 *  agent with two presses and no window, which leaves a count of 0, and
 *  deletes the team from the list with two presses, after which GET
 *  /teams/{id} answers 404. The sweep finds a team a failure left by its
 *  tag. It needs a backend from the release whose app reads the team
 *  pages from the server or later.
 *  Against an older one Settings › Teams cannot load, and the step fails
 *  waiting for its ok state. */
async function settingsTeamsCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  await check(TEAMS_STEP, async () => {
    const team = await restOk(w, 'POST', '/teams', { name: `${run.tag} Settings team` })
    const text = async (locator) => ((await locator.first().textContent()) ?? '').trim()
    const summary = () => restOk(w, 'GET', `/teams/${team.id}`)
    /** Settings › Teams searched for `name`, and the run's team's row. */
    const listed = async (name) => {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/org-teams`, {
        waitUntil: 'domcontentloaded',
      })
      await app.locator('[data-org-teams][data-teams-state="ok"]').waitFor({ timeout: 60_000 })
      // the list keeps its first teams until the search rests, and the
      // presses that follow land in the answer
      await searchAnswered(
        app.locator('[data-teams-search]'),
        name,
        app.locator('[data-org-teams] [data-team-row]'),
        'the Teams search',
      )
      const row = app.locator(`[data-org-teams] [data-team-row="${team.id}"]`)
      expect(
        await until(async () => (await row.count()) === 1),
        `a search for ${name} does not list it`,
      )
      eq(await row.locator('[data-team-kept]').count(), 0, 'kept rows')
      return row
    }
    /** The run's team's page, opened from its row in the list. The page
     *  carries its state mark as soon as a press opens it. */
    const opened = async (row) => {
      await pressFor(
        row.locator('[data-team-open]'),
        async () => (await app.locator('[data-team-settings-state]').count()) > 0,
        "the team's page did not open from its row",
      )
      await app.locator('[data-team-settings-state="ok"]').waitFor({ timeout: 60_000 })
      await app
        .locator('[data-team-members][data-team-members-state="ok"]')
        .waitFor({ timeout: 60_000 })
    }
    let row = await listed(team.name)
    expect(
      await until(
        async () => (await text(row.locator('[data-team-count]'))) === TEAMS_EXPECTED.none,
      ),
      `its count reads ${short(await text(row.locator('[data-team-count]')))}, not ${TEAMS_EXPECTED.none}`,
    )
    await opened(row)
    await app.locator('[data-team-member-picker]').click()
    await pressSearched(
      app.locator('[data-team-member-picker-search]'),
      std.name,
      app.locator('[data-team-member-choice]'),
      app.locator(`[data-team-member-choice="${std.id}"]`),
    )
    await app.locator('[data-team-member-add]').click()
    expect(
      await until(async () => (await summary()).member_count === 1),
      'GET /v1/teams/{id} does not count the agent',
    )
    expect(
      (await restRows(w, `/teams/${team.id}/members`, 'members')).some((m) => m.id === std.id),
      'its members page does not hold the agent',
    )
    const line = app.locator('[data-team-member-count]')
    expect(
      await until(async () => (await text(line)) === TEAMS_EXPECTED.one),
      `its page's count reads ${short(await text(line))}, not ${TEAMS_EXPECTED.one}`,
    )
    row = await listed(team.name)
    expect(
      await until(
        async () => (await text(row.locator('[data-team-count]'))) === TEAMS_EXPECTED.one,
      ),
      `its row's count reads ${short(await text(row.locator('[data-team-count]')))}, not ${TEAMS_EXPECTED.one}`,
    )
    await opened(row)
    const renamed = `${run.tag} Settings team renamed`
    const name = app.locator('input[aria-label="Team name"]')
    await name.fill(renamed)
    await name.press('Enter')
    expect(
      await until(async () => (await summary()).name === renamed),
      'GET /v1/teams/{id} does not name it renamed',
    )
    const member = app.locator(`[data-settings-team-member="${std.id}"]`)
    await confirmTwice(
      member.locator('[data-team-member-remove]'),
      member.locator('[data-team-member-remove][aria-label="Click again to confirm"]'),
    )
    expect(
      await until(async () => (await summary()).member_count === 0),
      'GET /v1/teams/{id} still counts the agent',
    )
    eq(await app.locator('[data-access-removal]').count(), 0, 'removal windows')
    row = await listed(renamed)
    await confirmTwice(
      row.locator('[data-team-delete]'),
      row.locator('[data-team-delete][aria-label="Click again to delete this team"]'),
    )
    expect(
      await until(async () => (await rest(w, 'GET', `/teams/${team.id}`)).status === 404),
      'GET /v1/teams/{id} still answers the team',
    )
    return `found ${team.name} by search with ${TEAMS_EXPECTED.none}, added ${std.name} through Add member to ${TEAMS_EXPECTED.one}, renamed it, removed the agent and deleted it from the list`
  })
}

/** The step that checks Settings › Users (settingsUsersCheck). */
export const SETTINGS_USERS_STEP = 'ui/settings-users'

/** What Settings › Users and the creators line say (settingsUsersCheck),
 *  the end of a search that matches nobody and the creators line's
 *  sentence after the names, as the pages word them. */
export const SETTINGS_USERS_EXPECTED = {
  none: 'No people match.',
  creators: ' can create projects.',
}

/** The creators line's names for `creators` in name order, as
 *  src/lib/projectCreators.ts creatorPhrase words them. That is up to three
 *  in full, else the first two and the others counted exactly up to 100,
 *  with the agents among them, and past 100 "and more than 100 others". */
export function creatorsLine(creators) {
  const name = (c) => (c.kind === 'agent' ? `${c.name} (agent)` : c.name)
  if (creators.length <= 3)
    return creators
      .map(name)
      .map((n, i) => (i === 0 ? n : `${i === creators.length - 1 ? ' and ' : ', '}${n}`))
      .join('')
  const counted = creators.slice(2, 102)
  const agents = counted.filter((c) => c.kind === 'agent').length
  const word = (n) => `${n} agent${n === 1 ? '' : 's'}`
  const tail =
    creators.length > 102
      ? agents === 0
        ? ` and more than ${counted.length} others`
        : ` and more than ${counted.length} others, including at least ${word(agents)},`
      : agents === 0
        ? ` and ${counted.length} more`
        : agents === counted.length
          ? ` and ${word(agents)}`
          : ` and ${counted.length} more, including ${word(agents)},`
  return `${name(creators[0])}, ${name(creators[1])}${tail}`
}

/** The ways the creators line may start under Selected users, given the
 *  active admins in name order. The line names the admins first, and REST
 *  does not say which standard users were chosen, so only the admins it
 *  names are known, the first two, joined as creatorPhrase joins them
 *  whatever follows. One admin starts "A can create", "A and " or "A, ";
 *  two start "A and B can create" or "A, B and "; more start "A, B and ". */
export function selectedCreatorsStarts(admins) {
  const [first, second] = admins.map((a) => a.name)
  if (first === undefined) return []
  if (second === undefined)
    return [`${first}${SETTINGS_USERS_EXPECTED.creators}`, `${first} and `, `${first}, `]
  return [
    `${first}, ${second} and `,
    ...(admins.length === 2 ? [`${first} and ${second}${SETTINGS_USERS_EXPECTED.creators}`] : []),
  ]
}

/** Settings › Users and Organization › General on the deployment's reads
 *  (people.settingsPage, tokens.agentKeys and orgs.projectCreators). As
 *  Nora the page reaches its ok state, and a search for the run's Standard
 *  agent by its full name lists it alone, with the fingerprint of its
 *  named key, its only active key once the run revoked its Default key,
 *  from the deployment's one-shot key read; its key panel lists that key.
 *  Then Organization › General's creators line names and counts what GET
 *  /v1/users implies for the fixture's setting, the active admins and,
 *  under Standard users, every active standard user, each in name order,
 *  agents marked. REST does not carry the per-user right, so under
 *  Selected users the step checks the admins the line names, the first
 *  two (selectedCreatorsStarts), and says so. It runs after the run
 *  revoked the Default key, while the run's agents hold their keys, and
 *  needs a backend from the release whose app reads Settings › Users from the
 *  server; against an older one the page cannot load and the step fails
 *  waiting for it. */
async function settingsUsersCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  const named = run.creds.stdKey
  await check(SETTINGS_USERS_STEP, async () => {
    await openUsers()
    await searchUsers(std.name)
    const rows = app.locator('[data-org-users] [data-users-page-row]')
    eq(await rows.count(), 1, 'rows for a search of the run’s Standard agent')
    eq(await rows.first().getAttribute('data-user-row'), std.id, 'the row found')
    const fingerprint = `${named.secret.slice(0, 7)}...${named.secret.slice(-5)}`
    const line = app.locator(`[data-agent-keyline="${std.id}"]`)
    expect(
      await until(async () => ((await line.textContent()) ?? '').trim() === fingerprint),
      `its key line reads ${short(((await line.textContent()) ?? '').trim())}, not ${fingerprint}`,
    )
    const panel = await openAgentKeys(std)
    await panel.getByText(named.name, { exact: true }).waitFor()

    const setting = await evaluate(app, () => window.PLANNER.org.projectCreators)
    const users = await restRows(w, '/users', 'users')
    const admins = users.filter((u) => u.org_role === 'admin' && u.active)
    const standard = users.filter((u) => u.org_role === 'user' && u.active)
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/org-general`, {
      waitUntil: 'domcontentloaded',
    })
    const summary = app.locator('[data-project-creators-summary]')
    expect(
      await until(async () => (await summary.getAttribute('data-creators-state')) === 'ok', 45_000),
      `the creators line reads ${short(((await summary.textContent()) ?? '').trim())}`,
    )
    const text = ((await summary.textContent()) ?? '').trim()
    if (setting === 'selected') {
      const starts = selectedCreatorsStarts(admins)
      expect(
        starts.some((start) => text.startsWith(start)),
        `the line ${short(text)} does not start with the admins it names, ${short(starts.join(' or '))}`,
      )
      return `found ${std.name} alone with its key ${fingerprint}, and under Selected users checked the admins the creators line names, which is all REST can check`
    }
    const creators = setting === 'admins' ? admins : [...admins, ...standard]
    const want = `${creatorsLine(creators)}${SETTINGS_USERS_EXPECTED.creators}`
    expect(text.startsWith(want), `the line reads ${short(text)}, not ${short(want)}`)
    return `found ${std.name} alone with its key ${fingerprint}, and the creators line names ${creators.length} creators as GET /v1/users implies`
  })
}

/** The step that checks the removal window (removalWindowCheck). */
export const REMOVAL_STEP = 'ui/removal-window'

/** What the removal window shows and presses (removalWindowCheck): the
 *  submit button once Reassign is chosen, and the picker button's name for
 *  the person the run chooses. */
export const REMOVAL_EXPECTED = {
  submit: 'Reassign and remove',
  chosen: (name) => `New assignee: ${name}`,
}

/** The read of the removal window's Reassign picker
 *  (convex/accessRemovals.ts reassignChoices), whose answer for a search
 *  the step waits for. */
export const REASSIGN_PEOPLE_QUERY = 'accessRemovals:reassignChoices'

/** The removal window on the deployment's answers (accessRemovals.preview
 *  and reassignChoices): the run makes `<tag> Removal` under its second
 *  project N over REST, gives the Standard agent a User grant there and a To
 *  Do task, then in the app presses the agent's Remove in that sub-project's
 *  access editor. The window must list the task's key and title from the
 *  preview; the step chooses Reassign, searches the picker for Nora's name,
 *  waits for the deployment's answer to that search (REASSIGN_PEOPLE_QUERY),
 *  whose rows must all name her, since she can be the only person the picker
 *  opens with, chooses her and presses REMOVAL_EXPECTED.submit, which must
 *  close the window. Over REST the task must then be Nora's and the
 *  sub-project must hold no grant for the agent. Not under M, where the
 *  agent's Viewer grant keeps its sight of every sub-project, so the removal
 *  would take no task out of sight and open no window. Without an N it makes
 *  a tagged top-level project of its own (run.projects.R), which the cleanup
 *  deletes and the sweep finds by its tag. The task goes to run.created. It
 *  runs while the run's projects are active, and needs a backend from the
 *  release of the removal window or later. Against
 *  an older one the press cannot read the preview, so the window never opens
 *  and the step fails waiting for it. */
async function removalWindowCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  await check(REMOVAL_STEP, async () => {
    let parent = run.projects.N
    if (!parent) {
      parent = await restOk(w, 'POST', '/projects', { name: `${run.tag} removal project` })
      run.projects.R = parent
    }
    const sub = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Removal`,
      parent: parent.id,
    })
    await restOk(w, 'PUT', `/projects/${sub.id}/access/users/${std.id}`, { level: 'user' })
    const t = await restOk(w, 'POST', '/tasks', {
      project: sub.id,
      title: `${run.tag} removal window`,
      status: 'todo',
      assignee_id: std.id,
    })
    run.created.push(t)
    eq(t.assignee_id, std.id, "the task's assignee")
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/project/${sub.num}`, {
      waitUntil: 'domcontentloaded',
    })
    const remove = app.locator(
      `[data-project-access-user="${std.id}"] [data-project-access-remove]`,
    )
    await remove.waitFor({ timeout: 60_000 })
    await remove.click()
    const dialog = app.locator('[data-modal-shell] [data-access-removal]')
    await dialog.waitFor({ timeout: 60_000 })
    const row = dialog.locator(`[data-access-removal-task="${t.id}"]`)
    expect(await until(async () => (await row.count()) === 1), `the window does not list ${t.key}`)
    const listed = ((await row.textContent()) ?? '').trim()
    expect(listed.includes(t.key) && listed.includes(t.title), `the row reads ${short(listed)}`)
    await dialog.locator('[data-access-removal-reassign] input[type="radio"]').check()
    const picker = dialog.locator('[data-reassign-to]')
    await picker.click()
    // the picker opens on the people who could take the task, who can be
    // Nora alone, so it waits for the server's answer to her name
    await pressSearched(
      app.locator('[data-reassign-search]'),
      run.nora.name,
      // the people; the row that names no one stays whatever the search
      app.locator('[data-reassign-choice]:not([data-reassign-choice=""])'),
      app.locator(`[data-reassign-choice="${run.nora.id}"]`),
      {
        query: REASSIGN_PEOPLE_QUERY,
        // the picker's Loading people and held lines
        busy: app.locator('[data-reassign-people] [role="status"]'),
      },
    )
    expect(
      await until(
        async () =>
          (await picker.getAttribute('aria-label')) === REMOVAL_EXPECTED.chosen(run.nora.name),
      ),
      `the picker does not name ${run.nora.name}`,
    )
    await app
      .locator('[data-modal-shell] button')
      .filter({ hasText: new RegExp(`^${REMOVAL_EXPECTED.submit}$`) })
      .click()
    expect(
      await until(async () => (await dialog.count()) === 0, 30_000),
      'the window did not close',
    )
    expect(
      await until(
        async () => (await restOk(w, 'GET', `/tasks/${t.key}`)).assignee_id === run.nora.id,
      ),
      `${t.key} is not ${run.nora.name}'s`,
    )
    const grants = (await projectGrants(w, sub.id, 'users')).map((g) => g.id)
    expect(!grants.includes(std.id), `${sub.name} still holds a grant for the agent`)
    return `removed the agent's grant on ${sub.name} in the window from the preview, which listed ${t.key}, and handed it to ${run.nora.name} through the picker`
  })
}

/** The step that checks a refused move names who blocks it
 *  (moveBlockersCheck). */
export const MOVE_BLOCKERS_STEP = 'ui/move-blockers'

/** What a move's refusal says after the name of the one person who blocks
 *  it through one subtask the move carries (convex/model/issues.ts
 *  moveSubtreeHolderRule). The sentence starts with the person's name,
 *  whose first letter the app's toast capitalizes. */
export const moveRefusalTail = (key) =>
  ` (on ${key}) cannot edit that sub-project; change who works on that subtask first, or move the task once they can edit that sub-project`

/** A move that would carry a subtask to a sub-project where someone
 *  working on it cannot work is refused with that person's name and the
 *  subtask's ID, over REST, MCP and in the app. A subtask stays in its
 *  parent's sub-project, so every move carries the subtasks. The run makes
 *  two sub-projects of its own under its second project, as
 *  ui/removal-window does, gives its Standard agent Edit on the first
 *  alone, and puts a task there with a subtask the agent holds. Moving the
 *  task to the second sub-project, where the agent has no Edit, answers
 *  moveRefusalTail after the agent's name over REST (400) and MCP, and the
 *  task window's Move window, with the second sub-project found by its
 *  name in the picker, toasts the same sentence and leaves the task where
 *  it is. Once the agent has Edit on the second sub-project the same move
 *  passes and carries the subtask there. The tasks go to run.created and
 *  the sub-projects with their project. It notifies only the run's own
 *  agent, runs while the run's projects are active, and needs a backend
 *  from the release after v0.1.168 on; an older one moves the task within
 *  its project alone and refuses with another sentence, so the step fails
 *  on the sentence. */
async function moveBlockersCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  await check(MOVE_BLOCKERS_STEP, async () => {
    let parent = run.projects.N ?? run.projects.R
    if (!parent) {
      parent = await restOk(w, 'POST', '/projects', { name: `${run.tag} move project` })
      run.projects.R = parent
    }
    const from = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Move from`,
      parent: parent.id,
    })
    const to = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Move to`,
      parent: parent.id,
    })
    await restOk(w, 'PUT', `/projects/${from.id}/access/users/${std.id}`, { level: 'user' })
    const top = await restOk(w, 'POST', '/tasks', {
      project: from.id,
      title: `${run.tag} move refused`,
      status: 'todo',
    })
    run.created.push(top)
    const below = await restOk(w, 'POST', '/tasks', {
      project: from.id,
      title: `${run.tag} move blocker`,
      status: 'todo',
      parent: top.key,
      assignee_id: std.id,
    })
    run.created.push(below)
    const sentence = `${std.name}${moveRefusalTail(below.key)}`
    await restRefusal(w, 'PATCH', `/tasks/${top.key}`, { project: to.id }, 400, sentence)
    eq(
      await toolRefusal(w, 'update_task', { ref: top.key, project: to.id }),
      sentence,
      "update_task's refusal",
    )
    // the task window's Move window, with the destination found by its name
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${top.key.toLowerCase()}`, {
      waitUntil: 'domcontentloaded',
    })
    await app.locator('[role="dialog"] [data-task-title]').waitFor({ timeout: 60_000 })
    await app.getByRole('button', { name: 'Task actions', exact: true }).click()
    await app.getByText('Move to sub-project…', { exact: true }).click()
    await app.locator('[data-modal-shell] [data-target-picker]').waitFor({ timeout: 30_000 })
    await pressSearched(
      app.locator('[data-modal-shell] [data-target-search]'),
      to.name,
      app.locator('[data-modal-shell] [data-target]'),
      app.locator(`[data-modal-shell] [data-target="${to.id}"]`),
    )
    const move = app
      .locator('[data-modal-shell]')
      .getByRole('button', { name: 'Move', exact: true })
    expect(
      await until(async () => await move.isEnabled(), 60_000),
      `Move stayed off for ${to.name}`,
    )
    await move.click()
    const toast = app.locator(`.${TOAST_HOST}`).getByText(moveRefusalTail(below.key))
    await toast.first().waitFor({ timeout: 60_000 })
    const said = ((await toast.first().textContent()) ?? '').trim()
    expect(said.toLowerCase().startsWith(sentence.toLowerCase()), `the toast reads ${short(said)}`)
    eq(
      (await restOk(w, 'GET', `/tasks/${top.key}`)).project_id,
      from.id,
      "the refused task's project",
    )
    // once the agent edits the destination, the same move passes and the
    // subtask comes along
    await restOk(w, 'PUT', `/projects/${to.id}/access/users/${std.id}`, { level: 'user' })
    const moved = await restOk(w, 'PATCH', `/tasks/${top.key}`, { project: to.id })
    eq(moved.project_id, to.id, "the moved task's project")
    const carried = await restOk(w, 'GET', `/tasks/${below.key}`)
    eq(carried.project_id, to.id, "the carried subtask's project")
    eq(carried.parent_id, top.id, "the carried subtask's parent")
    return `moving ${top.key} to ${to.name} named ${std.name} and ${below.key} over REST, MCP and in the Move window's toast, and passed with ${below.key} once the agent could edit it`
  })
}

/** Chooses project `id` in the shared project picker that `trigger`
 *  opens, found by searching `name` (src/components/ProjectPicker.tsx). A
 *  picker of one project (`many` false, Search in) closes on the pick; one
 *  of several stays open, so Escape, in its emptied field, closes it. A
 *  picker of several that holds the project already, as Archived tasks
 *  does when it opens on the project of the scope behind Settings, keeps
 *  it, since a press would take it off. */
async function pickProject(trigger, name, id, many = true) {
  await settledPicker(trigger)
  await trigger.click()
  const field = app.locator('[data-project-picker-search]')
  await field.waitFor({ timeout: 30_000 })
  const holds = await typeSearch(field, name, "the project picker's search")
  const row = app.locator(`[data-project-pick="${id}"]`)
  expect(
    await until(async () => (await holds()) && (await row.isVisible()), 30_000),
    `the project picker does not list project ${id} for a search of ${name}`,
  )
  if (!many || (await row.getAttribute('aria-checked')) !== 'true') await row.click()
  if (many) {
    await field.fill('')
    await field.press('Escape')
  }
  await field.waitFor({ state: 'detached', timeout: 10_000 })
}

/** Waits until the project picker `trigger` names its pick rather than
 *  Loading…, which it reads while the page it is on resolves the project
 *  it opened on, so a row's checked state read after it is the page's
 *  own. */
async function settledPicker(trigger) {
  expect(
    await until(async () => (await trigger.getAttribute(PICKER_EXPECTED.busy)) === null, 30_000),
    'the project picker still reads Loading…',
  )
}

/** The step that checks a project's Settings page (projectSettingsCheck). */
export const PROJECT_SETTINGS_STEP = 'ui/project-settings'

/** What the project's Settings page saves (projectSettingsCheck): the
 *  team's level after its role select, Nora's grant through the picker and
 *  the Review time typed. */
export const PROJECT_SETTINGS_EXPECTED = { team: 'viewer', nora: 'user', reviewHours: 3 }

/** A project's Settings page on the deployment's reads
 *  (projectSettings.get, users, teams and candidates): the run makes
 *  `<tag> Settings` under its second project N over REST (or the removal
 *  step's R), led by the Standard agent, whose user role may lead, and
 *  shares it with the run's team at User. In the app it opens the
 *  sub-project's Settings page, waits for the team's row from the server's
 *  list and sets its role to Viewer, opens the Add team or user picker,
 *  searches it for Nora's name, picks her, an organization admin who is
 *  not the lead, chooses User and presses + Add, waits for her row, and
 *  types 3 into Review time and leaves it. Over REST the share must then be
 *  Viewer, Nora's grant User and the review time 3, so the writes went out
 *  with `expected` values the deployment accepted. The sub-project goes
 *  with its parent in the cleanup, and the sweep finds it by its tag. It
 *  needs the run's team, and a backend from v0.1.102 on, which answers the
 *  reads. */
async function projectSettingsCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  await check(PROJECT_SETTINGS_STEP, async () => {
    const team = run.team
    expect(team, 'the run has no team to share the sub-project with')
    let parent = run.projects.N ?? run.projects.R
    if (!parent) {
      parent = await restOk(w, 'POST', '/projects', { name: `${run.tag} settings project` })
      run.projects.R = parent
    }
    const sub = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Settings`,
      parent: parent.id,
      lead_id: std.id,
    })
    eq(sub.lead_id, std.id, "the sub-project's lead")
    await restOk(w, 'PUT', `/projects/${sub.id}/access/teams/${team.id}`, { level: 'user' })
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/project/${sub.num}`, {
      waitUntil: 'domcontentloaded',
    })
    // the team's level, from the server's list
    const teamRole = app.locator(`[data-project-team-role="${team.id}"]`)
    await teamRole.waitFor({ timeout: 60_000 })
    await teamRole.selectOption(PROJECT_SETTINGS_EXPECTED.team)
    expect(
      await until(
        async () =>
          !(await teamRole.isDisabled()) &&
          (await teamRole.inputValue()) === PROJECT_SETTINGS_EXPECTED.team,
        30_000,
      ),
      "the team's level did not settle on Viewer",
    )
    // Nora, offered by the server's picker although she is an admin
    await app.locator('[data-project-access-picker]').click()
    await pressSearched(
      app.locator('[data-project-access-picker-search]'),
      run.nora.name,
      app.locator('[data-project-access-choice]'),
      app.locator(`[data-project-access-choice="${run.nora.id}"]`),
    )
    await app.locator('[data-project-access-new-role]').selectOption(PROJECT_SETTINGS_EXPECTED.nora)
    await app.locator('[data-add-project-user]').click()
    await app
      .locator(
        `[data-project-access-user="${run.nora.id}"], [data-project-access-kept="${run.nora.id}"]`,
      )
      .first()
      .waitFor({ timeout: 30_000 })
    // Review time, saved on leaving the field
    const review = app.locator('[data-project-review-hours]')
    await review.fill(String(PROJECT_SETTINGS_EXPECTED.reviewHours))
    await review.press('Enter')
    const saved = async () => {
      const p = await restOk(w, 'GET', `/projects/${sub.id}`)
      return {
        team: p.grants.teams.find((g) => g.id === team.id)?.level,
        nora: p.grants.users.find((g) => g.id === run.nora.id)?.level,
        reviewHours: p.review_hours,
      }
    }
    let last = null
    expect(
      await until(async () => {
        last = await saved()
        return (
          last.team === PROJECT_SETTINGS_EXPECTED.team &&
          last.nora === PROJECT_SETTINGS_EXPECTED.nora &&
          last.reviewHours === PROJECT_SETTINGS_EXPECTED.reviewHours
        )
      }, 30_000),
      `${sub.name} holds ${JSON.stringify(last)}`,
    )
    return `on ${sub.name}'s Settings page set ${team.name} to Viewer, added ${run.nora.name} as User through the picker's search and set Review time to 3, each saved`
  })
}

/** The step that checks the New project and New sub-project dialogs
 *  (projectDialogsCheck). */
export const PROJECT_DIALOGS_STEP = 'ui/project-dialogs'

/** What the New project dialog's pickers save (projectDialogsCheck): the
 *  team's share and Nora's grant. The Standard agent leads both projects. */
export const PROJECT_DIALOGS_EXPECTED = { team: 'viewer', nora: 'user' }

/** The New project and New sub-project dialogs on the deployment's reads
 *  (projectSettings.leadCandidates, candidates without a project, get and
 *  projects with sub_project_parents) and its create, which the app sends
 *  without a sort_order. In the app as Nora it opens New project from the
 *  sidebar's header, names it `<tag> Dialogs`, picks the Standard agent as
 *  lead through the Lead popover's search, and in Project access first
 *  checks, while the search is empty and Selected shows, that Nora holds
 *  the automatic User entry the dialog adds for a creator who names
 *  someone else as lead, an organization admin as anyone, without
 *  clicking her option, then checks the run's team, found by search, as
 *  Viewer and presses Create project. Over REST the project's lead must be
 *  the agent, the team's share Viewer and Nora's grant User. Then it opens New
 *  sub-project from the sidebar menu of the run's project M, waits for
 *  M's parent check, names it `<tag> Dialogs sub`, picks the new project
 *  from the Project popover's search of the run's tag, waits until the
 *  Project button names it after its check, picks the agent as lead,
 *  clears Create a starter task and presses Create sub-project. Over REST
 *  the sub-project's parent must be the new project, not M, and its lead
 *  the agent.
 *  The project goes in the cleanup with its sub-project, and the sweep
 *  finds both by their tag. It needs the run's team, and a backend from the
 *  release after v0.1.140 on, which takes a create without a sort_order. */
async function projectDialogsCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  const team = run.team
  await check(PROJECT_DIALOGS_STEP, async () => {
    expect(team, 'the run has no team to share the project with')
    const name = `${run.tag} Dialogs`
    const subName = `${run.tag} Dialogs sub`
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}`, { waitUntil: 'domcontentloaded' })
    await app.locator('aside button[aria-label="New project"]').click({ timeout: 60_000 })
    const dialog = app.getByRole('dialog', { name: 'New project', exact: true })
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
    // the lead, from the server's people
    await dialog.locator('[data-project-lead-picker]').click()
    await pressSearched(
      app.locator('[data-lead-picker-search]'),
      std.name,
      app.locator('[data-lead-choice]'),
      app.locator(`[data-lead-choice="${std.id}"]`),
    )
    // Project access, from the server's teams and people. Opening it
    // clears its search, so Selected shows Nora's own entry, which the
    // dialog added at User once someone else leads, as for any creator; a
    // click on her option would take it away. Selected hides while the
    // search holds text.
    await dialog.locator('[data-new-project-access]').click()
    const mine = app.locator(`[data-project-access-selected-option="user:${run.nora.id}"]`)
    await mine.waitFor({ timeout: 30_000 })
    eq(await mine.getAttribute('data-state'), 'checked', "Nora's automatic entry")
    eq(
      await app.locator(`[data-project-access-selected-role="user:${run.nora.id}"]`).inputValue(),
      PROJECT_DIALOGS_EXPECTED.nora,
      "Nora's automatic level",
    )
    const search = app.locator('[data-project-access-search]')
    await pressSearched(
      search,
      team.name,
      // each team's label: the option is its checkbox, which holds no text
      app.locator('label:has([data-project-access-team-option])'),
      app.locator(`[data-project-access-team-option="${team.id}"]`),
    )
    await app
      .locator(`[data-project-team-role="${team.id}"]`)
      .selectOption(PROJECT_DIALOGS_EXPECTED.team)
    // Escape clears the search, then closes the popover alone
    await search.press('Escape')
    await search.press('Escape')
    await app.locator('[data-new-project-access-popup]').waitFor({ state: 'detached' })
    await dialog.getByRole('button', { name: 'Create project', exact: true }).click()
    await dialog.waitFor({ state: 'detached', timeout: 30_000 })
    let project = null
    expect(
      await until(async () => {
        project = (await projectRows(w, { search: name })).find((p) => p.name === name) ?? null
        return project !== null
      }, 30_000),
      `${name} was not created`,
    )
    run.projects.D = project
    const made = await restOk(w, 'GET', `/projects/${project.id}`)
    eq(made.lead_id, std.id, "the project's lead")
    eq(
      made.grants.teams.find((g) => g.id === team.id)?.level,
      PROJECT_DIALOGS_EXPECTED.team,
      "the team's share",
    )
    eq(
      made.grants.users.find((g) => g.id === run.nora.id)?.level,
      PROJECT_DIALOGS_EXPECTED.nora,
      "Nora's grant",
    )
    // New sub-project from the sidebar menu of the run's project M, so the
    // dialog starts on M and only a pick from the list can make it D. M's
    // address makes the sidebar's tree read on to M wherever it sorts.
    const { M } = run.projects
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
      waitUntil: 'domcontentloaded',
    })
    const row = app.locator(`aside [data-project-row="${M.id}"]`)
    await row.waitFor({ timeout: 30_000 })
    await row.hover()
    await row.getByRole('button', { name: 'Project actions', exact: true }).click()
    await app.getByRole('button', { name: 'New sub-project…', exact: true }).click()
    const sub = app.getByRole('dialog', { name: 'New sub-project', exact: true })
    const opened = sub.locator(`[data-new-subproject-parent="${M.id}"]`)
    // M's parent check
    await opened.waitFor({ timeout: 30_000 })
    await sub.getByRole('textbox', { name: 'Name', exact: true }).fill(subName)
    // D from the server's sub_project_parents list, then D's check
    await opened.click()
    await pressSearched(
      app.locator('[data-new-subproject-parent-search]'),
      run.tag,
      app.locator('[data-new-subproject-parent-choice]'),
      app.locator(`[data-new-subproject-parent-choice="${project.id}"]`),
    )
    await sub.locator(`[data-new-subproject-parent="${project.id}"]`).waitFor({ timeout: 30_000 })
    await sub.locator('[data-project-lead-picker]').click()
    await pressSearched(
      app.locator('[data-lead-picker-search]'),
      std.name,
      app.locator('[data-lead-choice]'),
      app.locator(`[data-lead-choice="${std.id}"]`),
    )
    await sub.locator('#subproject-starter').uncheck()
    const create = sub.getByRole('button', { name: 'Create sub-project', exact: true })
    expect(
      await until(async () => await create.isEnabled(), 30_000),
      'Create sub-project stays off',
    )
    await create.click()
    await sub.waitFor({ state: 'detached', timeout: 30_000 })
    let child = null
    expect(
      await until(async () => {
        child = (await projectRows(w, { search: subName })).find((p) => p.name === subName) ?? null
        return child !== null
      }, 30_000),
      `${subName} was not created`,
    )
    const madeSub = await restOk(w, 'GET', `/projects/${child.id}`)
    eq(madeSub.parent_id, project.id, "the sub-project's parent")
    eq(madeSub.lead_id, std.id, "the sub-project's lead")
    return `created ${name} led by ${std.name}, shared with ${team.name} as Viewer and ${run.nora.name} as User, and ${subName} under it led by ${std.name}, each from the server's pickers`
  })
}

/** The step that checks an admin's management of a project she takes no
 *  part in (adminManagementCheck). */
export const ADMIN_MANAGEMENT_STEP = 'ui/admin-management'

/** The step's own cleanup, reported apart from the step, so a delete that
 *  fails never takes the place of the step's own failure. */
export const ADMIN_MANAGEMENT_CLEANUP = 'cleanup/admin-management'

/** The marks and sentence the step waits for: Settings › Projects' search,
 *  its list and its project and sub-project rows
 *  (src/panels/settings/ProjectLists.tsx), Archived tasks' page and
 *  its note for a project the person cannot read
 *  (src/panels/settings/ArchivedTasks.tsx), and the Search palette's
 *  results (src/panels/Palette.tsx). */
export const ADMIN_MANAGEMENT_MARKS = {
  search: 'data-settings-projects-search',
  list: 'data-settings-projects',
  row: 'data-project-row',
  subRow: 'data-subproject-row',
  archived: 'data-archived-tasks',
  unavailable:
    "This page can't show the tasks of the project it was opened for. The project list shows the projects you take part in.",
}

/** An organization admin's management of a project she takes no part in,
 *  on the deployment's answers. Over REST with Nora's write token it makes
 *  `<tag> Managed` led by the Standard agent and removes Nora's automatic
 *  User grant (DELETE with on_held_tasks leave), so she holds no lead,
 *  grant or share there, and with the agent's key adds `<tag> Managed sub`
 *  and a task in it. It makes `<tag> Managed control` under the run's
 *  project M with a task of Nora's own, the control row. Over REST as Nora
 *  GET /v1/projects/{id} must answer read false, completion unavailable and
 *  milestones null, GET /v1/tasks/{key} of the managed task 404, and a
 *  PATCH of the description must save. In the app as Nora, Settings ›
 *  Projects searched for the run's tag lists the project, its row's
 *  Archived tasks says the page can't show its tasks, and Search for the
 *  tasks' common words, once it has answered, holds the control task and
 *  not the managed one. The project is deleted, still live, through the
 *  app's store by the organization after the step, also after a failure
 *  (deleteProjectInApp), under ADMIN_MANAGEMENT_CLEANUP, and the sweep
 *  finds a project left behind through Settings' lists of the projects
 *  Nora manages, live and archived. It needs a backend from this release
 *  on; against an older one Nora reads the project and the step fails, as
 *  it should. */
async function adminManagementCheck() {
  const w = run.creds.writeToken
  const k = run.creds.stdKey
  const std = run.agents.std
  const { M } = run.projects
  const m = ADMIN_MANAGEMENT_MARKS
  let project = null
  await check(ADMIN_MANAGEMENT_STEP, async () => {
    const name = `${run.tag} Managed`
    project = await restOk(w, 'POST', '/projects', { name, lead_id: std.id })
    await restOk(w, 'DELETE', `/projects/${project.id}/access/users/${run.nora.id}`, {
      on_held_tasks: 'leave',
    })
    const sub = await restOk(k, 'POST', '/projects', { name: `${name} sub`, parent: project.id })
    const managed = await restOk(k, 'POST', '/tasks', {
      project: sub.id,
      title: `${run.tag} managed work item`,
      status: 'todo',
    })
    const controlSub = await restOk(w, 'POST', '/projects', {
      name: `${name} control`,
      parent: M.id,
    })
    const control = await restOk(w, 'POST', '/tasks', {
      project: controlSub.id,
      title: `${run.tag} managed work control`,
      status: 'todo',
    })
    // management data, and no planning data or task
    const read = await restOk(w, 'GET', `/projects/${project.id}`)
    eq(read.access?.read, false, "Nora's read of the managed project")
    eq(read.completion?.status, 'unavailable', "the managed project's completion")
    eq(read.milestones, null, "the managed project's milestones")
    eq((await rest(w, 'GET', `/tasks/${managed.key}`)).status, 404, 'the managed task')
    await restOk(w, 'PATCH', `/projects/${project.id}`, { description: `${run.tag} managed` })
    eq(
      (await restOk(w, 'GET', `/projects/${project.id}`)).description,
      `${run.tag} managed`,
      "the managed project's description",
    )
    // Settings › Projects lists it, and its Archived tasks says it can't
    // show the project's tasks
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects`, {
      waitUntil: 'domcontentloaded',
    })
    const holds = await typeSearch(
      app.locator(`[${m.search}]`),
      run.tag,
      'the Settings › Projects search',
    )
    // the search's own rows, every one with the tag, not the list before
    // it, whose row goes with a menu opened on it once the search answers
    const listed = app.locator(`[${m.list}] [${m.row}], [${m.list}] [${m.subRow}]`)
    expect(
      await until(async () => {
        if (!(await holds())) return false
        const names = await listed.allTextContents()
        return names.length > 0 && names.every((name) => name.includes(run.tag))
      }, 60_000),
      'Settings › Projects did not answer the search for the run tag',
    )
    const row = app.locator(`[${m.list}] [${m.row}="${project.id}"]`)
    await row.waitFor({ timeout: 60_000 })
    await row.hover()
    await row.getByRole('button', { name: 'Project actions', exact: true }).click()
    // the row menu's entry, not the Settings navigation's item of the
    // same name beside it
    await app
      .locator('[data-slot="popover-content"]')
      .getByRole('button', { name: 'Archived tasks', exact: true })
      .click()
    expect(
      await until(
        async () =>
          ((await app.locator(`[${m.archived}]`).textContent()) ?? '').includes(m.unavailable),
        30_000,
      ),
      'Archived tasks does not say it cannot show the managed project',
    )
    // Search has answered once it holds the control task, and then must
    // not hold the managed one
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/projects`, {
      waitUntil: 'domcontentloaded',
    })
    const open = app.locator('button[data-sidebar-search]')
    await open.waitFor({ timeout: 60_000 })
    await open.click()
    const palette = app.getByRole('dialog', { name: 'Search tasks and projects', exact: true })
    const input = palette.getByRole('combobox', { name: 'Search tasks and projects' })
    await input.waitFor()
    const searched = await typeSearch(input, `${run.tag} managed work`, 'the Search palette')
    const item = (key) => palette.locator(`[cmdk-item][data-value="issue-${key}"]`)
    expect(
      await until(
        async () =>
          (await searched()) &&
          (await palette.locator('[cmdk-list]').getAttribute('aria-busy')) === null &&
          (await item(control.key).count()) === 1,
        30_000,
      ),
      `Search did not find the control task ${control.key}`,
    )
    eq(await item(managed.key).count(), 0, 'the managed task in Search')
    await input.press('Escape')
    return `${run.nora.name} read ${name} with read false, completion unavailable and no milestones, could not read ${managed.key}, saved its description, found it in Settings › Projects, where its Archived tasks said it cannot show its tasks, and Search found the control ${control.key} and not ${managed.key}`
  })
  // the step's own cleanup, which the run's cleanup does not reach, also
  // after a failure, under its own id, so a failed delete never takes the
  // place of the step's own failure in the report
  if (project) await check(ADMIN_MANAGEMENT_CLEANUP, () => deleteProjectInApp(w, project))
}

/** The step that checks Billing's storage figures (billingStorageCheck). */
export const BILLING_STORAGE_STEP = 'ui/billing-storage'

/** The query Storage by project reads its batches with
 *  (src/panels/BillingStorage.tsx). */
export const BILLING_STORAGE_QUERY = 'billing:storageProjects'

/** What Billing shows for the run's sub-project and its one file
 *  (billingStorageCheck): the file's size, the row's bytes and file count
 *  in Storage by project, and the sentence current storage shows while the
 *  deployment's stored-byte totals are counted, which the step must not
 *  see. */
export const BILLING_STORAGE_EXPECTED = {
  bytes: 2048,
  row: '2.0 KB · 1 file',
  counting: 'Being counted. Check again later.',
}

/** Checks Billing's storage figures on the deployment's answers
 *  (billing.usageFigures and billing.storageProjects). The run makes
 *  `<tag> Billing storage` under its project M over REST, a sub-project no
 *  other step uploads to, with one task, and uploads one file of
 *  BILLING_STORAGE_EXPECTED.bytes to it over REST. In the app, as Nora, an
 *  admin, Billing's current storage must show a figure, never
 *  BILLING_STORAGE_EXPECTED.counting, and Storage by project, searched for
 *  the run tag and "storage", must list that sub-project alone, its size
 *  and file count reading exactly BILLING_STORAGE_EXPECTED.row. That shows
 *  the deployment's totals are counted and that the page reads them. The
 *  file is deleted over REST at the end, also after a failure, and the
 *  cleanup, which deletes M, takes the sub-project and its task. It runs
 *  while the run's projects are active, and needs a backend from the
 *  release that ships billing.usageFigures and
 *  billing.details. Against an older one the page cannot read its details
 *  or its usage and the step fails waiting for them. */
async function billingStorageCheck() {
  const w = run.creds.writeToken
  const { M } = run.projects
  await check(BILLING_STORAGE_STEP, async () => {
    const sub = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Billing storage`,
      parent: M.id,
    })
    expect(Number.isInteger(sub.num), 'the sub-project has no number')
    const t = await restOk(w, 'POST', '/tasks', {
      project: sub.id,
      title: `${run.tag} billing storage`,
      status: 'todo',
    })
    run.created.push(t)
    const bytes = randomBytes(BILLING_STORAGE_EXPECTED.bytes)
    const type = 'application/octet-stream'
    const start = await restOk(w, 'POST', `/tasks/${t.key}/attachments`, {
      name: `${run.tag} storage.bin`,
      content_type: type,
      size: bytes.length,
    })
    const storage_id = await putBytes(start.upload_url, bytes, type)
    const att = await restOk(w, 'POST', `/tasks/${t.key}/attachments/${start.ticket}`, {
      storage_id,
    })
    let current = ''
    try {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/org-billing`, {
        waitUntil: 'domcontentloaded',
      })
      const figure = app.locator('[data-billing-usage] [data-billing-storage-bytes]')
      await figure.waitFor({ timeout: 60_000 })
      current = ((await figure.textContent()) ?? '').trim()
      expect(
        current !== BILLING_STORAGE_EXPECTED.counting,
        "current storage reads Being counted, so the deployment's stored-byte totals are not complete",
      )
      expect(/^[0-9]/.test(current), `current storage reads ${short(current)}`)
      // the list before the search may hold this project alone, so the row
      // counts only once the server answered the search for the text
      const searched = `${run.tag} storage`
      const record = recordFrames()
      const rows = app.locator('[data-billing-storage] [data-billing-storage-row]')
      const row = app.locator(`[data-billing-storage-row="${sub.id}:${sub.num}"]`)
      try {
        const holds = await typeSearch(
          app.locator('[data-billing-storage-search]'),
          searched,
          'the Storage by project search',
        )
        expect(
          await until(
            async () =>
              (await holds()) &&
              searchRead(record.frames, BILLING_STORAGE_QUERY, searched) &&
              (await rows.count()) === 1 &&
              (await row.count()) === 1,
          ),
          `a search for the run tag does not list ${sub.name} alone`,
        )
      } finally {
        record.stop()
      }
      const text = ((await row.textContent()) ?? '').trim()
      expect(text.includes(sub.name), `its row reads ${short(text)}, without ${sub.name}`)
      const size = ((await row.locator('[data-billing-storage-size]').textContent()) ?? '').trim()
      eq(size, BILLING_STORAGE_EXPECTED.row, 'its size and file count')
    } finally {
      eq(
        (await restOk(w, 'DELETE', `/tasks/${t.key}/attachments/${att.id}`)).deleted,
        true,
        'the file deleted',
      )
    }
    return `found ${sub.name} by its run tag with ${BILLING_STORAGE_EXPECTED.row} in Storage by project, current storage ${current}, and deleted the file`
  })
}

/** The step that checks Billing's API calls by account and its names
 *  (billingAccountsCheck). */
export const BILLING_ACCOUNTS_STEP = 'ui/billing-accounts'

/** The marks the step reads on Billing (src/panels/BillingUsage.tsx,
 *  BillingApiAccounts.tsx and BillingAccountNames.tsx) and on API access
 *  (src/panels/settings/ApiAccessSettings.tsx). */
export const BILLING_ACCOUNTS_MARKS = {
  calls: 'data-billing-calls',
  period: 'data-billing-period',
  search: 'data-billing-accounts-search',
  row: 'data-billing-account',
  rowCalls: 'data-billing-account-calls',
  view: 'data-billing-view-credentials',
  namesToggle: 'data-billing-names-toggle',
  namesSearch: 'data-billing-names-search',
  billable: 'data-billable-account',
  person: 'data-api-access-person',
  accessPeriod: 'data-api-access-period',
}

/** Checks Billing's API calls by account and its names on the
 *  deployment's answers (billing.usageFigures, billing.apiAccounts and
 *  billing.accountList). It first makes one GET /v1/me with each of the
 *  run's agent keys still in use, the Standard agent's named key and the
 *  Viewer agent's, so both have calls in the bucket Billing shows now,
 *  whatever the clock did earlier in the run; those calls write only
 *  usage. In the app, as Nora, an admin, Billing's API calls must show a
 *  figure, never Being counted, which says the deployment's aggregates are
 *  complete, and API calls by account, searched for the run tag, must list
 *  the two agents alone, each with at least one call. The Standard agent's
 *  View credentials must open API access with that agent chosen and the
 *  period Billing showed. Back on Billing, Who counts toward your bill,
 *  searched for the run tag, must list both agents. It writes nothing
 *  else, and needs a backend from the release that ships
 *  billing.apiAccounts and billing.accountList; against an older one the
 *  page cannot read its details and the step fails waiting for them. */
async function billingAccountsCheck() {
  const c = run.creds
  const m = BILLING_ACCOUNTS_MARKS
  await check(BILLING_ACCOUNTS_STEP, async () => {
    for (const cred of [c.stdKey, c.viewerKey]) await restOk(cred, 'GET', '/me')
    const { std, viewer } = run.agents
    const billing = `${cfg.appOrigin}/app/${ORG_SLUG}/settings/org-billing`
    await app.goto(billing, { waitUntil: 'domcontentloaded' })
    const figure = app.locator(`[data-billing-usage] [${m.calls}]`)
    await figure.waitFor({ timeout: 60_000 })
    const calls = ((await figure.textContent()) ?? '').trim()
    expect(
      calls !== BILLING_STORAGE_EXPECTED.counting,
      "API calls read Being counted, so the deployment's usage aggregates are not complete",
    )
    expect(/^[0-9]/.test(calls), `API calls read ${short(calls)}`)
    const period = await app.locator(`[${m.period}]`).getAttribute(m.period)
    expect(period, 'Billing names no period')
    const holds = await typeSearch(
      app.locator(`[${m.search}]`),
      run.tag,
      'the API calls by account search',
    )
    const rows = app.locator(`[data-billing-accounts] [${m.row}]`)
    const rowOf = (agent) => app.locator(`[${m.row}="${agent.id}"]`)
    expect(
      await until(
        async () =>
          (await holds()) &&
          (await rows.count()) === 2 &&
          (await rowOf(std).count()) === 1 &&
          (await rowOf(viewer).count()) === 1,
        30_000,
      ),
      'a search for the run tag does not list the two agents alone in API calls by account',
    )
    for (const agent of [std, viewer]) {
      const text = ((await rowOf(agent).textContent()) ?? '').trim()
      expect(text.includes(agent.name), `its row reads ${short(text)}, without ${agent.name}`)
      const shown = ((await rowOf(agent).locator(`[${m.rowCalls}]`).textContent()) ?? '').trim()
      const n = Number(shown.replace(/[^0-9]/g, ''))
      expect(/^[0-9][0-9,.]* calls?$/.test(shown) && n >= 1, `${agent.name} shows ${short(shown)}`)
    }
    await app.locator(`[${m.view}="${std.id}"]`).click()
    const person = app.locator(`[${m.person}]`)
    expect(
      await until(async () => ((await person.textContent()) ?? '').trim() === std.name, 30_000),
      `API access does not open on ${std.name}`,
    )
    eq(await app.locator(`[${m.accessPeriod}]`).inputValue(), period, "API access's period")

    await app.goto(billing, { waitUntil: 'domcontentloaded' })
    await app.locator(`[${m.namesToggle}="billable"] summary`).click()
    const namesHold = await typeSearch(
      app.locator(`[${m.namesSearch}="billable"]`),
      run.tag,
      'the Who counts toward your bill search',
    )
    const names = app.locator(`[data-billing-names-list="billable"] [${m.billable}]`)
    expect(
      await until(
        async () =>
          (await namesHold()) &&
          (await names.count()) === 2 &&
          (await app.locator(`[${m.billable}="${std.id}"]`).count()) === 1 &&
          (await app.locator(`[${m.billable}="${viewer.id}"]`).count()) === 1,
        30_000,
      ),
      'Who counts toward your bill, searched for the run tag, does not list the two agents',
    )
    return `API calls ${calls}; found ${std.name} and ${viewer.name} by the run tag in API calls by account and Who counts toward your bill, and View credentials opened API access on ${std.name} for ${period}`
  })
}

/** The step that checks MCP access's two lists (mcpAccessListsCheck). */
export const MCP_ACCESS_LISTS_STEP = 'ui/mcp-access-lists'

/** What MCP access says when a token search matches nothing. */
export const MCP_ACCESS_EXPECTED = { none: 'No tokens match.' }

/** The names of the rows a batch `batch` answered, as `name` reads them,
 *  when it is the whole answer (no `next`), else null. A failed read
 *  answers null too. */
export const wholeBatchNames = (batch, name) =>
  batch && Array.isArray(batch.rows) && batch.next === null ? batch.rows.map(name) : null

/** Checks MCP access's Connected apps and Personal access tokens on the
 *  deployment's batches (connectedApps.list and tokens.personalTokens)
 *  while the run's two OAuth connections and two personal tokens are live.
 *  Each list is searched for the run tag when it shows its search, which
 *  it does once it holds more than one batch, and is read from its first
 *  batch when it does not. Either way it must hold the run's two rows
 *  alone among the rows with its tag, newest first: the read-only
 *  connection, approved second, before the one that may make changes,
 *  and `<tag> read token`, made second, before `<tag> write token`. A
 *  list that shows no search is also asked through the store's read for
 *  the run tag, which must answer those two rows alone, so every run
 *  checks the server's search with a match, on which the cleanup's sweep
 *  and its check for leftovers rely. A token search that matches nothing
 *  must say so, in the page when the box shows, else in the store's read
 *  of the same batch. It writes nothing, and needs a backend from the
 *  release that ships these reads; against an older one the lists cannot
 *  load. */
async function mcpAccessListsCheck() {
  const m = MCP_ACCESS_MARKS
  const tag = run.tag
  await check(MCP_ACCESS_LISTS_STEP, async () => {
    await openAccountMcp()
    /** The texts of the rows marked `mark` that start with the run's tag,
     *  and whether every row on screen does. */
    const tagged = async (mark) => {
      const texts = (await app.locator(`[${mark}]`).allTextContents()).map((t) => t.trim())
      const mine = texts.filter((text) => hasTag(tag, text))
      return { mine, alone: mine.length === texts.length }
    }
    const appNames = [`${tag} OAuth read client`, `${tag} OAuth write client`]
    const appsSearched = await searchMcpList(MCP_LISTS.apps, tag)
    const apps = await tagged(m.app)
    expect(
      apps.mine.length === 2 &&
        apps.mine[0].startsWith(appNames[0]) &&
        apps.mine[1].startsWith(appNames[1]) &&
        (!appsSearched || apps.alone),
      `Connected apps lists ${short(apps.mine.map((t) => t.slice(0, 40)))} for the run`,
    )
    if (!appsSearched)
      same(
        wholeBatchNames(
          await evaluate(app, (search) => window.PLANNER.connectedApps(search, null), tag),
          (row) => row.clientName,
        ),
        appNames,
        'the connected apps batch for the run tag',
      )
    const tokenNames = [`${tag} read token`, `${tag} write token`]
    const tokensSearched = await searchMcpList(MCP_LISTS.tokens, tag)
    const tokens = await tagged(m.token)
    expect(
      tokens.mine.length === 2 &&
        tokens.mine[0].startsWith(tokenNames[0]) &&
        tokens.mine[1].startsWith(tokenNames[1]) &&
        (!tokensSearched || tokens.alone),
      `Personal access tokens lists ${short(tokens.mine.map((t) => t.slice(0, 40)))} for the run`,
    )
    if (!tokensSearched)
      same(
        wholeBatchNames(
          await evaluate(app, (search) => window.PLANNER.personalTokens(search, null), tag),
          (row) => row.name,
        ),
        tokenNames,
        'the personal tokens batch for the run tag',
      )
    const nothing = `${tag} no such token`
    if (await searchMcpList(MCP_LISTS.tokens, nothing)) {
      eq(await app.locator(`[${m.token}]`).count(), 0, 'token rows for a search with no match')
      eq(
        ((await app.locator(`[${m.tokensNote}]`).textContent()) ?? '').trim(),
        MCP_ACCESS_EXPECTED.none,
        'the token search with no match',
      )
    } else
      same(
        await evaluate(app, (search) => window.PLANNER.personalTokens(search, null), nothing),
        { rows: [], next: null, stopped: false },
        'the token batch for a search with no match',
      )
    /** How the step found a list's two rows. */
    const how = (searched) =>
      searched ? 'by its search' : "in its first batch and the store's batch for the run tag"
    return `found the run's two connections ${how(appsSearched)} and two tokens ${how(tokensSearched)}, newest first, and a token search with no match`
  })
}

/** The step that checks Settings › Projects and Archived projects
 *  (settingsProjectsCheck). */
export const SETTINGS_PROJECTS_STEP = 'ui/settings-projects'

/** The marks the step waits for on Settings' project pages
 *  (src/panels/settings/ProjectLists.tsx). */
export const SETTINGS_PROJECTS_MARKS = {
  search: 'data-settings-projects-search',
  list: 'data-settings-projects',
  row: 'data-project-row',
  subList: 'data-subproject-list',
  subRow: 'data-subproject-row',
  archivedSearch: 'data-archived-projects-search',
  entry: 'data-archived-project',
  under: 'data-archived-under',
  toggle: 'data-archived-subs-toggle',
  chip: 'data-archived-sub',
  withParent: 'data-with-parent',
  restore: 'data-restore-project',
}

/** Settings › Projects and Archived projects on the deployment's lists
 *  (projectSettings.projects, subProjects, archived and
 *  archivedSubProjects): the run makes `<tag> Lists` over REST with two
 *  sub-projects, `<tag> Lists A` and `<tag> Lists B`. In the app as Nora it
 *  searches Settings › Projects for the run's tag, waits for the search's
 *  answer (searchAnswered) and the project's row, opens it (pressFor) and
 *  waits for both sub-projects' rows. Over REST it archives B alone and
 *  then the project, which carries A. In Archived
 *  projects it searches the tag, waits for the project's entry with A and B
 *  beneath it as search hits, shows its sub-projects and checks A solid
 *  (archived with it) and B dashed (archived on its own), and presses
 *  Restore. Over REST the project and A must then be live and B archived,
 *  and in the app B an entry of its own under a live project. The project
 *  goes in the cleanup with its sub-projects, and the sweep finds it by its
 *  tag. It needs a backend that answers the four lists. */
async function settingsProjectsCheck() {
  const w = run.creds.writeToken
  const m = SETTINGS_PROJECTS_MARKS
  await check(SETTINGS_PROJECTS_STEP, async () => {
    const lists = await restOk(w, 'POST', '/projects', { name: `${run.tag} Lists` })
    run.projects.L = lists
    const a = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Lists A`,
      parent: lists.id,
    })
    const b = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Lists B`,
      parent: lists.id,
    })
    // Settings › Projects: the project by its tag, and its sub-projects
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects`, {
      waitUntil: 'domcontentloaded',
    })
    // the list keeps its first projects until the search rests, so the
    // project is opened in the answer, where its row shows it open at once
    await searchAnswered(
      app.locator(`[${m.search}]`),
      run.tag,
      app.locator(`[${m.list}] [${m.row}], [${m.list}] [${m.subRow}]`),
      'the Settings › Projects search',
    )
    const row = app.locator(`[${m.row}="${lists.id}"]`)
    await row.waitFor({ timeout: 60_000 })
    const open = row.locator('button').first()
    await pressFor(
      open,
      async () => (await open.getAttribute('aria-expanded')) === 'true',
      `${lists.name} is not open in Settings › Projects`,
    )
    for (const sub of [a, b])
      await app
        .locator(`[${m.subList}="${lists.id}"] [${m.subRow}="${sub.id}"]`)
        .waitFor({ timeout: 30_000 })
    // B alone, then the project, which carries A
    await restOk(w, 'PATCH', `/projects/${b.id}`, { archived: true })
    await restOk(w, 'PATCH', `/projects/${lists.id}`, { archived: true })
    // Archived projects: the entry, its search hits and its sub-projects
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects-archived`, {
      waitUntil: 'domcontentloaded',
    })
    const archivedHolds = await typeSearch(
      app.locator(`[${m.archivedSearch}]`),
      run.tag,
      'the Archived projects search',
    )
    const entry = app.locator(`[${m.entry}="${lists.id}"]:not([${m.under}])`)
    await entry.waitFor({ timeout: 60_000 })
    for (const sub of [a, b]) {
      const hit = app.locator(`[${m.entry}="${sub.id}"][${m.under}]`)
      expect(
        await until(async () => (await archivedHolds()) && (await hit.isVisible()), 30_000),
        `the Archived projects search for the run tag does not list ${sub.name} under ${lists.name}`,
      )
    }
    await entry.locator(`[${m.toggle}="${lists.id}"]`).click()
    const chip = (sub) => entry.locator(`[${m.chip}="${sub.id}"]`)
    await chip(a).waitFor({ timeout: 30_000 })
    await chip(b).waitFor({ timeout: 30_000 })
    eq(
      canonical([
        await chip(a).getAttribute(m.withParent),
        await chip(b).getAttribute(m.withParent),
      ]),
      canonical(['', null]),
      'A archived with the project and B on its own',
    )
    await entry.locator(`[${m.restore}="${lists.id}"]`).click()
    const archivedOf = async (p) => (await restOk(w, 'GET', `/projects/${p.id}`)).archived
    let last = null
    expect(
      await until(async () => {
        last = [await archivedOf(lists), await archivedOf(a), await archivedOf(b)]
        return last[0] === false && last[1] === false && last[2] === true
      }, 30_000),
      `the project, A and B are archived ${JSON.stringify(last)} after the restore`,
    )
    // B stays archived, now an entry of its own under a live project
    await app.locator(`[${m.entry}="${b.id}"]:not([${m.under}])`).waitFor({ timeout: 30_000 })
    return `found ${lists.name} and its sub-projects in Settings › Projects, archived B and then the project, and restored it from Archived projects, which brought back A and left B archived on its own`
  })
}

/** The step that reads the run's projects by id through the store's
 *  project cache read (projectByIdsCheck). */
export const PROJECT_BY_IDS_STEP = 'ui/project-by-ids'

/** What is wrong with `answer`, a projectNav.byIds answer for the run's M,
 *  Alpha and Zulu (`M`, `A`, `Z`), an id of no project (`unknown`) and a
 *  project the run archived (`archived`), as the signed-in Nora reads them:
 *  M with Lead and no parent, Alpha and Zulu with M as their parent, M
 *  once, the unknown and the archived ids left out and nothing listed
 *  apart. An empty list when nothing is. */
export function byIdsProblems(answer, { M, A, Z, unknown, archived }) {
  if (!answer || !Array.isArray(answer.rows)) return [`no answer: ${JSON.stringify(answer)}`]
  const problems = []
  const rowsOf = (id) => answer.rows.filter((row) => row.id === id)
  const one = (id, name) => {
    const rows = rowsOf(id)
    if (rows.length !== 1) problems.push(`${name} answered ${rows.length} times`)
    return rows[0]
  }
  const m = one(M, 'M')
  if (m && (m.level !== 'lead' || m.parent_id !== null))
    problems.push(`M answered ${JSON.stringify(m)}`)
  for (const [id, name] of [
    [A, 'Alpha'],
    [Z, 'Zulu'],
  ]) {
    const row = one(id, name)
    if (row && row.parent_id !== M) problems.push(`${name} answered parent ${row.parent_id}`)
  }
  if (rowsOf(unknown).length > 0) problems.push('the unknown id answered')
  if (rowsOf(archived).length > 0) problems.push('the archived project answered')
  if (answer.unchecked?.length) problems.push(`listed apart ${JSON.stringify(answer.unchecked)}`)
  return problems
}

/** projectNav.byIds on the deployment, through the store's one-shot read
 *  (window.PLANNER.projectsByIds), signed in as Nora: the run's M, which
 *  she leads, its sub-projects Alpha and Zulu, an id of no project and an
 *  archived project of the run, the first with the run's tag that the
 *  paged GET /projects?archived=true lists (projectRows), checked by
 *  byIdsProblems. It writes
 *  nothing. It runs while M is active, and needs a backend from the
 *  release that adds projectNav.byIds on. */
async function projectByIdsCheck() {
  await check(PROJECT_BY_IDS_STEP, async () => {
    await showApp()
    const { M, A, Z } = run.projects
    const archived = (
      await projectRows(run.creds.writeToken, { archived: true, search: run.tag })
    ).find((p) => p.name.startsWith(run.tag))
    if (!archived) throw new Error('no archived project of the run')
    const ids = { M: M.id, A: A.id, Z: Z.id, unknown: randomUUID(), archived: archived.id }
    const answer = await evaluate(app, (asked) => window.PLANNER.projectsByIds(asked), [
      ids.M,
      ids.A,
      ids.Z,
      ids.unknown,
      ids.archived,
    ])
    const problems = byIdsProblems(answer, ids)
    if (problems.length > 0) throw new Error(problems.join('; '))
    return `read M with Lead, Alpha and Zulu under it and M once, and left out an unknown id and the archived ${archived.name}`
  })
}

/** The step that checks the app boots and picks projects with no projects
 *  part (projectsPartCheck). */
export const PROJECTS_PART_STEP = 'ui/projects-part'

/** The workspace part that sent every project the caller sees, which the
 *  release after v0.1.161 removed; no frame may subscribe it. */
export const PROJECTS_PART = 'workspace:projects'

/** The project cache's read by id, and Team sync's scope menu's list,
 *  which the app reads its projects from. */
export const PROJECTS_PART_READS = {
  byIds: 'projectNav:byIds',
  page: 'projectNav:page',
}

/** The marks the step reads: the Board's status column +
 *  (src/views/Kanban.tsx) and Team sync's scope menu
 *  (src/views/teamSync/SyncScopeMenu.tsx). */
export const PROJECTS_PART_MARKS = {
  statusAdd: 'data-status-add',
  scopeTrigger: 'data-sync-scope-trigger',
  scopeSearch: 'data-sync-scope-search',
  scopeGroup: 'data-sync-scope-group',
  scopeChoice: 'data-sync-scope-choice',
}

/** What is wrong with `sent`, the frames a fresh load sent on its sync
 *  socket, for an app with no projects part: a frame that adds
 *  PROJECTS_PART, and, with `byIdsOf`, no projectNav.byIds frame whose ids
 *  name that project, and, with `pageOf`, no projectNav.page frame with
 *  that organization. An empty list when nothing is. */
export function projectsPartProblems(sent, { byIdsOf, pageOf } = {}) {
  const problems = []
  if (sent.some((f) => addsQuery(f, PROJECTS_PART))) problems.push(`subscribed ${PROJECTS_PART}`)
  const adds = (query, test) => sent.some((f) => addedArgs(f, query).some(test))
  if (
    byIdsOf !== undefined &&
    !adds(
      PROJECTS_PART_READS.byIds,
      (args) => Array.isArray(args?.ids) && args.ids.includes(byIdsOf),
    )
  )
    problems.push(`no ${PROJECTS_PART_READS.byIds} frame named ${byIdsOf}`)
  if (pageOf !== undefined && !adds(PROJECTS_PART_READS.page, (args) => args?.org_id === pageOf))
    problems.push(`no ${PROJECTS_PART_READS.page} frame with organization ${pageOf}`)
  return problems
}

/** The app with no projects part, signed in as Nora on the run's own M and
 *  its sub-projects Alpha and Zulu. A fresh load of M's Board by its
 *  address must show the Board, with no frame adding PROJECTS_PART and a
 *  projectNav.byIds frame naming M, and, as M holds several sub-projects,
 *  no status column +. Team sync's scope menu must subscribe
 *  projectNav.page with the home organization when it opens and, once the
 *  run's tag is typed in its search, offer M in its Projects group. The
 *  search finds the run's row on a staging backend whose first batches
 *  hold other projects. It writes nothing and leaves the saved view on M's
 *  Board. It runs while M is active, and needs a backend from the release
 *  after v0.1.161 on. */
async function projectsPartCheck() {
  const { M } = run.projects
  const marks = PROJECTS_PART_MARKS
  await check(PROJECTS_PART_STEP, async () => {
    expect(Number.isInteger(M.num), 'the run project has no number')
    const sent = []
    const record = (ws) => ws.on('framesent', (frame) => sent.push(String(frame.payload)))
    app.on('websocket', record)
    try {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
      await app
        .locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
        .waitFor({ timeout: 60_000 })
      const boot = projectsPartProblems(sent, { byIdsOf: M.id })
      expect(boot.length === 0, `M's Board: ${boot.join('; ')}`)
      // a status column names no sub-project of the several M holds
      eq(
        await app.locator(`[data-workspace-view] [${marks.statusAdd}]`).count(),
        0,
        "M's Board offers a status column + over several sub-projects",
      )
      // Team sync's scope menu, from the home organization's projects
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/sync/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
      const trigger = app.locator(`[${marks.scopeTrigger}]`)
      await trigger.waitFor({ timeout: 60_000 })
      // the home organization once the fresh load's store has booted
      await app.waitForFunction(() => !!window.PLANNER?.homeOrg, null, { timeout: 30_000 })
      const home = await evaluate(app, () => window.PLANNER.homeOrg)
      sent.length = 0
      await trigger.click()
      expect(
        await until(async () => projectsPartProblems(sent, { pageOf: home }).length === 0, 30_000),
        `the scope menu: ${projectsPartProblems(sent, { pageOf: home }).join('; ')}`,
      )
      const scopeHolds = await typeSearch(
        app.locator(`[${marks.scopeSearch}]`),
        run.tag,
        "Team sync's scope search",
      )
      const choice = app.locator(`[${marks.scopeChoice}="project:${M.id}"]`)
      expect(
        await until(async () => (await scopeHolds()) && (await choice.isVisible()), 60_000),
        `Team sync's scope menu does not list ${M.name} for the run tag`,
      )
      await app.keyboard.press('Escape')
      return `booted M's Board with no ${PROJECTS_PART}, a byIds read of M and no status column + over its sub-projects, and offered M in Team sync's scope menu from the home organization's list`
    } finally {
      app.off('websocket', record)
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
    }
  })
}

/** The step that checks the All projects directory
 *  (projectDirectoryCheck). */
export const PROJECT_DIRECTORY_STEP = 'ui/project-directory'

/** The marks the step waits for in the directory
 *  (src/components/ProjectDirectory.tsx). */
export const PROJECT_DIRECTORY_MARKS = {
  page: 'data-project-directory',
  search: 'data-directory-search',
  row: 'data-directory-row',
  star: 'data-directory-star',
  open: 'data-directory-open',
  expand: 'data-directory-expand',
  children: 'data-directory-children',
  child: 'data-directory-child',
  favorites: 'data-directory-group',
  state: 'data-project-directory-state',
}

/** The read the directory lists a search with (convex/projectNav.ts
 *  search), whose answer for each search the step waits for. */
export const DIRECTORY_SEARCH_QUERY = 'projectNav:search'

/** The group of each row the directory shows, by id, read from
 *  `sequence`, the page's group headings (`{ group }`, 'favorites' or
 *  'rest') and rows (`{ row, starred }`) in order. A row under a heading
 *  has that heading's group, and a row on a page without headings has
 *  null. Null for the whole page where it breaks favorites first, as when
 *  Other projects comes before Favorites, a heading shows twice, a starred
 *  row sits under Other projects or an unstarred one under Favorites. */
export function directoryGroups(sequence) {
  const groups = {}
  let group = null
  for (const item of sequence) {
    if ('group' in item) {
      if (group === 'rest' || item.group === group) return null
      group = item.group
    } else if (group === 'favorites' ? !item.starred : group === 'rest' && item.starred) return null
    else groups[item.row] = group
  }
  return groups
}

/** Whether app address `pathname` shows the project numbered `num`, as
 *  src/lib/router.ts writes a project's view (`…/board/p/12`), with or
 *  without a task or person after it. */
export function atProject(pathname, num) {
  const parts = pathname.split('/')
  return parts.some((part, i) => part === 'p' && parts[i + 1] === String(num))
}

/** The All projects directory on the deployment's navigation reads
 *  (projectNav.page, search and children) and its star
 *  (projectNav.setFavorite), on the run's own project M, which Nora leads,
 *  and its sub-projects Alpha and Zulu, so the step adds no project the
 *  later steps' tag searches would list. In the app it opens All projects
 *  from the sidebar, waits for the browse list to answer with a row,
 *  searches the run's tag and waits for the server's answer to that search
 *  (searchAnswered with DIRECTORY_SEARCH_QUERY) with M's row and Alpha's,
 *  which sorts before M by name and so comes first while M is no favorite.
 *  It stars M with one press, from a star that shows it off, and waits
 *  for the server's answer to put M under Favorites, ahead of Alpha under
 *  Other projects (directoryGroups). It expands M and waits for Alpha and
 *  Zulu from projectNav.children, pressing Load more while one is still to
 *  come, opens Zulu from that list, pressing again while the directory says
 *  the workspace has not loaded it yet, and waits for Zulu's address (`/p/`
 *  and its number) and for the header to name Zulu. Back in All projects,
 *  which still holds the search for the tag, it searches M's name and waits
 *  for the server's answer to that search the same way, whose rows must all
 *  name M's name. It unstars M as it starred it, from a star that shows it
 *  on, and waits for the Favorites heading to go and the star to show it
 *  off; a failure unstars it through the store, so no later step meets the
 *  run's project as a favorite. It reads none of Nora's own favorites, which
 *  a deployment seeded before dataset version 10 does not hold, and must run
 *  before the run archives M. It needs a backend from v0.1.126 on. */
async function projectDirectoryCheck() {
  const m = PROJECT_DIRECTORY_MARKS
  await check(PROJECT_DIRECTORY_STEP, async () => {
    const { M, A, Z } = run.projects
    const row = (p) => app.locator(`[${m.page}] [${m.row}="${p.id}"]`)
    // the page's group headings and rows in order, each row with its star
    const sequence = () =>
      app.locator(`[${m.page}]`).evaluate(
        (page, mk) =>
          [...page.querySelectorAll(`[${mk.favorites}], [${mk.row}]`)].map((el) =>
            el.hasAttribute(mk.favorites)
              ? { group: el.getAttribute(mk.favorites) }
              : {
                  row: el.getAttribute(mk.row),
                  starred:
                    el.querySelector(`[${mk.star}]`)?.getAttribute('aria-pressed') === 'true',
                },
          ),
        m,
      )
    const favorites = () => app.locator(`[${m.page}] [${m.favorites}="favorites"]`).count()
    /** The ids of the rows the page shows, in order. */
    const ids = (shown) => shown.flatMap((item) => ('row' in item ? [item.row] : []))
    // the directory keeps the rows it showed until the search rests. All
    // projects is a kept page, which on the way back still holds the search
    // for the run's tag, whose rows can all name M's name as well, so the
    // rows alone cannot tell the answer. Each search waits for the server's
    // answer for its own text, and what the step reads and presses after it
    // is that answer.
    const search = async (text) => {
      await searchAnswered(
        app.locator(`[${m.search}]`),
        text,
        app.locator(`[${m.page}] [${m.row}]`),
        'the directory search',
        {
          query: DIRECTORY_SEARCH_QUERY,
          // the page until the read of what it lists has answered
          busy: app.locator(`[${m.page}]:not([${m.state}="ok"])`),
        },
      )
      await row(M).waitFor({ timeout: 60_000 })
    }
    const starOf = () => row(M).locator(`[${m.star}]`)
    /** Presses M's star once to set it `on`, from a star that must show
     *  the other state. The search before it has waited for the list's
     *  answer, so the list does not redraw under the press. A star is not
     *  pressed again, since one that went back on a refusal looks like one
     *  whose press was lost, and a second press could then take and hide
     *  the refusal. The waits after it fail the step when a press is
     *  lost. */
    const pressStar = async (on) => {
      eq(
        await starOf().getAttribute('aria-pressed'),
        String(!on),
        `M's star before a press that ${on ? 'stars' : 'unstars'} it`,
      )
      await starOf().click({ timeout: 30_000 })
    }
    let starred = false
    try {
      // the sidebar shows over the workspace, not over Settings
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board`, { waitUntil: 'domcontentloaded' })
      await app.locator('[data-all-nav]').click({ timeout: 60_000 })
      // the browse list from projectNav.page, answered with a row
      await app
        .locator(`[${m.page}][${m.state}="ok"] [${m.row}]`)
        .first()
        .waitFor({ timeout: 60_000 })
      // the run's tag finds M and Alpha, which sorts before M by name
      await search(run.tag)
      await row(A).waitFor({ timeout: 60_000 })
      eq(await starOf().getAttribute('aria-pressed'), 'false', "M's star before the step")
      const unstarred = ids(await sequence())
      expect(
        unstarred.indexOf(A.id) < unstarred.indexOf(M.id),
        `Alpha does not come before M by name while M is no favorite: ${unstarred.join(', ')}`,
      )
      // the star, and the server's answer that puts M under Favorites,
      // ahead of Alpha under Other projects
      starred = true
      await pressStar(true)
      expect(
        await until(async () => {
          const shown = await sequence()
          const groups = directoryGroups(shown)
          const order = ids(shown)
          return (
            groups?.[M.id] === 'favorites' &&
            groups[A.id] === 'rest' &&
            order.indexOf(M.id) < order.indexOf(A.id)
          )
        }, 30_000),
        'M does not come first under Favorites, ahead of Alpha under Other projects',
      )
      eq(await starOf().getAttribute('aria-pressed'), 'true', "M's star")
      // its sub-projects from projectNav.children, and Zulu opened there
      await row(M).locator(`[${m.expand}]`).click()
      const children = app.locator(`[${m.children}="${M.id}"]`)
      const child = (p) => children.locator(`[${m.child}="${p.id}"]`)
      expect(
        await until(async () => {
          if ((await child(A).count()) && (await child(Z).count())) return true
          const more = children.locator('[data-directory-more]')
          if (await more.count()) await more.click()
          return false
        }, 60_000),
        "M's sub-projects do not list Alpha and Zulu",
      )
      const path = () => new URL(app.url()).pathname
      // a row opens its project at once, while the page checks it
      // (src/components/projectNavRows.tsx useNavOpen), so one press does
      await child(Z).click()
      const opened = await until(async () => atProject(path(), Z.num), 60_000)
      expect(opened, `Zulu's page did not open from the directory, which went to ${path()}`)
      // and the page shows Zulu, whose name the header holds
      const scope = app.locator('[data-scope-crumb] h1')
      expect(
        await until(async () => ((await scope.textContent()) ?? '').trim() === Z.name, 30_000),
        `the page opened from the directory shows ${(await scope.textContent()) ?? 'nothing'}, not ${Z.name}`,
      )
      // back in All projects, M unstarred leaves the Favorites
      await app.locator('[data-all-nav]').click()
      await app.locator(`[${m.page}]`).waitFor({ timeout: 30_000 })
      await search(M.name)
      await pressStar(false)
      expect(
        await until(
          async () =>
            (await favorites()) === 0 && (await starOf().getAttribute('aria-pressed')) === 'false',
          30_000,
        ),
        'M stays a favorite once unstarred',
      )
      starred = false
      return `found ${M.name} by the run's tag, starred it ahead of Alpha, listed Alpha and Zulu under it, opened Zulu from there and unstarred it again`
    } finally {
      if (starred)
        await evaluate(
          app,
          (id) => window.PLANNER.setFavorite({ id, org_id: window.PLANNER.homeOrg }, false),
          M.id,
        ).catch(() => {})
    }
  })
}

/** The step that checks the sidebar's project tree (sidebarProjectsCheck). */
export const SIDEBAR_PROJECTS_STEP = 'ui/sidebar-projects'

/** The marks the step waits for in the sidebar's tree
 *  (src/components/SidebarProjects.tsx). */
export const SIDEBAR_PROJECTS_MARKS = {
  tree: 'data-sidebar-projects',
  state: 'data-sidebar-projects-state',
  row: 'data-project-row',
  group: 'data-sidebar-group',
  children: 'data-sidebar-children',
  child: 'data-subproject-row',
  more: 'data-sidebar-children-more',
}

/** The sidebar's project tree on the deployment's navigation reads
 *  (projectNav.page and children), on the run's own project M, which Nora
 *  leads, and its sub-projects Alpha and Zulu, so the step adds no project.
 *  In the app it opens M's Board by its address, waits for the tree's
 *  list to answer and for M's lit row, which the tree reads on to wherever
 *  M sorts, and for Alpha and Zulu under it, pressing Load more while one
 *  is still to come. It stars M through the store and waits for the
 *  server's answer to put M's row in the tree's favorites, with one row
 *  for M in the tree. It opens Zulu from the tree, pressing again while
 *  the address has not moved, as the tree says in a toast that the
 *  workspace has not loaded a project yet, and waits for Zulu's address
 *  and lit row. The tree must show no scrollbar
 *  (scrollbar-width none). It unstars M and waits for M to leave the
 *  favorites; a failure unstars it through the store, so no later step
 *  meets the run's project as a favorite. It reads none of Nora's own
 *  favorites, which a deployment seeded before dataset version 10 does not
 *  hold, and must run before the run archives M. It needs a backend from
 *  v0.1.118 on. */
async function sidebarProjectsCheck() {
  const m = SIDEBAR_PROJECTS_MARKS
  await check(SIDEBAR_PROJECTS_STEP, async () => {
    const { M, A, Z } = run.projects
    expect(Number.isInteger(M.num), 'the run project has no number')
    const tree = app.locator(`aside [${m.tree}]`)
    const rowOf = (p) => tree.locator(`[${m.row}="${p.id}"]`)
    const children = tree.locator(`[${m.children}="${M.id}"]`)
    const child = (p) => children.locator(`[${m.child}="${p.id}"]`)
    const favorite = () => tree.locator(`[${m.group}="favorites"] [${m.row}="${M.id}"]`)
    const setStar = (on) =>
      evaluate(
        app,
        ([id, want]) => window.PLANNER.setFavorite({ id, org_id: window.PLANNER.homeOrg }, want),
        [M.id, on],
      )
    let starred = false
    try {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${M.num}`, {
        waitUntil: 'domcontentloaded',
      })
      // the tree's list from projectNav.page, and M's row, lit for the
      // scope, wherever M sorts
      await app.locator(`aside [${m.tree}][${m.state}="ok"]`).waitFor({ timeout: 60_000 })
      await tree.locator(`[${m.row}="${M.id}"][data-on]`).waitFor({ timeout: 60_000 })
      // M's sub-projects from projectNav.children
      expect(
        await until(async () => {
          if ((await child(A).count()) && (await child(Z).count())) return true
          const more = tree.locator(`[${m.more}]`)
          if (await more.count()) await more.click()
          return false
        }, 60_000),
        'the tree does not list Alpha and Zulu under M',
      )
      // a star from the store, which the server's answer puts first
      await setStar(true)
      starred = true
      expect(
        await until(
          async () => (await favorite().count()) === 1 && (await rowOf(M).count()) === 1,
          30_000,
        ),
        "M's row does not come once into the tree's favorites",
      )
      // Zulu opened from the tree
      const path = () => new URL(app.url()).pathname
      // a row opens its project at once, while the page checks it
      // (src/components/projectNavRows.tsx useNavOpen), so one press does
      await child(Z).locator('button').first().click()
      const opened = await until(async () => atProject(path(), Z.num), 60_000)
      expect(opened, `Zulu's page did not open from the tree, which went to ${path()}`)
      await tree.locator(`[${m.child}="${Z.id}"][data-on]`).waitFor({ timeout: 30_000 })
      // no scrollbar beside the tree
      eq(
        await evaluate(tree, (el) => getComputedStyle(el).scrollbarWidth),
        'none',
        "the tree's scrollbar-width",
      )
      // unstarred, M leaves the favorites
      await setStar(false)
      expect(
        await until(
          async () => (await favorite().count()) === 0 && (await rowOf(M).count()) === 1,
          30_000,
        ),
        'M stays in the favorites once unstarred',
      )
      starred = false
      return `lit ${M.name} wherever it sorts with Alpha and Zulu under it, moved it into the favorites and out again, and opened Zulu from the tree, which shows no scrollbar`
    } finally {
      if (starred) await setStar(false).catch(() => {})
    }
  })
}

/** The step that checks Settings › Projects › Deleted items
 *  (deletedItemsCheck). */
export const DELETED_ITEMS_STEP = 'ui/deleted-items'

/** The marks the step waits for on the Deleted items page
 *  (src/panels/settings/DeletedItems.tsx). */
export const DELETED_ITEMS_MARKS = {
  page: 'data-deleted-items',
  scope: 'data-deleted-scope',
  search: 'data-deleted-search',
  row: 'data-deleted-row',
  selectAll: 'data-select-all',
  next: 'data-deleted-page-next',
  count: 'data-deleted-count',
  restoreSelected: 'data-restore-selected',
  keepOpen: 'data-keep-open',
  menu: 'data-row-menu',
  deleteNow: 'data-delete-now',
  along: 'data-purge-along',
  showAll: 'data-show-all',
  end: 'data-deleted-page-end',
  state: 'data-deleted-state',
  // a row's task key and title, by which the export step's cleanup tells
  // its own item (exportItemOf)
  key: 'data-deleted-key',
  title: 'data-deleted-title',
  // what the cleanup's own reads of the page tell rows apart by
  // (deletedPageNow): every line, a task found inside another item, a
  // row's state, a row that shows no title, and the page's notes
  previous: 'data-deleted-page-previous',
  line: 'data-line',
  hit: 'data-deleted-hit',
  rowState: 'data-state',
  hidden: 'data-hidden-row',
  note: 'data-deleted-note',
  // the end line's Retry after a failed read or move
  // (src/components/pageFold.tsx)
  retry: 'data-page-retry',
}

/** The class of the app's visible toasts (src/App.tsx ToastHost). */
export const TOAST_HOST = 'planner-toast-host'

/** What the step restores and sees, one action of two calls. */
export const DELETED_ITEMS_EXPECTED = {
  tasks: 26,
  selected: '26 selected, 25 on other pages',
  /** the end toast, which adds how many tasks finish restoring in the
   *  background (src/lib/deletedItems.ts endText) */
  toast:
    /^Restored 26 tasks\.( (1 of them finishes|\d+ of them finish) restoring in the background\.)?$/,
  keepOpen:
    'Restoring them runs in steps. Keep Qivo open until it finishes. Closing or reloading Qivo stops it, and the steps already done stay done.',
  /** the end line of a search that matches nothing */
  none: (words) => `No deleted items match “${words}”.`,
}

/** Settings › Projects › Deleted items on the deployment's reads
 *  (deletedItems.page, roles and purgeSummary) and its restore and purge.
 *  Over REST the run makes 26 tasks titled `<tag> Deleted <n>` in Alpha
 *  and deletes them. In the app as Nora it opens Deleted items, searches
 *  `<tag> Deleted` and waits until the page says nothing matches it
 *  without projects, so the search has gone out before anything is
 *  selected, then picks the run's project M in Projects, chooses kind
 *  Tasks, opens the run of the 26 deletes that the page folds
 *  after its first rows (Show all), checks a first page of 25 with Next,
 *  selects it, goes Next and selects the rest, presses Restore 26
 *  selected, checks the window's keep-open paragraph and confirms, waits
 *  for "Restored 26 tasks.", which may add how many finish restoring in
 *  the background, and checks over REST that the 26 tasks are live. Then
 *  it makes
 *  `<tag> Deleted sub` over REST under M with two tasks and deletes it in
 *  the app (deleteProjectInApp), opens Deleted items again without a
 *  scope, searches the sub-project's name until it is the one row listed,
 *  opens Delete now… from its
 *  menu, waits until the window counts no earlier items, and deletes it
 *  for good, after which its row is gone. The 26 tasks go to Deleted
 *  items with M in the cleanup, which then deletes M's item for good with
 *  them (cleanup/app/purge-deleted). It needs a backend from
 *  v0.1.131 on. */
async function deletedItemsCheck() {
  const w = run.creds.writeToken
  const m = DELETED_ITEMS_MARKS
  const { M, A } = run.projects
  await check(DELETED_ITEMS_STEP, async () => {
    const made = []
    for (let n = 1; n <= DELETED_ITEMS_EXPECTED.tasks; n++)
      made.push(
        await restOk(w, 'POST', '/tasks', { project: A.id, title: `${run.tag} Deleted ${n}` }),
      )
    run.created.push(...made)
    for (const task of made) {
      const r = await rest(w, 'DELETE', `/tasks/${task.id}`)
      expect(r.status === 200, `DELETE ${task.key} answered HTTP ${r.status}`)
    }
    const open = async () => {
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects-deleted`, {
        waitUntil: 'domcontentloaded',
      })
      await app.locator(`[${m.page}]`).waitFor({ timeout: 60_000 })
    }
    await open()
    // The search goes first. The page waits a moment before it sends what
    // was typed, and a changed search clears the selection, so the step
    // waits until the page answers it, matching nothing without projects.
    const words = `${run.tag} Deleted`
    const holds = await typeSearch(app.locator(`[${m.search}]`), words, "Deleted items' search")
    const end = app.locator(`[${m.end}]`)
    const none = DELETED_ITEMS_EXPECTED.none(words)
    // the end line comes and goes as the list loads (a page of rows that
    // ends the list has none), so its text is read in one look that does
    // not wait for it
    const ended = async () => ((await end.allTextContents())[0] ?? '').trim()
    expect(
      await until(async () => (await holds()) && (await ended()) === none, 60_000),
      `the page without projects ends "${await ended()}", not "${none}"`,
    )
    // the run's project, from the shared picker's search. The picker must
    // close before the kinds, which lie under it. One Escape only clears a
    // typed search, and the press on Tasks then got through in Chromium
    // alone, where Playwright's scrolling moved the list from under it.
    await pickProject(app.locator(`[${m.scope}]`), run.tag, M.id)
    await app.getByRole('radio', { name: 'Tasks', exact: true }).click()
    const rows = app.locator(`[${m.row}]`)
    // one person's 26 deletes in a row are one run, which the page shows
    // folded after its first rows until Show all
    const showAll = app.locator(`[${m.showAll}]`)
    const settled = app.locator(`[${m.state}="ok"]`)
    expect(
      await until(async () => (await settled.count()) > 0 && (await showAll.count()) > 0, 60_000),
      `the first page shows ${await rows.count()} rows and no folded run`,
    )
    await showAll.first().click()
    expect(
      await until(async () => (await rows.count()) === 25, 60_000),
      `the first page holds ${await rows.count()} rows, not 25`,
    )
    await app.locator(`[${m.selectAll}]`).click()
    await app.locator(`[${m.next}]`).click()
    expect(
      await until(async () => (await rows.count()) === 1, 60_000),
      `the next page holds ${await rows.count()} rows, not 1`,
    )
    await app.locator(`[${m.selectAll}]`).click()
    eq(
      ((await app.locator(`[${m.count}]`).textContent()) ?? '').trim(),
      DELETED_ITEMS_EXPECTED.selected,
      'the selection across pages',
    )
    await app.locator(`[${m.restoreSelected}]`).first().click()
    eq(
      ((await app.locator(`[${m.keepOpen}]`).textContent()) ?? '').trim(),
      DELETED_ITEMS_EXPECTED.keepOpen,
      "the window's keep-open paragraph",
    )
    await app.getByRole('button', { name: 'Restore 26 tasks', exact: true }).click()
    // the visible toast, as a screen reader's region holds a copy of it
    await app
      .locator(`.${TOAST_HOST}`)
      .getByText(DELETED_ITEMS_EXPECTED.toast)
      .waitFor({ timeout: 120_000 })
    let live = 0
    expect(
      await until(async () => {
        live = 0
        for (const task of made)
          if ((await rest(w, 'GET', `/tasks/${task.id}`)).status === 200) live++
        return live === made.length
      }, 60_000),
      `${live} of ${made.length} tasks are live after the restore`,
    )
    // a sub-project of its own, deleted in the app, then for good
    const sub = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Deleted sub`,
      parent: M.id,
    })
    for (const title of [`${run.tag} bench one`, `${run.tag} bench two`])
      await restOk(w, 'POST', '/tasks', { project: sub.id, title })
    await deleteProjectInApp(w, sub)
    await open()
    const subHolds = await typeSearch(
      app.locator(`[${m.search}]`),
      `${run.tag} Deleted sub`,
      "Deleted items' search",
    )
    // an item's id is its own, so the row is found by the sub-project's name.
    // The page first shows its rows without the search, the newest delete
    // among them, and an answered search leaves that row alone. Until then a
    // menu opened on it closes when the answer comes.
    const row = app.locator(`[${m.row}]`, { hasText: sub.name })
    const listed = app.locator(`[${m.row}]`)
    expect(
      await until(
        async () => (await subHolds()) && (await listed.count()) === 1 && (await row.count()) === 1,
        60_000,
      ),
      `the search for ${sub.name} lists ${await listed.count()} rows`,
    )
    // the row lists the sub-project while its tasks still move into Deleted
    // items, and shows its menu once they all did
    await row.first().locator(`[${m.menu}]`).click({ timeout: 60_000 })
    await app.locator(`[${m.deleteNow}]`).click()
    const forGood = app.getByRole('button', { name: 'Delete for good', exact: true })
    expect(await until(async () => await forGood.isEnabled(), 60_000), 'Delete for good stays off')
    eq(
      ((await app.locator(`[${m.along}]`).textContent()) ?? '').trim(),
      '',
      'the items deleted from the sub-project earlier',
    )
    await forGood.click()
    expect(
      await until(async () => (await row.count()) === 0, 60_000),
      `${sub.name} is still in Deleted items`,
    )
    return `restored ${made.length} tasks from two pages as one action of two calls, and deleted ${sub.name} for good after Delete now counted no earlier items`
  })
}

/** The step that prepares, saves and unzips an organization export through
 *  the app (orgExportCheck). */
export const ORG_EXPORT_STEP = 'ui/org-export'

/** The marks the step waits for or reads on the export section
 *  (src/panels/OrganizationExport.tsx). */
export const ORG_EXPORT_MARKS = {
  section: 'data-org-export',
  state: 'data-export-state',
  // the latest job's id, so the step tells its own job from an earlier
  // ready archive
  id: 'data-export-id',
  delivery: 'data-export-delivery',
  start: 'data-export-start',
  saved: 'data-export-saved',
  recorded: 'data-export-recorded',
  sent: 'data-export-sent',
  bytes: 'data-export-bytes',
  lastExport: 'data-org-last-export',
  // the job's lines and the save's line, which orgExportShown prints
  status: 'aria-live',
}

/** The session flag under which the init script stands in for the save
 *  picker, so later navigations of the page keep the browser's own. */
export const ORG_EXPORT_PICKER_FLAG = 'stgchk-export-picker'

/** The file the stand-in picker answers, in the origin private file system. */
export const ORG_EXPORT_FILE = 'stgchk-org-export.zip'

/** The init script that answers showSaveFilePicker with a file of the
 *  origin private file system while the session flag is set, so the app's
 *  real createWritable, pipeTo and close run. The native picker cannot be
 *  pressed in a headless browser. It stands in only where the browser has
 *  a save picker of its own, since only there does the app save into a
 *  chosen file. */
export const ORG_EXPORT_PICKER = `(() => {
  try {
    if (sessionStorage.getItem('${ORG_EXPORT_PICKER_FLAG}') !== '1') return
  } catch {
    return
  }
  if (typeof window.showSaveFilePicker !== 'function') return
  window.showSaveFilePicker = async () => {
    const root = await navigator.storage.getDirectory()
    return await root.getFileHandle('${ORG_EXPORT_FILE}', { create: true })
  }
})()`

/** How long the step waits for the export to be ready. */
export const ORG_EXPORT_READY_MS = 5 * 60_000

/** How long the step waits for a started download of the archive to end. */
export const ORG_EXPORT_DOWNLOAD_MS = 2 * 60_000

/** The id of the export a download's address serves, the last part of its
 *  /exports/ path (convex/http.ts), or null for another address. The
 *  address is a signed link, so it stays in memory and is never printed. */
export function exportOfLink(url) {
  try {
    const { pathname } = new URL(url)
    const at = pathname.lastIndexOf('/exports/')
    const id = at < 0 ? '' : pathname.slice(at + '/exports/'.length)
    return id !== '' && !id.includes('/') ? id : null
  } catch {
    return null
  }
}

/** How a page saves an export (src/lib/orgExport.ts exportWay, outside the
 *  desktop app): into a chosen file in a secure context that has a save
 *  picker, else by its download link. */
export const exportWayOf = ({ secure, picker }) => (secure && picker ? 'file' : 'link')

/** What the export section shows now, for the message of a wait that ended
 *  without what it waited for: its state, how the page saves, and the
 *  visible text of its status lines, on one line and shortened. That text
 *  holds dates, sizes, record counts, section names, the names of the
 *  organization's people, the chosen file's name and sentences that the
 *  app and the server write. The page never puts the download's signed
 *  link in it. Never fails. */
async function orgExportShown() {
  const m = ORG_EXPORT_MARKS
  let seen
  try {
    seen = await evaluate(
      app,
      ([section, state, delivery, status]) => {
        const el = document.querySelector(`[${section}][${state}]`)
        if (el === null) return null
        return {
          state: el.getAttribute(state),
          delivery: el.getAttribute(delivery),
          text: el.querySelector(`[${status}]`)?.innerText ?? '',
        }
      },
      [m.section, m.state, m.delivery, m.status],
      10_000,
    )
  } catch {
    return 'the page did not say what the export section shows'
  }
  if (seen === null) return 'the export section is not on the page'
  const text = seen.text.replace(/\s+/g, ' ').trim()
  const shown = text.length > 400 ? `${text.slice(0, 397)}...` : text
  return `the export section reads ${seen.state}, its way to save is ${seen.delivery} and it shows ${JSON.stringify(shown)}`
}

/** Settings › Organization › General › Export data on the deployment's
 *  export job (orgExport.request, status and claimDownload, the /exports/
 *  route) and its record (orgRemovals.recordExport), as Nora on t0's
 *  organization. Over REST the run makes `<tag> Exported deleted` in Alpha
 *  and deletes it, so the archive holds a Deleted item of the run's own.
 *  With the stand-in picker on (ORG_EXPORT_PICKER) it opens the page,
 *  waits for the section's state from the deployment's answer, checks that
 *  the page saves into a chosen file where the browser has a save picker
 *  (Chromium) and by a download link where it has none (Firefox and
 *  WebKit, as Safari), presses Export data, waits until the
 *  section shows its own job, collecting or under another id than the
 *  latest before, so an earlier ready archive never stands in for it, and
 *  then until that job is ready (ORG_EXPORT_READY_MS for both, the time
 *  it took in its note). By the link the browser must then start a
 *  download and the section say it was sent, and the step reads the
 *  downloaded file, the one whose address names this export
 *  (exportOfLink), ended within ORG_EXPORT_DOWNLOAD_MS. The app cannot
 *  confirm a download, so the
 *  step checks that no saved line or record mark shows and that the
 *  record line is as before. Into a file it waits
 *  for the saved line and the recorded mark and reads the file back from the
 *  origin private file system. Either way it unzips the file with fflate and checks the
 *  manifest (format qivo-organization-export, version 4, the
 *  organization's slug), that data/tasks holds t0, that deleted/tasks and
 *  deleted/items hold the deleted task, that no file contents are in it,
 *  and that its size is the panel's archive_bytes. After a save into a
 *  file the record line must
 *  show today's date as the page formats it. Its finally deletes the file,
 *  turns the stand-in off and deletes the run's Deleted item for good, on
 *  a failure too. It finds the item by its id in the archive, or, when the
 *  step failed before it read the archive, in Settings › Projects ›
 *  Deleted items searched by the task's tagged title, once the search
 *  answered and only as the one row of the task's key and title. A purge
 *  that is refused, fails or finds no such row is a NOTE, since the item
 *  then goes with M's own Deleted item in the run's cleanup
 *  (cleanup/app/purge-deleted), or in the sweep's (purgeExportItem). It
 *  writes on t0's organization what an admin's export writes: a job with
 *  its parts for four hours and its rows for 30 days, the end of an
 *  earlier ready archive, and the organization's last saved export
 *  (last_export_confirmed_at). It needs
 *  a backend from the release after v0.1.161 on, whose record takes the
 *  export's id. */
async function orgExportCheck() {
  const w = run.creds.writeToken
  const m = ORG_EXPORT_MARKS
  const { A } = run.projects
  await check(ORG_EXPORT_STEP, async () => {
    const title = `${run.tag} Exported deleted`
    const gone = await restOk(w, 'POST', '/tasks', { project: A.id, title })
    run.created.push(gone)
    const r = await rest(w, 'DELETE', `/tasks/${gone.id}`)
    expect(r.status === 200, `DELETE ${gone.key} answered HTTP ${r.status}`)
    let itemId = null
    // the downloads the page starts, by the link way
    const downloads = []
    const onDownload = (download) => downloads.push(download)
    await part().context.addInitScript(ORG_EXPORT_PICKER)
    try {
      await showApp()
      await evaluate(app, (flag) => sessionStorage.setItem(flag, '1'), ORG_EXPORT_PICKER_FLAG)
      await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/org-general`, {
        waitUntil: 'domcontentloaded',
      })
      const section = app.locator(`[${m.section}][${m.state}]`)
      await section.waitFor({ timeout: 60_000 })
      expect(
        await until(async () => (await section.getAttribute(m.state)) !== 'unknown', 60_000),
        'the export section never read the deployment',
      )
      const way = exportWayOf(
        await evaluate(app, () => ({
          secure: window.isSecureContext,
          picker: typeof window.showSaveFilePicker === 'function',
        })),
      )
      // Chromium has a save picker, so there the file way is checked, never
      // passed over
      if (cfg.browser === 'chromium') eq(way, 'file', 'how Chromium saves an export')
      eq(await section.getAttribute(m.delivery), way, 'how the page saves an export')
      // by the link the browser downloads the archive once it is ready
      if (way === 'link') app.on('download', onDownload)
      // the record line comes with an answer of its own, after the section's
      const lastExport = async () => {
        const line = app.locator(`[${m.lastExport}]`)
        await line.waitFor({ timeout: 60_000 })
        return ((await line.textContent()) ?? '').trim()
      }
      const recordedBefore = way === 'link' ? await lastExport() : null
      const before = await section.getAttribute(m.state)
      if (before === 'collecting')
        throw new Error('an export of the organization is already being prepared')
      // an earlier ready archive, within its four hours, reads ready too
      const earlier = await section.getAttribute(m.id)
      const started = Date.now()
      await app.locator(`[${m.start}]`).click()
      const own = async () =>
        (await section.getAttribute(m.state)) === 'collecting' ||
        (await section.getAttribute(m.id)) !== earlier
      if (!(await until(own, ORG_EXPORT_READY_MS)))
        fail(
          `the section still shows the export from before the press, ${earlier ?? 'none'}; ${await orgExportShown()}`,
        )
      const ready = await until(
        async () =>
          (await section.getAttribute(m.id)) !== earlier &&
          (await section.getAttribute(m.state)) === 'ready',
        Math.max(1, ORG_EXPORT_READY_MS - (Date.now() - started)),
      )
      if (!ready)
        fail(
          `the export is not ready after ${ORG_EXPORT_READY_MS / 60_000} minutes; ${await orgExportShown()}`,
        )
      const took = Math.round((Date.now() - started) / 1000)
      let zip
      if (way === 'link') {
        if (!(await until(async () => (await app.locator(`[${m.sent}]`).count()) > 0, 60_000)))
          fail(
            `the page never said that the browser is downloading the export; ${await orgExportShown()}`,
          )
        // this job's download, by the export's id in its address. An
        // earlier job's, started as the page opened, is another export's.
        const ownId = await section.getAttribute(m.id)
        const mine = () => downloads.find((each) => exportOfLink(each.url()) === ownId)
        expect(
          await until(() => mine() !== undefined, 60_000),
          `the browser started no download of the ready export, and ${downloads.length === 1 ? '1 download' : `${downloads.length} downloads`} of other addresses`,
        )
        const download = mine()
        try {
          zip = new Uint8Array(
            readFileSync(
              await within(
                download.path(),
                ORG_EXPORT_DOWNLOAD_MS,
                `the download of the export did not finish in ${ORG_EXPORT_DOWNLOAD_MS / 60_000} minutes`,
              ),
            ),
          )
        } catch (error) {
          await download.cancel().catch(() => {})
          throw error
        }
        // nothing confirms a download, so nothing may record the save
        eq(await app.locator(`[${m.recorded}]`).count(), 0, 'record marks after a download')
        eq(await app.locator(`[${m.saved}]`).count(), 0, 'saved lines after a download')
        eq(await lastExport(), recordedBefore, 'the record line after a download')
      } else {
        const recorded = app.locator(`[${m.recorded}]`)
        if (!(await until(async () => (await recorded.count()) > 0, 120_000)))
          fail(`the page never said whether the save was recorded; ${await orgExportShown()}`)
        eq(
          await recorded.first().getAttribute(m.recorded),
          'true',
          'the record of the saved export',
        )
        const saved = await evaluate(
          app,
          async (name) => {
            const root = await navigator.storage.getDirectory()
            const file = await (await root.getFileHandle(name)).getFile()
            const data = new Uint8Array(await file.arrayBuffer())
            let text = ''
            for (let i = 0; i < data.length; i += 0x8000)
              text += String.fromCharCode(...data.subarray(i, i + 0x8000))
            return btoa(text)
          },
          ORG_EXPORT_FILE,
          60_000,
        )
        zip = new Uint8Array(Buffer.from(saved, 'base64'))
      }
      const bytes = Number(await app.locator(`[${m.bytes}]`).first().getAttribute(m.bytes))
      eq(zip.length, bytes, 'the saved file against the archive size')
      const { unzipSync, strFromU8 } = await import('fflate')
      const entries = unzipSync(zip)
      const names = Object.keys(entries)
      const manifest = JSON.parse(strFromU8(entries['manifest.json']))
      eq(manifest.format, 'qivo-organization-export', 'the manifest format')
      eq(manifest.version, 4, 'the manifest version')
      eq(manifest.organization?.slug, ORG_SLUG, "the manifest's organization")
      const rows = (folder) =>
        names
          .filter((name) => name.startsWith(`${folder}/`) && name.endsWith('.json'))
          .flatMap((name) => JSON.parse(strFromU8(entries[name])))
      expect(
        rows('data/tasks').some((row) => row.id === run.t0.id),
        `data/tasks does not hold ${run.t0.key}`,
      )
      expect(
        rows('deleted/tasks').some((row) => row.id === gone.id),
        `deleted/tasks does not hold ${gone.key}`,
      )
      const item = rows('deleted/items').find((row) => row.target_id === gone.id)
      expect(item !== undefined, `deleted/items holds no item of ${gone.key}`)
      itemId = item.id
      expect(!names.some((name) => name.startsWith('files/')), 'the archive holds file contents')
      if (way === 'link')
        return `prepared t0's organization's export in ${took} s, downloaded ${bytes} bytes by the link, which the app cannot confirm, and found ${run.t0.key} and the deleted ${gone.key} in the archive`
      const today = await evaluate(app, () =>
        new Date().toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }),
      )
      const line = ((await app.locator(`[${m.lastExport}]`).textContent()) ?? '').trim()
      expect(
        line.startsWith(`Last saved export confirmed on ${today}.`),
        `the record line reads ${short(line)}`,
      )
      return `prepared t0's organization's export in ${took} s, saved ${bytes} bytes into the chosen file, recorded it, and found ${run.t0.key} and the deleted ${gone.key} in the archive`
    } finally {
      app.off('download', onDownload)
      // a download that still runs is stopped first, since its delete would
      // wait for it to end. A finished one takes no harm from the cancel.
      for (const download of downloads) {
        await download.cancel().catch(() => {})
        await within(download.delete(), SHOT_MS, 'the download was not deleted').catch(() => {})
      }
      await evaluate(
        app,
        async ([flag, name]) => {
          sessionStorage.removeItem(flag)
          try {
            await (await navigator.storage.getDirectory()).removeEntry(name)
          } catch {
            // nothing was saved
          }
        },
        [ORG_EXPORT_PICKER_FLAG, ORG_EXPORT_FILE],
      ).catch(() => {})
      await purgeExportItem(itemId, gone, title)
    }
  })
}

/** Deletes the export step's own Deleted item of task `gone` for good:
 *  `itemId`, the archive's item whose target is the task, or, without one,
 *  the one row Settings › Projects › Deleted items lists with the task's
 *  key and tagged `title` under the run's project M (deletedTaskItem). It
 *  purges no other id. Says a NOTE when it finds no such item, or when
 *  Delete now is refused or fails, since the item then goes with M's own
 *  Deleted item in the run's cleanup or the sweep's (purgeDeleted), and
 *  never fails the step itself. */
async function purgeExportItem(itemId, gone, title) {
  const label = `${ORG_EXPORT_STEP}/deleted-item`
  try {
    const found = itemId === null ? await deletedTaskItem({ key: gone.key, title }) : { id: itemId }
    if (found.id === null) {
      say(
        'NOTE',
        label,
        `deleted nothing, as ${found.why}; ${gone.key}'s Deleted item goes with M's in the cleanup`,
      )
      return
    }
    const id = found.id
    const outcome = await inApp(
      (id) => window.PLANNER.purgeDeletedItems([{ id, org_id: window.PLANNER.homeOrg }]),
      id,
      60_000,
    )
    if (!outcome?.done?.includes(id) && !outcome?.stepping?.includes(id))
      say(
        'NOTE',
        label,
        `Delete now of ${gone.key}'s Deleted item was not done (${short(JSON.stringify(outcome))}); it goes with M's in the cleanup`,
      )
  } catch (error) {
    say(
      'NOTE',
      label,
      `could not delete ${gone.key}'s Deleted item for good: ${short(String(error?.message ?? error))}`,
    )
  }
}

/** Which Deleted items row on screen is the item of task `own`, from
 *  `rows` as the page lists them ({ id, key, title }, null for a missing
 *  mark). It answers undefined while the search for `own.title` has not
 *  answered, as the page keeps its earlier rows until it does, which shows
 *  as no row or a row of another title. Then it answers `{ id }` of the one
 *  row of `own.key` and `own.title`, or `{ id: null, why }` when no row or
 *  more than one has that key. */
export function exportItemOf(rows, own) {
  if (rows.length === 0 || rows.some((row) => row.title !== own.title)) return undefined
  const mine = rows.filter((row) => row.key === own.key && row.id)
  if (mine.length === 1) return { id: mine[0].id }
  return {
    id: null,
    why: `Deleted items lists ${mine.length === 0 ? 'no row' : `${mine.length} rows`} of ${own.key} titled “${own.title}”`,
  }
}

/** The run's Deleted item of task `own` ({ key, title }), deleted from a
 *  sub-project of the run's project M, as Settings › Projects › Deleted
 *  items lists it for that scope, kind Tasks and the title as its search.
 *  It answers `{ id }` once the search answered with the one row of the
 *  task (exportItemOf), else `{ id: null, why }`, also when the search
 *  lists nothing or has not answered within a minute. */
async function deletedTaskItem(own) {
  const m = DELETED_ITEMS_MARKS
  const { M } = run.projects
  await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects-deleted`, {
    waitUntil: 'domcontentloaded',
  })
  await app.locator(`[${m.page}]`).waitFor({ timeout: 60_000 })
  await pickProject(app.locator(`[${m.scope}]`), M.name, M.id)
  await app.getByRole('radio', { name: 'Tasks', exact: true }).click()
  const holds = await typeSearch(app.locator(`[${m.search}]`), own.title, "Deleted items' search")
  const none = DELETED_ITEMS_EXPECTED.none(own.title)
  let found = { id: null, why: `the search for “${own.title}” did not answer within a minute` }
  await until(async () => {
    if (!(await holds())) return false
    if ((await app.locator(`[${m.state}="ok"]`).count()) === 0) return false
    const ends = await app.locator(`[${m.end}]`).allTextContents()
    if (ends.some((line) => line.trim() === none)) {
      found = { id: null, why: `Deleted items lists nothing for “${own.title}”` }
      return true
    }
    const rows = await app.locator(`[${m.row}]`).evaluateAll(
      (els, [row, key, title]) =>
        els.map((el) => ({
          id: el.getAttribute(row),
          key: el.querySelector(`[${key}]`)?.textContent?.trim() ?? null,
          title: el.querySelector(`[${title}]`)?.textContent?.trim() ?? null,
        })),
      [m.row, m.key, m.title],
    )
    const mine = exportItemOf(rows, own)
    if (mine === undefined) return false
    found = mine
    return true
  }, 60_000)
  return found
}

/** The Settings page Archived tasks opens with its search as the first
 *  control, focused, and the server search finds `target`, a task the run
 *  archived in its project (#143). Its key is the search, because a key
 *  matches no other task of the run's project. The project is chosen
 *  through the shared project picker, found by its name. */
async function archivedTasksPageCheck(target) {
  await check('ui/archived-tasks-page', async () => {
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects-archived-tasks`, {
      waitUntil: 'domcontentloaded',
    })
    const page = app.locator('[data-archived-tasks]')
    await page.waitFor({ timeout: 45_000 })
    const box = page.locator('[data-archive-search]')
    await box.waitFor()
    expect(
      await evaluate(page, (el) => {
        const first = el.querySelector('input, select, textarea, button, a[href]')
        return first?.hasAttribute('data-archive-search') === true
      }),
      'the search is not the first control',
    )
    expect(
      await evaluate(box, (el) => el === document.activeElement),
      'the search does not have focus when the page opens',
    )
    await pickProject(
      page.locator('[data-archive-project]'),
      run.projects.M.name,
      run.projects.M.id,
    )
    // without a search the newest archived tasks are listed
    await page.locator(`[data-archive-row="${target.id}"]`).waitFor()
    expect(
      (await page.locator('[data-archive-row]').count()) > 1,
      'the project lists only one archived task without a search',
    )
    const byKey = await typeSearch(box, target.key, "Archived tasks' search")
    expect(
      await until(async () => {
        if (!(await byKey())) return false
        const rows = await page
          .locator('[data-archive-row]')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-archive-row')))
        return rows.length === 1 && rows[0] === target.id
      }),
      `the search for ${target.key} did not list exactly that task`,
    )
    eq(
      (await page.locator('[data-archive-count]').textContent())?.trim(),
      '1 found',
      'the count line',
    )
    const nothing = `${run.tag} no such task`
    const noMatch = await typeSearch(box, nothing, "Archived tasks' search")
    const none = page.getByText(`No archived tasks match “${nothing}”.`)
    expect(
      await until(async () => (await noMatch()) && (await none.isVisible()), 30_000),
      `the search for ${nothing} does not say no archived task matches`,
    )
    return `found ${target.key} by search`
  })
}

/** The step that checks the old All projects addresses and a numbered
 *  project page (oldPathsCheck). */
export const OLD_PATHS_STEP = 'ui/old-paths'

/** The step's own cleanup, reported apart from the step. */
export const OLD_PATHS_CLEANUP = 'cleanup/old-paths'

/** The marks the step waits for: the sidebar's Projects title, which opens
 *  All projects, and its lit mark (src/components/SidebarProjects.tsx), the
 *  project chooser, a project page's state
 *  (src/panels/settings/ProjectSettings.tsx) and a Settings page
 *  (src/panels/Settings.tsx). */
export const OLD_PATHS_MARKS = {
  allNav: 'data-all-nav',
  lit: 'data-on',
  chooser: 'data-project-chooser',
  projectPage: 'data-project-settings-state',
  settingsPage: 'data-settings-page',
}

/** The old addresses and a numbered project page on the deployment's
 *  answers. In the app as Nora it opens `/board/all`, an address that once
 *  named all projects, which must give way to the startup rule's page, a
 *  project's view or the project chooser, with the sidebar's Projects
 *  title, which opens All projects, unlit.
 *  Over REST with Nora's write token it makes `<tag> Old paths` led by the
 *  Standard agent and removes Nora's automatic User grant (DELETE with
 *  on_held_tasks leave), so she only manages it, then opens its numbered
 *  Settings address, which the deployment's projectSettings.get must answer
 *  by organization and number: the page shows the project's name and keeps
 *  the numbered address, also after a reload. A number no project holds,
 *  the run's largest plus 100,000, opens the account page. The project is
 *  deleted at the end by the app's store, also after a failure
 *  (deleteProjectInApp), under OLD_PATHS_CLEANUP, and the sweep finds one
 *  left behind as it finds ui/admin-management's. It must run before the
 *  run archives M and needs a backend from the release that takes get by
 *  number; against an older one the numbered page shows its failure and
 *  the step fails. */
async function oldPathsCheck() {
  const w = run.creds.writeToken
  const std = run.agents.std
  const m = OLD_PATHS_MARKS
  const path = () => new URL(app.url()).pathname
  let project = null
  await check(OLD_PATHS_STEP, async () => {
    // 1. the old address takes the startup rule, with the title unlit
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/all`, {
      waitUntil: 'domcontentloaded',
    })
    expect(
      await until(
        async () =>
          !path().endsWith('/all') &&
          ((await app.locator(`[${m.chooser}]`).count()) > 0 ||
            (await app.locator('[data-workspace-view] [data-board-root]').count()) > 0),
        60_000,
      ),
      `the old address did not give way to the startup rule, at ${path()}`,
    )
    eq(
      await app.locator(`aside [${m.allNav}]`).getAttribute(m.lit),
      null,
      "the sidebar's Projects title after the old address",
    )
    const landed = path()
    // 2. a project Nora only manages, by its numbered Settings address
    const name = `${run.tag} Old paths`
    project = await restOk(w, 'POST', '/projects', { name, lead_id: std.id })
    await restOk(w, 'DELETE', `/projects/${project.id}/access/users/${run.nora.id}`, {
      on_held_tasks: 'leave',
    })
    expect(Number.isInteger(project.num), 'the run project has no number')
    const address = `/app/${ORG_SLUG}/settings/project/${project.num}`
    const showsPage = async () => {
      await app.locator(`[${m.projectPage}="ok"]`).waitFor({ timeout: 60_000 })
      expect(
        await until(
          async () =>
            ((await app.locator(`[${m.settingsPage}] h1`).textContent()) ?? '').includes(name),
          30_000,
        ),
        `the numbered page does not name ${name}`,
      )
      eq(path(), address, "the numbered page's address")
    }
    await app.goto(`${cfg.appOrigin}${address}`, { waitUntil: 'domcontentloaded' })
    await showsPage()
    await app.reload({ waitUntil: 'domcontentloaded' })
    await showsPage()
    // 3. a number no project holds opens the account page
    const nums = [...(await projectRows(w)), ...(await projectRows(w, { archived: true }))].map(
      (p) => p.num ?? 0,
    )
    const free = Math.max(project.num, ...nums) + 100_000
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/project/${free}`, {
      waitUntil: 'domcontentloaded',
    })
    await app.locator(`[${m.settingsPage}="account"]`).waitFor({ timeout: 60_000 })
    eq(path(), '/app/~/settings/account', 'the address of a number no project holds')
    return `/board/all gave way to ${landed}, ${name} opened by its number ${project.num} and kept it through a reload, and number ${free} opened the account page`
  })
  // the step's own cleanup, also after a failure, under its own id
  if (project) await check(OLD_PATHS_CLEANUP, () => deleteProjectInApp(w, project))
}

/** The step that checks startup selection (startupSelectionCheck). */
export const STARTUP_SELECTION_STEP = 'ui/startup-selection'

/** The marks the step waits for on the project chooser
 *  (src/components/ProjectChooser.tsx) and the shared picker's panel in it
 *  (src/components/ProjectPicker.tsx). */
export const STARTUP_SELECTION_MARKS = {
  chooser: 'data-project-chooser',
  state: 'data-project-chooser-state',
  note: 'data-project-chooser-note',
  search: 'data-project-picker-search',
  pick: 'data-project-pick',
}

/** What the chooser says when the project the person opened last is no
 *  longer available to them. */
export const STARTUP_LOST_NOTE = 'The project you opened last is no longer available to you.'

/** Startup selection on the deployment's projectNav.resolve and the shared
 *  picker's reads (projectNav.page and search). Over REST the run makes
 *  `<tag> Startup` with a sub-project `<tag> Startup sub` (S and S1), so
 *  Nora leads them. In the app as Nora it opens S1's Board by its address,
 *  waits for its answer and until the app remembers S1
 *  (PLANNER.loadUI().lastProject), which it sends to the server at once.
 *  It opens My view and All projects in the same page, which must leave
 *  that as it is, clears the browser's copy of the preferences, so the
 *  next page reads the server's, and opens the bare address, which must
 *  show S1's view and address with no project chooser meanwhile but its
 *  checking state. Over REST it archives S, opens the bare address again,
 *  waits for the chooser's lost state and its note, searches the run's tag
 *  in the chooser and presses M, which must open M's view and address. It
 *  writes only the run's own projects and Nora's preferences, which name M
 *  at its end; S goes in the cleanup, and the tag sweep finds it archived.
 *  It reads none of Nora's favorites and must run before the run archives
 *  M. It needs a backend from v0.1.126 on. */
async function startupSelectionCheck() {
  const w = run.creds.writeToken
  const m = STARTUP_SELECTION_MARKS
  await check(STARTUP_SELECTION_STEP, async () => {
    const { M } = run.projects
    const S = await restOk(w, 'POST', '/projects', { name: `${run.tag} Startup` })
    run.projects.S = S
    const S1 = await restOk(w, 'POST', '/projects', {
      name: `${run.tag} Startup sub`,
      parent: S.id,
    })
    expect(Number.isInteger(S1.num), 'the run sub-project has no number')
    const path = () => new URL(app.url()).pathname
    const remembered = () =>
      evaluate(app, () => window.PLANNER.loadUI().lastProject?.project_id ?? null)
    const heading = app.locator('[data-scope-crumb] h1')
    const chooser = app.locator(`[${m.chooser}]`)
    /** Waits until project `p`'s view shows, by its name and its address,
     *  answering every chooser state seen meanwhile. */
    const opens = async (p) => {
      const seen = new Set()
      const shown = await until(async () => {
        // one look that does not wait, since the chooser goes as the
        // project opens and a read that waits for it then times out
        const states = await chooser.evaluateAll(
          (els, name) => els.map((el) => el.getAttribute(name)),
          m.state,
        )
        for (const state of states) seen.add(state)
        return atProject(path(), p.num) && (await heading.textContent())?.trim() === p.name
      }, 60_000)
      expect(shown, `${p.name}'s view did not open, at ${path()}`)
      return [...seen]
    }
    // 1. S1's Board by its address, remembered at once
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/board/p/${S1.num}`, {
      waitUntil: 'domcontentloaded',
    })
    await app
      .locator('[data-workspace-view] [data-board-root][data-board-state="ok"]')
      .waitFor({ timeout: 60_000 })
    expect(
      await until(async () => (await remembered()) === S1.id, 30_000),
      'the app does not remember S1',
    )
    // 2. My view and All projects leave it as it is
    await app.locator('aside [data-mine-nav]').click()
    expect(await until(async () => path().endsWith('/mine'), 30_000), 'My view did not open')
    await app.locator('aside [data-all-nav]').click()
    expect(await until(async () => path().endsWith('/projects'), 30_000), 'the directory')
    eq(await remembered(), S1.id, 'the remembered project after My view and All projects')
    // the next page reads the server's copy, not the browser's
    await evaluate(app, () => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith('planner.ui.v1:')) localStorage.removeItem(key)
    })
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}`, { waitUntil: 'domcontentloaded' })
    const states = await opens(S1)
    expect(
      states.every((state) => state === 'checking'),
      `the bare address showed the chooser as ${states.join(', ')} before S1`,
    )
    // 3. S archived, the bare address shows the chooser with its note
    await restOk(w, 'PATCH', `/projects/${S.id}`, { archived: true })
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}`, { waitUntil: 'domcontentloaded' })
    await app.locator(`[${m.chooser}][${m.state}="lost"]`).waitFor({ timeout: 60_000 })
    eq(
      (await app.locator(`[${m.chooser}] [${m.note}]`).textContent())?.trim(),
      STARTUP_LOST_NOTE,
      "the chooser's note",
    )
    const holds = await typeSearch(
      app.locator(`[${m.chooser}] [${m.search}]`),
      run.tag,
      "the chooser's search",
    )
    const pick = app.locator(`[${m.chooser}] [${m.pick}="${M.id}"]`)
    expect(
      await until(async () => (await holds()) && (await pick.isVisible()), 60_000),
      `the chooser does not list ${M.name} for the run tag`,
    )
    await pick.click()
    await opens(M)
    expect(
      await until(async () => (await remembered()) === M.id, 30_000),
      'the app does not remember M after the pick',
    )
    return `opened ${S1.name} by its address, again from the bare address after one check with the server's copy, and the chooser with its note once ${S.name} was archived, where ${M.name} opened`
  })
}

/** The step that chooses projects through the shared project picker
 *  (projectPickerCheck). */
export const PICKER_STEP = 'ui/project-picker'

/** What the picker and the pages around it say and mark, which the step
 *  waits for (src/components/ProjectPicker.tsx,
 *  src/panels/settings/ArchivedTasks.tsx). */
export const PICKER_EXPECTED = {
  /** the separator between a sub-project's project and its own name */
  place: ' › ',
  /** a row's open button, by the task's id */
  open: 'data-archive-open',
  /** a chosen project's chip, by the project's id */
  chip: 'data-archive-pick',
  /** a top-level row's arrow, by the project's id */
  expand: 'data-project-expand',
  /** the trigger's mark while it reads Loading… */
  busy: 'data-project-picker-busy',
}

/** Archived tasks chooses through the shared project picker on the
 *  deployment's navigation reads, and opens a task over Settings; Search
 *  narrows through the same picker. `tasks` are the run's three archived
 *  tasks, 1 and 3 in Alpha and 2 in Zulu. It only reads, and must run
 *  before the run archives its project. */
async function projectPickerCheck(tasks) {
  await check(PICKER_STEP, async () => {
    const { M, A, Z } = run.projects
    const [one, two, three] = tasks
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/settings/projects-archived-tasks`, {
      waitUntil: 'domcontentloaded',
    })
    const page = app.locator('[data-archived-tasks]')
    await page.waitFor({ timeout: 45_000 })
    const listed = () =>
      page
        .locator('[data-archive-row]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-archive-row')).sort())
    const exactly = async (ids) =>
      until(async () => JSON.stringify(await listed()) === JSON.stringify([...ids].sort()))
    // Alpha and Zulu from projectNav.children, both chosen, once the page
    // resolved the project it may open on
    const trigger = page.locator('[data-archive-project]')
    await settledPicker(trigger)
    await trigger.click()
    const field = app.locator('[data-project-picker-search]')
    const byM = await typeSearch(field, M.name, "the project picker's search")
    // the page opens on the project of the scope behind Settings, which
    // can be M; chosen whole, it includes Alpha and Zulu, so it comes off
    const whole = app.locator(`[data-project-pick="${M.id}"]`)
    expect(
      await until(async () => (await byM()) && (await whole.isVisible()), 30_000),
      `the project picker does not list ${M.name} for its name`,
    )
    if ((await whole.getAttribute('aria-checked')) === 'true') await whole.click()
    await app.locator(`[${PICKER_EXPECTED.expand}="${M.id}"]`).click()
    for (const p of [A, Z]) {
      const row = app.locator(`[data-project-pick="${p.id}"]`)
      await row.waitFor({ timeout: 30_000 })
      await row.click()
    }
    await field.fill('')
    await field.press('Escape')
    expect(
      await exactly([one.id, two.id, three.id]),
      'Alpha and Zulu do not list exactly 1, 2 and 3',
    )
    await page.locator(`[${PICKER_EXPECTED.chip}="${Z.id}"]`).click()
    expect(await exactly([one.id, three.id]), 'Alpha alone does not list exactly 1 and 3')
    // Zulu by its own name, with its project, from projectNav.search
    await trigger.click()
    const byZ = await typeSearch(field, Z.name, "the project picker's search")
    const zulu = app.locator(`[data-project-pick="${Z.id}"]`)
    expect(
      await until(async () => (await byZ()) && (await zulu.isVisible()), 30_000),
      `the project picker does not list ${Z.name} for its name`,
    )
    eq(
      ((await zulu.textContent()) ?? '').trim(),
      `${M.name}${PICKER_EXPECTED.place}${Z.name}`,
      'the search row of Zulu',
    )
    await field.press('Escape')
    await field.press('Escape')
    await field.waitFor({ state: 'detached', timeout: 10_000 })
    // a row opens its task over Settings, read-only with its text
    await page.locator(`[${PICKER_EXPECTED.open}="${three.id}"]`).click()
    const opened = app.locator('[role="dialog"][data-task-archived]')
    await opened.waitFor({ timeout: 30_000 })
    expect(
      await until(async () =>
        ((await opened.locator('[data-task-description]').textContent()) ?? '').includes(
          archivedNotes(),
        ),
      ),
      `the window of ${three.key} does not show its description`,
    )
    expect(
      app.url().endsWith('/settings/projects-archived-tasks'),
      `the address left Archived tasks: ${app.url()}`,
    )
    await opened.locator('[data-task-close]').click()
    await opened.waitFor({ state: 'detached', timeout: 10_000 })
    expect(await exactly([one.id, three.id]), 'the page lost its rows when the window closed')
    eq(await page.locator(`[${PICKER_EXPECTED.chip}="${A.id}"]`).count(), 1, "Alpha's chip")
    // Search narrowed to Zulu finds only the task archived there
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/projects`, {
      waitUntil: 'domcontentloaded',
    })
    const search = app.locator('button[data-sidebar-search]')
    await search.waitFor({ timeout: 60_000 })
    await search.click()
    const palette = app.getByRole('dialog', { name: 'Search tasks and projects', exact: true })
    await pickProject(palette.locator('[data-palette-scope]'), Z.name, Z.id, false)
    eq(
      ((await palette.locator('[data-palette-scope]').textContent()) ?? '').trim(),
      `${M.name}${PICKER_EXPECTED.place}${Z.name}`,
      'Search in',
    )
    await palette.locator('[data-palette-archived]').click()
    const searched = await typeSearch(
      palette.getByRole('combobox', { name: 'Search tasks and projects' }),
      `${run.tag} archived`,
      'the Search palette',
    )
    const results = () =>
      palette
        .locator('[cmdk-item]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-value')))
    expect(
      await until(async () => {
        if (!(await searched())) return false
        const busy = await palette.locator('[cmdk-list]').getAttribute('aria-busy')
        const rows = await results()
        return busy === null && rows.length === 1 && rows[0] === `issue-${two.key}`
      }),
      `Search in Zulu did not find exactly ${two.key}`,
    )
    await palette.press('Escape')
    return `chose Alpha and Zulu from projectNav.children, found Zulu with its project by search, opened ${three.key} over Settings, and found only ${two.key} in Search narrowed to Zulu`
  })
}

/** The description of the archived task Search opens (archivedTaskChecks). */
const archivedNotes = () => `${run.tag} notes kept with the archived task`

/** Main Search in the browser finds `active`, an active task the run made,
 *  with Include archived tasks off, and `target`, a task the run archived,
 *  only with it on, marked Archived. Opening `target` shows its window
 *  read-only (data-task-archived) with its description and, under All, its
 *  history, from the deployment's taskWindow.task and threadHistory. It
 *  searches each task's title, whose run tag no other run's task holds, as
 *  Nora, and only reads. It must run
 *  before the run archives its project, as Search leaves out the tasks of
 *  archived projects. With the toggle off, the search filters archived
 *  tasks out in the search index (convex/lib/mainSearch.ts
 *  ARCHIVED_FILTER), so this checks on the deployment that the filter is
 *  accepted and still returns active matches. */
async function paletteSearchCheck(target, active) {
  await check('ui/search-archived', async () => {
    await app.goto(`${cfg.appOrigin}/app/${ORG_SLUG}/projects`, {
      waitUntil: 'domcontentloaded',
    })
    const open = app.locator('button[data-sidebar-search]')
    await open.waitFor({ timeout: 60_000 })
    await open.click()
    const palette = app.getByRole('dialog', { name: 'Search tasks and projects', exact: true })
    const input = palette.getByRole('combobox', { name: 'Search tasks and projects' })
    await input.waitFor()
    expect(active, 'the run made no active task to search')
    const row = palette.locator(`[cmdk-item][data-value="issue-${target.key}"]`)
    // the search for the text has answered: the list is busy only while a
    // request runs or typing rests before one (src/panels/Palette.tsx), so
    // a failed or refused search answers too, and the Retry check sees it
    const answered = async () =>
      (await palette.locator('[cmdk-list]').getAttribute('aria-busy')) === null
    // the filter returns active matches
    const byActive = await typeSearch(input, active.title, 'the Search palette')
    expect(
      await until(
        async () =>
          (await byActive()) &&
          (await answered()) &&
          (await palette.locator(`[cmdk-item][data-value="issue-${active.key}"]`).count()) === 1,
      ),
      `Search did not find the active ${active.key} with Include archived tasks off`,
    )
    // and leaves archived ones out
    const byTarget = await typeSearch(input, target.title, 'the Search palette')
    expect(
      await until(async () => (await byTarget()) && (await answered())),
      'Search did not answer with the toggle off',
    )
    eq(await row.count(), 0, 'the archived task with Include archived tasks off')
    const failed = await palette.locator('[data-palette-retry]').count()
    eq(failed, 0, 'a failed search with the toggle off')
    // the toggle keeps the typed text, so nothing types it again here: a
    // toggle that cleared the search must fail the step
    await palette.locator('[data-palette-archived]').click()
    expect(
      await until(async () => (await answered()) && (await row.count()) === 1),
      `Search did not find ${target.key} with Include archived tasks on`,
    )
    eq(
      (await row.locator('[data-result-archived]').textContent())?.trim(),
      'Archived',
      'the mark on the archived result',
    )
    // opened, it shows read-only with its text, and its history under All
    await row.click()
    await palette.waitFor({ state: 'detached', timeout: 10_000 })
    const opened = app.locator('[role="dialog"][data-task-archived]')
    await opened.waitFor({ timeout: 30_000 })
    expect(
      await until(async () =>
        ((await opened.locator('[data-task-description]').textContent()) ?? '').includes(
          archivedNotes(),
        ),
      ),
      `the window of ${target.key} does not show its description`,
    )
    eq(await opened.locator('[data-composer]').count(), 0, 'a composer on an archived task')
    await opened.locator('.task-activity-head button').filter({ hasText: /^All$/ }).click()
    expect(
      await until(async () => (await opened.locator('[data-event]').count()) > 0),
      `the window of ${target.key} shows no history under All`,
    )
    eq(await opened.locator('[data-thread-failure]').count(), 0, 'a failed history read')
    await opened.locator('[data-task-close]').click()
    await opened.waitFor({ state: 'detached', timeout: 10_000 })
    return `found the active ${active.key} with the toggle off, and the archived ${target.key} only with it on, which opens read-only with its text and history`
  })
}

/** The step that opens task links (taskLinkCheck). */
export const TASK_LINK_STEP = 'ui/task-link'

/** The link of a task number no organization reaches, and what the window
 *  says of it (src/panels/IssueDetail.tsx TaskGone). */
export const TASK_LINK_UNKNOWN = {
  ref: 'qn-99999999',
  note: "QN-99999999 can't be opened. It may not exist, or you may not have access to it.",
}

/** Task links in fresh loads, each opening its task through the
 *  deployment's taskWindow.task in the organization the address names,
 *  without waiting for every task: `target`, a task the run archived,
 *  shows read-only with the archived note and its title, a number no task
 *  has says it can't be opened, and `active`, a task the run made, shows
 *  its title with no note. It reads only. It must run before the run
 *  archives its project. */
async function taskLinkCheck(target, active) {
  await check(TASK_LINK_STEP, async () => {
    const at = (ref) => `${cfg.appOrigin}/app/${ORG_SLUG}/tasks/${ref.toLowerCase()}`
    // the archived task, read-only under its note
    await app.goto(at(target.key), { waitUntil: 'domcontentloaded' })
    const archived = app.locator('[role="dialog"][data-task-archived]')
    await archived.waitFor({ timeout: 60_000 })
    const note = archived.locator('[data-task-gone] [role="status"]')
    expect(
      await until(async () =>
        ((await note.textContent()) ?? '').startsWith(`${target.key} was archived.`),
      ),
      `the link of ${target.key} does not say it was archived`,
    )
    eq(
      (await archived.locator('[data-task-title]').textContent())?.trim(),
      target.title,
      'the title of the archived task',
    )
    eq(await archived.locator('[data-composer]').count(), 0, 'a composer on an archived task')
    // a number no task has, which only the deployment can say
    await app.goto(at(TASK_LINK_UNKNOWN.ref), { waitUntil: 'domcontentloaded' })
    const unknown = app.locator('[role="dialog"] [data-task-gone] [role="status"]')
    await unknown.waitFor({ timeout: 60_000 })
    expect(
      await until(async () => (await unknown.textContent()) === TASK_LINK_UNKNOWN.note),
      `the link of ${TASK_LINK_UNKNOWN.ref} does not say it can't be opened`,
    )
    // an active task, with its title and no note
    await app.goto(at(active.key), { waitUntil: 'domcontentloaded' })
    const title = app.locator('[role="dialog"] [data-task-title]')
    await title.waitFor({ timeout: 60_000 })
    expect(
      await until(async () => ((await title.textContent()) ?? '').trim() === active.title),
      `the link of ${active.key} does not show its title`,
    )
    eq(await app.locator('[data-task-gone]').count(), 0, 'a note on an active task')
    return `opened ${target.key} read-only as archived, ${TASK_LINK_UNKNOWN.ref} as one that can't be opened, and ${active.key} by their links`
  })
}

/** Archived task lists need a project and page with a cursor (#128): three
 *  archived tasks of the run's own across Alpha and Zulu, which
 *  run.archived keeps for the archive of the run's project, and the lists,
 *  pages and searches that read them while the project is active. */
async function archivedTaskChecks() {
  const w = run.creds.writeToken
  const { M, A, Z } = run.projects
  // three archived tasks across both sub-projects
  const archived = []
  run.archived = archived
  const archivedTasks = []
  const made = await check('archived-lists/setup', async () => {
    for (const [p, n] of [
      [A, 1],
      [Z, 2],
      [A, 3],
    ]) {
      // the third, which Search opens, with a text its window shows
      const t = await restOk(w, 'POST', '/tasks', {
        project: p.id,
        title: `${run.tag} archived ${n}`,
        ...(n === 3 ? { description: archivedNotes() } : {}),
      })
      run.created.push(t)
      await restOk(w, 'PATCH', `/tasks/${t.key}`, { archived: true })
      archived.push(t.id)
      archivedTasks.push(t)
    }
    return '3 archived tasks in Alpha and Zulu'
  })
  await check('archived-lists/rest/refusals', async () => {
    await restRefusal(
      w,
      'GET',
      '/tasks?archived=true',
      undefined,
      400,
      'archived=true needs project, because archived tasks are listed one project at a time',
    )
    // a cursor of no page, on an active list
    await restRefusal(
      w,
      'GET',
      `/tasks?project=${M.id}&cursor=x`,
      undefined,
      400,
      LIST_REFUSALS.cursor,
    )
    await restRefusal(
      w,
      'GET',
      `/tasks?archived=true&project=${M.id}&offset=1`,
      undefined,
      400,
      'offset does not apply to archived tasks; pass next_cursor as cursor',
    )
    await restRefusal(
      w,
      'GET',
      `/tasks?archived=true&project=${M.id}&cursor=garbage`,
      undefined,
      400,
      'cursor must be the next_cursor of an earlier page',
    )
  })
  if (made) {
    await check('archived-lists/rest/cursor-pages', async () => {
      const seen = []
      let cursor = null
      let pages = 0
      for (; pages < 60; pages++) {
        const page = await restOk(
          w,
          'GET',
          `/tasks?archived=true&project=${M.id}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        )
        expect(Array.isArray(page.tasks), 'an archived page is an object with tasks')
        expect(page.tasks.length <= 1, 'a page holds at most limit tasks')
        for (const t of page.tasks) eq(t.archived, true, 'an archived row')
        seen.push(...page.tasks.map((t) => t.id))
        cursor = page.next_cursor
        if (cursor === null) break
      }
      eq(cursor, null, 'paging ends')
      eq(new Set(seen).size, seen.length, 'no task twice')
      for (const id of archived)
        expect(seen.includes(id), 'an archived task is missing from the pages')
      expect(seen.indexOf(archived[2]) < seen.indexOf(archived[0]), 'most recently archived first')
      const one = await restOk(w, 'GET', `/tasks?archived=true&project=${Z.id}&limit=200`)
      same(
        one.tasks.map((t) => t.id),
        [archived[1]],
        "one sub-project's archive",
      )
      return `${seen.length} archived tasks in ${pages + 1} pages`
    })
    await check('archived-lists/mcp', async () => {
      eq(
        await toolRefusal(w, 'list_tasks', { archived: true }),
        'archived: true needs project, because archived tasks are listed one project at a time',
        'no project',
      )
      eq(
        await toolRefusal(w, 'list_tasks', { project: M.id, cursor: 'x' }),
        LIST_REFUSALS.cursor,
        'an active list with a cursor of no page',
      )
      eq(
        await toolRefusal(w, 'list_tasks', { archived: true, project: M.id, offset: 1 }),
        'offset does not apply to archived tasks; pass next_cursor as cursor',
        'offset',
      )
      eq(
        await toolRefusal(w, 'list_tasks', { archived: true, project: M.id, cursor: 'garbage' }),
        'cursor must be the next_cursor of an earlier page',
        'bad cursor',
      )
      const seen = []
      let cursor = null
      for (let i = 0; i < 60; i++) {
        const page = await toolOk(w, 'list_tasks', {
          archived: true,
          project: M.id,
          limit: 2,
          ...(cursor ? { cursor } : {}),
        })
        expect(Array.isArray(page.tasks), 'an archived page is an object with tasks')
        seen.push(...page.tasks.map((t) => t.id))
        cursor = page.next_cursor
        if (cursor === null) break
      }
      eq(cursor, null, 'paging ends')
      for (const id of archived) expect(seen.includes(id), 'MCP archived pages miss a task')
    })
    await check('task-lists/active-only', async () => {
      const rows = await restTasks(w, `/tasks?project=${M.id}&limit=200`)
      for (const id of archived)
        expect(!rows.some((t) => t.id === id), 'REST lists an archived task')
      expect(
        rows.every((t) => t.archived === false),
        'an active list holds an archived row',
      )
      const mcpRows = await mcpTasks(w, { project: M.id, limit: 200 })
      for (const id of archived)
        expect(!mcpRows.some((t) => t.id === id), 'MCP lists an archived task')
    })
    await archivedTasksPageCheck(archivedTasks[2])
    await projectPickerCheck(archivedTasks)
    await paletteSearchCheck(archivedTasks[2], run.parent)
    await taskLinkCheck(archivedTasks[2], run.parent)
  } else
    for (const id of [
      'archived-lists/rest/cursor-pages',
      'archived-lists/mcp',
      'task-lists/active-only',
      'ui/archived-tasks-page',
      PICKER_STEP,
      'ui/search-archived',
      TASK_LINK_STEP,
    ])
      skip(id, 'the three archived tasks could not be made')
}

/** Archives the run's project, finds it among the archived projects, then
 *  reads its tasks, the archived ones of archivedTaskChecks among them;
 *  archived projects are listed first (#128). */
async function archivedProjectChecks() {
  const w = run.creds.writeToken
  const { M, A, Z } = run.projects
  const archived = run.archived ?? []
  await check('archived-projects/archive', async () => {
    const p = await restOk(w, 'PATCH', `/projects/${M.id}`, { archived: true })
    eq(p.archived, true, 'archived')
  })
  for (const cred of [w, run.creds.stdKey]) {
    await check(`archived-projects/${cred.id}/listed`, async () => {
      const search = run.tag
      const active = await projectRows(cred, { search })
      expect(!active.some((p) => p.id === M.id), 'an archived project is in the active list')
      const list = await projectRows(cred, { archived: true, search })
      const viaMcp = await mcpProjectRows(cred, { archived: true, search })
      same(
        viaMcp.map((p) => p.id),
        list.map((p) => p.id),
        'the archived pages on both surfaces',
      )
      // the run's archived top-level projects in key order, other steps'
      // among them, and M followed at once by its sub-projects archived
      // with it, in key order
      const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
      const roots = list.filter((p) => !p.parent_id).map((p) => p.key)
      same(roots, [...roots].sort(byKey), 'the archived top-level projects in key order')
      const at = list.findIndex((p) => p.id === M.id)
      expect(at >= 0, 'M is not in the archived pages')
      const subs = list.filter((p) => p.parent_id === M.id)
      same(
        list.slice(at + 1, at + 1 + subs.length).map((p) => p.id),
        subs.map((p) => p.id),
        "M's archived sub-projects right after it",
      )
      const subKeys = subs.map((p) => p.key)
      same(subKeys, [...subKeys].sort(byKey), "M's archived sub-projects in key order")
      for (const p of [M, A, Z]) {
        expect(
          list.some((r) => r.id === p.id && r.archived),
          `REST does not list ${p.name} as archived`,
        )
        expect(
          viaMcp.some((r) => r.id === p.id && r.archived),
          `MCP does not list ${p.name} as archived`,
        )
      }
      const tasks = await restTasks(cred, `/tasks?project=${M.id}&limit=200`)
      expect(
        tasks.some((t) => t.id === run.t0.id),
        'naming the archived project lists its tasks',
      )
      // the run's tag keeps the list to this run's tasks, so t0 cannot be
      // pushed off the page by the organization's other tasks
      const all = await restTasks(cred, `/tasks?limit=200&search=${run.tag}`)
      expect(
        !all.some((t) => t.id === run.t0.id),
        'tasks of an archived project are in the default list',
      )
      const page = await restOk(cred, 'GET', `/tasks?archived=true&project=${M.id}&limit=200`)
      for (const id of archived)
        expect(
          page.tasks.some((t) => t.id === id),
          "an archived project's archive misses a task",
        )
    })
  }
  await check('archived-projects/no-new-tasks', async () => {
    // the server's own sentence, which names the project to restore
    await restRefusal(
      w,
      'POST',
      '/tasks',
      { project: A.id, title: `${run.tag} into archived` },
      400,
      `${A.key} is archived, so restore it in the app before adding tasks to it`,
    )
    const tasks = await restTasks(w, `/tasks?project=${M.id}&limit=200`)
    expect(!tasks.some((t) => t.title === `${run.tag} into archived`), 'the task was created')
  })
}

/** What one attachment delete answered: 'deleted' for a success that says
 *  deleted: true, 'unsure' for an answer that leaves open whether the file
 *  is gone (a server or network error, MCP's internal error, or the
 *  attachment's not-found answer, as for a delete whose answer was lost),
 *  which a read of the task's files settles, or else the failure to report.
 *  `r` is what rest() or tool() answered, or `{status: 0}` for a network
 *  failure. */
export function deleteOutcome(r, surface, attachmentId, taskKey) {
  const answer = surface === 'rest' ? r.json : r.data
  if (r.status === 200 && !r.isError && answer)
    return answer.deleted === true ? 'deleted' : `deleted is ${answer.deleted}`
  const unsure =
    r.status === 0 ||
    r.status >= 500 ||
    (surface === 'rest'
      ? r.status === 404 && r.json?.error === 'attachment not found'
      : r.isError &&
        (r.text === 'internal error' ||
          r.text === `attachment "${attachmentId}" not found on ${taskKey}`))
  if (unsure) return 'unsure'
  return r.error ?? `HTTP ${r.status} ${short(r.isError ? r.text : r.json?.error)}`
}

/* ------------------------------------------------- task and project facts
 * Group progress, last comment times and project completion (#142), the
 * projected delay (#147) and the live group rule (#149), in the run's second
 * project, whose every task the run makes, so each number is known. */

/** `{done, total, percent}` with the rounding REST and MCP use. */
const counts = (done, total) => ({
  done,
  total,
  percent: total === 0 ? 0 : Math.round((done / total) * 100),
})
/** A project's `completion` whose tasks were counted, which says `ok`. */
const completion = (done, total) => ({ status: 'ok', ...counts(done, total) })

/** A project's `completion` while the organization's counts are not
 *  whole, as for a moment after any project is archived or restored. */
const COUNTING = { status: 'counting', done: null, total: null, percent: null }

/** The milliseconds a check waits for the counts to be whole again after
 *  an archive or a restore regroups them. */
export const REGROUP_WAIT = 30_000

/** Project `p`'s completion over REST once it no longer says `counting`,
 *  which an archive or a restore of any project in the organization starts
 *  (convex/model/overviewCounts.ts startRegroup and countsReady), or a
 *  check failure after REGROUP_WAIT. */
async function countedCompletion(cred, p) {
  let got = null
  const whole = await until(async () => {
    got = (await restOk(cred, 'GET', `/projects/${p.id}`)).completion
    return got?.status !== 'counting'
  }, REGROUP_WAIT)
  expect(whole, `${p.name} completion still said counting after ${REGROUP_WAIT / 1000} seconds`)
  return got
}
/** A group's `progress`, which adds whether some of it is hidden. */
const progress = (done, total, partial = false) => ({ ...counts(done, total), partial })

/** The first day (YYYY-MM-DD) of the planning week that holds `day`, in an
 *  organization whose weeks start on `weekStart` (0 Sunday to 6 Saturday). */
export function weekOf(day, weekStart) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - weekStart + 7) % 7))
  return d.toISOString().slice(0, 10)
}

/** `day` moved by `n` days. */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** The server judges delay by today's UTC date. */
const todayUtc = () => new Date().toISOString().slice(0, 10)

/** Reads the REST and MCP task lists of `project` once and answers a
 *  finder for a task's row in each. */
async function rowsOf(cred, project) {
  const viaRest = await restTasks(cred, `/tasks?project=${project.id}&limit=200`)
  const viaMcp = await mcpTasks(cred, { project: project.id, limit: 200 })
  return (task) => {
    const r = viaRest.find((t) => t.id === task.id)
    const m = viaMcp.find((t) => t.id === task.id)
    expect(r && m, `the lists of ${project.name} lack ${task.key}`)
    return { rest: r, mcp: m }
  }
}

/** Checks that one field of `task` is `want` in the REST and MCP single
 *  reads and in both lists of its project. */
async function sameEverywhere(cred, task, project, field, want) {
  const row = (await rowsOf(cred, project))(task)
  same(row.rest[field], want, `${task.key} ${field} in the REST list`)
  same(row.mcp[field], want, `${task.key} ${field} in list_tasks`)
  same(
    (await restOk(cred, 'GET', `/tasks/${task.key}`))[field],
    want,
    `${task.key} ${field} over REST`,
  )
  same(
    (await toolOk(cred, 'get_task', { ref: task.key }))[field],
    want,
    `${task.key} ${field} in get_task`,
  )
}

/** The run's second project with two sub-projects and the tasks the facts
 *  checks read. Answers null when it could not be made. */
async function factsFixture() {
  const w = run.creds.writeToken
  let fixture = null
  await check('facts/setup', async () => {
    // the subtask rule checks may have made one or both already
    run.projects.N ??= await restOk(w, 'POST', '/projects', { name: `${run.tag} second project` })
    run.projects.N1 ??= await restOk(w, 'POST', '/projects', {
      name: `${run.tag} second sub`,
      parent: run.projects.N.id,
    })
    const { N, N1 } = run.projects
    const N2 = await toolOk(w, 'create_project', { name: `${run.tag} second Zulu`, parent: N.id })
    run.projects.N2 = N2
    const me = await restOk(w, 'GET', '/me')
    const week = weekOf(todayUtc(), me.organization.week_start)
    const past = addDays(week, -70)
    const make = async (project, title, fields = {}) => {
      const t = await restOk(w, 'POST', '/tasks', {
        project: project.id,
        title: `${run.tag} ${title}`,
        ...fields,
      })
      eq(t.assignee_id, null, `${title} has no assignee, so no projection`)
      run.created.push(t)
      return t
    }
    const f = { week, past, weekStart: me.organization.week_start }
    // a group with a Done and two open subtasks, in its own sub-project as
    // a subtask stays with its parent
    f.g = await make(N1, 'facts group', { remaining_hours: 5 })
    f.c1 = await make(N1, 'facts done subtask', { parent: f.g.key, status: 'done', due_date: past })
    f.c2 = await make(N1, 'facts open subtask', { parent: f.g.key, remaining_hours: 3 })
    f.c3 = await make(N1, 'facts third subtask', {
      parent: f.g.key,
      remaining_hours: 4,
      due_date: past,
    })
    // a parent with its only subtask in N2, a task there due long ago, and
    // a plain task here
    f.p = await make(N2, 'live parent', { remaining_hours: 6 })
    f.q = await make(N2, 'live subtask', { parent: f.p.key, remaining_hours: 2 })
    f.z = await make(N2, 'facts leaf in Zulu', { remaining_hours: 4, due_date: past })
    f.l = await make(N1, 'facts leaf')
    // delay: due long ago, planned long ago, planned ahead, and both
    f.late = await make(N1, 'delay past due', { due_date: past, remaining_hours: 4 })
    f.behind = await make(N1, 'delay planned in the past', {
      start_week: addDays(week, -56),
      end_week: addDays(week, -49),
    })
    f.ok = await make(N1, 'delay planned ahead', {
      start_week: addDays(week, 28),
      end_week: addDays(week, 35),
    })
    f.lateAhead = await make(N1, 'delay past due planned ahead', {
      due_date: past,
      start_week: addDays(week, 28),
      end_week: addDays(week, 35),
    })
    // the leaves of each sub-project while both are active; p and g are groups
    f.leaves1 = [f.c1, f.c2, f.c3, f.l, f.late, f.behind, f.ok, f.lateAhead]
    f.leaves2 = [f.q, f.z]
    fixture = f
    // a new project answers zeros on REST and MCP, because it holds no tasks
    same(N.completion, completion(0, 0), 'completion in the POST answer')
    same(N2.completion, completion(0, 0), 'completion in the create_project answer')
    return `${N.name} with ${N1.name} and ${N2.name}, 12 tasks`
  })
  return fixture
}

/** Done leaves among `tasks`. */
const doneIn = (tasks) => tasks.filter((t) => t.status === 'done').length

async function progressChecks(f) {
  const w = run.creds.writeToken
  const { N1 } = run.projects
  await check('task-progress/group', async () => {
    await sameEverywhere(w, f.g, N1, 'progress', progress(1, 3))
    return '1 of 3 done, 33 percent, over REST and MCP, single reads and lists'
  })
  await check('task-progress/leaf-is-null', async () => {
    await sameEverywhere(w, f.c1, N1, 'progress', null)
    await sameEverywhere(w, f.l, N1, 'progress', null)
  })
  // The Standard agent sees N1 alone, which holds every subtask of the
  // group, as a subtask stays in its parent's sub-project.
  await check('task-progress/reader', async () => {
    const s = run.creds.stdKey
    await restOk(w, 'PUT', `/projects/${N1.id}/access/users/${run.agents.std.id}`, {
      level: 'viewer',
    })
    same(
      (await restOk(s, 'GET', `/tasks/${f.g.key}`)).progress,
      progress(1, 3),
      'REST progress for a reader of the sub-project',
    )
    same(
      (await toolOk(s, 'get_task', { ref: f.g.key })).progress,
      progress(1, 3),
      'MCP progress for a reader of the sub-project',
    )
    return '1 of 3 for a reader of the sub-project alone, whole'
  })
}

async function lastCommentChecks(f) {
  const w = run.creds.writeToken
  const { N1 } = run.projects
  await check('last-comment-at/rules', async () => {
    const t = f.c2
    await sameEverywhere(w, t, N1, 'last_comment_at', null)
    const first = await restOk(w, 'POST', `/tasks/${t.key}/comments`, {
      body: `${run.tag} first comment`,
    })
    await sameEverywhere(w, t, N1, 'last_comment_at', first.created_at)
    const made = await toolOk(w, 'add_comment', { ref: t.key, body: `${run.tag} second comment` })
    const second = (await restOk(w, 'GET', `/tasks/${t.key}/comments`)).find(
      (c) => c.id === made.id,
    )
    expect(second, 'the second comment is missing')
    expect(second.created_at > first.created_at, 'the second comment is not newer')
    await sameEverywhere(w, t, N1, 'last_comment_at', second.created_at)
    // editing does not move it; deleting the newest makes the one before newest
    await restOk(w, 'PATCH', `/comments/${second.id}`, {
      body: `${run.tag} second comment, edited`,
    })
    await sameEverywhere(w, t, N1, 'last_comment_at', second.created_at)
    await restOk(w, 'DELETE', `/comments/${second.id}`)
    await sameEverywhere(w, t, N1, 'last_comment_at', first.created_at)
    await toolOk(w, 'delete_comment', { comment: first.id })
    await sameEverywhere(w, t, N1, 'last_comment_at', null)
    return 'null, the newest, unchanged by an edit, the one before after a delete, null again'
  })
}

async function completionChecks(f) {
  const w = run.creds.writeToken
  const { N, N1, N2 } = run.projects
  const all = [...f.leaves1, ...f.leaves2]
  const wantN = completion(doneIn(all), all.length)
  const want1 = completion(doneIn(f.leaves1), f.leaves1.length)
  await check('project-completion/reads', async () => {
    for (const [p, want] of [
      [N, wantN],
      [N1, want1],
      [N2, completion(0, f.leaves2.length)],
    ]) {
      same((await restOk(w, 'GET', `/projects/${p.id}`)).completion, want, `${p.name} over REST`)
      same(
        (await toolOk(w, 'get_project', { project: p.id })).completion,
        want,
        `${p.name} in get_project`,
      )
    }
    const row = (await projectRows(w, { search: N.name })).find((p) => p.id === N.id)
    expect(row && !('completion' in row), 'a list row carries completion')
    return `${wantN.done} of ${wantN.total} in the project, ${want1.done} of ${want1.total} in ${N1.name}`
  })
  await check('project-completion/write-answers', async () => {
    same(
      (await restOk(w, 'PATCH', `/projects/${N1.id}`, { description: `${run.tag} facts` }))
        .completion,
      want1,
      'the PATCH answer',
    )
    same(
      (await toolOk(w, 'update_project', { project: N.id, description: `${run.tag} facts` }))
        .completion,
      wantN,
      'the update_project answer',
    )
  })
  // the agent reads N1 only, which holds its families whole
  await check('project-completion/reader', async () => {
    same(
      (await restOk(run.creds.stdKey, 'GET', `/projects/${N1.id}`)).completion,
      want1,
      'a reader of the sub-project alone reads its completion',
    )
  })
}

async function delayChecks(f) {
  const w = run.creds.writeToken
  const { N1 } = run.projects
  const end = addDays(f.week, 35)
  // A task planned in the past is projected to finish in the week the server
  // judges in. That week is worked out again before each comparison, so a
  // run that crosses into a new planning week still expects the right one.
  const behind = () => ({
    status: 'behind',
    projected_end_week: weekOf(todayUtc(), f.weekStart),
  })
  const cases = () => [
    [f.late, { status: 'late', projected_end_week: null }],
    [f.behind, behind()],
    [f.ok, { status: 'ok', projected_end_week: end }],
    [f.lateAhead, { status: 'late', projected_end_week: end }],
    [f.c1, null],
    [f.l, null],
  ]
  await check('task-delay/verdicts', async () => {
    eq((await restOk(w, 'GET', `/projects/${N1.id}`)).track_delay, true, 'delay tracking')
    for (const [task, want] of cases()) await sameEverywhere(w, task, N1, 'delay', want)
    return 'late without a projection, behind, on track and late with one; null when Done or with nothing to judge'
  })
  await check('task-delay/track-delay-off', async () => {
    eq(
      (await restOk(w, 'PATCH', `/projects/${N1.id}`, { track_delay: false })).track_delay,
      false,
      'delay tracking off',
    )
    const rows = await rowsOf(w, N1)
    for (const [task] of cases()) {
      eq(rows(task).rest.delay, null, `${task.key} in the REST list`)
      eq(rows(task).mcp.delay, null, `${task.key} in list_tasks`)
    }
    eq((await restOk(w, 'GET', `/tasks/${f.late.key}`)).delay, null, 'the single read')
    eq(
      (await toolOk(w, 'update_project', { project: N1.id, track_delay: true })).track_delay,
      true,
      'delay tracking back on',
    )
    same(
      (await restOk(w, 'GET', `/tasks/${f.late.key}`)).delay,
      cases()[0][1],
      'the verdict once tracking is back',
    )
  })
  await check('task-delay/archived-task', async () => {
    await restOk(w, 'PATCH', `/tasks/${f.behind.key}`, { archived: true })
    eq((await restOk(w, 'GET', `/tasks/${f.behind.key}`)).delay, null, 'an archived task')
    await restOk(w, 'PATCH', `/tasks/${f.behind.key}`, { archived: false })
    same((await restOk(w, 'GET', `/tasks/${f.behind.key}`)).delay, behind(), 'restored')
  })
}

/** The live group rule (#149) for a family in one sub-project, as a
 *  subtask stays in its parent's sub-project: a task with an active subtask
 *  is a group, also while their sub-project is archived, as a parent in an
 *  archived project counts every active subtask, and the archived
 *  sub-project's tasks leave the project's completion until its restore. A
 *  subtask in an archived project under a parent in an active one comes
 *  only from data stored before that rule, which no public call makes, so
 *  the hermetic tests check it (convex/tests/liveTasks.test.ts). */
async function liveTaskChecks(f) {
  const w = run.creds.writeToken
  const { N, N1, N2 } = run.projects
  const read = async (t) => restOk(w, 'GET', `/tasks/${t.key}`)
  await check('live-tasks/active-sibling', async () => {
    const p = await read(f.p)
    eq(p.is_group, true, 'a parent with a subtask in an active sub-project')
    eq(p.remaining_hours, null, 'its own hours, cleared by the attach')
    eq(p.group_remaining_hours, 2, 'its group hours')
    await restRefusal(w, 'PATCH', `/tasks/${f.p.key}`, { status: 'progress' }, 400, GROUP_STATUS)
    eq((await read(f.g)).group_remaining_hours, 7, "the group's hours")
  })
  await check('live-tasks/archive-sibling', async () => {
    const answer = await restOk(w, 'PATCH', `/projects/${N2.id}`, { archived: true })
    eq(answer.completion, null, 'an archived project has no completion')
  })
  await check('live-tasks/archived-sibling', async () => {
    const p = await read(f.p)
    eq(p.is_group, true, 'a parent in an archived sub-project stays a group')
    eq((await toolOk(w, 'get_task', { ref: f.p.key })).is_group, true, 'is_group over MCP')
    same(
      p.subtasks.map((s) => s.id),
      [f.q.id],
      'the single read lists the subtask in the archived project',
    )
    eq(p.subtasks_next_cursor, null, 'the subtask list ends on its first page')
    eq((await read(f.z)).delay, null, 'a task in an archived project has no delay')
    for (const project of [N, N1])
      same(
        await countedCompletion(w, project),
        completion(doneIn(f.leaves1), f.leaves1.length),
        `${project.name} completion leaves the archived sub-project out`,
      )
    return 'is_group true on REST and MCP, the subtask listed, completion without the archived sub-project'
  })
  await check('live-tasks/restore-regroups', async () => {
    const answer = await toolOk(w, 'update_project', { project: N2.id, archived: false })
    // the restore starts its family's regroup in the same transaction
    same(answer.completion, COUNTING, 'the restore answer')
    eq((await read(f.p)).is_group, true, 'still a group')
    const all = [...f.leaves1, ...f.leaves2]
    same(await countedCompletion(w, N), completion(doneIn(all), all.length), 'completion')
    same(
      await countedCompletion(w, N2),
      completion(0, f.leaves2.length),
      'the restored sub-project',
    )
  })
}

/* ------------------------------------------------------- billing pause */

/** The sentence every write gets while billing pauses editing
 *  (convex/lib/billingAccess.ts BILLING_READ_ONLY). */
const BILLING_READ_ONLY =
  'This organization is read-only. An organization admin can subscribe or update payment details in Billing.'

/** One request to the local backend's admin API, as the Convex CLI makes
 *  it. Local runs only; the key never leaves this process. */
async function localAdmin(path, body) {
  expect(
    cfg.target.target === 'local' && cfg.localAdminKey,
    'only a local run with its admin key may change backend settings',
  )
  const r = await request(new URL(path, cfg.target.url), {
    method: 'POST',
    headers: { Authorization: `Convex ${cfg.localAdminKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await r.text()
  expect(r.ok, `the local backend answered HTTP ${r.status} to ${path}`)
  return parseJson(text)
}

/** The local backend variable that marks a billing pause this script made.
 *  Its value holds the run tag and the BILLING_ENABLED value to restore, so
 *  a later local run, or --cleanup, can lift a pause that a killed run left.
 *  Without the mark, BILLING_ENABLED belongs to whoever runs the backend. */
const PAUSE_MARK = 'STGCHK_BILLING_PAUSE'

/** A local backend environment variable, or null when it is not set. */
async function localEnv(name) {
  const r = await localAdmin('/api/query', {
    path: '_system/cli/queryEnvironmentVariables:get',
    args: { name },
    format: 'json',
  })
  expect(r?.status === 'success', `the local backend did not say whether ${name} is set`)
  return r.value?.value ?? null
}

/** Sets local backend environment variables in one change, as
 *  `npx convex env set` does. A null value removes the variable. */
const setLocalEnv = (values) =>
  localAdmin('/api/update_environment_variables', {
    changes: Object.entries(values).map(([name, value]) => ({ name, value })),
  })

/** Whether `/me` says billing pauses editing. */
const paused = async () =>
  (await restOk(run.creds.writeToken, 'GET', '/me')).billing.read_only === true

/** Pauses editing in the local organization the way the backend tests do:
 *  billing on, and no subscription. Marks the pause as this run's. */
async function pauseBilling() {
  const before = await localEnv('BILLING_ENABLED')
  expect(
    before !== 'true',
    'billing is already on in the local backend, and not by this script; remove BILLING_ENABLED to run these checks',
  )
  run.billingBefore = before
  run.billingPaused = true
  await setLocalEnv({
    BILLING_ENABLED: 'true',
    [PAUSE_MARK]: JSON.stringify({ run: run.tag, before }),
  })
  say(
    'NOTE',
    'billing-pause',
    `billing is on in the local backend until this run lifts it. If the run is killed first, --cleanup with QIVO_LOCAL_ADMIN_KEY lifts it (qivo-internal docs/deployment.md)`,
  )
  expect(await until(paused, 30_000), 'the organization did not become read-only')
}

/** Lifts a pause this run made, and waits until writes are allowed. Like
 *  liftLeftPause, it leaves BILLING_ENABLED alone when someone changed it
 *  from the 'true' the run set. */
async function liftBillingPause() {
  if (!run.billingPaused) return
  const restore =
    (await localEnv('BILLING_ENABLED')) === 'true'
      ? { BILLING_ENABLED: run.billingBefore ?? null }
      : {}
  await setLocalEnv({ ...restore, [PAUSE_MARK]: null })
  expect(await until(async () => !(await paused()), 30_000), 'the organization stayed read-only')
  run.billingPaused = false
}

/** Names the way out when the sweep met the billing sentence on a local
 *  backend, where a billing pause left by a killed run is the likely cause. */
function billingPauseHint(problems) {
  if (cfg.target.target !== 'local' || !problems.some((p) => p.includes(BILLING_READ_ONLY))) return
  say(
    'NOTE',
    'billing-pause',
    `the local organization is read-only, likely from a billing pause a killed run left. Run --cleanup with QIVO_LOCAL_ADMIN_KEY, which lifts it (qivo-internal docs/deployment.md)`,
  )
}

/** Lifts a billing pause that an earlier local run made and never lifted,
 *  because it was killed, so this run's writes and sweep can work. Acts
 *  only on a pause with this script's mark, and restores BILLING_ENABLED only
 *  while it is still the 'true' that run set. Answers the earlier run's tag,
 *  or null when no pause was left. */
async function liftLeftPause() {
  const mark = await localEnv(PAUSE_MARK)
  if (mark === null) return null
  let left = {}
  try {
    left = JSON.parse(mark) ?? {}
  } catch {}
  // Billing that is no longer the 'true' the run set was changed by someone
  // else since, so only the mark goes.
  const restore =
    (await localEnv('BILLING_ENABLED')) === 'true'
      ? { BILLING_ENABLED: typeof left.before === 'string' ? left.before : null }
      : {}
  await setLocalEnv({ ...restore, [PAUSE_MARK]: null })
  return TAG_ANY.test(`${left.run} `) ? left.run : 'an earlier run'
}

/** While billing pauses editing, an organization admin can still remove
 *  project access and team members when the open tasks are left, over REST
 *  and MCP, and nothing else (#146). Needs a pause, which only a local run
 *  with its backend's admin key can make. */
async function billingPauseChecks() {
  const name = 'billing-pause-leave'
  if (!cfg.localAdminKey) {
    const reason =
      cfg.target.target === 'staging'
        ? 'billing is off on staging and this run cannot pause it; a local run with QIVO_LOCAL_ADMIN_KEY checks it'
        : 'set QIVO_LOCAL_ADMIN_KEY to the local backend admin key to pause billing for these checks'
    skipProbe(name, reason)
    return
  }
  const w = run.creds.writeToken
  const { N1 } = run.projects
  const viewer = run.agents.viewer
  const std = run.agents.std
  const team = run.team
  const grants = async () => (await projectGrants(w, N1.id, 'users')).map((g) => g.id).sort()
  const members = async () =>
    team ? (await restRows(w, `/teams/${team.id}/members`, 'members')).map((m) => m.id).sort() : []
  let before = null
  try {
    await check(`${name}/setup`, async () => {
      for (const id of [viewer.id, std.id])
        await restOk(w, 'PUT', `/projects/${N1.id}/access/users/${id}`, { level: 'viewer' })
      if (team)
        for (const id of [viewer.id, std.id])
          await restOk(w, 'PUT', `/teams/${team.id}/members/${id}`, {})
      const snapshot = { grants: await grants(), members: await members() }
      await pauseBilling()
      // Set only once the pause holds. Without it the checks below would
      // make the writes they expect to be refused.
      before = snapshot
      return team
        ? 'two grants and two team members, then billing paused'
        : 'two grants, then billing paused'
    })
    if (!before) return
    const refusedRest = (r, what) =>
      expect(
        r.status === 403 && r.json?.error === BILLING_READ_ONLY,
        `${what}: wanted 403 with the billing sentence, got ${r.status} ${short(r.json?.error)}`,
      )
    const refusedTool = async (cred, toolName, args, what) =>
      eq(await toolRefusal(cred, toolName, args), BILLING_READ_ONLY, what)
    await check(`${name}/me`, async () => {
      for (const me of [await restOk(w, 'GET', '/me'), await toolOk(w, 'get_me')]) {
        eq(me.billing.read_only, true, 'read_only')
        eq(me.billing.reason, BILLING_READ_ONLY, 'reason')
      }
    })
    await check(`${name}/other-writes-refused`, async () => {
      refusedRest(
        await rest(w, 'POST', '/tasks', { project: N1.id, title: `${run.tag} paused` }),
        'POST /tasks',
      )
      await refusedTool(
        w,
        'create_task',
        { project: N1.id, title: `${run.tag} paused` },
        'create_task',
      )
      refusedRest(
        await rest(w, 'PUT', `/projects/${N1.id}/access/users/${viewer.id}`, { level: 'user' }),
        'giving access',
      )
    })
    await check(`${name}/keep-and-reassign-refused`, async () => {
      const path = `/projects/${N1.id}/access/users/${viewer.id}`
      refusedRest(
        await rest(w, 'DELETE', path, { on_held_tasks: 'keep_as_viewer' }),
        'keep_as_viewer',
      )
      refusedRest(
        await rest(w, 'DELETE', path, { on_held_tasks: { reassign_to: null } }),
        'reassign',
      )
      await refusedTool(
        w,
        'set_project_access',
        { project: N1.id, user_id: viewer.id, level: null, on_held_tasks: 'keep_as_viewer' },
        'set_project_access keep_as_viewer',
      )
      if (team)
        refusedRest(
          await rest(w, 'DELETE', `/teams/${team.id}/members/${viewer.id}`, {
            on_held_tasks: 'keep_as_viewer',
          }),
          'team keep_as_viewer',
        )
      same(await grants(), before.grants, 'grants')
      same(await members(), before.members, 'team members')
    })
    await check(`${name}/not-an-admin`, async () => {
      const s = run.creds.stdKey
      refusedRest(
        await rest(s, 'DELETE', `/projects/${N1.id}/access/users/${viewer.id}`),
        'the Standard agent',
      )
      await refusedTool(
        s,
        'set_project_access',
        { project: N1.id, user_id: viewer.id, level: null },
        'the Standard agent over MCP',
      )
      // a read-only credential meets its own refusal first
      await restRefusal(
        run.creds.readToken,
        'DELETE',
        `/projects/${N1.id}/access/users/${viewer.id}`,
        undefined,
        403,
        PERSON_READ_ONLY,
      )
      same(await grants(), before.grants, 'grants')
    })
    await check(`${name}/leave-removes`, async () => {
      const r = await restOk(w, 'DELETE', `/projects/${N1.id}/access/users/${viewer.id}`)
      eq(r.removed, true, 'REST removed')
      same(r.stranded, [], 'stranded')
      const m = await toolOk(run.creds.oauthWrite, 'set_project_access', {
        project: N1.id,
        user_id: std.id,
        level: null,
        on_held_tasks: 'leave',
      })
      eq(m.level, null, 'MCP level')
      eq(m.changed, true, 'MCP changed')
      same(await grants(), [], 'grants left')
      if (team) {
        const t = await restOk(w, 'DELETE', `/teams/${team.id}/members/${viewer.id}`, {
          on_held_tasks: 'leave',
        })
        eq(t.removed, true, 'team member removed over REST')
        const tm = await toolOk(w, 'set_team_member', {
          team_id: team.id,
          user_id: std.id,
          member: false,
        })
        eq(tm.changed, true, 'team member removed over MCP')
        same(await members(), [], 'team members left')
      }
      return team ? 'two grants and two team members removed, REST and MCP' : 'two grants removed'
    })
    await check(`${name}/gone-still-refused`, async () => {
      // the pause refuses keep_as_viewer before it looks for a grant
      refusedRest(
        await rest(w, 'DELETE', `/projects/${N1.id}/access/users/${viewer.id}`, {
          on_held_tasks: 'keep_as_viewer',
        }),
        'keep_as_viewer on a grant that is gone',
      )
    })
  } finally {
    // also after a pause that never took hold
    if (run.billingPaused)
      await check(`${name}/lift`, async () => {
        await liftBillingPause()
        eq((await restOk(w, 'GET', '/me')).billing.read_only, false, 'read_only after the pause')
      })
  }
}

/** Every check of the merged task and project facts and the live group
 *  rule. */
async function factChecks() {
  const f = await factsFixture()
  if (!f) {
    skip('facts', 'the fixture for the facts checks could not be made')
  } else {
    await progressChecks(f)
    await lastCommentChecks(f)
    await completionChecks(f)
    await delayChecks(f)
    await liveTaskChecks(f)
  }
}

/* --------------------------------------------------------------- the run */

/** Creates the credentials, the project and the OAuth connections. */
async function setup() {
  const tag = run.tag
  if (cfg.target.target === 'staging') await usageBaseline()
  // personal tokens in the app
  const writeSecret = await must('setup/ui/personal-token-write', () =>
    createTokenInUi(`${tag} write token`, true),
  )
  const readSecret = await must('setup/ui/personal-token-read-only', () =>
    createTokenInUi(`${tag} read token`, false),
  )
  const nora = run.nora
  run.creds.writeToken = {
    id: 'write-token',
    label: 'write token',
    who: 'nora',
    profile: 'nora',
    kind: 'personal_token',
    secret: writeSecret,
    name: `${tag} write token`,
    canWrite: true,
    actor: nora.name,
    restProvenance: 'via the REST API',
  }
  run.creds.readToken = {
    id: 'read-token',
    label: 'read-only token',
    who: 'nora',
    profile: 'nora',
    kind: 'personal_token',
    secret: readSecret,
    name: `${tag} read token`,
    canWrite: false,
    group: 'read-token',
    actor: nora.name,
  }
  // agents and keys in the app
  const std = await must('setup/ui/standard-agent', () =>
    createAgentInUi(`${tag} Standard agent`, 'user'),
  )
  const named = await must('setup/ui/standard-agent-named-key', () =>
    createAgentKeyInUi({ id: std.id, name: `${tag} Standard agent` }, `${tag} Standard key`),
  )
  const viewer = await must('setup/ui/viewer-agent', () =>
    createAgentInUi(`${tag} Viewer agent`, 'viewer'),
  )
  run.agents = {
    std: { id: std.id, name: `${tag} Standard agent` },
    viewer: { id: viewer.id, name: `${tag} Viewer agent` },
  }
  run.creds.stdDefaultKey = {
    id: 'standard-default-key',
    who: 'std',
    profile: 'std',
    kind: 'agent_key',
    secret: std.secret,
    name: 'Default key',
    canWrite: true,
    actor: `${tag} Standard agent`,
    userId: std.id,
  }
  run.creds.stdKey = {
    id: 'standard-key',
    who: 'std',
    profile: 'std',
    kind: 'agent_key',
    secret: named,
    name: `${tag} Standard key`,
    canWrite: true,
    actor: `${tag} Standard agent`,
    userId: std.id,
    restProvenance: `via the REST API (${tag} Standard key)`,
  }
  run.creds.viewerKey = {
    id: 'viewer-key',
    who: 'viewer',
    profile: 'viewer',
    kind: 'agent_key',
    secret: viewer.secret,
    name: 'Default key',
    canWrite: false,
    group: 'viewer-agent',
    actor: `${tag} Viewer agent`,
    userId: viewer.id,
  }
  const w = run.creds.writeToken
  // who Nora is, as the API says
  const me = await must('setup/rest/me', async () => restOk(w, 'GET', '/me'))
  if (me.billing.read_only) {
    // a run that stops here checked nothing, so it must not report success
    results.fail.push('setup/billing-read-only')
    say('FAIL', 'setup/billing-read-only', 'billing pauses editing in this organization')
    throw new Abort('billing pauses editing in this organization, so writes cannot be checked')
  }
  w.userId = me.user.id
  run.orgName = me.organization.name
  run.creds.readToken.userId = me.user.id
  run.nora.id = me.user.id
  await must('setup/rest/agent-roles', async () => {
    const s = await restOk(w, 'GET', `/users/${std.id}`)
    const v = await restOk(w, 'GET', `/users/${viewer.id}`)
    eq(s?.kind, 'agent', 'Standard agent kind')
    eq(s?.org_role, 'user', 'Standard agent role')
    eq(v?.org_role, 'viewer', 'Viewer agent role')
    eq(s?.plannable_hours, null, 'an agent has no plannable week')
  })
  // the project and its sub-projects, through REST
  const M = await must('setup/rest/project', async () => {
    const p = await restOk(w, 'POST', '/projects', {
      name: `${tag} project`,
      description: 'Staging check fixture',
    })
    eq(p.lead_id, me.user.id, 'lead')
    return p
  })
  run.projects = { M }
  run.projects.A = await must('setup/rest/sub-project-alpha', () =>
    restOk(w, 'POST', '/projects', { name: `${tag} Alpha`, parent: M.id }),
  )
  run.projects.Z = await must('setup/rest/sub-project-zulu', () =>
    restOk(w, 'POST', '/projects', { name: `${tag} Zulu`, parent: M.id }),
  )
  // grants: the Standard agent views the project and edits Alpha; the
  // Viewer agent views the project
  await must('setup/rest/grants', async () => {
    for (const [p, agent, level] of [
      [M, std.id, 'viewer'],
      [run.projects.A, std.id, 'user'],
      [M, viewer.id, 'viewer'],
    ]) {
      const r = await restOk(w, 'PUT', `/projects/${p.id}/access/users/${agent}`, { level })
      eq(r.level, level, 'granted level')
    }
    const detail = await restOk(w, 'GET', `/projects/${M.id}`)
    eq(detail.grants.users.length, 2, 'grants on the project')
  })
  // fixture tasks: one in Alpha, one in Zulu
  run.t0 = await must('setup/rest/fixture-task-alpha', () =>
    restOk(w, 'POST', '/tasks', {
      project: run.projects.A.id,
      title: `${tag} fixture Alpha`,
      status: FIXTURE_STATUS,
    }),
  )
  run.tz = await must('setup/rest/fixture-task-zulu', () =>
    restOk(w, 'POST', '/tasks', {
      project: run.projects.Z.id,
      title: `${tag} fixture Zulu`,
      status: FIXTURE_STATUS,
    }),
  )
  await check('setup/rest/fixture-comment', async () => {
    run.fixtureComment = await restOk(w, 'POST', `/tasks/${run.t0.key}/comments`, {
      body: `${tag} fixture comment`,
    })
  })
  // OAuth: two registered clients, consent with and without Allow changes
  for (const [key, allow] of [
    ['oauthWrite', true],
    ['oauthRead', false],
  ]) {
    const name = `${tag} OAuth ${allow ? 'write' : 'read'} client`
    const clientId = await must(`setup/oauth/register-${allow ? 'write' : 'read'}`, () =>
      registerClient(name, redirectUri),
    )
    run.clients.push(name)
    const tokens = await must(`setup/oauth/consent-${allow ? 'allow-changes' : 'read-only'}`, () =>
      authorize(clientId, name, allow),
    )
    run.creds[key] = {
      id: allow ? 'oauth-write' : 'oauth-read',
      who: 'nora',
      profile: 'nora',
      kind: 'oauth',
      secret: tokens.access_token,
      refresh: tokens.refresh_token,
      clientId,
      name,
      canWrite: allow,
      group: allow ? undefined : 'oauth-read',
      actor: nora.name,
      userId: me.user.id,
    }
    // here, before the parts start, so that no other step uses the
    // connection while its tokens change
    if (!allow) await oauthRefreshChecks(run.creds[key], tokens.scope)
  }
  // the MCP tool catalogue
  await must(
    'setup/mcp/tools-list',
    async () => {
      const r = await mcp(w, 'tools/list', {})
      const list = r.json?.result?.tools
      expect(Array.isArray(list) && list.length > 0, 'tools/list returned no tools')
      run.tools = new Map(list.map((t) => [t.name, t]))
      for (const name of [
        'start_attachment_upload',
        'confirm_attachment_upload',
        'attach_text_file',
      ])
        expect(run.tools.has(name), `tools/list lacks ${name}`)
      eq(
        schemaOf('list_comments').limit?.maximum,
        LIMITS.listComments.max,
        'list_comments limit maximum',
      )
      return list.length
    },
    (count) => `${count} tools`,
  )
}

/** Runs the OAuth authorization in the browser, completing the real
 *  consent screen, and exchanges the code. Returns the issued tokens. */
async function authorize(clientId, clientName, allowChanges) {
  const verifier = randomBytes(32).toString('base64url')
  keep(verifier)
  const state = randomUUID()
  const url = new URL(oauth.meta.authorization_endpoint)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state,
    scope: oauth.scopes,
    prompt: 'consent',
    resource: oauth.resource,
  }).toString()
  consent ??= await mainPart.context.newPage()
  consent.setDefaultTimeout(30_000)
  consent.setDefaultNavigationTimeout(90_000)
  await consent.goto(url.toString(), { waitUntil: 'domcontentloaded' })
  const heading = consent.getByRole('heading', {
    name: `Connect ${clientName} to Qivo`,
    exact: true,
  })
  const email = consent.locator('input[type="email"]')
  await heading.or(email).first().waitFor({ timeout: 45_000 })
  // the consent screen is the app's own, never another origin
  eq(new URL(consent.url()).origin, cfg.appOrigin, 'the consent page origin')
  if (await email.isVisible()) await signInBrowser(consent, cfg.nora)
  await heading.waitFor({ timeout: 45_000 })
  expect(
    (await consent.locator('body').innerText()).includes(run.orgName),
    'consent names the organization',
  )
  const box = consent.getByRole('checkbox', { name: 'Allow changes', exact: true })
  expect(await box.isChecked(), 'Allow changes starts checked')
  if (!allowChanges) await box.uncheck()
  await consent.getByRole('button', { name: 'Connect', exact: true }).click()
  await consent.waitForURL((candidate) => candidate.origin === new URL(redirectUri).origin)
  const callback = callbacks.get(state)
  expect(callback, 'the callback kept the client state')
  callbacks.delete(state)
  eq(callback.get('error'), null, 'OAuth error')
  const code = callback.get('code')
  expect(code, 'consent returned an authorization code')
  const tokens = await tokenRequest(clientId, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  })
  eq(tokens.status, 200, 'token exchange status')
  expect(tokens.body.access_token?.startsWith('qvo_'), 'an OAuth access token was issued')
  expect(tokens.body.refresh_token?.startsWith('qvr_'), 'a refresh token was issued')
  eq(
    tokens.body.scope.split(' ').includes('qivo:write'),
    allowChanges,
    'write scope matches consent',
  )
  return tokens.body
}

/** How long after it sent a refresh the check still sends the same refresh
 *  token again. A deployment answers a reuse with the same tokens for 60
 *  seconds from the first request (convex/lib/oauth.ts
 *  OAUTH_REFRESH_GRACE_MS) and ends the connection after them, so half of
 *  that is left for the retry to arrive. */
const OAUTH_RETRY_WITHIN_MS = 30_000

/** `scope` is what the code exchange of OAuth connection `cred` granted.
 *  `cred` takes the access and refresh token of every refresh that answers
 *  them, also in a step that fails, so that later steps use the newest. */
async function oauthRefreshChecks(cred, scope) {
  const scopes = (value) =>
    String(value ?? '')
      .split(' ')
      .filter(Boolean)
      .sort()
  const refresh = async (refreshToken) => {
    const r = await tokenRequest(cred.clientId, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    })
    expect(r.status === 200, `HTTP ${r.status} ${short(r.body?.error)}`)
    const body = r.body ?? {}
    expect(body.access_token?.startsWith('qvo_'), 'the refresh answered no OAuth access token')
    expect(body.refresh_token?.startsWith('qvr_'), 'the refresh answered no refresh token')
    cred.secret = body.access_token
    cred.refresh = body.refresh_token
    return body
  }
  const first = { secret: cred.secret, refresh: cred.refresh }
  let renewed
  const sent = Date.now()
  await check('setup/oauth/refresh', async () => {
    renewed = await refresh(first.refresh)
    expect(renewed.access_token !== first.secret, 'the refresh answered the old access token')
    expect(renewed.refresh_token !== first.refresh, 'the refresh answered the old refresh token')
    same(scopes(renewed.scope), scopes(scope), 'the scope of the refresh')
  })
  const took = Date.now() - sent
  let retryFailed = false
  if (took > OAUTH_RETRY_WITHIN_MS)
    skip(
      'setup/oauth/refresh-retry',
      `the first refresh took ${Math.round(took / 1000)} s, and a retry sent so late could reach the deployment after the 60 seconds in which it answers the same tokens`,
    )
  else
    retryFailed = !(await check('setup/oauth/refresh-retry', async () => {
      const again = await refresh(first.refresh)
      expect(renewed, 'the first refresh answered no tokens to compare with')
      expect(again.access_token === renewed.access_token, 'the retry answered another access token')
      expect(
        again.refresh_token === renewed.refresh_token,
        'the retry answered another refresh token',
      )
    }))
  // a retry that got no answer can still run on the deployment, which
  // ends the connection when the token it answers has been used
  if (retryFailed)
    return skip(
      'setup/oauth/refresh-next',
      'the retry failed, so a refresh with the new refresh token could end the connection',
    )
  if (cred.refresh === first.refresh)
    return skip('setup/oauth/refresh-next', 'no refresh answered a new refresh token to send')
  await check('setup/oauth/refresh-next', async () => {
    const before = { secret: cred.secret, refresh: cred.refresh }
    const next = await refresh(before.refresh)
    expect(next.access_token !== before.secret, 'the refresh answered the access token it replaces')
    expect(
      next.refresh_token !== before.refresh,
      'the refresh answered the refresh token it was sent',
    )
  })
}

/** The run's cleanup step that deletes its own Deleted items for good
 *  (purgeDeletedCheck). */
export const PURGE_DELETED_STEP = 'cleanup/app/purge-deleted'

/** Deletes the run's own Deleted items for good once its projects and
 *  tasks went (purgeDeleted), then checks with a fresh look that Deleted
 *  items lists nothing with the run's tag (deletedLeft). When it passes,
 *  run.purged is set, and the sweep after a completed run reads Deleted
 *  items no more. A deployment whose app has no Deleted items to read
 *  reports SKIP. */
async function purgeDeletedCheck() {
  const removed = []
  let done
  let failure = null
  try {
    done = await purgeDeleted(run.tag, (what) => removed.push(what))
  } catch (error) {
    failure = error
  }
  if (done?.absent)
    return skip(PURGE_DELETED_STEP, `${done.absent}, so nothing went from Deleted items`)
  run.purged = await check(PURGE_DELETED_STEP, async () => {
    if (failure) throw failure
    expect(!done.problems.length, done.problems.join('; '))
    const seen = await deletedLeft(run.tag)
    expect(!seen.absent, `the second look found ${seen.absent}`)
    expect(!seen.left.length, `still in Deleted items: ${seen.left.join(', ')}`)
    return `deleted ${removed.length} item(s) for good, and Deleted items lists nothing with ${run.tag}`
  })
}

async function usageRows(what, ask, period) {
  let read = period
  const rows = await appBatches(what, async (cursor) => {
    const args = { kind: 'all', state: 'all', ...ask }
    if (read) args.period = read
    if (cursor) args.cursor = cursor
    const answer = await inApp((args) => window.PLANNER.apiAccessPage(args), args)
    if (answer?.state === 'ready') read = answer.period
    return usageBatchOf(answer)
  })
  return { rows, period: read }
}

// Earlier usage survives deletion. A new run can draw the same six hex
// digits, so compare credential ids with what was there before setup.
async function usageBaseline() {
  await check('setup/app/api-usage-before', async () => {
    const { rows, period } = await usageRows(`API usage with ${run.tag}`, { search: run.tag }, null)
    const before = runUsageOf(rows, { tag: run.tag })
    run.usage = { period, before: new Set(before.map(usageKey)) }
    return before.length
      ? `${before.length} credential(s) of an earlier run with ${run.tag} are left out of the check at the end`
      : ''
  })
}

async function usageCleanupCheck() {
  const tag = run.tag
  const agents = Object.values(run.agents ?? {})
  await check('cleanup/app/api-usage', async () => {
    const rows = []
    const readPeriod = async (period) => {
      const tagged = await usageRows(`API usage with ${tag}`, { search: tag }, period)
      rows.push(...tagged.rows)
      for (const agent of agents) {
        const own = await usageRows(`API usage of ${agent.name}`, { person: agent.id }, period)
        rows.push(...own.rows)
      }
      return tagged.period
    }
    const current = await readPeriod(null)
    const began = run.usage?.period
    if (began && began !== current) await readPeriod(began)
    const left = runUsageOf(rows, {
      tag,
      agents: agents.map((a) => a.id),
      before: run.usage?.before,
    })
    expect(
      !left.length,
      `API access still lists usage of ${left.map((row) => `${row.name} (${row.person})`).join(', ')}`,
    )
    return `API access lists no usage of the run's credentials or its agents`
  })
}

/** Every credential's identity over REST and MCP. */
async function identityChecks() {
  const c = run.creds
  for (const cred of [
    c.writeToken,
    c.readToken,
    c.stdKey,
    c.stdDefaultKey,
    c.viewerKey,
    c.oauthWrite,
    c.oauthRead,
  ])
    await checkIdentity(cred)
}

/** Revokes one of the Standard agent's keys in the app mid-run: it stops,
 *  and the agent's other key does not. */
async function defaultKeyChecks() {
  const c = run.creds
  await check('standard-default-key/ui/revoke', () =>
    revokeAgentKeyInUi(run.agents.std, 'Default key'),
  )
  await checkRevoked(
    c.stdDefaultKey,
    'this agent key has been revoked',
    'unknown, revoked or deactivated agent key',
  )
  await check('standard-key/still-works', async () => {
    eq((await restOk(c.stdKey, 'GET', '/me')).credential.name, c.stdKey.name, 'the other key')
  })
}

/** The billing pause checks on the run's second project (billingPauseChecks). */
async function billingPauseStep() {
  if (run.projects.N1) await billingPauseChecks()
  else skipProbe('billing-pause-leave', 'the second project could not be made')
}

const S = SHARED

/** The run's steps between its setup and the archive of its project, which
 *  runPlan takes side by side, with what each needs before it and what it
 *  holds and shares (SHARED). One part takes them in this order. The billing
 *  pause runs alone, as it makes the whole organization read-only. */
export const BODY_PLAN = [
  // first, where few steps share Nora's preferences, since a step waiting
  // to hold them keeps every later step that shares them from starting:
  // ui/startup-selection and the milestone steps, among them
  // ui/roadmap-milestones, which also shares Deleted items, so that
  // ui/deleted-items need not wait for it and runs beside the Inbox steps
  {
    name: STARTUP_SELECTION_STEP,
    fn: () => startupSelectionCheck(),
    holds: [S.prefs],
    shares: [S.counts],
  },
  {
    name: MILESTONE_STEP,
    fn: () => milestoneWindowCheck(),
    holds: [S.mMilestones],
    shares: [S.prefs],
  },
  {
    name: ROADMAP_MILESTONES_STEP,
    fn: () => roadmapMilestonesCheck(),
    after: [MILESTONE_STEP],
    holds: [S.mMilestones, S.prefs],
    shares: [S.mTasks, S.deleted, S.counts],
  },
  {
    name: OVERVIEW_MILESTONES_STEP,
    fn: () => overviewMilestonesCheck(),
    after: [ROADMAP_MILESTONES_STEP],
    holds: [S.mMilestones],
    shares: [S.mTasks, S.deleted, S.counts, S.prefs],
  },
  { name: 'thread-pages', fn: () => threadPageChecks() },
  { name: 'identity', fn: () => identityChecks() },
  {
    name: 'write-token/rest/lifecycle',
    fn: () => restLifecycle(run.creds.writeToken, 'write token'),
    shares: [S.mTasks, S.mArchived],
  },
  {
    name: 'write-token/mcp/lifecycle',
    fn: () => mcpLifecycle(run.creds.writeToken, 'write token'),
    shares: [S.mTasks, S.mArchived],
  },
  {
    name: 'standard-key/rest/lifecycle',
    fn: () => restLifecycle(run.creds.stdKey, 'Standard agent'),
    shares: [S.mTasks, S.mArchived],
  },
  {
    name: 'standard-key/mcp/lifecycle',
    fn: () => mcpLifecycle(run.creds.stdKey, 'Standard agent'),
    shares: [S.mTasks, S.mArchived],
  },
  {
    name: 'oauth-write/mcp/lifecycle',
    fn: () => mcpLifecycle(run.creds.oauthWrite, 'OAuth write connection'),
    shares: [S.mTasks, S.mArchived],
  },
  ...['writeToken', 'readToken', 'stdKey', 'viewerKey', 'oauthWrite', 'oauthRead'].map((key) => ({
    name: `reads/${key}`,
    fn: () => checkReads(run.creds[key]),
  })),
  { name: 'read-token/refusals', fn: () => checkReadOnly(run.creds.readToken, PERSON_READ_ONLY) },
  { name: 'viewer-key/refusals', fn: () => checkReadOnly(run.creds.viewerKey, VIEWER_READ_ONLY) },
  { name: 'oauth-read/refusals', fn: () => checkReadOnly(run.creds.oauthRead, null) },
  { name: 'standard-key/other-project', fn: () => checkOtherProject(run.creds.stdKey) },
  // the Standard agent attaches files to a task Nora follows
  { name: 'uploads', fn: () => uploadChecks(), shares: [S.mTasks, S.noraInbox] },
  {
    name: 'standard-default-key',
    fn: () => defaultKeyChecks(),
    after: ['identity'],
    shares: [S.prefs],
  },
  { name: 'text-caps', fn: () => textCapChecks(), shares: [S.mTasks] },
  { name: 'list-limits', fn: () => listLimitChecks() },
  { name: 'comment-pages', fn: () => commentPageChecks(), shares: [S.mTasks] },
  {
    name: 'name-caps',
    fn: () => nameCapChecks(),
    holds: [S.mMilestones, S.taggedTeams],
    shares: [S.taggedProjects, S.tokens, S.prefs],
  },
  { name: 'body-cap', fn: () => bodyCapChecks() },
  {
    name: 'unknown-args',
    fn: () => unknownArgumentChecks(),
    after: ['name-caps'],
    holds: [S.runTeam, S.alphaGrants],
  },
  { name: 'task-lists', fn: () => listOrderChecks(), holds: [S.mTasks] },
  { name: 'machine/workload-pages', fn: () => workloadPageChecks() },
  {
    name: 'machine/people-lists',
    fn: () => peopleListChecks(),
    after: ['name-caps'],
    holds: [S.runTeam, S.taggedTeams],
    shares: [S.labels, S.prefs],
  },
  // the Standard agent follows a task Nora then attaches files to
  {
    name: 'machine/task-details',
    fn: () => taskDetailChecks(),
    shares: [S.mTasks, S.stdInbox],
  },
  { name: 'machine/project-lists', fn: () => projectListChecks(), holds: [S.taggedProjects] },
  {
    name: 'machine/project-details',
    fn: () => projectDetailChecks(),
    holds: [S.mMilestones, S.alphaGrants],
  },
  { name: 'machine/inbox', fn: () => inboxChecks(), holds: [S.stdInbox], shares: [S.mTasks] },
  { name: 'subtask-rule', fn: () => subtaskRuleChecks(), shares: [S.mTasks] },
  // after the project lists, which must see no project of the Standard
  // agent's outside the run's project, as the facts give it one
  {
    name: 'facts',
    fn: () => factChecks(),
    after: ['subtask-rule', 'machine/project-lists'],
    holds: [S.counts],
  },
  {
    name: 'billing-pause',
    fn: () => billingPauseStep(),
    after: ['facts', 'name-caps'],
    alone: true,
  },
  { name: 'ui/board', fn: () => boardCheck(), shares: [S.prefs] },
  // after the facts, whose counts of the second project its task would change
  // beside no step that adds or removes a file on t0: a file going above
  // Linked tasks moves its heading, which closes the open Link task picker
  {
    name: RELATION_STEP,
    fn: () => relationPickersCheck(),
    after: ['subtask-rule', 'facts'],
    shares: [S.noraInbox, S.t0Files, S.prefs],
  },
  {
    name: LABEL_MENTION_STEP,
    fn: () => labelMentionPickersCheck(),
    shares: [S.labels, S.noraInbox, S.stdInbox, S.prefs],
  },
  {
    name: 'ui/overview',
    fn: () => overviewCheck(),
    holds: [S.counts],
    shares: [S.taggedProjects, S.mTasks, S.prefs],
  },
  { name: OWN_READS_STEP, fn: () => ownReadsCheck(), shares: [S.prefs, S.noraInbox] },
  {
    name: CREATE_ANSWER_STEP,
    fn: () => createAnswerCheck(),
    shares: [S.taggedProjects, S.mTasks, S.prefs],
  },
  {
    name: LABELS_STEP,
    fn: () => settingsLabelsCheck(),
    holds: [S.labels],
    shares: [S.stdInbox, S.prefs],
  },
  { name: TEAMS_STEP, fn: () => settingsTeamsCheck(), shares: [S.taggedTeams, S.prefs] },
  {
    name: ROSTER_PARTS_STEP,
    fn: () => rosterPartsCheck(),
    after: ['name-caps'],
    shares: [S.alphaGrants, S.mTasks, S.prefs, S.noraInbox],
  },
  {
    name: SETTINGS_USERS_STEP,
    fn: () => settingsUsersCheck(),
    after: ['standard-default-key'],
    shares: [S.prefs],
  },
  // the second project's steps come after the facts, whose counts of it
  // their tasks would change, and after the project lists, as each lets the
  // Standard agent read a project outside the run's project
  {
    name: REMOVAL_STEP,
    fn: () => removalWindowCheck(),
    after: ['subtask-rule', 'facts', 'machine/project-lists'],
    holds: [S.secondProject],
    shares: [S.stdInbox, S.prefs],
  },
  {
    name: MOVE_BLOCKERS_STEP,
    fn: () => moveBlockersCheck(),
    after: ['subtask-rule', 'facts', 'machine/project-lists'],
    holds: [S.secondProject],
    shares: [S.stdInbox, S.prefs],
  },
  {
    name: PROJECT_SETTINGS_STEP,
    fn: () => projectSettingsCheck(),
    shares: [S.prefs],
    after: ['name-caps', 'machine/project-lists', REMOVAL_STEP],
    holds: [S.secondProject],
  },
  {
    name: PROJECT_DIALOGS_STEP,
    fn: () => projectDialogsCheck(),
    after: ['name-caps', 'machine/project-lists'],
    shares: [S.prefs],
  },
  {
    name: ADMIN_MANAGEMENT_STEP,
    fn: () => adminManagementCheck(),
    after: ['machine/project-lists'],
    shares: [S.taggedProjects, S.mTasks, S.counts, S.deleted, S.prefs],
  },
  {
    name: BILLING_STORAGE_STEP,
    fn: () => billingStorageCheck(),
    shares: [S.taggedProjects, S.mTasks, S.prefs],
  },
  { name: BILLING_ACCOUNTS_STEP, fn: () => billingAccountsCheck(), shares: [S.prefs] },
  {
    name: MCP_ACCESS_LISTS_STEP,
    fn: () => mcpAccessListsCheck(),
    holds: [S.tokens],
    shares: [S.prefs],
  },
  {
    name: UPLOAD_STEP,
    fn: () => attachmentUploadCheck(),
    holds: [S.t0Files],
    shares: [S.noraInbox, S.stdInbox, S.prefs],
  },
  {
    name: DESCRIPTION_IMAGES_STEP,
    fn: () => descriptionImagesCheck(),
    shares: [S.mTasks, S.deleted, S.counts, S.prefs],
  },
  { name: PHONE_SELECTS_STEP, fn: () => phoneSelectsCheck(), shares: [S.prefs] },
  { name: SETTINGS_PROJECTS_STEP, fn: () => settingsProjectsCheck(), shares: [S.counts, S.prefs] },
  {
    name: PROJECT_DIRECTORY_STEP,
    fn: () => projectDirectoryCheck(),
    holds: [S.favorites],
    shares: [S.prefs],
  },
  {
    name: SIDEBAR_PROJECTS_STEP,
    fn: () => sidebarProjectsCheck(),
    after: [PROJECT_DIRECTORY_STEP],
    holds: [S.favorites],
    shares: [S.prefs],
  },
  {
    name: OLD_PATHS_STEP,
    fn: () => oldPathsCheck(),
    after: ['machine/project-lists'],
    shares: [S.prefs, S.counts, S.deleted],
  },
  {
    name: DELETED_ITEMS_STEP,
    fn: () => deletedItemsCheck(),
    holds: [S.deleted],
    shares: [S.mTasks, S.taggedProjects, S.counts, S.prefs],
  },
  // after Deleted items, whose search its own deleted task would answer too
  {
    name: ORG_EXPORT_STEP,
    fn: () => orgExportCheck(),
    after: [DELETED_ITEMS_STEP],
    shares: [S.mTasks, S.deleted, S.counts, S.prefs],
  },
  { name: TEAM_SYNC_STEP, fn: () => teamSyncCheck(), shares: [S.mTasks, S.stdInbox, S.prefs] },
  {
    name: OWNER_PICKERS_STEP,
    fn: () => ownerPickersCheck(),
    shares: [S.taggedProjects, S.mTasks, S.stdInbox, S.prefs],
  },
  { name: INBOX_BADGE_STEP, fn: () => inboxBadgeCheck(), holds: [S.noraInbox], shares: [S.prefs] },
  {
    name: HIDDEN_TASK_WINDOW_STEP,
    fn: () => hiddenTaskWindowCheck(),
    shares: [S.prefs],
    after: [INBOX_BADGE_STEP],
    holds: [S.noraInbox],
  },
  {
    name: INBOX_LIST_STEP,
    fn: () => inboxListCheck(),
    after: [HIDDEN_TASK_WINDOW_STEP],
    holds: [S.noraInbox],
    shares: [S.prefs],
  },
  // after the steps that leave an archived project of the run
  {
    name: PROJECT_BY_IDS_STEP,
    fn: () => projectByIdsCheck(),
    after: [SETTINGS_PROJECTS_STEP, STARTUP_SELECTION_STEP],
    shares: [S.prefs],
  },
  { name: PROJECTS_PART_STEP, fn: () => projectsPartCheck(), shares: [S.prefs] },
  {
    name: INBOX_FEED_STEP,
    fn: () => inboxFeedCheck(),
    after: [INBOX_LIST_STEP],
    holds: [S.noraInbox],
    shares: [S.prefs],
  },
  {
    name: NOTIFICATION_DELIVERY_STEP,
    fn: () => notificationDeliveryCheck(),
    shares: [S.prefs],
    after: [INBOX_FEED_STEP],
    holds: [S.noraInbox],
  },
  // last in the plan's order, as other parts have time to spare at its end
  {
    name: 'archived-lists',
    fn: () => archivedTaskChecks(),
    after: ['subtask-rule'],
    holds: [S.mArchived],
    shares: [S.mTasks, S.prefs],
  },
]

/** Revokes and deletes the run's personal tokens in the app, and checks
 *  that each next call is refused while the other token still works. */
async function tokenRevokeChecks() {
  const c = run.creds
  await check('read-token/ui/revoke', () => revokeTokenInUi(c.readToken.name))
  await checkRevoked(
    c.readToken,
    'this personal access token has been revoked or has expired',
    'unknown, expired or revoked MCP token',
  )
  await check('write-token/still-works', async () =>
    eq(
      (await restOk(c.writeToken, 'GET', '/me')).credential.name,
      c.writeToken.name,
      'write token',
    ),
  )
  await check('write-token/ui/revoke', () => revokeTokenInUi(c.writeToken.name))
  await checkRevoked(
    c.writeToken,
    'this personal access token has been revoked or has expired',
    'unknown, expired or revoked MCP token',
  )
  await check('read-token/ui/delete', () => deleteTokenInUi(c.readToken.name))
  await check('write-token/ui/delete', () => deleteTokenInUi(c.writeToken.name))
  await refused('write-token/deleted/rest', 'revoked', async () =>
    restOutcome(await rest(c.writeToken, 'GET', '/me'), 401, 'unknown personal access token'),
  )
}

/** Revokes and deletes the run's agent keys in the app, checks that each
 *  next call is refused, and removes the agents. */
async function agentRevokeChecks() {
  const c = run.creds
  await check('standard-key/ui/revoke', () => revokeAgentKeyInUi(run.agents.std, c.stdKey.name))
  await checkRevoked(
    c.stdKey,
    'this agent key has been revoked',
    'unknown, revoked or deactivated agent key',
  )
  await check('viewer-key/ui/revoke', () => revokeAgentKeyInUi(run.agents.viewer, 'Default key'))
  await checkRevoked(
    c.viewerKey,
    'this agent key has been revoked',
    'unknown, revoked or deactivated agent key',
  )
  await check('standard-agent/ui/delete-keys', async () => {
    await deleteAgentKeyInUi(run.agents.std, 'Default key')
    await deleteAgentKeyInUi(run.agents.std, c.stdKey.name)
  })
  await refused('standard-key/deleted/rest', 'revoked', async () =>
    restOutcome(await rest(c.stdKey, 'GET', '/me'), 401, 'unknown agent key'),
  )
  await check('viewer-agent/ui/delete-key', () =>
    deleteAgentKeyInUi(run.agents.viewer, 'Default key'),
  )
  await check('standard-agent/ui/remove', () => removeAgentInUi(run.agents.std))
  await check('viewer-agent/ui/remove', () => removeAgentInUi(run.agents.viewer))
}

/** Deletes the run's OAuth connections in the app, and checks that each
 *  next call and refresh is refused while the other connection still
 *  works. */
async function oauthRevokeChecks() {
  const c = run.creds
  await check('oauth-read/ui/delete', () => deleteConnectionInUi(c.oauthRead.name))
  await checkRevoked(c.oauthRead, null, OAUTH_GONE)
  await check('oauth-write/still-works', async () =>
    eq((await toolOk(c.oauthWrite, 'get_me')).credential.name, c.oauthWrite.name, 'OAuth write'),
  )
  await check('oauth-write/ui/delete', () => deleteConnectionInUi(c.oauthWrite.name))
  await checkRevoked(c.oauthWrite, null, OAUTH_GONE)
  for (const cred of [c.oauthWrite, c.oauthRead])
    await refused(`${cred.id}/revoked/refresh`, 'revoked', async () => {
      const r = await tokenRequest(cred.clientId, {
        grant_type: 'refresh_token',
        refresh_token: cred.refresh,
      })
      return {
        ok: r.status === 200,
        matches: r.status === 400 && r.body?.error === 'invalid_grant',
        seen: `${r.status} ${short(r.body?.error)}`,
        want: '400 invalid_grant',
      }
    })
}

/** The cleanup's deletes of the run's Deleted items for good and its
 *  revocations, each kind of credential on its own list in the app, which
 *  runPlan takes side by side once the run's projects went. */
export const CLEANUP_PLAN = [
  { name: 'Deleted items', fn: () => purgeDeletedCheck(), holds: [S.deleted], shares: [S.prefs] },
  { name: 'personal tokens', fn: () => tokenRevokeChecks(), shares: [S.prefs] },
  { name: 'agent keys', fn: () => agentRevokeChecks(), shares: [S.prefs] },
  { name: 'OAuth connections', fn: () => oauthRevokeChecks(), shares: [S.prefs] },
]

async function main() {
  const c = run.creds
  run.created.push(run.t0, run.tz)
  times.stretch('open-parts')
  const parts = await openParts(cfg.parts)
  try {
    times.stretch('plan')
    await runPlan(BODY_PLAN, parts, {
      stopped: () => interrupted,
      prepare: startPart,
      release: endPart,
    })
    // the archived project over REST and MCP, then the deletes in the app,
    // each of which shows the app on the page the plan left blank (inApp),
    // so a page that cannot show it fails those checks and no others
    times.stretch('archive')
    await archivedProjectChecks()
    times.stretch('deletes')
    await check('cleanup/app/delete-project', async () => {
      await deleteProjectInApp(c.writeToken, run.projects.M)
      if (run.projects.N) await deleteProjectInApp(c.writeToken, run.projects.N)
      if (run.projects.R) await deleteProjectInApp(c.writeToken, run.projects.R)
      if (run.projects.L) await deleteProjectInApp(c.writeToken, run.projects.L)
      if (run.projects.D) await deleteProjectInApp(c.writeToken, run.projects.D)
      if (run.projects.S) await deleteProjectInApp(c.writeToken, run.projects.S)
      for (const t of run.created)
        eq(
          (await rest(c.writeToken, 'GET', `/tasks/${t.id}`)).status,
          404,
          `task ${t.key} after its project went`,
        )
    })
    if (run.team)
      await check('cleanup/app/delete-team', async () => {
        // the name the server holds now, which a step may have changed
        const team = await restOk(c.writeToken, 'GET', `/teams/${run.team.id}`)
        expect(await inApp(deleteTeamInApp, { id: team.id, name: team.name }), 'refused')
        eq((await rest(c.writeToken, 'GET', `/teams/${run.team.id}`)).status, 404, 'the team')
      })
    await check('cleanup/rest/no-tagged-tasks', async () => {
      eq((await findTasks(c.writeToken, run.tag)).length, 0, 'tasks with this run tag')
    })
    // the projects and tasks it deleted, which wait in Deleted items, go
    // for good beside the revocations
    times.stretch('purge-revoke')
    await runPlan(CLEANUP_PLAN, parts, {
      stopped: () => interrupted,
      prepare: startPart,
      release: endPart,
    })
  } finally {
    times.stretch('close-parts')
    await closeParts(parts)
  }
  run.completed = true
}

async function start() {
  try {
    // Local runs take every URL as an argument; staging takes its deployment
    // from the helper's environment. Nothing is read from .env.local.
    const options = parseArgs(process.argv.slice(2))
    if (options.target === 'staging' && !process.env.CONVEX_DEPLOY_KEY)
      throw new UsageError(
        'Run --staging through the staging helper, which selects the deployment.',
      )
    cfg = { ...options, ...resolveConfig(options, process.env) }
    cfg.mcpUrl = `${cfg.apiOrigin}/mcp`
    // a local run may keep them in the checkout's ignored dev-temp/, as its seed does
    const credentials = loadCredentials(
      fixtureDirectory(ROOT, process.env, { local: cfg.target.target === 'local' }),
      cfg.target,
    )
    if (!credentials)
      throw new UsageError('The Northstar fixture credentials for this deployment are missing.')
    for (const account of credentials.value.accounts) keep(account.password)
    cfg.nora = credentials.value.accounts.find((a) => a.key === 'nora')
    keep(cfg.bypass)
    keep(process.env.CONVEX_DEPLOY_KEY)
    // The deploy key only proved which deployment this is; the run never
    // calls Convex with it. Neither it nor the bypass value stays anywhere
    // a child process or a later step could pick it up.
    delete cfg.target.key
    delete process.env.CONVEX_DEPLOY_KEY
    delete process.env.QIVO_STAGING_PROTECTION_BYPASS
    // A local run may pause billing on its own backend for the billing pause
    // checks. A staging run never reads the key.
    if (cfg.target.target === 'local' && process.env.QIVO_LOCAL_ADMIN_KEY)
      cfg.localAdminKey = keep(process.env.QIVO_LOCAL_ADMIN_KEY)
    delete process.env.QIVO_LOCAL_ADMIN_KEY
  } catch (error) {
    // The fixture CLI's own refusals are written to be safe to print.
    const safe = error instanceof UsageError || error?.constructor?.name === 'DemoCliError'
    console.error(
      redact(
        `staging-check: ${safe ? error.message : 'could not start; raw errors are withheld to keep secrets out of logs.'}`,
      ),
    )
    process.exitCode = 2
    return
  }
  // A closed terminal or pipe must not stop the cleanup: its write errors
  // are dropped, and SIGHUP counts as a first interrupt like Ctrl-C.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, () => {
      if (interrupted) process.exit(130)
      interrupted = true
      // a plan notices the signal only when a step ends or a claim changes
      times.endWaits()
      say(
        'NOTE',
        'interrupt',
        'starting no new step; the steps that run stop at their next check, then the run cleans up, which can take minutes; a second signal exits without cleanup',
      )
    })
  const runId = randomBytes(3).toString('hex')
  run.tag = `${TAG_PREFIX}${runId}`
  run.creds = {}
  run.created = []
  run.clients = []
  run.nora = { name: cfg.nora.name }
  say('NOTE', 'start', `${cfg.cleanup ? 'cleanup' : `run ${run.tag}`} on ${cfg.appOrigin}`)
  if (cfg.invert.size)
    say(
      'NOTE',
      'invert',
      `expectations inverted for ${[...cfg.invert].join(', ')}; those checks must fail`,
    )
  const began = Date.now()
  times.begin()
  times.stretch('sign-in')
  let verified = false
  try {
    const auth = { appOrigin: cfg.appOrigin, local: cfg.target.target === 'local' }
    // A failure is recorded and the run goes on, so the sign-in then fails
    // as it would for a person.
    const authRun = cfg.cleanup ? undefined : await authRoutesStep(cfg.apiOrigin, auth)
    await openBrowser()
    await must('setup/ui/sign-in', () => signIn(cfg.nora))
    await must('setup/target', verifyTarget, (note) => note)
    // setup/target may have moved the API origin to the host the app names,
    // where a failed auth/routes runs once more
    if (authRun) await authRoutesStep(cfg.apiOrigin, { ...auth, earlier: authRun })
    // Only now may a credential go to the API origin, the sweep's included.
    // Nothing was created before this point. auth/routes sent no credential
    // and created no session, OAuth client or token, so it could run before
    // the origin was proved.
    verified = true
    // A local run killed while billing was paused left the organization
    // read-only, which would refuse this run's writes and its sweep.
    if (cfg.localAdminKey)
      try {
        const left = await liftLeftPause()
        if (left)
          say('NOTE', 'billing-pause', `lifted the billing pause ${left} left on the local backend`)
      } catch (error) {
        results.fail.push('billing-pause/left')
        say('FAIL', 'billing-pause/left', describe(error))
      }
    if (cfg.cleanup) {
      const tag = cfg.run ? `${TAG_PREFIX}${cfg.run}` : TAG_ANY
      times.stretch('sweep')
      const { removed, problems } = await sweep(tag, 'cleanup')
      if (problems.length) {
        results.fail.push('cleanup/sweep')
        say(
          'FAIL',
          'cleanup/sweep',
          `removed ${removed} record(s), but ${problems.length} problem(s) remain: ${problems.join('; ')}`,
        )
        billingPauseHint(problems)
      } else {
        results.pass++
        say('PASS', 'cleanup/sweep', `removed ${removed} record(s); nothing with the tag is left`)
      }
      return
    }
    times.stretch('setup')
    await startCallback()
    oauth = await must('setup/oauth/discovery', discoverOAuth)
    await setup()
    await main()
  } catch (error) {
    if (!(error instanceof Abort)) {
      results.fail.push('run')
      say('FAIL', 'run', describe(error))
    } else {
      // a stopped run never reports success
      if (interrupted) results.fail.push('interrupted')
      say('NOTE', 'run', error.message)
    }
    if (cfg.shots) times.stretch('failure-shots')
    await shot(mainPart.page, 'failure-app')
    await shot(consent, 'failure-consent')
  } finally {
    const sweeps = !cfg.cleanup && verified
    if (sweeps) times.stretch('sweep')
    // the sweep needs writes, so a pause this run made goes first
    if (run.billingPaused)
      try {
        await liftBillingPause()
        say('NOTE', 'billing-pause', 'lifted the pause this run made')
      } catch (error) {
        results.fail.push('billing-pause/lift')
        say('FAIL', 'billing-pause/lift', describe(error))
      }
    // The sweep works through the app, so the main part's page shows it
    // first, a lost page gets a new one, and a browser or a page that still
    // cannot show the app is opened and signed in again.
    if (sweeps) {
      let shown = false
      if (browser?.isConnected()) {
        await mendPart(mainPart, { name: 'the sweep' })
        shown =
          !mainPart.lost &&
          (await showApp().then(
            () => true,
            () => false,
          ))
      }
      if (!shown)
        try {
          await browser?.close().catch(() => {})
          consent = undefined
          await openBrowser()
          await signIn(cfg.nora)
          say('NOTE', 'cleanup', 'the app could not be shown, so the sweep signed in again')
        } catch (error) {
          say('NOTE', 'cleanup', `the browser could not be opened again: ${describe(error)}`)
        }
    }
    if (sweeps) {
      let swept = { removed: 0, problems: [] }
      try {
        swept = await sweep(run.tag, 'cleanup', { purged: run.completed && run.purged })
      } catch (error) {
        swept.problems.push(describe(error))
      }
      const { removed, problems } = swept
      if (problems.length) {
        results.fail.push('cleanup/sweep')
        say(
          'FAIL',
          'cleanup/sweep',
          `removed ${removed} record(s), but ${problems.length} problem(s) remain: ${problems.join('; ')}. Run --cleanup --run ${run.tag.slice(TAG_PREFIX.length)}`,
        )
        billingPauseHint(problems)
      } else if (!run.completed)
        say('NOTE', 'cleanup/swept', `removed ${removed} record(s) the stopped run left`)
      else if (removed) {
        // the run's own steps should have removed everything
        results.fail.push('cleanup/leftovers')
        say(
          'FAIL',
          'cleanup/leftovers',
          `the sweep had to remove ${removed} record(s) the run left behind`,
        )
      } else {
        results.pass++
        say('PASS', 'cleanup/leftovers', 'nothing with this run tag is left')
      }
      for (const name of run.clients)
        say(
          'NOTE',
          'oauth-remains',
          `${name}: its client registration and its deleted connection's revoked row stay, so an old consent or token cannot revive it`,
        )
      if (cfg.target.target === 'staging' && !interrupted) {
        times.stretch('api-usage')
        await usageCleanupCheck()
      }
    }
    times.stretch('close')
    try {
      // signOut does not wait for its request, so wait for the answer here
      const page = mainPart.page
      if (page && !page.isClosed()) {
        const signedOut = page
          .waitForResponse((r) => r.url().includes('/sign-out'), { timeout: 10_000 })
          .catch(() => {})
        await evaluate(page, () => window.PLANNER?.signOut?.()).catch(() => {})
        await signedOut
      }
      await browser?.close()
    } catch {}
    if (callbackServer) await new Promise((done) => callbackServer.close(done))
    for (const [id, message] of timeReport(times.snapshot())) say('NOTE', id, message)
    const failed = results.fail.length
    say(
      'DONE',
      cfg.cleanup ? 'cleanup' : run.tag,
      `${results.pass} passed, ${failed} failed, ${results.skip.length} skipped in ${Math.round((Date.now() - began) / 1000)} s${results.retried ? `, ${results.retried} request(s) sent twice after a server error or a write conflict` : ''}`,
    )
    if (failed) say('NOTE', 'failed', results.fail.join(', '))
    if (results.skip.length) say('NOTE', 'skipped', results.skip.join(', '))
    process.exitCode = failed ? 1 : 0
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await start()
