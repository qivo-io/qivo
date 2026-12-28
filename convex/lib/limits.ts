/* Every limit people and agents can meet in Qivo, defined once. The server's
 * checks (lib/limitRules.ts), the app's fields, the REST and MCP surfaces
 * and the public docs (scripts/limits-docs.mjs writes the tables) all read
 * their numbers and sentences from here.
 *
 * One rule for every text cap: a text counts UTF-16 code units
 * (String.prototype.length, the count a browser's text field uses) after
 * trimming, and the trimmed text is what is stored. Most emoji count as two.
 *
 * No imports, so the app, the Convex runtime and Node scripts can all load
 * this file. Node scripts load it through scripts/limits.mjs, which first
 * checks that the Node can. Internal transaction budgets stay out of it. */

/** `n` with a comma between groups of three digits, as people read numbers
 * (20,000 and 99,999.9). Written out because the Convex runtime has no Intl. */
export function grouped(n: number): string {
  const [whole, fraction] = String(n).split('.')
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fraction === undefined ? digits : `${digits}.${fraction}`
}

/** Where a limit is met. The REST and MCP docs list the entries marked for
 * them; the guide's Limits page lists every entry marked for any of the
 * three. 'operator' is the operator console, documented nowhere public, and
 * an entry met on no surface (the app splits its own calls by it, or no
 * console field meets it, such as the background curation API's, which
 * docs/rest-api.md describes in its own section) is listed nowhere. */
type Surface = 'app' | 'rest' | 'mcp' | 'operator'

/** The sections of the Limits page, in order. */
export const LIMIT_GROUPS = {
  text: 'Text',
  files: 'Files and images',
  tasks: 'Tasks and organizations',
  numbers: 'Numbers and settings',
  machine: 'REST and MCP requests',
} as const

/** One limit. A text limit has unit 'characters' and counts trimmed UTF-16
 * code units. A range has a `min`. */
export type Limit = {
  /** The row name in the docs tables, such as "Task title". */
  readonly label: string
  readonly group: keyof typeof LIMIT_GROUPS
  /** The smallest accepted value of a range. */
  readonly min?: number
  readonly max: number
  /** What `max` counts, as the docs print it. */
  readonly unit: string
  /** The refusal past the limit. It names the limit, its number and unit, and
   * what to do. It starts lowercase, as every server refusal does, so the
   * app capitalizes it (src/store/planner.ts asSentence) and REST and MCP
   * answer it as written. */
  readonly refusal: string
  readonly on: readonly Surface[]
}

const ALL: readonly Surface[] = ['app', 'rest', 'mcp']
const MACHINE: readonly Surface[] = ['rest', 'mcp']
const OPERATOR: readonly Surface[] = ['operator']

/** A text limit whose refusal says `subject` must be at most `max`
 * characters, followed by `next`, the step that gets past it. */
const text = (
  label: string,
  max: number,
  subject: string,
  on: readonly Surface[] = ALL,
  next = 'Shorten it.',
  group: Limit['group'] = 'text',
): Limit => ({
  label,
  group,
  max,
  unit: 'characters',
  refusal: `${subject} must be at most ${grouped(max)} characters. ${next}`,
  on,
})

/** A whole-number range whose refusal names `subject`, the range and `unit`. */
const whole = (
  label: string,
  min: number,
  max: number,
  unit: string,
  subject: string,
  on: readonly Surface[],
  group: Limit['group'] = 'numbers',
): Limit & { readonly min: number } => ({
  label,
  group,
  min,
  max,
  unit,
  refusal: `${subject} must be a whole number of ${unit} from ${grouped(min)} to ${grouped(max)}.`,
  on,
})

/** The longest task description, comment or archive reason, formatting
 * included. src/lib/md.ts parses texts up to this length, so the app can edit
 * every text the server accepts. */
export const TEXT_MAX = 20_000

/** The longest name of a project, sub-project, team, milestone,
 * organization, agent key, personal token, person, background curation key
 * or billing plan. */
export const NAME_MAX = 80

/** The most a project row takes as Convex counts a document, with every
 * optional field set at the name and description caps (about 4.9 KB): a
 * name of NAME_MAX characters whose name key NFKD expands, as U+FDFA's to
 * 18 characters, and a 500-character description in a three-byte script.
 * Writers keep rows within those caps (model/projects.ts cleanProjectName
 * and projectDescription, model/teams.ts cleanTeamName, through LIMITS since
 * v0.1.49, before every rollback floor). Only a row stored over the caps
 * could pass it. Every row a project or team read brings along is smaller: a
 * grant, a team share or a membership with its name key copy is at most
 * about 2.8 KB, a reach row about 3 KB and a favorite about 2.9 KB. Not in
 * LIMITS, as nobody meets it; tests/rowBounds.test.ts checks it against the
 * schema. */
export const PROJECT_ROW_MAX_BYTES = 6 * 1024

/** The most a team row takes, as PROJECT_ROW_MAX_BYTES for a project
 * (about 3.1 KB at the name cap). It also bounds a grant, a team share, a
 * membership, a reach row and a favorite. */
export const TEAM_ROW_MAX_BYTES = 4 * 1024

/** The rows of a list page REST and MCP answer when the call names no limit,
 * except MCP list_tasks (MCP_TASK_PAGE_SIZE). */
export const DEFAULT_PAGE_SIZE = 50

/** The tasks of an MCP list_tasks page when the call names no limit. A page
 * of DEFAULT_PAGE_SIZE tasks can pass the 10,000 tokens of tool output that
 * an assistant client keeps, which cuts the page's last rows. REST GET
 * /v1/tasks keeps DEFAULT_PAGE_SIZE. */
export const MCP_TASK_PAGE_SIZE = 25

/** The most projects one of the app's milestone reads names (milestones.ts
 * section and between). The app asks nothing for a view of more top-level
 * projects and says so with LIMITS.milestoneProjects's sentence, rather
 * than cut the projects and show a next milestone that may not be the next
 * one (src/store/planner.ts P.watchMilestones). A section read with `mine`,
 * whose projects the server finds, refuses more than this many with the
 * same sentence (model/milestones.ts MILESTONE_TOO_MANY). */
export const MILESTONE_READ_PROJECTS = 200

/** The most rows one milestones.section answer holds. The app asks a first
 * batch, 10 for the Overview's and the phone agenda's Upcoming and 25 for
 * their Past and the Milestones window's sections, and one batch more for
 * each Load more, reading one section as one live read whose limit grows,
 * and past this many it moves the read on rather than holding more
 * (src/lib/milestoneSection.ts). */
export const MILESTONE_READ_ROWS = 100

/** The most a task row takes as Convex counts a document without the
 * description copy, which no writer sets (model/descriptions.ts insertTask,
 * patchTask), with every other field set at the caps: a title of
 * LIMITS.title characters in a three-byte script, and an archive date. Read
 * budgets charge a task the reader may not be shown at TASK_ROW_MAX_BYTES,
 * so its title's length moves no answer (lib/viewReads.ts viewBudget). Not
 * in LIMITS, as nobody meets it; tests/rowBounds.test.ts checks it against
 * the schema. */
export const TASK_ROW_MAX_BYTES = 2 * 1024

/** The most matching tasks one Board answers (tasks.ts board), across its
 * whole selection: every seat and sub-project together, each subtask
 * counted. A parent heading repeats as context and counts toward the
 * Board's read budgets, not here. The Board names it through
 * LIMITS.boardTasks, the Limits guide's row. */
export const BOARD_TASKS = 1000

/** The most tasks one Roadmap answers (tasks.ts roadmap), across its whole
 * selection, every seat and sub-project together, each group and each
 * subtask counted, unlike the Board's count (BOARD_TASKS). Shown parents
 * and a group's subtasks that are not rows count toward the Roadmap's read
 * budgets, not here. LIMITS.roadmapTasks holds the Limits guide's row and
 * the sentence the app's Roadmap shows when a selection passes it. */
export const ROADMAP_TASKS = 1000

/** The most tasks one Team sync agenda holds (teamSync.ts agenda), across
 * the whole meeting: its rows, the Backlog tasks Needs an owner lists and
 * the Done tasks a walker's Done since can show, each counted once however
 * many of the meeting's pages show it. Shown parents and blockers outside
 * the agenda count toward the agenda's read budgets, not here.
 * LIMITS.teamSyncTasks names it, the Limits guide's row and the sentence
 * the page shows past it. */
export const TEAM_SYNC_TASKS = 1000

/** The rows one batch of an app list holds before Load more, such as the
 * labels of Settings > Labels and of the task label picker (labels.ts), a
 * project's access lists (projectSettings.ts), a person's projects, a
 * project's sub-projects and the directory's name search across a
 * person's projects and sub-projects for navigation (projectNav.ts), and a
 * task's owner and mention recipient pickers (pickers.ts). A batch size,
 * not a limit on what the list holds. */
export const LIST_BATCH = 25

/** The people one batch of the editor's @ mention popup holds before Load
 * more (pickers.ts mentions), the popup's eight rows. A batch size, not a
 * limit on the people of an organization or on the mentions a text holds
 * (LIMITS.mentions). The walk reads every profile of the organization
 * until a batch is full (model/pickers.ts mentionsOf). */
export const MENTION_BATCH = 8

/** The most ids one call that looks rows up by id may name, such as
 * labels.byIds for the labels a task shows and pickers.canOwn for the
 * people a task's pickers check. A bound on the app's own calls, not a
 * limit people meet. */
export const BY_IDS_MAX = 100

/** How old an event may be and still become a live desktop alert, ten
 * minutes. No claim grants an event older than this
 * (model/notificationSessions.ts NOTIFY.live_window_ms reads it), and the
 * app's feed client (src/lib/notificationFeed.ts) starts its floor this far
 * before its first beat's server time and keeps it no further back than
 * this before the latest beat's, and than this and a minute more
 * (FLOOR_SLACK_MS) before the server time it estimates at the leader's
 * tick, which also holds under All enabled sessions, where a leader beats
 * every six hours. So inbox.feed reads the events a claim may still
 * grant, and at most the two minutes before them that the slack and the
 * read-back minute add. A bound on the app's own calls, not a limit people
 * meet. */
export const ALERT_WINDOW_MS = 600_000

/** The task groups one Inbox page holds (model/inboxPage.ts INBOX_PAGE.rows),
 * 50, which the app's list shows a page at a time. */
export const INBOX_PAGE_ROWS = 50

/** The most comments and changes the task window keeps loaded for the open
 * task (threadRows), held by src/lib/threadBudget.ts THREAD_KEEP, whose
 * docstring states the rule the browser benchmark's thread phase
 * (scripts/benchmark-browser.mjs --thread) checks it by. It is the rule's
 * floor. Design specification row 441 holds it and the rule. */
const THREAD_ROWS = 150

/** Days a read inbox message is kept when the person has not chosen. */
export const DEFAULT_MESSAGE_RETENTION_DAYS = 7

/** The shape of an organization address (LIMITS.slug): groups of lowercase
 * letters and digits joined by single hyphens, none leading or trailing. '~'
 * cannot be spelled, which /app/~/ routing depends on. */
export const SLUG_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** The refusal of a label create whose rights check could not finish in one
 * request (lib/access.ts canWriteOrgLabels answered null). The task label
 * picker shows it in place of Create new label when labels.picker answers
 * can_create null (src/panels/LabelPicker.tsx). */
export const LABEL_RIGHTS_UNCHECKED =
  'you belong to too many projects and teams for Qivo to check in one request whether you may create labels; an organization admin can create this label'

/** The refusal of a label toggle whose label is not one of the task's
 * organization. Another organization's label and an id no label holds, such
 * as a label deleted since the person's label picker read its batch, answer
 * alike, so a foreign id reveals nothing (tests/orgFence.test.ts). The app
 * toggles only labels of the task's organization, so it reads this refusal
 * as a label deleted since it was listed (src/store/planner.ts P.labelGone). */
export const LABEL_NOT_IN_TASK_ORG = 'label and task must belong to the same organization'

/** The refusal of a new seat whose chosen teams hold one that is gone or of
 * another organization (profiles.create). The Users page's add form clears
 * its chosen teams on it (src/store/planner.ts P.addUser). */
export const CHOSEN_TEAM_GONE = 'a team you chose no longer exists. Choose the teams again'

/** The refusal of a send again while the seat's newest invitation email is
 * still being sent. */
export const INVITE_SENDING = 'this invitation email is being sent; wait for it to finish'

/** The refusal of a send again for an invitation whose newest email went
 * out, or may have. */
export const INVITE_NOT_HELD =
  'only an invitation email that was held back or could not be sent can be sent again'

/** The refusal of a parent that is itself a subtask. A task has one level of
 * subtasks: a subtask has no subtasks of its own. */
export const PARENT_IS_SUBTASK =
  'the parent task is a subtask, and a subtask cannot have subtasks of its own'

/** The refusal of a parent for a task that has subtasks, which would make it
 * a subtask with subtasks. */
export const SUBTASK_WITH_SUBTASKS =
  'this task has subtasks, so it cannot become a subtask; a subtask cannot have subtasks of its own'

/** The currencies a billing plan can be priced in, in Polar's lowercase
 * ISO 4217 codes. The operator console offers exactly these. */
export const PLAN_CURRENCIES = [
  'usd',
  'eur',
  'gbp',
  'nok',
  'sek',
  'dkk',
  'cad',
  'aud',
  'chf',
  'nzd',
] as const

/** The refusal of a billing plan currency outside PLAN_CURRENCIES. */
export const PLAN_CURRENCY = `a billing plan must be priced in ${PLAN_CURRENCIES.slice(0, -1)
  .map((c) => c.toUpperCase())
  .join(', ')} or ${PLAN_CURRENCIES[PLAN_CURRENCIES.length - 1].toUpperCase()}. Choose one of them.`

/** Bytes in one MiB, for size checks written in MiB. */
export const MIB = 1024 * 1024

/** The largest attachment, description image or background image a private
 * demo stores (model/demoUploads.ts), within the demo's shared
 * DEMO_STORAGE_BYTES. The demo app checks it before it uploads a background
 * image or an attachment, and the server refuses a larger declared size
 * before any bytes are sent. */
export const DEMO_FILE_BYTES = 5 * MIB

/** The most one private demo stores in total, 5 MiB of its attachments,
 * description images, uploaded profile pictures, custom backgrounds and
 * the previews Qivo makes of them, counted as stored bytes plus pending
 * reservations (model/demoUploads.ts). It keeps the storage cost of the
 * free temporary demo small. It is one total for the demo, not a per-file
 * limit or an allowance per person, and regular organizations have no
 * total storage cap. It has no LIMITS entry, since only the demo meets
 * it and its refusal says how much is free. */
export const DEMO_STORAGE_BYTES = 5 * MIB

/** The largest request body the sign-in endpoints under /api/auth take
 * (http.ts readAuthBody), 64 KiB. The largest any of them needs is an OAuth
 * client registration, whose metadata may hold 8 KiB
 * (lib/oauthRegistration.ts); a sign-up or sign-in takes under 1 KiB. */
export const AUTH_BODY_MAX_BYTES = 64 * 1024

/** The most values (every object, array and scalar, at any depth) a sign-in
 * request's body or query may hold for Better Auth to check every one and
 * list every problem (lib/authValidation.ts). A sign-in, sign-up or OAuth
 * client registration holds under 100. Over this, the check stops at the
 * first problems. */
export const AUTH_FULL_CHECK_VALUES = 1_000

/** The longest message, in characters, a sign-in request's validation error
 * answers with (lib/authValidation.ts). */
export const AUTH_VALIDATION_MESSAGE_MAX = 2_048

/** The most labels a task holds, which LIMITS.labels and
 * LIMITS.taskLabelRefs both state. */
const TASK_LABELS_MAX = 20

export const PROFILE_PICTURE_EDGE = 256
export const PROFILE_PICTURE_KIB = 256

export const LIMITS = {
  title: text('Task title', 255, 'a task title'),
  description: text(
    'Task description',
    TEXT_MAX,
    'a task description',
    ALL,
    'Formatting counts too. Shorten it.',
  ),
  comment: text('Comment', TEXT_MAX, 'a comment', ALL, 'Formatting counts too. Shorten it.'),
  projectName: text('Project or sub-project name', NAME_MAX, 'a project name'),
  projectDescription: text('Project description', 500, 'a project description'),
  teamName: text('Team name', NAME_MAX, 'a team name'),
  milestoneName: text('Milestone name', NAME_MAX, 'a milestone name'),
  orgName: text('Organization name', NAME_MAX, 'an organization name', ['app', 'operator']),
  personName: text('Person name', NAME_MAX, 'a name', ['app', 'operator']),
  keyName: text('Agent key name', NAME_MAX, 'an agent key name', ['app']),
  tokenName: text('Personal token name', NAME_MAX, 'a personal token name', ['app']),
  labelName: text('Label name', 40, 'a label name'),
  deleteReason: text('Delete reason', 500, 'a delete reason', ['app']),
  archiveReason: text('Archive reason', 500, 'an archive reason'),
  search: text('Search text', 200, 'a search', ALL, 'Search for fewer words.'),
  email: text(
    'Email address',
    254,
    'an email address',
    ['app', 'operator'],
    'Use a shorter address.',
  ),
  slug: {
    label: 'Organization address',
    group: 'text',
    max: 40,
    unit: 'characters',
    refusal:
      'an organization address must be at most 40 characters of lowercase letters, digits and single hyphens between them. Choose another address.',
    on: ['app', 'operator'],
  },
  attachmentName: text(
    'Attachment file name',
    255,
    'a file name',
    ALL,
    'Rename the file and attach it again.',
    'files',
  ),
  mediaType: text(
    'Attachment media type',
    255,
    "a file's media type",
    MACHINE,
    'Send a media type such as application/pdf.',
    'files',
  ),
  // The background image library in the operator console. The background
  // curation API (lib/panoramaCuration.ts) takes the same credits.
  imageTitle: text('Background image title', 300, 'an image title', OPERATOR),
  imageCreator: text('Background image creator', 300, 'a creator name', OPERATOR),
  imageLocation: text('Background image location', 300, 'an image location', OPERATOR),
  imageRemoveNote: text('Background image removal reason', 500, 'a removal reason', OPERATOR),
  proposalDeclineNote: text(
    'Background proposal decline reason',
    2_000,
    'a decline reason',
    OPERATOR,
  ),
  curationKeyName: text('Background curation key name', NAME_MAX, 'an agent name', OPERATOR),
  // No console field meets these two. The background curation API checks
  // both, and an operator upload through panoramaUploads.addFile checks the
  // source URL, which the console does not send.
  curationReason: text('Background curation reason', 2_000, 'a reason', []),
  curationUrl: text('Background image source URL', 2_048, 'a source URL', [], 'Use a shorter URL.'),
  planName: text('Billing plan name', NAME_MAX, 'a plan name', OPERATOR),
  backgroundName: text(
    'Background image file name',
    255,
    'an image file name',
    ['app'],
    'Rename the file and upload it again.',
    'files',
  ),
  attachmentSize: {
    label: 'Attachment size',
    group: 'files',
    max: 20,
    unit: 'MiB per file',
    refusal: attachmentTooLarge(20),
    on: ALL,
  },
  avatarSize: {
    label: 'Profile picture size',
    group: 'files',
    max: 2,
    unit: 'MiB',
    refusal: 'a profile picture must be at most 2 MiB. Choose a smaller image.',
    on: ['app'],
  },
  agentPictureSize: {
    label: 'Personal agent picture via REST or MCP',
    group: 'files',
    max: PROFILE_PICTURE_KIB,
    unit: 'KiB before base64 encoding',
    refusal: 'a personal agent picture must be at most 256 KiB. Choose a smaller image.',
    on: MACHINE,
  },
  agentPictureEdge: {
    label: 'Personal agent picture dimensions via REST or MCP',
    group: 'files',
    max: PROFILE_PICTURE_EDGE,
    unit: 'pixels per side',
    refusal: 'a personal agent picture must be at most 256 pixels per side. Resize the image.',
    on: MACHINE,
  },
  backgroundSize: {
    label: 'Background image size',
    group: 'files',
    max: 8,
    unit: 'MiB',
    refusal: 'a background image must be at most 8 MiB. Choose a smaller image.',
    on: ['app', 'operator'],
  },
  textFile: {
    label: 'Text file from attach_text_file',
    group: 'files',
    max: 256,
    unit: 'KiB as UTF-8',
    refusal: `text must be at most 256 KiB (${grouped(256 * 1024)} bytes) as UTF-8. Split it into several files.`,
    on: ['mcp'],
  },
  // The upload tickets one person in an organization holds at once over the
  // app, REST and MCP together (model/attachments.ts openUploadTicket), so
  // pending upload work stays bounded apart from billing (design-spec §9.2). A
  // ticket counts from its start until an attach or confirm spends it or its
  // hour ends, whether or not bytes were sent. The app sends one file at a time
  // from each task window and each description editor, and the REST and MCP
  // docs ask for a few uploads at a time, so 20 leaves room for several windows
  // and an agent. Within an hour of a ticket's end files.ts reapUploadTickets
  // erases its file unless something names it, so one person holds at most
  // about 40 unattached files, 20 live and 20 waiting for that cleanup. Without
  // it the weekly sweep alone would let one person keep about 3,380 such files
  // at once at 20 MiB each. The private demo makes no tickets.
  uploadsInProgress: {
    label: 'Uploads in progress',
    group: 'files',
    max: 20,
    unit: 'uploads in progress per person in an organization',
    refusal:
      'you already have 20 uploads in progress, the most one person can have at once. Try again once one has finished. An upload that is never finished stops counting an hour after it started.',
    on: ALL,
  },
  // The organization export's archive (model/orgExports.ts
  // MAX_ARCHIVE_BYTES and DEMO_ARCHIVE_BYTES take their numbers from these
  // two). A job that would pass its cap fails with the sentence of
  // STOP_MESSAGES.too_large, which names no number, so these refusals serve
  // the guide's table and the archive's own docs.
  exportSize: {
    label: 'Organization export size',
    group: 'files',
    max: 95,
    unit: 'MiB as one download',
    refusal:
      'an organization export must be at most 95 MiB as one download. Qivo stops a larger export and deletes its files.',
    on: ['app'],
  },
  demoExportSize: {
    label: 'Organization export size on the public demo',
    group: 'files',
    max: 2,
    unit: 'MiB as one download',
    refusal:
      'an organization export on the public demo must be at most 2 MiB as one download. Qivo stops a larger export and deletes its files.',
    on: ['app'],
  },
  // How long a ready archive stays downloadable (model/orgExports.ts
  // ARCHIVE_TTL_MS takes its number from it). No server path answers this
  // refusal: a claim past it answers orgExport.ts NO_LONGER_AVAILABLE,
  // which names no number, so it serves the guide alone.
  exportHours: {
    label: 'Organization export availability',
    group: 'files',
    max: 4,
    unit: 'hours after it is ready',
    refusal:
      'an organization export stays available for 4 hours after it is ready, or until a newer export of the organization is ready. Prepare a new export after that.',
    on: ['app'],
  },
  subtasks: {
    label: 'Active subtasks per task',
    group: 'tasks',
    max: 100,
    unit: 'active subtasks',
    refusal:
      'the parent task already has 100 active subtasks, the most a task can have. Archive or remove one of them first.',
    on: ALL,
  },
  moveSubtree: {
    label: 'Subtasks a move to another sub-project carries',
    group: 'tasks',
    max: 200,
    unit: 'subtasks, archived ones included',
    refusal:
      'this task has more than 200 subtasks, archived ones included, and a move to another sub-project carries them all. Restore some archived subtasks and remove them from this task first.',
    on: ALL,
  },
  attachments: {
    label: 'Attachments per task',
    group: 'tasks',
    max: 100,
    unit: 'attachments, description images included',
    refusal:
      'this task already has 100 attachments, images in its description included, the most a task can have. Remove one first.',
    on: ALL,
  },
  links: {
    label: 'Links per task',
    group: 'tasks',
    max: 100,
    unit: 'links',
    refusal: linksFull('this task'),
    on: ALL,
  },
  labels: {
    label: 'Labels per task',
    group: 'tasks',
    max: TASK_LABELS_MAX,
    unit: 'labels',
    refusal: `this task already has ${TASK_LABELS_MAX} labels, the most a task can have. Remove one first.`,
    on: ALL,
  },
  // Every comment counts, archive reasons and comments posted before the cap
  // included, so a task that held more then keeps them but takes no new one
  // until it has fewer (model/commentLimits.ts).
  comments: {
    label: 'Comments per task',
    group: 'tasks',
    max: 1_000,
    unit: 'comments',
    refusal:
      'this task has reached 1,000 comments, the most a task can have. Ask a project lead to delete comments until it has fewer than 1,000, then post again.',
    on: ALL,
  },
  // Successful posts by one person or agent on one task, in any 60 seconds
  // of server time, archive reasons included. Deleting a comment gives no
  // post back (model/commentLimits.ts).
  commentRate: {
    label: 'Comments one person or agent posts on one task',
    group: 'tasks',
    max: 60,
    unit: 'comments in any 60 seconds',
    refusal: tooManyComments(60),
    on: ALL,
  },
  // A budget of the app's own, not a stored cap: the task window keeps at
  // most this many comments and changes of the open task loaded and reads
  // the others again when the person scrolls back to them
  // (src/lib/threadBudget.ts THREAD_KEEP). No server function reads it, and
  // REST and MCP pages are apart from it.
  threadRows: {
    label: 'Comments and changes the task window keeps loaded',
    group: 'tasks',
    max: THREAD_ROWS,
    unit: 'comments and changes of the open task',
    refusal: `the task window keeps about ${grouped(THREAD_ROWS)} comments and changes of a task loaded and lets go of those farthest from where you read. The page it loaded last and the rows on screen stay until it next lets rows go, so it can hold more for a while. Show earlier and Show newer load them again.`,
    on: ['app'],
  },
  followers: {
    label: 'Followers per task for following and adding followers',
    group: 'tasks',
    max: 100,
    unit: 'followers',
    refusal:
      'this task has 100 followers or more. Following it, and adding a follower, work only while it has fewer than 100.',
    on: ALL,
  },
  mentions: {
    label: 'People mentioned in one text',
    group: 'tasks',
    max: 100,
    unit: 'people',
    refusal: 'a text can mention at most 100 people. Remove some mentions and save again.',
    on: ALL,
  },
  personalAgents: {
    label: 'Active personal agents per person in an organization',
    group: 'tasks',
    max: 3,
    unit: 'agents',
    refusal:
      'you already have 3 personal agents in this organization. Retire one before adding another.',
    on: ['app'],
  },
  personalAgentKeys: {
    label: 'Active keys per personal agent',
    group: 'tasks',
    max: 50,
    unit: 'keys',
    refusal:
      'this personal agent already has 50 active keys. Revoke a key before creating another.',
    on: ['app'],
  },
  invitesPerHour: {
    label: 'Invitation emails per organization',
    group: 'tasks',
    max: 50,
    unit: 'emails per hour',
    refusal:
      'this organization sent 50 invitation emails in the last hour, the most it can send. Send this one again once the hour has passed.',
    on: ['app', 'operator'],
  },
  // One milestone a calendar week of the organization for each top-level
  // project, a milestone named on a sub-project included
  // (model/milestones.ts assertWeekFree). The check allows exactly one, as
  // it refuses when any other milestone holds the week, so `max` documents
  // the rule and a change of it needs a change of weekHolder.
  milestonesPerWeek: {
    label: 'Milestones per project week',
    group: 'tasks',
    max: 1,
    unit: 'milestone in each calendar week, for a project and its sub-projects together',
    refusal: milestoneWeekTaken(),
    on: ALL,
  },
  roadmapWeeks: {
    label: 'Weeks the Roadmap shows',
    group: 'numbers',
    max: 260,
    unit: 'weeks (5 years)',
    refusal: 'the Roadmap shows at most 260 weeks (5 years). Move the start or the end closer.',
    on: ['app'],
  },
  reassign: {
    label: 'Tasks one access removal reassigns',
    group: 'tasks',
    max: 120,
    unit: 'tasks',
    refusal:
      'a removal can reassign at most 120 tasks at once, fewer when the change is too large for one request. Keep the people as Viewers or reassign some of the tasks first.',
    on: ALL,
  },
  removalHolders: {
    label: 'Team members with open tasks checked for one access removal',
    group: 'tasks',
    max: 700,
    unit: 'people',
    refusal:
      'more than 700 active team members are assigned to or reviewing open tasks in the projects being checked. Members who keep access count too. To keep people as Viewers or reassign tasks during removal, first finish or reassign work so at most 700 members have open tasks. Ask a project lead with access for help if needed.',
    on: ALL,
  },
  teamDeleteRows: {
    label: 'Memberships, project shares and access entries one team deletion removes',
    group: 'tasks',
    max: 3_000,
    unit: 'memberships, project shares and access entries',
    refusal:
      'deleting a team can remove at most 3,000 of its memberships, project shares and access entries at once, and each project share has one or two access entries. Remove some of its members or project shares first.',
    on: ['app'],
  },
  // The delete hides the project and every sub-project in one transaction,
  // and its restore brings them back in one (model/deletedItems.ts).
  projectDeleteSubProjects: {
    label: 'Sub-projects one project deletion takes',
    group: 'tasks',
    max: 200,
    unit: 'sub-projects, archived ones included',
    refusal:
      'a project with more than 200 sub-projects, archived ones included, cannot be deleted at once. Delete some of its sub-projects first, then delete the project.',
    on: ['app'],
  },
  // An archive, restore, rename or key change updates the sub-projects it
  // archives or restores and the navigation rows of the people and teams
  // who reach the projects it changes, in one transaction, and the changes
  // of one REST or MCP update share it (model/projectNav.ts TreeBudget,
  // schema.ts project_reach).
  projectTreeChange: {
    label:
      'Sub-projects and access entries one project archive, restore, rename or key change updates',
    group: 'tasks',
    max: 2_000,
    unit: 'sub-projects and access entries',
    refusal:
      'archiving, restoring or renaming a project, or changing its key, can update at most 2,000 sub-projects and access entries at once. Each sub-project counts, and each person or team with access counts once for the project and once for each sub-project they have their own access to. Archive all of its sub-projects on their own first, or remove some access.',
    on: ALL,
  },
  // A removal clears the person as the lead of each project in the
  // transaction that ends their access (model/cascade.ts removeProfile).
  removalLeads: {
    label: 'Projects a removed person may lead',
    group: 'tasks',
    max: 1_000,
    unit: 'projects',
    refusal:
      'this person leads more than 1,000 projects and cannot be removed at once. Give some of those projects another lead first, or make the person Inactive to end their access now.',
    on: ['app', 'operator'],
  },
  // A page of the app's own, not a stored cap. REST and MCP page their inbox apart from it.
  inboxPage: {
    label: 'Task groups one Inbox page shows',
    group: 'tasks',
    max: INBOX_PAGE_ROWS,
    unit: 'task groups',
    refusal: `the Inbox shows up to ${grouped(INBOX_PAGE_ROWS)} tasks a page, newest or oldest first. Previous and Next move between pages. Filters and search apply across pages. On desktop, Snoozed has its own pages and ignores these settings.`,
    on: ['app'],
  },
  // the Board says it in place of its columns, with how to narrow the
  // selection after it (src/views/board/BoardNote.tsx)
  boardTasks: {
    label: 'Tasks one Board shows',
    group: 'tasks',
    max: BOARD_TASKS,
    unit: 'tasks, subtasks included, across the project or sub-project with its filters, or My view',
    refusal: `this selection exceeds the Board's ${grouped(BOARD_TASKS)}-task limit.`,
    on: ['app'],
  },
  // A view of more top-level projects than one milestone read names asks
  // nothing and says this (src/store/planner.ts P.watchMilestones), as Team
  // sync's opening does; milestones.ts refuses more ids with bad_request,
  // and a section read with `mine` whose projects the server finds refuses
  // more than this many with this sentence (milestone_too_many).
  milestoneProjects: {
    label: 'Projects whose milestones one view reads',
    group: 'tasks',
    max: MILESTONE_READ_PROJECTS,
    unit: 'top-level projects',
    refusal: `the app reads the milestones of at most ${grouped(MILESTONE_READ_PROJECTS)} projects at once. Choose fewer projects.`,
    on: ['app'],
  },
  teamSyncTasks: {
    label: 'Tasks one Team sync meeting holds',
    group: 'tasks',
    max: TEAM_SYNC_TASKS,
    unit: 'tasks, excluding work currently delegated to active personal agents. Each open task without subtasks, Backlog task in Needs an owner and task in Done since counts once.',
    refusal: `this selection exceeds Team sync's ${grouped(TEAM_SYNC_TASKS)}-task limit.`,
    on: ['app'],
  },
  roadmapTasks: {
    label: 'Tasks one Roadmap shows',
    group: 'tasks',
    max: ROADMAP_TASKS,
    unit: 'tasks, each task with subtasks and each subtask counted, across the project or sub-project with its filters and window, or My view',
    refusal: `this selection exceeds the Roadmap's ${grouped(ROADMAP_TASKS)}-task limit.`,
    on: ['app'],
  },
  restoreBatch: {
    label: 'Deleted items restored per call',
    group: 'tasks',
    max: 25,
    unit: 'items',
    refusal: 'at most 25 items can be restored at a time. Restore the rest in another call.',
    on: [],
  },
  purgeBatch: {
    label: 'Deleted items deleted for good per call',
    group: 'tasks',
    max: 25,
    unit: 'items',
    refusal: 'at most 25 items can be deleted for good at a time. Delete the rest in another call.',
    on: [],
  },
  billingSeats: {
    label: 'Active billable users with online billing',
    group: 'tasks',
    max: 1_000,
    unit: 'users',
    refusal: `online billing supports up to ${grouped(1_000)} active billable users. Email support@qivo.io to arrange billing for a larger organization.`,
    on: ['app', 'operator'],
  },
  invitePeople: {
    label: 'People per invitation from Qivo Admin',
    group: 'tasks',
    max: 50,
    unit: 'people',
    refusal: 'invite at most 50 people at a time. Send the rest in another invitation.',
    on: ['operator'],
  },
  plannableHours: whole(
    'Plannable hours per week',
    1,
    168,
    'hours',
    'plannable hours per week',
    ALL,
  ),
  remainingHours: {
    label: 'Remaining hours of a task',
    group: 'numbers',
    min: 0,
    max: 99_999.9,
    unit: 'hours',
    refusal: `remaining hours must be a number from 0 to ${grouped(99_999.9)}. Enter a number in that range.`,
    on: ALL,
  },
  reviewHours: {
    label: 'Review hours of a project',
    group: 'numbers',
    min: 0,
    max: 999,
    unit: 'hours',
    refusal: 'review hours must be a number from 0 to 999. Enter a number in that range.',
    on: ALL,
  },
  attachmentLimit: whole(
    'Organization attachment size setting',
    1,
    20,
    'MiB',
    'the attachment size limit',
    ['app'],
  ),
  messageRetention: whole('Read message retention', 1, 3_650, 'days', 'message retention', ['app']),
  snooze: {
    label: 'Snooze',
    group: 'numbers',
    max: 366,
    unit: 'days ahead',
    refusal: 'a snooze can be at most 366 days ahead. Pick an earlier time.',
    on: ALL,
  },
  listTasks: whole('Tasks per list page', 1, 200, 'tasks', 'limit', MACHINE, 'machine'),
  listInbox: whole('Inbox items per list page', 1, 200, 'items', 'limit', MACHINE, 'machine'),
  listComments: whole('Comments per list page', 1, 50, 'comments', 'limit', MACHINE, 'machine'),
  listWorkload: whole('People per workload page', 1, 200, 'people', 'limit', MACHINE, 'machine'),
  workloadWeeks: {
    label: 'Workload weeks',
    group: 'machine',
    min: 1,
    max: 52,
    unit: 'weeks',
    refusal: 'weeks must be a whole number from 1 to 52.',
    on: MACHINE,
  },
  listUsers: whole('Users per list page', 1, 200, 'users', 'limit', MACHINE, 'machine'),
  listLabels: whole('Labels per list page', 1, 200, 'labels', 'limit', MACHINE, 'machine'),
  listTeams: whole('Teams per list page', 1, 200, 'teams', 'limit', MACHINE, 'machine'),
  listTeamMembers: whole(
    'Team members per list page',
    1,
    200,
    'members',
    'limit',
    MACHINE,
    'machine',
  ),
  listSubtasks: whole('Subtasks per list page', 1, 200, 'subtasks', 'limit', MACHINE, 'machine'),
  listLinks: whole(
    'Linked tasks per list page',
    1,
    200,
    'linked tasks',
    'limit',
    MACHINE,
    'machine',
  ),
  listFollowers: whole('Followers per list page', 1, 200, 'followers', 'limit', MACHINE, 'machine'),
  listAttachments: whole(
    'Attachments per list page',
    1,
    200,
    'attachments',
    'limit',
    MACHINE,
    'machine',
  ),
  listProjects: whole('Projects per list page', 1, 200, 'projects', 'limit', MACHINE, 'machine'),
  listProjectUsers: whole(
    'Project users per list page',
    1,
    200,
    'users',
    'limit',
    MACHINE,
    'machine',
  ),
  listMilestones: whole(
    'Milestones per list page',
    1,
    200,
    'milestones',
    'limit',
    MACHINE,
    'machine',
  ),
  listUserGrants: whole(
    'User grants per list page',
    1,
    200,
    'user grants',
    'limit',
    MACHINE,
    'machine',
  ),
  listTeamGrants: whole(
    'Team grants per list page',
    1,
    200,
    'team grants',
    'limit',
    MACHINE,
    'machine',
  ),
  // A task holds at most LIMITS.labels.max labels, so neither list of a task
  // update needs more. The bound refuses a long list before its labels are
  // looked up, two index reads each (model/labels.ts labelChanges).
  taskLabelRefs: {
    label: 'Labels one task update adds or removes',
    group: 'machine',
    max: TASK_LABELS_MAX,
    unit: 'labels in each list',
    refusal: `add_labels and remove_labels must each name at most ${TASK_LABELS_MAX} labels, the most a task can have. Name fewer labels.`,
    on: MACHINE,
  },
  inboxTasks: {
    label: 'Tasks per inbox change',
    group: 'machine',
    max: 100,
    unit: 'tasks',
    refusal: 'tasks must name at most 100 tasks per call. Send the rest in another call.',
    on: MACHINE,
  },
  webhookTtl: {
    label: 'Webhook subscription lifetime',
    group: 'machine',
    min: 60_000,
    max: 7 * 24 * 60 * 60_000,
    unit: 'milliseconds',
    refusal: `ttlMs must be a whole number of milliseconds from ${grouped(60_000)} (1 minute) to ${grouped(7 * 24 * 60 * 60_000)} (7 days), or null for no expiry.`,
    on: MACHINE,
  },
  webhooksPerOrg: {
    label: 'Webhook subscriptions per organization',
    group: 'machine',
    max: 100,
    unit: 'subscriptions',
    refusal: webhookQuota(),
    on: MACHINE,
  },
  webhooksPerKey: {
    label: 'Webhook subscriptions per agent key, token or OAuth connection',
    group: 'machine',
    max: 20,
    unit: 'subscriptions',
    refusal: webhookQuota(),
    on: MACHINE,
  },
  webhookUrl: text(
    'Webhook callback URL',
    2_048,
    'a callback URL',
    MACHINE,
    'Use a shorter URL.',
    'machine',
  ),
  eventParams: text(
    'Event subscription request',
    16_384,
    'an event subscription request',
    MACHINE,
    'Send fewer or shorter parameters.',
    'machine',
  ),
  requestBody: {
    label: 'Request body',
    group: 'machine',
    max: 1,
    unit: 'MiB',
    refusal: 'a request body must be at most 1 MiB. Send less in one request.',
    on: MACHINE,
  },
  requestRate: {
    label: 'Requests per person (including personal agents) or organization agent',
    group: 'machine',
    max: 300,
    unit: 'requests per minute',
    refusal: tooManyRequests(60),
    on: MACHINE,
  },
} as const satisfies Record<string, Limit>

/** The refusal of a file over the organization's per-file limit of `capMb`
 * MiB, which an admin chooses from 1 to 20. */
export function attachmentTooLarge(capMb: number): string {
  return `a file must be at most ${capMb} MiB, this organization's attachment limit. Attach a smaller file.`
}

/** The refusal of a milestone in a week its top-level project already holds
 * another milestone in (LIMITS.milestonesPerWeek): `week` names that week
 * and `name` the milestone there, and `next` is the step that gets past it. */
export function milestoneWeekTaken(
  week = 'that week',
  name?: string,
  next = 'Pick another week, or move that milestone first.',
): string {
  const held = name === undefined ? 'a milestone' : `the milestone “${name}”`
  return `this project already has ${held} in ${week}, and a project can have at most 1 milestone a week. ${next}`
}

/** The reasons of the two refusals of a change of an organization's first
 * day of the week (model/milestones.ts assertWeekStartFits): the change
 * would put two milestones of one project in one week, or Qivo could not
 * check every milestone in one transaction. Both are `rule` refusals, and
 * the app shows them beside the setting. */
export const WEEK_START_REFUSALS = {
  conflicts: 'week_start_conflicts',
  unchecked: 'week_start_unchecked',
} as const

/** The refusal of a link to task `key`, either end of the link, once it has
 * LIMITS.links.max links. */
export function linksFull(key: string): string {
  return `${key} already has 100 links, the most a task can have. Remove one of its links first.`
}

/** The refusal of a webhook subscription past either quota. Unexpired
 * subscriptions count, disabled ones included. */
function webhookQuota(): string {
  return 'an organization can have at most 100 unexpired webhook subscriptions, and one agent key, token or OAuth connection at most 20. Delete an unused subscription first.'
}

/** The refusal of a request past the per-minute rate, `seconds` before the
 * minute's window ends (model/billingUsage.ts machineRetryAfter). */
export function tooManyRequests(seconds: number): string {
  const wait = seconds === 1 ? '1 second' : `${seconds} seconds`
  return `too many requests, at most 300 a minute for one person or agent. Try again in ${wait}.`
}

/** The refusal reason of a comment past LIMITS.commentRate
 * (convex/model/commentLimits.ts). Its `retry_after` is the wait in
 * seconds; REST answers it 429 with Retry-After. */
export const COMMENT_RATE = 'comment_rate'

/** The refusal reason of a comment, or an archive with a reason, on a task
 * whose comments are still being counted (convex/model/commentLimits.ts).
 * Its `task_id` names the task, whose count the caller then asks to start:
 * REST and MCP through machine/registry.ts, the app through
 * comments.countThread. REST answers it 503 with Retry-After. */
export const COMMENTS_COUNTING = 'comments_counting'

/** The refusal of a comment past LIMITS.commentRate, `seconds` before the
 * oldest of the author's last 60 posts on the task stops counting. */
export function tooManyComments(seconds: number): string {
  const wait = seconds === 1 ? '1 second' : `${seconds} seconds`
  return `too many comments on this task, at most 60 in any 60 seconds from one person or agent. Try again in ${wait}.`
}

/** The refusal of a request when every person and agent together pass
 * Qivo's request rate for the whole deployment, `seconds` before the
 * minute's window ends. Unlike tooManyRequests, it does not blame the
 * caller's own rate. */
export function serviceBusy(seconds: number): string {
  const wait = seconds === 1 ? '1 second' : `${seconds} seconds`
  return `Qivo is receiving too many requests right now. Try again in ${wait}.`
}

/** A person name as Qivo stores and counts it against LIMITS.personName:
 * each run of whitespace one space, then trimmed. The server and the app's
 * name fields both use it, so they accept the same names. */
export const cleanName = (raw: string): string => raw.replace(/\s+/g, ' ').trim()

/** Markdown text, a task description or a comment, as Qivo stores and
 * counts it: blank lines at the start and every space and line break at the
 * end removed. Spaces that start the first line stay, because they are part
 * of it: " # Heading" is a paragraph that reads "# Heading", and trimming
 * them would make it a heading. */
export const trimMarkdown = (text: string): string =>
  text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()

/** Whether `value`, already trimmed, is over a text limit. */
export const overText = (limit: Limit, value: string): boolean => value.length > limit.max

/** The first `max` UTF-16 code units of `text`, one fewer when the last of
 * them would split a surrogate pair, so an emoji is kept whole or left out.
 * For display text and names Qivo writes itself and for input a refusal
 * shows, never to shorten a person's input, which is refused instead. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/** Whether `n` is outside a whole-number range. */
export const outsideWhole = (limit: Limit, n: number): boolean =>
  !Number.isInteger(n) || n < (limit.min ?? 0) || n > limit.max
