/* Prototype-compatible planner facade over Convex. Task handles remain unique
   across organizations; display keys are org-scoped QN numbers. Relationships,
   project access and week-indexed schedules are derived from the raw rows.

   The workspace arrives in live parts (store/liveParts.ts), and every
   complete transition of them is staged in the base
   (store/workspaceBase.ts), which keeps each unchanged row's object, and
   sets hasSnapshot. A later answer with no seat left keeps the last rows. Every write paints its own
   optimistic layer (store/layers.ts) over the server's rows, copying only
   the rows it reaches (store/rowMap.ts), and a refusal takes away only that
   layer (see the write path below). The workspace holds no task: every
   task the app shows is a model of a view's or a window's answer
   (store/viewRows.ts, the task window's reads).
   The open task's thread rides along with the parts; Team sync has its own
   subscriptions and update channel.
   Preferences load at startup and save through their own debounced lifecycle.
   Uploads remain awaited; signed file URLs are minted with one-shot queries. */

import {
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
} from 'convex/server'
import { ConvexError, type Value } from 'convex/values'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { ORG_DELETING, type OrgCreate } from '../../convex/lib/billingAccess'
import type { BoardAnswer } from '../../convex/lib/board'
import { address, asciiEmail, cleanEmail } from '../../convex/lib/email'
import { descriptionForm, FIELD_CHANGED, printOf, trimmedForm } from '../../convex/lib/fieldPrints'
import type { FieldChange, Refusal } from '../../convex/lib/functions'
import { imageRefs } from '../../convex/lib/imageRefs'
import {
  CHOSEN_TEAM_GONE,
  COMMENTS_COUNTING,
  DEMO_FILE_BYTES,
  LABEL_NOT_IN_TASK_ORG,
  LIMITS,
  LIST_BATCH,
  type Limit,
  MIB,
  MILESTONE_READ_PROJECTS,
  outsideWhole,
  overText,
  SLUG_SHAPE,
  trimMarkdown,
  WEEK_START_REFUSALS,
} from '../../convex/lib/limits'
import { tooManyMentions } from '../../convex/lib/mentions'
import { roundTenths } from '../../convex/lib/numbers'
import type { NeedsAnswer } from '../../convex/lib/overviewNeeds'
import type { WorkAnswer } from '../../convex/lib/overviewWork'
import {
  canCreateProjects,
  isProjectCreators,
  projectRightAfterUpdate,
} from '../../convex/lib/projectCreators'
import { creatorGrant } from '../../convex/lib/projectGrants'
import { reviewerOwns, reviewStamp, taskOwnerId } from '../../convex/lib/review'
import type { DependencyAnswer, DependencyRow, RoadmapAnswer } from '../../convex/lib/roadmap'
import type { SignInMethod } from '../../convex/lib/signInPolicy'
import { firstSittingDay, SYNC_OWNERS_MAX } from '../../convex/lib/teamSync'
import type { AgendaAnswer } from '../../convex/lib/teamSyncAgenda'
import { WORK_GROUPS, type WorkGroup } from '../../convex/lib/workGroups'
import type { NavByIdRow, NavByIds } from '../../convex/model/projectNavReads'
import type { PersonRow } from '../../convex/model/projectSettings'
import { currentLocale, messages, type TextKey } from '../i18n/text'
import { agentPortraitUrl } from '../lib/agentPortraits'
import {
  AUTH_STORAGE_PREFIX,
  armConvexAuth,
  authClient,
  signOut as authSignOut,
  onSignedIn,
} from '../lib/auth'
import { NO_QUERY } from '../lib/authSession'
import { avatarCacheScope, createAvatarImageCache } from '../lib/avatarImageCache'
import { createAvatarSources } from '../lib/avatarSources'
import { browserBackendUrl, configuredConvexDeploymentUrl } from '../lib/backendUrl'
import { LANE_POOL, type LaneStop, roundsOf, runLanes } from '../lib/batchRunner'
import { readOnlyRefusal } from '../lib/billingDisplay'
import { convex, live } from '../lib/convex'
import {
  clampBarDrag,
  DATE_FORMATS,
  DEFAULT_WEEK_START,
  DEFAULT_WIN,
  endpointWeek,
  fmtDate,
  fmtFull,
  fmtFullWith,
  fmtISO,
  fmtRange,
  isoFromDate,
  isoToDate,
  isoToWeek,
  MONTHS,
  nearestWeek,
  resolveWin,
  sameWin,
  sanitizeWin,
  setDateFormat,
  setWeekConfig,
  shiftWin,
  TIMELINE_START,
  TODAY_ISO,
  TODAY_POS,
  TODAY_WEEK,
  WEEK_ONE_RULES,
  WEEKDAYS,
  weekLabel,
  weekNumberOf,
  weekNumLabel,
  weekStartOf,
  weekToDate,
  weekToISO,
  winLabel,
} from '../lib/dates'
import {
  DELAY_COLORS,
  DELAY_LABELS,
  DELAY_NEUTRAL,
  DELAY_UNKNOWN,
  type DelayInfo,
} from '../lib/delay'
import {
  blockedText,
  DEFERRED_MOST,
  type DeletedAction,
  type DeletedItemsOutcome,
  type DeletedLane,
  type DeletedLaneTally,
  type DeletedRow,
  type DeletedStop,
  type DeletedTarget,
  deletedBusy,
  endNotice,
  faultText,
  itemsNounFor,
  type PurgeRefusal,
  pauseText,
  planOf,
  type RestoreRefusal,
  refusalText,
  stopText,
  targetName,
} from '../lib/deletedItems'
import { sampleAvatarUrl } from '../lib/demoAvatars'
import { attachmentTooLarge, DEMO_MODE, notifyDemoEnded } from '../lib/demoMode'
import { DemoSessionEnded } from '../lib/demoSession'
import { sentence as asSentence, cleanName, limitSentence } from '../lib/fieldLimits'
import { frameBatch } from '../lib/frameBatch'
import { AVATAR_TYPES, avatarImage, compressImage } from '../lib/images'
import { nameInitials } from '../lib/initials'
import { createInlineImages } from '../lib/inlineImages'
import { INPUTS } from '../lib/inputIdle'
import { groupSpan, isIssueDone, isIssueGroup } from '../lib/issueGroups'
import { avatarColorFor, labelColorFor } from '../lib/labelColors'
import { hasUnsaved, holdUnsaved, leaveDeliberately, onlyExportUnsaved } from '../lib/leaveGuard'
import type { WatchSharing } from '../lib/liveQueries'
import { type LiveResult, watchLive } from '../lib/liveView'
import { loadFailureText } from '../lib/loadFailure'
import { watchLocalDay } from '../lib/localDay'
import { createMintQueue, type MintOutcome } from '../lib/mintQueue'
import { nameList } from '../lib/nameList'
import { pauseRefusalText, pauseSentence, RETRY_ACTION } from '../lib/noticeText'
import {
  createNotificationFeed,
  type FeedNews,
  type NotificationFeed,
} from '../lib/notificationFeed'
import {
  type Delivery,
  leaderName,
  type NotificationLeader,
  startNotificationLeader,
} from '../lib/notificationLeader'
import { canNotify, desktopNotify, notificationsSupported, watchCapability } from '../lib/notify'
import { reloadPage } from '../lib/pageHistory'
import { taskSearchText } from '../lib/search'
import { type OfflineWindow, type SavePause, syncStatus } from '../lib/syncStatus'
import { attachmentBlock, labelBlock, linkBlock } from '../lib/taskCaps'
import { isTaskRef, type RefParts, refParts, taskRef } from '../lib/taskReference'
import { byCreation, byNumber, linkViews, type SectionState } from '../lib/taskSections'
import { type SyncPerson, type SyncVerdict, syncMeetingOf, weekHoursOf } from '../lib/teamSync'
import {
  type HeldKind,
  joinNewer,
  newerAnchor,
  type ReleaseMove,
  releaseThread,
  THREAD_KEEP,
} from '../lib/threadBudget'
import type { Toast, ToastTone } from '../lib/toasts'
import { type UnconfirmedChange, unconfirmedNote, unconfirmedText } from '../lib/unconfirmedNote'
import { beginUpdateBlock } from '../lib/updateSafety'
import { watchVisibility } from '../lib/viewVisibility'
import { committedByWeek, DEFAULT_PLANNABLE_HOURS, plannableHoursOf } from '../lib/workload'
import { createEntityLookup } from './entityLookup'
import {
  type Refusal as FieldRefusal,
  noticeText,
  refusalLine,
  refusalWriter,
  type Writer,
} from './fieldNotice'
import { createLayers, type Layer, type Over, type Paint, paints, type View } from './layers'
import {
  type AddressedTask,
  createLiveParts,
  type LiveParts,
  type PartsReport,
  SIDE_NAMES,
  type SideName,
  type SideNews,
  VIEW_SIDES,
} from './liveParts'
import {
  createMilestoneRows,
  type MilestoneAsk,
  type MilestonePosition,
  type MilestoneProject,
  type MilestoneRow,
  type MilestonesShown,
  type MilestoneTake,
} from './milestoneRows'
import {
  baseOfKey,
  createOverviewReads,
  type NeedsAsk,
  type OverviewPage,
  type OverviewQuery,
  type OverviewView,
} from './overviewLists'
import { createOwnerLoadCache, type OwnerLoad, type OwnerNeed } from './ownerLoadCache'
import { createPreferences } from './preferences'
import { createProfileCache, type NamedPerson } from './profileCache'
import { type CachedState, createProjectCache, type ProjectSeed } from './projectCache'
import { createWorkspaceRows, RowMap, rowCopies } from './rowMap'
import { keep, keepItems, sameData } from './stable'
import {
  answerFamily,
  creatingAnswer,
  shapeShortTask,
  shapeTaskDetail,
  type TaskDetailVM,
} from './taskDetail'

export type { UIPrefs } from './preferences'

import type {
  RelationCandidate,
  RelationCandidates,
  RelationKind,
} from '../../convex/lib/relationPicker'
import type { ViewRow } from '../../convex/lib/viewReads'
import type { Seatless, Workspace } from '../../convex/lib/workspaceJoin'
import {
  BULK_SEATS,
  type BulkAction,
  type BulkStop,
  bulkBusy,
  bulkDoneText,
  bulkName,
  bulkStopText,
  bulkUncheckedText,
  type InboxBulk,
} from './inboxBulk'
import type { Row } from './rows'
import { createPlannerUpdates, type StoreVersion } from './updates'
import {
  delayIssueOfRow,
  delayIssueOfTask,
  issueNeedsLoad,
  judgeDelay,
  knownOrDefault,
  needsLoad,
  type OwnerItem,
  type OwnerItemsCtx,
  ownerItemsOf,
  type ViewDelayCtx,
  viewDelay,
  viewLoadOf,
} from './viewDelay'
import {
  type ActivityVM,
  type ArchivedIssueVM,
  type ArchivedListRowVM,
  type AttachmentVM,
  type CommentVM,
  duplicateNameTags,
  type InboxMark,
  type IssueSubscribers,
  type IssueVM,
  inboxMarkKey,
  type MilestoneVM,
  type OrgRefVM,
  type OrgVM,
  type PersonOk,
  type PersonShown,
  type PersonView,
  type ProjectFacts,
  personOfFace,
  personOfName,
  personOfUser,
  shapeActivity,
  shapeArchivedListRow,
  shapeAttachment,
  shapeCachedProject,
  shapeComment,
  shapeMilestone,
  shapeOrg,
  shapeOrgRef,
  shapeSeededProject,
  shapeTeam,
  shapeUser,
  type TeamVM,
  type UserVM,
} from './viewModels'
import { createViewRows, SYNC_SLOT, type ViewSlot } from './viewRows'
import { createWorkspaceBase, deepFreeze } from './workspaceBase'

export type { NamedPerson } from './profileCache'
export type { TaskDetailVM } from './taskDetail'
export type {
  ActivityVM,
  ArchivedListRowVM,
  CommentVM,
  IssueSubscribers,
  IssueVM,
  MilestoneVM,
  OrgVM,
  PersonOk,
  PersonShown,
  PersonView,
  ProjectFacts,
  UserVM,
} from './viewModels'
export { personShownOf } from './viewModels'

const tr = messages('planner')
const dateWords = messages('dates')
const projectWords = messages('projectSettings')

/* Personal theme and Canvas background, exactly as appearance:get returns them. */
export type AppearancePreferences = FunctionReturnType<typeof api.appearance.get>
/** What archiving or deleting a project takes along, as P.projectRemovalSummary answers. */
export type ProjectRemovalSummary = FunctionReturnType<typeof api.projects.removalSummary>

/* The workspace as the parts join into it (convex/lib/workspaceJoin.ts),
   derived from the server functions so the cache can never drift from what
   they emit. Optional columns arrive ABSENT (undefined), never null; every
   == null / truthiness test below covers both, and no row field is compared
   with === null. */
type Snapshot = Workspace

/* --- raw row cache --------------------------------------------------------
   Multi-org since 0081: a login holds ONE home profile plus a `guest` profile
   in every foreign organization that invited it to a project. The snapshot
   hands back the rows of every org the login has an active seat in, so the
   caches below are BLENDED — `orgOf(...)` answers which organization a row
   belongs to, and the handful of places that need "my identity" ask for it
   per org (profileIn). There is no active-org state and no switcher: the
   home org drives display settings, and foreign projects simply appear
   alongside the home ones. */
/* The server's rows of the last delivery painted, each unchanged row kept
   as one frozen object (store/workspaceBase.ts), and the rows on screen:
   those with every live layer painted over them (store/rowMap.ts). */
const base = createWorkspaceBase()
const workspaceRows = createWorkspaceRows(base)
const rows = {
  orgs: workspaceRows.orgs,
  // billing rides the org row, admin-redacted server-side; this is the home
  // org's object (the organization_billing table's successor)
  get billing(): Row<'organizations'>['billing'] | null {
    return (HOME_ORG ? workspaceRows.orgs.peek(HOME_ORG)?.billing : undefined) || null
  },
  teams: workspaceRows.teams,
  profiles: workspaceRows.profiles,
  get teamMembers() {
    return workspaceRows.list('teamMembers')
  },
  set teamMembers(value) {
    workspaceRows.setList('teamMembers', value)
  },
  // comments for ONE issue — the open modal's (watchComments); other issues'
  // comments are never fetched, so this is not org-wide state
  comments: new Map<string, Row<'comments'>>(),
  // the watched issue's history while a window shows All (P.showHistory),
  // from its own side query (threadHistory)
  threadEvents: [] as Row<'activity_events'>[],
}

/* The home organization whose latest-comment facts the Team sync page
   watches (P.watchTeamSync), or null, and the people it asks about (joined
   in the order asked), or '' for none. */
let watchedSyncOrg: string | null = null
let watchedSyncOwners = ''
/* Whether the page asked to pause the watch while it or the tab is hidden:
   no part subscribes, and the marks stay as they were. */
let syncPaused = false
let syncWatchEpoch = 0
/* One latest-comment subscription for some of the watched people, and its
   last answer (null until it arrives). */
type SyncPart = {
  owners: string[]
  unsub: () => void
  rows: { issue_id: string; at: string | null }[] | null
  complete: boolean
}
let syncParts: SyncPart[] = []
/* The marks known before the watched people last changed, shown until every
   part has answered, so stepping through the walk does not blank them. */
let syncFallback = new Map<string, number | null>()
const stopSyncParts = () => {
  for (const part of syncParts) part.unsub()
  syncParts = []
}

/* The issue whose comments are subscribed (uuid), or null. Set by the issue
   modal via watchComments, which owns the thread's side query of the live
   parts (store/liveParts.ts). */
let watchedComments: string | null = null
/* The organization of the watched task as its window named it, or null.
   The task takes its thread, history and task answer through it
   (watchedOrgOf), also after a re-init of the parts. */
let watchedOrg: string | null = null
/* The task and organization of the thread the parts watch, or null. */
let threadWatched: { task: string; org: string } | null = null
let timelineStart = TIMELINE_START

/** The unread summary across the login's seats, as convex/inbox.ts
    summary answers it. */
type InboxSummaryAnswer = FunctionReturnType<typeof api.inbox.summary>
/** The open task's inbox item, as convex/inbox.ts item answers it. */
type InboxItemAnswer = FunctionReturnType<typeof api.inbox.item>
/** An inbox item's fields, from an answer that holds one. */
type InboxItemFields = NonNullable<Extract<InboxItemAnswer, { state: 'ok' }>['item']>

/** The unread summary as the store holds it (P.inboxSummary), `loading`
    until its first answer and while it runs again, `failed` after a
    failure, which drops the answer, else `ok` with the answer and whether
    it is current, the running registry's latest on the socket's newest
    connection. A held answer that is not current stays shown. */
type InboxSummaryVM =
  | { state: 'loading' | 'failed'; answer: null; current: false }
  | { state: 'ok'; answer: InboxSummaryAnswer; current: boolean }

/** The open task's inbox item as the store holds it (P.inboxItem), for the
    task and organization whose thread the store watches: `loading` until
    its first answer and while it runs again, `building` while the seat's
    items are not complete, `failed` after a failure or a refusal, which
    the store runs once more a visit by itself (itemNews), else `ok` with
    the item, null for no item. `current` as for the summary
    (InboxSummaryVM). The item pauses with the task window's other reads
    while the page is hidden (watchWindowVisibility), so it is not current
    then, and the read on open sends nothing until the first answer after
    the page shows. */
type InboxItemVM = {
  task: string
  org: string
  state: 'loading' | 'ok' | 'building' | 'failed'
  item: InboxItemFields | null
  current: boolean
}

/* Whether the latest answer of the unread summary (P.inboxSummary) and of
   the open task's inbox item (P.inboxItem) came from the running registry,
   and the connection each arrived on. A failure and a re-init of the parts
   (stopParts) clear the flag, and a reconnect moves latestConnection past
   the connection (staleInboxReads), as detailFresh does for the task
   side. */
let summaryFresh = false
let summaryConnection = 0
let itemFresh = false
let itemConnection = 0
/* Whether the store ran the open task's failed inbox item once more this
   visit (itemNews), which it does once. Forgotten when the thread changes
   or stops. */
let itemRerun = false
/* A hold on the open task's read on open that holds nothing, which each
   visit starts with (itemHold). */
const freeHold = () => ({
  waiting: new Set<number>(),
  accepted: 0,
  readThrough: 0,
  keptBack: false,
})
/* This client's hold on the open task's read on open this visit
   (P.readOnOpen), from its Mark as unread or a snooze or its end on the
   task (holdUnreadOfItem), its unread choices, each by the number holdWrites
   gave it as it went out. `waiting` holds the numbers of those whose
   write still waits, `accepted` the newest the server accepted, and
   `readThrough` the newest that went out before a row's Mark as read the
   server accepted (P.readItem), which supersedes every unread choice up
   to it, accepted, waiting or failed. A later choice that waits or was
   accepted holds (heldBack), and while one does, no read on open goes
   out. A write the server refused or that failed only stops waiting, so
   the hold is as it would be without that write. `keptBack` says whether
   the hold turned away a read on open the window asked for, which runs
   again once nothing holds. Each visit gets a new hold, so a write of an
   earlier visit changes nothing. Forgotten when the thread changes or
   stops. */
let itemHold = freeHold()
/* The number of the newest write that took a hold on the watched task's
   read on open (holdWatched), in the order they went out, so a row's
   accepted Mark as read supersedes exactly the unread choices that went
   out before it (P.readItem). */
let holdWrites = 0

/* Whether hold `hold` holds off the read on open, as an unread choice
   that went out after the last accepted row read does while it waits and
   once the server accepted it. */
function heldBack(hold: ReturnType<typeof freeHold>): boolean {
  if (hold.accepted > hold.readThrough) return true
  for (const n of hold.waiting) if (n > hold.readThrough) return true
  return false
}

/* Only the latest choice paints a pending change. A read can still prune
   messages after Mark as unread replaces it, so cached lists also need
   every confirmation in order (P.inboxConfirmed). */
const inboxMarks = new Map<string, InboxMark>()

/* How many answers of the open task's inbox item arrived, so the read on
   open can tell an answer that came after its read went out
   (P.readOnOpen). */
let itemAnswers = 0
/* The window's last read on open (P.readOnOpen), with its task,
   organization and `through`, how many item answers had arrived when it
   went out, whether the server confirmed it (never after a refusal), and
   whether it was the one more read the rule allows at the same `through`.
   Forgotten when the thread changes or stops. */
let itemRead: {
  task: string
  org: string
  through: number
  sent: number
  confirmed: boolean
  again: boolean
} | null = null
let commentsWatchEpoch = 0
/* The last thread the comments subscription delivered, the anchor the
   thread's rows are built from (buildThreadRows), as the base
   (store/workspaceBase.ts) is for the rest. null = nothing delivered yet for the watched issue. It is the
   thread's live window, its newest comments, oldest first in thread order. */
let commentsSnap: Row<'comments'>[] | null = null
/* The windows that show the watched task's history under All
   (P.showHistory). The history has its own side query, which runs only
   while one of them does, so a task open under Comments reads no history. */
const historyOwners = new Set<object>()
/* The task and organization of the history the parts watch, or null. */
let historyWatched: { task: string; org: string } | null = null
/* Moves on whenever the history starts over (resetHistory, restartHistory),
   so an earlier page asked for before that is dropped when it answers. */
let historyEpoch = 0
/* The last page the history's subscription delivered (threadHistory), its
   newest rows, oldest first in insertion order, the task window's changes
   under All. null until the first delivery since the history started over
   (resetHistory), which it does when the last window leaves All and when
   another task opens. A re-init of the parts (stopParts) keeps it until the
   new subscription delivers. */
let historySnap: Row<'activity_events'>[] | null = null
/* The watched task's history older than that page, oldest first: the run
   above the gap while one is open (historyGap), else every loaded row older
   than the page. They are earlier pages (P.loadEarlierHistory), pages Show
   newer activity read back, and rows that left the page as newer ones
   arrived while no gap was open. Server truth like historySnap, but not
   live: only the live page runs again when what the person may see
   changes. A row loaded earlier that the person stops receiving, after a
   grant ends or a task it names moves or goes, stays on screen until the
   history loads again (Comments and back to All, or the task opened again)
   or the store lets it go past its budget (keepThread). Those rows came
   while the person could see them, so nothing new shows. The store does
   not re-read the loaded pages, since no change it hears of covers every
   input of the server's rule (lib/activityVisibility.ts
   memberSeesActivity): a task a row names can move or go where the person
   never sees it. A live page
   that does not begin with a loaded row, as after more changes between two
   deliveries than a page holds, starts the history over from that page
   (receiveHistory), and Show earlier activity loads the rest again: joining
   the rows loaded before across that gap would need the server's word on
   every interval it joins. */
let olderEvents: Row<'activity_events'>[] = []
/* Whether the watched task's first history row is loaded, so nothing is
   earlier, and how the last load of an earlier page of history went. */
let historyStart = false
let historyLoad: 'idle' | 'loading' | 'failed' = 'idle'
/* The row the next earlier page of history is read before: the `next` of
   the last page loaded, or of the live page the history started from (null
   when the history start is loaded). A page can skip rows the person does
   not receive, so this can be a row the thread does not show. */
let historyNext: string | null = null
/* The watched thread's comments older than the live window, oldest first in
   thread order: the run above the gap while one is open (commentsGap), else
   every loaded comment older than the live window. They are earlier pages
   (P.loadEarlierComments), pages Show newer comments read back, and
   comments that left the window as newer ones arrived while no gap was
   open. Server truth like commentsSnap, but not live. The store patches it
   for the person's own edits and deletes; other people's changes to these
   comments show when they load again. With the history, the newer run and
   the live window, each release brings what is held back to about
   THREAD_KEEP.rows rows, and a loaded comment stays until a release lets
   it go (keepThread) or the task opens again. */
let olderComments: Row<'comments'>[] = []
/* The person's comment edits and deletes in the watched thread that the
   server accepted (null for a delete), until a live window holds the
   comment. A comment that slides out of the window moves into olderComments
   from the window delivered before, which can predate the edit, so the edit
   applies again there (receiveThread). */
const acceptedCommentChanges = new Map<string, Partial<Row<'comments'>> | null>()
/* Whether the watched thread's first comment is loaded, so nothing is
   earlier, and how the last load of an earlier page went. */
let threadStart = false
let earlierLoad: 'idle' | 'loading' | 'failed' = 'idle'
/* The released span of the watched thread's comments (lib/threadBudget.ts):
   the ids the store let go between the run above it (olderComments) and the
   run below it (newerComments), oldest first in thread order, or null with
   no gap. The runs are arrays of their own, so a delete or a dropped
   comment before the gap cannot shift where it is. Show newer comments
   reads the span back (P.loadNewerComments), anchored at these ids, which
   the server answered for this task. The gap can hold no id once every one
   of them proved deleted; it closes only when a page proves the runs meet.
   With no gap, newerComments is empty. */
let commentsGap: string[] | null = null
/* The comments kept below the gap and above the live window, oldest first
   in thread order: comments that slid out of the live window while a gap
   was open, and the rows below a gap that a release left. Server truth
   like olderComments, patched the same way. */
let newerComments: Row<'comments'>[] = []
/* How the last Show newer comments read went, and the number of the read
   that counts, which a later read and a changed gap move on, so an answer
   that comes after them is dropped. */
let newerLoad: 'idle' | 'loading' | 'failed' = 'idle'
let newerAsk = 0
/* The same for the history: the released change ids between olderEvents
   and newerEvents, the changes kept below that gap, and the last Show newer
   activity read. */
let historyGap: string[] | null = null
let newerEvents: Row<'activity_events'>[] = []
let historyNewerLoad: 'idle' | 'loading' | 'failed' = 'idle'
let historyNewerAsk = 0
/* The comment each window has open in its editor (P.holdComment), by the
   window's own object. A release passes over such a comment rather than
   unmount its editor with the draft: it leaves its run, and the store holds
   its row in pinnedComments, which the window shows at its time, until a
   page or the live window holds it again or no editor holds it. */
const commentHolds = new Map<object, string>()
const pinnedComments = new Map<string, Row<'comments'>>()
/* The comments and changes a release passed over at an instant that only
   the other kind's live rows hold (lib/threadBudget.ts KindAfter apart),
   by id, oldest first. Their ids went into the gap, or above the oldest
   kept row, like every row a release takes, so a page reads them back,
   but the store keeps their rows, counted in the budget, so no instant is
   split. They sit among rows the store let go, so the window shows none
   of them (P.threadApart). Each goes once a run or the live rows hold it
   again or no held row of the other kind shares its instant (syncApart),
   and they go with their runs when the thread or the history starts
   over. */
const apartComments = new Map<string, Row<'comments'>>()
const apartEvents = new Map<string, Row<'activity_events'>>()
/* The first comment or change on screen in each window, by the window's own
   object, null while the window shows the thread's newest end
   (P.threadPlace). Every release keeps the rows on screen around each of
   them (placesKept), and a comment or change that arrives past the budget
   releases on the side farther from the topmost of them (arrivalMoves).
   Dropped when its window unmounts and when another task is watched. */
const threadPlaces = new Map<object, string | null>()
/* The rows the last press of Show earlier or Show newer keeps through every
   release until the next press: the rows the window measures to keep the
   reader's place, each kind's oldest row for Show earlier and each kind's
   last row above the gap for Show newer, and the pages the press loaded,
   of both kinds under All, where one press reads both. A press made while
   another still loads adds its own rows (startPress). */
let pressKeep = new Set<string>()
/* The windows that show the watched task's Subtasks, Linked tasks and
   Attachments (P.showSections): a floating window or pop-out, and on a
   phone its Details tab. Each list has a side query of the live parts
   (convex/taskWindow.ts task, links and attachments, the SectionSide
   names), which runs only while one of them does, so the desktop Inbox
   pane, which shows no details, reads none of them. The task side also
   runs while a window shows the watched task from its answer, because the
   workspace does not hold it (sidesWanted), and the writes on that task
   paint its answer (detailRows) and end with its next current delivery
   (taskDelivered). */
const sectionOwners = new Set<object>()
/* The task and organization each section side query watches, or null
   while it does not run (syncSections). */
const sectionsWatched: Record<SectionSide, { task: string; org: string } | null> = {
  task: null,
  links: null,
  attachments: null,
}
/* What the sections' side queries last delivered for task `issue`, the
   anchors their lists and the task's detail are built from
   (rebuildSections, the task's answer painted with the layers' detail
   parts first, paintedAnswer) as the base is for the workspace rows: null before a
   side's first delivery, CREATING for a task whose create is on its way,
   which has none of them yet. At most one task's three answers, so at most
   TASK_WINDOW.rows short rows a list and TASK_WINDOW.attachments
   attachment rows (convex/lib/taskWindow.ts). A side's answer goes when
   no window wants that side any more (syncSections), and all go when
   another task opens (resetSections). A re-init of the parts (stopParts)
   keeps them until the new subscriptions deliver, so no section or task
   shown from its answer flashes back to loading. */
let sectionAnswers: SectionAnswers = { issue: null, task: null, links: null, attachments: null }
/* Whether each side query of the sections failed, as historyFailure says
   for the history: 'failed' until a later delivery or Retry
   (P.retrySection), 'retrying' from Retry until the server answers. A
   failure keeps the answer delivered before it. */
const sectionFailure: Record<SectionSide, CommentsFailure> = {
  task: 'none',
  links: 'none',
  attachments: 'none',
}
/* The watched task's own answer (sectionAnswers.task) with the detail part
   of every live layer painted over it (store/layers.ts View detail), as
   the window, its Subtasks and the caps read it (paintedAnswer): `from` is
   the anchor it was painted from, `task` the painted copy, or the anchor
   itself while no layer paints it, null while the watched task has no ok
   answer. At most one task's answer, so at most TASK_WINDOW.rows subtask
   rows a repaint copies while a write on it waits. */
let detailRows: { from: TaskOk | null; task: TaskOk | null } = { from: null, task: null }
/* The painted answer P.detail was built from last (rebuildSections), the
   one the window draws. A delivery can bring a newer anchor that the
   window draws only at the next repaint, which waits a moment while a
   painted write waits (owe), and a write meanwhile sends what the person
   saw (answerTaskOf). */
let drawnAnswer: TaskOk | null = null

/* The sections' side queries (store/liveParts.ts SIDE_NAMES). */
const SECTION_SIDES = ['task', 'links', 'attachments'] as const satisfies readonly SideName[]
type SectionSide = (typeof SECTION_SIDES)[number]
/* What a section's side query answers. */
type TaskAnswer = FunctionReturnType<typeof api.taskWindow.task>
type LinksAnswer = FunctionReturnType<typeof api.taskWindow.links>
type AttachmentsAnswer = FunctionReturnType<typeof api.taskWindow.attachments>
type TaskOk = Extract<TaskAnswer, { state: 'ok' }>
type LinksOk = Extract<LinksAnswer, { state: 'ok' }>
type AttachmentsOk = Extract<AttachmentsAnswer, { state: 'ok' }>
/* A task in a section's answer (convex/lib/taskWindow.ts ShortRow). */
type ShortRow = TaskOk['subtasks']['rows'][number]
/* What a section holds of a task whose create is on its way: a complete,
   empty list, as watchComments gives such a task an empty thread. */
const CREATING = 'creating'
type SectionAnswers = {
  issue: string | null
  task: TaskAnswer | typeof CREATING | null
  links: LinksAnswer | typeof CREATING | null
  attachments: AttachmentsAnswer | typeof CREATING | null
}

/** The task window's sections, by the names the window gives them. */
export type SectionName = 'subtasks' | 'links' | 'attachments'
/* The side query behind each section. */
const SECTION_SIDE: Record<SectionName, SectionSide> = {
  subtasks: 'task',
  links: 'links',
  attachments: 'attachments',
}

/** A task in Subtasks or Linked tasks, from the section answer's short
    row. */
export type RelatedTaskVM = {
  uuid: string
  /** its handle, the display key in the home organization, else its uuid
      (handleFor) */
  handle: string
  /** its organization and number, which a reference to it names
      (lib/taskReference.ts) */
  org: string
  num: number
  title: string
  project: string
  status: string
  owner: string | undefined
  /** whether it has active subtasks; a short row's own leaves are not in
      the answer */
  isGroup: boolean
  done: boolean
  /** the person's level on its project as the answer says, which a
      removal's control reads together with the project cache's, so a
      stale source only takes it away */
  level: ShortRow['level'] | null
  remaining: number | undefined
}
/** A task a Subtasks change edits, as the window showed it, for
    P.setSubtaskParent: a Subtasks picker's row
    (convex/lib/relationPicker.ts RelationCandidate) or a row of the
    window's Subtasks list. `row` is the short row the window's list
    shows once it is a subtask, which a pick needs; `parent` is its parent
    as the person saw it, the write's expected value. */
type SubtaskEnd = {
  uuid: string
  row?: RelationCandidate
  parent: string | null
}

/** A row of Linked tasks: the other task and the relation as seen from the
    open task (blocks, blocked_by or relates). Removing a link sends the
    kind the row shows as the one expected. */
type LinkedTaskVM = RelatedTaskVM & { type: string }

/** One of the watched task's sections, from its own answer: where its
    list stands (lib/taskSections.ts SectionState), its rows (none while
    loading or unavailable; those delivered before a failure), whether the
    list is whole, and whether an answer arrived for the task. */
export type SectionVM<R> = {
  state: SectionState
  rows: R[]
  complete: boolean
  delivered: boolean
}

/** A file in Attachments. */
export type SectionAttachmentVM = AttachmentVM

/** The watched task's Subtasks, Linked tasks and Attachments (P.sections),
    for the task `task`, whose windows alone show them. The Subtasks list
    is whole where its answer says it is complete (`subtasks.complete`).
    An attachment row of a description image (`inline`) is no row of the
    section, and `count` counts what the per-task cap counts: every
    attachment row but those a description save took out, images
    included. */
export type TaskSectionsVM = {
  task: string
  subtasks: SectionVM<RelatedTaskVM>
  links: SectionVM<LinkedTaskVM>
  attachments: SectionVM<SectionAttachmentVM> & { count: number }
}

/** What the task window shows above the oldest loaded comment
    (P.commentsEarlier), and where the store let comments go between its
    two runs (P.commentsNewer). */
export type CommentsEarlier = 'none' | 'more' | 'loading' | 'failed'

/** One kind's gap as the task window places it (lib/spine.ts spineGap):
    the latest time of a row kept above it and the earliest of a row kept
    below it, in ms, and the ids kept above it, by which the window splits
    the rows when a seeded thread's times run against its order. */
type ThreadGapSide = { end: number; below: number; above: ReadonlySet<string> }
/** The watched thread's gaps (P.threadGap): the comments' and, while the
    history is held, the changes', each null without one. */
type ThreadGap = { comments: ThreadGapSide | null; history: ThreadGapSide | null }

/** Whether the watched thread's subscription failed (P.commentsFailure),
    or its history's (P.historyFailure): 'failed' until a later delivery or
    Retry, 'retrying' from Retry until the server answers the new
    subscription, else 'none'. */
export type CommentsFailure = 'none' | 'failed' | 'retrying'

/* Builds the watched thread's rows from its last deliveries and the rows
   loaded before them: the comments, empty while none are delivered (or
   nothing is watched), with the comments held apart for an editor
   (pinnedComments) or at another kind's live instant (apartComments), and
   the history, empty while it is not delivered, with its changes held
   apart (apartEvents) between its runs, where thread order puts them
   among the changes of their instant. The thread's layers paint over them
   (repaint). */
function buildThreadRows() {
  syncPinned()
  syncApart()
  rows.threadEvents =
    historySnap === null
      ? []
      : structuredClone([
          ...new Map(
            [...olderEvents, ...apartEvents.values(), ...newerEvents, ...historySnap].map((r) => [
              r.id,
              r,
            ]),
          ).values(),
        ])
  PLANNER.historyLoaded = historySnap !== null
  if (commentsSnap === null) {
    rows.comments = new Map()
    return
  }
  rows.comments = new Map(
    structuredClone([
      ...olderComments,
      ...apartComments.values(),
      ...newerComments,
      ...commentsSnap,
    ]).map((r) => [r.id, r]),
  )
  for (const [id, row] of pinnedComments)
    if (!rows.comments.has(id)) rows.comments.set(id, structuredClone(row))
  PLANNER.commentsLoaded = true
}

/* Lets go of the comments held apart for an editor (pinnedComments) that a
   run or the live window holds again, or that no editor holds any more. */
function syncPinned() {
  if (pinnedComments.size === 0) return
  const editing = new Set(commentHolds.values())
  const held = new Set(
    [...olderComments, ...newerComments, ...(commentsSnap ?? [])].map((r) => r.id),
  )
  for (const id of pinnedComments.keys())
    if (held.has(id) || !editing.has(id)) pinnedComments.delete(id)
}

/* Lets go of the rows held apart at another kind's live instant
   (apartComments, apartEvents) that a run or the live rows hold again, or
   whose instant no held row of the other kind shares any more, so the
   rest of their instant has gone too. The changes go once the history is
   not held. */
function syncApart() {
  if (historySnap === null) apartEvents.clear()
  if (apartComments.size === 0 && apartEvents.size === 0) return
  const comments = [...olderComments, ...newerComments, ...(commentsSnap ?? [])]
  const events = historySnap === null ? [] : [...olderEvents, ...newerEvents, ...historySnap]
  const commentIds = new Set(comments.map((r) => r.id))
  const eventIds = new Set(events.map((r) => r.id))
  const commentAt = new Set(comments.map((r) => Date.parse(r.created_at)))
  const eventAt = new Set(events.map((r) => Date.parse(r.ts)))
  for (const [id, row] of apartComments)
    if (commentIds.has(id) || !eventAt.has(Date.parse(row.created_at))) apartComments.delete(id)
  for (const [id, row] of apartEvents)
    if (eventIds.has(id) || !commentAt.has(Date.parse(row.ts))) apartEvents.delete(id)
}

/* Closes the watched thread's comment gap and drops the run below it,
   which the caller has placed or let go, and drops any Show newer read on
   its way. */
function dropCommentsGap() {
  commentsGap = null
  newerComments = []
  newerAsk++
  newerLoad = 'idle'
}

/* The same for the history's gap (dropCommentsGap). */
function dropHistoryGap() {
  historyGap = null
  newerEvents = []
  historyNewerAsk++
  historyNewerLoad = 'idle'
}

/* Holds apart (pinnedComments) the comments among `gone`, rows the store
   lets go, that a window has open in its editor, so no editor unmounts
   with its draft. */
function pinEditing(gone: readonly Row<'comments'>[]) {
  if (commentHolds.size === 0) return
  const editing = new Set(commentHolds.values())
  for (const row of gone) if (editing.has(row.id)) pinnedComments.set(row.id, row)
}

/* Joins the comments' gap to the thread's start once deletes emptied the
   run above it, as a release from the top does. The run below becomes the
   only one, and Show earlier comments reads the released comments back
   before it. Without this, Show earlier would read before the live window
   and add released comments above a gap that still lists them. */
function joinEmptyRun() {
  if (commentsGap === null || olderComments.length > 0) return
  olderComments = newerComments
  threadStart = false
  dropCommentsGap()
}

/* Records a delivery of the watched thread's live window, oldest first in
   thread order, and whether the thread holds earlier comments. Comments that
   left the window at its old end join the run just above it, the newer run
   while a gap is open, else olderComments, so what a reader loaded stays
   while new comments arrive, until a release lets it go (keepThread). A
   window with nothing earlier starts the thread, so nothing loaded before
   it exists any more. Returns the comments that just left the window,
   oldest first, since a delivery alone cannot tell one deleted from the old
   end from one that slid out (checkSlidOut). A window that reaches back
   into what was loaded, as after a delete inside it, keeps the rows before
   its first comment: in the newer run that run up to it, in the gap the
   ids before it with no newer run (a window that starts at the gap's first
   id meets the run above, so the gap closes), and in the run above that
   run up to it with no gap. When the window no longer meets what was
   loaded, because more comments arrived between two deliveries than it
   holds, the thread starts over from the window, with no gap and no
   comment held apart at a change's instant (apartComments), and a comment
   open in an editor among the comments it lets go, the previous window's
   included, is held apart (pinEditing). A comment held apart for an
   editor stays through every one of these. */
function receiveThread(page: { comments: Row<'comments'>[]; earlier: boolean }): Row<'comments'>[] {
  const prev = commentsSnap
  const first = page.comments[0]
  let slid: Row<'comments'>[] = []
  if (first === undefined || !page.earlier) {
    olderComments = []
    apartComments.clear()
    dropCommentsGap()
  } else if (prev !== null) {
    const at = prev.findIndex((r) => r.id === first.id)
    if (at > 0) {
      const known = new Set([...olderComments, ...newerComments].map((r) => r.id))
      slid = prev.slice(0, at)
      const moved = slid
        .filter((r) => !known.has(r.id) && acceptedCommentChanges.get(r.id) !== null)
        .map((r) => {
          const change = acceptedCommentChanges.get(r.id)
          return change ? { ...r, ...change } : r
        })
      if (commentsGap === null) olderComments = [...olderComments, ...moved]
      else newerComments = [...newerComments, ...moved]
    } else if (at === -1) {
      // the window reached down into what was loaded before it, or past it
      const inNewer = newerComments.findIndex((r) => r.id === first.id)
      const inGap = commentsGap?.indexOf(first.id) ?? -1
      const kept = olderComments.findIndex((r) => r.id === first.id)
      if (inNewer !== -1) newerComments = newerComments.slice(0, inNewer)
      else if (commentsGap !== null && inGap > 0) {
        const before = commentsGap.slice(0, inGap)
        dropCommentsGap()
        commentsGap = before
      } else if (inGap === 0) dropCommentsGap()
      else {
        // Starting over lets go of loaded comments that still exist, the
        // previous live window's included, so the one open in an editor is
        // held apart, with my accepted edit on it. One the new window holds
        // goes back to it (syncPinned).
        if (kept === -1)
          pinEditing([
            ...olderComments,
            ...newerComments,
            ...prev.flatMap((r) => {
              const change = acceptedCommentChanges.get(r.id)
              return change === null ? [] : [change ? { ...r, ...change } : r]
            }),
          ])
        dropCommentsGap()
        olderComments = kept === -1 ? [] : olderComments.slice(0, kept)
        if (kept === -1) {
          threadStart = false
          apartComments.clear()
        }
      }
    }
  }
  // the first page decides, also after the empty thread a new task shows
  // while its create is on its way (subscribeWaitingThread)
  if (prev === null) threadStart = !page.earlier
  else if (!page.earlier) threadStart = true
  // a fresh window holds the comments in it as the server has them now
  for (const comment of page.comments) acceptedCommentChanges.delete(comment.id)
  commentsSnap = page.comments
  return slid
}

/* Records a delivery of the watched task's live history page. The page
   is the server's word on every row from its first on, so a loaded row in
   that stretch that the page does not hold is gone. The first page since
   the history started over starts it, and so do a page with nothing
   earlier, which holds the whole history, and an empty page with rows
   before it, which leaves nothing loaded a place beside it. A page whose
   first row the last one held slid forward as new rows arrived: the rows
   before that one left at its old end and move to olderEvents, so the
   history a reader loaded stays. A page whose first row is in olderEvents
   reaches back into what was loaded, and the loaded rows from that one on
   give way to it. Neither moves historyNext, which stays older than every
   row they hold. While a gap is open (historyGap) the rows that left the
   page join the run below it, and a page that reaches back into that run,
   into the gap or above it keeps what is before its first row as
   receiveThread does for the comments. Any other page begins with no
   loaded row, because more rows arrived between two deliveries than it
   holds or the person can now see a row they could not, and starts the
   history over from it. */
function receiveHistory(page: {
  events: Row<'activity_events'>[]
  earlier: boolean
  next: string | null
}) {
  const prev = historySnap ?? []
  const head = page.events[0]
  const at = head ? prev.findIndex((r) => r.id === head.id) : -1
  const back = head ? olderEvents.findIndex((r) => r.id === head.id) : -1
  const inNewer = head ? newerEvents.findIndex((r) => r.id === head.id) : -1
  const inGap = head && historyGap ? historyGap.indexOf(head.id) : -1
  if (historySnap === null || !page.earlier || head === undefined) restartHistory(page)
  else if (at !== -1) {
    const known = new Set([...olderEvents, ...newerEvents].map((r) => r.id))
    const moved = prev.slice(0, at).filter((r) => !known.has(r.id))
    if (historyGap === null) olderEvents = [...olderEvents, ...moved]
    else newerEvents = [...newerEvents, ...moved]
  } else if (inNewer !== -1) newerEvents = newerEvents.slice(0, inNewer)
  else if (historyGap !== null && inGap > 0) {
    const before = historyGap.slice(0, inGap)
    dropHistoryGap()
    historyGap = before
  } else if (inGap === 0) dropHistoryGap()
  else if (back !== -1) {
    dropHistoryGap()
    olderEvents = olderEvents.slice(0, back)
  } else restartHistory(page)
  historySnap = page.events
}

/* Starts the watched task's history over from a live page that says
   whether it has rows before it and where they start: nothing loaded
   before the page, no earlier page loading, and one asked for before this
   dropped when it answers, so Show earlier activity reads on from the
   page. The caller sets the page itself. */
function restartHistory(page: { earlier: boolean; next: string | null }) {
  historyEpoch++
  olderEvents = []
  apartEvents.clear()
  dropHistoryGap()
  historyStart = !page.earlier
  historyNext = page.next
  historyLoad = 'idle'
}

/* Drops the watched task's history and starts it over, empty until its
   subscription delivers again. The caller stops the subscription when no
   window shows All any more, and repaints. */
function resetHistory() {
  historyEpoch++
  historySnap = null
  olderEvents = []
  apartEvents.clear()
  dropHistoryGap()
  historyNext = null
  historyStart = false
  historyLoad = 'idle'
  PLANNER.historyFailure = 'none'
}

/* Drops the comments in `slid` that were deleted rather than pushed out of
   the watched thread's window, which now starts at the comment `firstId`.
   It asks for the page before that comment once (snapshot.commentsBefore).
   Comments only ever join a thread at its end, so every comment between the
   oldest slid-out one and the window that still exists is on that page,
   unless the page stops short of it (long comments). A slid-out comment the
   page reaches but does not hold was deleted. When the page starts the
   thread and everything on it is loaded, the whole thread is. `current`
   says whether the same subscription still watches the thread when the
   answer comes. A failed read changes nothing, and the comments stay until
   the task opens again. */
async function checkSlidOut(
  orgId: string,
  issueUuid: string,
  firstId: string,
  slid: Row<'comments'>[],
  current: () => boolean,
) {
  let page: FunctionReturnType<typeof api.snapshot.commentsBefore>
  try {
    page = await convex.query(api.snapshot.commentsBefore, {
      org_id: orgId,
      issue_id: issueUuid,
      before: firstId,
    })
  } catch (e) {
    console.error('[qivo] could not check comments that left the live window:', e)
    return
  }
  if (!current()) return
  const held = new Set(page.comments.map((r) => r.id))
  // A page that starts the thread reaches all of them. Otherwise its oldest
  // comment, when it is one of them, is as far back as it reaches, and any
  // other oldest comment is older than all of them.
  const reach =
    page.earlier && page.comments[0] ? slid.findIndex((r) => r.id === page.comments[0].id) : 0
  const gone = slid.slice(Math.max(reach, 0)).filter((r) => !held.has(r.id))
  const drop = new Set(gone.map((r) => r.id))
  // wherever they went, the run above the live window or the one below a gap
  olderComments = olderComments.filter((r) => !drop.has(r.id))
  newerComments = newerComments.filter((r) => !drop.has(r.id))
  joinEmptyRun()
  // A page that starts the thread before an unmoved window, all of it
  // loaded, means nothing earlier is left to load.
  const loaded = new Set(olderComments.map((r) => r.id))
  const start =
    commentsGap === null &&
    !threadStart &&
    !page.earlier &&
    commentsSnap?.[0]?.id === firstId &&
    page.comments.every((r) => loaded.has(r.id))
  if (start) threadStart = true
  if (!gone.length && !start) return
  // the anchors changed, and the thread's layers paint again over them
  repaint({ thread: true })
}

/* Drops the comment `id` from the watched thread's server truth, for a
   comment the server says no longer exists: from its run, the live window,
   the gap's ids and the comments held apart. A gap whose run above it
   empties joins the thread's start (joinEmptyRun). The caller repaints. */
function dropComment(id: string) {
  olderComments = olderComments.filter((r) => r.id !== id)
  newerComments = newerComments.filter((r) => r.id !== id)
  if (commentsGap?.includes(id)) commentsGap = commentsGap.filter((gone) => gone !== id)
  pinnedComments.delete(id)
  apartComments.delete(id)
  if (commentsSnap) commentsSnap = commentsSnap.filter((r) => r.id !== id)
  joinEmptyRun()
}

/* A comment as the release walks it (lib/threadBudget.ts HeldRow), with
   its row. */
type HeldComment = { id: string; ts: number; row: Row<'comments'> }
/* A change as the release walks it. */
type HeldChange = { id: string; ts: number; row: Row<'activity_events'> }
const heldComment = (row: Row<'comments'>): HeldComment => ({
  id: row.id,
  ts: Date.parse(row.created_at),
  row,
})
const heldChange = (row: Row<'activity_events'>): HeldChange => ({
  id: row.id,
  ts: Date.parse(row.ts),
  row,
})

/* What the store holds of the watched thread, as the release walks it: the
   comments, and the history while it is held. */
function heldThread(): { comments: HeldKind<HeldComment>; history: HeldKind<HeldChange> | null } {
  return {
    comments: {
      older: olderComments.map(heldComment),
      gap: commentsGap,
      newer: newerComments.map(heldComment),
      live: (commentsSnap ?? []).map(heldComment),
    },
    history:
      historySnap === null
        ? null
        : {
            older: olderEvents.map(heldChange),
            gap: historyGap,
            newer: newerEvents.map(heldChange),
            live: historySnap.map(heldChange),
          },
  }
}

/* Starts the rows a press of Show earlier (`earlier`) or Show newer keeps
   (pressKeep): the rows the window measures to keep the reader's place,
   each kind's oldest row for Show earlier and each kind's last row above
   the gap for Show newer. A load that starts while another is on its way
   adds its rows to what that one keeps. Under All one press reads both
   kinds one after the other, and a Show newer press made while Show
   earlier still loads keeps the row above it, so the earlier page's
   release cannot take the row its read joins under. */
function startPress(direction: 'earlier' | 'newer') {
  const loading = [earlierLoad, historyLoad, newerLoad, historyNewerLoad].includes('loading')
  if (!loading) pressKeep = new Set()
  const ids =
    direction === 'earlier'
      ? [
          (olderComments[0] ?? newerComments[0] ?? commentsSnap?.[0])?.id,
          historySnap === null
            ? undefined
            : (olderEvents[0] ?? newerEvents[0] ?? historySnap[0])?.id,
        ]
      : [olderComments.at(-1)?.id, olderEvents.at(-1)?.id]
  for (const id of ids) if (id !== undefined) pressKeep.add(id)
}

/* The rows on screen around each place a window reported (threadPlaces),
   the reported row and the 50 rows after it in time order, both kinds
   counted, which every release keeps (keepThread). A comment held apart for its
   editor (pinnedComments) shows at its time outside every run, so a place
   on it keeps the 50 held rows from its time on, the ones under it on
   screen. Also answers the topmost place, by the held row it starts at,
   and the kind whose run above the gap holds that row, for an arrival's
   side (arrivalMoves). */
function placesKept(held: ReturnType<typeof heldThread>): {
  keep: Set<string>
  top: { kind: HeldKind | null; at: number; ts: number } | null
} {
  const keep = new Set<string>()
  const kinds: HeldKind[] = held.history ? [held.comments, held.history] : [held.comments]
  const merged = kinds
    .flatMap((k) => [...k.older, ...k.newer, ...k.live])
    .sort((a, b) => a.ts - b.ts)
  let top: { kind: HeldKind | null; at: number; ts: number } | null = null
  for (const first of threadPlaces.values()) {
    if (first === null) continue
    let i = merged.findIndex((r) => r.id === first)
    let after = 51
    const apart = i === -1 ? pinnedComments.get(first) : undefined
    if (apart) {
      const ts = Date.parse(apart.created_at)
      i = merged.findIndex((r) => r.ts >= ts)
      after = 50
    }
    if (i === -1) continue
    for (const r of merged.slice(i, i + after)) keep.add(r.id)
    const { id, ts } = merged[i]
    if (top !== null && top.ts <= ts) continue
    const kind = kinds.find((k) => k.older.some((r) => r.id === id)) ?? null
    top = { kind, at: kind ? kind.older.findIndex((r) => r.id === id) : -1, ts }
  }
  return { keep, top }
}

/* Which sides a release after an arrival, or after an editor closed, takes
   (keepThread), in order, from the topmost place a window reported
   (placesKept). With no place reported, or the topmost one at or below a
   gap or in the live rows, the oldest side goes. A reader above a gap
   keeps the rows around them, so the newer run goes from the gap down,
   then the end of the run they read in that is farther from them, then its
   other end. With no gap, the farther end and then the other. The live
   rows never go, so they do not count toward the distance to the newest
   end. */
function arrivalMoves(
  held: ReturnType<typeof heldThread>,
  top: ReturnType<typeof placesKept>['top'],
): ReleaseMove[] {
  if (top === null || top.kind === null) return ['top']
  const kinds: HeldKind[] = held.history ? [held.comments, held.history] : [held.comments]
  const gaps = kinds.filter((k) => k.gap !== null)
  // a row of a kind without a gap counts as above the other kind's gap
  // when it is no later than that gap's last row above
  const gapEnd = Math.min(
    ...gaps.map((k) => k.older.reduce((max, r) => Math.max(max, r.ts), Number.NEGATIVE_INFINITY)),
  )
  if (gaps.length && top.kind.gap === null && top.ts > gapEnd) return ['top']
  const toTop = top.at
  const toEnd = top.kind.older.length - 1 - top.at
  const sides: ReleaseMove[] = toTop > toEnd ? ['top', 'up'] : ['up', 'top']
  return gaps.length ? ['down', ...sides] : sides
}

/* Lets go of the watched thread's rows past THREAD_KEEP.rows
   (lib/threadBudget.ts releaseThread), on the side `why` names: after an
   earlier page (`earlier`) the newer side, after a newer page the oldest
   side, after an arrival (a delivery of the live window or page, the
   history's first included) or an editor closing the sides arrivalMoves
   picks. It never takes the live window or page, the rows the last press
   keeps (pressKeep) after that press's page, or the rows on screen around
   any window's reported place (placesKept), it never splits an instant,
   and it passes over a comment open in an editor, which it holds apart
   (pinnedComments), and a row at an instant only the other kind's live
   rows hold, which it holds apart within the budget (apartComments,
   apartEvents). Released comments leave acceptedCommentChanges, since
   a read brings them back with the server's text, edits included. A
   release from the top unloads that kind's start, and the history then
   reads on before its oldest kept row (historyNext). The caller repaints.
   Answers whether rows went. */
function keepThread(why: 'earlier' | 'newer' | 'arrival'): boolean {
  if (commentsSnap === null) return false
  syncApart()
  const held = heldThread()
  // the rows held apart from earlier releases count, outside the runs
  const apart = apartComments.size + apartEvents.size
  const count =
    apart +
    olderComments.length +
    newerComments.length +
    commentsSnap.length +
    (historySnap === null ? 0 : olderEvents.length + newerEvents.length + historySnap.length)
  if (count <= THREAD_KEEP.rows) return false
  const places = placesKept(held)
  const moves: ReleaseMove[] =
    why === 'arrival'
      ? arrivalMoves(held, places.top)
      : why === 'earlier'
        ? ['down', 'up']
        : ['top']
  const after = releaseThread({
    comments: held.comments,
    history: held.history,
    keep: why === 'arrival' ? places.keep : new Set([...pressKeep, ...places.keep]),
    pinned: new Set(commentHolds.values()),
    moves,
    budget: THREAD_KEEP.rows - apart,
  })
  if (!after) return false
  const c = after.comments
  olderComments = c.older.map((h) => h.row)
  newerComments = c.newer.map((h) => h.row)
  commentsGap = c.gap
  if (c.fromTop) threadStart = false
  for (const h of c.released) acceptedCommentChanges.delete(h.id)
  pinEditing(c.released.map((h) => h.row))
  for (const h of c.apart) apartComments.set(h.id, h.row)
  const e = after.history
  if (e && historySnap !== null) {
    olderEvents = e.older.map((h) => h.row)
    newerEvents = e.newer.map((h) => h.row)
    for (const h of e.apart) apartEvents.set(h.id, h.row)
    historyGap = e.gap
    if (e.fromTop) {
      historyStart = false
      historyNext = (olderEvents[0] ?? newerEvents[0] ?? historySnap[0])?.id ?? null
    }
  }
  return true
}

/* Closes both gaps with the rows above them, for the history starting or
   stopping (P.showHistory): the window opens the other filter at its
   newest end, so the runs below the gaps are what it reads, and Show
   earlier reads on from them. A comment open in an editor among the rows
   that go is held apart. */
function dropAboveGap() {
  if (commentsGap !== null) {
    pinEditing(olderComments)
    olderComments = newerComments
    threadStart = false
    dropCommentsGap()
  }
  if (historyGap !== null && historySnap !== null) {
    olderEvents = newerEvents
    historyStart = false
    dropHistoryGap()
    historyNext = (olderEvents[0] ?? historySnap[0])?.id ?? null
  }
}

/* The views' copies of task `uuid` of organization `org` that a paint may
   change (store/viewRows.ts edit), without another organization's task of
   the same id that a view holds. */
const viewCopiesIn = (uuid: string, org: string) =>
  viewRows.edit(uuid).filter((copy) => copy.org_id === org)

/* The organization of the watched task, the one kept for it (watchedOrg),
   or undefined. */
function watchedOrgOf(): string | undefined {
  if (!watchedComments) return undefined
  return watchedOrg ?? undefined
}

/* The organization of task `uuid` for a comment write or read. It is the
   watched task's kept one (watchedOrg) when it is the watched task, so a
   comment never goes to another organization's task of the same id that
   a view holds, else the row an open view's answer brings, as a Team sync
   card's mention names its task, or undefined. The server checks the
   comment either way. */
function orgOfTask(uuid: string): string | undefined {
  if (uuid === watchedComments && watchedOrg) return watchedOrg
  return viewRows.peek(uuid)?.org_id
}

/* The tasks this store created that the server took, by uuid, with their
   organization. The window on such a task reads its thread and its lists
   from the server from then on, so its Move and Archive or delete wait
   only for its own answer (P.familyOf). */
const tookCreates = new Map<string, string>()

/** What a create of the person's own keeps while it is on its way
    (P.addIssue, P.createParent, P.createLinked), by the new task's uuid:
    its organization, its row as the create sends it, by the server's
    rules, numbered with the preview until the create answers, moved past
    a number another task took meanwhile (renumberPending), the create's
    answer once it came (`created`), the person's
    level on its project, the short rows of its parent (a subtask) and of
    its one subtask (a new parent), and whether the server took it. A
    window on the task the workspace does not hold shows it from the
    creating answer built from it (creatingAnswerOf) and reads nothing
    about it from the server until the server took it, since the task
    does not exist there before. The entry goes when the server refuses
    the create (refusedCreates), and once the server took it, at once when
    no window shows the creating answer, else with that window's first own
    answer, which a failed read is not (receiveSection), or when another
    task is watched. */
type PendingCreate = {
  org: string
  row: Row<'issues'>
  created: Created
  level: ShortRow['level']
  parent: ShortRow | null
  child: ShortRow | null
  taken: boolean
  /** the creating answer last built, kept while `created` holds the same
      row and number: issues.createParent answers a number alone */
  answer: { from: Created['row']; num: Created['num']; answer: TaskOk } | null
}

/** A create's answer, captured for its paints (store/layers.ts rule 2):
    the server's number, and the row it stored where its answer is the
    row (issues.create, issues.createLinked), merged over the row the
    create sent, since an answer may name fewer fields. */
type Created = { num: number | null; row: Partial<Row<'issues'>> | null }

const pendingCreates = new Map<string, PendingCreate>()

/* The creates of the person's own the server refused, by uuid. A window
   on one shows it as gone without asking the server (watchedGone), and the
   writes sent behind it say nothing more than the create's own refusal
   did (refusedBehind). Cleared with the store. */
const refusedCreates = new Set<string>()

/* The creating answers the section answers held, so the store tells one
   from an answer the server sent (creatingShown). */
const creatingAnswers = new WeakSet<object>()

/* The references of the person's new tasks that moved since the store last
   told P.watchHandles' listeners, by uuid, from the one a caller holds to
   the one it opens by now (movePendingRef, tellPendingMoves). */
const pendingMoves = new Map<string, { from: string; to: string }>()

/** Records that the reference of the person's new task `uuid` moved from
    `from` to `to`, joined to a move not told yet, so a caller holding the
    first follows to the last. */
function movePendingRef(uuid: string, from: string, to: string) {
  if (from === to) return
  const was = pendingMoves.get(uuid)
  pendingMoves.set(uuid, { from: was?.from ?? from, to })
}

/** Tells P.watchHandles' listeners the moves of the person's new tasks'
    references not told yet (movePendingRef), once the screen shows them. */
function tellPendingMoves() {
  if (pendingMoves.size === 0) return
  const moved = new Map([...pendingMoves.values()].map(({ from, to }) => [from, to]))
  pendingMoves.clear()
  moveHandles(moved)
}

/** Moves the number of each create of the person's own on its way past a
    number another task holds, as another person's create that a view's
    answer brings before this create answers. The new number is the next
    one that no task the views' answers hold in its organization has, nor
    a create of the person's own sent before it, and is past the
    organization's counter as the server last sent it. The creates go in
    the order sent, as the server numbers them. The number is the sent row's
    (`row.num`), which the create's paints, its creating answer and the
    reference a caller holds all read, so no two of the views' models
    share a handle (store/viewRows.ts) and a card opened or dropped acts on
    its own task; a caller holding the reference follows it
    (movePendingRef). A create the server answered keeps the server's
    number, and one the server took stays as it is. One that a view's
    answer already holds takes the number that
    answer gives it, the server's, before any other number is looked
    for, as when another create took the preview and both reach the views
    in one answer before this create answers. Runs as a view takes an
    answer and as a create is sent, before the views repaint. */
function renumberPending() {
  const numbered = new Map<string, Map<number, string>>()
  const sent = new Set<string>()
  let moved = false
  for (const [uuid, pending] of pendingCreates) {
    const { row, created } = pending
    const org = row.org_id
    const held = (num: number) => {
      if (sent.has(`${org}:${num}`)) return true
      let views = numbered.get(org)
      if (!views) {
        views = viewRows.numbered(org)
        numbered.set(org, views)
      }
      const other = views.get(num)
      return other !== undefined && other !== uuid
    }
    if (created.num === null && !pending.taken) {
      const answered = viewRows.numberOf(uuid)
      let num = answered ?? row.num
      if (answered === undefined && held(row.num)) {
        const counter = base.map('orgs').get(org)?.next_issue_num || 0
        num = Math.max(row.num + 1, counter + 1)
        while (held(num)) num++
      }
      if (num !== row.num) {
        movePendingRef(uuid, taskRef({ org, num: row.num, uuid }), taskRef({ org, num, uuid }))
        row.num = num
        // a window on it shows the new number from its creating answer
        pending.answer = null
        moved = true
      }
    }
    sent.add(`${org}:${created.num ?? row.num}`)
  }
  // the organization's counter, the views' rows, the creating answer and
  // a parent's Subtasks list in the window show the new number
  if (moved) {
    owe('workspace')
    owe('view')
    owe('sections')
  }
}

/** The row of pending create `pending` as the window shows it: the row it
    sent with what the create's answer gave over it (answeredRow), and the
    server's number once it answered. */
const pendingRow = (pending: PendingCreate): Row<'issues'> =>
  answeredRow(pending.row, pending.created)

/** New task `row` as the create sent it, with the stored row the create
    answered over it, `created`, and the server's number once it answered.
    The task's identity, its text, which the answer leaves out, and its
    parent, which the answer names only where the person sees it, stay
    the sent row's. */
function answeredRow(row: Row<'issues'>, created: Created): Row<'issues'> {
  return {
    ...row,
    ...created.row,
    id: row.id,
    org_id: row.org_id,
    num: created.num ?? row.num,
    description: row.description,
    parent_id: row.parent_id,
  }
}

/** The creating answer of task `uuid` (store/taskDetail.ts creatingAnswer),
    while it is a create of the person's own the server has not taken or
    whose window has not read it yet, else null. The same object while the
    create's answer is the same, its
    row and its number, so the window's painted answer is built again only
    when it changes. */
function creatingAnswerOf(uuid: string): TaskOk | null {
  const pending = pendingCreates.get(uuid)
  if (!pending) return null
  const { row, num } = pending.created
  if (pending.answer?.from === row && pending.answer.num === num) return pending.answer.answer
  const answer = anchor(
    creatingAnswer({
      row: pendingRow(pending),
      level: pending.level,
      me: profileIn(pending.org) || undefined,
      parent: pending.parent,
      child: pending.child,
    }),
  )
  creatingAnswers.add(answer)
  pending.answer = { from: row, num, answer }
  return answer
}

/** Whether the watched task's own answer in the sections is a creating
    answer (creatingAnswerOf), not one the server sent. */
function creatingShown(): boolean {
  const t = watchedComments
  const answer = t && sectionAnswers.issue === t ? sectionAnswers.task : null
  return !!answer && answer !== CREATING && creatingAnswers.has(answer)
}

/** Whether task `uuid` is a create of the person's own the server has not
    taken yet: its card's owner list waits, since the server cannot read a
    task it does not hold yet. */
function createOnItsWay(uuid: string): boolean {
  const pending = pendingCreates.get(uuid)
  return !!pending && !pending.taken
}

/* Notes that the server took the create of task `uuid` in organization
   `org` (tookCreates), from P.addIssue, P.createParent or P.createLinked,
   and has a window watching it read its thread and lists once the write's
   answer has painted (owe), since the create's own paints changed with its
   answer (keep). A window that shows the task from its creating answer
   shows the answer's number and stamps until its own read answers; with
   none, the pending create goes. */
function tookCreate(uuid: string, org: string) {
  tookCreates.set(uuid, org)
  const pending = pendingCreates.get(uuid)
  if (pending) pending.taken = true
  const shows = watchedComments === uuid && creatingShown()
  if (pending && !shows) pendingCreates.delete(uuid)
  if (shows) {
    const answer = creatingAnswerOf(uuid)
    if (answer) sectionAnswers = { ...sectionAnswers, task: answer }
  }
  if (watchedComments === uuid) {
    owe('thread')
    owe('sections')
  }
}

/* Whether the watched task is one whose create is on its way: a create of
   the person's own the server has not taken yet (pendingCreates), or one
   the server has not taken (tookCreates) while the store knows no
   organization for it. Such a task gets an empty, complete thread,
   history and lists until the server takes the create
   (subscribeWaitingThread). */
function watchedCreating(): boolean {
  const t = watchedComments
  if (!t) return false
  const pending = pendingCreates.get(t)
  if (pending && !pending.taken) return true
  return !tookCreates.has(t) && !watchedOrg
}

/* Subscribes to the watched thread once the server took its create
   (tookCreates), for a task watched while its create was on its way
   (watchComments), else with the kept organization (watchedOrg). Asking
   earlier for a task whose create is on its way would refuse with
   not_found, which the server logs as an error, and so would asking for a
   task its answer says is gone (watchedGone). Runs after each delivery
   and after a boot, so a re-init of the parts brings the thread back, and
   again once the rows show a delivery (syncThread). */
function subscribeWaitingThread() {
  const t = watchedComments
  if (!t || threadWatched || watchedGone()) return
  const took = tookCreates.get(t)
  if (took) subscribeThread(t, took)
  // a create of the person's own on its way reads nothing before the
  // server took it
  else if (watchedOrg && !pendingCreates.has(t)) subscribeThread(t, watchedOrg)
}

/* Subscribes to the watched thread `issueUuid` in organization `orgId`, as
   the thread side query of the live parts, replacing any earlier one, to
   its history too while a window shows All (startHistory), and to its
   section sides while a window wants them (syncSections). Its answers
   come with the transitions that bring them (threadNews), so one that also
   changes the workspace repaints once. A delivery is the thread's new
   anchor, and the comment writes still waiting paint over it again (owe),
   so a server echo cannot erase an optimistic comment before its write
   answers. A fresh subscription always runs the query again, so an answer
   is never one held from an earlier subscription. */
function subscribeThread(issueUuid: string, orgId: string) {
  if (!parts) return
  threadWatched = { task: issueUuid, org: orgId }
  parts.watchSide('thread', api.snapshot.threadComments, { org_id: orgId, issue_id: issueUuid })
  subscribeItem(issueUuid, orgId)
  if (historyOwners.size > 0) startHistory()
  syncSections()
}

/* Stops the thread's side query, and the inbox item's beside it. */
function stopThread() {
  parts?.stopSide('thread')
  threadWatched = null
  stopItem()
}

/* Watches the inbox item of task `issueUuid` in organization `orgId`
   (convex/inbox.ts item) beside its thread, so one item read runs per
   store, for the task whose thread it watches, and its first answer comes
   with the thread's (itemNews). The answer held for the same task and
   organization stays, as not current until the new subscription answers,
   as after a re-init of the parts; another task's goes, with the window's
   last read on open, its rerun and its hold. A subscription that already
   watches these arguments goes on, unless its answer failed. */
function subscribeItem(issueUuid: string, orgId: string) {
  if (!parts) return
  const held = PLANNER.inboxItem
  const same = held?.task === issueUuid && held.org === orgId
  if (!same) {
    PLANNER.inboxItem = {
      task: issueUuid,
      org: orgId,
      state: 'loading',
      item: null,
      current: false,
    }
    itemRead = null
    itemFresh = false
    itemRerun = false
    itemHold = freeHold()
  }
  const args = parts.sideArgs('item')
  const watching = args?.org_id === orgId && args.issue_id === issueUuid
  if (watching && held?.state !== 'failed') return
  itemFresh = false
  parts.watchSide('item', api.inbox.item, { org_id: orgId, issue_id: issueUuid })
}

/* Stops the inbox item's side query, and forgets its answer, the
   window's last read on open, its rerun and its hold. */
function stopItem() {
  parts?.stopSide('item')
  PLANNER.inboxItem = null
  itemRead = null
  itemFresh = false
  itemRerun = false
  itemHold = freeHold()
}

/* Holds off the read on open of the watched task while a write about its
   inbox item waits, when `org` and `task` name it, as the person's own
   Mark as unread, snooze or its end does (holdWatched). Another
   organization's task of the same id holds nothing. */
function holdUnreadOfItem(org: string, task: string): SendOptions<unknown> {
  const watched = threadWatched
  return watched?.task === task && watched.org === org ? holdWatched(task) : {}
}

/* Holds off the read on open of the watched task `task` while one write
   waits (itemHold), and answers the handlers send() runs for that write.
   The hold stays for the rest of the visit once the server accepts the
   write, until a row's Mark as read of the task that went out after it
   is accepted (P.readItem). A refusal or a failure takes away only this
   write's part, so an unread choice the server accepted and no accepted
   read superseded, before or since, still holds. Once nothing holds, a
   read on open the hold turned away runs again, so an update that
   arrived while the write waited is read as it would have been without
   it. A write of an earlier visit changes nothing. Call it just before
   the write goes out. */
function holdWatched(task: string): SendOptions<unknown> {
  const n = ++holdWrites
  const hold = itemHold
  hold.waiting.add(n)
  return {
    onOk: () => {
      if (hold === itemHold) hold.accepted = Math.max(hold.accepted, n)
    },
    onSettled: () => {
      if (hold !== itemHold) return
      hold.waiting.delete(n)
      // refused or failed, or an accepted read superseded it, so the read
      // the window asked for meanwhile goes out, unless another unread
      // choice still holds
      if (heldBack(hold) || !hold.keptBack) return
      hold.keptBack = false
      PLANNER.readOnOpen(task)
    },
  }
}

/* Sets the mark of the item of task `task` in organization `org` for a
   write that goes out now, replacing any before, and answers it, so the
   write settles only its own (settleInboxMark). */
function setInboxMark(org: string, task: string, mark: Omit<InboxMark, 'settled'>): InboxMark {
  const [set] = setInboxMarks([{ org, task, mark }])
  return set.mark
}

/* One mark of a write, with the item it marks. */
type MarkOf = { org: string; task: string; mark: InboxMark }

/* setInboxMark for several items at once, with one repaint. */
function setInboxMarks(
  marks: readonly { org: string; task: string; mark: Omit<InboxMark, 'settled'> }[],
): MarkOf[] {
  const set = marks.map(({ org, task, mark }) => {
    const one: InboxMark = { ...mark, settled: false }
    inboxMarks.set(inboxMarkKey(org, task), one)
    return { org, task, mark: one }
  })
  if (set.length) showInboxMarks()
  return set
}

function settleInboxMark(org: string, task: string, mark: InboxMark, accepted: boolean) {
  settleInboxMarks([{ org, task, mark }], accepted)
}

/* settleInboxMark for several marks at once, with one repaint. */
function settleInboxMarks(marks: readonly MarkOf[], accepted: boolean) {
  if (!marks.length) return
  const confirmed = accepted ? new Map(PLANNER.inboxConfirmed) : null
  let changed = false
  for (const { org, task, mark } of marks) {
    const key = inboxMarkKey(org, task)
    if (confirmed) {
      const change = { ...mark, settled: true }
      confirmed.set(key, [...(confirmed.get(key) ?? []), change])
      if (inboxMarks.get(key) === mark) inboxMarks.set(key, change)
    } else {
      if (inboxMarks.get(key) !== mark) continue
      inboxMarks.delete(key)
    }
    changed = true
  }
  if (confirmed) PLANNER.inboxConfirmed = confirmed
  if (changed) showInboxMarks()
}

/* Publishes the marks to the Inbox (P.inboxMarks). */
function showInboxMarks() {
  PLANNER.inboxMarks = new Map(inboxMarks)
  if (countDisplayed && PLANNER.inboxBulk) {
    const displayed = countDisplayed()
    PLANNER.inboxBulk = { ...PLANNER.inboxBulk, displayed }
    if (!displayed) displayedAnswer?.(false)
  }
  emit('inbox')
}

/* The send() handlers that settle `mark` of the item of task `task` in
   organization `org`, with `then`'s, which run after. */
function settlingMark(
  org: string,
  task: string,
  mark: InboxMark,
  then: SendOptions<unknown> = {},
): SendOptions<unknown> {
  let accepted = false
  return {
    onOk: (result) => {
      accepted = true
      then.onOk?.(result)
    },
    onSettled: () => {
      settleInboxMark(org, task, mark, accepted)
      then.onSettled?.()
    },
  }
}

/* Asks for the watched task's history, for a window that shows All. It
   subscribes as the history side query of the live parts beside the
   thread's (subscribeHistory), unless that already runs. A task the server
   does not hold, such as one whose create is on its way, gets an empty
   history, as watchComments gives it an empty thread; its history
   subscribes once its thread does. Answers whether the rows changed. */
function startHistory(): boolean {
  if (!watchedComments) return false
  if (threadWatched) {
    if (historyWatched?.task !== threadWatched.task || historyWatched.org !== threadWatched.org)
      subscribeHistory(threadWatched.task, threadWatched.org)
    return false
  }
  if (historySnap !== null || !watchedCreating()) return false
  historySnap = []
  historyStart = true
  return true
}

/* Subscribes to the history of task `issueUuid` in organization `orgId`,
   replacing any earlier subscription. Its answers come with the transitions
   that bring them (historyNews). */
function subscribeHistory(issueUuid: string, orgId: string) {
  if (!parts) return
  historyWatched = { task: issueUuid, org: orgId }
  parts.watchSide('history', api.snapshot.threadHistory, { org_id: orgId, issue_id: issueUuid })
}

/* Stops the history's side query. */
function stopHistory() {
  parts?.stopSide('history')
  historyWatched = null
}

/* The thread's news in one transition. A failed query keeps the comments
   delivered before it and shows as P.commentsFailure. Convex reruns it when
   the data it read changes, and the next delivery ends the failure.
   not_found (the task is gone or hidden) loads the thread empty instead, so
   it fails closed. forbidden (the sign-in or every seat in this
   organization is gone) is a failure like the rest. The snapshot notice
   says access ended, and the comments on screen stay, like the rest of the
   last snapshot. A task that leaves the snapshot keeps its thread while its
   window shows it from its own read (P.taskDetail), archived or not, and
   the window drops it when it closes. */
function threadNews(news: SideNews) {
  const watched = threadWatched
  if (!watched || watchedComments !== watched.task) return
  const issueUuid = watched.task
  const current = () => threadWatched === watched && watchedComments === issueUuid
  if ('error' in news) {
    const err = news.error
    console.error('[qivo] comments subscription failed:', err)
    const code = errData(err).code
    PLANNER.commentsFailure = code === 'not_found' ? 'none' : 'failed'
    if (code !== 'not_found') {
      // nothing to build from. What is on screen stays, with the failure
      // under it, and comment writes accepted meanwhile stay saved.
      threadCurrent = false
      emit('comments')
      return
    }
    // and the released ids and the comment held apart for an editor go too
    commentsSnap = []
    olderComments = []
    dropCommentsGap()
    pinnedComments.clear()
    apartComments.clear()
    threadStart = true
    threadDelivered(issueUuid)
    return
  }
  PLANNER.commentsFailure = 'none'
  const page = anchor(news.value as FunctionReturnType<typeof api.snapshot.threadComments>)
  const slid = receiveThread(page)
  // past the budget, an arrival lets rows go away from where the windows read
  keepThread('arrival')
  if (slid.length && page.comments[0])
    void checkSlidOut(watched.org, issueUuid, page.comments[0].id, slid, current)
  threadDelivered(issueUuid)
}

/* Records a live good delivery of task `issueUuid`'s thread, whose anchors
   are already in place: it holds every comment write accepted before it,
   so their saved parts go, and the thread paints again (owe). */
function threadDelivered(issueUuid: string) {
  threadDeliveries++
  threadCurrent = true
  layers.dropSaved('thread', issueUuid)
  owe('thread')
}

/* The history's news in one transition, like the thread's (threadNews): a
   failed query keeps the rows delivered before it and shows as
   P.historyFailure until the next delivery, and not_found loads the history
   empty. A delivery is the history's new anchor and paints the thread
   again, but it is no thread delivery (threadDelivered): it holds no
   comment write, so the saved parts of accepted ones stay and paint over
   it until the thread's own delivery holds them. */
function historyNews(news: SideNews) {
  const watched = historyWatched
  if (!watched || watchedComments !== watched.task) return
  if ('error' in news) {
    const err = news.error
    console.error('[qivo] history subscription failed:', err)
    if (errData(err).code !== 'not_found') {
      PLANNER.historyFailure = 'failed'
      emit('comments')
      return
    }
    // the task is gone or hidden: a whole history that holds nothing
    restartHistory({ earlier: false, next: null })
    historySnap = []
  } else {
    receiveHistory(anchor(news.value as FunctionReturnType<typeof api.snapshot.threadHistory>))
    keepThread('arrival')
  }
  PLANNER.historyFailure = 'none'
  owe('thread')
}

/* Which section sides some window wants for the watched task: links and
   attachments while a window shows the sections, and the task side also
   while its organization is known, since the window shows the task from
   that answer. */
function sidesWanted(): Record<SectionSide, boolean> {
  const t = watchedComments
  const shown = !!t && sectionOwners.size > 0
  const detail = !!t && watchedOrgOf() !== undefined
  return { task: shown || detail, links: shown, attachments: shown }
}

/* Makes the watched thread run while its task may show, after a repaint.
   It subscribes the thread again after a re-init of the parts
   (subscribeWaitingThread), and stops the thread and the history of a task
   once its answer says it is unavailable, as for a deleted task, whose
   thread the server refuses. The answer goes on, so a task that comes back
   subscribes them again. */
function syncThread() {
  if (!watchedComments) return
  if (!watchedGone()) subscribeWaitingThread()
  else if (threadWatched) {
    stopThread()
    stopHistory()
  }
}

/* Whether the watched task's answer says it is unavailable, as a deleted
   task, whose thread and history the server refuses. No delivery asks for
   them again until it comes back (subscribeWaitingThread,
   retryComments). */
function watchedGone(): boolean {
  const t = watchedComments
  if (!t) return false
  if (refusedCreates.has(t)) return true
  const answer = sectionAnswers.issue === t ? sectionAnswers.task : null
  return answer !== null && answer !== CREATING && answer.state === 'unavailable'
}

/* Makes each section side run exactly while it is wanted (sidesWanted), in
   the watched task's organization: a side that starts subscribes afresh
   (watchSection), so the window decides from an answer read after the
   change, and one that runs already goes on, so the Subtasks section and a
   task shown from its answer read one task answer. A side no window wants
   stops and drops its answer, while a re-init of the parts (stopParts)
   keeps the answers until the new subscriptions deliver. A task whose
   create is on its way gets complete, empty lists (CREATING) until the
   server took its create (tookCreates), also when a window shows its
   sections again. The person's own new task shows from its creating
   answer (creatingAnswerOf) until the server took its create, which then
   stays the task side's anchor until the side's first delivery, and a
   create the server refused shows as unavailable, with no side subscribed
   (refusedCreates). It runs as the sections build (rebuildSections), after
   the thread (syncThread). Answers whether an answer changed. */
function syncSections(): boolean {
  syncThread()
  syncRefRead()
  const t = watchedComments
  const wanted = sidesWanted()
  const org = t && !watchedCreating() && !refusedCreates.has(t) ? watchedOrgOf() : undefined
  const watched = t && org ? { task: t, org } : null
  let changed = false
  for (const side of SECTION_SIDES) {
    const target = wanted[side] ? watched : null
    const now = sectionsWatched[side]
    if (target) {
      if (!parts || (now?.task === target.task && now.org === target.org)) continue
      if (sectionAnswers.issue !== target.task) {
        resetSections(target.task)
        changed = true
      }
      sectionsWatched[side] = target
      if (watchSection(side)) changed = true
      continue
    }
    if (now) {
      parts?.stopSide(side)
      sectionsWatched[side] = null
    }
    if (!wanted[side] && (sectionAnswers[side] !== null || sectionFailure[side] !== 'none')) {
      // nothing holds a write's paint of the task's own answer once it
      // goes
      if (side === 'task' && sectionAnswers.issue !== null)
        layers.dropSaved('detail', sectionAnswers.issue)
      sectionAnswers = { ...sectionAnswers, [side]: null }
      sectionFailure[side] = 'none'
      changed = true
    }
  }
  // every answer dropped when the sections hid, so they show again empty
  const unanswered = SECTION_SIDES.every((side) => sectionAnswers[side] === null)
  const creating = t && wanted.task && !watched ? creatingAnswerOf(t) : null
  if (t && creating) {
    // the person's own new task, from what its create sent, with complete,
    // empty lists while a window shows them
    const was = sectionAnswers.issue === t ? sectionAnswers : null
    const links = wanted.links ? (was?.links ?? CREATING) : null
    const attachments = wanted.attachments ? (was?.attachments ?? CREATING) : null
    if (was?.task !== creating || was.links !== links || was.attachments !== attachments) {
      if (!was) resetSections(t)
      // no delivery of the task's own read holds a write on it yet
      if (was?.task !== creating) detailFresh = false
      sectionAnswers = { issue: t, task: creating, links, attachments }
      changed = true
    }
  } else if (t && refusedCreates.has(t)) {
    // a create the server refused: the task never existed, and no read
    // asks for it
    const answer = sectionAnswers.issue === t ? sectionAnswers.task : null
    if (answer === null || answer === CREATING || answer.state !== 'unavailable') {
      sectionAnswers = { issue: t, task: { state: 'unavailable' }, links: null, attachments: null }
      changed = true
    }
  } else if (
    t &&
    wanted.links &&
    !watched &&
    (sectionAnswers.issue !== t || unanswered) &&
    watchedCreating()
  ) {
    sectionAnswers = { issue: t, task: CREATING, links: CREATING, attachments: CREATING }
    changed = true
  }
  return changed
}

/* Subscribes section side `side` afresh for the task and organization it
   watches (sectionsWatched), so its answer is never one held from an
   earlier subscription. The reference read of the same task by its uuid
   in the same organization (refRead) holds the one subscription Convex
   keeps for both, so the task side takes it over, and its current answer
   is the task side's first delivery (receiveSection). Answers whether it
   took one. */
function watchSection(side: SectionSide): boolean {
  const watched = sectionsWatched[side]
  if (!parts || !watched) return false
  const { task, org } = watched
  if (side !== 'task') {
    parts.watchSide(side, api.taskWindow[side], { org_id: org, issue_id: task })
    return false
  }
  // a fresh subscription has delivered nothing that holds a write yet
  detailFresh = false
  const news = parts.watchSide(side, api.taskWindow.task, { org_id: org, ref: task })
  if (refRead?.args?.org_id === org && refRead.args.ref === task) refRead.args = null
  if (!news) return false
  receiveSection(side, news)
  return true
}

/* Stops every section side query. */
function stopSections() {
  for (const side of SECTION_SIDES) {
    parts?.stopSide(side)
    sectionsWatched[side] = null
  }
}

/* Drops every section answer and failure, so the sections of task `issue`,
   or of none, load afresh. The caller stops the subscriptions when another
   task opens, and repaints. */
function resetSections(issue: string | null = null) {
  sectionAnswers = { issue, task: null, links: null, attachments: null }
  nameAnswerProjects(WINDOW_PROJECTS, [])
  for (const side of SECTION_SIDES) sectionFailure[side] = 'none'
}

/* Retry for section side `side`, which failed: a fresh subscription of its
   side query, with 'retrying' until the server answers. */
function retrySide(side: SectionSide) {
  if (!sectionsWatched[side] || sectionFailure[side] !== 'failed') return
  sectionFailure[side] = 'retrying'
  repaint({ sections: true })
  if (watchSection(side)) owe('sections')
}

/* The news of section side `side` in one transition, as the history's
   (historyNews): a failed query keeps the answer delivered before it and
   shows as the section's 'failed' state until the next delivery. The
   taskWindow queries answer a task the caller may not list with a state
   (unavailable, archived) rather than an error, so an error is a failure,
   but for the task side's orgQuery refusal of a caller without a seat in
   the organization, or of one whose organization is being deleted
   (seatRefused), which reads as unavailable. That makes a window that
   shows the task from its answer let it go as for a deleted task, with
   the drafts typed for it, and it is no delivery of the task
   (taskDelivered). Every other error, a lost sign-in included, stays a
   failure. A delivery is the section's new anchor. It paints with the
   rest of its transition and, while a painted write waits, when that
   write answers (owe), as the thread's does. */
function sectionNews(side: SectionSide) {
  return (news: SideNews) => {
    if (receiveSection(side, news)) owe('sections')
  }
}

/* Takes section side `side`'s news `news` (sectionNews) without painting
   it, and the task side's also into a reference read that hears it
   (refFromTaskSide). Answers whether it was the watched task's. */
function receiveSection(side: SectionSide, news: SideNews): boolean {
  const watched = sectionsWatched[side]
  if (!watched || watchedComments !== watched.task || sectionAnswers.issue !== watched.task)
    return false
  if ('error' in news && side === 'task' && seatRefused(news.error)) {
    sectionFailure[side] = 'none'
    sectionAnswers = { ...sectionAnswers, task: { state: 'unavailable' } }
    detailFresh = false
  } else if ('error' in news) {
    console.error(`[qivo] ${side} subscription of the task window failed:`, news.error)
    sectionFailure[side] = 'failed'
    // a failure holds no write, and the answer before it stays, a
    // creating answer too: the window goes on showing the person's new
    // task with what they type in it, its saves wait until a read
    // answers (P.refuseStaleEdit) and its controls that read the server
    // go on waiting (TaskDetailVM saving), while the writes sent behind
    // the create go on as sent
    if (side === 'task') detailFresh = false
  } else {
    sectionFailure[side] = 'none'
    sectionAnswers = { ...sectionAnswers, [side]: anchor(news.value) }
    if (side === 'task') taskDelivered(watched.task)
  }
  // the window's own read answered the person's new task: its creating
  // answer is gone, and with it the pending create, which a failed read
  // keeps
  if (side === 'task' && !creatingShown()) {
    const pending = pendingCreates.get(watched.task)
    if (pending?.taken) pendingCreates.delete(watched.task)
  }
  if (side === 'task') refFromTaskSide(watched, news)
  nameAnswerProjects(WINDOW_PROJECTS, windowProjects())
  return true
}

/* Records a live good delivery of task `task`'s own answer, the anchor
   the window shows the task from. It arrived on the newest connection (latestConnection), so it holds every
   write on the task accepted before it, and their saved detail parts go,
   as threadDelivered does for the thread. The sections paint again with
   it (owe). */
function taskDelivered(task: string) {
  detailDeliveries++
  detailFresh = true
  detailConnection = latestConnection
  layers.dropSaved('detail', task)
}

/* The watched task's own answer when it says ok, the anchor its painted
   answer is built from, else null. */
function okAnswer(): TaskOk | null {
  const t = watchedComments
  const answer = t && sectionAnswers.issue === t ? sectionAnswers.task : null
  return answer && answer !== CREATING && answer.state === 'ok' && answer.task.id === t
    ? answer
    : null
}

/* Builds the watched task's painted answer again: a copy of its anchor
   with every live layer's detail part of the task painted over it, in the
   order a repaint applies them (layers.ordered), or the anchor itself,
   which nothing changes, while no live layer paints the task's answer. */
function paintDetail() {
  const from = okAnswer()
  const own = from
    ? layers.ordered().flatMap((layer) => {
        const part = layer.view.detail
        return part && part.task === watchedComments ? [part] : []
      })
    : []
  detailRows = { from, task: from && own.length ? structuredClone(from) : from }
  for (const part of own) guarded(part.paint)
}

/* The watched task's own answer as the window shows it, painted
   (detailRows): built again when its anchor changed since it was painted,
   so it always shows the anchor the sections hold. Null while the task has
   no ok answer. */
function paintedAnswer(): TaskOk | null {
  if (detailRows.from !== okAnswer()) paintDetail()
  return detailRows.task
}

/* ---- A task a window names by a reference (lib/taskReference.ts) ----
   A window names its task by a reference, which it registers
   (P.watchTaskRef), one at a time, as one
   task is watched. A reference with a uuid and an organization names the
   task already, so the window watches it at once (P.watchComments) and
   reads it through the task side. One that lacks either, as an address
   does, is read here first, through the `reference` side of the live
   parts (taskWindow.task), until an answer names its uuid and
   organization. A number is read only in the organization the reference
   names. A uuid without one is read in the organization the address named
   it under, then in the home organization, then in the login's other
   seats, one at a time, the next only after `unavailable`, so it is
   unavailable only once every seat said so (refSeats). The window watches
   the task by uuid once the read names it, and until its own read
   answers, the reference read's answer serves P.detail (taskDetailNow),
   without going into the section answers, so no write takes it
   (answerTaskOf) and no delivery counts it (taskDelivered). The
   reference read stops once the task side has answered, and a task side
   with the same arguments takes its subscription over
   (liveParts.ts watchSide). A reference read that needs the arguments the
   task side reads with already, as a uuid's walk can reach the seat of
   the task a window shows, starts no watch of its own, which would share
   that one subscription and take it from the task side. It hears the
   task side's news instead (runRefRead, refFromTaskSide). */

/** Where the read of a reference stands. `task` is what the reference
    and its answers name of the task, its uuid and organization once known
    and its number, title, project and owner once an answer named them. A
    reference that names its uuid and organization is `resolved` at once,
    and the window's own read says the rest (P.taskDetail). */
export type TaskRefVM = {
  ref: string
  state: 'loading' | 'resolved' | 'unavailable' | 'failed' | 'retrying'
  task: {
    uuid: string
    org: string
    num: number | null
    title: string | null
    project: string | null
    owner: string | null
  } | null
}

/* An archived task's answer. */
type TaskArchived = Extract<TaskAnswer, { state: 'archived' }>

/* The registered reference and its read. `tried` holds the organizations
   a uuid without one answered unavailable in, `args` the arguments of the
   read now (null while none runs, also while the task side reads them for
   it), `answer` its last ok or archived answer, kept through a failure,
   and `rechecking` whether a uuid every seat said unavailable for is read
   in the seats again after an access change (syncRefRead). */
type RefRead = {
  ref: string
  parts: RefParts
  tried: Set<string>
  args: { org_id: string; ref: string } | null
  answer: TaskOk | TaskArchived | null
  state: TaskRefVM['state']
  task: TaskRefVM['task']
  rechecking: boolean
}
let refRead: RefRead | null = null
/* The reference side's last news and the arguments it answered, also
   before a window registers the reference, as for the boot's read of its
   address (store/liveParts.ts `address`), which the window then takes
   over. */
let refLast: { args: string; news: SideNews } | null = null
/* Whether a rebuild since the last syncRefRead changed who can open what:
   the seats' profiles, their teams, or the levels of the projects the
   project cache answers, which follow the grants the server reads (the
   workspace sends no grant): a level that changed, a project that arrived
   or one that left, as refLevels last listed them. */
let refAccessMoved = false
let refLevels = ''

/* The key a reference read's arguments compare by. */
const refKey = (args: { org_id?: unknown; ref?: unknown }) =>
  JSON.stringify({ org_id: args.org_id, ref: args.ref })

/* The organizations a uuid without one is read in, in order: the one its
   address names it under, the home organization, then the login's other
   seats by id. Only seats the root part lists, which loadMemberships reads
   whole on the server, so the last `unavailable` is every seat's. */
function refSeats(parts: RefParts): string[] {
  const seats = [...myProfiles.keys()].sort()
  const order = [parts.from, HOME_ORG, ...seats]
  return [...new Set(order.filter((org): org is string => !!org && myProfiles.has(org)))]
}

/* The read reference `read` needs next. That is its number in its
   organization, or its uuid in the next seat it was not read in yet when
   it names no organization. Null when it names both its uuid and
   organization, which the window reads itself, or when no seat is left. */
function nextRefArgs(read: RefRead): RefRead['args'] {
  const { parts } = read
  if (parts.uuid && parts.org) return null
  if (parts.num !== undefined)
    return parts.org ? { org_id: parts.org, ref: `${ISSUE_PREFIX}-${parts.num}` } : null
  if (!parts.uuid) return null
  // a uuid found in one organization is read there only
  if (read.task) return { org_id: read.task.org, ref: parts.uuid }
  const seat = refSeats(parts).find((org) => !read.tried.has(org))
  return seat ? { org_id: seat, ref: parts.uuid } : null
}

/* Whether error `e` is orgQuery's refusal of a caller without a seat in
   the organization, or of one whose organization is being deleted
   (convex/lib/functions.ts loadMember), the two exact texts seatGoneText
   matches. A window reads that as unavailable. Every other error, a lost
   sign-in included, is a failure. */
function seatRefused(e: unknown): boolean {
  const d = errData(e)
  return (
    d.code === 'forbidden' && (d.message === 'no profile in this organization' || orgDeleting(d))
  )
}

/* Whether the task side reads with arguments `args`, so a reference read
   with them would share its one Convex subscription (liveParts.ts
   watchSide). */
function taskSideReads(args: { org_id: string; ref: string }): boolean {
  const watched = sectionsWatched.task
  return !!watched && watched.org === args.org_id && watched.task === args.ref
}

/* Makes the reference read run with the arguments `read` needs now, or
   stop when it needs none. A read that runs already with those arguments,
   as the boot's of its address, goes on, and its last answer counts. When
   the task side reads with them, the reference read starts no watch, so
   the task side keeps its subscription: the task side's answer counts,
   and until there is one its next news does (refFromTaskSide). */
function runRefRead(read: RefRead) {
  const args = nextRefArgs(read)
  read.args = args
  const running = parts?.sideArgs('reference')
  if (!args) {
    if (running) parts?.stopSide('reference')
    return
  }
  if (taskSideReads(args)) {
    if (running) parts?.stopSide('reference')
    read.args = null
    const answer = sectionAnswers.issue === args.ref ? sectionAnswers.task : null
    if (answer && answer !== CREATING) takeRefNews(read, { value: answer }, args)
    return
  }
  const key = refKey(args)
  if (running && refKey(running) === key) {
    if (refLast?.args === key) takeRefNews(read, refLast.news, args)
    return
  }
  // a walk that starts over after an access change shows no loading frame
  if (!read.task && read.state !== 'retrying' && !read.rechecking) read.state = 'loading'
  // a fresh subscription has said nothing yet
  refLast = null
  parts?.watchSide('reference', api.taskWindow.task, args)
}

/* Takes the news `news` of the read of `read` with arguments `args` into
   `read`. A failure keeps what the answer before it said. */
function takeRefNews(read: RefRead, news: SideNews, args: { org_id: string; ref: string }) {
  if ('error' in news && !seatRefused(news.error)) {
    console.error('[qivo] the read of a task by its reference failed:', news.error)
    read.state = 'failed'
    read.rechecking = false
    return
  }
  const answer = 'error' in news ? null : (news.value as TaskAnswer)
  if (answer && answer.state !== 'unavailable') {
    read.answer = answer
    read.state = 'resolved'
    read.rechecking = false
    const group = answer.state === 'ok' ? !!answer.task.has_subtasks : answer.task.is_group
    const row = answer.task
    read.task = {
      uuid: row.id,
      org: row.org_id,
      num: row.num,
      title: row.title,
      project: row.project_id,
      owner: taskOwnerId(row, group) ?? null,
    }
    return
  }
  // unavailable, or no seat there: a uuid without an organization is read
  // in the next seat, until none is left, when no read runs (syncRefRead
  // walks on to a seat that joins later, and starts over after an access
  // change). A walk that starts over keeps saying unavailable meanwhile.
  read.answer = null
  read.state = 'unavailable'
  if (!read.task && !read.parts.org) {
    read.tried.add(args.org_id)
    if (!nextRefArgs(read)) read.rechecking = false
    else if (!read.rechecking) read.state = 'loading'
    runRefRead(read)
  }
}

/* Whether `read` is a uuid without an organization that no seat has
   named yet, so it walks the seats (refSeats). */
const refWalks = (read: RefRead) => !read.task && !!read.parts.uuid && !read.parts.org

/* Whether `read` walks the seats (refWalks) and every seat it was read in
   said unavailable for, which no read follows once the walk ends
   (takeRefNews). */
const refWalkEnded = (read: RefRead) => read.state === 'unavailable' && refWalks(read)

/* The reference side's news in one transition. */
function referenceNews(news: SideNews) {
  const args = parts?.sideArgs('reference')
  if (!args) return
  refLast = { args: refKey(args), news }
  const read = refRead
  if (!read?.args || refKey(read.args) !== refLast.args) return
  takeRefNews(read, news, read.args)
  owe('sections')
}

/* Passes the task side's news `news` for the task and organization it
   watches (`watched`) to the registered reference read, when that read
   needs those arguments, runs no read of its own and has no answer yet
   (runRefRead). The task side's delivery repaints the sections. */
function refFromTaskSide(watched: { task: string; org: string }, news: SideNews) {
  const read = refRead
  if (!read || read.args || read.state === 'resolved' || read.state === 'unavailable') return
  const args = nextRefArgs(read)
  if (!args || args.org_id !== watched.org || args.ref !== watched.task) return
  takeRefNews(read, news, args)
}

/* Keeps the reference read in step as the sections build. It runs again
   on a fresh registry (stopParts), a uuid walks on to a seat that joined
   since it said unavailable, and reads every seat it said unavailable in
   again after a rebuild that changed who can open what (refAccessMoved),
   as when a project is shared with one of the seats, since no read
   follows those seats. That holds also while the walk reads a later
   seat, whose read goes on, and the walk comes back to the earlier seats
   before it can end. A read that waits on the task side (runRefRead)
   reads on its own once the task side no longer reads its arguments, as
   when the window lets the task go before the task side answered. The
   read stops once the window's own read of the task has answered. */
function syncRefRead() {
  const read = refRead
  const accessMoved = refAccessMoved
  refAccessMoved = false
  if (!read || !parts) return
  const t = read.task?.uuid
  if (t && watchedComments === t && sectionAnswers.issue === t && sectionAnswers.task !== null) {
    if (read.args && parts.sideArgs('reference')) parts.stopSide('reference')
    read.args = null
    return
  }
  if (accessMoved && refWalks(read) && read.tried.size > 0) {
    // a walk that said unavailable goes on saying so while it reads again
    if (read.state === 'unavailable') read.rechecking = true
    read.tried.clear()
  }
  if (!read.args && !read.task && read.state !== 'resolved' && read.state !== 'unavailable') {
    const next = nextRefArgs(read)
    if (next && !taskSideReads(next)) runRefRead(read)
  }
  if (refWalkEnded(read)) {
    // a seat's read that runs goes on
    if (read.args ? !parts.sideArgs('reference') : nextRefArgs(read)) runRefRead(read)
    return
  }
  if (read.args && !parts.sideArgs('reference')) runRefRead(read)
}

/* The registered reference's state for the window (P.reference). */
function refStateNow(): TaskRefVM | null {
  const read = refRead
  return read && { ref: read.ref, state: read.state, task: read.task }
}

/* The unread summary's news in one transition, which arrived on socket
   connection `connection`. An answer is the summary as the badge and the
   bulk actions read it (P.inboxSummary), current while it is the running
   registry's latest on the newest connection. A failure drops the answer,
   so the badge shows no number, and Convex runs the query again when data
   it read changes and after a reconnect; opening the Inbox runs it again
   too (P.retryInboxSummary). It emits the Inbox's section when what the
   badge or the bulk actions show changed. */
function summaryNews(news: SideNews, connection: number) {
  const before = summaryView()
  if ('error' in news) {
    console.error('[qivo] unread summary subscription failed:', news.error)
    summaryFresh = false
    PLANNER.inboxSummary = { state: 'failed', answer: null, current: false }
  } else {
    summaryFresh = true
    summaryConnection = connection
    PLANNER.inboxSummary = {
      state: 'ok',
      answer: anchor(news.value as InboxSummaryAnswer),
      current: connection === latestConnection,
    }
  }
  const flags = deriveInboxFlags()
  if (flags || summaryView() !== before) emit('inbox')
}

/* The summary's state, whether it is current, and the count with its
   bounds, which the badge reads, as one string to compare. */
function summaryView(): string {
  const s = PLANNER.inboxSummary
  if (s.state !== 'ok') return s.state
  const a = s.answer
  return `ok:${s.current}:${a.unread_count}:${a.unread_more}:${a.complete}`
}

/** Sets P.canMarkAllRead and P.canRemoveRead from the unread summary
    (P.inboxSummary) and the store's seats. Both are true while the summary
    has no answer, since each action asks the server what it reaches first
    (messages.bulkReach). With an answer, each is true when a seat's flag
    is, flags that count messages about tasks the person can no longer see
    and about archived tasks too, as both actions reach them, or when the
    answer is not complete and leaves out a seat the store holds. A held
    answer that is not current still counts. Answers whether either
    changed. */
function deriveInboxFlags(): boolean {
  const summary = PLANNER.inboxSummary
  let mark = true
  let remove = true
  if (summary.state === 'ok') {
    const lines = summary.answer.seats
    const left =
      !summary.answer.complete &&
      [...myProfiles.keys()].some((org) => !lines.some((line) => line.org_id === org))
    mark = left || lines.some((line) => line.can_mark_all_read)
    remove = left || lines.some((line) => line.can_remove_read)
  }
  const changed = mark !== PLANNER.canMarkAllRead || remove !== PLANNER.canRemoveRead
  PLANNER.canMarkAllRead = mark
  PLANNER.canRemoveRead = remove
  return changed
}

/* The open task's inbox item's news in one transition, which arrived on
   socket connection `connection` (P.inboxItem). `building` says the seat's
   items are not complete yet, an answer's item is null for no item, a task
   the seat is not shown or a check a bound stopped, and an error, such as
   the refusal of a seat that is gone from the task's organization, is
   `failed`. None of those draws a New divider or sends a read, and the
   window's start stays pending through them. The first failure of a visit
   runs the item once more from a fresh subscription, which loads again,
   since Convex runs a failed query again only when data it read changes
   and after a reconnect. A second one stays failed, logged, and leaves the
   task unread, counted by the badge. A seat whose items are building needs
   no rerun, as the answer changes once they are ready. A news of a task
   the store no longer watches is dropped. It emits the task window's
   section. */
function itemNews(news: SideNews, connection: number) {
  const watched = threadWatched
  const held = PLANNER.inboxItem
  if (!watched || held?.task !== watched.task || held.org !== watched.org) return
  itemAnswers++
  const shown = { task: watched.task, org: watched.org }
  if ('error' in news) {
    itemFresh = false
    if (!itemRerun && parts?.rerunSide('item')) {
      itemRerun = true
      console.error('[qivo] inbox item subscription failed, running it once more:', news.error)
      PLANNER.inboxItem = { ...shown, state: 'loading', item: null, current: false }
    } else {
      console.error('[qivo] inbox item subscription failed:', news.error)
      PLANNER.inboxItem = { ...shown, state: 'failed', item: null, current: false }
    }
  } else {
    const answer = news.value as InboxItemAnswer
    itemFresh = true
    itemConnection = connection
    const current = connection === latestConnection
    PLANNER.inboxItem =
      answer.state === 'building'
        ? { ...shown, state: 'building', item: null, current }
        : { ...shown, state: 'ok', item: answer.item && anchor(answer.item), current }
  }
  emit('comments')
}

/* Marks the held summary and item answers not current once the socket's
   newest connection passed the one they arrived on, or the registry that
   brought them stopped (stopParts), and emits each section whose answer
   changed: after a reconnect every result arrives again, and the badge
   shows the held count as refreshing until it does. The registry learns
   of a new connection only with the new socket's first transition, so
   during an outage the held count passes as current until then. */
function staleInboxReads() {
  const summary = PLANNER.inboxSummary
  const summaryNow = summaryFresh && summaryConnection === latestConnection
  if (summary.state === 'ok' && summary.current !== summaryNow) {
    PLANNER.inboxSummary = { ...summary, current: summaryNow }
    emit('inbox')
  }
  const item = PLANNER.inboxItem
  const itemNow = itemFresh && itemConnection === latestConnection
  if (item && item.state !== 'loading' && item.state !== 'failed' && item.current !== itemNow) {
    PLANNER.inboxItem = { ...item, current: itemNow }
    emit('comments')
  }
}

/* What each side query's news goes to, with the socket connection the
   transition that brought it arrived on. */
const SIDE_NEWS: Record<SideName, (news: SideNews, connection: number) => void> = {
  thread: threadNews,
  history: historyNews,
  task: sectionNews('task'),
  links: sectionNews('links'),
  attachments: sectionNews('attachments'),
  reference: referenceNews,
  summary: summaryNews,
  item: itemNews,
  feed: feedNews,
}

/* The state of section side `side`, whose answer is `answer`. */
function sectionState(
  side: SectionSide,
  answer: { state: string } | typeof CREATING | null,
): SectionState {
  const failure = sectionFailure[side]
  if (failure !== 'none') return failure
  if (answer === null) return 'loading'
  return answer === CREATING || answer.state === 'ok' ? 'ready' : 'unavailable'
}

/* Task `uuid` as a row of a section, from `short`, the answer's row. */
function relatedTask(uuid: string, short: ShortRow): RelatedTaskVM {
  return {
    uuid,
    handle: handleFor(uuid, short.org_id, `${ISSUE_PREFIX}-${short.num}`),
    org: short.org_id,
    num: short.num,
    title: short.title,
    project: short.project_id,
    status: short.status,
    owner: taskOwnerId(short, short.has_subtasks),
    isGroup: short.has_subtasks,
    // a short group's leaves are not in the answer
    done: !short.has_subtasks && short.status === 'done',
    level: short.level,
    remaining: short.remaining_hours != null ? Number(short.remaining_hours) : undefined,
  }
}

/** Level `level` as a short row names it (convex/lib/taskWindow.ts
    ShortRow), or null for none or any other text. */
function levelOf(level: string | null | undefined): ShortRow['level'] | null {
  return level === 'lead' || level === 'user' || level === 'viewer' || level === 'admin'
    ? level
    : null
}

/* The watched task's Subtasks from its painted task answer, by number. */
function subtaskSection(answer: SectionAnswers['task']) {
  const state = sectionState('task', answer)
  const list: { rows: readonly ShortRow[]; complete: boolean } | null =
    answer === CREATING
      ? { rows: [], complete: true }
      : answer?.state === 'ok'
        ? answer.subtasks
        : null
  if (!list) return { state, rows: [], complete: false, delivered: answer !== null }
  const shown = [...list.rows]
    .map((short) => ({ id: short.id, num: short.num, row: relatedTask(short.id, short) }))
    .sort(byNumber)
    .map(({ row }) => row)
  return {
    state,
    rows: shown,
    complete: list.complete,
    delivered: true,
  }
}

/* The watched task `t`'s Linked tasks from the links answer, one row for
   each other task the answer names (lib/taskSections.ts linkViews). */
function linkSection(t: string, answer: SectionAnswers['links']) {
  const state = sectionState('links', answer)
  const list: Pick<LinksOk, 'links' | 'tasks' | 'complete'> | null =
    answer === CREATING
      ? { links: [], tasks: [], complete: true }
      : answer?.state === 'ok'
        ? answer
        : null
  if (!list)
    return {
      state,
      rows: [],
      complete: false,
      delivered: answer !== null,
    }
  const ends = new Map(list.tasks.map((row) => [row.id, row]))
  const shown = linkViews(t, list.links, (other) => ends.has(other)).flatMap((view) => {
    const end = ends.get(view.other)
    return end ? [{ ...relatedTask(view.other, end), type: view.type }] : []
  })
  return { state, rows: shown, complete: list.complete, delivered: true }
}

/* The watched task's Attachments from the attachments answer, oldest
   first. */
function attachmentSection(answer: SectionAnswers['attachments']) {
  const state = sectionState('attachments', answer)
  const list: Pick<AttachmentsOk, 'rows' | 'complete'> | null =
    answer === CREATING ? { rows: [], complete: true } : answer?.state === 'ok' ? answer : null
  if (!list)
    return {
      state,
      rows: [],
      complete: false,
      delivered: answer !== null,
      count: 0,
    }
  const all = [...list.rows].sort(byCreation)
  return {
    state,
    rows: all.filter((row) => !row.inline).map(shapeAttachment),
    complete: list.complete,
    delivered: true,
    count: all.filter((row) => row.dropped_at === undefined).length,
  }
}

/* The watched task's sections now, from their own answers, or null while
   no window shows them. A section without an answer yet says it loads. */
function sectionsNow(): TaskSectionsVM | null {
  const t = watchedComments
  if (!t || sectionOwners.size === 0) return null
  const answers =
    sectionAnswers.issue === t
      ? sectionAnswers
      : { issue: t, task: null, links: null, attachments: null }
  return {
    task: t,
    // the Subtasks of the answer the window shows, painted (paintedAnswer)
    subtasks: subtaskSection(shownAnswer(answers.task)),
    links: linkSection(t, answers.links),
    attachments: attachmentSection(answers.attachments),
  }
}

/* The watched task's answer `answer` as the window shows it: for an ok
   answer the painted one (paintedAnswer), with the person's own writes on
   their way, else the answer itself. */
function shownAnswer(answer: SectionAnswers['task']): SectionAnswers['task'] {
  return answer && answer !== CREATING && answer.state === 'ok'
    ? (paintedAnswer() ?? answer)
    : answer
}

/* The watched task as the window shows it from its own read
   (store/taskDetail.ts), with the person's own writes on it painted
   (paintedAnswer), or null unless its organization is known. Until the
   task side's first answer, the
   reference read's answer of the same task serves it (refRead), with that
   read's state, and stays out of the section answers, so no write takes
   it (answerTaskOf). */
function taskDetailNow(): TaskDetailVM | null {
  const t = watchedComments
  const org = watchedOrgOf()
  if (!t || !org) return null
  const answers = sectionAnswers.issue === t ? sectionAnswers : null
  const answer = answers ? shownAnswer(answers.task) : undefined
  const links = answers?.links
  const files = answers?.attachments
  const byRef =
    !answer && refRead?.answer?.task.id === t && refRead.answer.task.org_id === org ? refRead : null
  // the task side's failure, else the reference read's, while it serves
  const refFailure = byRef?.state === 'failed' || byRef?.state === 'retrying' ? byRef.state : 'none'
  const sideFailure = answers ? sectionFailure.task : 'none'
  return shapeTaskDetail({
    task: t,
    org,
    answer: byRef ? byRef.answer : answer === CREATING ? null : (answer ?? null),
    saving: !byRef && creatingShown(),
    failure: byRef && sideFailure === 'none' ? refFailure : sideFailure,
    links: links && links !== CREATING && links.state === 'ok' ? links : null,
    attachments: files && files !== CREATING && files.state === 'ok' ? files : null,
    handleNow: PLANNER.handleNow,
    related: (row) => relatedTask(row.id, row),
  })
}

/* The task detail of each creating answer that no window watched yet
   (creatingDetailOf), by that answer. */
const creatingDetails = new WeakMap<TaskOk, TaskDetailVM>()

/** The person's own new task `uuid` as a window shows it before it watches
    the task (P.taskDetail), from its creating answer (creatingAnswerOf)
    shaped as taskDetailNow shapes it once watched, saving, and the same
    object while that answer holds. The window's first render comes before
    its effect watches the task (P.watchComments), so it shows the task
    rather than a loading line. Null for a task that is no create of the person's
    own on its way, or that the server refused. */
function creatingDetailOf(uuid: string): TaskDetailVM | null {
  if (refusedCreates.has(uuid)) return null
  const answer = creatingAnswerOf(uuid)
  if (!answer) return null
  let detail = creatingDetails.get(answer)
  if (!detail) {
    detail = shapeTaskDetail({
      task: uuid,
      org: answer.task.org_id,
      answer,
      saving: true,
      failure: 'none',
      links: null,
      attachments: null,
      handleNow: PLANNER.handleNow,
      related: (row) => relatedTask(row.id, row),
    })
    creatingDetails.set(answer, detail)
  }
  return detail
}

/* Builds P.sections and P.detail again from the section answers and the
   rows on screen, keeping each old object while it holds the same data,
   after making the section sides run as the windows want them
   (syncSections). Answers whether either changed. */
function rebuildSections(): boolean {
  syncSections()
  const before = PLANNER.sections
  const detailBefore = PLANNER.detail
  const refBefore = PLANNER.reference
  PLANNER.sections = keep(before, sectionsNow())
  PLANNER.detail = keep(detailBefore, taskDetailNow())
  PLANNER.reference = keep(refBefore, refStateNow())
  drawnAnswer = PLANNER.detail ? paintedAnswer() : null
  syncWindowLoad()
  // The task can start naming an image already on screen in an editor
  // without a workspace update. Recheck the file when its rows change.
  inlineImages.retain(attachmentGate())
  return (
    PLANNER.sections !== before ||
    PLANNER.detail !== detailBefore ||
    PLANNER.reference !== refBefore
  )
}

/* Task `it`'s subtasks, links and attachment count as the cap checks
   before a write count them (lib/relationCandidates.ts subtaskBlock,
   lib/taskCaps.ts linkBlock and attachmentBlock): the model's own, or the
   task's complete section lists while a window shows them and they hold
   more. So a model that holds only part of a list disables more and never
   allows more. The server checks again. */
function capInputs(it: IssueVM) {
  const sections = PLANNER.sections?.task === it.uuid ? PLANNER.sections : null
  const whole = <R>(section: SectionVM<R> | undefined) => (section?.complete ? section.rows : [])
  const children = whole(sections?.subtasks).map((row) => row.handle)
  const links = whole(sections?.links)
  const attachments = sections?.attachments.complete ? sections.attachments.count : 0
  return {
    children: children.length > it.children.length ? children : it.children,
    links: links.length > it.links.length ? links : it.links,
    attachments: Math.max(attachments, it.attachmentCount),
  }
}

/* The attachment row `attId` that only the watched task's attachments
   answer holds, with the organization the sections watch, for minting a
   file the workspace does not hold (P.attachmentUrl, primeMint), or null.
   The lookup ends with the answers, when the sections stop or another task
   opens. */
function sectionAttachment(attId: string): { row: Row<'issue_attachments'>; org: string } | null {
  const answer = sectionAnswers.attachments
  const watched = sectionsWatched.attachments
  if (!watched || sectionAnswers.issue !== watched.task || answer === null) return null
  if (answer === CREATING || answer.state !== 'ok') return null
  const row = answer.rows.find((r) => r.id === attId)
  return row ? { row, org: watched.org } : null
}

/* The organization through which to mint attachment `attId` that the
   description of the task the window shows from its answer names
   (P.taskDetail, convex/lib/imageRefs.ts imageRefs), as on a phone's
   Activity tab, where no attachments answer runs, and for an archived
   task, whose attachments answer is unavailable, or null. files.mintUrls
   mints only a file of a task in that organization whose project the
   person can see, the gateway checks the same again, so the text can name
   no file the person could not open anyway. The lookup ends with the
   detail. Its mints go through the mint queue, and the description's
   images load through the inline image loader (attachmentLease). */
function detailAttachment(attId: string): { org: string } | null {
  const detail = PLANNER.detail
  const text = detail?.view?.description
  return text && imageRefs(text).has(attId.toLowerCase()) && detail ? { org: detail.org } : null
}

/* The server time of the workspace delivery the store took last, which
   snapshot trouble says what it shows as of (beginTrouble). */
let lastDeliveryAt: string | null = null
/* The one projectNav.targets read of each organization's first batch the
   task windows ask about for Link task's offer (P.watchEditsSomeProject),
   shared by every window that shows a task of that organization: how many
   windows hold it, its subscription while the page shows, and whether that
   batch holds a row, or 'asked' while it has no answer that says. */
type EditsSomeRead = {
  owners: number
  answer: boolean | 'asked'
  read: { token: string; stop: () => void } | null
  stop: () => void
}
const editsSome = new Map<string, EditsSomeRead>()

/** Notes a live delivery the store took, at server time `at`. */
function tookDelivery(at: string) {
  lastDeliveryAt = at
}
/* Draft-only uploads a discarded draft let go of while edits were paused
   (removeAttachment's deferWhilePaused), with the task each belongs to
   and its organization. The pause would refuse their delete, so it waits
   for the snapshot to recover (reapPausedUploads). A reload forgets them,
   and a later description save drops them a day after their upload, as it
   does a closed tab's leftovers (convex/model/descriptionImages.ts). */
const reapAfterPause = new Map<string, { task: string; org?: string }>()

/* Deletes the uploads reapAfterPause holds once edits resume, except one a
   description took meanwhile, which the server's description saves settle
   from then on. An upload goes while the window's own answer shows its
   task, unless its saved text names it, and once the window shows another
   task or none, in the organization kept with it, since only this
   session's draft ever held it and that draft let go of it. While the
   window shows the task from an answer that is not current, it stays for
   the server to drop. */
function reapPausedUploads() {
  // one pause can end while the other still holds
  if (snapshotTrouble || savePause()) return
  const ids = [...reapAfterPause]
  reapAfterPause.clear()
  for (const [id, { task, org }] of ids) {
    if (task !== watchedComments) {
      if (org) void PLANNER.removeAttachment(id, { task, org })
      continue
    }
    const shown = paintedAnswer()
    if (shown && !String(shown.task.description ?? '').includes(id))
      void PLANNER.removeAttachment(id, { task, org })
  }
}

/* What a click on a desktop notification runs: App's own way into the inbox,
   so the click asks before it closes a window with unsent text, as the Inbox
   button does, and the address follows only once the move goes ahead. A
   refused click adds no history entry. Null while no App is mounted. */
let inboxOpener: (() => void) | null = null

/** Sets what a click on a desktop notification runs (App's openInbox), or
    null to drop it. */
function setInboxOpener(open: (() => void) | null) {
  inboxOpener = open
}

/* The desktop alert client (lib/notificationFeed.ts) and this tab's part
   in its browser profile's alerts (lib/notificationLeader.ts), made at the
   first boot with a seat on a page with the Notification API
   (notificationsSupported), made again at the next boot after the server
   refused the session, and stopped at disposal and at a sign-out. */
let alerts: NotificationFeed | null = null
let leader: NotificationLeader | null = null

/** Starts the desktop alerts once: the feed client, with the store's feed
    watch, App's way into the Inbox (setInboxOpener) and the Convex client
    itself, which it calls by name, and the leader, which runs that client
    only while this tab leads its browser profile and owns the beat, the
    capability, the mode's watch and the session's end. The feed is a side
    of every registry (watchFeed) and the mode a live watch, both outside
    the visibility gate, so they run while the tab is hidden. A follower
    tab watches neither. A leader the server refused stopped for good, so
    the boot that follows, such as a sign-in in this page, starts them
    afresh. A leader whose sign-in stayed missing stands by instead, and
    leads again once the auth session says Convex confirmed the sign-in
    (onSignedIn). */
function startAlerts() {
  if (leader?.refused()) stopAlerts()
  if (alerts !== null || !notificationsSupported()) return
  const feed = createNotificationFeed({
    convex,
    watch: (after) => parts?.watchSide('feed', api.inbox.feed, { after }),
    unwatch: () => parts?.stopSide('feed'),
    notify: desktopNotify,
    openInbox: () => inboxOpener?.(),
  })
  alerts = feed
  const page = typeof window === 'undefined' ? null : window
  leader = startNotificationLeader({
    convex,
    feed,
    canNotify,
    watchCapability,
    watchSettings: (take) =>
      watchLive<{ delivery: Delivery }>(api.notifications.settings, {}, (result) =>
        take('value' in result ? result.value.delivery : null),
      ),
    watchSignIn: onSignedIn,
    name: leaderName(configuredConvexDeploymentUrl(), AUTH_STORAGE_PREFIX),
    locks: typeof navigator === 'undefined' ? null : (navigator.locks ?? null),
    openChannel:
      typeof BroadcastChannel === 'undefined' ? null : (name) => new BroadcastChannel(name),
    win: page,
    inputs: INPUTS,
    doc: typeof document === 'undefined' ? null : document,
    power: page?.qivoDesktop?.power ?? null,
    mirror: (state) => {
      if (page) page.__qivoNotify = state
    },
  })
}

/** Stops the desktop alerts, which send nothing more, the session's end
    included. */
function stopAlerts() {
  leader?.stop()
  leader = null
  alerts?.stop()
  alerts = null
}

/** Watches the feed again on fresh live parts with the floor the client
    holds, after Try again or a re-init. */
function watchFeed() {
  const after = alerts?.floor() ?? null
  if (after !== null) parts?.watchSide('feed', api.inbox.feed, { after })
}

/* The feed's news, for the desktop alert client; the transport hands out
   the server's answer as it came. */
function feedNews(news: SideNews, connection: number) {
  alerts?.receive(news as FeedNews, connection)
}

/* Issue keys are "QN-<num>": a fixed product prefix + the org-scoped number
   (0050). The prefix is deliberately NOT per-org data — an org-chosen key
   would be renameable, re-creating the dead-link problem org numbering
   exists to kill. URLs carry the lowercase form ("qn-482"); parsing is
   case-insensitive everywhere. */
export const ISSUE_PREFIX = 'QN'

/* "My view" (deviation #49) is a SCOPE, not a project row: the same three
   views over the projects this login reaches, narrowed to the tasks owned by
   me (the assignee, or the reviewer while the task waits In Review; #314),
   on ANY seat I hold (0081), not just the home profile. It rides in the
   app's `scope` state as this sentinel and switches views like any
   project scope. It names no project, so it has no lead, no
   settings page, no archive and nowhere to create, which is what
   `P.isMineScope` asks; `P.project('mine')` stays undefined, and every
   consumer goes through `P.scopeInfo`. It is the only such sentinel: the
   views have no scope over all projects, which the All projects directory
   (components/ProjectDirectory.tsx) and main Search serve instead. */
export const MINE_SCOPE = 'mine'

/* An issue's HANDLE is the string the whole client threads around — component
   props, `openIssue` state, activity/message targets, parent/children/link
   references, the URL's `i/<ref>` segment. It is the display key ("QN-482")
   for the HOME organization and the raw uuid for any foreign one, because
   issue numbers are per-org (0050) and a blended snapshot (0081) can hold
   two "QN-5" at once — a handle that collides opens the wrong task. The
   display key lives on `issue.key` and is what people READ; `issue.id` is
   the handle and is never rendered.
   Home-org behaviour is therefore byte-identical to before 0081 — every
   existing surface, drive and shared link keeps working — and only guest
   content (which no link predating 0081 can name) uses uuid handles. */
/* The handle of task `uuid` of organization `orgId`, display key `key`,
   while `home` is the home organization. */
const handleUnder = (home: string, uuid: string, orgId: string, key: string) =>
  orgId && orgId === home ? key : uuid
const handleFor = (uuid: string, orgId: string, key: string) =>
  handleUnder(HOME_ORG, uuid, orgId, key)

// Week indexes are UNBOUNDED offsets from TIMELINE_START (negative and past
// the prototype's 28 alike) — the roadmap's user-chosen window clips them
// visually, so out-of-window dates survive round trips instead of being
// corrupted by a drag-commit of a clamped position. Nothing bounds a week by
// `WEEKS` any more: the last thing that did was `snapToWeek`, the pickers'
// clamped rounding, and it went with the fixed viewport it belonged to. The
// constant stays in dates.ts as the prototype grid's nominal span, which is
// all the date tests still want it for — it is not part of the store's API.

const STATUSES = [
  {
    id: 'backlog',
    get name() {
      return tr('backlog')
    },
    tone: 'var(--status-backlog)',
  },
  {
    id: 'todo',
    get name() {
      return tr('todo')
    },
    tone: 'var(--status-todo)',
  },
  {
    id: 'progress',
    get name() {
      return tr('progress')
    },
    tone: 'var(--status-progress)',
  },
  {
    id: 'review',
    get name() {
      return tr('review')
    },
    tone: 'var(--status-review)',
  },
  {
    id: 'done',
    get name() {
      return tr('done')
    },
    tone: 'var(--status-done)',
  },
]
/* Rank is carried by the glyph — the number of bars — and by a lightness ramp
   down the text scale, not by four competing hues. Only `urgent` spends a hue,
   which is what makes it read as the exception it is meant to be. */
const PRIORITIES: Record<string, { id: string; name: string; rank: number; color: string }> = {
  urgent: {
    id: 'urgent',
    get name() {
      return tr('urgent')
    },
    rank: 0,
    color: 'var(--prio-urgent)',
  },
  high: {
    id: 'high',
    get name() {
      return tr('high')
    },
    rank: 1,
    color: 'var(--prio-high)',
  },
  medium: {
    id: 'medium',
    get name() {
      return tr('medium')
    },
    rank: 2,
    color: 'var(--prio-medium)',
  },
  low: {
    id: 'low',
    get name() {
      return tr('low')
    },
    rank: 3,
    color: 'var(--prio-low)',
  },
}
/* Milestones are always the one colour (deviation #29 dropped the per-milestone
   pick); the token moved it off blue, which the accent now owns alone.
   A token, not hex: the roadmap's guide line must now derive its translucency
   with color-mix() rather than by suffixing alpha onto a literal — a var()
   with two hex digits stuck on the end is not a colour at all. */
const MILESTONE_COLOR = 'var(--milestone)'

/* The periods, in days, the read message retention setting offers (0110).
   A profile is inserted without a retention, so the optimistic row predicts
   the server's DEFAULT_MESSAGE_RETENTION_DAYS, as it does for plannable
   hours. */
const MESSAGE_RETENTION_DAYS = [1, 7, 30, 90]

/* Sends messages.readItem for the item `target` names (P.readItem), with a
   read mark on its Inbox row (setInboxMark), and runs `confirmed` once the
   server accepted it and its paint settled, so `confirmed` may send
   another write. Answers false when the pause refuses it, with no mark. */
function sendItemRead(
  target: { org: string; task: string; through: number },
  quiet: boolean,
  confirmed?: () => void,
): boolean {
  if (refusePausedWrite(api.messages.readItem, quiet)) return false
  let accepted = false
  const mark = setInboxMark(target.org, target.task, { through: target.through, read: true })
  void send(
    api.messages.readItem,
    { org_id: target.org, issue_id: target.task, through: target.through },
    'none',
    {
      // the read that opening a task sends is not a change the person made
      about: { background: quiet },
      ...settlingMark(target.org, target.task, mark, {
        onOk: () => {
          accepted = true
        },
        onSettled: () => {
          if (accepted) confirmed?.()
        },
      }),
    },
  )
  return true
}

const updates = createPlannerUpdates()
/* Publishes `section` (updates.ts). In tests it first checks that the rows
   on screen are exactly what the layers paint (checkLayers). Inside
   together() the comments' and the Inbox's emits wait for its end
   (heldRepaint), where a workspace emit shows them too. */
const emit = (section?: Parameters<typeof updates.emit>[0]) => {
  if (heldRepaint && (section === 'comments' || section === 'inbox')) {
    heldRepaint[section] = true
    return
  }
  if (STRICT_LAYERS) checkLayers()
  if (!section || section === 'workspace') {
    lastShown = shownWorkspace()
    // what shows now is where the next comparison starts (sameShown)
    workspaceRows.checkpoint()
    // a workspace emit changes every section, the held ones too
    if (heldRepaint) heldRepaint.comments = heldRepaint.inbox = false
    if (heldSections) heldSections.comments = heldSections.inbox = false
  } else if (heldSections && (section === 'comments' || section === 'inbox'))
    heldSections[section] = false
  updates.emit(section)
}

/** What a workspace emit shows besides the workspace rows, which keep their
    own record (store/rowMap.ts rowsChanged): the watched thread's rows,
    every value rebuild() derives, Roadmap's undo history and whether a
    write waits, which its undo reads too (P.roadmapUndo). The layers'
    paints show in the rows. */
function shownWorkspace() {
  const P = PLANNER
  return {
    thread: [rows.comments, rows.threadEvents],
    derived: [
      P.gridEpoch,
      timelineStart.getTime(),
      P.TODAY_POS,
      P.TODAY_ISO,
      P.users,
      P.org,
      P.homeOrg,
      P.orgCreate,
      P.orgs,
      P.myProfileIds,
      P.teams,
      P.projectTags,
      P.comments,
      P.threadEvents,
      P.commentsEarlier,
      P.historyEarlier,
      P.commentsNewer,
      P.historyNewer,
      P.threadGap,
      P.pinnedComments,
      P.threadApart,
      P.sections,
      P.detail,
      P.reference,
      P.CURRENT_USER,
      P.contextVersion,
      // Roadmap's undo (P.roadmapUndo), which a task edit's answer ends
      roadmapVisit?.count ?? 0,
      !roadmapVisit || roadmapVisit.disabled,
    ],
    waiting: layers.waiting(),
  }
}
/* What the last workspace emit showed, or null before the first. */
let lastShown: ReturnType<typeof shownWorkspace> | null = null

/** Whether what shows now is what `a` showed: the same derived values
    (which rebuild keeps identical while their data is, stable.ts), rows
    holding the same data and the same answer to whether a write waits. The
    workspace rows compare only the keys changed since `a` (rowsChanged). */
function sameShown(a: ReturnType<typeof shownWorkspace>) {
  const b = shownWorkspace()
  return (
    a.waiting === b.waiting &&
    a.derived.every((value, i) => value === b.derived[i]) &&
    sameData(a.thread, b.thread) &&
    !workspaceRows.rowsChanged()
  )
}

/** Emits when whether a write waits changed since the last workspace emit,
    while a Roadmap visit records. Its Undo reads that (P.roadmapUndo busy),
    and no other view does. A write that paints nothing, such as a
    preference save, is sent and answered without a repaint, so without
    this the button would keep the state it had before. */
function showWaiting() {
  if (!roadmapVisit || roadmapVisit.disabled || !lastShown) return
  if (lastShown.waiting === layers.waiting()) return
  // inside together(), with the repaint at its end
  if (heldRepaint) heldRepaint.emit = true
  else emit()
}

export type { ToastTone }

/* The two window hooks the app hangs globally: App mounts showToast for the
   non-React layers (this store, imgActions), with dismissToast to take a
   keyed one away, and the store re-exposes itself
   as window.PLANNER for the verify drives (scripts/verify-*.mjs). A showToast
   call without a tone shows a success. A sticky toast stays until the person
   closes it, which calls its `onDismiss`, and one shown again with the same
   `key` replaces its text. */
declare global {
  interface Window {
    showToast?:
      | ((
          msg: string,
          tone?: ToastTone,
          opts?: Pick<Toast, 'sticky' | 'key' | 'onDismiss' | 'getText'>,
        ) => void)
      | null
    /** Takes away the toast shown with `key`, if one shows. */
    dismissToast?: ((key: string) => void) | null
    PLANNER?: unknown
  }
}

/* Store toasts are refusals and failures unless the caller names a tone. */
function toast(msg: string, tone: ToastTone = 'error') {
  window.showToast?.(msg, tone)
}

/** Toasts `limit`'s sentence and answers true when `value`, trimmed, is over
    it: the store's check before anything is painted, behind the field's
    own (components/LimitedField.tsx). */
function refuseOver(limit: Limit, value: string): boolean {
  if (!overText(limit, value.trim())) return false
  toast(limitSentence(limit))
  return true
}

/** Toasts `limit`'s sentence and answers true when `n` is not a whole
    number within it. */
function refuseOutside(limit: Limit, n: number): boolean {
  if (!outsideWhole(limit, n)) return false
  toast(limitSentence(limit))
  return true
}

/** The sentence the server would refuse a description or comment `text`
    with, trimmed as the server trims it: over `limit` (LIMITS.description or
    LIMITS.comment), or mentioning more people than LIMITS.mentions allows
    (lib/mentions.ts). Null when it may be sent. The editor and the store
    guards below share it, so a refused draft is kept. */
export function textRefusal(limit: Limit, text: string): string | null {
  const stored = trimMarkdown(text)
  if (overText(limit, stored)) return limitSentence(limit)
  if (tooManyMentions(stored)) return limitSentence(LIMITS.mentions)
  return null
}

/** Toasts textRefusal's sentence and answers true when the server would
    refuse `text`: the store's check before anything is painted. */
function refuseText(limit: Limit, text: string): boolean {
  const refusal = textRefusal(limit, text)
  if (refusal) toast(refusal)
  return refusal !== null
}

/* --- the write path ---------------------------------------------------------
   Every store write goes through send() or sendAwaited(), each with its own
   optimistic layer (store/layers.ts). The rows on screen are always built
   the same way: the server's rows of the last snapshot delivery painted
   (the base, store/workspaceBase.ts, which a repaint brings up to the
   newest delivery, rowMap.ts beginRepaint) and the watched thread (commentsSnap, olderComments, historySnap, olderEvents), then every live
   layer painted over them in order (repaint). So:

   - A refused write takes away only its own layer, and every other change
     stays on screen.
   - A delivery cannot erase a change still waiting for its answer, because
     the change paints again over the new rows, which hold it already or not.
   - An accepted write keeps its layer until a live delivery is known to
     hold it. Convex runs a delivery's listeners before the write that
     delivery holds resolves (lib/convexOrdering.test.ts), so a write
     accepted while the snapshot is current, with a delivery since it was
     sent, drops its layer at once. During snapshot trouble no delivery holds
     it, so it stays saved until the trouble ends, and so do comment writes
     while the thread fails.

   A delivery that arrives while a painted write waits is painted at the
   first of two moments (owe): when the last painted write answers, which
   covers the echo Convex sends for that write in the same task, or a 0 ms
   timer. So other people's changes show within one task, and an echo costs
   one repaint. Paints follow the rules in store/layers.ts. */
const layers = createLayers()
/* Whether the newest snapshot result was a live good delivery. Convex hands
   a delivery that holds a write to the listeners before the write resolves,
   so a write accepted while this holds, with a delivery since it was sent,
   is already in the newest delivery. */
let snapshotCurrent = false
/* Live good deliveries counted since the store started, of the snapshot, of
   the watched thread, of the views' reads (viewReads), of the watched
   task's own answer (taskDelivered) and of the milestone reads'
   answers (P.watchMilestones). A layer remembers them when it is sent. */
let snapshotDeliveries = 0
let threadDeliveries = 0
let viewDeliveries = 0
let detailDeliveries = 0
let milestoneDeliveries = 0
/** The delivery counters now, which a layer keeps when it is sent. */
const deliveryCounters = () => ({
  snapshot: snapshotDeliveries,
  thread: threadDeliveries,
  view: viewDeliveries,
  detail: detailDeliveries,
  milestones: milestoneDeliveries,
})
/* Whether the newest thread result was a live good delivery of the watched
   task, as snapshotCurrent is for the snapshot. */
let threadCurrent = false
/* Whether the newest result of the watched task's own answer was a good
   delivery of its subscription, and the connection it arrived on. A
   failure, a fresh subscription (watchSection) and a re-init of the parts
   (stopParts) clear it, and a reconnect moves latestConnection past it
   (detailCurrent). */
let detailFresh = false
let detailConnection = 0
/** Whether the newest result of the watched task's own answer was a live
    good delivery on the socket's newest connection, so a write accepted
    while this holds, with a delivery since it was sent, is in it. */
const detailCurrent = () => detailFresh && detailConnection === latestConnection
/* The parts whose anchor changed while a painted write waited, and the
   timer that paints them at the latest (owe). The sections merge the rows
   on screen with their answers (rebuildSections), and the watched task's
   own answer is painted with the layers' detail parts when they repaint
   (paintDetail); their answers wait with the rest, so one transition
   still renders once. */
const owed = { workspace: false, thread: false, sections: false, view: false }
let payTimer: ReturnType<typeof setTimeout> | null = null
let storeEpoch = 0
let demoDisposed = false

/* Tests check every emit against the layers (checkLayers) and freeze the
   anchors, so a paint or answer that writes into the server's rows throws. */
const STRICT_LAYERS = import.meta.env.MODE === 'test'

/** A delivered value as the store keeps it as an anchor: frozen copy in
    tests, the value itself otherwise. */
const anchor = <T>(value: T): T => (STRICT_LAYERS ? deepFreeze(structuredClone(value)) : value)

/** Rebuilds the rows of `parts` from their anchors and every live layer
    (paintRows), and shows them. A workspace repaint also tells new tasks'
    callers their final handle and ends trouble a recovering delivery held,
    and every repaint tells the callers of the person's new tasks on their
    way the reference a moved number gave them (renumberPending). */
function repaint(parts: {
  workspace?: boolean
  thread?: boolean
  sections?: boolean
  view?: boolean
}) {
  if (heldRepaint) {
    heldRepaint.workspace ||= !!parts.workspace
    heldRepaint.thread ||= !!parts.thread
    heldRepaint.sections ||= !!parts.sections
    heldRepaint.view ||= !!parts.view
    return
  }
  const workspace = !!parts.workspace
  const thread = !!parts.thread
  const sections = !!parts.sections
  const view = !!parts.view
  if (workspace) owed.workspace = false
  if (thread) owed.thread = false
  if (sections) owed.sections = false
  if (view) owed.view = false
  if (!owed.workspace && !owed.thread && !owed.sections && !owed.view && payTimer) {
    clearTimeout(payTimer)
    payTimer = null
  }
  paintRows(workspace, thread, view, sections)
  if (workspace) {
    rebuild()
    const models = reshapeViews()
    moveHandles(lastMoves)
    // a delivery that brings nothing new to the screen, such as a batch's
    // echo of rows a bulk inbox action painted already, renders nothing;
    // rebuild built the sections again too, which the comparison covers
    if (!lastShown || !sameShown(lastShown)) {
      emit()
      windowLoadNews = false
      // the emit showed the window's borrowed group facts too
      windowSpanMoved()
    } else {
      if (thread) emit('comments')
      if (models || view || viewReadsChanged) emit('views')
    }
    // either emit showed the views
    viewReadsChanged = false
    // after the emit: it may send (reapPausedUploads)
    endHeldRecovery()
  } else {
    if (thread || sections) {
      if (thread) rebuildComments()
      // an answer that changes no section, such as the task answer's rerun
      // after a description save, renders nothing
      const shown = sections && rebuildSections()
      if (thread || shown) emit('comments')
    }
    // only a repaint of the views shows what a read changed; a thread's or
    // the sections' leaves it for the views' paint still owed
    if (view) {
      if (reshapeViews() || viewReadsChanged) emit('views')
      viewReadsChanged = false
    }
  }
  // the projects the views' answers named, with the repaint of the
  // answers that named them
  nameWaiting()
  // what the window's delay reads besides its task shows with the
  // comments, an owner load or a group's facts from a view's row
  if (windowSpanMoved()) windowLoadNews = true
  if (windowLoadNews) {
    windowLoadNews = false
    emit('comments')
  }
  // a new task's reference follows the number the screen shows now
  tellPendingMoves()
}

/* The parts asked to repaint while together() runs its step, whether
   something outside the rows changed that a workspace emit shows (emit),
   and whether the comments' or the Inbox's section asked to emit, as the
   unread summary's and the inbox item's news do. */
let heldRepaint: {
  workspace: boolean
  thread: boolean
  sections: boolean
  view: boolean
  emit: boolean
  comments: boolean
  inbox: boolean
} | null = null
/* The section emits together() still owes while its repaint runs, each
   dropped once the repaint emitted it or the workspace (emit). */
let heldSections: { comments: boolean; inbox: boolean } | null = null

/** Runs `step`, which settles several layers, and repaints what they asked
    for once at its end. React renders after each emit, so one repaint per
    layer would render the screen once for each. The comments' and the
    Inbox's emits wait too, since a workspace emit at the end shows them,
    and each one it did not show goes out after it. */
function together(step: () => void) {
  if (heldRepaint) return step()
  heldRepaint = {
    workspace: false,
    thread: false,
    sections: false,
    view: false,
    emit: false,
    comments: false,
    inbox: false,
  }
  try {
    step()
  } finally {
    const parts = heldRepaint
    heldRepaint = null
    heldSections = { comments: parts.comments, inbox: parts.inbox }
    try {
      // a repaint shows the emit's change too, as one render
      if (parts.workspace || parts.thread || parts.sections || parts.view)
        repaint({
          workspace: parts.workspace || parts.emit,
          thread: parts.thread,
          sections: parts.sections,
          view: parts.view,
        })
      else if (parts.emit) emit()
    } finally {
      const left = heldSections
      heldSections = null
      if (left.comments) emit('comments')
      if (left.inbox) emit('inbox')
    }
  }
}

/** Builds the rows of the parts named from their anchors and paints every
    live layer over them, in order (layers.ordered), without showing them.
    The workspace rows start again from the server's, with the staged
    delivery applied (store/rowMap.ts beginRepaint), the views' rows from
    their reads' answers (store/viewRows.ts), the milestone reads' rows,
    which repaint with the views', from their answers
    (store/milestoneRows.ts), and with `detail` the watched task's own
    answer from its anchor (paintDetail). */
function paintRows(workspace: boolean, thread: boolean, view = false, detail = false) {
  if (detail) paintDetail()
  const painting = workspace && hasSnapshot
  if (painting) {
    workspaceRows.beginRepaint()
    adoptIdentity()
  }
  if (thread) buildThreadRows()
  if (view) {
    viewRows.beginPaint()
    milestoneRows.beginPaint()
  }
  workspaceRows.paint(() => {
    for (const layer of layers.ordered()) {
      // one paint that throws cannot keep every later delivery off the screen
      if (painting && layer.view.workspace) guarded(layer.view.workspace)
      const part = layer.view.thread
      if (thread && part && part.task === watchedComments) guarded(part.paint)
      if (view && layer.view.view) guarded(layer.view.view)
      if (view && layer.view.milestones) guarded(layer.view.milestones)
    }
  })
}

/* Faults the layer machinery caught (reportFault), kept in tests so the
   guard tests can show none happened. */
const faults: unknown[] = []

/** Logs `fault`, a defect the store caught so it cannot stop other work,
    and in tests keeps it for __layerProbe.faults(). */
function reportFault(fault: unknown) {
  console.error('[qivo] store fault:', fault)
  if (STRICT_LAYERS) faults.push(fault)
}

/** Runs `step`, reporting a throw (reportFault) instead of passing it on. */
function guarded(step: () => void) {
  try {
    step()
  } catch (fault) {
    reportFault(fault)
  }
}

/** Records that the anchor of `part` changed. It paints now when no painted
    write waits, else when the last one answers or a 0 ms timer fires. */
function owe(part: keyof typeof owed) {
  owed[part] = true
  if (!layers.paintedPending()) pay()
  else payTimer ??= setTimeout(pay, 0)
}

/* The projects each owner's answer names, waiting for the next repaint
   (nameAnswerProjects), and the owners named with the project cache: a
   view slot as `view:<slot>`, the task window as WINDOW_PROJECTS. */
const waitingNames = new Map<string, readonly string[]>()
const namedOwners = new Set<string>()
const WINDOW_PROJECTS = 'window'

/** Names the projects owner `owner`'s answer names with the project cache,
    or releases them with an empty list. A release goes at once; a naming
    waits for the next repaint (nameWaiting), so one transition's answers
    name their projects together and the cache reads them in as few
    chunks as it can. */
function nameAnswerProjects(owner: string, ids: readonly string[]) {
  if (ids.length === 0) {
    waitingNames.delete(owner)
    if (namedOwners.delete(owner)) projectCache.name(owner, [])
    return
  }
  waitingNames.set(owner, ids)
}

/** Names the projects slot `slot`'s answer names (nameAnswerProjects). */
const nameSlotProjects = (slot: ViewSlot, ids: readonly string[]) =>
  nameAnswerProjects(`view:${slot}`, ids)

/** Names the projects the answers named since the last repaint. */
function nameWaiting() {
  for (const [owner, ids] of waitingNames) {
    namedOwners.add(owner)
    projectCache.name(owner, ids)
  }
  waitingNames.clear()
}

/** The projects the task window's answers name: its task's, its parent's,
    its subtasks' and its linked tasks', each once, so the crumb, the
    related rows and the window's rights read their projects from the
    project cache. */
function windowProjects(): string[] {
  const ids: string[] = []
  const task = sectionAnswers.task
  if (task && task !== CREATING && (task.state === 'ok' || task.state === 'archived')) {
    ids.push(task.task.project_id)
    if (task.state === 'ok') {
      if (task.parent) ids.push(task.parent.project_id)
      for (const row of task.subtasks.rows) ids.push(row.project_id)
    }
  }
  const links = sectionAnswers.links
  if (links && links !== CREATING && links.state === 'ok')
    for (const row of links.tasks) ids.push(row.project_id)
  return [...new Set(ids)]
}

/** Paints the owed parts once. */
function pay() {
  if (payTimer) clearTimeout(payTimer)
  payTimer = null
  if (owed.workspace || owed.thread || owed.sections || owed.view) repaint({ ...owed })
}

/* ---- The task rows the open views' answers bring ----
   A view registers each read it shows here from an effect, with the
   arguments on screen, or none while its page or the tab is hidden: the
   Board its answer (P.watchBoard), the Overview its summary, its health
   table, Needs attention and Your work (P.watchOverview and the reads it
   registers beside, store/overviewLists.ts), and Team sync its agenda
   (P.watchSync). Each read names its query and the rows its answer brings
   (ViewQuery); the health table's brings none. The store
   subscribes, takes each result in the transition that brings it and keeps
   a read's rows (store/viewRows.ts) while it stops, until the view asks for
   other arguments or its page leaves (P.releaseView, P.releaseOverview,
   P.releaseSync).
   A stopped read's rows never stand in for a live read's, as a kept
   Overview's when it hides behind the Board of its scope: the live reads'
   copies of a task lead in lookups, writes and delays, their deliveries
   bring the stopped copies up to date, and they alone decide whether a
   write is held (viewPartHeld). The rows' paint waits with the
   workspace's while a painted write waits (owe), so one transition still
   renders once. */

/* Whether view `slot`'s read is subscribed: its rows lead, and a stopped
   read's copies follow them (store/viewRows.ts). */
const viewLive = (slot: ViewSlot) => (viewReads.get(slot)?.live ?? null) !== null

const viewRows = createViewRows(isoToWeek, viewLive)

/** An answer whose rows a read keeps as they were (ViewQuery `rows`). */
const KEEP_ROWS = Symbol('keep the rows')

/** What a view read subscribes, and the rows its answer brings: `rows`
    answers the rows of a value for the arguments `key` (JSON), null for a
    value that brings none (the read's rows go) or KEEP_ROWS for one whose
    rows stay as they were, as a Team sync meeting that stops fitting keeps
    its cards. A read without `rows`, such as the
    Overview's summary, holds no rows, and its deliveries hold no write.
    A milestone read's `milestones` answers the ask its arguments `key`
    make and the milestones a value brings (store/milestoneRows.ts), which
    hold the milestone writes the read's deliveries hold
    (milestoneNeeds). `keepsOnError` keeps the rows of a read that fails
    as KEEP_ROWS does, so its view can show its last answer under the
    failure, as Team sync keeps a meeting's cards with their unsent text.
    `keepsHeldOnError` keeps, as KEEP_ROWS does, only the rows of an answer
    held for other arguments (watchView `hold`) where the arguments asked
    fail, as an Overview list's failed Load more keeps the rows on screen
    while it reads them again (store/overviewLists.ts). Where that read
    fails too, while the failure before it is held, the rows go with the
    projects their answer named, as they would have gone had the read gone
    back without `hold`. */
type ViewQuery = {
  ref: FunctionReference<'query'>
  rows?: (value: unknown, key: string) => readonly ViewRow[] | null | typeof KEEP_ROWS
  milestones?: (value: unknown, key: string) => { ask: MilestoneAsk; take: MilestoneTake }
  keepsOnError?: boolean
  keepsHeldOnError?: true
  /** the rows of a value whose cards a view draws, by uuid, where it
      draws fewer than it brings: only their owners register with the
      owner-load cache for delays (reshapeViews), and the person's new
      tasks inserted into its rows (takesNew). Without it every row's
      owner does. */
  judged?: (value: unknown) => ReadonlySet<string> | null
  /** whether the person's own new tasks go into the read's rows until
      their create answers, or until a read behind a reconnect delivers
      again (newTaskParts, newTaskViewPaint), as for a view whose join shows
      the person's own changed tasks where its answer does not
      (P.ownOnScreen): the Board's and the Roadmap's */
  takesNew?: true
  /** the projects a value names, which the store names with the project
      cache under the slot (nameSlotProjects), so a row, a flag, a label or
      a group heading reads its name and the caller's level from the cache,
      the store's only source of projects; none for a value that names
      none. A slot whose read stops, as a kept page's that hides,
      releases them and names them again from its kept answer when it
      reads again (watchView) */
  projects?: (value: unknown) => readonly string[] | null
}

/** The project ids of `rows`, each once, in order. */
const projectsOf = (rows: readonly { project_id: string }[], more: readonly string[] = []) => [
  ...new Set([...rows.map((row) => row.project_id), ...more]),
]

/** The Board's read: an ok answer brings its rows and its parents, and
    names their projects, its held lanes and a project selection's
    sub-projects, which a refusal names too. */
const BOARD_QUERY: ViewQuery = {
  ref: api.tasks.board,
  takesNew: true,
  rows: (value) => {
    const answer = value as BoardAnswer
    return answer.state === 'ok' ? [...answer.rows, ...answer.parents] : null
  },
  projects: (value) => {
    const answer = value as BoardAnswer
    if (answer.state === 'ok')
      return projectsOf(
        [...answer.rows, ...answer.parents],
        [...answer.held_projects, ...(answer.projects ?? [])],
      )
    return answer.state === 'unavailable' ? null : (answer.projects ?? null)
  },
}

/** The Roadmap's read (tasks.roadmap): an ok answer brings its rows, the
    shown parents above them and the shown subtasks of its group rows, so
    a group's bar, stale fade and due mark read its family from the answer
    (views/roadmap/useRoadmapView.ts). Only its rows draw bars, so only
    their owners register for delays. */
const ROADMAP_QUERY: ViewQuery = {
  ref: api.tasks.roadmap,
  takesNew: true,
  rows: (value) => {
    const answer = value as RoadmapAnswer
    return answer.state === 'ok' ? [...answer.rows, ...answer.parents, ...answer.subtasks] : null
  },
  judged: (value) => {
    const answer = value as RoadmapAnswer
    return answer.state === 'ok' ? new Set(answer.rows.map((row) => row.id)) : null
  },
  projects: (value) => {
    const answer = value as RoadmapAnswer
    if (answer.state === 'ok')
      return projectsOf(
        [...answer.rows, ...answer.parents, ...answer.subtasks],
        [...(answer.projects ?? []), ...(answer.held_sub_projects ?? [])],
      )
    return answer.state === 'unavailable' ? null : (answer.projects ?? null)
  },
}

/** The Roadmap's dependency read (tasks.roadmapDependencies). It brings
    no rows, as the Overview's summary brings none: its slim rows are
    never drawn, and a write of a task only it holds paints nothing
    (P.moveDependencyTask). */
const DEPENDENCIES_QUERY: ViewQuery = { ref: api.tasks.roadmapDependencies }

/** The view slots of the Roadmap's two reads (P.watchRoadmap,
    P.watchRoadmapDependencies), and the owner-load cache's view key of
    its planning panel (P.watchPlanLoad). Team utilization's people
    register under the Roadmap's own slot (P.watchRoadmapTeam). */
export const ROADMAP_SLOT = 'roadmap'
const ROADMAP_DEPS_SLOT = 'roadmap:deps'
const PLAN_LOADS = 'roadmap:plan'
/** The two slots of the Roadmap's milestone reads, the shown range and a
    new window's on its way, which it alternates
    (views/roadmap/useRoadmapMilestones.ts) and P.releaseRoadmap forgets. */
export const ROADMAP_MILESTONE_SLOTS = ['milestones:roadmap:a', 'milestones:roadmap:b'] as const
/** The slots of the Overview's milestone reads: two for each section, the
    answer shown and a Load more's or a new base's on its way, which the
    section alternates (views/useMilestoneSection.ts). P.releaseOverview
    forgets them. */
export const OVERVIEW_MILESTONE_SLOTS = {
  upcoming: ['milestones:overview:upcoming:a', 'milestones:overview:upcoming:b'],
  past: ['milestones:overview:past:a', 'milestones:overview:past:b'],
} as const
/** The slots of the phone Roadmap agenda's milestone reads, two for each
    section as the Overview's (views/useScopeMilestones.ts), which
    P.releaseRoadmap forgets. */
export const AGENDA_MILESTONE_SLOTS = {
  upcoming: ['milestones:agenda:upcoming:a', 'milestones:agenda:upcoming:b'],
  past: ['milestones:agenda:past:a', 'milestones:agenda:past:b'],
} as const

/** The Overview's reads by query. The health table's rows are projects
    with figures, not tasks, so its answer brings no rows and holds no
    write; it names its rows' projects with the project cache, which give
    each row its organization (the leads it names) and its name, and lets
    them go after a failed Load more as the task lists do
    (keepsHeldOnError). Needs attention names the projects of its rows and
    of the health table its answer holds for a top-level project. */
const OVERVIEW_QUERIES: Record<OverviewQuery, ViewQuery> = {
  summary: { ref: api.overview.summary },
  health: {
    ref: api.overview.health,
    keepsHeldOnError: true,
    projects: (value) => {
      const answer = value as { state?: string; rows?: { project_id: string }[] }
      return answer.state === 'ok' && answer.rows ? answer.rows.map((r) => r.project_id) : null
    },
  },
  needs: {
    ref: api.overview.needs,
    keepsHeldOnError: true,
    rows: (value) => {
      const answer = value as NeedsAnswer
      return answer.state === 'ok' ? answer.rows.map(({ needs: _needs, ...row }) => row) : null
    },
    projects: (value) => {
      const answer = value as NeedsAnswer
      return answer.state === 'ok'
        ? projectsOf(
            answer.rows,
            answer.health?.rows.map((r) => r.project_id),
          )
        : null
    },
  },
  work: {
    ref: api.overview.work,
    keepsHeldOnError: true,
    rows: (value) => {
      const answer = value as WorkAnswer
      return answer.state === 'ok'
        ? WORK_GROUPS.flatMap((g) =>
            answer.groups[g].rows.map(({ needs: _needs, parent_title: _parent, ...row }) => row),
          )
        : null
    },
    projects: (value) => {
      const answer = value as WorkAnswer
      return answer.state === 'ok'
        ? projectsOf(WORK_GROUPS.flatMap((g) => answer.groups[g].rows))
        : null
    },
  },
}

/** The owner-load cache's view key of the people an organization Viewer's
    Team sync shows (P.watchSyncPeople). */
const SYNC_PEOPLE = 'sync:people'
/* The owner-load cache's view key of the Overview's Load this week. */
const OVERVIEW_PEOPLE = 'overview:people'

/** Team sync's read (convex/teamSync.ts agenda). An ok answer brings its
    rows, without the blockers and verdicts the page reads from the answer
    itself, as the Overview's Needs attention rows leave out what they need, its asks, its Done
    tasks and their shown parents. A meeting that stops fitting
    (over_ceiling, over_budget) and a read that fails keep the rows it last
    held, so the page shows that meeting with its cards' unsent text as no
    longer updating; unavailable takes them away at once, as access to the
    scope may have gone. */
const SYNC_QUERY: ViewQuery = {
  ref: api.teamSync.agenda,
  keepsOnError: true,
  rows: (value) => {
    const answer = value as AgendaAnswer
    if (answer.state === 'ok')
      return [
        ...answer.rows.map(({ blocked_by: _blocked, delay: _delay, ...row }) => row),
        ...answer.asks,
        ...answer.done,
        ...answer.parents,
      ]
    return answer.state === 'unavailable' ? null : KEEP_ROWS
  },
  // an ok agenda's rows, its sub-projects and their top-level projects,
  // which the notes' smaller scopes, a stale meeting's filter and the
  // cards' names read through the project cache
  projects: (value) => {
    const answer = value as AgendaAnswer
    if (answer.state !== 'ok') return null
    return projectsOf(
      [...answer.rows, ...answer.asks, ...answer.done, ...answer.parents],
      [...answer.sub_projects, ...answer.top_projects],
    )
  },
}

/** One view's read. */
type ViewRead = {
  /** what it subscribes and the rows its answer brings */
  query: ViewQuery
  /** the arguments' key the view asks for, null while it reads nothing */
  want: string | null
  /** which mounted view asked last: a leaving page's late cleanup must not
      stop the read of the page that took its place (P.watchBoard) */
  owner: number
  /** what the view's Try again counted when it last asked */
  attempt: number
  /** the key of the live subscription, and the way to stop it */
  live: string | null
  stop: (() => void) | null
  /** the last result, for the arguments `key`: a value or an error */
  held: { key: string; value?: unknown; error?: unknown } | null
  /** whether `held` came from the live subscription on the connection the
      socket holds now (latestConnection) */
  current: boolean
  connection: number
  /** whether the read held a value before, so a wait is a refresh */
  answered: boolean
  /** whether the view shows its cards' delays, which only then read the
      owner-load cache (the desktop Board does, the phone's list does not) */
  delays: boolean
  /** the view delivery count (viewDeliveries) at its last live delivery
      that took rows, 0 for none, which holds the writes sent before it */
  delivered: number
  /** whether its newest result kept the rows of an earlier one (KEEP_ROWS),
      so its rows may lack a write that result held: it holds none until a
      delivery takes rows again */
  behind: boolean
  /** the last result whose rows it took, for the arguments `key`, which a
      view that keeps its rows past a refusal or a failure shows under it
      (Team sync's stale meeting), and `until`, when it stopped being the
      live subscription's current result, the earliest of when its
      subscription stopped, when a reconnect left it to arrive again and
      when a refusal or a failure that kept its rows took its place, null
      while it is current; null once its rows went */
  fitted: { key: string; value: unknown; until: number | null } | null
  /** the rows whose owners register for delays (ViewQuery `judged`), null
      for every row */
  judged: ReadonlySet<string> | null
}
const viewReads = new Map<ViewSlot, ViewRead>()
/* The socket's newest connection count a view read's handler saw: after a
   reconnect Convex sends every result again, and none counts as current
   until it arrived again (store/liveParts.ts). */
let latestConnection = 0
/* Whether a view read changed what its view shows outside its rows, such
   as a failure, so the next view repaint renders it. */
let viewReadsChanged = false
/* The tasks each `view` paint changes (viewPaint). */
const viewPaintTasks = new WeakMap<Paint, ReadonlySet<string>>()
/* The views each `view` paint changes, where it changes only some views'
   rows, as a new task's insert (newTaskViewPaint): only those views' reads
   hold it (viewPartHeld). */
const viewPaintSlots = new WeakMap<Paint, ReadonlySet<ViewSlot>>()

/** A layer's `view` part, `paint`, which changes the views' rows of tasks
    `uuids` (store/layers.ts View), so a delivery of a read whose rows hold
    none of them does not hold it (viewPartHeld). */
function viewPaint(uuids: readonly string[], paint: Paint): Paint {
  viewPaintTasks.set(paint, new Set(uuids))
  return paint
}

/** Whether `read`'s rows hold the writes sent when the view deliveries
    counted `seen`: it is live, its newest result is a delivery on the
    socket's current connection since the send, and that delivery took its
    rows. */
const readHolds = (read: ViewRead, seen: number) =>
  read.live !== null &&
  read.current &&
  read.connection === latestConnection &&
  read.delivered > seen &&
  !read.behind

/** Whether the views' rows hold saved view part `paint` of a write sent
    when the view deliveries counted `seen`: each read whose rows hold a
    copy of a task it changes holds the write (readHolds). Convex delivers
    what a write changed before the write resolves
    (lib/convexOrdering.test.ts), so a write accepted then is in those
    deliveries (settleAccepted). A read stopped with its rows kept, as a
    hidden tab's or a kept page's, holds nothing until it reads again,
    except where a live read holds each of its copies of the tasks. Then
    the live read decides. Team sync keeps its last agenda until it reads
    again (store/viewRows.ts take). A read whose rows hold none of the tasks, or
    that brings no rows, such as the Overview's summary, holds nothing
    either way. A part no read holds rows for paints nothing, so nothing is
    left to hold. A part that paints only some views (viewPaintSlots) is
    held by those views' reads alone. */
function viewPartHeld(paint: Paint, seen: number): boolean {
  const tasks = viewPaintTasks.get(paint)
  const only = viewPaintSlots.get(paint)
  for (const [slot, read] of viewReads) {
    if (only && !only.has(slot)) continue
    const rows = viewRows.rowsOf(slot)
    if (!rows || !read.query.rows) continue
    const copies = tasks ? [...tasks].filter((uuid) => rows.has(uuid)) : null
    if (copies?.length === 0) continue
    if (read.live === null && copies?.every((uuid) => viewRows.liveHolds(uuid))) continue
    if (!readHolds(read, seen)) return false
  }
  return true
}

/** Drops every saved view part the views' rows hold now (viewPartHeld). */
const dropHeldViewParts = () =>
  layers.dropSavedIf(
    'view',
    (layer) => !!layer.view.view && viewPartHeld(layer.view.view, layer.seen.view),
  )

/* Whether the Overview's lists take the reads' news in once the transition
   that brought it is over (settleOverview). */
let overviewSettling = false

/** Has the Overview's lists take their reads' news in once every view read
    of the transition that brought it took its result: the store hears each
    read's result on its own (syncViewRead), and a batch that took its
    answer before a neighbour's answer told that the neighbour splits would
    show a row that moved between them twice (store/overviewLists.ts). */
function settleOverview() {
  if (overviewSettling) return
  overviewSettling = true
  const epoch = storeEpoch
  queueMicrotask(() => {
    overviewSettling = false
    if (epoch === storeEpoch) overviewStep(() => overview.settle())
  })
}

/** Marks view read `read`'s last result whose rows it took as no longer
    the current one from now (ViewRead fitted `until`), keeping an earlier
    mark, so a view that shows it later says when it stopped updating. */
function fittedStops(read: ViewRead) {
  if (read.fitted && read.fitted.until === null) read.fitted = { ...read.fitted, until: Date.now() }
}

/** Takes view `slot`'s result of its live subscription `token`: its rows
    become the view's anchor, a delivery that brings rows holds the writes
    it changed (dropHeldViewParts), the Overview's lists take it in once the
    transition is over (settleOverview), and the views repaint when the
    waiting writes allow. */
function takeViewResult(slot: ViewSlot, read: ViewRead, key: string, token: string) {
  let next: NonNullable<ViewRead['held']>
  try {
    const value = live.read(token)
    if (value === undefined) return
    next = { key, value: anchor(value) }
  } catch (error) {
    next = { key, error }
  }
  together(() => {
    // a failure while the read holds the failure of other arguments, as
    // after an Overview list's failed Load more the read back to the rows
    // on screen fails too (ViewQuery keepsHeldOnError)
    const failedBack =
      !!read.query.keepsHeldOnError &&
      next.error !== undefined &&
      read.held?.error !== undefined &&
      read.held.key !== key
    read.held = next
    read.current = true
    read.connection = latestConnection
    if (next.value !== undefined) read.answered = true
    const take = read.query.rows
    const keepsOnError =
      read.query.keepsOnError ||
      (read.query.keepsHeldOnError && read.fitted !== null && read.fitted.key !== key)
    const rows =
      take && next.value !== undefined
        ? take(next.value, key)
        : next.error !== undefined && keepsOnError
          ? KEEP_ROWS
          : null
    if (take && rows === KEEP_ROWS) {
      read.behind = true
      // a refusal or a failure that keeps the rows ends their result's run
      fittedStops(read)
    } else if (take && rows !== KEEP_ROWS) {
      if (rows) viewRows.take(slot, rows)
      else viewRows.release(slot)
      // another person's task may hold a new task's preview number now
      if (rows) renumberPending()
      read.fitted = rows ? { key, value: next.value, until: null } : null
      read.judged = rows ? (read.query.judged?.(next.value) ?? null) : null
      read.delivered = ++viewDeliveries
      read.behind = false
      dropHeldViewParts()
    }
    // the projects an answer names, named with the next repaint; a failure
    // keeps the last answer's, except where it lets the rows a hold back
    // kept go, as the arguments it asked without that hold would have
    const named = read.query.projects
    if (named && next.value !== undefined) nameSlotProjects(slot, named(next.value) ?? [])
    else if (named && failedBack && rows !== KEEP_ROWS) nameSlotProjects(slot, [])
    // a milestone read's answer is its anchor; a failure keeps the last
    // one, which the view shows under its note (P.milestoneRead)
    const milestones = read.query.milestones
    if (milestones && next.value !== undefined) {
      const { ask, take: answer } = milestones(next.value, key)
      milestoneRows.take(slot, key, ask, answer)
      read.delivered = ++milestoneDeliveries
      dropHeldMilestoneParts()
    }
    viewReadsChanged = true
    if (overview.owns(slot)) settleOverview()
    owe('view')
  })
}

/** Brings view `slot`'s subscription in line with what it asks for. */
function syncViewRead(slot: ViewSlot) {
  const read = viewReads.get(slot)
  if (!read) return
  if (read.live !== null && read.live !== read.want) {
    read.stop?.()
    read.stop = null
    read.live = null
    read.current = false
    fittedStops(read)
  }
  if (read.want === null || read.live !== null) return
  const key = read.want
  const watch = live.watch(read.query.ref, JSON.parse(key) as Record<string, Value>)
  read.live = key
  read.current = false
  const stopTransitions = live.onTransition(
    (transition) => {
      latestConnection = Math.max(latestConnection, transition.connection)
      // a reconnect leaves the read's result to arrive again, so from now
      // it is not current (viewRead)
      if (read.live === key && read.current && read.connection < latestConnection) fittedStops(read)
      if (read.live === key && transition.tokens.has(watch.token))
        takeViewResult(slot, read, key, watch.token)
    },
    { view: true },
  )
  read.stop = () => {
    stopTransitions()
    watch.stop()
  }
  if (watch.joined) takeViewResult(slot, read, key, watch.token)
}

/** Forgets view `slot`'s rows, its owners' loads and what its read held,
    and repaints the views when it held any, such as a failure Try again
    leaves on a read that kept no answer (watchView), so the view shows its
    wait at once. A milestone read's Retry keeps its last answer
    (`keepMilestones`), as the view keeps the person's draft over it
    (P.milestoneRead). */
function releaseViewRows(slot: ViewSlot, keepMilestones = false) {
  const read = viewReads.get(slot)
  const held = !!read?.held
  // a milestone read's Retry keeps its last answer, and with it its projects
  if (!keepMilestones) nameSlotProjects(slot, [])
  if (read) {
    read.held = null
    read.behind = false
    read.fitted = null
    read.judged = null
  }
  slotDelayOwners.delete(slot)
  ownerLoads.release(slot)
  const rows = viewRows.holds(slot)
  if (rows) {
    viewRows.release(slot)
    // a write whose tasks only these rows held has none left to hold
    dropHeldViewParts()
  }
  const milestones = !keepMilestones && milestoneRows.holds(slot)
  if (milestones) releaseMilestoneRows(slot)
  if (!rows && !held && !milestones) return
  viewReadsChanged = true
  owe('view')
}

/**
 * Registers view `slot`'s read of `query` for the arguments `key`, JSON in
 * a fixed key order, or none with null, as the view's effect runs: the
 * rules of P.watchBoard, which every view read follows. Another query or
 * other arguments, or a new `attempt`, drop what the read held. Other
 * arguments the held answer may stand in for (`hold`) keep that answer and
 * its rows, never as current, until the answer for `key` replaces them: a
 * text filter that only narrows the Board's (views/board/useBoardView.ts
 * narrowsText), the same Team sync meeting on a new day or week grid
 * (P.watchSync), and an Overview list's Load more, its Retry and the read
 * back to the rows shown after a failed Load more, whose failure kept them
 * (ViewQuery keepsHeldOnError) (store/overviewLists.ts). The view decides
 * when it holds; the store keeps one rule.
 * A new `attempt` on a read that keeps its rows past a failure
 * (ViewQuery keepsOnError) and still holds the last answer whose rows it
 * took (ViewRead fitted) asks afresh without dropping anything. The held
 * result, that answer, its rows and whether it is behind stay, not
 * current, until the attempt's result replaces them as any result does.
 * So Team sync's Try again keeps a stale meeting's cards with their
 * unsent text. A new attempt on any other read drops what it held, so the
 * view shows its wait at once, except that a milestone read's Retry keeps
 * its last answer (releaseViewRows `keepMilestones`).
 */
function watchView(
  slot: ViewSlot,
  query: ViewQuery,
  key: string | null,
  attempt = 0,
  owner = 0,
  delays = true,
  hold = false,
) {
  let read = viewReads.get(slot)
  if (read && key === null && read.owner !== owner) return
  if (!read) {
    read = {
      query,
      want: null,
      owner,
      attempt,
      live: null,
      stop: null,
      held: null,
      current: false,
      connection: 0,
      answered: false,
      delays,
      delivered: 0,
      behind: false,
      fitted: null,
      judged: null,
    }
    viewReads.set(slot, read)
  }
  if (key !== null) read.delays = delays
  if (key !== null && read.owner !== owner) {
    // another mounted view takes the read over, with its own Try again
    read.owner = owner
    read.attempt = attempt
  }
  const retry = attempt !== read.attempt
  read.attempt = attempt
  const other =
    key !== null && (read.query !== query || (read.held !== null && read.held.key !== key && !hold))
  if (key !== null && (retry || other)) {
    // a new attempt keeps the answer a read that keeps its rows still shows
    const keeps = !other && !!read.query.keepsOnError && read.fitted !== null
    read.stop?.()
    read.stop = null
    read.live = null
    read.current = false
    read.query = query
    if (keeps) {
      fittedStops(read)
      // the view shows the kept answer as waiting for the attempt's
      viewReadsChanged = true
      owe('view')
    } else releaseViewRows(slot, retry && !other && !!query.milestones)
  }
  if (read.want === key && !retry && !other) return
  const wasLive = read.live !== null
  read.want = key
  syncViewRead(slot)
  // a view whose read stops, as a kept page that hides, lets its projects
  // go with its read, so the project cache stops reading them, and names
  // them again from the answer it kept as it reads again, so the cache
  // reads them at once rather than after the view's next answer. A view
  // effect's cleanup stops the read and its next run may start it again
  // in the same pass, as a narrower Board filter or a Roadmap pan does, so
  // the release waits for the pass and is dropped once the slot reads again
  const named = read.query.projects
  if (named && wasLive && read.live === null) {
    const stopped = read
    queueMicrotask(() => {
      if (viewReads.get(slot) === stopped && stopped.live === null) nameSlotProjects(slot, [])
    })
  } else if (named && !wasLive && read.live !== null && read.held?.value !== undefined) {
    nameSlotProjects(slot, named(read.held.value) ?? [])
    // the part painted every delivery it took, so nothing waits for it
    if (!owed.workspace) nameWaiting()
  }
  // a view whose read stops keeps its owners' loads without reading them
  ownerLoads.setLive(slot, key !== null)
  // which view's copies of a task lead follows which reads are live
  // (store/viewRows.ts), so the views repaint where another view holds rows
  if (wasLive !== (read.live !== null) && viewRows.holds(slot) && viewRows.shared()) {
    viewReadsChanged = true
    owe('view')
  }
  // a read that stops lends the window's delay no group's facts
  // (windowSpanRow), which the repaint shows
  else if (wasLive && read.live === null && windowSpanShown !== null) owe('view')
}

/** What view `slot`'s read holds: the arguments' key its result answers
    (null for none), its value or error, whether it is the live
    subscription's on the current connection, whether the read held a
    value before, so a wait is a refresh, and the last result whose rows it
    took (ViewRead fitted). */
function viewRead(slot: ViewSlot) {
  const read = viewReads.get(slot)
  const held = read?.held ?? null
  return {
    key: held?.key ?? null,
    ...(held && 'value' in held ? { value: held.value } : {}),
    ...(held && 'error' in held ? { error: held.error } : {}),
    current:
      !!read && read.current && read.live === held?.key && read.connection === latestConnection,
    answered: !!read?.answered,
    fitted: read?.fitted ?? null,
  }
}

/** Forgets view `slot`'s read and rows: its page left. */
function releaseView(slot: ViewSlot) {
  const read = viewReads.get(slot)
  if (!read) return
  read.want = null
  syncViewRead(slot)
  releaseViewRows(slot)
  viewReads.delete(slot)
}

/* The Overview's reads, over the view reads (store/overviewLists.ts). */
const overview = createOverviewReads({
  watch: (slot, query, key, attempt, hold) =>
    watchView(slot, OVERVIEW_QUERIES[query], key, attempt, 0, false, hold),
  read: viewRead,
  release: releaseView,
})

/* What runs before a page of the Overview goes (P.beforeOverviewRelease). */
const beforeOverviewRelease = new Set<() => void>()

function runBeforeOverviewRelease() {
  const writes = [...beforeOverviewRelease]
  beforeOverviewRelease.clear()
  for (const write of writes) write()
}

/** Runs `step`, an action on the Overview's reads, and shows what it
    changed in one repaint of the views. */
function overviewStep(step: () => void) {
  together(() => {
    step()
    viewReadsChanged = true
    owe('view')
  })
}

/* ---- The milestone reads ----
   A view registers each milestone read it shows here from an effect, by
   slot, with the arguments on screen, or none while its page or the tab is
   hidden (P.watchMilestones): the Milestones window opened on a milestone
   its `get` ('milestone:open'), the `get` of an editor whose milestone no
   section shows ('milestone:kept') and its Upcoming and Past sections,
   one live read each and a Load more's on its way
   ('milestones:window:upcoming:<n>', 'milestones:window:past:<n>',
   views/useMilestoneSection.ts), Team sync's opening its next
   milestone and the milestones of this week and next
   ('milestones:sync-next', 'milestones:sync-ahead'), the Roadmap's
   flags for the weeks on screen, the shown range and a new window's on
   its way under two fixed slots it alternates
   (ROADMAP_MILESTONE_SLOTS, views/roadmap/useRoadmapMilestones.ts), the
   Overview's Upcoming and Past, each on two fixed slots it alternates, and
   its next milestone's one-row read while Upcoming moved on
   (OVERVIEW_MILESTONE_SLOTS, views/useScopeMilestones.ts), and
   the phone Roadmap agenda's Upcoming and Past on slots of their own
   (AGENDA_MILESTONE_SLOTS, views/useScopeMilestones.ts, which the
   Roadmap holds). A kept
   page's reads only stop while it hides, and P.releaseOverview and
   P.releaseRoadmap forget them once App no longer keeps the page. My
   view's sections read with `mine` and name no projects; the server
   lists the projects in its answer, which the paints read. Each
   is a view read
   (watchView), with its owner, attempt, key, connection and the answer it
   keeps while it stops, and its answer's milestones are the read's anchor
   in milestoneRows. They are the store's only milestones, since no
   workspace part sends one, so every milestone the app shows,
   edits or names comes from them. Every
   live layer's `milestones` part paints every copy of a milestone it
   changes there, and a delivery of each read that holds a copy holds the
   write, so a person's rename shows in every read at once and stays until
   the reads show it. Once the server accepted it, a part paints only the
   reads that have not delivered it yet (milestoneNeeds), so a read that
   holds it shows its own deliveries while a hidden page's stopped read
   keeps it. The answers repaint with the views and never join the
   workspace's context (P.contextVersion). */

/** The most projects one milestone read names, the store's copy of
    convex/lib/limits.ts MILESTONE_READ_PROJECTS, which tests lower. A read
    of more top-level projects asks nothing (P.watchMilestones). */
export const MILESTONE_READS = { projects: MILESTONE_READ_PROJECTS }

/** The reasons of the milestone reads' refusals that the view shows in the
    server's words: a read whose projects need more reads than one request
    allows (convex/model/milestones.ts MILESTONE_READ_TOO_LARGE), and an
    access check a bound of the person's own reads stopped
    (convex/lib/access.ts ACCESS_UNCHECKED). */
const MILESTONE_REFUSALS = new Set(['milestone_read_too_large', 'access_unchecked'])

/** The reason of the refusal of a `mine` read whose person's work lies in
    more top-level projects than one read names (convex/model/milestones.ts
    MILESTONE_TOO_MANY), which P.milestoneRead answers as too_many, as for
    a view that names more. */
const MILESTONE_TOO_MANY = 'milestone_too_many'

/* The slots whose last ask named more top-level projects than
   MILESTONE_READS.projects, which read nothing. */
const milestonesTooMany = new Set<ViewSlot>()

/** What a milestone paint changes, for whether a read's delivery holds it
    (milestoneNeeds): the milestones it edits or hides, the top-level
    projects whose milestones it hides, and the rows it puts in place, a
    create's or an edit's row as the write leaves it. */
type MilestoneMarks = {
  ids?: readonly string[]
  projects?: readonly string[]
  rows?: readonly MilestoneRow[]
}
const milestonePaintMarks = new WeakMap<Paint, MilestoneMarks>()

/** A layer's `milestones` part, `paint`, which changes what `marks` names
    (milestoneNeeds). */
function milestonePaint(marks: MilestoneMarks, paint: Paint): Paint {
  milestonePaintMarks.set(paint, marks)
  return paint
}

/* The milestone reads' rows: a sub-project stands for its top-level
   project, as the server folds the projects a read names. Only the reads'
   own answers tell which rows a read is known to lack
   (store/milestoneRows.ts coversRow). */
const milestoneRows = createMilestoneRows({
  // a sub-project whose parent the project cache has not answered stands
  // for itself, so a paint reaches that read once the cache answers, never
  // a wrong read
  topOf: (id) => PLANNER.project(id)?.parent ?? id,
  live: viewLive,
})

/** Whether read `slot`'s answer holds what `marks` changes: a copy of one
    of its milestones or a milestone of one of its projects, or a row the
    read would answer (store/milestoneRows.ts covers). */
function milestoneMarked(slot: ViewSlot, marks: MilestoneMarks): boolean {
  if (marks.ids?.some((id) => milestoneRows.anchorHas(slot, id))) return true
  if (marks.projects && milestoneRows.anchorHasProject(slot, new Set(marks.projects))) return true
  return marks.rows?.some((row) => milestoneRows.covers(slot, row)) ?? false
}

/** Whether stopped read `slot`'s copies of what `marks` changes follow a
    live read's deliveries (store/milestoneRows.ts take): its answer holds
    a copy of at least one of the milestones, a live read's answer holds
    each one it holds, and the write adds no milestone to it and takes no
    project's milestones out of it, which no delivery of another read
    brings it. */
function followsLive(slot: ViewSlot, marks: MilestoneMarks): boolean {
  const copies = marks.ids?.filter((id) => milestoneRows.anchorHas(slot, id)) ?? []
  if (!copies.length || !copies.every((id) => milestoneRows.liveHolds(id))) return false
  if (marks.projects && milestoneRows.anchorHasProject(slot, new Set(marks.projects))) return false
  return !marks.rows?.some(
    (row) => !milestoneRows.anchorHas(slot, row.id) && milestoneRows.covers(slot, row),
  )
}

/* The milestone reads each saved milestone part still paints, by part.
   From the server's acceptance on, these are only the reads whose answers
   held what its write changed and have not delivered it since, and the
   reads an earlier saved part on the same milestones still paints
   (milestoneNeeds). A read leaves its part's reads once it delivers the
   write, or its answer goes, and none ever joins them, so a read whose
   answer came after the write shows that answer as the server sent it. */
const milestoneScopes = new WeakMap<Paint, Set<ViewSlot>>()

/** A saved milestone part as milestoneNeeds weighs a later one against
    it: what it changes, and the reads it still paints. */
type SavedMilestones = { marks: MilestoneMarks | undefined; scope: ReadonlySet<ViewSlot> }

/** Whether two milestone paints change one milestone, or one changes a
    milestone of a project whose milestones the other takes out. */
function sameMilestones(a: MilestoneMarks, b: MilestoneMarks): boolean {
  const ids = (m: MilestoneMarks) => [...(m.ids ?? []), ...(m.rows ?? []).map((row) => row.id)]
  const theirs = new Set(ids(b))
  if (ids(a).some((id) => theirs.has(id))) return true
  const hides = (m: MilestoneMarks, other: MilestoneMarks) =>
    !!m.projects?.length &&
    (other.projects?.some((id) => m.projects?.includes(id)) ||
      other.rows?.some((row) => m.projects?.includes(row.project_id)))
  return !!(hides(a, b) || hides(b, a))
}

/** The saved milestone parts, in the order they paint, with the reads each
    one still paints. */
const savedMilestoneParts = (): SavedMilestones[] =>
  layers.ordered().flatMap((layer) => {
    const part = layer.view.milestones
    const scope = part && milestoneScopes.get(part)
    return layer.state === 'saved' && part && scope
      ? [{ marks: milestonePaintMarks.get(part), scope }]
      : []
  })

/** The milestone reads that still need saved milestone part `paint` of a
    write sent when their deliveries counted `seen`, of those `scope` names
    when the part has one: each read whose answer holds what the write
    changes (milestoneMarked) and whose newest result is not yet a live
    delivery on the socket's current connection since the send
    (readHolds), as viewPartHeld decides for the views' rows. A read
    stopped with such an answer kept, as a hidden page's, needs it until it
    reads again, except where its copies follow a live read's deliveries
    (followsLive): it then needs it only while one of the live reads does.
    A read that holds nothing of the write, as one whose answer came later
    or one released, needs none: Convex delivers what a write changed
    before the write resolves (lib/convexOrdering.test.ts). Every read that
    a part saved before it (`earlier`) on the same milestones still paints
    needs it too, so the later change shows over the earlier one there, as
    a move out of a hidden range after a move into it. */
function milestoneNeeds(
  paint: Paint,
  seen: number,
  earlier: readonly SavedMilestones[],
  scope?: ReadonlySet<ViewSlot>,
): Set<ViewSlot> {
  const marks = milestonePaintMarks.get(paint)
  const needs = new Set<ViewSlot>()
  const following: ViewSlot[] = []
  for (const [slot, read] of viewReads) {
    if (scope && !scope.has(slot)) continue
    if (!read.query.milestones || !milestoneRows.holds(slot)) continue
    if (marks && !milestoneMarked(slot, marks)) continue
    if (read.live === null && marks && followsLive(slot, marks)) following.push(slot)
    else if (!readHolds(read, seen)) needs.add(slot)
  }
  if ([...needs].some(viewLive)) for (const slot of following) needs.add(slot)
  for (const part of earlier)
    if (!marks || !part.marks || sameMilestones(marks, part.marks))
      for (const slot of part.scope)
        if (milestoneRows.holds(slot) && (!scope || scope.has(slot))) needs.add(slot)
  return needs
}

/** Saved milestone part `paint`, run on the reads `scope` names alone
    (store/milestoneRows.ts within), which dropHeldMilestoneParts
    narrows. */
function scopedMilestonePaint(paint: Paint, scope: Set<ViewSlot>): Paint {
  const scoped = () => milestoneRows.within(scope, paint)
  const marks = milestonePaintMarks.get(paint)
  if (marks) milestonePaintMarks.set(scoped, marks)
  milestoneScopes.set(scoped, scope)
  return scoped
}

/** Drops every saved milestone part that no milestone read needs any more
    (milestoneNeeds), and takes the reads that no longer need one out of
    the reads it paints, so they show their own answers from the next
    repaint on. Answers whether it dropped any. */
function dropHeldMilestoneParts(): boolean {
  const held = new Set<Layer>()
  const earlier: SavedMilestones[] = []
  for (const layer of layers.ordered()) {
    const part = layer.view.milestones
    if (layer.state !== 'saved' || !part) continue
    const scope = milestoneScopes.get(part)
    const needs = milestoneNeeds(part, layer.seen.milestones, earlier, scope)
    if (scope) for (const slot of scope) if (!needs.has(slot)) scope.delete(slot)
    if (needs.size === 0) held.add(layer)
    else earlier.push({ marks: milestonePaintMarks.get(part), scope: needs })
  }
  return held.size > 0 && layers.dropSavedIf('milestones', (layer) => held.has(layer))
}

/** Forgets milestone read `slot`'s answer, and the saved paints only it
    held. The caller repaints the views. */
function releaseMilestoneRows(slot: ViewSlot) {
  milestoneRows.release(slot)
  shapedMilestones.delete(slot)
  dropHeldMilestoneParts()
}

/** Whether `ask` names more top-level projects than one read names
    (MILESTONE_READS.projects), so the store asks nothing. */
const milestoneAskTooMany = (ask: MilestoneAsk) =>
  ask.kind !== 'get' && new Set(ask.projects).size > MILESTONE_READS.projects

/** The arguments of `ask` as its query takes them, as JSON in a fixed key
    order, with its projects once each and sorted, `mine` after them on a
    `mine` section ask (its projects empty), and its empty fields left out,
    so equal asks share one subscription and a `mine` ask and a named one
    never share an answer. */
function milestoneKey(ask: MilestoneAsk): string {
  const after = (at: MilestonePosition | undefined) =>
    at === undefined ? {} : { after: { week: at.week, key: at.key, id: at.id } }
  if (ask.kind === 'get') return JSON.stringify({ id: ask.id })
  const projects = [...new Set(ask.projects)].sort()
  if (ask.kind === 'between')
    return JSON.stringify({ projects, from: ask.from, to: ask.to, ...after(ask.after) })
  const search = ask.search?.trim() ? { search: ask.search } : {}
  return JSON.stringify({
    projects,
    ...(ask.mine ? { mine: true } : {}),
    from: ask.from,
    side: ask.side,
    ...search,
    ...after(ask.after),
    limit: ask.limit,
  })
}

/* The milestone queries' answers, as convex/milestones.ts gives them. */
type MilestoneBatchAnswer = {
  rows: MilestoneRow[]
  next: MilestonePosition | null
  stopped: string | null
  past?: boolean
  projects?: string[]
}
type MilestoneGetAnswer = {
  row: MilestoneRow
  project: MilestoneProject
  can_write: boolean
} | null

/** The milestone reads by kind: each answer brings its milestones as the
    read's anchor, and holds no task rows. */
const MILESTONE_QUERIES: Record<MilestoneAsk['kind'], ViewQuery> = {
  get: {
    ref: api.milestones.get,
    projects: (value) => {
      const got = value as MilestoneGetAnswer
      return got ? [got.project.id] : null
    },
    milestones: (value, key) => {
      const got = value as MilestoneGetAnswer
      const { id } = JSON.parse(key) as { id: string }
      return {
        ask: { kind: 'get', id },
        take: got
          ? {
              rows: [got.row],
              next: null,
              stopped: null,
              project: got.project,
              canWrite: got.can_write,
            }
          : { rows: [], next: null, stopped: null, project: null, canWrite: false },
      }
    },
  },
  section: {
    ref: api.milestones.section,
    projects: (value) => {
      const batch = value as MilestoneBatchAnswer
      return projectsOf(batch.rows, batch.projects ?? [])
    },
    milestones: (value, key) => {
      const batch = value as MilestoneBatchAnswer
      const args = JSON.parse(key) as Omit<Extract<MilestoneAsk, { kind: 'section' }>, 'kind'>
      return {
        ask: { kind: 'section', ...args },
        take: {
          rows: batch.rows,
          next: batch.next,
          stopped: batch.stopped,
          ...(batch.past === undefined ? {} : { past: batch.past }),
          // a `mine` answer's projects, which its paints read
          ...(args.mine && batch.projects ? { projects: batch.projects } : {}),
        },
      }
    },
  },
  between: {
    ref: api.milestones.between,
    projects: (value) => projectsOf((value as MilestoneBatchAnswer).rows),
    milestones: (value, key) => {
      const batch = value as MilestoneBatchAnswer
      const args = JSON.parse(key) as Omit<Extract<MilestoneAsk, { kind: 'between' }>, 'kind'>
      return {
        ask: { kind: 'between', ...args },
        take: { rows: batch.rows, next: batch.next, stopped: batch.stopped },
      }
    },
  },
}

/** What a milestone read shows, painted: its milestones as view models in
    the server's order, each one's stored name and day (an editor sends
    what it showed as the write's expected values), `next`, `stopped` and
    `past` as the answer gave them, a `past` a person's create of a past
    milestone made true, and for a `get` the project that stores its
    milestone and whether the person may change it. A `get` whose
    milestone a person's own delete took away, or the server answered null
    for, shows no milestone. */
export type MilestoneAnswer = {
  rows: readonly MilestoneVM[]
  stored: ReadonlyMap<string, { name: string; week: string }>
  next: MilestonePosition | null
  stopped: string | null
  past?: boolean
  project?: MilestoneProject | null
  canWrite?: boolean
}

/** What milestone read `slot` holds (P.milestoneRead):
    - `loading`, nothing for the arguments asked;
    - `too_many`, more top-level projects than one read names
      (MILESTONE_READS.projects), so nothing was asked, or a `mine` read the
      server refused for as many (MILESTONE_TOO_MANY), with no rows kept;
    - `refused`, a refusal the view shows in the server's words
      (MILESTONE_REFUSALS), with the answer kept from before, if any;
    - `failed`, any other error, which the view's Retry asks again, with
      the answer kept from before, if any;
    - `ok`, the answer, `current` when it is the live subscription's on
      the socket's current connection, else kept and refreshing. */
export type MilestoneRead =
  | { state: 'loading' }
  | { state: 'too_many' }
  | { state: 'refused'; reason: string; sentence: string; kept: MilestoneAnswer | null }
  | { state: 'failed'; kept: MilestoneAnswer | null }
  | { state: 'ok'; current: boolean; answer: MilestoneAnswer }

/* Each slot's answer as last shaped, so a read that shows the same rows
   keeps its objects (keepItems). */
const shapedMilestones = new Map<
  ViewSlot,
  { from: MilestonesShown; grid: number; answer: MilestoneAnswer }
>()

/** Milestone read `slot`'s answer as it shows, painted, or null: its rows
    and the rest of the answer they were painted from, never a newer
    anchor's `next`, `stopped` or project before a repaint paints it. */
function milestoneAnswer(slot: ViewSlot): MilestoneAnswer | null {
  const shown = milestoneRows.shownOf(slot)
  if (!shown) return null
  const { take } = shown
  const was = shapedMilestones.get(slot)
  if (
    was &&
    was.from.rows === shown.rows &&
    was.from.past === shown.past &&
    was.from.take === take &&
    was.grid === PLANNER.gridEpoch
  )
    return was.answer
  const answer: MilestoneAnswer = {
    rows: keepItems(was?.answer.rows ?? [], shown.rows.map(shapeMilestone)),
    stored: new Map(shown.rows.map((row) => [row.id, { name: row.name, week: row.week }])),
    next: take.next,
    stopped: take.stopped,
    ...(shown.past === undefined ? {} : { past: shown.past }),
    ...(take.project === undefined ? {} : { project: take.project, canWrite: !!take.canWrite }),
  }
  shapedMilestones.set(slot, { from: shown, grid: PLANNER.gridEpoch, answer })
  return answer
}

/** Milestone `id` as a milestone read shows it, a live read's first, or
    undefined while no read shows it. The writes take their row from here,
    since the reads hold the only milestones the store keeps. */
const milestoneOnScreen = (id: string): MilestoneRow | undefined => milestoneRows.row(id)

/** The organization of milestone `row`: the one a `get` answer named for
    it, else its project's from the project cache (orgOfProject), else none
    (''). */
const milestoneOrg = (row: MilestoneRow): string =>
  milestoneRows.orgOf(row.id) ?? orgOfProject(row.project_id)

/** The `milestones` part of an archive or delete of project `id`, which
    takes the milestones of a top-level project out of every milestone read.
    Milestones sit on top-level projects, so a sub-project's takes none. */
const hideProjectMilestones = (id: string): Paint =>
  milestonePaint({ projects: [id] }, () => milestoneRows.hideProjects(new Set([id])))

/* Whether view `slot`'s rows may stand in for the owner-load cache's spans
   of their tasks in a delay and in a person's work, which needs its read
   live and its newest result to have taken its rows, not kept them past a
   refusal or a failure (ViewRead `behind`) as Team sync's stale meeting
   does. A row of a task that a write of the person's own still waits on
   stands in from any view that holds it, live or stopped
   (viewWritesWaiting), as viewDelayCtx says. */
const viewLends = (slot: ViewSlot) => viewLive(slot) && !viewReads.get(slot)?.behind

/* Every view, for the rows a waiting write lends (viewDelayCtx). */
const anyView = () => true

/* No task, while no write waits (viewWritesWaiting). */
const NO_TASKS: ReadonlySet<string> = new Set()

/** The tasks, by uuid, that a write of the person's own paints in the
    views and the server has not answered yet, open or pending, as each such
    layer's `view` part names them (viewPaint). */
function viewWritesWaiting(): ReadonlySet<string> {
  if (!layers.paintedPending('view')) return NO_TASKS
  const out = new Set<string>()
  for (const layer of layers.ordered()) {
    if (layer.state === 'saved' || !layer.view.view) continue
    for (const uuid of viewPaintTasks.get(layer.view.view) ?? []) out.add(uuid)
  }
  return out
}

/** Whether view part `paint`, while its write waited, lent the delay
    context a row that no view lends otherwise (viewDelayCtx), a row of a
    task it changes that only views that do not lend hold, such as a kept
    Board's behind the Roadmap. */
function lentWhileWaiting(paint: Paint): boolean {
  for (const uuid of viewPaintTasks.get(paint) ?? [])
    if (!viewRows.liveHolds(uuid, viewLends) && viewRows.liveHolds(uuid, anyView)) return true
  return false
}

/** What judging a view's task reads from the store (store/viewDelay.ts),
    and with it what reconciling a person's work for
    Team utilization and the planning panel reads (ownerItemsCtx). The rows
    that stand in for the cache's spans of their tasks are those of the
    live reads whose newest result took its rows (viewLends). A stopped
    read's rows, as a kept Team sync's or Overview's behind the Board or a
    kept Board's behind the Roadmap, and the rows a live read kept past a
    refusal or a failure, as Team sync's stale meeting keeps, hear no
    change made since, so the cache's spans of those tasks, which stay live
    while some view reads their owner, are the newer. So a task such a read
    still holds counts at its hours now, and not at all once it is Done.

    A row of a task that a write of the person's own still waits on
    (viewWritesWaiting) is the exception. The write shows in every view's
    row of the task and maybe not yet in the cache's spans, so the row
    stands in from any view that holds it, after the lending views' rows,
    and its pending hours, dates, pause or owner count at once. Once the
    server answers, Convex has brought the cache's live spans up to date
    (lib/convexOrdering.test.ts), and such a view's row stands in no more
    (settleAccepted), though its paint stays until the view reads again.
    Which copies lead in lookups and which reads hold a write stay with the
    live reads (viewLive, viewPartHeld). */
const viewDelayCtx: ViewDelayCtx = {
  load: (org, owner) => ownerLoads.loadOf(org, owner),
  inView: (uuid) =>
    viewRows.liveHolds(uuid, viewLends) ||
    (viewWritesWaiting().has(uuid) && viewRows.liveHolds(uuid, anyView)),
  *viewRows() {
    const views = viewRows.views()
    for (const [slot, held] of views) {
      if (!viewLends(slot)) continue
      yield* held.values()
    }
    // then the other views' rows of the tasks a write waits on, so a
    // lending view's copy of such a task comes first
    const waiting = viewWritesWaiting()
    if (waiting.size === 0) return
    for (const [slot, held] of views) {
      if (viewLends(slot)) continue
      for (const uuid of waiting) {
        const row = held.get(uuid)
        if (row) yield row
      }
    }
  },
  capacity: (id) => ownerFacts(id).capacity,
  capacityWaits: (id) => ownerFacts(id).waits,
  projectLive: (id) => !!PLANNER.project(id),
  orgOf: (id) => ownerFacts(id).org,
}

/** What the delays know of an owner: their organization, '' for one the
    server's answer says is not there, undefined while the store cannot
    tell, and their plannable hours a week, undefined while unknown, with
    `waits` true while the face that brings them is on its way, so a
    verdict that reads them waits too rather than reading as unknown. */
type OwnerFacts = {
  org: string | undefined
  capacity: number | undefined
  waits: boolean
}

/** What the delays know of owner `id` (OwnerFacts), marking nothing
    (store/profileCache.ts look): for one of the signed-in
    person's own seats, which the root part sends, their organization and
    stored hours; else from the profile cache, for a face their
    organization and stored hours (an agent unbounded), for a picker's name
    alone their organization and, for an agent, an unbounded week, since a
    name is no week; for a person a current answer leaves out no
    organization ('') and the default week, as for any person the store did
    not hold before; and with nothing yet, neither. An unknown week `waits`
    while the face that brings it is on its way, and no longer once its
    read failed. The views name the owners whose delays they show
    (reshapeViews), so their faces load. */
function ownerFacts(id: string): OwnerFacts {
  const own = rows.profiles.get(id)
  if (own)
    return {
      org: own.org_id,
      capacity: plannableHoursOf({ plannableHours: own.plannable_hours ?? null, kind: own.kind }),
      waits: false,
    }
  const known = profileCache.look(id)
  switch (known.state) {
    case 'face':
      return {
        org: known.org,
        capacity: plannableHoursOf({
          plannableHours: known.face.plannable_hours,
          kind: known.face.kind,
        }),
        waits: false,
      }
    case 'name':
      return known.name.kind === 'agent'
        ? { org: known.org, capacity: Infinity, waits: false }
        : { org: known.org, capacity: undefined, waits: known.reading }
    case 'gone':
      return { org: '', capacity: DEFAULT_PLANNABLE_HOURS, waits: false }
    case 'failed':
      return { org: undefined, capacity: undefined, waits: false }
    default:
      return { org: undefined, capacity: undefined, waits: true }
  }
}

/* What reconciling a person's work for Team utilization and the planning
   panel reads from the store (store/viewDelay.ts ownerItemsOf). It reads
   the delay context's rows, so only a live, current view's rows replace
   the cache's spans (viewLends), and any view's row of a task a write of
   the person's own waits on. Its `filed` holds while the rows and those
   writes hold still, until the next reshape, or until an answered write
   ends a stopped view's row's stand-in (settleAccepted). */
const ownerItemsCtx: OwnerItemsCtx = {
  inView: viewDelayCtx.inView,
  viewRows: viewDelayCtx.viewRows,
  projectLive: viewDelayCtx.projectLive,
  orgOf: viewDelayCtx.orgOf,
}

/* The delay of each task a view holds, by uuid, as the last reshape
   judged it. */
let viewDelays = new Map<string, DelayInfo | typeof DELAY_UNKNOWN | null>()

/* Whether reshapeViews runs: the owner-load cache's changes it hears then
   are its own registration's, which the judging after it reads anyway. */
let reshaping = false

/** The row of group `uuid` that the window's delay takes the group's
    facts from (windowDelayIssue), or undefined. The group is one the
    window shows from its answer whose dates the answer cannot give, as
    when its subtask list is not complete, and the row is its row in a
    view whose read is current, the live subscription's own answer on the
    newest connection, which carries the server's span. A stopped view's
    kept rows hear no change to the task, so they never lend it. */
function windowSpanRow(uuid: string): ViewRow | undefined {
  const detail = PLANNER.taskDetail(uuid)
  if (!detail || detail.datesKnown) return undefined
  for (const [slot, read] of viewReads) {
    if (read.behind || !viewRead(slot).current) continue
    const row = viewRows.rowsOf(slot)?.get(uuid)
    if (row?.has_subtasks && row.span) return row
  }
  return undefined
}

/* The group facts the window's delay last took from a view's row
   (windowSpanRow) when the comments showed, as JSON, or null for none. */
let windowSpanShown: string | null = null

/** Whether the group facts the window's delay takes from a view's row
    (windowSpanRow) changed since the comments last showed, and records
    them. The window listens to the comments, and a view's answer repaints
    only the views. */
function windowSpanMoved(): boolean {
  const row = watchedComments ? windowSpanRow(watchedComments) : undefined
  const shown = row ? JSON.stringify([row.span, row.group_done]) : null
  if (shown === windowSpanShown) return false
  windowSpanShown = shown
  return true
}

/** Task `it` as the window's delay verdict reads it (P.windowDelay), with
    a group's facts from P.taskDetail, the window's own read. Without a
    detail no subtask is known, so a group's dates stay unknown and its
    subtasks may still arrive. A group shown from its answer whose dates
    the answer cannot give takes its Done and span from a
    current view's row of it (windowSpanRow), as that view's card does, so
    the window over the card shows its verdict. Everything else, its due
    date included, stays the window's own. Without such a row its dates
    stay unknown. */
function windowDelayIssue(it: IssueVM) {
  const detail = PLANNER.taskDetail(it.uuid)
  const group = isIssueGroup(it)
  const row = detail && group ? windowSpanRow(it.uuid) : undefined
  if (row) {
    const { isDone, partial, start, end } = delayIssueOfRow(
      row,
      knownOrDefault(viewDelayCtx.capacity),
    )
    const own = delayIssueOfTask(
      it,
      { isGroup: true, isDone: !!isDone, partial: !!partial },
      knownOrDefault(viewDelayCtx.capacity),
    )
    return {
      issue: { ...own, start, end },
      facts: { datesKnown: true, loading: false },
    }
  }
  const span = !detail && group ? groupSpan(it, NO_SUBTASKS) : null
  const issue = delayIssueOfTask(
    it,
    {
      isGroup: group,
      isDone: detail ? detail.done : isIssueDone(it, NO_SUBTASKS),
      partial: detail ? detail.partial : !!span?.partial,
    },
    knownOrDefault(viewDelayCtx.capacity),
  )
  const facts = {
    datesKnown: detail ? detail.datesKnown : true,
    loading: !detail,
  }
  return { issue, facts }
}

/* The owner-load cache's view key of the task window. */
const WINDOW_LOADS = 'window'
/* The owner the window's delay registered with the owner-load cache, as
   `org\0owner`, or null. */
let windowLoad: string | null = null
/* Whether an owner load the window reads changed since the comments last
   showed (the cache's `changed` repaints only the views). */
let windowLoadNews = false

/* Whether syncWindowLoad registers now, so the cache's news is its own. */
let windowLoadSyncing = false

/** Registers the watched task's owner with the owner-load cache under the
    window's own key (WINDOW_LOADS, one owner, one card) while a window
    shows the task's details from its own read (the person's new task from
    its creating answer among them), the task's project shows delays and
    its verdict reads the owner's load (issueNeedsLoad), and releases it
    otherwise. The desktop
    Inbox pane shows no details and registers nothing. A guest's or
    Viewer's calls are counted per view key, so the window's one owner
    never meets the cap. The cache follows the hidden-tab gate. */
function syncWindowLoad() {
  const t = watchedComments
  const detail = t ? PLANNER.taskDetail(t) : null
  const shown = detail?.answered === 'ok' ? (detail.view ?? undefined) : undefined
  const need =
    shown && sectionOwners.size > 0 && PLANNER.tracksDelay(shown)
      ? windowDelayIssue(shown).issue
      : null
  const key = need?.owner && issueNeedsLoad(need) ? `${shown?.org}\u0000${need.owner}` : null
  if (key === windowLoad) return
  windowLoad = key
  windowLoadSyncing = true
  try {
    if (key && shown && need?.owner)
      ownerLoads.register(WINDOW_LOADS, [{ org: shown.org, owner: need.owner, cards: 1 }])
    else ownerLoads.release(WINDOW_LOADS)
  } finally {
    windowLoadSyncing = false
  }
  windowLoadNews = true
}

/* The owners each view slot's cards need for their delays, as the last
   reshape found them (reshapeViews), and the owners a view registers
   besides, under the same slot: Team utilization's people under the
   Roadmap's (P.watchRoadmapTeam). One slot is one view key of the
   owner-load cache, so a guest's or Viewer's calls for both stay under one
   GUEST_CALLS cap. */
const slotDelayOwners = new Map<ViewSlot, OwnerNeed[]>()
const slotExtraOwners = new Map<ViewSlot, OwnerNeed[]>()

/** Registers view `slot`'s owners with the owner-load cache, its cards'
    and the others it named, each owner once with its counts added, live
    while `live`. */
function registerViewOwners(slot: ViewSlot, live: boolean) {
  const merged = new Map<string, OwnerNeed>()
  for (const need of [...(slotDelayOwners.get(slot) ?? []), ...(slotExtraOwners.get(slot) ?? [])]) {
    const key = `${need.org}\u0000${need.owner}`
    const was = merged.get(key)
    merged.set(key, was ? { ...was, cards: was.cards + need.cards } : { ...need })
  }
  if (merged.size === 0) ownerLoads.release(slot)
  else ownerLoads.register(slot, [...merged.values()], live)
}

/* The views whose delay owners the profile cache holds named (reshapeViews),
   by the key they are named under. */
const delayNamers = new Set<string>()

/* The profile cache's version the views' delays were last judged at; a
   face that arrives since judges them again (rebuild). */
let reshapedAtCache = -1

/** Registers with the owner-load cache the owners whose loads the cards of
    the views that show delays need, with the other owners a view named
    (slotExtraOwners), judges those cards' delays and shapes the models of
    the views' tasks. Answers whether any model changed. The
    owners whose loads it registers it also names with the profile cache,
    under the view's own key, whether or not their capacity is known, so a
    face and a load arrive together and a delay is never judged against a
    default week (store/viewDelay.ts judgeDelay). */
function reshapeViews(): boolean {
  reshaping = true
  reshapedAtCache = profileCache.version()
  // the rows may have changed since the views' work was filed
  ownerItemsCtx.filed = undefined
  try {
    const views = viewRows.views()
    // first what each view needs, so the judging below reads the cap and any
    // answer the registration took
    for (const [slot, rows] of views) {
      const read = viewReads.get(slot)
      if (!read?.delays) {
        ownerLoads.release(slot)
        continue
      }
      const needs = new Map<string, { org: string; owner: string; cards: number }>()
      for (const row of rows.values()) {
        // a row the view draws no card for needs no verdict; the person's
        // new task, which its answer does not hold yet, draws one
        if (read.judged && !read.judged.has(row.id) && viewRows.answered(slot, row.id)) continue
        // a card whose verdict reads its owner's load registers the owner,
        // where its project shows delays
        const owner = taskOwnerId(row, row.has_subtasks)
        if (
          !owner ||
          PLANNER.project(row.project_id)?.trackDelay === false ||
          !needsLoad(row, knownOrDefault(viewDelayCtx.capacity))
        )
          continue
        const key = `${row.org_id}:${owner}`
        const need = needs.get(key) ?? { org: row.org_id, owner, cards: 0 }
        need.cards++
        needs.set(key, need)
      }
      // a view whose read stops keeps its owners' loads, without reading them
      slotDelayOwners.set(slot, [...needs.values()])
      registerViewOwners(slot, read.want !== null)
    }
    for (const slot of viewReads.keys()) if (!views.has(slot)) ownerLoads.release(slot)
    // the delay owners named while their view shows delays, so their faces,
    // with their organization and hours, load beside their loads
    const naming = new Set<string>()
    for (const [slot, needs] of slotDelayOwners) {
      if (!views.has(slot) || !viewReads.get(slot)?.delays || needs.length === 0) continue
      const key = `delays:${slot}`
      naming.add(key)
      profileCache.name(
        key,
        needs.map((need) => ({ org: need.org, id: need.owner })),
      )
    }
    for (const key of delayNamers) if (!naming.has(key)) profileCache.name(key, [])
    delayNamers.clear()
    for (const key of naming) delayNamers.add(key)
    // each owner's load is built once for every card that reads it
    viewDelayCtx.memo = new Map()
    viewDelayCtx.filed = undefined
    const delays = new Map<string, DelayInfo | typeof DELAY_UNKNOWN | null>()
    for (const [slot, rows] of views) {
      if (!viewReads.get(slot)?.delays) continue
      for (const row of rows.values())
        if (!delays.has(row.id)) delays.set(row.id, viewDelay(row, viewDelayCtx))
    }
    viewDelays = delays
    viewDelayCtx.memo = undefined
    viewDelayCtx.filed = undefined
    const changed = viewRows.reshape({
      handleNow: PLANNER.handleNow,
      // a card of a create on its way renders again once the server took
      // it, as its owner list waits until then (P.createOnItsWay)
      extra: (uuid) =>
        JSON.stringify(delays.get(uuid) ?? null) + (createOnItsWay(uuid) ? ' creating' : ''),
      grid: PLANNER.gridEpoch,
      // a handle two models share names the person's new task on its way
      wins: (uuid) => pendingCreates.has(uuid),
    })
    if (changed) boardLookup = null
    return changed
  } finally {
    reshaping = false
  }
}

/* The views' models by handle as one record (P.boardTasksById), built
   once per change of the models, and the one record while no view holds
   a task. */
const NO_BOARD_TASKS: Record<string, IssueVM> = {}
let boardLookup: Record<string, IssueVM> | null = null

/* Which person the store's owner-load cache asks as, by organization: a
   staff seat reads up to CALL_OWNERS owners a call, a guest or Viewer one. */
const ownerLoads = createOwnerLoadCache({
  // read at each call, so a module that never asks for a load needs no
  // live transport
  live: {
    watch: (ref, args) => live.watch(ref, args),
    read: (token) => live.read(token),
    onTransition: (fn, options) => live.onTransition(fn, options),
  },
  staffIn: (org) => {
    const me = rows.profiles.get(myProfiles.get(org) ?? '')
    return me?.org_role === 'admin' || me?.org_role === 'user'
  },
  changed: () => {
    // the window's chip reads the cache too, and shows with the comments
    if (windowLoad) windowLoadNews = true
    if (reshaping) return
    viewReadsChanged = true
    // the window's registration runs inside a repaint, after which the
    // views judge their cards again, as a card of the same owner a cap
    // left unread is read now
    if (windowLoadSyncing) {
      owed.view = true
      payTimer ??= setTimeout(pay, 0)
      return
    }
    owe('view')
  },
  watchVisibility,
})

/** Paints `view` over the rows on screen, the moment its write is sent, and
    shows the change. A thread part shows only while its task is watched,
    and a detail part only while its task is watched, over the painted
    answer as it shows, or with every layer from its anchor when that
    changed since. */
function showPaint(view: View) {
  const thread = view.thread && view.thread.task === watchedComments ? view.thread : null
  const detail = view.detail && view.detail.task === watchedComments ? view.detail : null
  workspaceRows.paint(() => {
    view.workspace?.()
    thread?.paint()
    view.view?.()
    view.milestones?.()
  })
  // over the painted answer as it shows, or with every layer again when its
  // anchor changed or it is the anchor itself, which no paint may change
  if (detail) {
    if (detailRows.from !== okAnswer() || detailRows.task === detailRows.from) paintDetail()
    else if (detailRows.task) detail.paint()
  }
  if (view.workspace) {
    rebuild()
    reshapeViews()
    emit()
  } else {
    if (thread || detail) {
      if (thread) rebuildComments()
      if (detail) rebuildSections()
      emit('comments')
    }
    if (view.view || view.milestones) {
      reshapeViews()
      emit('views')
    }
  }
}

/* Who hears that tasks' handles moved (P.watchHandles). */
const handleWatchers = new Set<(moved: ReadonlyMap<string, string>) => void>()

/* The handle the last rebuild moved, old to new (watchedMove). */
let lastMoves: ReadonlyMap<string, string> = new Map()

/** Tells P.watchHandles' listeners, once per repaint, every task whose
    handle the repaint moved, as one map from the old handle to the new. A
    new task's preview number moves when another person's create takes it
    while the write waits, and again when the server's answer fixes it. A
    change of the home organization moves the handle of the task a window
    shows from its own read (watchedMove). Taken together, two creates that
    both move cannot make a caller follow the wrong one. */
function moveHandles(moved: ReadonlyMap<string, string>) {
  if (moved.size) for (const watcher of handleWatchers) watcher(moved)
}

/** What a write is about when its args do not say (describeWrite): the
    task it concerns, or that the person did not make the change, such as the
    read that opening a task sends, which the notice does not count and the
    crash note leaves out. */
type WriteAbout = {
  task?: string
  background?: boolean
}

/** How send() and sendAwaited() treat a write's answer. */
type SendOptions<R> = {
  /** The view the accepted write keeps, from its result: undefined keeps the
      sent one, null keeps nothing, for a write the server made no change
      with. A view it returns is painted at once while no delivery holds it. */
  keep?: (result: R) => View | null | undefined
  /** Runs on acceptance after keep. It may change captured data or the
      comment anchors, never rows. */
  onOk?: (result: R) => void
  /** Runs on a refusal or a pause while the paint is still on screen.
      send() toasts by default (toastWriteError); sendAwaited() does not. */
  onError?: (error: unknown) => void
  /** Runs last, after either answer or a pause. */
  onSettled?: () => void
  /** Runs once the write is refused, here, by a pause or by the server,
      before its paint goes and before its answer resolves, also for a
      refusal that says nothing. */
  onRefused?: () => void
  /** A pause refuses the write without onError, for a write the person did
      not ask for. */
  quietPause?: boolean
  about?: WriteAbout
  /** The values the write paints over (Over), which go out as its
      `expected` (expectedOf). */
  over?: Over
  /** How the notice of a field_changed refusal reads (store/fieldNotice.ts):
      a delete, a Roadmap batch of this many changes, or a settings field's
      kept draft, which saves again only after Keep mine. */
  notice?: { deletes?: boolean; batch?: number; keepMine?: boolean }
  /** Runs on a field_changed refusal once the paint has gone, for an
      editor that keeps the person's draft, with the value of the write's
      first `over` field now on screen and who wrote the value the server
      keeps (refusalWriter). It answers false when the editor has moved on
      and keeps nothing, and true when it keeps the draft, which the notice
      that shows after it then says. */
  keepDraft?: (shown: unknown, by: Writer) => boolean
  /** Runs when the sent write fails for any other reason, after its toast,
      for an editor that then keeps the draft unsaved against the text it
      began from: a refusal from the server, such as a description whose
      image it refuses, or an error, such as a server fault. */
  keepUnsaved?: () => void
}

/** What a write shows: a view, an open layer it was collected in (a Roadmap
    batch), or nothing until it is accepted. */
type Target = View | Layer | 'none'

/** Sends write `m` with its own layer for `target` and resolves whether the
    server accepted it. Never rejects. A paused write paints nothing and
    sends nothing, and a refusal takes away only this write's paint. */
function send<M extends FunctionReference<'mutation'>>(
  m: M,
  args: FunctionArgs<M>,
  target: Target,
  options: SendOptions<FunctionReturnType<M>> = {},
): Promise<boolean> {
  return start(
    m,
    args,
    target,
    options,
    false,
    () => true,
    () => false,
  )
}

/** send(), resolving with the server's answer and rejecting with its
    refusal (or the pause), without a toast unless `onError` makes one. */
function sendAwaited<M extends FunctionReference<'mutation'>>(
  m: M,
  args: FunctionArgs<M>,
  target: Target,
  options: SendOptions<FunctionReturnType<M>> = {},
): Promise<FunctionReturnType<M>> {
  return start(
    m,
    args,
    target,
    options,
    true,
    (result) => result,
    (error) => {
      throw error
    },
  )
}

/* send() and sendAwaited(): the pause first, then the layer and its paint,
   then dispatch, and one handler per answer (settleAccepted, settleRefused)
   that ends in `answer` or `refusal`, so a write costs its caller one step
   after the server's answer. */
function start<M extends FunctionReference<'mutation'>, T>(
  m: M,
  args: FunctionArgs<M>,
  target: Target,
  o: SendOptions<FunctionReturnType<M>>,
  awaited: boolean,
  answer: (result: FunctionReturnType<M>) => T,
  refusal: (error: unknown) => T,
): Promise<T> {
  const name = getFunctionName(m)
  const batch = target !== 'none' && 'id' in target ? target : null
  const paused =
    DEMO_MODE && demoDisposed
      ? new ConvexError({ code: 'forbidden', message: 'Your demo has expired.' })
      : isPausedWrite(name)
        ? new ConvexError({ code: 'paused', ...pausedNotice(name) })
        : null
  if (paused) {
    o.onRefused?.()
    // a paused write creates no layer; a batch that painted already goes
    if (batch) {
      const had = batch.view
      layers.remove(batch)
      if (paints(had))
        repaint({
          workspace: !!had.workspace,
          thread: !!had.thread,
          view: !!had.view || !!had.milestones,
          sections: !!had.detail,
        })
    }
    const quiet = o.quietPause && errData(paused).code === 'paused'
    if (!quiet) (o.onError ?? (awaited ? undefined : (e) => toastWriteError(e, !!batch)))?.(paused)
    o.onSettled?.()
    return new Promise<T>((resolve) => resolve(refusal(paused)))
  }
  const view: View = target === 'none' || 'id' in target ? {} : target
  const layer = batch ?? layers.open(name, view, o.over)
  // the expected values as the person saw them, before the paint
  const sentArgs = o.over ? ({ ...args, expected: expectedOf(o.over) } as FunctionArgs<M>) : args
  layers.send(layer, deliveryCounters())
  if (!batch) {
    try {
      showPaint(layer.view)
    } catch (fault) {
      // a paint that throws is a defect: the write goes nowhere, and says so
      reportFault(fault)
      o.onRefused?.()
      settleRefused(layer)
      ;(o.onError ?? (awaited ? undefined : (e) => toastWriteError(e, false)))?.(fault)
      o.onSettled?.()
      return new Promise<T>((resolve) => resolve(refusal(fault)))
    }
  }
  const epoch = storeEpoch
  const releaseUpdate = beginUpdateBlock()
  // an accepted task content write ends the Roadmap's undo history
  const visit = roadmapVisit
  const clearsHistory = !!visit && !visit.disabled && isTaskContentWrite(name)
  let sent: Promise<FunctionReturnType<M>>
  try {
    sent = dispatch(m, sentArgs, o.about)
  } catch (error) {
    sent = Promise.reject(error)
  }
  showWaiting()
  return sent.then(
    (result) => {
      releaseUpdate()
      if (epoch === storeEpoch) {
        // a callback that throws still leaves the layer settled
        let next: View | null | undefined
        guarded(() => {
          next = o.keep?.(result)
          o.onOk?.(result)
        })
        // the history's end and the settle show in one render
        guarded(() =>
          together(() => {
            if (clearsHistory) clearRoadmapHistory(visit)
            settleAccepted(layer, next)
          }),
        )
        guarded(() => o.onSettled?.())
        guarded(showWaiting)
      } else if (clearsHistory) clearRoadmapHistory(visit)
      return answer(result)
    },
    (error) => {
      releaseUpdate()
      if (epoch === storeEpoch) {
        console.error('[qivo] write failed:', error)
        guarded(() => o.onRefused?.())
        const painted = paints(layer.view)
        // a write sent behind a create the server refused says nothing
        // more than the create's own refusal (refusedBehind)
        const quiet = refusedBehind(o.about, args)
        const onError = quiet
          ? undefined
          : (o.onError ?? (awaited ? undefined : (e) => toastWriteError(e, painted)))
        if (error instanceof ConvexError && errData(error).reason === FIELD_CHANGED) {
          // the paint goes first, so a kept draft rebases on the text the
          // server keeps and the notice says whether the draft stayed
          guarded(() => settleRefused(layer))
          let kept = false
          const by = refusalWriter(errData(error).changes ?? [], fieldLookup)
          if (o.keepDraft) guarded(() => (kept = o.keepDraft?.(shownOf(o.over), by) !== false))
          fieldRefusals.set(error, { layer, kept, ...o.notice })
          guarded(() => onError?.(error))
        } else {
          guarded(() => onError?.(error))
          guarded(() => settleRefused(layer))
          guarded(() => countAfterRefusal(error))
          // a refused or failed draft stays, unsaved, rather than reading as
          // saved and giving way to the stored text once its editor blurs
          if (o.keepUnsaved) guarded(() => o.keepUnsaved?.())
        }
        guarded(() => o.onSettled?.())
        guarded(showWaiting)
      }
      return refusal(error)
    },
  )
}

/** After a comment, or an archive with a reason, refused while the server
    counts the task's comments (convex/lib/limits.ts COMMENTS_COUNTING),
    asks it to start that count (comments.countThread), which the refusal
    could not keep, so a later try can pass. The person's draft stays with
    its own toast; a count that does not start is only logged. */
function countAfterRefusal(error: unknown) {
  const d = errData(error)
  if (d.reason !== COMMENTS_COUNTING || d.task_id === undefined) return
  // also a task the window shows from its answer (orgOfTask)
  const org = orgOfTask(d.task_id)
  if (!org) return
  void send(api.comments.countThread, { org_id: org, issue_id: d.task_id }, 'none', {
    about: { background: true },
    quietPause: true,
    onError: (e) => console.error("[qivo] a task's comment count did not start:", e),
  })
}

/** Keeps the parts of accepted `layer` that no live delivery is known to
    hold yet, with `next` from its keep. A dropped part paints the delivery
    that holds it (owe); a part keep changed paints at once. */
function settleAccepted(layer: Layer, next: View | null | undefined) {
  const sent = layer.view
  const view = next === null ? {} : (next ?? sent)
  const held = snapshotCurrent && snapshotDeliveries > layer.seen.snapshot
  const workspace = view.workspace && !held ? view.workspace : undefined
  const thread =
    view.thread &&
    !(threadCurrent && watchedComments === view.thread.task && threadDeliveries > layer.seen.thread)
      ? view.thread
      : undefined
  // every read whose rows hold a task the write changed, live and current
  // with a delivery since the send, holds it, as the snapshot does
  // (viewPartHeld); with no such rows left, as after the view closed, it
  // paints nothing and no delivery would ever end it
  const viewPart = view.view && !viewPartHeld(view.view, layer.seen.view) ? view.view : undefined
  // the watched task's own answer holds its part as the thread holds its
  // own (detailPartHeld)
  const detail =
    view.detail && !detailPartHeld(view.detail.task, layer.seen.detail) ? view.detail : undefined
  // every milestone read whose answer holds what the write changed holds
  // it, as the views' reads do, and the part paints only the reads that
  // have not (milestoneNeeds)
  const needs =
    view.milestones && milestoneNeeds(view.milestones, layer.seen.milestones, savedMilestoneParts())
  const milestones =
    view.milestones && needs?.size ? scopedMilestonePaint(view.milestones, needs) : undefined
  layers.save(layer, { workspace, thread, view: viewPart, detail, milestones })
  // while it waited, the write had a stopped or behind view's row of its
  // task stand in for the owner-load cache (viewDelayCtx); answered, it
  // does no more, so the work filed from the rows goes and the views judge
  // their delays again
  if (sent.view && lentWhileWaiting(sent.view)) {
    ownerItemsCtx.filed = undefined
    viewReadsChanged = true
    owed.view = true
  }
  if (sent.workspace && !workspace) owed.workspace = true
  if (sent.thread && !thread && sent.thread.task === watchedComments) owed.thread = true
  if (sent.view && !viewPart) {
    owed.view = true
    // the views show again without its unsure mark, though no row changed
    if (unsentText.has(sent.view)) viewReadsChanged = true
  }
  if (sent.detail && !detail && sent.detail.task === watchedComments) owed.sections = true
  // the milestone reads repaint with the views, the reads the part no
  // longer paints from their own answers
  if (sent.milestones) {
    owed.view = true
    viewReadsChanged = true
  }
  // a view keep gave paints now, unless a delivery holds it already
  const now = {
    workspace: !!next && !!workspace,
    thread: !!next && !!thread && thread.task === watchedComments,
    view: !!next && (!!viewPart || !!milestones),
    sections: !!next && !!detail && detail.task === watchedComments,
  }
  if (now.workspace || now.thread || now.view || now.sections) repaint(now)
  if (!owed.workspace && !owed.thread && !owed.view && !owed.sections) return
  if (!layers.paintedPending()) pay()
  else payTimer ??= setTimeout(pay, 0)
}

/** Whether the watched task's own answer holds the saved detail part of a
    write on task `task` sent when its deliveries counted `seen`: a live
    good delivery since the send on the newest connection (detailCurrent),
    as threadCurrent decides for the thread. A part whose task's answer the
    store no longer holds, as after its window closed or the workspace came
    to hold the task, paints nothing, and no delivery would ever end it. */
function detailPartHeld(task: string, seen: number): boolean {
  const answer = sectionAnswers.issue === task ? sectionAnswers.task : null
  if (watchedComments !== task || answer === null || answer === CREATING) return true
  return detailCurrent() && detailDeliveries > seen
}

/** Takes refused `layer` away and paints the rows without it, with
    anything owed. */
function settleRefused(layer: Layer) {
  const had = layer.view
  layers.remove(layer)
  // the views show again without its unsure mark, though no row changed
  if (had.view && unsentText.has(had.view)) viewReadsChanged = true
  // a milestone read shows its answer again, which the views' repaint shows
  if (had.milestones) viewReadsChanged = true
  if (paints(had)) {
    repaint({
      workspace: !!had.workspace || owed.workspace,
      thread: (!!had.thread && had.thread.task === watchedComments) || owed.thread,
      view: !!had.view || !!had.milestones || owed.view,
      sections: (!!had.detail && had.detail.task === watchedComments) || owed.sections,
    })
  } else if (
    (owed.workspace || owed.thread || owed.view || owed.sections) &&
    !layers.paintedPending()
  )
    pay()
}

/* Test builds only (STRICT_LAYERS): before every emit, the rows on screen,
   the watched task's painted answer among them, must be exactly the
   anchors with every live layer painted over them, and
   painting every layer once more with the clock an hour ahead must change
   nothing but server stamps, and write no time it read from the clock (the
   paint rules in store/layers.ts). Skipped while a part is owed, while a
   delivery waits to be painted (its apply cannot be put back) or before the
   first load. Leaves the rows as they were. */
let checkingLayers = false
/* Whether the test-only checks (checkLayers, checkTasks) are off, while a
   test measures what a step costs as it would outside tests. */
let unchecked = false
function checkLayers() {
  if (
    unchecked ||
    checkingLayers ||
    owed.workspace ||
    owed.thread ||
    owed.view ||
    owed.sections ||
    !PLANNER.loaded ||
    !hasSnapshot ||
    base.staging()
  )
    return
  checkingLayers = true
  const saved = workspaceRows.save()
  const savedViews = viewRows.save()
  const savedMilestones = milestoneRows.save()
  const thread = { comments: rows.comments, threadEvents: rows.threadEvents }
  const detail = detailRows
  try {
    const shown = canonicalRows()
    paintRows(true, true, true, true)
    const outside = firstDifference(shown, canonicalRows())
    if (outside) throw new Error(`rows changed outside a layer: ${outside}`)
    const built = canonicalRows(true)
    const ahead = withClockAhead(() =>
      workspaceRows.paint(() => {
        for (const layer of layers.ordered()) {
          layer.view.workspace?.()
          const part = layer.view.thread
          if (part && part.task === watchedComments) part.paint()
          layer.view.view?.()
          layer.view.milestones?.()
          const own = layer.view.detail
          if (own && own.task === watchedComments && detailRows.task) own.paint()
        }
      }),
    )
    // the shifted clock answers one instant, so a time read from it shows as that
    const marks = [new Date(ahead).toISOString(), String(ahead)]
    const read = Object.entries(canonicalRows()).find(([, json]) =>
      marks.some((mark) => json.includes(mark)),
    )
    if (read) throw new Error(`a paint read the clock: ${read[0]}`)
    const changed = firstDifference(built, canonicalRows(true))
    if (changed) throw new Error(`a paint is not safe to run again: ${changed}`)
  } finally {
    workspaceRows.restore(saved)
    viewRows.restore(savedViews)
    milestoneRows.restore(savedMilestones)
    detailRows = detail
    Object.assign(rows, thread)
    checkingLayers = false
  }
}

/* The row fields the server stamps with its own clock. The paint stamps
   them with the browser's, and one painted again over its own result, or
   over the paints after it, may leave one at another time it captured.
   Whether one is set still counts. */
const SERVER_STAMPS = new Set([
  'created_at',
  'updated_at',
  'status_at',
  'done_at',
  'review_at',
  'remaining_set_at',
  'edited_at',
  'read_at',
  'archived_at',
  'sync_at',
])
/* Snapshot fields that only feed a set of tasks (the base's flags,
   store/workspaceBase.ts, and subtaskParentsNow), where false means the
   same as absent. */
const SET_FLAGS = new Set(['has_subtasks'])

/** Every row section in one canonical form: map entries,
    set members and array items sorted, object keys sorted and undefined
    fields left out, each section as JSON. With `noStamps` a server stamp
    shows only that it is set. */
function canonicalRows(noStamps = false): Record<string, string> {
  const norm = (value: unknown): unknown => {
    if (value instanceof Map || value instanceof RowMap)
      return [...value.entries()].map(([key, item]) => [String(key), norm(item)]).sort()
    if (value instanceof Set) return [...value].map(String).sort()
    if (Array.isArray(value)) return value.map((item) => JSON.stringify(norm(item))).sort()
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key, item]) => item !== undefined && !(SET_FLAGS.has(key) && item === false))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, item]) => [key, noStamps && SERVER_STAMPS.has(key) ? 'stamp' : norm(item)]),
      )
    return value
  }
  const out: Record<string, string> = {}
  for (const [section, value] of Object.entries(rows)) out[section] = JSON.stringify(norm(value))
  for (const [slot, value] of viewRows.views()) out[`view:${slot}`] = JSON.stringify(norm(value))
  // each milestone read's rows in their order, which a paint keeps
  for (const [slot, value] of milestoneRows.views())
    out[`milestones:${slot}`] = JSON.stringify([value.rows.map((row) => norm(row)), value.past])
  // the watched task's own answer, painted, as the window reads it
  const detail = paintedAnswer()
  if (detail) out.detail = JSON.stringify(norm(detail))
  return out
}

/** The first section that differs between two canonical forms, with where,
    or null. */
function firstDifference(a: Record<string, string>, b: Record<string, string>): string | null {
  for (const section of Object.keys(a)) {
    const x = a[section]
    const y = b[section]
    if (x === y) continue
    let at = 0
    while (at < x.length && x[at] === y[at]) at++
    return `${section} at …${x.slice(Math.max(0, at - 60), at + 60)}… versus …${y.slice(Math.max(0, at - 60), at + 60)}…`
  }
  return null
}

/** Runs `paint` with Date and Date.now an hour ahead, and answers that
    time. */
function withClockAhead(paint: () => void): number {
  const RealDate = Date
  const ahead = RealDate.now() + 3_600_000
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args) =>
      args.length ? Reflect.construct(target, args) : new target(ahead),
    get: (target, prop, receiver) =>
      prop === 'now' ? () => ahead : Reflect.get(target, prop, receiver),
  })
  try {
    paint()
  } finally {
    globalThis.Date = RealDate
  }
  return ahead
}

/** Test builds only: breaks the layer rules on purpose, so a test sees
    checkLayers catch it (layerGuard.test.ts). */
export const __layerProbe = STRICT_LAYERS
  ? {
      /** The rows in canonical form, without server stamps when `noStamps`,
          and how many layers are live. */
      rows: (noStamps = false) => canonicalRows(noStamps),
      layerCount: () => layers.ordered().length,
      /** The parts each live layer paints, in order. */
      layerParts: () =>
        layers
          .ordered()
          .map((layer) =>
            (Object.keys(layer.view) as (keyof View)[]).filter((part) => !!layer.view[part]),
          ),
      /** How many rows the paints have copied so far (store/rowMap.ts). */
      rowCopies,
      /** How many rows each view slot holds, and the owners whose loads
          the owner-load cache keeps (the Board's holders,
          store/viewRows.ts). */
      holders: () => ({ rows: viewRows.held(), owners: ownerLoads.kept() }),
      /** Owner `owner` of organization `org`'s work as Team utilization and
          the planning panel spread it from cache answer `load`, reconciled
          with the rows this person holds (store/viewDelay.ts ownerItemsOf,
          P.ownerItems), for the parity of a cache the test feeds itself. */
      ownerItems: (org: string, owner: string, load: Extract<OwnerLoad, { state: 'ok' }>) => {
        ownerItemsCtx.filed = undefined
        return ownerItemsOf(org, owner, load, ownerItemsCtx)
      },
      /** Turns the test-only checks, which rebuild and walk every row,
          off or back on, so a test can count what a step costs. */
      uncheck(off: boolean) {
        unchecked = off
      },
      /** The faults the store caught and reported, and forgets them. */
      faults: () => faults.splice(0),
      /** Changes an organization's name outside any layer and emits. The
          name changes in a painted copy, since the server's rows are frozen
          (writeServerRow). */
      writeOutside() {
        const id = rows.orgs.keys().next().value
        let org: Row<'organizations'> | undefined
        // a pass that changes nothing, which leaves a copy to change
        workspaceRows.paint(() => {
          org = id === undefined ? undefined : rows.orgs.get(id)
        })
        if (org) org.name = `${org.name}!`
        emit()
      },
      /** Writes into one of the server's rows outside any paint, which
          throws. */
      writeServerRow() {
        const org = rows.orgs.values().next().value
        if (org) org.name = `${org.name}!`
      },

      /** Paints a layer that reads the clock, which emits. */
      paintClock() {
        const layer = layers.open('probe', {
          workspace: () => {
            const org = rows.orgs.values().next().value
            if (org) org.name = new Date().toISOString()
          },
        })
        layers.send(layer, deliveryCounters())
        showPaint(layer.view)
      },
    }
  : null

type RoadmapOperation = FunctionArgs<typeof api.roadmap.change>['operations'][number]
type RoadmapVisit = {
  id: string
  count: number
  pending: number
  disabled: boolean
  expiresAt: number
}
let roadmapVisit: RoadmapVisit | null = null
let roadmapDetailOpen = false
/* The operations batchRoadmapChanges collects, the answers waiting for their
   one submission, and the one layer their paints go into. */
let roadmapBatch: {
  operations: RoadmapOperation[]
  saved: ((ok: boolean) => void)[]
  layer: Layer
} | null = null

// View state is deliberately memory-only. A new visit gets a fresh server
// journal, so a late reply from an earlier visit cannot repopulate history.
function roadmapContext(active: boolean, detailOpen: boolean) {
  roadmapDetailOpen = active && detailOpen
  if (active === !!roadmapVisit) return
  roadmapVisit = active
    ? {
        id: crypto.randomUUID(),
        count: 0,
        pending: 0,
        disabled: false,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      }
    : null
  emit()
}

function clearRoadmapHistory(visit: RoadmapVisit) {
  if (roadmapVisit !== visit || visit.disabled) return
  visit.count = 0
  visit.disabled = true
  // inside together(), with the repaint at its end
  if (heldRepaint) heldRepaint.emit = true
  else emit()
}

function expireRoadmapHistory() {
  if (roadmapVisit && !roadmapVisit.disabled && Date.now() >= roadmapVisit.expiresAt) {
    clearRoadmapHistory(roadmapVisit)
    toast(tr('historyExpired'), 'info')
  }
}

/* Sends operations to the visit's journal with `target`'s paint. Resolves
   whether the server accepted them; a refusal is toasted and takes the
   paint away. A clamped or rounded no-op emits no snapshot, so its paint
   goes at once (keep), even during trouble: the server changed nothing, so
   the values last delivered are right. */
function submitRoadmapChanges(
  operations: RoadmapOperation[],
  target: View | Layer,
  keepDraft?: SendOptions<unknown>['keepDraft'],
): Promise<boolean> {
  const visit = roadmapVisit
  if (!visit || !operations.length) {
    // a batch whose visit ended before its write went out paints no more
    if ('id' in target) settleRefused(target)
    return Promise.resolve(!operations.length)
  }
  visit.pending++
  const answer = send(api.roadmap.change, { session_id: visit.id, operations }, target, {
    ...roadmapAbout(operations),
    notice: { batch: operations.length },
    keepDraft,
    keep: (result) => (result.count <= visit.count ? null : undefined),
    onOk: (result) => {
      if (roadmapVisit === visit && !visit.disabled)
        visit.count = Math.max(visit.count, result.count)
    },
    onSettled: () => {
      visit.pending--
      emit()
    },
  })
  emit()
  return answer
}

/* What a Roadmap write is about (describeWrite): the task it names when a
   task operation is its only operation. */
function roadmapAbout(operations: readonly RoadmapOperation[]): { about?: WriteAbout } {
  const only = operations.length === 1 ? operations[0] : undefined
  return only?.kind === 'task' ? { about: { task: only.id } } : {}
}

/* Records an operation in the open Roadmap visit's journal with `view`, its
   paint, in the open batch when there is one. `over` holds the values on
   screen it changes, read now, after the paints of the batch's earlier
   operations, and goes with the operation as its `expected`. `keepDraft`
   is an editor's, for an operation sent on its own (SendOptions). Returns
   null when no visit records it, so the caller sends it directly, or else
   the server's answer.

   A batch folds each operation's `workspace`, `view` and `milestones`
   paints into its one layer (foldPaints), the `view` ones registered with
   the tasks they change (viewPaint), so an Auto-move over tasks only the
   Roadmap's answer holds stays painted until a delivery holds it, and one
   refusal takes the whole batch away. A `detail` paint never folds: a
   batch never runs while a task window is open (batchRoadmapChanges). */
function recordRoadmapChange(
  change: RoadmapOperation,
  view: View,
  over?: Over,
  keepDraft?: SendOptions<unknown>['keepDraft'],
): Promise<boolean> | null {
  // an open batch checked the expiry before it ran, so none of its
  // operations goes on its own past the 24 hours
  if (!roadmapBatch) expireRoadmapHistory()
  if (!roadmapVisit || roadmapVisit.disabled || roadmapDetailOpen) return null
  const operation = over ? ({ ...change, expected: expectedOf(over) } as RoadmapOperation) : change
  const batch = roadmapBatch
  if (!batch) return submitRoadmapChanges([operation], view, keepDraft)
  batch.operations.push(operation)
  const had = batch.layer.view
  let viewPart = had.view || view.view ? foldPaints(had.view, view.view) : undefined
  if (had.view && view.view) {
    // the tasks the folded paint changes: every part's, or none known when
    // a part named none, which every read with rows then holds
    const known = [had.view, view.view].map((part) => viewPaintTasks.get(part))
    if (known.every((tasks) => tasks !== undefined))
      viewPart = viewPaint(
        known.flatMap((tasks) => [...(tasks ?? [])]),
        viewPart,
      )
  }
  batch.layer.view = {
    ...(had.workspace || view.workspace
      ? { workspace: foldPaints(had.workspace, view.workspace) }
      : {}),
    ...(viewPart ? { view: viewPart } : {}),
    ...(had.milestones || view.milestones
      ? { milestones: foldPaints(had.milestones, view.milestones) }
      : {}),
  }
  // only the parts the layer holds show, so none stays without its layer
  showPaint({
    ...(view.workspace ? { workspace: view.workspace } : {}),
    ...(view.view ? { view: view.view } : {}),
    ...(view.milestones ? { milestones: view.milestones } : {}),
  })
  return new Promise((resolve) => batch.saved.push(resolve))
}

/** One paint that runs `before` and then `after`, for a Roadmap batch's
    layer, which holds the paints of all its operations. A milestone part
    carries what both change (milestoneNeeds). */
function foldPaints(before: Paint | undefined, after: Paint | undefined): Paint {
  if (!before || !after) return (before ?? after) as Paint
  const paint = () => {
    before()
    after()
  }
  const a = milestonePaintMarks.get(before)
  const b = milestonePaintMarks.get(after)
  if (a || b)
    milestonePaintMarks.set(paint, {
      ids: [...(a?.ids ?? []), ...(b?.ids ?? [])],
      projects: [...(a?.projects ?? []), ...(b?.projects ?? [])],
      rows: [...(a?.rows ?? []), ...(b?.rows ?? [])],
    })
  return paint
}

// Reads (including marking a task's messages read) keep history. Task content
// writes leave planning history behind, including edits made through nested
// comment, attachment, relationship and subscriber controls.
function isTaskContentWrite(name: string) {
  return (
    /^(issues:|comments:)/.test(name) ||
    ['labels:toggle', 'files:attach', 'files:removeAttachment'].includes(name)
  )
}

/* A non-ConvexError answers {} so each reader uses its own fallback. */
type ErrData = {
  code?: string
  message?: string
  reason?: string
  delete_after?: string
  changed_recipient?: string
  recipient_changed?: boolean
  changes?: FieldChange[]
  roadmap_change?: Refusal['roadmap_change']
  task_id?: string
}
const errData = (e: unknown): ErrData => (e instanceof ConvexError ? (e.data as ErrData) || {} : {})
const readOnly = (d: ErrData) =>
  d.reason === 'billing_required' || d.reason === 'deletion_scheduled'
/** Refusals of a new first day of the week (setOrg). */
const weekStartRefusal = (d: ErrData) =>
  d.reason === WEEK_START_REFUSALS.conflicts || d.reason === WEEK_START_REFUSALS.unchecked
const WEEK_START_TOAST = 'week-start-refused'
const demoRefusal = (d: ErrData) => typeof d.reason === 'string' && d.reason.startsWith('demo_')

function refusalMessage(d: ErrData) {
  if (currentLocale() === 'en') return d.message
  if (d.code === 'conflict' && d.reason === 'roadmap_expired') return tr('historyExpired')
  const undoConflict = d.code === 'conflict' && d.reason === 'roadmap_changed'
  if (undoConflict || (d.code === 'rule' && d.reason === 'milestone_week_taken')) {
    const change = d.roadmap_change
    if (undoConflict && change?.kind === 'stale') return tr('roadmapStale')
    if (
      change?.kind === 'week_taken' &&
      typeof change.milestone === 'string' &&
      typeof change.first === 'string' &&
      DATE_FORMATS.includes(change.date_format) &&
      Number.isInteger(change.number)
    ) {
      const first = isoToDate(change.first)
      if (isoFromDate(first) === change.first)
        return tr(undoConflict ? 'roadmapWeekTaken' : 'milestoneWeekTaken', {
          name: change.milestone,
          date: fmtFullWith(change.date_format, first),
          week: dateWords('weekNumber', { number: change.number.toLocaleString(currentLocale()) }),
        })
    }
    return d.message
  }
  if (d.code !== 'forbidden') return d.message
  if (orgDeleting(d)) return tr('organizationDeleting')
  if (readOnly(d)) return readOnlyRefusal(d) ?? d.message
  switch (d.reason) {
    case 'demo_expired':
      return tr('demoExpired')
    case 'demo_preparing':
      return tr('demoPreparing')
    case 'demo_feature_unavailable':
      return tr('demoFeature')
    case 'demo_conflict':
      return tr('demoConflict')
    default:
      return d.message
  }
}

/* --- snapshot health ---------------------------------------------------------
   The live workspace (store/liveParts.ts) can stop loading mid-session, after
   a part refuses a size it cannot load, a lost sign-in or a faulty deploy.
   It can also come back with no seat when the person loses every seat: an admin
   removed or deactivated them, or their organization's deletion began.
   The last good snapshot stays on screen and the snapshot notice says so.
   While it is stale, edits to shared data pause, because an edit made from
   stale data can overwrite newer work. Every optimistic mutator of shared
   data calls refusePausedEdit() before its paint, and send() refuses any
   other shared write before it paints or is sent, the backstop for a
   mutator that does not check first. Personal state (read marks,
   preferences, appearance, following, favorite projects) still saves,
   and so do the writes
   that only take access away (UNPAUSED_WRITES). Each keeps its layer once
   accepted, until a good delivery holds it, so another write's refusal
   cannot take it off the stale snapshot. Without a seat most of those need
   one too, so only the login's appearance, language and connected apps still save,
   and signed out nothing saves. Those mutators check the pause before
   their paint as well (refusePausedWrite). Panels that
   call Convex directly (organization deletion and its export record,
   billing) act on their own live queries, not on the snapshot, so they do
   not pause. Convex reruns a failed query when the data it read changes, so
   a later delivery ends the trouble without a reload, a seat made active
   again included.

   While Qivo cannot save at all (lib/syncStatus: offline, or a write that
   takes too long), every write pauses the same way, personal ones included,
   because nothing is saved locally and a change queued until the connection
   returns could overwrite what others changed meanwhile. The writes sent
   before the pause began still go out once the connection is back. The
   snapshot notice says which pause holds, trouble first. */

/** The sentence every paused edit shows. */
export const PAUSED_TEXT = () => tr('editingPaused')
/** The sentence a paused edit shows after every seat is gone. */
export const NO_ACCESS_TEXT = () => tr('noAccess')
export const ORG_DELETING_TEXT = asSentence(ORG_DELETING)
/** The sentence a paused edit shows after the sign-in ended. */
export const SIGNED_OUT_TEXT = () => tr('signedOut')
export const OFFLINE_TEXT = () => pauseSentence('offline')
/** The sentence a paused edit shows while a write takes too long. */
export const SLOW_TEXT = () => pauseSentence('slow')

/** Why the live snapshot is not current, while it is not. `no_access` means
    a delivery found no seat left, with ORG_DELETING_TEXT as its `reason`
    when the seats went because their organization is being deleted. `asOf`
    is the last good delivery's server time, null before any. `detail` is
    the error text for support, empty for `no_access`. `retrying` holds for
    one RETRY_GAP_MS window after Try again, or until a delivery ends the
    trouble. */
export type SnapshotTrouble = {
  kind: 'failed' | 'signed_out' | 'no_access'
  since: number
  asOf: string | null
  retrying: boolean
  detail: string
  /** the server's sentence when a part refused to load (a 'rule' error),
      such as a part too large to load or one that did not arrive in time,
      which retrying alone may not end, or why the seats went */
  reason?: string
}
let snapshotTrouble: SnapshotTrouble | null = null
/* The crash note's report from this start (P.unconfirmedReport). */
let unconfirmedReport: (() => string | null) | null = null
/* When a sign-out last said what it would lose. A second press within
   SIGN_OUT_CONFIRM_MS goes ahead. */
const SIGN_OUT_CONFIRM_MS = 5_000
let signOutWarnedAt = Number.NEGATIVE_INFINITY
/* Whether a sign-out request is under way (PLANNER.signOut). */
let signingOut = false
/* A delivery that ends the trouble but waits to be painted (owe). The
   trouble ends when that paint lands, not before, so nobody edits the stale
   rows still on screen in the meantime. */
let recoveryHeld = false

/** Ends the trouble once a held recovering delivery has been painted. */
function endHeldRecovery() {
  if (recoveryHeld) snapshotRecovered()
}

/* The writes that go on while the snapshot is stale, each named. They change
   only the signed-in person's own state, such as a followed task or a
   favorite project, read the OAuth consent page's request, or only take
   access away: revoking or deleting a credential, and deactivating or
   removing a seat. The server checks a star by the seat's own access, and
   the All projects directory shows it from the navigation reads, not from
   the snapshot. An admin must be able to shut out a
   leaked key or a compromised person during an outage, because REST, MCP
   and other people's sessions do not depend on this browser's snapshot. The
   access removals act on one row by id, so stale data cannot make them
   overwrite anyone's work. The server lets the same removals through while
   billing has made an organization read-only (accessRemovalMutation).
   Every other mutation pauses, including ones added later. */
const UNPAUSED_WRITES = new Set([
  'prefs:save',
  'notifications:setPreference',
  'issues:subscribe',
  'issues:unsubscribe',
  'issues:setSubscriber',
  'profiles:setMessageRetention',
  'projectNav:setFavorite',
  'oauthConnections:getContext',
  'personalAgents:retire',
  'personalAgents:revokeKey',
  'tokens:revokeAgentKey',
  'tokens:deleteAgentKey',
  'tokens:revokeMcpToken',
  'tokens:deleteMcpToken',
  'apiAccess:revoke',
  'profiles:deactivate',
  'profiles:remove',
])
/* Whether `name` still goes out during `trouble`. Signed out, nothing goes
   out, since the server refuses every write without a sign-in. Without a
   seat only the login's own settings go out: its appearance, language and
   deleting a connected app. The rest act on seats the person can no
   longer use, and the server refuses them, so they pause. */
function isUnpausedWrite(name: string, trouble: SnapshotTrouble) {
  if (trouble.kind === 'signed_out') return false
  if (
    name.startsWith('appearance:') ||
    name === 'preferences:setLanguage' ||
    name === 'oauthConnections:revoke'
  )
    return true
  return trouble.kind !== 'no_access' && (name.startsWith('messages:') || UNPAUSED_WRITES.has(name))
}

/** Why Qivo cannot save now, or null (lib/syncStatus). */
const savePause = (): SavePause | null => syncStatus.pause()

/** Whether send() refuses `name` now: every write while Qivo cannot save,
    and during snapshot trouble every write that does not go on. */
const isPausedWrite = (name: string) =>
  savePause() !== null || (snapshotTrouble !== null && !isUnpausedWrite(name, snapshotTrouble))

/** The sentence a paused edit shows, or the write `name` when given. Trouble
    that pauses it says why first, as the notice does, then the connection. */
function pausedNotice(name?: string): { message: string; reason?: string } {
  const trouble =
    snapshotTrouble && (name === undefined || !isUnpausedWrite(name, snapshotTrouble))
      ? snapshotTrouble
      : null
  const pause = savePause()
  if (!trouble && pause) return { message: pauseRefusalText(pause.kind), reason: pause.kind }
  const message =
    trouble?.kind === 'no_access'
      ? trouble.reason === ORG_DELETING_TEXT
        ? tr('organizationDeleting')
        : NO_ACCESS_TEXT()
      : trouble?.kind === 'signed_out'
        ? SIGNED_OUT_TEXT()
        : PAUSED_TEXT()
  return trouble?.kind === 'failed' ? { message, reason: 'snapshot' } : { message }
}

/* One action can reach several mutators. The pause toast shows once for it. */
const PAUSED_TOAST_GAP_MS = 1000
let pausedToastAt = Number.NEGATIVE_INFINITY
let offlineNoticeAt = Number.NEGATIVE_INFINITY
let heldNotice: { refused: boolean } | null = null
const CONNECTION_TOAST = 'connection'

function clearConnectionToast() {
  globalThis.window?.dismissToast?.(CONNECTION_TOAST)
}

function connectionToast(text: string, tone: ToastTone) {
  if (windowHidden || !window.showToast) return
  clearConnectionToast()
  window.showToast(text, tone, { key: CONNECTION_TOAST })
  if (tone === 'error') syncStatus.offlineReported()
}

function toastPaused(notice = pausedNotice()) {
  const now = Date.now()
  if (now - pausedToastAt < PAUSED_TOAST_GAP_MS) return
  const offline = notice.reason === 'offline' && !syncStatus.offlineDeferred()
  if (offline && heldNotice) {
    heldNotice.refused = true
    return
  }
  if (offline && now - offlineNoticeAt < PAUSED_TOAST_GAP_MS) return
  pausedToastAt = now
  if (offline) connectionToast(OFFLINE_TEXT(), 'error')
  else toast(notice.message)
}

/** Toasts the pause and answers true while shared edits are paused. Every
    optimistic mutator calls it before its paint. Actions that take typed
    text, close a window or announce success call it before they do, so a
    paused save keeps the text in its field and claims nothing. */
function refusePausedEdit(): boolean {
  if (!snapshotTrouble && !savePause()) return false
  toastPaused()
  return true
}

/** Toasts the pause and answers true when send() would refuse `mutation`
    now. A mutator whose write goes on while the snapshot is stale calls it
    before its paint, because offline, signed out or without a seat most of
    those writes pause too, and a caller that announces success must not
    announce a paused one. `quiet` skips the toast, for a write the person
    did not ask for, such as reading the messages of a task they open. */
function refusePausedWrite(mutation: FunctionReference<'mutation'>, quiet = false): boolean {
  const name = getFunctionName(mutation)
  if (!isPausedWrite(name)) return false
  if (!quiet) toastPaused(pausedNotice(name))
  return true
}

/* The organization each refused write named (write), so a refusal for a
   lost seat can tell whether the person still has a seat elsewhere. */
const refusedOrgs = new WeakMap<object, string>()

/* The times the socket was down while each refused write waited (dispatch),
   so a field_changed notice can say "while you were offline". */
const offlineWaits = new WeakMap<object, OfflineWindow[]>()

/** Whether a refusal says the organization is being deleted
    (convex/lib/billingAccess.ts ORG_DELETING), to a member and to someone
    whose seat the deletion has already deleted. */
const orgDeleting = (d: ErrData) => d.code === 'forbidden' && d.message === ORG_DELETING

/** The sentence when a refusal says the person has no seat in the
    organization any more, or that it is being deleted
    (convex/lib/functions.ts loadMember), and they hold no seat in another
    one, otherwise null. It can arrive before or after the snapshot delivery
    that reports the lost seat. Someone who keeps another organization keeps
    working there, so for them, and when the refused organization is not
    known, it stays a refusal of that one write. */
function seatGoneText(e: unknown): string | null {
  const d = errData(e)
  const deleting = orgDeleting(d)
  if (!deleting && (d.code !== 'forbidden' || d.message !== 'no profile in this organization'))
    return null
  const org = typeof e === 'object' && e !== null ? refusedOrgs.get(e) : undefined
  if (![...myProfiles.keys()].every((seat) => seat === org)) return null
  return deleting ? tr('organizationDeleting') : NO_ACCESS_TEXT()
}

/** Whether the server refused a write because the sign-in ended
    (convex/lib/functions.ts). */
function notSignedIn(e: unknown): boolean {
  const d = errData(e)
  return d.code === 'forbidden' && d.message === 'not signed in'
}

/** Whether a refusal reads as the pause: a paused write never left the
    browser, and a write that was in flight when the last seat or the
    sign-in went is refused as forbidden, so it reads like the writes paused
    after it. */
function refusedAsPaused(e: unknown): boolean {
  const d = errData(e)
  return (
    d.code === 'paused' ||
    seatGoneText(e) !== null ||
    notSignedIn(e) ||
    (d.code === 'forbidden' && snapshotTrouble?.kind === 'no_access')
  )
}

/** The sentence of a refusal that reads as the pause (refusedAsPaused). A
    lost seat or sign-in says so even before the snapshot reports it, and a
    write that send() paused keeps the sentence it was paused with. */
function refusalPauseText(e: unknown) {
  const seat = seatGoneText(e)
  if (seat !== null) return seat
  if (notSignedIn(e)) return SIGNED_OUT_TEXT()
  const d = errData(e)
  return d.code === 'paused' && d.message ? String(d.message) : pausedNotice().message
}

/* A refused write's paint comes off by repainting, so only a write that
   painted a change reports a reversal. */
function toastWriteError(e: unknown, reverted = true) {
  const d = errData(e)
  if (refusedAsPaused(e)) {
    toastPaused({ message: refusalPauseText(e), reason: d.reason })
    return
  }
  if (d.reason === FIELD_CHANGED) {
    noticeFieldChanged(e)
    return
  }
  // a write that painted nothing has nothing to revert
  const reason = refusalSentence(e)
  toast(reverted ? tr('changeReverted', { reason }) : reason)
}

function refusalSentence(e: unknown): string {
  if (refusedAsPaused(e)) return refusalPauseText(e)
  return refusalDetail(errData(e))
}

function refusalDetail(d: ErrData): string {
  // the organization's deletion, to someone who keeps another one, says so
  if (orgDeleting(d)) return tr('organizationDeleting')
  const message = refusalMessage(d)
  if ((readOnly(d) || d.code === 'rule' || demoRefusal(d)) && message)
    return asSentence(String(message))
  if (d.code === 'forbidden') return tr('forbidden')
  // not_found, bad_request, conflict, transport — all generic
  return tr('saveFailed')
}

/** Reads older comment `id` of the watched thread again from the server
    (snapshot.commentsBefore, the page before the comment after it in thread
    order) and shows what is stored now: a comment older than the live
    window gets no delivery. The comment after the last one above a gap is
    the gap's first released id, not the first row below it, whose page can
    miss the comment. A released id the server calls no comment now was
    deleted, so it leaves the gap and the read asks before the next one. A
    comment held apart for an editor that no run, gap or live window lists
    any more went with a release from the top, the history's start or stop
    or a start-over, so it is older than every comment they list, and the
    read walks back from the oldest of them (refreshPinnedComment). A
    comment gone meanwhile leaves the thread. */
async function refreshOlderComment(id: string) {
  const issueUuid = watchedComments
  const watchEpoch = commentsWatchEpoch
  const org = watchedOrgOf()
  const order = [
    ...olderComments.map((r) => r.id),
    ...(commentsGap ?? []),
    ...newerComments.map((r) => r.id),
    ...(commentsSnap ?? []).map((r) => r.id),
  ]
  const at = order.indexOf(id)
  if (!issueUuid || !org) return
  const current = () => watchedComments === issueUuid && commentsWatchEpoch === watchEpoch
  if (at === -1) {
    if (pinnedComments.has(id)) await refreshPinnedComment(id, order, issueUuid, org, current)
    return
  }
  for (let next = at + 1; next < order.length; next++) {
    const after = order[next]
    let page: FunctionReturnType<typeof api.snapshot.commentsBefore>
    try {
      page = await convex.query(api.snapshot.commentsBefore, {
        org_id: org,
        issue_id: issueUuid,
        before: after,
      })
    } catch (e) {
      if (!current()) return
      if (errData(e).code === 'bad_request' && commentsGap?.includes(after)) {
        commentsGap = commentsGap.filter((gone) => gone !== after)
        continue
      }
      console.error('[qivo] an older comment failed to load again:', e)
      return
    }
    if (!current()) return
    const fresh = page.comments.find((r) => r.id === id)
    patchHeldComment(id, fresh ? anchor([fresh])[0] : null, true)
    repaint({ thread: true })
    return
  }
}

/** Reads comment `id` again, held apart for an editor and older than
    every comment in `order` (refreshOlderComment). It reads the pages
    before the oldest comment `order` lists, walking back until a page
    holds it, which patches it, or starts the thread without it, which
    drops it as deleted. An anchor the server calls no comment now gives
    way to the next one in `order`. `current` says whether the same thread
    is still watched. */
async function refreshPinnedComment(
  id: string,
  order: readonly string[],
  issueUuid: string,
  org: string,
  current: () => boolean,
) {
  let next = 0
  let before: string | undefined = order[0]
  // a thread holds at most the comment cap, 20 pages of 50, so this ends
  for (let reads = 0; before !== undefined && reads < 100; reads++) {
    let page: FunctionReturnType<typeof api.snapshot.commentsBefore>
    try {
      page = await convex.query(api.snapshot.commentsBefore, {
        org_id: org,
        issue_id: issueUuid,
        before,
      })
    } catch (e) {
      if (!current()) return
      if (errData(e).code === 'bad_request' && before === order[next]) {
        before = order[++next]
        continue
      }
      console.error('[qivo] a comment held for its editor failed to load again:', e)
      return
    }
    if (!current()) return
    const fresh = page.comments.find((r) => r.id === id)
    if (fresh || !page.earlier) {
      patchHeldComment(id, fresh ? anchor([fresh])[0] : null, true)
      repaint({ thread: true })
      return
    }
    before = page.comments[0]?.id
  }
}

/** Whether comment `id` of the watched thread is held outside the live
    window, in a run or apart, where no delivery reaches it. */
function heldBeforeWindow(id: string): boolean {
  return (
    olderComments.some((r) => r.id === id) ||
    newerComments.some((r) => r.id === id) ||
    pinnedComments.has(id) ||
    apartComments.has(id)
  )
}

/** Patches comment `id` wherever the watched thread holds it outside the
    live window with `edit`, or drops it for null. With `whole`, `edit` is
    the whole row, as a fresh read brings it. A gap whose run above it
    empties joins the thread's start (joinEmptyRun). */
function patchHeldComment(id: string, edit: Partial<Row<'comments'>> | null, whole = false) {
  const patch = (list: Row<'comments'>[]) =>
    edit === null
      ? list.filter((r) => r.id !== id)
      : list.map((r) => (r.id === id ? (whole ? (edit as Row<'comments'>) : { ...r, ...edit }) : r))
  olderComments = patch(olderComments)
  newerComments = patch(newerComments)
  for (const held of [pinnedComments, apartComments]) {
    const row = held.get(id)
    if (row && edit === null) held.delete(id)
    else if (row && edit) held.set(id, whole ? (edit as Row<'comments'>) : { ...row, ...edit })
  }
  joinEmptyRun()
}

/* --- refusals over a field someone else changed ----------------------------
   The server refuses an edit whose `expected` no longer matches what it
   stores (convex/model/expected.ts, reason field_changed). The person must
   learn of every such refusal, so its notice stays until they close it.
   Every refusal joins the notice while it is open, so one notice holds them
   all however many there are, and a refusal of an edit built on one of the
   person's own refused edits joins that edit's line ("Your 2 changes were
   discarded"). */

/** What send() knew about a field_changed refusal, for its notice. */
type FieldRefusalContext = {
  layer: Layer
  kept: boolean
  deletes?: boolean
  batch?: number
  keepMine?: boolean
}
const fieldRefusals = new WeakMap<object, FieldRefusalContext>()

/** How far a change may lie outside a time offline and still count as made
    while the person was offline, for clocks that differ. */
const OFFLINE_SLACK_MS = 5_000
/** How many refused layers the store remembers for chained refusals. */
const REFUSED_LAYERS_KEPT = 200

type FieldNoticeLine = {
  refusal: FieldRefusal
  box: FieldNoticeBox
  record: () => string
  writer: () => Writer
}
type FieldNoticeBox = { key: string; lines: FieldNoticeLine[] }
let fieldNoticeBox: FieldNoticeBox | null = null
let fieldNoticeSeq = 0
// layer id of a refused edit to its notice line
const refusedLines = new Map<number, FieldNoticeLine>()

/* Person `id`'s name as the store knows it now, from the signed-in
   person's own profiles or the profile cache (P.person), or undefined while it does not, for a
   sentence that names them with its own words in the name's place. */
const knownName = (id: string | null | undefined): string | undefined => {
  const person = PLANNER.person(id)
  return person?.state === 'ok' ? person.name : undefined
}

/* How a notice names the record a change is about, from the rows on
   screen, and who wrote it. */
const fieldLookup = {
  record(change: FieldChange, seenName?: string): string {
    return fieldLookup.recordLabel(change, seenName)()
  },
  recordLabel(change: FieldChange, seenName?: string): () => string {
    // a task by its key as the screen shows it: the window's answer, else
    // the number a view's answer brought, else 'a task'
    const task = (id: string | undefined) => {
      const shown = id && PLANNER.taskShown(id)?.key
      const num = id && !shown ? viewRows.numberOf(id) : undefined
      const key = shown || (num === undefined ? null : `${ISSUE_PREFIX}-${num}`)
      return () => key ?? tr('task')
    }
    const named = (name: string | undefined, fallback: TextKey<'planner'>) => () =>
      seenName ?? name ?? tr(fallback)
    switch (change.record) {
      case 'task':
        return task(change.id)
      case 'comment': {
        const comment = rows.comments.get(change.id)
        if (!comment) return () => tr('comment')
        const key = task(comment.issue_id)
        return () => tr('commentOn', { task: key() })
      }
      case 'milestone': {
        const name = seenName ?? milestoneOnScreen(change.id)?.name
        return () => (name ? tr('milestoneNamed', { name }) : tr('milestone'))
      }
      case 'project':
        return named(PLANNER.project(change.id)?.name, 'project')
      case 'grant': {
        const who = knownName(change.of) ?? rows.teams.get(change.of ?? '')?.name
        const where = PLANNER.project(change.id)?.name
        return () => (who && where ? tr('userAccess', { who, where }) : tr('accessLevel'))
      }
      case 'team':
        return named(rows.teams.get(change.id)?.name, 'team')
      case 'label':
        // the store holds no label, so a notice names one by what the page
        // showed
        return () => (seenName ? tr('labelNamed', { name: seenName }) : tr('label'))
      case 'profile':
        return named(knownName(change.id), 'person')
      case 'organization':
        return () => tr('theOrganization')
      case 'link': {
        const from = task(change.id)
        const to = task(change.of)
        return () => tr('taskLink', { from: from(), to: to() })
      }
    }
  },
  writer(profileId: string): Writer {
    if ([...myProfiles.values()].includes(profileId)) return 'you'
    const name = knownName(profileId)
    return name ? { name } : null
  },
}

/* Whether refused write `e` waited through a lost connection while one of
   `changes` was made. */
function changedWhileOffline(e: unknown, changes: readonly FieldChange[]): boolean {
  const windows = (typeof e === 'object' && e !== null && offlineWaits.get(e)) || []
  return changes.some((change) => {
    const at = change.at ? Date.parse(change.at) : Number.NaN
    return windows.some(
      (w) => at >= w.from - OFFLINE_SLACK_MS && (w.to === null || at <= w.to + OFFLINE_SLACK_MS),
    )
  })
}

/** Shows the notice of a field_changed refusal `e`, joining a recent
    notice, or the line of the person's own refused edit this one built on. */
function noticeFieldChanged(e: unknown) {
  const changes = errData(e).changes ?? []
  const context = e instanceof ConvexError ? fieldRefusals.get(e) : undefined
  const layer = context?.layer
  // an edit made on top of one of mine the server refused fails with it
  const seenFrom = layer?.seenFrom
  // a line of the same kind only, so it keeps saying what became of each
  // change: a kept draft, a delete or a discarded change
  const chained = seenFrom
    ? changes
        .map((change) => refusedLines.get(seenFrom.get(change.field) ?? -1))
        .find(
          (line) =>
            line !== undefined &&
            !!line.refusal.kept === !!context?.kept &&
            !!line.refusal.keepMine === !!context?.keepMine &&
            !!line.refusal.deletes === !!context?.deletes,
        )
    : undefined
  if (chained) {
    chained.refusal.count++
    if (layer) rememberRefused(layer.id, chained)
    showFieldNotice(chained.box)
    return
  }
  const box = fieldNoticeBox ?? { key: `field-changed-${++fieldNoticeSeq}`, lines: [] }
  fieldNoticeBox = box
  // the name the person saw, since the screen may still show their own new one
  const over = layer?.over
  const seenName =
    over && over.id === changes[0]?.id && typeof over.fields.name === 'string'
      ? over.fields.name
      : undefined
  const writer = refusalWriter(changes, fieldLookup)
  const line: FieldNoticeLine = {
    record: changes[0] ? fieldLookup.recordLabel(changes[0], seenName) : () => '',
    writer: () => writer,
    refusal: {
      changes,
      count: 1,
      seenName,
      kept: context?.kept,
      keepMine: context?.keepMine,
      deletes: context?.deletes,
      batch: context?.batch,
      offline: changedWhileOffline(e, changes),
    },
    box,
  }
  box.lines.push(line)
  if (layer) rememberRefused(layer.id, line)
  showFieldNotice(box)
}

/** The sentence for field_changed refusal `e` of a settings field that keeps
    the person's text until they choose Keep mine, shown beside the field
    rather than as a notice. */
function keptFieldText(e: unknown): string {
  return refusalLine(
    { changes: errData(e).changes ?? [], count: 1, kept: true, keepMine: true },
    fieldLookup,
  )
}

/** Runs `save.keepDraft` for a write the store awaited without a paint
    (setDisplayName, setOrgSlug) when the server refused it with
    field_changed, with the value now on screen and who wrote the one the
    server keeps, as send() does for a painted write. */
function keepAwaitedDraft(e: unknown, save: FieldSave, shown: unknown) {
  if (errData(e).reason !== FIELD_CHANGED || !save.keepDraft) return
  const by = refusalWriter(errData(e).changes ?? [], fieldLookup)
  guarded(() => save.keepDraft?.(shown, by))
}

function rememberRefused(layerId: number, line: FieldNoticeLine) {
  refusedLines.set(layerId, line)
  if (refusedLines.size > REFUSED_LAYERS_KEPT) {
    const oldest = refusedLines.keys().next().value
    if (oldest !== undefined) refusedLines.delete(oldest)
  }
}

function showFieldNotice(box: FieldNoticeBox) {
  const getText = () => noticeText(box.lines.map((line) => refusalLine(line.refusal, line)))
  // a closed notice takes no more lines; a later refusal opens a new one
  const onDismiss = () => {
    if (fieldNoticeBox === box) fieldNoticeBox = null
  }
  window.showToast?.(getText(), 'error', { sticky: true, key: box.key, onDismiss, getText })
}

/* The two awaited restores share one refusal voice: a `rule` (or not_found)
   sentence is quoted, forbidden reads the fixed permission line. */
function restoreErrorText(e: unknown): string {
  const d = errData(e)
  if (refusedAsPaused(e)) return refusalPauseText(e)
  if (readOnly(d) && d.message) return String(refusalMessage(d))
  if (orgDeleting(d)) return tr('organizationDeleting')
  if (d.code === 'forbidden') return tr('forbiddenShort')
  if (d.message) return tr('restoreReason', { reason: asSentence(String(d.message)) })
  return tr('restoreFailed')
}

/* A Deleted items call the server refused whole, in the restore refusal voice
   above: the pause sentence while edits pause, the read-only reason,
   the fixed permission line, a rule's own sentence after what failed.
   Anything else (offline, a server fault) asks for another try. */
function deletedItemsErrorText(e: unknown, kind: 'restore' | 'purge'): string {
  const { text, alone } = deletedReasonText(e)
  return alone ? text : tr(kind === 'restore' ? 'restoreReason' : 'purgeReason', { reason: text })
}

/** Why the server refused a Deleted items call whole, as a sentence of its
    own: the pause, billing's read-only sentence, the organization's
    deletion and the permission line stand `alone`; a rule's sentence and
    "Try again." follow what failed. */
function deletedReasonText(e: unknown): { text: string; alone: boolean } {
  if (refusedAsPaused(e)) return { text: refusalPauseText(e), alone: true }
  return deletedRefusal(errData(e))
}

function deletedRefusal(d: ErrData): { text: string; alone: boolean } {
  if (readOnly(d) && d.message) return { text: String(refusalMessage(d)), alone: true }
  if (orgDeleting(d)) return { text: tr('organizationDeleting'), alone: true }
  if (d.code === 'forbidden') return { text: tr('forbidden'), alone: true }
  if (d.code === 'rule' && d.message) return { text: asSentence(String(d.message)), alone: false }
  return { text: tr('retry'), alone: false }
}

function deletedStopNotice(
  kind: DeletedAction['kind'],
  stop: DeletedStop,
  name: string | undefined,
  failure: ErrData,
  noun: (count: number) => string,
) {
  return () =>
    stopText(
      kind,
      {
        ...stop,
        org_name: name ?? tr('organization'),
        reason: deletedRefusal(failure).text,
      },
      noun,
    )
}

function deletedPauseNotice(
  kind: DeletedAction['kind'],
  tallies: readonly DeletedLaneTally[],
  noun: (count: number) => string,
  reason: () => string,
) {
  return () => pauseText(kind, tallies, noun, reason())
}

/** What one restore or Delete now call answered, in the words both share. */
type DeletedAnswer<Reason> = {
  done: string[]
  refused: { id: string; reason: Reason }[]
  deferred: string[]
  stepping: string[]
}

/** How the store sends one kind of Deleted items call. */
type DeletedCalls<Reason> = {
  kind: 'restore' | 'purge'
  limit: Limit
  ref: FunctionReference<'mutation'>
  call: (orgId: string, ids: string[]) => Promise<DeletedAnswer<Reason>>
}

/** What a restore or Delete now refuses while another one runs. */
export const DELETED_BUSY_TEXT = () => tr('busy')

/* The deferred items the store watches until it can send them again
   (watchDeferred), each with the way to stop its watch. */
const deferredWatches = new Map<string, () => void>()

/* What waits for edits to resume, such as a deferred item's second send
   that the pause refused or stopped (watchDeferred). Each runs once, when
   neither the save pause nor snapshot trouble holds any more. */
const afterPause = new Set<() => void>()

/* How many times edits have resumed (resumeAfterPause), so a write can
   tell whether a pause ended between its send and its answer. */
let pauseEnds = 0

/** Runs what waits for edits to resume, once both pauses have ended. */
function resumeAfterPause() {
  // one pause can end while the other still holds
  if (snapshotTrouble || savePause()) return
  pauseEnds += 1
  const waiting = [...afterPause]
  afterPause.clear()
  for (const run of waiting) run()
}

/** Runs `run` once edits resume after a write the pause refused, whose
    send began when pauseEnds was `since`. A pause that ended before the
    refusal came back has already run what waited for it, so `run` goes at
    once when edits have resumed since and no pause holds now; otherwise it
    waits for the next resumeAfterPause. */
function afterPauseSince(since: number, run: () => void) {
  if (pauseEnds !== since && !snapshotTrouble && !savePause()) run()
  else afterPause.add(run)
}

/** Sets P.deletedAction and shows it on the page. */
function setDeletedAction(next: DeletedAction | null) {
  PLANNER.deletedAction = next
  emit('deleted')
}

/** Shows the deferred items the store watches (P.deletedWaiting). */
function showDeletedWaiting() {
  PLANNER.deletedWaiting = new Set(deferredWatches.keys())
  emit('deleted')
}

/** Stops every deferred item's watch, as the store's end does. */
function stopDeferredWatches() {
  // a stop takes its own entry out, which a Map's walk allows
  for (const stop of deferredWatches.values()) stop()
  deferredWatches.clear()
  afterPause.clear()
  PLANNER.deletedWaiting = new Set()
}

/** Sends one restore call of `ids` in organization `orgId`
    (deletedItems.restore), marked `bulk` as part of a restore of several
    items, and answers it in the words both kinds of call share. */
async function restoreCall(
  orgId: string,
  ids: string[],
  bulk: boolean,
): Promise<DeletedAnswer<RestoreRefusal>> {
  const answer = await sendAwaited(
    api.deletedItems.restore,
    { org_id: orgId, ids, ...(bulk ? { bulk } : {}) },
    'none',
  )
  // a server answer names every list; a missing one is empty
  return {
    done: answer.restored,
    refused: answer.refused,
    deferred: answer.deferred ?? [],
    stepping: answer.stepping ?? [],
  }
}

/** Sends one Delete now call of `ids` in organization `orgId`
    (deletedItems.purge), answered as restoreCall answers. */
async function purgeCall(orgId: string, ids: string[]): Promise<DeletedAnswer<PurgeRefusal>> {
  const answer = await sendAwaited(api.deletedItems.purge, { org_id: orgId, ids }, 'none')
  return { done: answer.purged, refused: answer.refused, deferred: [], stepping: [] }
}

/* Sends restore calls (restoreCall). */
const RESTORE_CALLS = (bulk: boolean): DeletedCalls<RestoreRefusal> => ({
  kind: 'restore',
  limit: LIMITS.restoreBatch,
  ref: api.deletedItems.restore,
  call: (orgId, ids) => restoreCall(orgId, ids, bulk),
})

/* Sends Delete now calls (purgeCall). */
const PURGE_CALLS: DeletedCalls<PurgeRefusal> = {
  kind: 'purge',
  limit: LIMITS.purgeBatch,
  ref: api.deletedItems.purge,
  call: purgeCall,
}

/* Runs a restore or Delete now of `items` on the shared runner
   (lib/batchRunner.ts runLanes) by planOf's plan: one lane an organization,
   its calls of at most the call's limit of ids one after another, a long
   action on the app's shared lanes. 25 ids a call is the server's own cap
   (LIMITS.restoreBatch, LIMITS.purgeBatch): a restore call spends one
   budget shared by its items, a quarter of a step's
   (convex/model/deletedItems.ts CALL), and leaves the rest of a large item
   to its steps, so more ids make a call no longer than its budget. Its
   progress is P.deletedAction, which the page shows however often it is
   left and opened again; `resend`, the
   second send of a deferred item, keeps out of it.

   It sends nothing and answers the ids as failed while another action runs
   (unless `resend`) or the pause refuses the write, which the page words.
   A refusal stops its organization's lane and leaves its later ids unsent;
   the pause stops every lane before its next call; a store epoch change
   ends it quietly; a fault ends it, marks the ids of the calls in flight
   unknown and says so. Each deferred id, at most DEFERRED_MOST an action,
   is watched until it can be sent again (watchDeferred); the rest count as
   unsent. An action of one round never toasts from here, as the page words
   its outcome. A long one ends with a toast wherever the person is, each
   organization a refusal stopped with a sticky toast, and the pause with
   one that counts what every organization did, finished, refused or
   paused, while a refused organization's refusals and unsent calls stay in
   its own toast; a later run that finishes in an organization takes its
   stop toast away. */
async function runDeletedItems<Reason>(
  items: readonly DeletedTarget[],
  calls: DeletedCalls<Reason>,
  o: { bulk?: boolean; resend?: boolean } = {},
): Promise<DeletedItemsOutcome<Reason>> {
  const outcome: DeletedItemsOutcome<Reason> = {
    done: [],
    stepping: [],
    refused: [],
    deferred: [],
    failed: [],
    unsent: [],
    unknown: [],
    error: null,
    paused: false,
  }
  const ids = [...new Set(items.map((item) => item.id))]
  if (ids.length === 0) return outcome
  if (!o.resend && deletedBusy(PLANNER.deletedAction))
    return { ...outcome, failed: ids, error: DELETED_BUSY_TEXT() }
  // the page says the pause in its own toast
  if (refusePausedWrite(calls.ref, true))
    return {
      ...outcome,
      failed: ids,
      error: pausedNotice(getFunctionName(calls.ref)).message,
      paused: true,
    }
  const { kind } = calls
  const plan = planOf(items, calls.limit.max)
  const noun = itemsNounFor(items, plan.total)
  const epoch = storeEpoch
  const live = () => epoch === storeEpoch
  const known = new Map(items.map((item) => [item.id, item]))
  const orgName = (org: string) =>
    items.find((item) => item.org_id === org && item.org_name)?.org_name ?? rows.orgs.get(org)?.name
  type LaneState = {
    next: number
    flying: readonly string[] | null
    error: unknown
    done: number
    stepping: number
    deferred: string[]
    refused: number
  }
  const lanes = new Map<string, LaneState>(
    plan.lanes.map((lane) => [
      lane.org_id,
      { next: 0, flying: null, error: undefined, done: 0, stepping: 0, deferred: [], refused: 0 },
    ]),
  )
  const laneOf = (lane: DeletedLane) => lanes.get(lane.org_id) as LaneState
  const pending = new Set(ids)
  const stops: DeletedStop[] = []
  const notices = new Map<string, () => string>()
  let pauseReason: (() => string) | undefined
  let lanesDone = 0
  let action: DeletedAction | null = o.resend
    ? null
    : {
        kind,
        state: 'running',
        long: plan.long,
        noun,
        total: plan.total,
        done: 0,
        refused: 0,
        lanes: plan.lanes.length,
        lanesDone: 0,
        pending: ids,
        stops: [],
      }
  const show = (patch: Partial<DeletedAction>) => {
    if (action === null) return
    action = { ...action, ...patch, pending: [...pending] }
    setDeletedAction(action)
  }
  if (action) setDeletedAction(action)
  const refusedCount = () => outcome.refused.length + outcome.failed.length
  let ran: { finished: DeletedLane[]; stops: LaneStop<DeletedLane>[] } | null
  try {
    ran = await runLanes<DeletedLane, DeletedAnswer<Reason>>({
      lanes: plan.lanes,
      // a long action shares the app's lanes with every other large action
      pool: plan.long ? LANE_POOL : undefined,
      live,
      send: async (lane) => {
        const at = laneOf(lane)
        const batch = lane.calls[at.next]
        at.next += 1
        at.flying = batch
        try {
          return await calls.call(lane.org_id, [...batch])
        } catch (error) {
          console.error('[qivo] deleted items call failed:', error)
          at.error = error
          throw error
        }
      },
      more: (lane) => laneOf(lane).next < lane.calls.length,
      pauseOf: (error) => {
        if (!refusedAsPaused(error)) return null
        pauseReason ??= batchPauseReason(error)
        return refusalPauseText(error)
      },
      reasonOf: (error) => deletedReasonText(error).text,
      onAnswer: (lane, answer) => {
        const at = laneOf(lane)
        for (const id of at.flying ?? []) pending.delete(id)
        at.flying = null
        at.done += answer.done.length
        at.stepping += answer.stepping.length
        at.deferred.push(...answer.deferred)
        at.refused += answer.refused.length
        outcome.done.push(...answer.done)
        outcome.refused.push(...answer.refused)
        outcome.deferred.push(...answer.deferred)
        outcome.stepping.push(...answer.stepping)
        if (at.next >= lane.calls.length) lanesDone += 1
        show({ done: outcome.done.length, refused: refusedCount(), lanesDone })
      },
      onStop: ({ lane, reason, paused }) => {
        if (paused) outcome.paused = true
        const at = laneOf(lane)
        if (at.flying !== null) {
          // the call the refusal answered, refused whole
          outcome.failed.push(...at.flying)
          at.refused += at.flying.length
          for (const id of at.flying) pending.delete(id)
          at.flying = null
        }
        const left = lane.calls.slice(at.next).flat()
        outcome.unsent.push(...left)
        for (const id of left) pending.delete(id)
        outcome.error ??=
          at.error === undefined || o.resend ? reason : deletedItemsErrorText(at.error, kind)
        const name = orgName(lane.org_id)
        const stop = {
          org_id: lane.org_id,
          org_name: name ?? tr('organization'),
          total: lane.calls.flat().length,
          done: at.done,
          refused: at.refused,
          unsent: left.length,
          reason,
          paused,
        }
        stops.push(stop)
        if (plan.long && !o.resend && !paused) {
          const laneNoun = itemsNounFor(items.filter((item) => item.org_id === lane.org_id))
          notices.set(lane.org_id, deletedStopNotice(kind, stop, name, errData(at.error), laneNoun))
        }
        show({ refused: refusedCount(), stops: [...stops] })
      },
    })
  } catch (fault) {
    if (!live()) return outcome
    reportFault(fault)
    for (const lane of plan.lanes) {
      const at = laneOf(lane)
      if (at.flying !== null) outcome.unknown.push(...at.flying)
      outcome.unsent.push(...lane.calls.slice(at.next).flat())
    }
    pending.clear()
    show({ state: 'stopped' })
    toast(faultText(kind))
    return outcome
  }
  if (ran === null) return outcome
  // the deferred past what one action watches are left unsent
  const overflow = outcome.deferred.splice(DEFERRED_MOST)
  outcome.unsent.push(...overflow)
  if (!o.resend) {
    const deferred = new Set(outcome.deferred)
    for (const id of outcome.deferred)
      watchDeferred(known.get(id) ?? { id, org_id: '' }, o.bulk === true, deferred)
  }
  show({ state: stops.length > 0 ? 'stopped' : 'finished' })
  if (!plan.long || o.resend) return outcome
  const keyOf = (org: string) => `deleted-${kind}:${org}`
  // an organization that finished now leaves no stop toast of an earlier run
  for (const lane of ran.finished) dropStopToast(keyOf(lane.org_id))
  if (stops.every((stop) => !stop.paused)) dropStopToast(keyOf('pause'))
  for (const [org, getText] of notices) showStopToast(keyOf(org), getText)
  const pauses = stops.filter((stop) => stop.paused)
  if (pauseReason) {
    // the pause's toast is the action's end, so it counts what every
    // organization did, the finished and the refused ones too; a refused
    // one's refusals and unsent calls stay in its own toast
    const refusedIn = new Set(stops.filter((stop) => !stop.paused).map((stop) => stop.org_id))
    const watched = new Set(outcome.deferred)
    const tallies = plan.lanes.map((lane) => {
      const at = laneOf(lane)
      const following = at.deferred.filter((id) => watched.has(id)).length
      // a refused organization has no paused stop, so it adds none here
      const unsent = pauses.find((stop) => stop.org_id === lane.org_id)?.unsent ?? 0
      return {
        org_name: orgName(lane.org_id),
        done: at.done,
        stepping: at.stepping,
        following,
        refused: refusedIn.has(lane.org_id) ? 0 : at.refused,
        // the deferred past what one action watches were not sent
        unsent: unsent + at.deferred.length - following,
      }
    })
    showStopToast(keyOf('pause'), deletedPauseNotice(kind, tallies, noun, pauseReason))
  }
  if (stops.length > 0) return outcome
  const { getText, tone } = endNotice({
    kind,
    asked: items,
    done: outcome.done.length,
    stepping: outcome.stepping.length,
    refused: refusedCount(),
    following: outcome.deferred.length,
    unsent: outcome.unsent.map((id) => known.get(id)),
  })
  if (tone === 'success') toast(getText(), 'success')
  else window.showToast?.(getText(), 'error', { sticky: true, getText })
  return outcome
}

/* Watches deferred item `item` (deletedItems.item, through watchLive and
   not the visibility gate, as a pending save goes on in a hidden tab)
   until it can be sent again, and sends it in a call of its own, marked
   bulk when its first call was. The watch goes on after the page is left
   and ends quietly when the item leaves Deleted items, when it is sent
   and restored, and when the store's epoch changes. It ends with
   "Couldn't restore <name>. <reason>" when the second send is refused,
   when the item's row says another reason than its deleted project once
   that project is back, and when the project item it waits for went back
   to ready or stuck after its restore failed; `siblings`, the action's
   other deferred items, are watched for themselves, so one that waits for
   another waits without judging it. A re-send skips the busy rule, so a
   new action may run beside the watches, and honors the pause. When the
   pause refuses it or stops its call, the watch goes on and judges the
   last row it took again once edits resume (afterPauseSince), at once when
   they resumed before the refusal came back, or on the row's next answer,
   whichever comes first. */
function watchDeferred(item: DeletedTarget, bulk: boolean, siblings: ReadonlySet<string>) {
  if (deferredWatches.has(item.id)) return
  const epoch = storeEpoch
  let target = item
  let ended = false
  let sending = false
  // the row the watch took last, which the end of a pause judges again
  let last: DeletedRow | null = null
  let holder: { id: string; stop: () => void } | null = null
  const stops: (() => void)[] = []
  const end = (reason?: string) => {
    if (ended) return
    ended = true
    afterPause.delete(again)
    for (const stop of stops) stop()
    holder?.stop()
    if (deferredWatches.get(item.id) === stopAll) {
      deferredWatches.delete(item.id)
      if (epoch === storeEpoch) showDeletedWaiting()
    }
    if (reason !== undefined && epoch === storeEpoch)
      toast(tr('restoreNamed', { name: targetName(target), reason }), 'error')
  }
  const stopAll = () => end()
  /** Judges the last row again, once edits resume after a paused send. */
  const again = () => {
    if (!ended && !sending && last !== null) judge(last)
  }
  const resend = (row: DeletedRow) => {
    sending = true
    // a pause can end before this send's answer comes back
    const since = pauseEnds
    void runDeletedItems([row], RESTORE_CALLS(bulk), { bulk, resend: true }).then((outcome) => {
      sending = false
      if (ended || epoch !== storeEpoch) return
      const refused = outcome.refused.find((r) => r.id === row.id)
      if (refused) return end(refusalText(refused.reason))
      // the pause is no refusal of the item, which waits for edits to resume
      if (outcome.paused) return afterPauseSince(since, again)
      if (outcome.failed.includes(row.id) || outcome.unknown.includes(row.id))
        return end(outcome.error ?? tr('retry'))
      end()
    })
  }
  const watchHolder = (id: string) => {
    if (holder?.id === id || siblings.has(id)) return
    holder?.stop()
    holder = {
      id,
      stop: watchLive<DeletedRow | null>(api.deletedItems.item, { id }, (result) => {
        if (ended || !('value' in result)) return
        const state = result.value?.state
        // its project item's restore failed, so the item stays behind it
        if (state === 'ready' || state === 'stuck') end(tr('projectRestoreFailed'))
      }),
    }
  }
  /** Sends the item again, waits or ends, as its row says now. */
  function judge(row: DeletedRow) {
    target = row
    if (row.state === 'stuck') return end(refusalText('stuck'))
    if (row.state !== 'ready') return
    if (row.can_restore) return resend(row)
    const blocked = row.blocked
    if (blocked?.reason === 'project_deleted' || blocked?.reason === 'parent_deleted') {
      if (blocked.item_id !== undefined) watchHolder(blocked.item_id)
      return
    }
    end((blocked ? blockedText(blocked) : null) ?? refusalText(blocked?.reason ?? 'no_access'))
  }
  deferredWatches.set(item.id, stopAll)
  showDeletedWaiting()
  const stopRow = watchLive<DeletedRow | null>(api.deletedItems.item, { id: item.id }, (result) => {
    if (ended) return
    if (epoch !== storeEpoch) return end()
    // a failed read keeps watching; the next answer decides
    if (!('value' in result) || sending) return
    const row = result.value
    // the item left Deleted items
    if (row === null) return end()
    last = row
    judge(row)
  })
  // a watch that joined an answer can end before it hands back its stop
  if (ended) stopRow()
  else stops.push(stopRow)
}

/* A refused project create names what disappeared, followed by the reason
   when a rule, billing or permission refusal carries one (a forbidden create
   says who can create projects); every other refusal would read
   "Couldn't save", which does not say a project is gone. */
function toastCreateProjectError(e: unknown, label: string) {
  const d = errData(e)
  if (refusedAsPaused(e)) {
    toastPaused({ message: refusalPauseText(e), reason: d.reason })
    return
  }
  const m = d.message ? String(refusalMessage(d)) : ''
  const reason = m && asSentence(m)
  if ((d.code === 'rule' || readOnly(d) || orgDeleting(d)) && reason) {
    toast(tr('createReason', { label, reason }))
    return
  }
  if (d.code === 'forbidden') {
    toast(
      reason ? tr('createForbiddenReason', { label, reason }) : tr('createForbidden', { label }),
    )
    return
  }
  toast(tr('createFailed', { label }))
}

/* The sentence an upload URL's receiver refused a POST with, its
   `{"error": "…"}` (convex/machine/uploads.ts and the demo's receiver in
   convex/http.ts), or null when the answer holds none. The size the upload
   declared, the most an older ticket takes, a slow body, a used or expired
   URL and the demo's storage each explain themselves there. */
async function receiverRefusal(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown }
    return typeof body.error === 'string' && body.error.trim() ? body.error : null
  } catch {
    return null
  }
}

/** What an upload says when its POST ended without the receiver's answer:
    the connection dropped, or the hosting front end answered instead, as
    when a large file on a slow connection ran out of the time the receiver
    reads it for (convex/machine/uploads.ts uploadReadMs). Sending it again
    on the same connection fails the same way. */
const UPLOAD_NOT_FINISHED = () => tr('uploadInterrupted')

/* The private demo's reservation in upload URL `url`, a /demo-uploads/ URL
   (convex/files.ts demoUploadUrl), else null. cancelDemoReservation releases
   the reserved bytes if the receiver has not started reading the file. */
function demoReservation(url: string): string | null {
  try {
    const match = /^\/demo-uploads\/([^/]+)$/.exec(new URL(url).pathname)
    return match ? decodeURIComponent(match[1]) : null
  } catch {
    return null
  }
}

/* The upload ticket in upload URL `url`, an /attachment-uploads/ URL
   (convex/lib/fileTokens.ts attachmentUploadUrl), else null. A ticket's id
   is a lowercase UUID, the form of a new row's id. The app's attach takes
   it as the attachment's id, as a REST or MCP confirm does, so a confirm
   sent again, which finds an attachment by the id of the ticket it names
   (convex/model/attachments.ts completeUpload), finds only the one that
   ticket made. */
function uploadTicket(url: string): string | null {
  try {
    const match =
      /^\/attachment-uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(
        new URL(url).pathname,
      )
    return match ? match[1] : null
  } catch {
    return null
  }
}

/* Cancels the private demo's reservation in upload URL `url`
   (files.cancelDemoUpload), for a skipped or unanswered POST, and
   does nothing for any other URL. It does not wait for the answer, since a
   write sent on a dropped connection waits until the connection returns
   (lib/syncStatus.ts) and the failed upload says so at once. The cancel
   goes out then. One that fails is logged, and its reservation lapses at
   its expiry. */
function cancelDemoReservation(url: string) {
  const reservation = demoReservation(url)
  if (reservation === null) return
  void sendAwaited(api.files.cancelDemoUpload, { id: reservation }, 'none').catch((e) =>
    console.error('[qivo] the demo upload was not cancelled:', e),
  )
}

/* Discard must finish even when the connection drops. The ticket expires
   on the server if the cancellation cannot reach it. */
function cancelAttachmentUpload(org: string, task: string, id: string) {
  void sendAwaited(
    api.files.cancelAttachmentUpload,
    { org_id: org, issue_id: task, id },
    'none',
  ).catch(() => {})
}

/* A canceled POST counts as unanswered even if it never started, so the
   caller releases a pending demo reservation either way. */
type Posted = { storageId: string } | { refused: string } | { unanswered: true }

/* POSTs `file` to upload URL `url`. The POST's Content-Type is what lands
   in storage metadata and what the gateway serves back, so an empty type
   would break inline rendering. */
async function postUpload(url: string, file: Blob, signal?: AbortSignal): Promise<Posted> {
  if (signal?.aborted) return { unanswered: true }
  let res: Response
  try {
    res = await fetch(browserBackendUrl(url), {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
      signal,
    })
  } catch (e) {
    if (!signal?.aborted) console.error('[qivo] upload did not finish:', e)
    return { unanswered: true }
  }
  if (res.ok) {
    try {
      return { storageId: ((await res.json()) as { storageId: string }).storageId }
    } catch (e) {
      if (!signal?.aborted) console.error('[qivo] upload answer did not finish:', e)
      return { unanswered: true }
    }
  }
  if (!signal?.aborted) console.error('[qivo] upload failed:', res.status)
  const why = await receiverRefusal(res)
  return why === null ? { unanswered: true } : { refused: why }
}

export type AgentPicture = {
  id: string
  avatar: string | null
  portrait: number | null
  default_portrait?: number
  picture_version: string
  sampleUrl?: string | null
}

async function uploadAvatar(
  profileId: string,
  input: File | { prepared: File; agentOrgId: string },
) {
  const file = 'prepared' in input ? input.prepared : input
  const type = (file.type || '').toLowerCase().split(';')[0].trim()
  if (!(AVATAR_TYPES as readonly string[]).includes(type)) {
    return { error: tr('avatarFormat') }
  }
  const small = 'prepared' in input ? input.prepared : await avatarImage(file)
  if ((small ?? file).size > LIMITS.avatarSize.max * MIB)
    return { error: limitSentence(LIMITS.avatarSize) }
  if (!small) return { error: tr('avatarPrepare') }
  const url = await sendAwaited(
    api.files.avatarUploadUrl,
    {
      profile_id: profileId,
      size: small.size,
      ...('prepared' in input && { agent_org_id: input.agentOrgId }),
    },
    'none',
  )
  const posted = await postUpload(url, small)
  if ('refused' in posted) return { error: asSentence(posted.refused) }
  if ('unanswered' in posted) {
    cancelDemoReservation(url)
    return { error: UPLOAD_NOT_FINISHED() }
  }
  return { stored: posted.storageId as Id<'_storage'> }
}

/* The avatar mutators return an error SENTENCE (Settings toasts it verbatim).
   A refusal's own message — the set_avatar right, the type and size rules — is
   the best sentence there is; anything without one gets the fallback. */
function avatarErrorText(e: unknown, fallback: string): string {
  const d = errData(e)
  if (d.reason === FIELD_CHANGED)
    return refusalLine({ changes: d.changes ?? [], count: 1 }, fieldLookup)
  if (d.message) {
    const m = String(refusalMessage(d))
    return m.charAt(0).toUpperCase() + m.slice(1)
  }
  return fallback
}

/* setOrgSlug's refusal taxonomy: the whole point of the address being a
   field is that a refusal names what to do about it (the old 23505/23514
   constraint-sniffing, now first-class reasons). */
function slugErrorText(e: unknown): string {
  const d = errData(e)
  if (d.reason === FIELD_CHANGED) return keptFieldText(e)
  if (d.code === 'conflict') {
    if (d.reason === 'slug_taken') return tr('addressTaken')
    if (d.reason === 'slug_reserved') return tr('addressReserved')
    // slug_shape — a reserved word is also a perfectly well-shaped slug,
    // so the reason is the answer
    return tr('addressFormat')
  }
  if (orgDeleting(d)) return tr('organizationDeleting')
  if (d.code === 'forbidden') return tr('addressForbidden')
  if (d.message) {
    const m = String(refusalMessage(d))
    return m.charAt(0).toUpperCase() + m.slice(1)
  }
  return tr('addressFailed')
}

/* Writes the person did not make as a change: view preferences, the seat
   claim at boot, the Team sync stamp an edit leaves, the OAuth consent
   page's read, the upload addresses an upload asks for before its real
   write and the comment count a refused comment starts. The notice does not
   count them, and the crash note leaves them out. */
const BACKGROUND_WRITES = new Set([
  'prefs:save',
  'identity:claimMySeats',
  'teamSync:stamp',
  'oauthConnections:getContext',
  'files:uploadUrl',
  'files:cancelAttachmentUpload',
  'files:avatarUploadUrl',
  'appearance:createUpload',
  'appearance:cancelUpload',
  'comments:countThread',
])

/* What the crash note says a task write changed, by mutation, or by field
   for an edit. */
const TASK_CHANGE: Record<string, TextKey<'planner'>> = {
  'issues:create': 'noteNew',
  'issues:createParent': 'noteNewParent',
  'issues:createLinked': 'noteLinked',
  'issues:move': 'noteMove',
  'issues:archive': 'noteArchive',
  'issues:unarchive': 'noteRestore',
  'issues:deleteDeep': 'noteDelete',
  'issues:addLink': 'noteLink',
  'issues:removeLink': 'noteLink',
  'issues:subscribe': 'noteFollow',
  'issues:unsubscribe': 'noteFollow',
  'issues:setSubscriber': 'noteFollower',
  'comments:create': 'noteComment',
  'comments:update': 'noteEditComment',
  'comments:remove': 'noteRemoveComment',
  'files:attach': 'noteAttachment',
  'files:removeAttachment': 'noteRemoveAttachment',
  'labels:toggle': 'noteLabel',
}
const TASK_FIELD: Record<string, TextKey<'planner'>> = {
  title: 'fieldTitle',
  description: 'fieldDescription',
  status: 'fieldStatus',
  priority: 'fieldPriority',
  assignee_id: 'noteAssignee',
  reviewer_id: 'noteReviewer',
  parent_id: 'noteParent',
  start_week: 'noteSchedule',
  end_week: 'noteSchedule',
  due_date: 'noteDue',
  remaining_hours: 'noteRemaining',
  paused: 'notePause',
}
/* …and what any other write changed, by its module. */
const OTHER_CHANGE: Record<string, TextKey<'planner'>> = {
  issues: 'noteTaskChange',
  comments: 'noteCommentChange',
  projects: 'noteProjectChange',
  teams: 'noteTeamChange',
  labels: 'noteLabelChange',
  profiles: 'notePeopleChange',
  orgs: 'noteSetting',
  identity: 'noteOrganizationChange',
  tokens: 'noteKeyChange',
  apiAccess: 'noteKeyChange',
  oauthConnections: 'noteConnectionChange',
  files: 'notePictureChange',
  appearance: 'noteAppearanceChange',
  messages: 'noteInboxChange',
  deletedItems: 'noteDeletedChange',
  roadmap: 'noteRoadmapChange',
  projectNav: 'noteFavoriteChange',
}

const NOTE_KEYS = new Set<string>([
  ...Object.values(TASK_CHANGE),
  ...Object.values(TASK_FIELD),
  ...Object.values(OTHER_CHANGE),
  'newTask',
  'change',
])

function changeDescription(what: UnconfirmedChange['what']) {
  if (typeof what === 'string') return what
  const known = (key: string): key is TextKey<'planner'> => NOTE_KEYS.has(key)
  const labels = what.map((key) => tr(known(key) ? key : 'change'))
  return nameList(labels, currentLocale())
}

/** What the crash note says about write `name` with `args`: the key of the
    task it changes, when the store knows it, and what kind of change it is.
    `taskId` names the task when the args do not, such as for a removal
    whose paint already took the row away. A new task has no key yet: the
    one on screen is a preview the server can change. The note never holds
    the text or any other content of the change. */
function describeWrite(name: string, args: unknown, taskId = ''): UnconfirmedChange {
  if (name === 'issues:create') return { task: null, what: ['newTask'] }
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const issueId =
    taskId ||
    text(a.issue_id) ||
    text(a.source_id) ||
    (name === 'issues:removeLink' ? text(a.a) : '') ||
    (name.startsWith('issues:') ? text(a.id) : '') ||
    (name.startsWith('comments:') ? (rows.comments.get(text(a.id))?.issue_id ?? '') : '')
  // a task the window shows from its answer has its key there
  const org = text(a.org_id)
  const detail = PLANNER.detail
  const shown = detail?.task === issueId && (!org || detail.org === org) ? detail.view : null
  const task = shown?.key
  const fields =
    name === 'issues:update' && a.patch && typeof a.patch === 'object'
      ? [...new Set(Object.keys(a.patch).map((key) => TASK_FIELD[key] ?? 'change'))]
      : []
  if (task && fields.length) return { task, what: fields }
  if (task && TASK_CHANGE[name]) return { task, what: [TASK_CHANGE[name]] }
  return { task: null, what: [OTHER_CHANGE[name.split(':')[0]] ?? 'change'] }
}

/** The crash note's scope for a write: the organization it names, else the
    home organization, with the person's profile there. Null without one. */
function noteScope(args: unknown): string | null {
  const named =
    args && typeof args === 'object' && 'org_id' in args && typeof args.org_id === 'string'
      ? args.org_id
      : ''
  const org = named || HOME_ORG || [...myProfiles.keys()][0] || ''
  const profile = myProfiles.get(org)
  return org && profile ? `${org}:${profile}` : null
}

/** Every crash-note scope the signed-in person has now. */
const noteScopes = () => [...myProfiles].map(([org, profile]) => `${org}:${profile}`)

/* The inbox writes (messages.*) sent and not answered yet, which a bulk
   Inbox action waits for before it asks messages.bulkReach (askReach), so
   its plan sees them. */
const inboxWrites = new Set<Promise<unknown>>()

/* Sends one write to Convex, for send() and sendAwaited() only. They check
   the pause first; the check here is the backstop. A sent write counts as
   waiting (lib/syncStatus), and a change the person made is noted for the
   crash note (lib/unconfirmedNote), until the server answers. An inbox
   write is also in inboxWrites until then. A refusal notes a read-only
   organization, the organization it named and the times the socket was
   down while the write waited. */
function dispatch<M extends FunctionReference<'mutation'>>(
  mutation: M,
  args: FunctionArgs<M>,
  about: WriteAbout = {},
): Promise<FunctionReturnType<M>> {
  const epoch = storeEpoch
  if (DEMO_MODE && demoDisposed)
    return Promise.reject(new ConvexError({ code: 'forbidden', message: 'Your demo has expired.' }))
  const name = getFunctionName(mutation)
  if (isPausedWrite(name))
    return Promise.reject(new ConvexError({ code: 'paused', ...pausedNotice(name) }))
  const releaseUpdate = beginUpdateBlock()
  const change =
    about.background || BACKGROUND_WRITES.has(name) ? null : describeWrite(name, args, about.task)
  const scope = change && noteScope(args)
  const settleWaiting = syncStatus.track(change !== null)
  const clearNote = change && scope ? unconfirmedNote.add(scope, change) : null
  const answered = () => {
    settleWaiting()
    clearNote?.()
  }
  try {
    const sent: Promise<FunctionReturnType<M>> = convex.mutation(mutation, args)
    // beside the chain below, so the callers' timing stays as it was
    sent.then(answered, answered)
    if (name.startsWith('messages:')) {
      inboxWrites.add(sent)
      const settled = () => inboxWrites.delete(sent)
      sent.then(settled, settled)
    }
    return sent
      .then((result) => {
        // Awaited uploads have their own adoption after this promise. Refuse
        // late results here so they cannot restore bytes or rows from a demo
        // that the interface already disposed.
        if (DEMO_MODE && epoch !== storeEpoch)
          throw new ConvexError({ code: 'forbidden', message: 'Your demo has expired.' })
        return result
      })
      .catch((error) => {
        if (DEMO_MODE && epoch === storeEpoch && isDemoLifecycleRefusal(error))
          notifyDemoEnded(error)
        const orgId = args && 'org_id' in args ? args.org_id : undefined
        if (typeof error === 'object' && error !== null) {
          offlineWaits.set(error, settleWaiting())
          if (typeof orgId === 'string') refusedOrgs.set(error, orgId)
        }
        throw error
      })
      .finally(releaseUpdate)
  } catch (error) {
    answered()
    releaseUpdate()
    throw error
  }
}

// Compression, credential hashing and byte uploads span more than one
// mutation. Keep the entire operation protected, including the gaps, from a
// version reload and from a close without warning.
function withUpdateBlock<Args extends unknown[], Result>(
  operation: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    const releaseUpdate = beginUpdateBlock()
    const releaseUnsaved = holdUnsaved()
    try {
      return await operation(...args)
    } finally {
      releaseUnsaved()
      releaseUpdate()
    }
  }
}

/** Mints an agent key (qva) or personal MCP token (qvt) in the browser.
    Returns the one-time secret, its SHA-256 hex for the server and a new row
    id. Rejects outside a secure context, where crypto.subtle and randomUUID
    are missing, so callers that promise never to throw must call it inside
    their try. */
async function mintCredential(scheme: 'qva' | 'qvt') {
  const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  const secret = `${scheme}_${hex(crypto.getRandomValues(new Uint8Array(24)))}`
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return { id: crypto.randomUUID(), secret, hash: hex(new Uint8Array(digest)) }
}

/* --- minted file URLs (phase 7) ---------------------------------------------
   Attachment and avatar bytes serve through the token-checked HTTP gateway
   (/files/<uuid>, /avatars/<uuid> on the Convex site origin); the URLs come
   from files.mintUrls and live ~10 minutes.
   Attachments keep their signed URL; portraits prepare one decoded blob URL
   per `avatar:<profileId>:<storageId>`, the version from the signed-in
   person's own profile or the profile cache's face (pictureKey). Renewing an unchanged
   portrait checks access without dropping its source or downloading its
   bytes again. The store mints, renews and downloads only the caller's own
   pictures and those of the people its open pages, pickers and views name
   (wantPictures), in that order; a picture's mint still waiting in the
   queue when no view names it any more is dropped before its call goes,
   and a held picture nobody names keeps its bytes within the budget and
   shows again on one renewal (lib/avatarSources.ts).

   Every mint of the store goes through one queue (lib/mintQueue.ts): at
   most 100 ids a call, two calls at once, attachments and pictures never
   in one call and attachment calls first. The inline images of
   descriptions and comments load through one loader (lib/inlineImages.ts)
   near view, four at a time, behind P.attachmentUrl's row gate. Pictures
   download six at a time within a byte budget (lib/avatarSources.ts
   AVATAR_SOURCES) and repaint the store once a frame. While the page is
   hidden no mint call starts, nothing renews or downloads and no held
   picture is released.

   mintUrls is a QUERY but must be consumed ONE-SHOT (convex.query), never
   subscribed: exp comes from Date.now(), which is not a reactive dependency —
   a subscription would pin a stale exp forever. THIS cache owns refresh
   timing: rebuild() re-primes the named pictures expiring within the skew,
   a sweep covers idle tabs (avatars only; an inline image renews when it
   shows again), and expiry is re-checked here with the same skew the
   server's TTL was designed against. */
const MINT_SKEW = 120_000 // treat as stale this long before expiry
const MINT_SWEEP = 30_000 // access renewal, retry and stale-byte cleanup (avatars)
/** The attachment leases minted keeps, oldest first out. */
const MINTED_MAX = 1_000
const minted = new Map<string, { url: string; exp: number }>() // exp: unix SECONDS
/* Keys primeMint asked the queue for and has not handled the answer of.
   The queue forgets a key when its call answers, and primeMint takes the
   answer in a later microtask, so a rebuild in between would ask again. */
const mintingKeys = new Set<string>()
const mintQueue = createMintQueue(
  (org, ids) => convex.query(api.files.mintUrls, { org_id: org, ...ids }),
  {
    refused: (error) => error instanceof ConvexError,
    // a picture no open view names any more, and that is not one of the
    // caller's own, leaves the queue before its call goes (wantPictures)
    wanted: (request) => request.kind !== 'avatar' || namedPictureKeys.has(request.key),
  },
)
// a picture that waited for room and started by itself repaints as any does
const avatarSources = createAvatarSources({ changed: () => showPortraits() })

/* The people the open views name other than the signed-in person's own
   seats, which the root part sends, read by id and kept within
   PROFILE_CACHE.most (store/profileCache.ts). An answer repaints once a
   frame, as a picture does, and a change of the named people moves the
   wanted pictures (wantPictures). No right reads it: P.user and the rights
   helpers stay on the signed-in person's own profiles. */
const profileCache = createProfileCache({
  // read at each call, so a module that never names a person needs no live
  // transport
  live: {
    watch: (ref, args) => live.watch(ref, args),
    read: (token) => live.read(token),
    onTransition: (fn, options) => live.onTransition(fn, options),
  },
  held: (org, id) => rows.profiles.get(id)?.org_id === org,
  changed: () => showPortraits(),
  namedChanged: () => wantPictures(),
  watchVisibility,
})

/* The projects the open views, the scope, the dialogs and the task window
   name, read by id and kept within PROJECT_CACHE.most
   (store/projectCache.ts), the store's only source of project facts and
   of the caller's levels, as the workspace holds no project. A change of
   an entry or a state repaints once a frame (repaintFrame), also while
   every task loads, where a picture waits for the load: a rebuild, which
   shapes the cached facts, the number tags and P.contextVersion, then a
   workspace emit. P.project, P.levelOn and the lookups built on them
   answer from it. */
const projectCache = createProjectCache({
  live: {
    watch: (ref, args, sharing) => live.watch(ref, args, sharing),
    read: (token) => live.read(token),
    onTransition: (fn, options) => live.onTransition(fn, options),
  },
  changed: () => repaintFrame.schedule(),
  watchVisibility,
})
/* The facts of the cache's rows, by id, shaped in rebuild, each the same
   object while its row is unchanged. */
let cachedFacts: ReadonlyMap<string, ProjectFacts> = new Map()
const factsOfRow = new WeakMap<NavByIdRow, ProjectFacts>()
const factsOfSeed = new WeakMap<ProjectSeed, ProjectFacts>()

/* The person views P.person answers, by id, shaped in rebuild beside
   P.users from the signed-in person's own profiles and the cache, each
   keeping its identity while it is unchanged. */
let personViews: ReadonlyMap<string, PersonOk> = new Map()
/* The views of people the store cannot name yet, kept by state and id so
   each keeps its identity. */
const personStates = new Map<string, PersonView>()
const inlineImages = createInlineImages({
  held: (id) => attachmentHeld(id),
  mint: (id, fresh) => attachmentLease(id, fresh),
  forget: (id) => minted.delete(`att:${id}`),
})
let mintSweep: ReturnType<typeof setInterval> | null = null
let fileVisibility: (() => void) | null = null
/* Whether the page is hidden, which holds the pictures and the inline
   images (watchFileVisibility). */
let filesHidden = false
/* One repaint a frame for the pictures that became ready or failed and for
   the project cache's news together. Each repaint rebuilds the store and
   renders the whole app, so news of both in one frame repaints once. The
   project cache is the store's only source of projects, so a scope, a
   view's groups and the task window's rights wait for it. */
const repaintFrame = frameBatch(() => {
  rebuild()
  emit()
})

/* Clears every file URL and byte the store holds: the mint queue, the
   minted attachment leases, the inline images and the pictures, with the
   people the profile cache and the projects the project cache read, for
   sign-out, a demo's end and reinitialization. */
function clearAvatarSources() {
  mintQueue.clear()
  mintingKeys.clear()
  minted.clear()
  inlineImages.clear()
  profileCache.clear()
  projectCache.clear()
  cachedFacts = new Map()
  personViews = new Map()
  personStates.clear()
  namedPictures = []
  namedPictureKeys = new Set()
  avatarSources.clear()
  avatarSources.setPersistent(null)
  repaintFrame.cancel()
  if (mintSweep) clearInterval(mintSweep)
  mintSweep = null
}

/** The minted URL for a cache key, or null when absent/expiring. Synchronous
    by construction — callable from rebuild() and every render path. */
function mintedUrl(key: string): string | null {
  const hit = minted.get(key)
  return hit && hit.exp * 1000 - Date.now() > MINT_SKEW ? browserBackendUrl(hit.url) : null
}

/* Keeps attachment lease `lease` of `key`, dropping the expired ones and
   then the oldest past MINTED_MAX. */
function rememberMinted(key: string, lease: { url: string; exp: number }) {
  minted.delete(key)
  minted.set(key, lease)
  if (minted.size <= MINTED_MAX) return
  const now = Date.now() / 1000
  for (const [k, m] of minted) if (m.exp <= now) minted.delete(k)
  for (const k of minted.keys()) {
    if (minted.size <= MINTED_MAX) break
    minted.delete(k)
  }
}

/* The organization to mint attachment `attId` through, the one the watched
   task's attachments answer or the window's detail names it through, else
   undefined. */
function attachmentOrg(attId: string): string | undefined {
  return sectionAttachment(attId)?.org ?? detailAttachment(attId)?.org
}

/* P.attachmentUrl's row gate: whether the watched task's attachments
   answer or the window's detail names attachment `attId`. Every show of an
   inline image passes it first. */
function attachmentHeld(attId: string): boolean {
  return !!sectionAttachment(attId) || !!detailAttachment(attId)
}

/* The inline image loader's lease for attachment `attId`, behind the row
   gate: a fresh minted one, or one through the queue (`fresh` skips the
   minted one, after a gateway refusal). Its URL is the browser's. */
async function attachmentLease(attId: string, fresh: boolean): Promise<MintOutcome> {
  watchFileVisibility()
  const org = attachmentHeld(attId) ? attachmentOrg(attId) : undefined
  if (!org) return { state: 'missing' }
  const key = `att:${attId}`
  const hit = fresh ? null : minted.get(key)
  if (hit && hit.exp * 1000 - Date.now() > MINT_SKEW)
    return { state: 'lease', lease: { url: browserBackendUrl(hit.url), exp: hit.exp } }
  if (fresh) minted.delete(key)
  const epoch = storeEpoch
  const outcome = await mintQueue.request({ kind: 'attachment', id: attId, org, key })
  if (epoch !== storeEpoch) return { state: 'failed' }
  if (outcome.state !== 'lease') return outcome
  rememberMinted(key, outcome.lease)
  return { state: 'lease', lease: { ...outcome.lease, url: browserBackendUrl(outcome.lease.url) } }
}

/* The row gate as one check for many ids, for the inline images' sweep
   after a rebuild: the attachments answer's rows and the detail's images
   read once. */
function attachmentGate(): (attId: string) => boolean {
  let listed: Set<string> | null = null
  let named: Set<string> | null = null
  return (attId) => {
    if (listed === null) {
      const answer = sectionAnswers.attachments
      const watched = sectionsWatched.attachments
      listed = new Set(
        watched &&
          sectionAnswers.issue === watched.task &&
          answer !== null &&
          answer !== CREATING &&
          answer.state === 'ok'
          ? answer.rows.map((r) => r.id)
          : [],
      )
    }
    if (listed.has(attId)) return true
    if (named === null) {
      const text = PLANNER.detail?.view?.description
      named = text ? imageRefs(text) : new Set()
    }
    return named.has(attId.toLowerCase())
  }
}

type MintItem = { kind: 'attachment' | 'avatar'; id: string }

/** Mint URLs for every item that has no fresh one, through the mint queue.
    Resolves true when a displayed source changed — the caller's cue to
    REBUILD (the URLs are baked into the snapshot, so a bare emit is not
    enough). Never rejects: an item that cannot be minted leaves its
    consumer on the "unavailable" state, exactly like the old signing path.
    Items already waiting or on their way share their answer. */
async function primeMint(items: MintItem[]): Promise<boolean> {
  const epoch = storeEpoch
  const work: Promise<boolean>[] = []
  for (const it of items) {
    if (it.kind === 'attachment') {
      // an attachment's organization is its task's (mintUrls omits
      // foreign-org ids)
      const org = attachmentOrg(it.id)
      const key = `att:${it.id}`
      if (!org || mintedUrl(key)) continue
      mintingKeys.add(key)
      work.push(
        mintQueue.request({ kind: 'attachment', id: it.id, org, key }).then((outcome) => {
          mintingKeys.delete(key)
          if (epoch !== storeEpoch || outcome.state !== 'lease') return false
          rememberMinted(key, outcome.lease)
          return true
        }),
      )
      continue
    }
    // avatars are answered across every org I hold a seat in, so they go
    // through the home seat (or any seat, for a guest-only login)
    const key = pictureKey(it.id)
    if (!key) continue
    const org = HOME_ORG || myProfiles.keys().next().value || ''
    if (!org || mintingKeys.has(key) || !avatarSources.needsRefresh(key)) continue
    const ticket = avatarSources.ticket(key)
    mintingKeys.add(key)
    work.push(
      mintQueue.request({ kind: 'avatar', id: it.id, org, key }).then(async (outcome) => {
        // prepare marks the key pending before its first await, so no
        // rebuild can ask for it again in between
        mintingKeys.delete(key)
        // no view names it any more, which is no failure, and a view that
        // names it again mints it at once
        if (epoch !== storeEpoch || outcome.state === 'dropped') return false
        if (outcome.state === 'refused' || outcome.state === 'failed') {
          if (outcome.state === 'failed') console.warn('[qivo] url mint failed:', key)
          return avatarSources.failure(key, outcome.state === 'refused', ticket)
        }
        const lease = outcome.state === 'lease' ? outcome.lease : null
        // invisible/missing ids are silently OMITTED from the answer (the
        // portrait shows initials; no existence oracle). A snapshot
        // replacement can overtake either the mint or its byte fetch:
        // never attach a newer storage version to an old key.
        if (!lease || new URL(lease.url).searchParams.get('v') !== key.split(':').at(-1)) {
          if (avatarSources.failure(key, true, ticket)) showPortraits()
          return false
        }
        // One slow portrait must not hold the roster's ready faces.
        if (
          (await avatarSources.prepare(
            key,
            { ...lease, url: browserBackendUrl(lease.url) },
            ticket,
          )) &&
          epoch === storeEpoch
        )
          showPortraits()
        return false
      }),
    )
  }
  if (!work.length) return false
  return (await Promise.all(work)).some(Boolean)
}

/** Shows the portraits that became ready or failed, once a frame however
    many there are. While the task windows an ask subscribed are on their
    way, they wait for the next paint, which rebuilds from them: each one
    would repaint the whole workspace while the parts still to come need
    the page (store/liveParts.ts). */
function showPortraits() {
  repaintFrame.schedule()
}

/* The key of person `id`'s uploaded picture, `avatar:<profile id>:<storage
   id>`, from the signed-in person's own profile or the cache's face, or
   null for a person without one or not known. */
function pictureKey(id: string): string | null {
  const version =
    rows.profiles.get(id)?.avatar_storage_id ??
    (() => {
      const known = profileCache.look(id)
      return known.state === 'face' ? known.face.avatar : null
    })()
  return version ? `avatar:${id}:${version}` : null
}

/* The picture keys the store mints, renews and downloads, in order: the
   caller's own seats first, then the people the open views name
   (profileCache named), and the same keys as a set, which the mint queue
   asks before each call so a picture no view names any more is not
   minted. */
let namedPictures: { id: string; key: string }[] = []
let namedPictureKeys: ReadonlySet<string> = new Set()

/* Follows the people the open views name with the wanted pictures: hands
   their keys to the picture source in order and mints the due ones. The
   caller's own seats always count as named, since the app shows the
   caller's portrait on pages that name nobody, such as Settings › Account
   after an upload, the comment composer and the phone's header. */
function wantPictures() {
  const next: { id: string; key: string }[] = []
  const seen = new Set<string>()
  for (const id of [...myProfileSet, ...profileCache.named().map((person) => person.id)]) {
    if (seen.has(id)) continue
    seen.add(id)
    const key = pictureKey(id)
    if (key) next.push({ id, key })
  }
  const same =
    next.length === namedPictures.length && next.every((p, i) => p.key === namedPictures[i]?.key)
  namedPictures = next
  if (!same) {
    namedPictureKeys = new Set(next.map((p) => p.key))
    avatarSources.named(next.map((p) => p.key))
  }
  if (next.length > 0) startMintSweep()
  const need = picturesDue()
  if (need.length)
    void primeMint(need).then((grew) => {
      if (grew) showPortraits()
    })
}

/* The named pictures that need a mint now, in the named order. */
function picturesDue(): MintItem[] {
  if (filesHidden) return []
  const need: MintItem[] = []
  for (const { id, key } of namedPictures)
    if (avatarSources.needsRefresh(key)) need.push({ kind: 'avatar', id })
  return need
}

/* One sweep: releases pictures past their grace and mints the due ones. */
function sweepPictures() {
  if (filesHidden) return
  if (avatarSources.expire()) showPortraits()
  const need = picturesDue()
  if (need.length)
    void primeMint(need).then((grew) => {
      if (grew) showPortraits()
    })
}

/** Holds the mint queue, the pictures and the inline images while the
    page is hidden (lib/viewVisibility.ts, by visibility and not focus): no
    mint call starts, the sweep and the rebuild's prime skip, no picture is
    released, and no inline image starts a mint or a download. The calls
    and downloads on their way finish. On return the waiting mints go, the
    due pictures mint once, renewing the held ones without downloading
    them again, and the near images ask again. Started with the first
    picture or inline image, it lasts as long as the page. */
function watchFileVisibility() {
  if (fileVisibility) return
  fileVisibility = watchVisibility(({ visible }) => {
    const resumed = filesHidden && visible
    filesHidden = !visible
    mintQueue.pause(!visible)
    avatarSources.pause(!visible)
    inlineImages.pause(!visible)
    if (resumed) sweepPictures()
  })
}

/** Re-mint before anything goes stale. A rebuild already primes, but a tab
    nobody touches would otherwise watch its faces disappear at the TTL. */
function startMintSweep() {
  watchFileVisibility()
  if (mintSweep || typeof setInterval !== 'function') return
  mintSweep = setInterval(sweepPictures, MINT_SWEEP)
}

/* Agent-key rows live outside the snapshot but their mutations are
   orgMutations: remember which organization each listed key's agent belongs
   to, so revoke/delete (which take only the key id) can name the right seat. */
const agentKeyOrg = new Map<string, string>()

const preferences = createPreferences({
  profileId: () => CURRENT_USER,
  read: (profileId) => convex.query(api.prefs.get, profileId ? { profile_id: profileId } : {}),
  write: (profileId, prefs) =>
    sendAwaited(api.prefs.save, { profile_id: profileId, prefs }, 'none'),
  storage: () => localStorage,
  beginUpdate: beginUpdateBlock,
})

/* --- identity ---------------------------------------------------------------
   CURRENT_USER is the HOME profile (the org this person belongs to) — the one
   "me" every existing surface means. `myProfiles` maps org → my profile there,
   so a write into a foreign org is attributed to the guest profile that org
   knows, never to the home one (which it cannot even see). Re-derived from
   every snapshot delivery: the root part carries auth_user_id + myProfileIds
   explicitly, so the client never has to guess which roster rows are its own. */
let CURRENT_USER = '' // profile uuid of the signed-in user, in the HOME org
let HOME_ORG = '' // the org of the non-guest profile ('' for guest-only logins)
let myProfiles = new Map<string, string>() // org id -> my profile id there
const myProfileSet = new Set<string>()

/** The home organization row (null for a guest-only login). */
const homeRow = () => (HOME_ORG ? rows.orgs.get(HOME_ORG) || null : null)

/** My profile in a named organization, or an empty string when I have none. */
const profileIn = (orgId: string | null | undefined) => (orgId && myProfiles.get(orgId)) || ''

/* WHO answers for a permission question in `orgId` — the client twin of the
   server's me-join (0081). With no uid it is MY seat in that organization
   (I may hold several: one home, one per org that shared a project with me);
   with an explicit uid it is that person, but only if they live there.
   Rights are read from the seat inside the row's own organization and never
   travel between a caller's seats — being an admin at home must not make me
   an admin of the organization that invited me as a guest. */
const actorIn = (orgId: string | null | undefined, uid?: string): UserVM | null => {
  const id = uid || profileIn(orgId)
  if (!id) return null
  const u = PLANNER.user(id)
  return u && u.org === orgId ? u : null
}

/* Grants are scoped to the named project. A sub-project adds its own grants
   to its parent's grants; child access never becomes a grant on the parent
   or a sibling. A parent may still appear as a read-only navigation entry. */
const higherLevel = (a: string | null, b: string | null): string | null => {
  const rank = (level: string | null) =>
    level === 'lead' ? 3 : level === 'user' ? 2 : level === 'viewer' ? 1 : 0
  return rank(a) >= rank(b) ? a : b
}
/* The parts of a draft project its level is read from (P.seesNewProject):
   its organization, its grants by person with the lead among them, and
   its team shares. */
type DraftGrants = {
  org: string
  access: Record<string, string>
  teamAccess: Record<string, TeamAccessLevel>
}
/* Each person's teams as a set, so a draft's few team shares are checked
   against them. */
const teamSets = new WeakMap<UserVM, Set<string>>()
const teamSetOf = (user: UserVM): Set<string> => {
  let teams = teamSets.get(user)
  if (teams === undefined) {
    teams = new Set(user.teams)
    teamSets.set(user, teams)
  }
  return teams
}
/* The signed-in person's level on draft top-level project `p` by ordinary
   access, the rule of convex/lib/access.ts levelUnder for a project with
   no parent: their own grant, the lead among them, and their teams' shares,
   capped at Viewer for an organization Viewer. It reads only the draft and
   the caller's own seat and teams, which the root part sends. Every level
   on a stored project is the server's, through the project cache
   (P.levelOn). */
const levelOnDraft = (p: DraftGrants): string | null => {
  const user = actorIn(p.org)
  if (!user?.active) return null
  let level = p.access[user.id] || null
  if (user.orgRole === 'admin' || user.orgRole === 'user' || user.orgRole === 'viewer') {
    const teams = teamSetOf(user)
    for (const [teamId, teamLevel] of Object.entries(p.teamAccess)) {
      if (teams.has(teamId) && rows.teams.get(teamId)?.org_id === p.org) {
        level = higherLevel(level, teamLevel || null)
      }
    }
  }
  return user.orgRole === 'viewer' && level ? 'viewer' : level
}

/** The organization a project belongs to, from the project cache
    (P.project), or '' where it does not know it. Its callers, and what
    each does with '': milestoneOrg, a milestone's organization when the
    milestone rows hold none, where a milestone write then sends nothing;
    P.inviteToProject, the organization an invite goes to without a page's
    lookup, which then sends nothing; P.unarchiveIssue, the organization a
    restore goes to when the caller names none, else the home one; and
    P.addProject, a new sub-project's organization from its parent's
    without a page's, else the home one. */
function orgOfProject(pid: string | null | undefined): string {
  if (!pid) return ''
  return factsOfProject(pid)?.org ?? ''
}

/* The facts of project `pid` as the project cache knows it now: its row,
   else its seed, each shaped once as the same object the rebuild keeps in
   cachedFacts, so a lookup reads an answer or a seed the cache took since
   the last rebuild (a view a navigation row just opened, a rename, a
   project gone) rather than the facts that rebuild shaped. */
function factsOfProject(pid: string): ProjectFacts | undefined {
  const known = projectCache.look(pid)
  // a project the current answer left out has no facts, whatever showed it
  if (known.state === 'gone') return undefined
  const row = known.row
  if (row) {
    let shaped = factsOfRow.get(row)
    if (!shaped) {
      shaped = shapeCachedProject(row)
      factsOfRow.set(row, shaped)
    }
    return shaped
  }
  const seed = projectCache.seedOf(pid)
  if (!seed) return undefined
  let shaped = factsOfSeed.get(seed)
  if (!shaped) {
    shaped = shapeSeededProject(seed)
    factsOfSeed.set(seed, shaped)
  }
  return shaped
}

/** What an off control says while its project loads, has failed, or is
    gone (P.writeNote), and for a known level without Edit. */
const PROJECT_LOADING = () => tr('projectLoading')
const PROJECT_FAILED = () => tr('projectFailed')
const PROJECT_GONE = () => tr('projectGone')
export const NEEDS_EDIT_ACCESS = () => tr('needsEdit')

/* --- derived snapshot -------------------------------------------------------- */

const findUser = createEntityLookup<UserVM>()
const findTeam = createEntityLookup<TeamVM>()

function rebuildComments() {
  PLANNER.comments = keepItems(
    PLANNER.comments,
    [...rows.comments.values()]
      .map(shapeComment)
      .sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1)),
  )
  // oldest first
  PLANNER.threadEvents = keepItems(
    PLANNER.threadEvents,
    rows.threadEvents.map(shapeActivity).sort((a, b) => a.ts - b.ts),
  )
  PLANNER.commentsEarlier =
    !PLANNER.commentsLoaded || threadStart ? 'none' : earlierLoad === 'idle' ? 'more' : earlierLoad
  PLANNER.historyEarlier =
    !PLANNER.historyLoaded || historyStart ? 'none' : historyLoad === 'idle' ? 'more' : historyLoad
  PLANNER.commentsNewer =
    !PLANNER.commentsLoaded || commentsGap === null
      ? 'none'
      : newerLoad === 'idle'
        ? 'more'
        : newerLoad
  PLANNER.historyNewer =
    !PLANNER.historyLoaded || historyGap === null
      ? 'none'
      : historyNewerLoad === 'idle'
        ? 'more'
        : historyNewerLoad
  PLANNER.threadGap = threadGapOf(PLANNER.threadGap)
  PLANNER.pinnedComments = keep(
    PLANNER.pinnedComments,
    [...pinnedComments.keys()].filter((id) => rows.comments.has(id)),
  )
  PLANNER.threadApart = keep(PLANNER.threadApart, [...apartComments.keys(), ...apartEvents.keys()])
}

/* Each kind's gap as the window places it (P.threadGap): the latest time
   kept above it, the earliest kept below it and the ids kept above, from
   the anchors, or null with no gap in either kind. `prev` comes back while
   nothing changed, so a repaint that leaves the gap alone shows the same
   value (shownWorkspace). */
function threadGapOf(prev: ThreadGap | null): ThreadGap | null {
  const side = (
    gap: string[] | null,
    above: { id: string; at: string }[],
    below: { at: string }[],
    was: ThreadGapSide | null | undefined,
  ): ThreadGapSide | null => {
    if (gap === null) return null
    const end = above.reduce((max, r) => Math.max(max, Date.parse(r.at)), Number.NEGATIVE_INFINITY)
    const first = below.reduce(
      (min, r) => Math.min(min, Date.parse(r.at)),
      Number.POSITIVE_INFINITY,
    )
    if (
      was &&
      was.end === end &&
      was.below === first &&
      was.above.size === above.length &&
      above.every((r) => was.above.has(r.id))
    )
      return was
    return { end, below: first, above: new Set(above.map((r) => r.id)) }
  }
  const atOf = (r: Row<'comments'>) => ({ id: r.id, at: r.created_at })
  const atOfChange = (r: Row<'activity_events'>) => ({ id: r.id, at: r.ts })
  const comments = side(
    commentsSnap === null ? null : commentsGap,
    olderComments.map(atOf),
    [...newerComments, ...(commentsSnap ?? [])].map(atOf),
    prev?.comments,
  )
  const history = side(
    historySnap === null ? null : historyGap,
    olderEvents.map(atOfChange),
    [...newerEvents, ...(historySnap ?? [])].map(atOfChange),
    prev?.history,
  )
  if (comments === null && history === null) return null
  if (prev && prev.comments === comments && prev.history === history) return prev
  return { comments, history }
}

/** Rebuilds every view model from the rows, from scratch (full) with
    `full`, a new day, a moved week grid or another identity. */
function rebuild(now = new Date(), full = false) {
  const P = PLANNER
  const gridBefore = timelineStart.getTime()
  const todayBefore = P.TODAY_ISO
  // the people the workspace holds now are read by id no more, and those
  // it stopped holding are; the project cache reads its owners' projects
  // again after a clear
  profileCache.sync()
  projectCache.sync()
  syncPictureKeys()

  // week grid first: the org's week settings re-anchor TIMELINE_START, and
  // every isoToWeek below depends on it (dates.ts exports a live binding;
  // the snapshot property on P must be refreshed by hand). When the anchor
  // actually moves (settings change, or the week rolled over mid-session)
  // every committed index below is re-derived — indexes held in UI state
  // are then in OLD-grid units; gridEpoch lets gesture code detect that
  // and discard instead of committing shifted dates.
  // display config follows the HOME org everywhere: one week grid for the
  // whole blended view (a foreign org's own users still see their settings
  // in their app — the underlying dates are identical either way). A login
  // with only guest seats has no home org to take it from, so it borrows the
  // grid of an org it can see — but never that org's IDENTITY (below): the
  // upper-left well must not claim someone else's company as yours.
  const home = homeRow()
  const displayOrg = home || rows.orgs.values().next().value || null
  setWeekConfig(
    displayOrg ? displayOrg.week_start : null,
    displayOrg ? displayOrg.week_one_rule : null,
    now,
  )
  if (timelineStart.getTime() !== TIMELINE_START.getTime()) P.gridEpoch++
  timelineStart = TIMELINE_START
  P.TODAY_POS = TODAY_POS // day-precision today marker; moves with the anchor
  P.TODAY_ISO = TODAY_ISO

  // users: the signed-in person's own seats, which the root part sends with
  // their memberships (convex/lib/workspaceJoin.ts); the store holds no
  // one else, and every other person shows through P.person
  const teamsByProfile = new Map<string, string[]>()
  const leadsByProfile = new Map<string, string[]>()
  rows.teamMembers.forEach((m) => {
    const l = teamsByProfile.get(m.profile_id) || []
    l.push(m.team_id)
    teamsByProfile.set(m.profile_id, l)
    if (m.is_leader) {
      const a = leadsByProfile.get(m.profile_id) || []
      a.push(m.team_id)
      leadsByProfile.set(m.profile_id, a)
    }
  })
  P.users = keepItems(
    P.users,
    [...rows.profiles.values()]
      // people created together, as a seeded workspace's are, by name
      .sort(
        (a, b) =>
          byStamp(a.created_at, '', b.created_at, '') ||
          a.name.localeCompare(b.name) ||
          byStamp('', a.id, '', b.id),
      )
      .map((u) =>
        shapeUser(
          u,
          teamsByProfile.get(u.id) || [],
          leadsByProfile.get(u.id) || [],
          avatarSources.url(`avatar:${u.id}:${u.avatar_storage_id}`),
          DEMO_MODE,
        ),
      ),
  )
  personViews = shapePersonViews(personViews)

  // org — P.org IS the home org (the one whose settings the app runs on);
  // identity is the HOME org's (empty for a guest-only login), the display
  // settings fall back to a visible org's — see shapeOrg
  P.org = keep(P.org, shapeOrg(home, displayOrg, rows.billing))
  P.homeOrg = HOME_ORG
  // before the first delivery the create entry shows, as for a new login
  P.orgCreate = base.scalars()?.create ?? 'now'
  P.orgs = keepItems(
    P.orgs,
    [...rows.orgs.values()]
      .map(shapeOrgRef)
      .sort((a, b) =>
        a.id === HOME_ORG
          ? -1
          : b.id === HOME_ORG
            ? 1
            : a.name.localeCompare(b.name) || byStamp('', a.id, '', b.id),
      ),
  )
  P.myProfileIds = keep(P.myProfileIds, [...myProfileSet])

  // teams: the signed-in person's own, which the root part sends; Team
  // sync's scope menu lists the organization's teams from teams.picker
  // name tiebreak: seeded teams share one transaction-stable created_at,
  // and without it the order follows the DB's arbitrary physical row order
  P.teams = keepItems(
    P.teams,
    [...rows.teams.values()]
      .sort(
        (a, b) =>
          byStamp(a.created_at, '', b.created_at, '') ||
          a.name.localeCompare(b.name) ||
          byStamp('', a.id, '', b.id),
      )
      .map(shapeTeam),
  )

  // projects: the cache's rows, which every project lookup answers from,
  // and the seeds of projects a navigation row opened before their row came
  const facts = new Map<string, ProjectFacts>()
  for (const row of projectCache.rows()) {
    let shaped = factsOfRow.get(row)
    if (!shaped) {
      shaped = shapeCachedProject(row)
      factsOfRow.set(row, shaped)
    }
    facts.set(row.id, shaped)
  }
  for (const seed of projectCache.seeds()) {
    if (facts.has(seed.id)) continue
    let shaped = factsOfSeed.get(seed)
    if (!shaped) {
      shaped = shapeSeededProject(seed)
      factsOfSeed.set(seed, shaped)
    }
    facts.set(seed.id, shaped)
  }
  if (facts.size !== cachedFacts.size || [...facts].some(([id, f]) => cachedFacts.get(id) !== f))
    cachedFacts = facts
  P.projectTags = keep(P.projectTags, duplicateNameTags([...cachedFacts.values()]))

  // who can open what, which a uuid every seat said unavailable for is
  // read again after (syncRefRead)
  const dirty = workspaceRows.takeDirty()
  const identity = `${HOME_ORG}\u0000${[...myProfileSet].join()}`
  const whole =
    full ||
    identity !== lastIdentity ||
    gridBefore !== TIMELINE_START.getTime() ||
    todayBefore !== TODAY_ISO
  lastIdentity = identity
  const levels = projectCache
    .rows()
    .map((row) => `${row.id}:${row.level}`)
    .sort()
    .join('\n')
  refAccessMoved ||=
    whole || dirty.keys.has('profiles') || dirty.lists.has('teamMembers') || levels !== refLevels
  refLevels = levels
  // a change of the home organization moves the handle of the task a
  // window shows from its own read
  lastMoves = HOME_ORG !== lastHome ? watchedMove(lastHome) : new Map()
  lastHome = HOME_ORG

  // comments — the watched issue's only (oldest first, like its history; the
  // discussion spine reverses for newest-first display). Ties on the insert
  // timestamp order by id so two optimistic rows can't swap on redelivery.
  rebuildComments()
  // the watched task's sections from their answers
  rebuildSections()

  // Mark all as read and Remove all read follow the unread summary, whose
  // rule reads the seats this repaint may have changed
  deriveInboxFlags()

  P.CURRENT_USER = CURRENT_USER
  const context = [
    P.org,
    P.orgs,
    P.myProfileIds,
    P.users,
    P.teams,
    P.projectTags,
    P.CURRENT_USER,
    P.homeOrg,
    P.gridEpoch,
    P.TODAY_ISO,
    P.TODAY_POS,
    // the people the cache names and paints beside the own profiles, and
    // its states: a person read by id whose answer left them out or whose
    // read failed changes no view of personViews unless a picker named
    // them, but every memoized row that drew them loading draws them again
    personViews,
    profileCache.version(),
    // the projects the cache answered and their states: a project that
    // arrived, left or changed its level draws again
    projectCache.version(),
  ]
  if (context.some((part, i) => part !== lastContext[i]))
    P.contextVersion = Object.freeze({ revision: P.contextVersion.revision + 1 })
  lastContext = context
  if (projectCache.version() !== lastProjectsRevision) {
    lastProjectsRevision = projectCache.version()
    P.projectsVersion = Object.freeze({ revision: P.projectsVersion.revision + 1 })
  }

  // the views' delays read the day, and their models' week indexes the
  // grid (reshapeViews): a rebuild for a new day or a moved grid judges and
  // shapes them again, which the next emit shows
  const newDay = gridBefore !== TIMELINE_START.getTime() || todayBefore !== TODAY_ISO
  // and so does a face that arrived, which gives its owner's verdicts their
  // organization and capacity
  const facesMoved = profileCache.version() !== reshapedAtCache
  if ((newDay || facesMoved) && viewRows.any() && reshapeViews()) viewReadsChanged = true

  // Uploaded pictures prepare shared decoded sources after minting access.
  // A prepared portrait is baked into this snapshot, so fresh mints have to
  // land through a REBUILD or the freshly-minted URL sits in the cache
  // unread. The second pass finds nothing left to mint and stops there. Only
  // avatars pre-mint: attachment URLs are minted on demand (attachmentUrl),
  // because only the open issue's inline images ever render eagerly, while
  // avatars render by the dozen per board. Only the caller's own pictures
  // and those the open views name prime, in that order, and while the page
  // is hidden the pictures hold and nothing primes.
  wantPictures()
}

/* Whether `person` is someone whose name has not loaded: on its way or
   after a failed read, which a text filter cannot tell from a match. */
export const nameUnknown = (person: PersonView | null) =>
  person !== null && (person.state === 'loading' || person.state === 'failed')

/* What the last rebuild's contextVersion was taken from. */
let lastContext: unknown[] = []
/* The project cache's version the last rebuild's projectsVersion was taken
   from. */
let lastProjectsRevision: number | null = null

/* Hands the picture source the keys the store knows, the signed-in
   person's own profiles and every face of the cache with a picture, and
   the profiles it knows with none, by which the persistent cache prunes. */
function syncPictureKeys() {
  const keys: string[] = []
  const without: string[] = []
  for (const profile of rows.profiles.values()) {
    if (profile.avatar_storage_id) keys.push(`avatar:${profile.id}:${profile.avatar_storage_id}`)
    else without.push(profile.id)
  }
  for (const { face } of profileCache.faces()) {
    if (rows.profiles.has(face.id)) continue
    if (face.avatar) keys.push(`avatar:${face.id}:${face.avatar}`)
    else without.push(face.id)
  }
  avatarSources.sync(keys, without)
}

/* The person views of the signed-in person's own profiles (from P.users)
   and of the cache's faces and names, each keeping its identity from `prev` while it
   is unchanged, so the views P.person answers stay the same objects. */
function shapePersonViews(prev: ReadonlyMap<string, PersonOk>): ReadonlyMap<string, PersonOk> {
  const next = new Map<string, PersonOk>()
  const put = (view: PersonOk) => {
    const was = prev.get(view.id)
    next.set(view.id, was ? keep(was, view) : view)
  }
  for (const u of PLANNER.users) put(personOfUser(u))
  for (const { org, face } of profileCache.faces())
    if (!next.has(face.id))
      put(
        personOfFace(
          org,
          face,
          face.avatar ? avatarSources.url(`avatar:${face.id}:${face.avatar}`) : null,
        ),
      )
  for (const { org, name, reading } of profileCache.names())
    if (!next.has(name.id)) put(personOfName(org, name, reading))
  if (next.size === prev.size && [...next].every(([id, view]) => prev.get(id) === view)) return prev
  return next
}

/** -1, 0 or 1 as `a` sorts before, with or after `b`: by stamp, then id. */
const byStamp = (a: string, aId: string, b: string, bId: string) =>
  a < b ? -1 : a > b ? 1 : aId < bId ? -1 : aId > bId ? 1 : 0

/* The home organization and the signed-in person's profiles who can open
   what was last judged for (rebuild). */
let lastIdentity = ''
/* The home organization the handles were last given under. */
let lastHome = ''

/** The handle a change of the home organization from `homeBefore` moved
    for the task a window shows from its own read (P.taskDetail), old to
    new, or none. A window on that task must go on following it by its uuid
    and organization (P.watchHandles), never take the task of the new home
    organization that now has its old handle. A reference names its
    organization by id (lib/taskReference.ts), so none moves. */
function watchedMove(homeBefore: string): ReadonlyMap<string, string> {
  const t = watchedComments
  const detail = PLANNER.detail
  if (!t || detail?.task !== t || detail.num == null) return new Map()
  const key = `${ISSUE_PREFIX}-${detail.num}`
  const from = handleUnder(homeBefore, t, detail.org, key)
  const to = handleUnder(HOME_ORG, t, detail.org, key)
  return from === to ? new Map() : new Map([[from, to]])
}

/* --- email addresses ------------------------------------------------------
   One rule, the server's (convex/lib/email.ts cleanEmail): an address the
   mail sender can send to and a password login can use, trimmed,
   lowercased, with a Unicode domain written as punycode, at most
   LIMITS.email.max characters. Every write stores that form; null is an
   empty or unusable address. */
const normalizeEmail = (v: unknown): string | null => cleanEmail(String(v ?? ''))

const emailRefusal = (v: unknown): string => {
  const email = asciiEmail(String(v ?? ''))
  if (overText(LIMITS.email, email)) return limitSentence(LIMITS.email)
  return address(email) ? tr('passwordEmail') : tr('enterEmail')
}

/* A lookup that knows no subtask, for the group rules over a model whose
   subtasks no answer lists (lib/issueGroups.ts): a group's Done is false
   and its dates unknown. */
const NO_SUBTASKS: Readonly<Record<string, IssueVM>> = {}

/* --- issue field mapping (app patch -> DB patch) ------------------------------ */
// A title as the server stores it, trimmed. One over LIMITS.title is refused
// before it gets here (refuseOver), never cut.
const cleanTitle = (t: unknown) => String(t ?? '').trim()

/* The app-side patch: camelCase fields, week INDEXES for dates, null (or ''
   for remaining) meaning clear — what every issue-editing surface hands
   updateIssue/addIssue. Status/priority stay derived from the schema row so
   a widened enum needs no edit here. */
/** Access about to be removed: a person's or a team's grant on one project
    (project settings), a member leaving a team, or a team being deleted
    (Team settings). A grant's `orgId` is the project's organization as the
    page that pressed showed it (projectSettings.get), which the removal's
    reads and write take before the workspace's, so a project the workspace
    does not hold previews, reassigns and removes; without it the
    organization comes from the workspace (removalOrg). `topLevel` is
    whether the page showed a top-level project, which the window's Keep
    text reads where the preview does not name the project (P.keepText).
    Build a grant's change with grantRemoval, so a press and its `checking`
    name it alike. */
export type AccessRemoval = (
  | {
      kind: 'userGrant'
      projectId: string
      userId: string
      orgId?: string
      topLevel?: boolean
      expectedRecipient?: string | null
    }
  | { kind: 'teamGrant'; projectId: string; teamId: string; orgId?: string; topLevel?: boolean }
  | {
      kind: 'teamMember'
      teamId: string
      userId: string
      orgId?: string
      expectedRecipient?: string | null
    }
  | { kind: 'deleteTeam'; teamId: string; orgId?: string }
) & {
  /** the person's or team's name as the page showed it, which the removal
      window and the store's sentences name them by; a press and its check
      are told apart without it (removalKey, useAccessRemoval) */
  label?: string
  /** for a member leaving a team, the team's name as the page showed it,
      since the store holds only the signed-in person's own teams; told
      apart without it as `label` is */
  team?: string
}

/** The removal of a person's (`user`) or a team's grant `id` on project
    `projectId` of organization `orgId`, top-level or not as `topLevel`
    says, named `label` as the page showed them (a press names it; a check
    of whether one is on its way needs none), with its keys always in the
    same order, as useAccessRemoval tells a press apart by the change's
    JSON without its label. */
export function grantRemoval(
  kind: 'team' | 'user',
  projectId: string,
  id: string,
  orgId: string,
  topLevel: boolean,
  label?: string,
  expectedRecipient: string | null = null,
): Extract<AccessRemoval, { kind: 'userGrant' | 'teamGrant' }> {
  const named = label === undefined ? {} : { label }
  return kind === 'team'
    ? { kind: 'teamGrant', projectId, teamId: id, orgId, topLevel, ...named }
    : { kind: 'userGrant', projectId, userId: id, orgId, topLevel, expectedRecipient, ...named }
}

/** The removal of member `userId` from team `teamId`, or with no member the
    team's deletion, of organization `orgId` as the page showed it, named
    `label`, the member's or the team's name as the page showed it, with
    its keys always in the same order (grantRemoval). The removal goes to
    `orgId` whether or not the store holds the team. */
export function teamRemoval(
  teamId: string,
  userId: string | null,
  orgId: string,
  label: string,
  team?: string,
  expectedRecipient: string | null = null,
): Extract<AccessRemoval, { kind: 'teamMember' | 'deleteTeam' }> {
  return userId === null
    ? { kind: 'deleteTeam', teamId, orgId, label }
    : {
        kind: 'teamMember',
        teamId,
        userId,
        orgId,
        expectedRecipient,
        label,
        ...(team === undefined ? {} : { team }),
      }
}

/** The server's preview of a removal (accessRemovals.preview,
    convex/model/removalPreview.ts): unavailable, refused or too large to
    check, each with the server's sentence, or `ok` with who loses sight of
    which open tasks and whether the caller may keep them as Viewers or
    reassign them. */
export type RemovalPreview = FunctionReturnType<typeof api.accessRemovals.preview>
/** A preview the removal window shows (P.startRemoval). */
export type RemovalAnswer = Extract<RemovalPreview, { state: 'ok' }>
/** One answer of the Reassign picker's read (accessRemovals.reassignChoices). */
export type ReassignChoices = FunctionReturnType<typeof api.accessRemovals.reassignChoices>
/** A person the Reassign picker lists. */
export type ReassignChoice = Extract<ReassignChoices, { state: 'ready' }>['rows'][number]
/** A project's settings as the server reads them (projectSettings.get). */
export type ProjectSettingsAnswer = FunctionReturnType<typeof api.projectSettings.get>

/** How P.resolveProject names a project: its id, or its organization and
    its number there, as a project address names it. */
export type ProjectAsk = string | { org_id: string; num: number }

/** What projectNav.resolve answers (P.resolveProject). */
type ProjectResolved = FunctionReturnType<typeof api.projectNav.resolve>
/** One page of Settings › Users as the server reads it (people.settingsPage). */
export type PeoplePageAnswer = FunctionReturnType<typeof api.people.settingsPage>
/** One person as Settings › Users shows them (people.get). */
export type PersonSettingsAnswer = FunctionReturnType<typeof api.people.get>
/** A person row of Settings › Users (people.settingsPage and people.get). */
export type SettingsPersonRow = Extract<PersonSettingsAnswer, { state: 'ok' }>['person']
/** The keys of some agents of one organization (tokens.agentKeys). */
type AgentKeysAnswer = FunctionReturnType<typeof api.tokens.agentKeys>
/** One agent's keys (tokens.agentKeys). */
export type AgentKeysRow = AgentKeysAnswer['agents'][number]
/** One batch of my personal tokens on MCP access (tokens.personalTokens). */
export type PersonalTokenBatch = FunctionReturnType<typeof api.tokens.personalTokens>
/** One batch of my connected apps on MCP access (connectedApps.list). */
export type ConnectedAppBatch = FunctionReturnType<typeof api.connectedApps.list>
/** Organization › General's creators line (orgs.projectCreators). */
export type ProjectCreatorsAnswer = FunctionReturnType<typeof api.orgs.projectCreators>
/** One answer of an Add team or user picker (projectSettings.candidates). */
export type AccessChoices = FunctionReturnType<typeof api.projectSettings.candidates>
/** One answer of a lead picker (projectSettings.leadCandidates). */
export type LeadChoices = FunctionReturnType<typeof api.projectSettings.leadCandidates>
/** One answer of the New sub-project dialog's Project list
    (projectSettings.projects with sub_project_parents). */
export type SubProjectParents = FunctionReturnType<typeof api.projectSettings.projects>
/** One batch of Settings › Archived projects (projectSettings.archived). */
type ArchivedProjectEntries = FunctionReturnType<typeof api.projectSettings.archived>
/** The invite form's lookup of an address (projectSettings.inviteTarget). */
type InviteLookup = FunctionReturnType<typeof api.projectSettings.inviteTarget>
/** One answer of Settings › Teams (teams.settingsPage). */
export type TeamListAnswer = FunctionReturnType<typeof api.teams.settingsPage>
/** A team's Settings page as the server reads it (teams.get). */
export type TeamSettingsAnswer = FunctionReturnType<typeof api.teams.get>
/** One answer of a team's member list (teams.members). */
export type TeamMembersAnswer = FunctionReturnType<typeof api.teams.members>
/** One answer of a team's Add member picker (teams.addable). */
export type TeamChoices = FunctionReturnType<typeof api.teams.addable>
/** One batch of the task label picker as the server answers it
    (labels.picker): its rows, `next`, `stopped`, `exact` and, in a first
    batch, `can_create`. */
type LabelPickerBatch = FunctionReturnType<typeof api.labels.picker>
/** A label the task label picker or labels.byIds answers. */
export type LabelChoice = LabelPickerBatch['rows'][number]
/** One answer of the task label picker's read (P.labelChoices): a batch,
    or a refusal with the server's sentence. */
export type LabelChoices =
  | ({ state: 'ready' } & LabelPickerBatch)
  | { state: 'refused'; message: string }
/** One answer of the editor's mention popup's read (P.mentionChoices,
    pickers.mentions), or a refusal with the server's sentence. */
export type MentionChoices =
  | FunctionReturnType<typeof api.pickers.mentions>
  | { state: 'refused'; message: string }
/** The answer of the view filter's Assignee menu's read
    (P.viewOwnerChoices, pickers.viewOwners), or a refusal with the server's
    sentence. Its people are rows as the mention popup's. */
export type ViewOwnerChoices =
  | FunctionReturnType<typeof api.pickers.viewOwners>
  | { state: 'refused'; message: string }
/** A person the mention popup offers. */
export type MentionChoice = Extract<MentionChoices, { state: 'ready' }>['rows'][number]
/** One answer of a task's owner or recipient picker (P.ownerChoices and
    P.recipientChoices, pickers.taskOwners and syncRecipients), or a
    refusal with the server's sentence. */
export type OwnerChoices =
  | FunctionReturnType<typeof api.pickers.taskOwners>
  | { state: 'refused'; message: string }
/** A person an owner or recipient picker offers, a person row with no
    face (convex/model/projectSettings.ts PersonRow). */
export type OwnerChoice = Extract<OwnerChoices, { state: 'ready' }>['rows'][number]
/** One answer of Team sync's scope menu's teams (P.teamChoices,
    teams.picker), or a refusal with the server's sentence. */
export type ScopeTeamChoices =
  | FunctionReturnType<typeof api.teams.picker>
  | { state: 'refused'; message: string }
/** A team the scope menu offers, its id and name. */
export type ScopeTeamChoice = Extract<ScopeTeamChoices, { state: 'ready' }>['rows'][number]
/** One answer of the follower popover's Add list (P.followerChoices,
    pickers.taskFollowers), or a refusal with the server's sentence. */
export type FollowerChoices =
  | FunctionReturnType<typeof api.pickers.taskFollowers>
  | { state: 'refused'; message: string }
/** A person the Add list offers, or a follower the popover lists: the
    portrait's initials and color, the name and whether the seat is on. */
export type FollowerChoice = IssueSubscribers['subscribers'][number]
/** One answer of a check of people by id (P.ownerChecks, pickers.canOwn),
    or a refusal with the server's sentence. */
export type OwnerChecks =
  | FunctionReturnType<typeof api.pickers.canOwn>
  | { state: 'refused'; message: string }

/* One read of a picker by `read`: its answer, a `bad_request` or `rule`
   refusal as `refused` with the server's sentence, and any other failure
   null, logged as `what`'s. */
async function pickerRead<A>(
  what: string,
  read: () => Promise<A>,
): Promise<A | { state: 'refused'; message: string } | null> {
  try {
    return await read()
  } catch (e) {
    const { code, message } = errData(e)
    if (code === 'bad_request' || code === 'rule')
      return { state: 'refused', message: message ? asSentence(message) : tr('searchRefused') }
    console.error(`[qivo] ${what} read failed:`, e)
    return null
  }
}

/* `change` as the server names a removal (convex/model/removalPreview.ts
   vRemovalChange). */
function removalChange(
  change: AccessRemoval,
): FunctionArgs<typeof api.accessRemovals.preview>['change'] {
  switch (change.kind) {
    case 'userGrant':
      return {
        kind: 'user_grant',
        project_id: change.projectId,
        user_id: change.userId,
        expected_recipient: change.expectedRecipient ?? null,
      }
    case 'teamGrant':
      return { kind: 'team_grant', project_id: change.projectId, team_id: change.teamId }
    case 'teamMember':
      return {
        kind: 'team_member',
        team_id: change.teamId,
        user_id: change.userId,
        expected_recipient: change.expectedRecipient ?? null,
      }
    case 'deleteTeam':
      return { kind: 'delete_team', team_id: change.teamId }
  }
}

/* `answer` when the window can act on it, else null: a state it knows,
   and for `ok` the fields the window decides by, which a backend older
   than the removal window's server reads lacks (keep.offered,
   keep.permitted, reassign.permitted, and reassign.holder_eligible when
   `checked` asked for it). Reading such an answer as "the caller cannot
   settle" would remove at once and strand the tasks, so it removes
   nothing. */
function readablePreview(answer: RemovalPreview, checked: boolean): RemovalPreview | null {
  switch (answer.state) {
    case 'unavailable':
      return answer
    case 'refused':
    case 'too_large':
      return typeof answer.message === 'string' ? answer : null
    case 'ok': {
      const flags = [answer.keep?.offered, answer.keep?.permitted, answer.reassign?.permitted]
      if (checked) flags.push(answer.reassign?.holder_eligible)
      return flags.every((flag) => typeof flag === 'boolean') ? answer : null
    }
    default:
      return null
  }
}

/* Whether the removal window asks. It asks when Keep as Viewer is offered
   and the caller may keep the people, as an organization admin who manages
   a project without Edit on its tasks may; the window then shows Reassign
   disabled with the preview's refusal sentence where the caller may not
   reassign. Where Keep as Viewer is no choice (a removed Viewer grant), it
   asks when the caller may reassign every lost task. Otherwise the removal
   goes at once with a notice (design-spec row 330). The rule is one-sided:
   a caller who may reassign but not keep, such as a team leader with Edit
   who cannot manage the project's users, still gets the notice. The
   `permitted` fields answer the caller's authority whatever size or
   read-only sentence the `refusal` fields name first. */
const settlesRemoval = (answer: RemovalAnswer): boolean =>
  answer.keep.offered ? answer.keep.permitted : answer.reassign.permitted

/** What the press or the removal window says when a removal could not be
    checked on the server: the read failed, or the backend is older than the
    window's reads. Nothing was removed. */
export const REMOVAL_UNCHECKED = () => tr('removalUnchecked')

/** The title of a removal control while its press waits for the server's
    preview (panels/useAccessRemoval.tsx). */
export const REMOVAL_CHECKING = () => tr('removalChecking')

/* The organization whose project or team a removal changes: the one the
   page showed (AccessRemoval orgId), else for a team the store's own team,
   else the project cache's project. */
const removalOrg = (change: AccessRemoval) =>
  change.orgId ??
  ('projectId' in change
    ? PLANNER.project(change.projectId)?.org
    : rows.teams.get(change.teamId)?.org_id)

/* The removals whose write is on its way, by removalKey, for
   P.removingAccess. */
const removing = new Set<string>()

/* The name of the team `change` is about as the page showed it, else the
   store's team, else undefined (teamNoun then says "team"). */
const removalTeamName = (change: AccessRemoval): string | undefined =>
  'teamId' in change
    ? ((change.kind === 'teamMember' ? change.team : change.label) ??
      rows.teams.get(change.teamId)?.name)
    : undefined

/* The name of the person `change` is about as the page showed it, else as
   the store knows them (P.person), else `fallback`. */
const removalPersonName = (change: AccessRemoval, fallback: string): string =>
  'userId' in change ? (change.label ?? knownName(change.userId) ?? fallback) : ''

/* `change` as one key whatever organization and name it carries, for
   `removing`, so a rename during a check keeps the press. */
const removalKey = (change: AccessRemoval): string =>
  JSON.stringify([
    change.kind,
    'projectId' in change ? change.projectId : '',
    'teamId' in change ? change.teamId : '',
    'userId' in change ? change.userId : '',
  ])

type RemovalTarget = { to: string | null; expectedRecipient?: string | null }
type RemovalChoice = { keep: true } | (RemovalTarget & { leave?: true })
type RemovalSettlement = Pick<
  FunctionArgs<typeof api.projects.removeAccess>,
  'on_held_tasks' | 'expected_holders' | 'expected_taker' | 'expected_recipients'
>

function removalSettlement(
  change: AccessRemoval,
  choice: RemovalChoice,
  shown?: RemovalAnswer,
): RemovalSettlement {
  const settlement: RemovalSettlement = { on_held_tasks: 'leave' }
  if (!shown) return settlement
  const expected = Object.fromEntries(
    shown.people.map((person) => [person.id, person.invitation_revision ?? null]),
  )
  if ('keep' in choice && shown.people.length) settlement.on_held_tasks = 'keep_as_viewer'
  if ('to' in choice) {
    if (!choice.leave && shown.tasks) settlement.on_held_tasks = { reassign_to: choice.to }
    if (choice.to !== null) {
      settlement.expected_taker = choice.to
      expected[choice.to] = choice.expectedRecipient ?? null
    }
  }
  if (change.kind === 'teamGrant' || change.kind === 'deleteTeam') {
    settlement.expected_holders = shown.people.map((person) => person.id)
  }
  settlement.expected_recipients = expected
  return settlement
}

/* Removes a person's or a team's grant on one project, a member from a team,
   or a whole team, in one server write that settles the tasks it hides by
   `settlement` (projects.removeAccess, teams.removeMember, teams.deleteDeep), and
   paints the outcome at once; a refusal takes the paint away again. The
   server works out at commit which tasks leave their holders' sight
   (convex/model/projectAccess.ts findLost). The paint takes a member who
   leaves or a team deleted from the team rows the workspace holds. The
   workspace holds no grant and no task, so no Viewer grant that keeping
   people as Viewers gives and no reassigned task is painted; the project
   cache's next answer and the pages' and views' own reads follow.
   While the write is on its way, P.removingAccess answers true for it, so
   a page that lists the access from the server's answer, which the paint
   does not reach, hides the row and shows it again on a refusal. Resolves
   whether the server accepted it. */
function removeAtOnce(
  change: AccessRemoval,
  settlement: RemovalSettlement,
  stays: () => string,
): Promise<boolean> {
  const orgId = removalOrg(change)
  if (!orgId) return Promise.resolve(false)
  const key = removalKey(change)
  removing.add(key)
  const sent = sendRemoval(change, settlement, stays, orgId)
  emit()
  // a write's results reach the lists before its answer (lib/liveQueries.ts),
  // so an accepted removal's row has left them by now
  return sent.then((removed) => {
    removing.delete(key)
    emit()
    return removed
  })
}

/* removeAtOnce's paint and write, for organization `orgId`. */
function sendRemoval(
  change: AccessRemoval,
  settlement: RemovalSettlement,
  stays: () => string,
  orgId: string,
): Promise<boolean> {
  const view: View = {
    workspace: () => {
      // the workspace holds no grant and no task, so a removal paints only
      // the memberships; the project cache's and the views' next answers
      // follow the access and the reassigned tasks
      if (change.kind === 'teamMember') {
        workspaceRows.keepList(
          'teamMembers',
          (m) => !(m.team_id === change.teamId && m.profile_id === change.userId),
        )
      } else if (change.kind === 'deleteTeam') {
        // the team's memberships go with it; projects and work stay
        workspaceRows.keepList('teamMembers', (m) => m.team_id !== change.teamId)
        rows.teams.delete(change.teamId)
      }
    },
  }
  const onError = (error: unknown) => {
    // Only a refused reassignment or Viewer grant (model/projectAccess.ts
    // HELD_TASKS_REFUSED) blames the tasks; a refused removal, a billing
    // pause or a lost connection says so itself
    const settling = errData(error).reason === 'held_tasks'
    const held = settlement.on_held_tasks
    if (settling && typeof held === 'object') {
      toast(tr('reassignFailed', { stays: stays() }), 'error')
    } else if (
      settling &&
      held === 'keep_as_viewer' &&
      (change.kind === 'teamMember' || change.kind === 'deleteTeam')
    ) {
      toast(tr('viewerFailed', { stays: stays() }), 'error')
    } else toastWriteError(error)
  }
  if (change.kind === 'deleteTeam') {
    // the name the page showed is the delete's expected value, else the
    // store's team's; with neither nothing is sent
    const name = change.label ?? rows.teams.get(change.teamId)?.name
    if (name === undefined) return Promise.resolve(false)
    return send(api.teams.deleteDeep, { org_id: orgId, id: change.teamId, ...settlement }, view, {
      onError,
      over: overOf('teams', { id: change.teamId }, ['name'], { name }),
      notice: { deletes: true },
    })
  }
  return change.kind === 'teamMember'
    ? send(
        api.teams.removeMember,
        {
          org_id: orgId,
          team_id: change.teamId,
          profile_id: change.userId,
          expected_recipient: change.expectedRecipient ?? null,
          ...settlement,
        },
        view,
        { onError },
      )
    : send(
        api.projects.removeAccess,
        {
          org_id: orgId,
          id: change.projectId,
          ...(change.kind === 'userGrant'
            ? { user_id: change.userId, expected_recipient: change.expectedRecipient ?? null }
            : { team_id: change.teamId }),
          ...settlement,
        },
        view,
        { onError },
      )
}

/* The individual grants a new project is stored with: the request's own,
   and on a top-level project the one the server gives its creator by
   itself (convex/lib/projectGrants.ts creatorGrant). */
function newProjectGrants(
  p: Pick<NewProjectInput, 'type' | 'access'>,
  creator: string,
  lead: string,
): Record<string, GrantLevel> {
  const grants: Record<string, GrantLevel> = {}
  for (const [uid, level] of Object.entries(p.access || {})) {
    if (level === 'user' || level === 'viewer') grants[uid] = level
  }
  if (p.type === 'meta' && creator) {
    const own = p.access?.[creator]
    const mine = creatorGrant({
      creator,
      lead,
      own: own === 'lead' ? undefined : own,
    })
    if (mine) grants[creator] = mine
    else delete grants[creator]
  }
  return grants
}
/** A team named in a sentence: "Design team", or "Design team" for a team
    already called that; "team" when it is unknown. */
export function teamNoun(name: string | null | undefined): string {
  if (!name) return tr('teamUnnamed')
  return currentLocale() === 'en' && /\bteam$/i.test(name.trim()) ? name : tr('teamNamed', { name })
}
/** "A", "A and B", or "A, B and 2 others", with `others` naming the rest. */
export function andList(
  words: string[],
  others = (count: number) => tr('others', { count }),
): string {
  const shown = words.length > 3 ? [words[0], words[1], others(words.length - 2)] : words
  const locale = currentLocale()
  return new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale).format(shown)
}
/** andList for `words.length + more` things of which `words` names the
    first and `more` counts the rest, as the server names a few projects and
    counts the others: "A, B and 3 other projects" for three names and two
    more. */
function andMore(words: string[], more: number, others: (n: number) => string): string {
  if (more === 0) return andList(words, others)
  const named = words.slice(0, 2)
  return andList([...named, others(words.length - named.length + more)])
}

/** What Move and Archive or delete take along with a task (P.familyOf):
    `root` is the task as they read it, whose `children` are the family's,
    `byId` holds it, its parent when known and every subtask under it by
    handle, and `done` says whether it is Done, a group's by its whole
    list. */
export type TaskFamily = {
  root: IssueVM
  byId: Readonly<Record<string, IssueVM>>
  done: boolean
}

type IssuePatch = Partial<{
  title: string
  description: string | null
  status: Row<'issues'>['status']
  priority: Row<'issues'>['priority']
  assignee: string | null
  reviewer: string | null
  parent: string | null
  start: number | null
  end: number | null
  due: string | null
  remaining: number | string | null
  paused: boolean
}>
/* …and the new-issue input — the same fields plus the target project. */
export type NewIssueInput = IssuePatch & { project: string }
/** What a New task button opens the New task window with: the one
    sub-project it names, and the status of the column it was pressed in. */
export type NewTaskInit = Pick<NewIssueInput, 'project' | 'status'>

/* Wire arg mapper: the app patch's snake_case column form, exactly the
   patch shape issues.update validates (derived below, so a validator change
   is a type error here) — key PRESENT means "set this field", null is the
   wire form of a clear. Never emits a server-owned column (num, org_id,
   updated_at, done_at, remaining_set_at, review_at, status_at, archived_at
   have no slot in the validator either). */
type IssueWirePatch = FunctionArgs<typeof api.issues.update>['patch']

const TASK_ROLES = ['assignee', 'reviewer'] as const

function personalChoiceOwner(org: string, id: string | null | undefined) {
  if (!id) return undefined
  const cached = profileCache.look(id, org)
  const person =
    cached.state === 'face' ? cached.face : cached.state === 'name' ? cached.name : null
  return person?.personal_owner_id === profileIn(org) ? person.personal_owner_id : undefined
}

function shownField(shown: Record<string, unknown>, key: keyof IssueWirePatch) {
  if (key === 'assignee_id') return shown.assignee_agent_id ?? shown.assignee_id
  if (key === 'reviewer_id') return shown.reviewer_agent_id ?? shown.reviewer_id
  return shown[key]
}

function taskOver(
  row: { id: string; org_id: string },
  wire: IssueWirePatch,
  seen: UpdateOptions['seen'],
  fromWindow: boolean,
) {
  const fields = Object.keys(wire)
  const shown: Record<string, unknown> = { ...row, ...seen }
  for (const role of TASK_ROLES) {
    const key = `${role}_id` as const
    const agent = `${role}_agent_id` as const
    if (key in wire && shown[key] === profileIn(row.org_id) && (fromWindow || agent in shown))
      fields.push(agent)
  }
  return overOf('issues', row, fields, seen)
}

function taskPaint(org: string, wire: IssueWirePatch, group: boolean) {
  const fields = { ...wire }
  if (group) delete fields.status
  const delegates: Pick<Row<'issues'>, 'assignee_agent_id' | 'reviewer_agent_id'> = {}
  for (const role of TASK_ROLES) {
    const key = `${role}_id` as const
    if (!(key in fields)) continue
    const id = fields[key]
    const owner = personalChoiceOwner(org, id)
    if (owner) fields[key] = owner
    delegates[`${role}_agent_id`] = owner && id ? id : undefined
  }
  const detail = { ...fields, ...delegates }
  delete fields.description
  function paintView(row: ViewRow, at: string, hours: ReviewHours) {
    // The agenda omits private delegations. Only its next answer can say
    // whether the task belongs in the meeting after a hand-off.
    let target = viewRows.forWrite(row)
    if (target === row && viewRows.rowsOf(SYNC_SLOT)?.get(row.id) === row) {
      const after = {
        status: fields.status ?? row.status,
        reviewer_id: 'reviewer_id' in fields ? (fields.reviewer_id ?? undefined) : row.reviewer_id,
      }
      const review = reviewerOwns(after, group)
      const delegated = review ? delegates.reviewer_agent_id : delegates.assignee_agent_id
      if (review !== reviewerOwns(row, group) || delegated) target = viewRows.handoff(row)
    }
    stampTaskPatch(target, fields, at, hours)
  }
  return { detail, paintView }
}

/* `patch` as the wire patch, or null when its `parent` names a task that
   parentUuidOf cannot resolve, which the caller refuses with
   PARENT_UNKNOWN rather than sending a detach. `parentRow` is the row a
   picker showed for a parent the workspace may not hold. */
function mapIssuePatch(patch: IssuePatch, parentRow?: { id: string }): IssueWirePatch | null {
  const db: IssueWirePatch = {}
  if ('title' in patch) db.title = cleanTitle(patch.title)
  // required column; drawer commits null to clear. Painted as the server
  // stores it, so the editor sees the text it saved
  if ('description' in patch) db.description = trimMarkdown(patch.description || '')
  if ('status' in patch) db.status = patch.status
  if ('priority' in patch) db.priority = patch.priority
  if ('assignee' in patch) db.assignee_id = patch.assignee || null
  if ('reviewer' in patch) db.reviewer_id = patch.reviewer || null
  if ('parent' in patch) {
    const parent = patch.parent ? parentUuidOf(patch.parent, parentRow) : null
    if (parent === undefined) return null
    db.parent_id = parent
  }
  if ('start' in patch) db.start_week = patch.start != null ? weekToISO(patch.start) : null
  if ('end' in patch) db.end_week = patch.end != null ? weekToISO(patch.end) : null
  if ('due' in patch) db.due_date = patch.due || null
  if ('remaining' in patch)
    db.remaining_hours =
      patch.remaining != null && patch.remaining !== ''
        ? roundTenths(Number(patch.remaining))
        : null
  if ('paused' in patch) db.paused = !!patch.paused
  return db
}
/* What a write says when the parent it names is a task Qivo cannot find
   here, a handle that no picker row and no current answer named. It sends
   nothing, rather than a detach or a top-level task. */
const PARENT_UNKNOWN = () => tr('parentUnknown')

/** The uuid of the task `parent` names, a handle or a uuid: `row`, the
    task a relation picker showed, by its uuid, or the task the window
    shows from a current answer (answerTaskOf). Undefined for anything
    else, which the write refuses (PARENT_UNKNOWN). */
function parentUuidOf(parent: string, row?: { id: string }): string | undefined {
  if (row?.id === parent) return parent
  return answerTaskOf(parent)?.uuid
}

/** New task `row`, whose number is `num`, as the short row the window's
    answer lists it by (convex/lib/taskWindow.ts ShortRow), with the
    person's `level` on its project. */
function newShortRow(
  row: Row<'issues'>,
  num: number,
  has_subtasks: boolean,
  level: ShortRow['level'],
) {
  const { description: _text, parent_id: _parent, ...fields } = row
  return { ...fields, num, has_subtasks, level } satisfies ShortRow
}

/** Paints the window's own answer of task `parent` (detailRows) as the
    server answers it once task `kid` is its subtask, or with `kid` null
    once task `gone` is not: the list in number order, the group fact, and
    the hours a task loses when it gains a subtask (clearParentHours).
    Skips while another task's answer is painted. */
function subtaskListPaint(parent: string, kid: ShortRow | null, gone: string, at: string) {
  const shown = detailRows.task
  if (!shown || shown.task.id !== parent) return
  const rest = shown.subtasks.rows.filter((row) => row.id !== gone)
  if (kid) rest.push({ ...kid })
  rest.sort(byNumber)
  shown.subtasks = { ...shown.subtasks, rows: rest }
  shown.task.has_subtasks = rest.length > 0 || !shown.subtasks.complete
  const task = shown.task
  if (kid && (task.remaining_hours != null || task.review_at != null)) {
    task.remaining_hours = undefined
    task.remaining_set_at = undefined
    task.review_at = undefined
    task.updated_at = at
  }
}

/* The remaining time a task in this sub-project gets on entering Review:
   its own review_hours, else its parent project's, else the default, as
   projectNav.byIds resolves it with the server's resolver, from the project
   cache's current answer, so the paint never flickers; null while the
   cache has not answered for the project, when a paint leaves Remaining as
   it is rather than paint a value the server will not store. */
function reviewHoursForProject(projectId: string): number | null {
  const known = projectCache.look(projectId)
  return known.state === 'ok' && known.row ? known.row.review_hours : null
}

/* What a review time lookup answers for one write's paints: each
   project's review time as reviewHoursForProject first answers it, kept
   for the write's later paints, so a repaint of the write's layer paints
   the same rows once the project cache answers (checkLayers) and the
   delivery brings the server's value. */
type ReviewHours = (projectId: string) => number | null
function reviewHoursOfWrite(): ReviewHours {
  const seen = new Map<string, number | null>()
  return (projectId) => {
    if (!seen.has(projectId)) seen.set(projectId, reviewHoursForProject(projectId))
    return seen.get(projectId) ?? null
  }
}

/* The fields updateViewTask writes: the Board's drop and owner picker
   (status, assignee and reviewer), Team sync's Remaining box and Pause
   (remaining and paused), the Roadmap's drag, Cancel and Auto-move (start
   and end), and the Overview's Move due date (due). */
const VIEW_WRITES = new Set([
  'due',
  'status',
  'assignee',
  'reviewer',
  'remaining',
  'paused',
  'start',
  'end',
])

/** P.updateIssue on a task only an open view's answer brings
    (store/viewRows.ts), which the Board's drop and owner picker, Team
    sync's cards, the Roadmap's bars and the Overview's Needs attention
    rows send: its status, assignee and reviewer, Team sync's Remaining
    and Pause, the Roadmap's dates and the Overview's due date, with the
    roster check every task write gets. A Remaining patch on a
    group drops, since a group has no hours of its own. The write paints
    the views' rows of the task and the task window's own answer of it
    (`detail`), which shows once a window opens on the task while the write
    waits (store/layers.ts View). Its `expected` values include pending
    hand-offs and `opts.seen` overrides, and a field the person saw with the
    value sent stays unsent; `opts.keepDraft` and `opts.keepUnsaved` run as
    for the window's own answer (updateAnswerTask). A write of dates alone joins the Roadmap's history, in its
    open batch (recordRoadmapChange), and goes out as an ordinary write
    where no visit records it. A group's dates come from its subtasks, so a
    date patch for one drops. Resolves false for any other field. A handle two view rows share names the person's new task on its
    way (store/viewRows.ts byHandle), never another person's task. A write
    on the task a window shows from a current answer goes through
    updateAnswerTask instead (P.updateIssue). */
function updateViewTask(id: string, patch: IssuePatch, opts: UpdateOptions): Promise<boolean> {
  const it = viewRows.byHandle(id)
  const visible = it && viewRows.peek(it.uuid)
  if (!it || !visible) return Promise.resolve(false)
  const row = viewRows.forWrite(visible)
  if (Object.keys(patch).some((key) => !VIEW_WRITES.has(key))) return Promise.resolve(false)
  // a group has no hours of its own (0066): drop a stray Remaining
  if ('remaining' in patch && it.isGroup) {
    patch = { ...patch }
    delete patch.remaining
    if (!Object.keys(patch).length) return Promise.resolve(true)
  }
  if (('start' in patch || 'end' in patch) && (it.isGroup || row.has_subtasks)) {
    patch = { ...patch }
    delete patch.start
    delete patch.end
    if (!Object.keys(patch).length) return Promise.resolve(true)
  }
  if (refusePausedEdit()) return Promise.resolve(false)
  // a new holder is the server's to check, which refuses with its sentence
  // and takes the paint back (ASSIGNEE_RULE, REVIEWER_RULE): the store holds
  // nobody else to judge
  const wire = mapIssuePatch(patch)
  if (!wire) return Promise.resolve(false)
  const shown: Record<string, unknown> = { ...row, ...opts.seen }
  let repeatsPending = false
  for (const key of Object.keys(wire) as (keyof typeof wire)[]) {
    const value = wire[key] ?? null
    if (value !== (shownField(shown, key) ?? null)) continue
    if (row !== visible && value !== (shownField(visible, key) ?? null)) repeatsPending = true
    delete wire[key]
  }
  if (!Object.keys(wire).length) return Promise.resolve(!repeatsPending)
  const paint = taskPaint(row.org_id, wire, it.isGroup)
  const at = new Date().toISOString()
  const uuid = it.uuid
  const hours = reviewHoursOfWrite()
  const view: View = {
    view: viewPaint([uuid], () => {
      for (const copy of viewRows.edit(uuid)) paint.paintView(copy, at, hours)
    }),
    // the window's own answer of the task, while a window shows it
    detail: {
      task: uuid,
      paint: () => {
        const shown = detailRows.task
        if (shown?.task.id === uuid) stampTaskPatch(shown.task, paint.detail, at, hours)
      },
    },
  }
  return sendViewTaskPatch(row, wire, view, opts)
}

function sendViewTaskPatch(
  row: { id: string; org_id: string },
  wire: IssueWirePatch,
  view: View,
  opts: UpdateOptions,
): Promise<boolean> {
  const uuid = row.id
  const over = taskOver(row, wire, opts.seen, false)
  const planningOnly = Object.keys(wire).every((key) => ['start_week', 'end_week'].includes(key))
  return (
    (planningOnly &&
      recordRoadmapChange({ kind: 'task', id: uuid, patch: wire }, view, over, opts.keepDraft)) ||
    send(api.issues.update, { org_id: row.org_id, id: uuid, patch: wire }, view, {
      over,
      keepDraft: opts.keepDraft,
      keepUnsaved: opts.keepUnsaved,
      about: { task: uuid },
    })
  )
}

/** Moves task `row`, which only the Roadmap's dependency answer holds, to
    the weeks `start` to `end`, for Auto-move: the same task operation a
    shown task's move sends, with the row's stored dates as its `expected`
    values. It goes only to a recording visit's journal, in Auto-move's
    open batch (P.batchRoadmapChanges): with no visit to record it, it
    sends nothing and answers false, so no move goes as an ordinary write.
    It paints nothing, since no screen
    shows the task, and the dependency read's next answer, which Convex
    delivers before the write resolves, holds it. A group's dates come
    from its subtasks, so it writes none. */
function moveDependencyTask(row: DependencyRow, start: number, end: number): Promise<boolean> {
  if (row.has_subtasks) return Promise.resolve(true)
  if (refusePausedEdit()) return Promise.resolve(false)
  const wire: IssueWirePatch = {}
  const startWeek = weekToISO(start)
  const endWeek = weekToISO(end)
  if (startWeek !== (row.start_week ?? null)) wire.start_week = startWeek
  if (endWeek !== (row.end_week ?? null)) wire.end_week = endWeek
  if (!Object.keys(wire).length) return Promise.resolve(true)
  const over = overOf('issues', row, Object.keys(wire))
  return (
    recordRoadmapChange({ kind: 'task', id: row.id, patch: wire }, {}, over) ??
    Promise.resolve(false)
  )
}

/** What P.updateIssue takes besides the patch: what an editor showed when
    the person began, by wire field, and what a kept draft does after a
    refusal (SendOptions keepDraft and keepUnsaved). */
type UpdateOptions = {
  seen?: Partial<Row<'issues'>>
  keepDraft?: (shown: unknown) => boolean
  keepUnsaved?: () => void
  /** A refused save can delete a draft upload. Other editors must not
      take that description as their baseline until the server accepts it. */
  draftImages?: boolean
  /** for a `parent`, the row the Parent picker showed for it (convex/lib/relationPicker.ts RelationCandidate). It
      names the parent by its uuid, and the window paints its Parent row
      from it at once. */
  parentRow?: RelationCandidate
}

/** Where a file of task `issueKey`, a handle or a uuid, goes, for
    P.addAttachment: the task, its organization and project, and how many
    attachment rows the per-task cap counts. */
type UploadTarget = { uuid: string; org: string; project: string; count: number }

/* The task a file for `issueKey`, a handle or a uuid, goes to now, for
   P.addAttachment, of organization `org` when named, as two organizations
   can hold one task id: the one the window shows from a current answer
   (answerTaskOf). Its cap counts the larger of the window's view and its
   whole attachments answer (capInputs). */
function uploadTarget(issueKey: string, org?: string): UploadTarget | null {
  const shown = answerTaskOf(issueKey, org)
  return shown
    ? {
        uuid: shown.uuid,
        org: shown.org,
        project: shown.model.project,
        count: capInputs(shown.model).attachments,
      }
    : null
}

/* Says why task `id` takes no file now, for an upload of file `name`.
   Either the window shows it from an answer that is not current
   (P.refuseStaleEdit), or the window shows it no more, as for a file
   still queued when the window moved on. A file
   of a create the server refused says nothing, since the create's own
   refusal said what happened (refusedCreates). */
function refuseUpload(id: string, name: string) {
  if (refusedCreates.has(id)) return
  if (PLANNER.refuseStaleEdit(id)) return
  toast(tr('uploadWindowClosed', { name }))
}

/** P.removeAttachment for attachment `attId`: a file the watched task's
    attachments answer holds, of a task the window shows from its own
    answer, or an upload of task `opts.task` that no list holds. It sends
    files.removeAttachment without a paint to the organization of the
    answer that lists the file, else to `opts.org` when the uploader names
    it, as two organizations can hold one task id and the store may no
    longer watch the uploaded one, else to the watched task's organization
    (orgOfTask). The attachments answer drops the row when the write
    commits, before the write resolves (lib/convexOrdering.test.ts), so the
    row shows busy until then, and a refusal toasts and leaves it. */
function removeFile(
  attId: string,
  opts: { deferWhilePaused?: boolean; task?: string; org?: string },
): Promise<boolean> {
  const listed = sectionAttachment(attId)
  const task = listed?.row.issue_id ?? opts.task
  const org = listed?.org ?? opts.org ?? (task ? orgOfTask(task) : undefined)
  if (!task || !org) return Promise.resolve(false)
  if (opts.deferWhilePaused && (snapshotTrouble || savePause())) {
    reapAfterPause.set(attId, { task, org })
    return Promise.resolve(false)
  }
  if (refusePausedEdit()) return Promise.resolve(false)
  return send(api.files.removeAttachment, { org_id: org, id: attId }, 'none', {
    about: { task },
  })
}

/** P.archiveIssue's write of task `uuid` in organization `org`, which
    waits for the server: nothing changes until it accepts, and a refusal
    leaves the task and the window in place (toasted). */
function sendArchive(
  org: string,
  uuid: string,
  reason: string | undefined,
  keepSubtasks: boolean,
  about?: WriteAbout,
): Promise<boolean | 'already'> {
  if (refusePausedEdit()) return Promise.resolve(false)
  const text = (reason || '').trim()
  const epoch = storeEpoch
  return sendAwaited(
    api.issues.archive,
    {
      org_id: org,
      id: uuid,
      ...(text ? { reason: text } : {}),
      ...(keepSubtasks ? { keep_subtasks: true } : {}),
    },
    'none',
    // Nothing paints: the window's answer turns archived, and the views'
    // answers drop the task.
    about ? { about } : {},
  ).then(
    // an answer without `archived`, as one from before it, archived the task
    (out) => (out?.archived === false ? 'already' : true),
    (error) => {
      // it painted nothing, so a refusal has nothing to revert
      if (epoch === storeEpoch) toastWriteError(error, false)
      return false
    },
  )
}

/** Paints task row `task` moved to sub-project `projectId` at `at`, with
    the server's stamps: the move clears the status stamp and restarts a
    review hand-off or Done time at the move, keeping the remaining-hours
    measurement (model/issues.ts movedStamps). Skips a row already there. */
function paintMoved(
  task: Pick<Row<'issues'>, 'project_id' | 'updated_at' | 'status_at' | 'review_at' | 'done_at'>,
  projectId: string,
  at: string,
) {
  if (task.project_id === projectId) return
  task.project_id = projectId
  task.updated_at = at
  task.status_at = undefined
  if (task.review_at != null) task.review_at = at
  if (task.done_at != null) task.done_at = at
}

/** P.moveIssue on the watched task the window shows from its own answer
    (answerTaskOf), with what it takes along from the answer's whole
    subtask list (P.familyOf), and no move while that is unknown. Its
    expected values are the painted answer's project and, with a detach,
    its parent. It paints the answer (the task, the subtasks it
    carries, the parent it leaves) and every view copy of those tasks, and
    answers the task's handle, or null for a no-op or an invalid target. `onSaved` hears whether the
    server took the move. */
function moveAnswerTask(
  a: AnswerTask,
  projectId: string,
  onSaved?: (saved: boolean) => void,
): string | null {
  // the target from the project cache's current answer, a sub-project the
  // Move window named from its targets row and the caller may write in,
  // never one it only seeded, has not answered yet or answers without Edit
  const target = PLANNER.project(projectId)
  const row = a.answer.task
  if (
    target?.type !== 'project' ||
    PLANNER.projectState(projectId) !== 'ok' ||
    !PLANNER.canWrite(projectId)
  )
    return null
  if (row.project_id === projectId) return null
  const family = PLANNER.familyOf(a.model)
  if (!family || refusePausedEdit()) return null
  const { leavesParent, carried } = PLANNER.moveFamily(a.model, projectId, family)
  const uuid = a.uuid
  const moving = [uuid, ...carried.map((task) => task.uuid)]
  const at = new Date().toISOString()
  const view: View = {
    detail: {
      task: uuid,
      paint: () => {
        const shown = detailRows.task
        if (!shown || shown.task.id !== uuid) return
        paintMoved(shown.task, projectId, at)
        for (const kid of shown.subtasks.rows)
          if (moving.includes(kid.id)) paintMoved(kid, projectId, at)
        if (leavesParent) {
          shown.task.parent_id = undefined
          shown.parent = null
        }
      },
    },
    view: viewPaint(moving, () => {
      for (const taskId of moving)
        for (const copy of viewCopiesIn(taskId, a.org)) {
          paintMoved(copy, projectId, at)
          if (leavesParent && taskId === uuid) copy.parent_id = undefined
        }
    }),
  }
  void send(
    api.issues.move,
    {
      org_id: a.org,
      id: uuid,
      project_id: projectId,
      ...(leavesParent ? { detach_parent: true } : {}),
    },
    view,
    {
      over: overOf('issues', row, leavesParent ? ['project_id', 'parent_id'] : ['project_id']),
      about: { task: uuid },
    },
  ).then((saved) => onSaved?.(saved))
  return a.model.id
}

/** The uuids of the subtasks `keys` (handles) a delete takes along, each
    found by `uuidOf`, or null when one of them is not found. The server
    detaches every subtask a delete is not given (issues.deleteDeep), so a
    delete that cannot name a subtask the person chose sends nothing,
    rather than delete the task and detach that subtask. */
function chosenSubtaskIds(
  keys: readonly string[],
  uuidOf: (key: string) => string | undefined,
): string[] | null {
  const ids: string[] = []
  for (const key of keys) {
    const uuid = uuidOf(key)
    if (!uuid) return null
    ids.push(uuid)
  }
  return ids
}

/** P.deleteIssue on the watched task the window shows from its own answer
    (answerTaskOf), with the subtasks `subtasks` (handles) the Archive or
    delete window listed and chose, their uuids from the answer's whole
    subtask list (P.familyOf), and no delete while that is unknown or no
    longer holds one of them. It waits for the server, as the window asks,
    and paints nothing: the window's answer says the task is gone, and the
    views' answers drop it. */
function deleteAnswerTask(a: AnswerTask, subtasks: string[], reason?: string): Promise<boolean> {
  const family = PLANNER.familyOf(a.model)
  if (!family || refusePausedEdit()) return Promise.resolve(false)
  const root = family.root
  const subtaskIds = chosenSubtaskIds(subtasks, (key) => {
    const kid = family.byId[key]
    return kid && kid.parent === root.id ? kid.uuid : undefined
  })
  if (!subtaskIds) return Promise.resolve(false)
  const text = (reason || '').trim()
  const epoch = storeEpoch
  return sendAwaited(
    api.issues.deleteDeep,
    {
      org_id: a.org,
      id: a.uuid,
      ...(subtaskIds.length ? { subtask_ids: subtaskIds } : {}),
      ...(text ? { reason: text } : {}),
    },
    'none',
    { about: { task: a.uuid } },
  ).then(
    () => true,
    (error) => {
      if (epoch === storeEpoch) toastWriteError(error, false)
      return false
    },
  )
}

/** The watched task as a write from its window's own answer reads it: its
    uuid and organization, its painted answer as the window draws it
    (drawnAnswer), whose row the write sends as its expected values, and
    the window's view model of it (P.detail), built from that answer. */
type AnswerTask = { uuid: string; org: string; answer: TaskOk; model: IssueVM }

/** The watched task, when handle or uuid `id` names it and the window
    shows it from a current answer of the task side (P.taskDetail state ok, neither failed nor running again), in its
    known organization; else null, and a write on it answers false without
    sending. The answer must be the task side's own, so a window that shows
    the task from the read of its reference (refRead, which taskDetailNow
    serves until the task side answers) edits nothing until the task side
    answered. The creating answer of the person's own new task
    (creatingAnswerOf) serves too, before the task side runs. A write from
    it goes out at once, behind the create on the same connection, and the
    server runs it after the create: "When mutations are called from the
    React or Rust clients, they are executed one at a time in a single,
    ordered queue" (Convex's documentation, Mutations), the order an upload
    after a just-sent create relies on (P.addAttachment) and the field check
    states (convex/model/expected.ts). It is the answer the window
    draws, not a newer delivery the window has yet to draw, so the write
    never sends another member's change as what the person saw. With
    `org`, it is the watched task of that organization only, as an upload
    names its task (uploadTarget). */
function answerTaskOf(id: string, org?: string): AnswerTask | null {
  const t = watchedComments
  const detail = PLANNER.detail
  if (!t || !detail || detail.task !== t) return null
  if (detail.state !== 'ok' || !detail.view) return null
  if (sectionsWatched.task?.task !== t && !creatingShown()) return null
  if (org !== undefined && org !== detail.org) return null
  if (id !== t && id !== detail.view.id) return null
  const answer = drawnAnswer
  if (!answer || answer.task.id !== t || answer.task.org_id !== detail.org) return null
  return { uuid: t, org: detail.org, answer, model: detail.view }
}

/* What a save says while the window's own answer of its task is not current
   (P.refuseStaleEdit), which the window's hint says as WAITS_FOR_CHECK. */
const STALE_SAVE_TEXT = () => tr('savePending')

/* The writes from the window's own answer that change text a view's row
   does not send, the description or the labels, by their view part and
   the task they change (P.ownUnsentEdits), so the Board cannot tell from
   its row whether the task still matches a text filter until its answer
   holds the write. A description change ends with the views' deliveries
   that hold it, and a label toggle, which changes no view's row, once the
   server accepts it. */
const unsentText = new WeakMap<Paint, string>()

/* Labels whose toggle the server refused as not of the task's
   organization (convex/lib/limits.ts LABEL_NOT_IN_TASK_ORG). The app
   toggles only labels of the task's organization, and the server answers
   a label that no longer exists as it answers another organization's, so
   such a label was deleted since it was listed, as in a label picker's
   batch, which it reads only once. The picker drops them (P.labelGone). */
const goneLabels = new Set<string>()

/** What the label toggles do on a refusal of label `labelId`. One that says
    the label is not of the task's organization keeps it in goneLabels and
    says it no longer exists, and any other is toasted as every refusal is.
    A refusal that follows a create (`created`) the server refused too says
    nothing, as the create's own toast says it all. */
function labelToggleRefused(labelId: string, created?: Promise<boolean>) {
  return (e: unknown) => {
    const d = errData(e)
    const gone = d.code === 'rule' && d.message === LABEL_NOT_IN_TASK_ORG
    if (gone) goneLabels.add(labelId)
    const say = () => (gone ? toast(tr('labelGone')) : toastWriteError(e))
    if (!created) say()
    else
      void created.then((saved) => {
        if (saved) say()
      })
  }
}

/** P.toggleIssueLabel on the watched task the window shows from its own
    answer (answerTaskOf): whether the label goes on, and the cap, come
    from the painted answer's labels. It paints the answer, and marks the
    views' copies of the task, whose rows send no labels, as unsure under a
    text filter until the server accepts it (unsentText). With `created`,
    the write of a new label, a refusal says so only once that label saved.
    The store need not hold the label: the server checks that it is one of
    the task's organization, and a refusal takes the paint back, after
    `onRefused` ran. Resolves whether the server accepted it, or is null
    when it paints and sends nothing, while edits pause or for a full task,
    which it toasts. */
function toggleAnswerLabel(
  a: AnswerTask,
  labelId: string,
  created?: Promise<boolean>,
  onRefused?: () => void,
): Promise<boolean> | null {
  if (refusePausedEdit()) return null
  const uuid = a.uuid
  const on = !a.answer.labels.some((row) => row.label_id === labelId)
  const full = on && labelBlock(a.answer.labels)
  if (full) {
    toast(full)
    return null
  }
  // A view's row sends no labels, so the marker changes no view's row and
  // no view's delivery holds it. It goes once the server accepts the
  // write, by when Convex has delivered every view's answer the write
  // changed (viewPartHeld), as one a label filter now matches differently.
  const marker = viewPaint([], () => undefined)
  unsentText.set(marker, uuid)
  const view: View = {
    detail: {
      task: uuid,
      paint: () => {
        const shown = detailRows.task
        if (!shown || shown.task.id !== uuid) return
        const has = shown.labels.some((row) => row.label_id === labelId)
        if (has === on) return
        shown.labels = on
          ? [...shown.labels, { issue_id: uuid, label_id: labelId }]
          : shown.labels.filter((row) => row.label_id !== labelId)
      },
    },
    view: marker,
  }
  return send(api.labels.toggle, { org_id: a.org, issue_id: uuid, label_id: labelId, on }, view, {
    about: { task: uuid },
    onError: labelToggleRefused(labelId, created),
    onRefused,
  })
}

/** P.setIssueSubscribed on the watched task the window shows from its
    own answer (answerTaskOf): its follow is the answer's, which the write
    paints with the person's profile in the task's organization. */
function followAnswerTask(a: AnswerTask, on: boolean) {
  const me = profileIn(a.org)
  const uuid = a.uuid
  if (!me || (a.answer.follow !== null) === on) return
  if (refusePausedWrite(on ? api.issues.subscribe : api.issues.unsubscribe)) return
  const at = new Date().toISOString()
  const view: View = {
    detail: {
      task: uuid,
      paint: () => {
        const shown = detailRows.task
        if (!shown || shown.task.id !== uuid || (shown.follow !== null) === on) return
        shown.follow = on ? { issue_id: uuid, profile_id: me, created_at: at } : null
      },
    },
  }
  void send(
    on ? api.issues.subscribe : api.issues.unsubscribe,
    { org_id: a.org, issue_id: uuid },
    view,
    { about: { task: uuid } },
  )
}

/* The parent the window's own answer names for task `it`, the watched
   task, as a view model whose own parent that answer does not hold
   (store/taskDetail.ts shapeShortTask), kept while the painted answer
   holds the same row; undefined for another task or none. */
let parentShaped: { row: ShortRow; view: IssueVM } | null = null
function answerParent(it: { uuid: string; parent: string | null }): IssueVM | undefined {
  const row = it.parent && it.uuid === watchedComments ? paintedAnswer()?.parent : null
  if (!row) return undefined
  if (parentShaped?.row !== row)
    parentShaped = {
      row,
      view: shapeShortTask(row, PLANNER.handleNow(row.id, row.org_id, row.num)),
    }
  return parentShaped.view.id === it.parent ? parentShaped.view : undefined
}

/* What P.familyOf answered last for a task the window shows from its own
   answer, kept while the painted answer and the model are the same. */
let familyShaped: { answer: TaskOk; it: IssueVM; family: TaskFamily | null } | null = null

/* Task `it`'s family from the watched task's own answer (P.familyOf):
   the answer's whole list of leaf subtasks under it, with the parent the
   answer holds, or null while the answer lacks one. */
function answerFamilyOf(it: IssueVM, answer: TaskOk): TaskFamily | null {
  if (familyShaped?.answer === answer && familyShaped.it === it) return familyShaped.family
  const kids = answerFamily(answer, it, PLANNER.handleNow)
  let family: TaskFamily | null = null
  if (kids) {
    const children = Object.keys(kids)
    const root: IssueVM = { ...it, children, isGroup: children.length > 0 }
    const byId: Record<string, IssueVM> = { ...kids, [root.id]: root }
    const parent = root.parent ? answerParent(root) : undefined
    if (parent) byId[parent.id] = parent
    family = { root, byId, done: isIssueDone(root, byId) }
  }
  familyShaped = { answer, it, family }
  return family
}

/** P.updateIssue on the watched task the window shows from its own answer
    (answerTaskOf). It takes every field
    the window offers, Remove parent (a `parent` of null) and a parent the
    Parent picker offered, named by its uuid with its row in
    `opts.parentRow`, which the window's Parent row shows at once; a
    parent without that row is refused (PARENT_UNKNOWN). The rules read
    from the answer: the text caps (a new holder is the server's to
    check), a group's dates and own hours dropped and its
    status left out of the paint, where the answer's view model counts a
    subtask list that is not whole as a group, and each field equal to what
    the person saw left unsent. A group's status, Pause or new reviewer
    still goes, and the server refuses it. Its expected values are the
    painted answer's row with `opts.seen` over it, a parent as
    expected.parent_id alone. It paints the answer (`detail`) and every
    view copy (`view`), and sends to the answer's organization. It joins
    no Roadmap history: a visit records nothing while a task window is
    open (recordRoadmapChange), so a drag on the Roadmap under the window
    saves as an ordinary write. */
function updateAnswerTask(a: AnswerTask, patch: IssuePatch, opts: UpdateOptions): Promise<boolean> {
  if (refusePausedEdit()) return Promise.resolve(false)
  // a new parent comes from the Parent picker's row, which the window's
  // Parent row is painted from
  const parentRow = patch.parent && opts.parentRow?.id === patch.parent ? opts.parentRow : null
  if (patch.parent && !parentRow) {
    toast(PARENT_UNKNOWN(), 'error')
    return Promise.resolve(false)
  }
  // text the server would refuse is refused before the paint
  if ('title' in patch && refuseOver(LIMITS.title, cleanTitle(patch.title)))
    return Promise.resolve(false)
  if ('description' in patch && refuseText(LIMITS.description, patch.description ?? ''))
    return Promise.resolve(false)
  const it = a.model
  // a group's dates come from its subtasks and it has no hours of its own;
  // a list that is not whole counts as a group (store/taskDetail.ts)
  const group = PLANNER.isGroup(it)
  let asked = patch
  if (group && ('start' in asked || 'end' in asked || 'remaining' in asked)) {
    asked = { ...asked }
    delete asked.start
    delete asked.end
    delete asked.remaining
    if (!Object.keys(asked).length) return Promise.resolve(true)
  }
  const row = a.answer.task
  const uuid = a.uuid
  const seenRow: Record<string, unknown> = { ...row, ...opts.seen }
  const wire = mapIssuePatch(asked, parentRow ?? undefined)
  if (!wire) {
    toast(PARENT_UNKNOWN(), 'error')
    return Promise.resolve(false)
  }
  // a field sent with the value the person saw stays unsent
  for (const key of Object.keys(wire) as (keyof typeof wire)[]) {
    const value = wire[key]
    const shown = shownField(seenRow, key)
    const same =
      key === 'title'
        ? String(value ?? '').trim() === String(shown ?? '').trim()
        : key === 'description'
          ? (value || null) === (shown || null)
          : (value ?? null) === (shown ?? null)
    if (same) delete wire[key]
  }
  if (!Object.keys(wire).length) return Promise.resolve(true)
  const { detail: paintDb, paintView } = taskPaint(a.org, wire, group)
  const parentChange = 'parent_id' in paintDb
  const newParent = paintDb.parent_id ?? null
  const at = new Date().toISOString()
  // the new parent's short row as the window's next answer holds it
  const parentShort = newParent && parentRow ? parentShortOf(parentRow, at) : null
  const hours = reviewHoursOfWrite()
  const viewPart = viewPaint([uuid], () => {
    for (const copy of viewCopiesIn(uuid, a.org)) paintView(copy, at, hours)
  })
  if ('description' in paintDb) unsentText.set(viewPart, uuid)
  const view: View = {
    detail: {
      task: uuid,
      paint: () => {
        const shown = detailRows.task
        if (!shown || shown.task.id !== uuid) return
        stampTaskPatch(shown.task, paintDb, at, hours)
        // the parent goes, or the new one shows
        if (parentChange) shown.parent = parentShort ? { ...parentShort } : null
      },
    },
    view: viewPart,
  }
  const target = opts.draftImages ? 'none' : view
  return send(api.issues.update, { org_id: a.org, id: uuid, patch: wire }, target, {
    keep: opts.draftImages ? () => view : undefined,
    over: taskOver(row, wire, opts.seen, true),
    keepDraft: opts.keepDraft,
    keepUnsaved: opts.keepUnsaved,
    about: { task: uuid },
  })
}

/** A link of `kind` from task `from` to task `to`, as seen from `from`, in
    the form the server stores it (convex/model/links.ts storedLink): a
    blocks link runs from the blocking task, a blocked_by one flips, and a
    relates link is ordered by uuid. Answers its source, target and type. */
function storedLinkOf(
  from: string,
  kind: string,
  to: string,
): [string, string, Row<'issue_links'>['type']] {
  if (kind === 'blocks') return [from, to, 'blocks']
  if (kind === 'blocked_by') return [to, from, 'blocks']
  return from < to ? [from, to, 'relates'] : [to, from, 'relates']
}

/** Picker row `row` as the short row the window's answer lists it by
    (convex/lib/taskWindow.ts ShortRow), without the picker's own fields,
    with whether it has subtasks, which a pick decides. */
function shortOfCandidate(row: RelationCandidate, has_subtasks: boolean): ShortRow {
  const { parent_id: _parent, exact: _exact, ...fields } = row
  return { ...fields, has_subtasks }
}

/** Picker row `row` as the short row of a new parent (convex/lib/taskWindow.ts
    ShortRow) the window's answer holds once the server attached the
    opened task under it: a group, without the row's own hours, which a
    parent loses when it gains a subtask (clearParentHours). */
function parentShortOf(row: RelationCandidate, at: string): ShortRow {
  const short = shortOfCandidate(row, true)
  if (short.remaining_hours != null || short.review_at != null) {
    short.remaining_hours = undefined
    short.remaining_set_at = undefined
    short.review_at = undefined
    short.updated_at = at
  }
  return short
}

/* The task fields issues.update's stamps touch, of a view's answer row
   (store/viewRows.ts) or the window's answer. */
type PatchedTask = Pick<
  Row<'issues'>,
  | 'status'
  | 'paused'
  | 'updated_at'
  | 'done_at'
  | 'status_at'
  | 'remaining_hours'
  | 'remaining_set_at'
  | 'review_at'
  | 'reviewer_id'
  | 'project_id'
>

/* Paints the issues.update wire patch `db` on task row `row` at `at` with
   the server's touch and stamp rules (updateIssueCore, 0072), worked out
   from the row it paints. The wire carries null-to-clear; the stored row
   carries absence as undefined, so nulls translate on the way in. A move
   into Review takes the review time
   `hours` answers for the task's project (reviewHoursOfWrite for a write
   whose layer repaints). */
function stampTaskPatch(
  row: PatchedTask,
  db: IssueWirePatch,
  at: string,
  hours: ReviewHours = reviewHoursForProject,
) {
  const prevStatus = row.status
  const before = { status: row.status, reviewer_id: row.reviewer_id, review_at: row.review_at }
  const oldRem = row.remaining_hours == null ? null : Number(row.remaining_hours)
  const newRem = db.remaining_hours == null ? null : Number(db.remaining_hours)
  const remChanged = 'remaining_hours' in db && oldRem !== newRem
  Object.entries(db).forEach(([k, v]) => {
    ;(row as Record<string, unknown>)[k] = v === null ? undefined : v
  })
  // mirror the server's pause rule: a move into Done or Backlog resumes
  if (db.status === 'done' || db.status === 'backlog') row.paused = false
  row.updated_at = at // mirror the server's touch
  // mirror updateIssueCore's stamps: a status change stamps status_at now,
  // and a move into Done stamps done_at while a move out clears it (0071)
  if (db.status !== undefined && db.status !== prevStatus) {
    row.done_at = db.status === 'done' ? row.updated_at : undefined
    row.status_at = row.updated_at
  }
  if (remChanged) row.remaining_set_at = newRem != null ? row.updated_at : undefined
  // mirror updateIssueCore's review-time stamp: entering Review sets the
  // project's review time with a fresh stamp unless the same patch states
  // hours (explicit hours win). Groups never get here: updateIssue deletes
  // status from a group's paint patch. The wire patch is never touched.
  const reviewHours =
    db.status === 'review' && prevStatus !== 'review' && db.remaining_hours == null
      ? hours(row.project_id)
      : null
  if (reviewHours !== null) {
    row.remaining_hours = reviewHours
    row.remaining_set_at = row.updated_at
  }
  // the server's review hand-off stamp, by the same shared rule
  row.review_at = reviewStamp(before, row, row.updated_at)
}

/* The paint of new task `row`'s number in the workspace's rows, whose rows
   hold no task: its organization's counter, raised to the number the
   server answered or the preview (store/layers.ts rule 3), so the next
   create's preview is the number after it. */
function newTaskCounterPaint(row: Row<'issues'>, created: Created): Paint {
  return () => {
    const org = rows.orgs.get(row.org_id)
    if (!org) return
    org.next_issue_num = Math.max(org.next_issue_num || 0, created.num ?? row.num)
  }
}

/** The views a new task goes into: those whose read runs now and takes
    the person's new tasks (ViewQuery takesNew), the Board's and the
    Roadmap's, captured when the create is sent (store/layers.ts rule 2).
    A view whose read stopped, as a kept page behind another, takes none:
    its rows hear no change until it reads again. */
function newTaskSlots(): ViewSlot[] {
  const out: ViewSlot[] = []
  for (const [slot, read] of viewReads)
    if (read.query.takesNew && read.live !== null && viewRows.holds(slot)) out.push(slot)
  return out
}

/** The views of `slots` whose read runs but whose newest result is not a
    current one, as after a reconnect until its result arrives again. A
    create's acceptance shows nothing of what such a read holds, so a new
    task's insert stays there until its next delivery (viewPartHeld). Every
    other read that runs has delivered what the create changed before the
    create answered (lib/convexOrdering.test.ts), so its answer decides
    whether the new task shows, and a stopped one reads afresh when it
    shows again. */
function slotsBehind(slots: readonly ViewSlot[]): ViewSlot[] {
  return slots.filter((slot) => {
    const read = viewReads.get(slot)
    if (!read || read.live === null) return false
    return !(read.current && read.connection === latestConnection && !read.behind)
  })
}

/** New task `row`, numbered `num`, as a view's answer sends it (ViewRow):
    no text, and a group without the facts only a read of its subtasks
    gives when `group`. */
function newViewRow(row: Row<'issues'>, num: number, group: boolean): ViewRow {
  const { description: _text, ...fields } = row
  return { ...fields, num, has_subtasks: group }
}

/** The `view` part of the create of new task `row` (P.addIssue,
    P.createParent, P.createLinked) in the views `slots` (newTaskSlots):
    its row goes into each view's rows that do not hold it yet
    (viewRows.insert), with the number the server answered (`created`) or
    else the preview, never the counter's next one, and with the stored
    row once the create answered with it. Where it went in, the other end
    of the create in the same view changes too, so the view files them
    together: a new subtask's parent becomes a group without its own hours
    or review hand-off (clearParentHours), and the subtask of a new parent
    (`child`) names it as its parent. A view whose rows hold the task
    already, as its answer that holds the create, changes nothing
    (store/layers.ts rule 4). A new parent (`group`) has no dates until a
    read brings its facts. */
function newTaskViewPaint(
  slots: readonly ViewSlot[],
  row: Row<'issues'>,
  created: Created,
  ends: { group?: boolean; child?: string } = {},
): Paint {
  const tasks = [
    row.id,
    ...(row.parent_id ? [row.parent_id] : []),
    ...(ends.child ? [ends.child] : []),
  ]
  const paint = viewPaint(tasks, () => {
    const next = newViewRow(answeredRow(row, created), created.num ?? row.num, !!ends.group)
    for (const slot of slots) {
      if (!viewRows.insert(slot, next)) continue
      // each end is of the new task's organization, so a view's task of
      // another organization with its id is another task, which stays
      // (viewCopiesIn)
      const parent = row.parent_id ? viewRows.editIn(slot, row.parent_id) : undefined
      if (parent?.org_id === row.org_id) {
        parent.has_subtasks = true
        if (parent.remaining_hours != null || parent.review_at != null) {
          parent.remaining_hours = undefined
          parent.remaining_set_at = undefined
          parent.review_at = undefined
          parent.updated_at = row.created_at
        }
      }
      const child = ends.child ? viewRows.editIn(slot, ends.child) : undefined
      if (child?.org_id === row.org_id && child.parent_id !== row.id) {
        child.parent_id = row.id
        child.updated_at = row.created_at
      }
    }
  })
  viewPaintSlots.set(paint, new Set(slots))
  return paint
}

/** The parts of the create of new task `row` beside its window's: the
    views' rows (newTaskViewPaint) and the workspace's organization
    counter, since no delivery would keep a task there. Answers the view to
    send, and the one an answer keeps: the views' rows end at the answer
    in every view whose read is current then, and stay only where a read
    is behind (slotsBehind). */
function newTaskParts(
  row: Row<'issues'>,
  created: Created,
  ends: { group?: boolean; child?: string } = {},
) {
  const slots = newTaskSlots()
  const workspace = newTaskCounterPaint(row, created)
  const at = (live: readonly ViewSlot[]): View =>
    live.length ? { workspace, view: newTaskViewPaint(live, row, created, ends) } : { workspace }
  return { sent: at(slots), kept: () => at(slotsBehind(slots)) }
}

/** Records the create of new task `row` of the person's own as on its way
    (PendingCreate), and answers what its write does on the server's
    answer: `take` keeps the answer (`created`), and `refused` keeps the
    refusal, so a window on the task shows it as gone and the writes sent
    behind it say no more (refusedCreates). */
function pendingCreate(
  row: Row<'issues'>,
  created: Created,
  level: ShortRow['level'],
  ends: { parent?: ShortRow | null; child?: ShortRow | null } = {},
) {
  const uuid = row.id
  pendingCreates.set(uuid, {
    org: row.org_id,
    row,
    created,
    level,
    parent: ends.parent ?? null,
    child: ends.child ?? null,
    taken: false,
    answer: null,
  })
  // a number a view's answer or an earlier create of the person's own
  // holds already moves before the first paint; no caller holds its
  // preview yet
  renumberPending()
  pendingMoves.delete(uuid)
  return {
    take(answer: { num: number; row?: Partial<Row<'issues'>> }) {
      created.num = answer.num
      // merged over what was sent: an answer may name fewer fields
      if (answer.row) created.row = { ...answer.row }
    },
    refused() {
      pendingCreates.delete(uuid)
      refusedCreates.add(uuid)
      // a window on it shows it as gone once the refusal's paint goes
      if (watchedComments === uuid) owe('sections')
    },
  }
}

/** Short row `row` of a task, as the window's answer lists the parent of a
    new subtask (convex/lib/taskWindow.ts ShortRow), with the person's
    `level` on its project: a group, without the hours and review hand-off
    a task loses when it gains a subtask (clearParentHours), as of `at`. */
function newParentShort(
  row: Row<'issues'> | TaskOk['task'],
  level: ShortRow['level'],
  at: string,
): ShortRow {
  const {
    description: _text,
    parent_id: _parent,
    has_subtasks: _group,
    ...fields
  } = row as TaskOk['task']
  const short: ShortRow = { ...fields, has_subtasks: true, level }
  if (short.remaining_hours != null || short.review_at != null) {
    short.remaining_hours = undefined
    short.remaining_set_at = undefined
    short.review_at = undefined
    short.updated_at = at
  }
  return short
}

/** Short row `row` of a task the window shows from its answer, with the
    person's `level` on its project, as the window's answer of its new
    parent (P.createParent) lists it once the server attached it, at
    `at`. */
function newChildShort(row: TaskOk['task'], level: ShortRow['level'], at: string): ShortRow {
  const { description: _text, parent_id: _parent, has_subtasks: group, ...fields } = row
  return { ...fields, has_subtasks: !!group, level, updated_at: at }
}

/** Whether a write about task `about.task`, or the task its arguments name
    (`issue_id`, else `id`), went out behind a create the server refused
    (refusedCreates). It reached the server after the create, as Convex
    runs one client's mutations in the order sent, and was refused for a
    task that never existed, which the create's own refusal said already. */
function refusedBehind(about: WriteAbout | undefined, args: unknown): boolean {
  if (refusedCreates.size === 0) return false
  const a = (args ?? {}) as { id?: unknown; issue_id?: unknown }
  const task =
    about?.task ??
    (typeof a.issue_id === 'string' ? a.issue_id : typeof a.id === 'string' ? a.id : undefined)
  return task !== undefined && refusedCreates.has(task)
}

let countDisplayed: (() => number) | null = null
let displayedAnswer: ((save: boolean) => void) | null = null

/* The person's answer the keep-open notice waits for
   (P.answerInboxNotice), while a bulk Inbox action shows it. */
let noticeAnswer: ((go: boolean) => void) | null = null

/** What shows the keep-open notice: the Inbox, while it shows
    (P.hostInboxNotice). `prepare` readies it to ask, such as by closing
    its row menu, and answers false when the notice must not open now,
    such as while the person types in a field. */
type NoticeHost = { prepare: () => boolean }

/* The Inbox that shows the notice now, if any. */
let noticeHost: NoticeHost | null = null

/** A press of a bulk Inbox action, with the Inbox that showed it, when it
    asks for the notice. */
type Press = { host: NoticeHost | null }

/* The press still asking messages.bulkReach or waiting for its notice, if
   any. Its Inbox unregistering ends it (P.hostInboxNotice), and what a
   press does once it is no longer this one is nothing. */
let asking: Press | null = null

/* The keys of the stop toasts a bulk Inbox action left on screen, so a
   later run that finishes there takes them away. */
const stopToasts = new Set<string>()

/** How long a press of a bulk Inbox action waits for the inbox writes sent
    before it and then for messages.bulkReach, so a connection that drops
    while it asks does not hold the buttons disabled. */
const REACH_WAIT_MS = 10_000

/** Sets P.inboxBulk and shows it in the Inbox. */
function setInboxBulk(next: InboxBulk | null) {
  PLANNER.inboxBulk = next
  emit('inbox')
}

/** messages.bulkReach's answer for `action`, asked once every inbox write
    sent before the press has been answered (inboxWrites), so its cutoffs
    and counts include them, such as a message marked unread or read just
    before. Null when the question fails, or when the writes and the answer
    do not come within REACH_WAIT_MS of the press. */
async function askReach(action: BulkAction) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), REACH_WAIT_MS)
  })
  try {
    const earlier = Promise.allSettled(inboxWrites).then(() => true)
    if ((await Promise.race([earlier, late])) === null) return null
    const answer = await Promise.race([convex.query(api.messages.bulkReach, { action }), late])
    return answer && Array.isArray(answer.seats) ? answer : null
  } catch (error) {
    console.error('[qivo] could not ask how much an Inbox action has to do:', error)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** One seat a bulk Inbox action sends batches to, with the cutoff
    bulkReach answered for it at the press, which every Mark all as read
    batch there passes. */
type BulkSeat = { org: string; before?: number }

/** A row the Inbox showed when a bulk action was pressed
    (P.markAllMessagesRead, P.deleteReadMessages): its organization, task
    and cutoff, and whether it was read and snoozed. */
type ShownInboxRow = {
  org: string
  task: string
  through: number
  read: boolean
  snoozed: boolean
}

/** The seats bulkReach says a bulk Inbox action has work in, in seat
    order, each with its cutoff, whether the action needs more than one
    round and why (InboxBulk.why): a seat with more than one batch, or more
    seats with work than BULK_SEATS. */
function planBulk(reach: NonNullable<Awaited<ReturnType<typeof askReach>>>) {
  const answered = new Map(reach.seats.map((seat) => [seat.org_id, seat]))
  // a seat the server did not list holds no active seat there
  const seats = [...myProfiles.keys()].flatMap((org): BulkSeat[] => {
    const seat = answered.get(org)
    return seat === undefined || seat.reach === 'none' ? [] : [{ org, before: seat.before }]
  })
  const many = seats.some(({ org }) => answered.get(org)?.reach === 'many')
  const long = many || seats.length > BULK_SEATS
  return { seats, long, why: long ? (many ? ('many' as const) : ('seats' as const)) : null }
}

function batchPauseReason(error: unknown) {
  const data = errData(error)
  const { code, reason, message } = data
  if (notSignedIn(error)) return SIGNED_OUT_TEXT
  if (seatGoneText(error) !== null)
    return orgDeleting(data) ? () => tr('organizationDeleting') : NO_ACCESS_TEXT
  if (code === 'paused' && (reason === 'offline' || reason === 'slow'))
    return () => pauseRefusalText(reason)
  if (code === 'paused' && reason === 'snapshot') return PAUSED_TEXT
  if (snapshotTrouble?.kind === 'signed_out') return SIGNED_OUT_TEXT
  if (snapshotTrouble?.kind === 'no_access')
    return snapshotTrouble.reason === ORG_DELETING_TEXT
      ? () => tr('organizationDeleting')
      : NO_ACCESS_TEXT
  return message ? () => message : PAUSED_TEXT
}

function inboxRefusals() {
  const failures = new Map<string, ErrData>()
  let pause: (() => string) | undefined
  const pauseOf = (error: unknown) => {
    if (!refusedAsPaused(error)) return null
    pause ??= batchPauseReason(error)
    return refusalPauseText(error)
  }
  const reasonOf = (error: unknown) => {
    const data = errData(error)
    const org = error instanceof ConvexError ? refusedOrgs.get(error) : undefined
    if (org) failures.set(org, data)
    return refusalDetail(data)
  }
  const getReason = (org: string, paused: boolean) => {
    if (paused && pause) return pause
    const failure = failures.get(org) ?? {}
    return () => refusalDetail(failure)
  }
  return { pauseOf, reasonOf, getReason }
}

function showStopToast(key: string, text: string | (() => string)) {
  stopToasts.add(key)
  window.showToast?.(typeof text === 'string' ? text : text(), 'error', {
    sticky: true,
    key,
    onDismiss: () => stopToasts.delete(key),
    getText: typeof text === 'string' ? undefined : text,
  })
}

/** Takes away stop toast `key` when one shows. */
function dropStopToast(key: string) {
  if (!stopToasts.delete(key)) return
  window.dismissToast?.(key)
}

/* Runs bulk Inbox action `action` (Mark all as read or Remove all read)
   with its progress in P.inboxBulk. It waits for the inbox writes sent
   before the press, then asks messages.bulkReach, and skips the seats with
   nothing to do. When the writes or the answer do not come within
   REACH_WAIT_MS, or the question fails, it changes nothing and says so,
   because only bulkReach gives each seat its cutoff. With `ask`, an action
   of more than one round waits for the keep-open notice
   (P.answerInboxNotice) and sends nothing when the person cancels it; the
   press ends, sending nothing, when the Inbox that showed it hides or goes
   (P.hostInboxNotice). The Inbox's rows on screen at the press, `shown`,
   that the action changes in a planned seat, the unread ones that are not
   snoozed for Mark all as read and the read ones that are not snoozed for
   Remove all read, take a read or removed mark at their cutoff
   (P.inboxMarks). Settle a seat's marks on its final successful answer,
   before the runner resumes, so a later row action answered at the same
   time still takes effect last. The seats run on the shared runner
   (lib/batchRunner.ts runLanes), at most BULK_SEATS at once, a long action
   on the app's shared lanes: each sends `batch` until an answer has no
   more, every Mark all as read batch with its seat's cutoff from the
   press. A refused or paused batch stops its seat while the others go on.
   The pause (refusedAsPaused) stops every seat, the queued ones before
   they send anything. A long action ends
   with a toast of what it did, a seat a refusal stopped with a sticky toast
   of what was done there and what was not, the pause with one such toast
   for every seat it stopped, and a short action that finished with
   nothing, as its rows show it. A later run that finishes in an
   organization takes that action's stop toasts there away.
   Every batch's outcome is known in this session: the Convex client sends
   a write in flight again after a reconnect and answers it, so nothing
   here stops waiting for an answer that could still commit. A reload or a
   disposed store ends the action, and the next press asks bulkReach again
   for a new cutoff. A fault here ends the action, its marks and its
   notice, and says so. */
async function bulkInboxAction<R extends { ids: string[]; hasMore: boolean }>(
  action: BulkAction,
  ask: boolean,
  a: {
    ref: FunctionReference<'mutation'>
    count: (answer: R) => number
  },
  batch: (seat: BulkSeat, previous: R | null, onOk: (answer: R) => void) => Promise<R>,
  shown: readonly ShownInboxRow[] = [],
): Promise<void> {
  if (bulkBusy(PLANNER.inboxBulk) || refusePausedWrite(a.ref)) return
  const epoch = storeEpoch
  const live = () => epoch === storeEpoch
  // this press, which an Inbox that hides or goes ends while it asks
  const press: Press = { host: ask ? noticeHost : null }
  asking = press
  const current = () => live() && asking === press
  // the marks of the shown rows the action changes, by seat
  const marked = new Map<string, MarkOf[]>()
  const endMarks = (org: string | null, accepted: boolean) => {
    for (const [seat, marks] of marked) {
      if (org !== null && seat !== org) continue
      marked.delete(seat)
      settleInboxMarks(marks, accepted)
    }
  }
  try {
    let bulk: InboxBulk = {
      action,
      state: 'asking',
      long: false,
      why: null,
      done: 0,
      seats: 0,
      seatsDone: 0,
      stops: [],
    }
    setInboxBulk(bulk)
    const reach = await askReach(action)
    if (!current()) return
    if (reach === null) {
      asking = null
      setInboxBulk(null)
      return toast(bulkUncheckedText(action))
    }
    const plan = planBulk(reach)
    // the pause may have begun while bulkReach was asked
    if (plan.seats.length === 0 || refusePausedWrite(a.ref)) {
      asking = null
      return setInboxBulk(null)
    }
    bulk = { ...bulk, long: plan.long, why: plan.why, seats: plan.seats.length }
    if (plan.long && ask) {
      // only the Inbox that showed the press asks, and not over a field the
      // person types in
      if (!press.host || noticeHost !== press.host || !press.host.prepare()) {
        asking = null
        return setInboxBulk(null)
      }
      setInboxBulk({ ...bulk, state: 'notice' })
      const go = await new Promise<boolean>((resolve) => {
        noticeAnswer = resolve
      })
      if (!current()) return
      asking = null
      if (!go || refusePausedWrite(a.ref)) return setInboxBulk(null)
    }
    asking = null
    for (const { org } of plan.seats)
      marked.set(
        org,
        setInboxMarks(
          shown
            .filter(
              (row) =>
                row.org === org && !row.snoozed && (action === 'read' ? !row.read : row.read),
            )
            .map((row) => ({
              org,
              task: row.task,
              mark:
                action === 'read'
                  ? { through: row.through, read: true }
                  : { through: row.through, removed: true },
            })),
        ),
      )
    bulk = { ...bulk, state: 'running' }
    setInboxBulk(bulk)
    const stops: BulkStop[] = []
    const { pauseOf, reasonOf, getReason } = inboxRefusals()
    // the rows each seat's accepted batches confirmed
    const doneIn = new Map<string, number>()
    const ran = await runLanes<BulkSeat, R>({
      lanes: plan.seats,
      // a long action shares the app's lanes with every other large action
      pool: plan.long ? LANE_POOL : undefined,
      live,
      send: (seat, previous) =>
        batch(seat, previous, (answer) => {
          if (!answer.hasMore) endMarks(seat.org, true)
        }),
      more: (_seat, answer) => answer.hasMore,
      pauseOf,
      reasonOf,
      onAnswer: (seat, answer) => {
        const count = a.count(answer)
        doneIn.set(seat.org, (doneIn.get(seat.org) ?? 0) + count)
        bulk = {
          ...bulk,
          long: bulk.long || answer.hasMore,
          done: bulk.done + count,
          seatsDone: bulk.seatsDone + (answer.hasMore ? 0 : 1),
        }
        setInboxBulk(bulk)
      },
      onStop: ({ lane: seat, reason, paused }) => {
        // the seat's rows show as the server keeps them, at once
        endMarks(seat.org, false)
        stops.push({ org: seat.org, done: doneIn.get(seat.org) ?? 0, reason, paused })
        bulk = { ...bulk, stops: [...stops] }
        setInboxBulk(bulk)
      },
    })
    if (ran === null) return endMarks(null, false)
    const finished = ran.finished.map((seat) => seat.org)
    bulk = { ...bulk, state: stops.length ? 'stopped' : 'finished' }
    setInboxBulk(bulk)
    const keyOf = (org: string) => `inbox-bulk:${action}:${org}`
    const showStops = (key: string, group: BulkStop[]) => {
      const parts = group.map(({ org, done }) => ({ name: rows.orgs.get(org)?.name, done }))
      const [first] = group
      const reason = getReason(first.org, first.paused)
      showStopToast(key, () =>
        bulkStopText(
          action,
          parts.map(({ name, done }) => ({ orgName: name ?? tr('organization'), done })),
          reason(),
        ),
      )
    }
    // a seat that finished now leaves no stop toast of an earlier run
    for (const org of finished) dropStopToast(keyOf(org))
    if (stops.every((stop) => !stop.paused)) dropStopToast(keyOf('pause'))
    for (const stop of stops) if (!stop.paused) showStops(keyOf(stop.org), [stop])
    const pauses = stops.filter((stop) => stop.paused)
    if (pauses.length) showStops(keyOf('pause'), pauses)
    if (stops.length === 0 && bulk.long) toast(bulkDoneText(bulk), 'success')
  } catch (fault) {
    if (asking === press) asking = null
    endMarks(null, false)
    if (!live()) return
    reportFault(fault)
    noticeAnswer = null
    setInboxBulk(null)
    toast(tr('bulkFault', { action: bulkName(action) }))
  }
}

/** The values of `row`'s `fields` on screen before a write paints over them
    (Over), for the field check. `seen` replaces some of them with what an
    editor showed when the person began, such as a title at the click. */
function overOf(
  table: string,
  row: { id: string },
  fields: string[],
  seen: Record<string, unknown> = {},
): Over {
  const values: Record<string, unknown> = { ...row, ...seen }
  return { table, id: row.id, fields: Object.fromEntries(fields.map((f) => [f, values[f]])) }
}

/** The value on screen of `over`'s first field, for a kept draft
    (SendOptions.keepDraft): a task's, a comment's, or a settings field's
    organization, team, project or person. A task shows from the window's
    painted answer, else a view's row. */
function shownOf(over: Over | undefined): unknown {
  const field = over && Object.keys(over.fields)[0]
  if (!over || !field) return undefined
  const table: Partial<Record<string, { get: (id: string) => object | undefined }>> = {
    comments: rows.comments,
    organizations: rows.orgs,
    teams: rows.teams,
    profiles: rows.profiles,
  }
  const shownTask = () => {
    const answer = paintedAnswer()
    return answer?.task.id === over.id ? answer.task : viewRows.peek(over.id)
  }
  const row = over.table === 'issues' ? shownTask() : table[over.table]?.get(over.id)
  return row ? Object.entries(row).find(([key]) => key === field)?.[1] : undefined
}

/* The fields the app sends as prints rather than values, with their
   compare forms (convex/lib/fieldPrints.ts), so an edit never carries a long
   text twice. */
const PRINTED: Record<string, Record<string, (value: unknown) => unknown>> = {
  issues: { title: trimmedForm, description: descriptionForm },
  comments: { body: descriptionForm },
}

/** A write's `expected` from `over` (convex/model/expected.ts): null for
    unset and a long text as its print. A task's parent goes as
    expected.parent_id, the parent the person saw or null
    (convex/model/issues.ts TASK_FIELDS). */
function expectedOf(over: Over): Record<string, unknown> {
  const printed = PRINTED[over.table] ?? {}
  const out: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(over.fields)) {
    const form = printed[field]
    out[field] = form ? printOf(form(value)) : (value ?? null)
  }
  return out
}

/* --- app-side inputs ---------------------------------------------------------
   The camelCase shapes the remaining mutators take (issue ones sit with
   mapIssuePatch above). Enum-ish fields derive from the schema rows, so a
   widened column needs no edit here; null (or '') means clear. */
/* grant levels + the 'lead' pseudo-entry the access maps surface */
export type AccessLevel = Row<'project_access'>['level'] | 'lead'
/** A level a grant row stores; the lead is projects.lead_id instead. */
type GrantLevel = Row<'project_access'>['level']
export type TeamAccessLevel = Row<'project_team_access'>['level']
export type ProjectRecipientRefusal = {
  id: string
  unavailable: boolean
  recipientChanged: boolean
}
export type NewProjectInput = {
  type: Row<'projects'>['type']
  parent?: string
  key: string
  name: string
  lead?: string | null
  description?: string
  /** Individual grants. null names no grant, which for the creator also
      declines the grant the server gives a creator by itself
      (convex/lib/projectGrants.ts creatorGrant). */
  access?: Record<string, AccessLevel | null>
  teamAccess?: Record<string, TeamAccessLevel>
  expectedRecipients?: Record<string, string | null>
}
/** A project and the project that owns it, for labels such as "Website,
    Design". owner is null for a project shown alone (see P.projectPlace). */
export type ProjectPlace = { project: ProjectFacts; owner: ProjectFacts | null }
/** What the Archived tasks page reads (P.fetchArchivedPage): some projects
    of organization `org`, a top-level project standing for its
    sub-projects, or, chosen on purpose, every project of `org`. */
export type ArchivedScope = { org: string; projectIds: string[] } | { org: string; all: true }
type SearchPageData = FunctionReturnType<typeof api.search.page>
/** A narrower scope for main Search (P.fetchSearchPage) than every
    organization: one organization, and in it one project. */
export type SearchScope = NonNullable<FunctionArgs<typeof api.search.page>['scope']>
export type SearchLabels = NonNullable<FunctionArgs<typeof api.search.page>['labels']>
/** A task result of main Search, with its display key ("QN-12") and the
    handle the app had for it when the page arrived (handleFor), which the
    list names its row by. Opening it reads the handle again (handleNow). */
export type SearchTaskRow = Extract<SearchPageData['rows'][number], { kind: 'task' }> & {
  key: string
  handle: string
}
/** A project result of main Search, as the server sends it. */
export type SearchProjectRow = Extract<SearchPageData['rows'][number], { kind: 'project' }>
export type SearchRow = SearchTaskRow | SearchProjectRow
/** What P.fetchSearchPage answers: a page; a refusal with its code and
    sentence, `bad_request` for a cursor of another search and `rule` for a
    text past LIMITS.search; or a failed read. */
type SearchPageAnswer =
  | {
      state: 'ok'
      rows: SearchRow[]
      nextCursor: string | null
      coverage: SearchPageData['coverage']
    }
  | { state: 'refused'; code: 'bad_request' | 'rule'; message: string }
  | { state: 'failed' }
type ProjectPatch = Partial<{
  name: string
  lead: string | null
  description: string | null
  key: string
  trackDelay: boolean
  reviewHours: number | null // null inherits; the caller passes a rounded value
}>
/* dateFormat / weekOneRule derive from the WIRE validator: the stored column
   is a plain string, the update validator is the narrowed union.
   projectCreators follows the same validator. */
export type OrgPatch = Partial<{
  name: string
  dateFormat: FunctionArgs<typeof api.orgs.update>['patch']['date_format']
  weekStart: number
  weekOneRule: FunctionArgs<typeof api.orgs.update>['patch']['week_one_rule']
  defaultPlannableHours: number | string
  maxAttachmentMb: number | string
  projectCreators: FunctionArgs<typeof api.orgs.update>['patch']['project_creators']
}>
type TeamPatch = Partial<{
  name: string
  trackDelayDefault: boolean
}>
export type NewUserInput = {
  name?: string
  email?: string | null
  signInMethod?: SignInMethod
  kind?: Row<'profiles'>['kind']
  orgRole?: Row<'profiles'>['org_role']
  teams?: string[]
  /** a person's weekly hours, left out for the organization's default */
  plannableHours?: number
}
/** A person P.addUser created as Settings › Users shows them until a page
    holds them: the fields a page row of people.settingsPage carries, from
    what the page sent. */
export type AddedPerson = SettingsPersonRow & { initials: string; color: string }
export type UserPatch = Partial<{
  name: string
  email: string | null
  signInMethod: SignInMethod
  orgRole: Row<'profiles'>['org_role']
  active: boolean
  teams: string[]
  plannableHours: number | string
  canCreateProjects: boolean
}>
/** What a settings field gives a save of its draft (lib/savedDraft.ts).
    `seen` holds the values the draft began from, by the row's field names,
    such as `max_attachment_mb`, which go out as the write's `expected` in
    place of the row on screen. keepDraft and keepUnsaved run when a sent
    save fails (SendOptions). Without them a save checks the values on screen.
    onSettled runs once the server answered a sent save, either way, after
    keepDraft or keepUnsaved, for a field that tells its list while its save
    waits (P.updateUser's name, address and hours). accepted runs once the
    server accepted a sent save, before onSettled, so a field whose row the
    store does not hold, which is anyone's but the signed-in person's,
    learns that its save went through though no paint or delivery brings
    the value. */
export type FieldSave = {
  seen?: Record<string, unknown>
  keepDraft?: SendOptions<unknown>['keepDraft']
  keepUnsaved?: () => void
  accepted?: () => void
  onSettled?: () => void
}

/** A project as a page that read it from the server showed it
    (projectSettings.get), for a write the workspace may not hold the
    project for: its organization. */
export type ProjectShown = { orgId: string }

/** What a project create's answer says (P.addProject `onSaved`): the new
    project's id, its number in its organization and the key the server
    kept or chose, with the organization the create went to. */
export type ProjectCreated = { id: string; org: string; num: number; key: string }

/** A team as a page that read it from the server showed it (teams.get), for
    a write the workspace may not hold the team for: its organization and
    the name the page showed, the write's `expected`. */
type TeamShown = { orgId: string; name: string }

/** A member as a team's page showed them (teams.members): the team's
    organization and whether the page showed them leading the team. */
type MemberShown = { orgId: string; isLeader: boolean; expectedRecipient?: string | null }

/** A label as Settings › Labels or the label picker showed it, from the
    server's answer, as the store holds no label: its organization, name
    and color, which a write sends as its `expected`. */
export type LabelShown = { orgId: string; name: string; color: string }

/** A grant as a page that read it from the server showed it: the
    project's organization, the level the grant held there (null for none)
    and, for a person's, the project's own lead (projects.lead_id, null for
    none), which the write decides and checks from. */
type GrantShown = ProjectShown & {
  level: GrantLevel | null
  leadId: string | null
  effectiveLead?: Pick<PersonRow, 'id' | 'invitation_revision'> | null
  expectedRecipient?: string | null
}

/** The send() options of settings field save `save`: its callbacks, and for
    a field that keeps its draft the notice that asks for Keep mine. */
const fieldSendOptions = (save: FieldSave) => ({
  keepDraft: save.keepDraft,
  keepUnsaved: save.keepUnsaved,
  ...(save.keepDraft ? { notice: { keepMine: true } } : {}),
  ...(save.accepted ? { onOk: save.accepted } : {}),
  ...(save.onSettled ? { onSettled: save.onSettled } : {}),
})
/** What a new personal token may do and the instant it stops working (UTC
    ISO 8601). Both are fixed when it is created; no expiresAt means never. */
export type McpTokenChoice = {
  access: FunctionArgs<typeof api.tokens.createMcpToken>['access']
  expiresAt?: string
}
/** The credential tables an admin can revoke from on API access. */
type ApiCredentialTable = FunctionArgs<typeof api.apiAccess.revoke>['table']
/** What one API access page asks for (P.apiAccessPage). */
export type ApiAccessPageArgs = Omit<FunctionArgs<typeof api.apiAccess.page>, 'org_id'>

/* The toolbar filter row's state — one shape for every view that renders it
   and for P.passesFilters, the one predicate they share. `mine` and
   `assignees` both match the task's effective owner (IssueVM.owner): the
   reviewer while it waits In Review, else the assignee. */
export type IssueFilters = {
  mine: boolean
  assignees: string[]
  priority: string | null
  stale: boolean
  focus: boolean
  search: string
}

/* --- the public store --------------------------------------------------------- */
const PLANNER = {
  roadmapContext,
  /** The loader of description and comment images (lib/inlineImages.ts),
      one a store. */
  inlineImages,
  /** What the file URL mints, the pictures and the inline images hold now,
      as counts and byte totals only, never a URL, a token or a person, for
      the benchmark page's measurement and the device checks. It stays in
      production builds, because the device checks read it there. */
  fileStats: () => ({
    mints: {
      running: mintQueue.running(),
      most: mintQueue.mostRunning(),
      sent: mintQueue.sent(),
    },
    pictures: {
      keptBytes: avatarSources.keptBytes(),
      downloading: avatarSources.downloading(),
      mostDownloading: avatarSources.mostDownloading(),
      named: namedPictures.length,
    },
    people: {
      cached: profileCache.size(),
      named: profileCache.named().length,
      reads: profileCache.reads().map((read) => read.ids.length),
    },
    images: inlineImages.stats(),
  }),
  /** What the project cache holds now (store/projectCache.ts): its
      entries and the ids of each live projectNav.byIds read, for the
      benchmark page's measurement and the tests. */
  cacheStats: () => ({ cached: projectCache.size(), reads: projectCache.reads() }),
  setInboxOpener,
  get roadmapUndo() {
    return {
      count: roadmapVisit?.count ?? 0,
      // any write in flight: a task content write clears the history when
      // it is accepted, which an undo sent before it would not know
      busy: (roadmapVisit?.pending ?? 0) > 0 || layers.waiting(),
      disabled: !roadmapVisit || roadmapVisit.disabled,
    }
  },
  /** Runs `change`, whose Roadmap operations go to the server as one write
      with one layer that holds all their paints, and answers whether the
      server accepted it. Only a recording visit takes a batch: with none,
      after an undo conflict, a task content write or the 24-hour expiry
      (which this toasts), or with a task window open, it runs nothing and
      answers null, so no operation goes as a write of its own (Auto-move,
      its one caller, says why from P.roadmapUndo.disabled). Batches do not
      nest, and a call inside another throws. */
  batchRoadmapChanges: (change: () => void): Promise<boolean> | null => {
    if (roadmapBatch) throw new Error('P.batchRoadmapChanges ran inside another batch')
    expireRoadmapHistory()
    if (!roadmapVisit || roadmapVisit.disabled || roadmapDetailOpen) return null
    const batch: NonNullable<typeof roadmapBatch> = {
      operations: [],
      saved: [],
      layer: layers.open('roadmap:change', {}),
    }
    roadmapBatch = batch
    let saved = Promise.resolve(true)
    try {
      change()
    } finally {
      roadmapBatch = null
      if (!batch.operations.length) layers.remove(batch.layer)
      else
        saved = submitRoadmapChanges(batch.operations, batch.layer).then((ok) => {
          for (const answer of batch.saved) answer(ok)
          return ok
        })
    }
    return saved
  },
  /** Moves a task only the Roadmap's dependency answer holds, for
      Auto-move, in a recording visit's journal only (moveDependencyTask). */
  moveDependencyTask,
  restoreUnloadedPlan: (
    org: string,
    id: string,
    orig: IssueVM['planDates'],
    seen: IssueVM['planDates'],
  ): Promise<boolean> => {
    if (refusePausedEdit()) return Promise.resolve(false)
    return sendViewTaskPatch(
      { id, org_id: org },
      { start_week: orig.start, end_week: orig.end },
      {},
      { seen: { start_week: seen.start, end_week: seen.end } },
    )
  },
  undoRoadmap: (all = false) => {
    expireRoadmapHistory()
    const visit = roadmapVisit
    if (!visit || visit.disabled || visit.pending || layers.waiting()) return
    if (!visit.count || refusePausedEdit()) return
    visit.pending++
    // the undone values arrive with the next delivery
    void send(api.roadmap.undo, { session_id: visit.id, all }, 'none', {
      onOk: (result) => {
        if (roadmapVisit === visit && !visit.disabled) visit.count = result.count
        toast(tr(all ? 'roadmapReverted' : 'roadmapUndone'), 'success')
      },
      onError: (error) => {
        // A conflicting history remains unavailable until a fresh visit. The
        // server refused the entire undo, preserving all current work.
        const d = errData(error)
        if (['conflict', 'forbidden', 'not_found'].includes(d.code ?? ''))
          clearRoadmapHistory(visit)
        if (refusedAsPaused(error))
          toastPaused({ message: refusalPauseText(error), reason: d.reason })
        else
          toast(
            d.message
              ? // a refusal that is whole sentences, such as an occupied
                // milestone week, ends with its own period
                tr('undoReason', { reason: String(refusalMessage(d)).replace(/[.。।]$/, '') })
              : tr('undoFailed'),
          )
      },
      onSettled: () => {
        visit.pending--
        emit()
      },
    })
    emit()
  },
  /* timeline + formatting (same names as the prototype) */
  TODAY_WEEK,
  TODAY_POS,
  TODAY_ISO,
  MONTHS,
  weekToDate,
  fmtDate,
  weekLabel,
  fmtRange,
  isoToDate,
  fmtISO,
  isoFromDate,
  isoToWeek,
  nearestWeek,
  DEFAULT_WIN,
  sanitizeWin,
  resolveWin,
  shiftWin,
  endpointWeek,
  winLabel,
  sameWin,
  clampBarDrag,
  DATE_FORMATS,
  setDateFormat,
  fmtFull,
  fmtFullWith,
  WEEKDAYS,
  weekNumberOf,
  weekNumLabel,
  weekStartOf,
  DELAY_LABELS,
  MILESTONE_COLOR,
  MESSAGE_RETENTION_DAYS,

  /* data (assigned by rebuild(); the seeds carry the view-model types so
     every read and every callback over them infers). Each list, and each
     item in it, keeps its identity while its data stays the same
     (stable.ts). */
  gridEpoch: 0, // bumped whenever TIMELINE_START re-anchors (see rebuild)
  users: [] as UserVM[],
  CURRENT_USER: '',
  org: {} as OrgVM, // populated by the first rebuild, before `loaded` flips
  homeOrg: '',
  /* whether the login may create an organization now, as the server's
     createOrganization decides (convex/lib/billingAccess.ts OrgCreate): the
     sidebar and the phone list offer it for 'now' and 'confirm_guest' */
  orgCreate: 'now' as OrgCreate,
  orgs: [] as OrgRefVM[],
  myProfileIds: [] as string[],
  teams: [] as TeamVM[],
  // project id → "#num" for projects the project cache holds sharing a name
  // with another one it holds (duplicateNameTags); absent for every unique
  // name
  projectTags: new Map<string, string>(),
  STATUSES,
  PRIORITIES,
  // the watched task's history, oldest first, while a window shows All
  // (showHistory); empty until it is delivered
  threadEvents: [] as ActivityVM[],
  comments: [] as CommentVM[],
  commentsLoaded: false, // the watched issue's comments (watchComments)
  // whether the watched thread holds comments before the oldest loaded one.
  // 'none' once its first comment is loaded (or before anything is), else
  // 'more', or 'loading' while P.loadEarlierComments runs and 'failed' after
  // it failed
  commentsEarlier: 'none' as CommentsEarlier,
  // whether the watched task's history holds rows before the oldest loaded
  // one, as commentsEarlier says for its comments (P.loadEarlierHistory);
  // 'none' until the history is delivered
  historyEarlier: 'none' as CommentsEarlier,
  // whether the watched task's history arrived, which only a window that
  // shows All asks for (showHistory); false again once none does
  historyLoaded: false,
  // whether the store let go of comments between the two runs it keeps of
  // the watched thread past its budget (lib/threadBudget.ts), which Show
  // newer comments reads back: 'none' with no gap, else 'more', 'loading'
  // while P.loadNewerComments runs and 'failed' after it failed
  commentsNewer: 'none' as CommentsEarlier,
  // the same for the history's changes (P.loadNewerHistory)
  historyNewer: 'none' as CommentsEarlier,
  // each kind's gap as the window places it (spineGap), or null with none
  threadGap: null as ThreadGap | null,
  // the comments held apart for an editor after a release passed over
  // them (P.holdComment), which only that editor's window shows
  pinnedComments: [] as string[],
  // the comments and changes a release held apart at an instant only the
  // other kind's live rows hold, which sit among the rows it let go, so no
  // window shows them
  threadApart: [] as string[],
  /* Changes whenever a rebuild changes anything a task's view reads besides
     the task's own view model and delay, which are people (but not their
     Team sync stamps), organizations and their settings, projects and
     access, teams, labels, milestones, the week grid and today. A view that
     skips unchanged tasks by identity compares this as well. The
     organization-wide load reaches a task's view through its delay only. */
  contextVersion: Object.freeze({ revision: 0 }) as StoreVersion,
  /* Changes whenever a rebuild finds that the project cache changed an
     entry or a state (store/projectCache.ts version): a project that
     arrived, left, was renamed, changed its delay rule or its level. A card's
     height estimate follows it (views/board/cardEstimate.ts), which a
     person's rename or a picture leaves alone, as contextVersion does not. */
  projectsVersion: Object.freeze({ revision: 0 }) as StoreVersion,
  // whether the watched thread stopped loading; the comments delivered
  // before the failure stay (P.retryComments)
  commentsFailure: 'none' as CommentsFailure,
  // whether the watched task's history stopped loading, as commentsFailure
  // says for its comments (P.retryHistory)
  historyFailure: 'none' as CommentsFailure,
  // the watched task's Subtasks, Linked tasks and Attachments while a window
  // shows them (showSections), else null; a window shows only those of its
  // own task (TaskSectionsVM.task)
  sections: null as TaskSectionsVM | null,
  // the watched task as a window shows it from its own read while the
  // workspace does not hold it, else null (P.taskDetail)
  detail: null as TaskDetailVM | null,
  // the reference a window registered for a task the workspace does not
  // hold, and where its read stands (P.watchTaskRef), else null
  reference: null as TaskRefVM | null,
  // Team sync (watchTeamSync): issue UUID → ms of its latest comment, or
  // null when it has none, for the open, visible tasks the last answer
  // covered; a task with no entry is not known yet
  lastComments: new Map<string, number | null>(),
  // the watched people whose latest-comment answer stayed cut short by the
  // server's budgets even when asked alone, so some of their cards lack marks
  lastCommentsCut: [] as string[],
  // whether the Inbox's Mark all as read and Remove all read may change
  // anything, from the unread summary's seat flags, and true while it has
  // no answer (deriveInboxFlags)
  canMarkAllRead: true,
  canRemoveRead: true,
  // the unread summary across the login's seats, which the Inbox badge
  // counts from and the bulk actions take their availability from
  inboxSummary: { state: 'loading', answer: null, current: false } as InboxSummaryVM,
  // the open task's inbox item, which its window takes the New divider and
  // the read on open from, else null (subscribeItem)
  inboxItem: null as InboxItemVM | null,
  /** Whether the task window's reads are paused or refreshing, true from
      the moment the page hides while a view side is registered, until
      every view side registered when it showed again has answered or
      failed on its fresh subscription (watchWindowVisibility). The
      window marks itself refreshing while it holds, with no visible
      mark. */
  windowRefreshing: (): boolean => windowRefreshingNow(),
  /** How many times the page showed again after it was hidden, so a
      window can tell the first current inbox item answer after a return
      (IssueDetail's New mark). */
  windowReturns: (): number => windowReturns,
  /** Whether the person's own unread choice for the open task holds off
      the read on open, a Mark as unread, a snooze or its end that waits
      or that the server accepted this visit (heldBack), so a return
      draws no New mark at an unread start that is their choice. */
  unreadChoiceHeld: (): boolean => heldBack(itemHold),
  /** Whether the root part's values on screen may be out of date, the
      caller's profiles and the organizations' settings that Account and
      Organization › General show. That is when the store holds a workspace and the
      root part's latest answer did not arrive on the socket's newest
      connection (snapshotCurrent), or the socket is down now, when no
      transition can say so. Its changes reach the `health` section. */
  rootStale: (): boolean => hasSnapshot && (!snapshotCurrent || syncStatus.down()),
  // the bulk action running or last run, with its progress (store/inboxBulk.ts)
  inboxBulk: null as InboxBulk | null,
  inboxMarks: new Map() as ReadonlyMap<string, InboxMark>,
  inboxConfirmed: new Map() as ReadonlyMap<string, readonly InboxMark[]>,
  // the Deleted items restore or Delete now running or last run, with its
  // progress (runDeletedItems), and the deferred items it watches
  deletedAction: null as DeletedAction | null,
  deletedWaiting: new Set<string>() as ReadonlySet<string>,
  loaded: false,

  /** The facts of project `id` (store/viewModels.ts ProjectFacts) from the
      project cache (store/projectCache.ts), the store's only source of
      projects: the row the cache keeps for it in every state but `gone`,
      or the facts a navigation row seeded (P.seedProjects) until the cache
      answers, else undefined. A project no owner names stays undefined
      until one names it (P.nameProjects). An archived project answers
      undefined, as the cache never holds one. */
  project: (id: string | null | undefined): ProjectFacts | undefined =>
    id ? factsOfProject(id) : undefined,
  /** Where project `id` stands in the project cache (`ok`, `loading`,
      `failed`, `unchecked`, `gone`), or null for no id. A project no open
      view names reads `loading` until one names it. */
  projectState: (id: string | null | undefined): CachedState | null =>
    id ? projectCache.look(id).state : null,
  /** Why project `pid`'s write controls are off, or null where the caller may write. */
  writeNote: (pid: string | null | undefined): string | null => {
    if (pid && PLANNER.canWrite(pid)) return null
    const state = PLANNER.projectState(pid)
    if (state === 'loading') return PROJECT_LOADING()
    if (state === 'failed') return PROJECT_FAILED()
    if (state === 'unchecked') {
      const message = pid && projectCache.look(pid).message
      if (!message) return PROJECT_FAILED()
      return currentLocale() === 'en' ? message : projectWords('uncheckedProject')
    }
    if (state === 'gone') return PROJECT_GONE()
    return NEEDS_EDIT_ACCESS()
  },
  /** Names project `ids` under owner `owner`, in its order, replacing what
      it named before; an empty list releases them. The project cache reads
      them (store/projectCache.ts). */
  nameProjects: (owner: string, ids: readonly string[]) => projectCache.name(owner, ids),
  /** Reads the projects owner `owner` names again where the project
      cache's read of them failed or was not checked, for a Retry (App's
      scope check). */
  retryProjects: (owner: string) => projectCache.retry(owner),
  /** Seeds the facts of projects a navigation row showed (projectNav.page,
      children, search or resolve) into the project cache, so a scope
      opened from the row names its project and asks its views at once
      while the cache reads it (store/projectCache.ts seed). A seed gives no
      level and never replaces a row the cache answered. */
  seedProjects: (seeds: readonly ProjectSeed[]) => projectCache.seed(seeds),
  /** One projectNav.byIds read of `ids`, never subscribed, or null when it
      failed, for the staging check and the drives. */
  projectsByIds: async (ids: readonly string[]): Promise<NavByIds | null> => {
    try {
      return await convex.query(api.projectNav.byIds, { ids: [...ids] })
    } catch {
      return null
    }
  },
  /** "#4" when another project shown alongside this one has the same name. */
  projectTag: (id: string | null | undefined): string | null =>
    (id && PLANNER.projectTags.get(id)) || null,
  /** A project's name for plain-text places such as select options, with its
      number when the name is shared ("Test #4"). */
  projectLabel: (p: { id: string; name: string }): string => {
    const tag = PLANNER.projectTag(p.id)
    return tag ? `${p.name} ${tag}` : p.name
  },
  /** projectLabel for a project id; '' when the project is not loaded. */
  projectLabelOf: (id: string | null | undefined): string => {
    const p = PLANNER.project(id)
    return p ? PLANNER.projectLabel(p) : ''
  },
  /** Where something lives: project `id`, after its owning project when
      `withOwner` and the two differ. Render it with <ProjectName {...place} />
      or as text with placeLabel. Null when the project is not loaded. */
  projectPlace: (id: string | null | undefined, withOwner = true): ProjectPlace | null => {
    const project = PLANNER.project(id)
    if (!project) return null
    const owner = withOwner ? PLANNER.metaOf(id) : null
    return { project, owner: owner && owner.id !== project.id ? owner : null }
  },
  /** A place as plain text, such as "Website, Design #2". */
  placeLabel: ({ project, owner }: ProjectPlace): string =>
    owner
      ? `${PLANNER.projectLabel(owner)}, ${PLANNER.projectLabel(project)}`
      : PLANNER.projectLabel(project),
  user: (id: string | null | undefined): UserVM | undefined => findUser(PLANNER.users, id),
  /** Person `id` as every place that shows another person names and paints
      them (store/viewModels.ts PersonView): from the signed-in person's own
      profiles, which the root part sends, else from the profile cache (store/profileCache.ts) as `ok` with their
      face or a picker's name, `loading` until a view's read answers,
      `failed` after a failed read, or `gone` only when the server's current
      answer leaves them out of organization `org`. Null for no id. A person
      no open view names stays `loading`, so each host names the people it
      shows (components/usePeople.ts). It marks nothing and decides no
      right; the rights helpers read P.user. */
  person: (id: string | null | undefined, org?: string): PersonView | null => {
    if (!id) return null
    const view = personViews.get(id)
    if (view && (org === undefined || view.org === org)) return view
    const known = profileCache.look(id, org)
    const state = known.state === 'face' || known.state === 'name' ? 'loading' : known.state
    const key = `${state}\n${id}`
    let shown = personStates.get(key)
    if (!shown) {
      shown = { state, id }
      personStates.set(key, shown)
      if (personStates.size > 2_000) personStates.delete(personStates.keys().next().value ?? '')
    }
    return shown
  },
  /** Names `people` under view `owner`, in its rows' order, replacing what
      it named before; an empty list releases them. The profile cache reads
      the ones the workspace does not hold, and the store asks for the
      pictures of the named people only (components/usePeople.ts). */
  namePeople: (owner: string, people: readonly NamedPerson[]) => profileCache.name(owner, people),
  /** Keeps a picker's person rows of organization `org`, its answers and
      picks, as names the views show at once until a face arrives. */
  takePeople: (org: string, people: readonly PersonRow[]) => profileCache.take(org, people),
  teamById: (id: string | null | undefined): TeamVM | undefined => findTeam(PLANNER.teams, id),
  /** The facts of the top-level project of project `pid`, from the project
      cache (P.project), or null where it knows none yet. */
  metaOf: (pid: string | null | undefined): ProjectFacts | null => {
    const p = PLANNER.project(pid)
    if (!p) return null
    return p.type === 'meta' ? p : PLANNER.project(p.parent) || null
  },
  /* The id of the top-level project a project belongs to, as the server
     reads it (its parent, or itself), or undefined for one outside this
     view. */
  topLevelOf: (pid: string | null | undefined): string | undefined => {
    const p = PLANNER.project(pid)
    return p ? p.parent || p.id : undefined
  },
  isAdmin: (uid?: string) => {
    const u = PLANNER.user(uid || CURRENT_USER)
    return !!(u && u.orgRole === 'admin')
  },
  /** My seat in organization `orgId`, its profile id, or '' when I hold
      none there, as the New sub-project dialog names its creator. */
  seatIn: (orgId: string): string => profileIn(orgId),
  /** The weekday organization `orgId`'s weeks start on (Date#getDay
      numbering), which its milestones and calendar weeks follow, also
      where the app's own grid follows another organization's. */
  orgWeekStart: (orgId: string): number => rows.orgs.get(orgId)?.week_start ?? DEFAULT_WEEK_START,
  /* org admins lead every team — of THEIR OWN organization (0081). Being an
     admin at home says nothing about a team that shared a project with me,
     so the caller is resolved to the profile they hold in the team's org
     (actorIn); with an explicit uid, that person must live there too. It
     reads the signed-in person's own memberships and teams, which the root
     part sends (convex/lib/workspaceParts.ts readRoot), as the Settings
     navigation's Teams item, its org-teams check and Settings › Teams'
     check whether a seat leads any team (panels/settings/TeamSettings.tsx
     OrgTeamsPage) do; a team's page decides from teams.get's can_manage
     instead (panels/Settings.tsx). */
  isTeamLeader: (teamId: string, uid?: string) => {
    const t = PLANNER.teams.find((x) => x.id === teamId)
    const u = actorIn(t ? t.org : '', uid)
    if (!u) return false
    // leadership is a WRITE right and never reaches a viewer (0102). The
    // database refuses to record one, so this only mirrors that refusal.
    if (u.orgRole !== 'admin' && u.orgRole !== 'user') return false
    if (u.orgRole === 'admin') return true
    // Agents never lead a team; the server ignores old agent leader rows.
    return !u.isAgent && u.teamLeads.includes(teamId)
  },
  /* My effective rights on a project, its explicit grants with inherited
     parent grants, through my seat in its organization, as the server
     judges them by ordinary access: the level of the project cache's
     current answer (projectNav.byIds), else none while the project loads,
     failed, was not checked or is gone, so a project not yet answered gives
     no right. Organization viewers remain read-only. They answer for the
     signed-in person alone. */
  levelOn: (pid: string): string | null => {
    const known = projectCache.look(pid)
    return known.state === 'ok' ? (known.row?.level ?? null) : null
  },
  /* may I WRITE on this project — the one question every create/edit
     affordance asks. `viewer` and no level at all both answer no. */
  canWrite: (pid: string) => {
    const l = PLANNER.levelOn(pid)
    return l === 'lead' || l === 'user'
  },
  canSee: (pid: string) => PLANNER.levelOn(pid) !== null,
  /* Would I see a top-level project created in the
     home organization with this lead and access? The New project dialog asks
     before saving. addProject paints nothing, so the draft goes through the
     same level rules the server applies to the saved project, whose level
     the project cache then answers, so the dialog's warning and the outcome
     agree: the lead, an individual grant at any level or a share with one
     of the user's teams can see it, for an org admin as for anyone. */
  seesNewProject: (draft: Pick<NewProjectInput, 'lead' | 'access' | 'teamAccess'>): boolean => {
    // addProject makes the creator the lead when none is named, and the
    // server may give the creator a grant by itself
    const creator = profileIn(HOME_ORG)
    const lead = draft.lead || creator || undefined
    const access: Record<string, string> = newProjectGrants(
      { type: 'meta', access: draft.access },
      creator,
      lead || '',
    )
    if (lead) access[lead] = 'lead'
    const teamAccess = draft.teamAccess || {}
    return levelOnDraft({ org: HOME_ORG, access, teamAccess }) !== null
  },
  /* Milestones sit on the meta project (addMilestone folds a sub-project up
     to it), so adding one needs edit access there. A sub-project grant alone
     shows its parent read-only. */
  canAddMilestone: (pid: string) => {
    const meta = PLANNER.metaOf(pid)
    return !!meta && PLANNER.canWrite(meta.id)
  },
  /** Whether I manage project `pid`, the server's
      management rule (convex/lib/access.ts managesIn): an active seat of
      the project's organization, the project a top-level meta or a
      sub-project of one, and an organization admin or the project's
      effective lead. Settings, the access editors and every New
      sub-project opener ask it; it gives no level. */
  canManageOwnProjectAccess: (pid: string): boolean => {
    const p = PLANNER.project(pid)
    if (!p) return false
    const root = p.parent ? PLANNER.project(p.parent) : p
    if (!root || root.org !== p.org || root.parent || root.type !== 'meta') return false
    const u = actorIn(p.org)
    if (!u?.active) return false
    return u.orgRole === 'admin' || PLANNER.levelOn(pid) === 'lead'
  },
  MINE_SCOPE,
  isMineScope: (id: string | null | undefined) => id === MINE_SCOPE,
  /** The scope shared by the Overview, the Board and the Roadmap, its
      identity and where it stands, never its sub-projects: each view takes
      them from its own answer (store/scopeGroups.ts scopeGroups). My view
      (MINE_SCOPE) names no project row, so `mine` narrows its tasks to me
      (`only`), with no project and `state` ok. A project scope answers its
      facts and its top-level project's (`meta`, itself for a top-level
      project) from the project cache, `topId` the top-level project's id
      once the scope's facts name it, and `state` the worse of the two
      projects' cache states: `gone` before `unchecked`, `failed` and
      `loading`, so only a current answer that leaves one of them out loses
      the scope (App's guard). The name is the cache's, '' while it knows
      none. Rollups use the `only` predicate but ignore transient toolbar
      filters. Its milestones are the milestone reads' (P.watchMilestones). */
  scopeInfo: (scopeId: string): ScopeInfo => {
    if (scopeId === MINE_SCOPE)
      return {
        mine: true,
        only: PLANNER.isMine,
        id: scopeId,
        get name() {
          return tr('myView')
        },
        proj: null,
        isMeta: false,
        meta: null,
        topId: null,
        state: 'ok',
      }
    const p = PLANNER.project(scopeId) ?? null
    const topId = p ? (p.parent ?? p.id) : null
    const meta = p && topId !== p.id ? (PLANNER.project(topId) ?? null) : p
    const own = projectCache.look(scopeId).state
    const top = topId && topId !== scopeId ? projectCache.look(topId).state : own
    return {
      mine: false,
      only: null,
      id: scopeId,
      name: p?.name ?? '',
      proj: p,
      isMeta: p?.type === 'meta',
      meta,
      topId,
      state: worseState(own, top),
    }
  },
  /* The organization a project (or sub-project) belongs to. */
  orgOf: (projectId: string) => {
    const p = PLANNER.project(projectId)
    return p ? p.org : ''
  },
  /* No roster here lists people for a picker. `users` holds the signed-in
     person's own seats, the only profiles the root part sends, so the
     people pickers read the server's people of the task's or project's
     organization: a task's owner lists and Team sync's Mention window
     (P.ownerChoices, P.recipientChoices and P.ownerChecks), the editor's @
     mention popup (P.mentionChoices), the view filter's Assignee menu
     (P.viewOwnerChoices),
     the follower popover's Add list (P.followerChoices) and Settings' and
     the dialogs' people pickers. `user` names one of those seats. */
  /* What moving `it` to `projectId` does to its family, as the server does
     it. A subtask stays in its parent's own sub-project, so a subtask that
     moves to another sub-project leaves its parent (`leavesParent`), and
     a task that moves carries its subtasks along, which `carried` lists and
     `carriesSubtasks` says. Archived subtasks are not in the view, so the
     Move window asks the server too (moveCarriesSubtasks). The answer
     compares project ids alone, so it needs no facts of the projects. With
     `family` (P.familyOf) the task and its subtasks are the family's, as
     for a task the window shows from its own answer. */
  moveFamily: (
    it: IssueVM,
    projectId: string,
    family?: TaskFamily,
  ): { leavesParent: boolean; carriesSubtasks: boolean; carried: IssueVM[] } => {
    const root = family?.root ?? it
    const byId = family?.byId ?? NO_SUBTASKS
    if (root.project === projectId)
      return { leavesParent: false, carriesSubtasks: false, carried: [] }
    const carried = root.children.flatMap((id) => (byId[id] ? [byId[id]] : []))
    return { leavesParent: !!root.parent, carriesSubtasks: carried.length > 0, carried }
  },
  /** The server's preview of `change` for the removal window
      (accessRemovals.preview), read once and never subscribed to, because
      one call can read a few thousand rows. With `reassignTo` it also says
      whether that person can take the tasks (reassign.holder_eligible).
      Null when the read failed or no organization is known, and for an
      answer that lacks a field the window decides by, as one from an older
      backend does (readablePreview), so such an answer removes nothing. */
  previewRemoval: async (
    change: AccessRemoval,
    reassignTo?: string,
    expectedHolderRevision: string | null = null,
  ): Promise<RemovalPreview | null> => {
    const orgId = removalOrg(change)
    if (!orgId) return null
    try {
      const answer = await convex.query(api.accessRemovals.preview, {
        org_id: orgId,
        change: removalChange(change),
        ...(reassignTo === undefined
          ? {}
          : { reassign_to: reassignTo, expected_holder_revision: expectedHolderRevision }),
      })
      return readablePreview(answer, reassignTo !== undefined)
    } catch (e) {
      console.error('[qivo] removal preview failed:', e)
      return null
    }
  },

  /** One batch of the removal window's Reassign picker
      (accessRemovals.reassignChoices): the people who could take every task
      `change` takes out of sight once the access is gone, whose names match
      `search`, after `after`, an earlier batch's `next`, or from the start.
      The server works the removal out again for each batch. Read once a
      batch, never subscribed to; null when the read failed. */
  reassignChoices: async (
    change: AccessRemoval,
    search: string,
    after: string | null,
  ): Promise<ReassignChoices | null> => {
    const orgId = removalOrg(change)
    if (!orgId) return null
    try {
      return await convex.query(api.accessRemovals.reassignChoices, {
        org_id: orgId,
        change: removalChange(change),
        ...(search === '' ? {} : { search }),
        ...(after === null ? {} : { after }),
      })
    } catch (e) {
      console.error('[qivo] reassign choices failed:', e)
      return null
    }
  },

  /** Whether the removal of `change` is on its way to the server, so a
      page that lists the access from the server's answer hides its row
      until the answer no longer holds it, and shows it again on a refusal
      (removeAtOnce). Its organization does not count. */
  removingAccess: (change: AccessRemoval): boolean => removing.has(removalKey(change)),

  /** One batch of a project's Add team or user picker, or of the New
      project dialog's Project access without `project_id`, where `lead_id`
      is the lead the dialog has chosen (projectSettings.candidates): teams
      and then people in name order, matching `search`, after `after`, an
      earlier batch's `next`, or from the start. Read once a batch, never
      subscribed to; null when the read failed. */
  accessChoices: async (
    on: { org_id: string; project_id?: string; lead_id?: string },
    search: string,
    after: string | null,
  ): Promise<AccessChoices | null> => {
    try {
      return await convex.query(api.projectSettings.candidates, {
        ...on,
        ...(search === '' ? {} : { search }),
        ...(after === null ? {} : { after }),
      })
    } catch (e) {
      console.error('[qivo] access choices failed:', e)
      return null
    }
  },

  /** One batch of a lead picker (projectSettings.leadCandidates): the
      people a lead write accepts for project `project_id`'s Lead field, the
      New sub-project dialog's under `parent_id` or, with neither, the New
      project dialog's, matching `search`, after `after` or from the start.
      Read once a batch, never subscribed to; null when the read failed. */
  leadChoices: async (
    on: { org_id: string; project_id?: string; parent_id?: string },
    search: string,
    after: string | null,
  ): Promise<LeadChoices | null> => {
    try {
      return await convex.query(api.projectSettings.leadCandidates, {
        ...on,
        ...(search === '' ? {} : { search }),
        ...(after === null ? {} : { after }),
      })
    } catch (e) {
      console.error('[qivo] lead choices failed:', e)
      return null
    }
  },

  /** One batch of a team's Add member picker (teams.addable): the people
      of team `team_id`'s organization `org_id` who may join it, matching
      `search`, after `after`, an earlier batch's `next`, or from the
      start. Read once a batch while the picker is open, never subscribed
      to; null when the read failed. */
  teamMemberChoices: async (
    on: { org_id: string; team_id: string },
    search: string,
    after: string | null,
  ): Promise<TeamChoices | null> => {
    try {
      return await convex.query(api.teams.addable, {
        ...on,
        ...(search === '' ? {} : { search }),
        ...(after === null ? {} : { after }),
      })
    } catch (e) {
      console.error('[qivo] team member choices failed:', e)
      return null
    }
  },

  /** One batch of the New sub-project dialog's Project list
      (projectSettings.projects with sub_project_parents): the live
      top-level projects of organization `orgId` under which I may create a
      sub-project, every one for an organization admin and the ones I lead
      for anyone else, in name order, matching `search`, after `after` or
      from the start. Read once a batch, never subscribed to; null when the
      read failed. */
  subProjectParents: async (
    orgId: string,
    search: string,
    after: string | null,
  ): Promise<SubProjectParents | null> => {
    try {
      return await convex.query(api.projectSettings.projects, {
        org_id: orgId,
        sub_project_parents: true,
        ...(search === '' ? {} : { search }),
        ...(after === null ? {} : { after }),
      })
    } catch (e) {
      console.error('[qivo] sub-project parents failed:', e)
      return null
    }
  },

  /** One batch of Settings › Archived projects (projectSettings.archived)
      in organization `orgId`, its archived projects for an organization
      admin and else the ones I see, newest archived first, matching
      `search`, after `after` or from the start. The page reads its own live
      batches; this one-shot read is the staging check's, whose sweep finds
      there an archived project its signed-in admin only manages, which no
      REST list and no store list holds. Never subscribed to; null when the
      read failed. */
  settingsArchivedProjects: async (
    orgId: string,
    search: string,
    after: string | null,
  ): Promise<ArchivedProjectEntries | null> => {
    try {
      return await convex.query(api.projectSettings.archived, {
        org_id: orgId,
        ...(search === '' ? {} : { search }),
        ...(after === null ? {} : { after }),
      })
    } catch (e) {
      console.error('[qivo] archived projects failed:', e)
      return null
    }
  },

  /** The seat `email` names in organization `orgId` and its grant on
      project `projectId` (projectSettings.inviteTarget), which the invite
      form checks again on write. Read once per press. A rule the
      read refuses with, such as an address past LIMITS.email, answers as
      `refused` with the server's sentence; null when the read failed. */
  projectInviteTarget: async (
    orgId: string,
    projectId: string,
    email: string,
  ): Promise<InviteLookup | null> => {
    try {
      return await convex.query(api.projectSettings.inviteTarget, {
        org_id: orgId,
        project_id: projectId,
        email: email.trim(),
      })
    } catch (e) {
      const d = errData(e)
      if (d.code === 'rule' && d.message) return { state: 'refused', message: d.message }
      console.error('[qivo] invite lookup failed:', e)
      return null
    }
  },

  /** What a press or the removal window says when the access `change`
      takes away is already gone, as when someone else removed it first. */
  removalGoneText: (change: AccessRemoval): string => {
    const team = removalTeamName(change)
    const person = removalPersonName(change, tr('someone'))
    switch (change.kind) {
      case 'userGrant':
        return tr('personLostAccess', { person })
      case 'teamGrant':
        return tr('teamLostAccess', { team: teamNoun(team) })
      case 'teamMember':
        return tr('personLeft', { person, team: teamNoun(team) })
      case 'deleteTeam':
        return tr('teamAlreadyDeleted', { team: teamNoun(team) })
    }
  },

  /* What Keep as Viewer leaves the people of `shown`, the server's preview,
     able to do, for the removal window: they keep their tasks and see the
     listed projects, and can't change those tasks. Someone who can still
     change a listed project or one of its sub-projects once the access is
     gone is named with those projects, a few of them and a count of the
     rest (keep.changers), so the window never says they can't change
     anything there. Names, places and counts come from the answer, never
     from the workspace's tasks. */
  keepText: (change: AccessRemoval, shown: RemovalAnswer): string => {
    const refs = new Map(shown.projects.map((p) => [p.id, p]))
    const label = (id: string) => {
      const ref = refs.get(id)
      return ref ? PLANNER.projectLabel(ref) : PLANNER.projectLabelOf(id) || tr('project')
    }
    const { people } = shown
    const first = (name: string) => (name ? name.split(' ')[0] : tr('someone'))
    const count = shown.tasks
    // "the task" and "this task" read better than "the 1 task"
    const tasks = count === 1 ? tr('theTask') : tr('theTasks', { count })
    const these = tr(count === 1 ? 'thisTask' : 'theseTasks')
    const places = shown.keep.targets
    const others = (count: number) => tr('otherProjects', { count })
    // a project removal names its own project; a team change names where it reached
    const granted = 'projectId' in change ? change.projectId : null
    // the preview names the granted project as its Keep target; else what
    // the page showed, else the workspace's project
    const topLevel = (id: string) => {
      const ref = refs.get(id)
      if (ref) return ref.parent_id === null
      if ('topLevel' in change && change.topLevel !== undefined) return change.topLevel
      return PLANNER.project(id)?.type === 'meta'
    }
    const seen = granted
      ? topLevel(granted)
        ? tr('wholeProject')
        : tr('wholeSubproject')
      : andList(places.map(label), others)
    const place = tr(places.length > 1 ? 'severalPlaces' : 'onePlace')
    // a deleted team's people each keep sight of the projects of their own tasks
    const visibility =
      change.kind === 'deleteTeam' && places.length > 1 && people.length > 1
        ? tr('seeOwn')
        : tr('seeProjects', { projects: seen })
    // what each person can still change, as the server names it: the first
    // few projects and how many more
    const changers = shown.keep.changers.map((c) => ({
      id: c.id,
      name: people.find((p) => p.id === c.id)?.name ?? '',
      list: andMore(c.projects.map(label), c.more, others),
    }))
    if (people.length === 1) {
      const who = first(people[0].name)
      return changers.length
        ? tr('keepAndEdit', { who, tasks, visibility, editable: changers[0].list, place, these })
        : tr('keepAndView', { who, tasks, visibility, place, these })
    }
    if (!changers.length) return tr('allKeepAndView', { visibility, place, these })
    const still = andList(
      changers.map((c) => tr('stillEditable', { who: first(c.name), projects: c.list })),
      (count) => tr('othersEdit', { count, place }),
    )
    const rest = people.filter((p) => !changers.some((c) => c.id === p.id))
    if (!rest.length) return tr('allKeepSomeEdit', { visibility, still })
    // "the others" would be ambiguous after "2 others can still change"
    const remaining =
      rest.length === 1
        ? first(rest[0].name)
        : changers.length > 3
          ? tr('morePeople', { count: rest.length })
          : tr('theOthers')
    return tr('allKeepSomeView', { visibility, still, rest: remaining, place })
  },

  /** Removes `change` at once and leaves the tasks it takes out of sight
      with their holders, then, once the server accepts it, says who can no
      longer see how many tasks. `answer`, the server's preview, names the
      people and counts every such task, also those in projects the caller
      cannot see. For a caller who cannot carry out both choices of the
      removal window (design-spec row 330), and for an organization admin
      while the organization is read-only (`leave_only`). Resolves whether
      the server accepted it. */
  removeLeavingTasks: async (
    change: AccessRemoval,
    answer: RemovalAnswer,
    shown?: RemovalAnswer,
    target: RemovalTarget = { to: null },
  ): Promise<boolean> => {
    const removed = await PLANNER.removeAccess(change, { ...target, leave: true }, shown)
    if (removed && answer.tasks > 0) {
      const who = andList(answer.people.map((p) => p.name || tr('someone')))
      toast(
        answer.tasks === 1
          ? tr('lostOneTask', { who })
          : tr('lostTasks', { who, count: answer.tasks }),
        'info',
      )
    }
    return removed
  },

  /** Starts removing `change` from a Settings page. It asks the server's
      preview (P.previewRemoval) and answers it when the removal window
      should ask: someone loses sight of open tasks and the caller may keep
      them as Viewers where that is offered, or may reassign the tasks where
      it is not (settlesRemoval). Otherwise it answers null, having done
      what the preview calls for:
      - a failed or unreadable preview, or one from an older backend: says
        so (REMOVAL_UNCHECKED) and removes nothing;
      - nothing left to remove (`unavailable`, or `pending` false): says the
        access is already gone and changes nothing;
      - `refused` or `too_large`: explains why and removes nothing;
      - no task taken out of sight: the plain removal;
      - a caller the window cannot offer a choice, or an organization admin
        while the organization is read-only (`leave_only`): the removal at
        once, leaving the tasks, with a notice once the server accepts it
        (P.removeLeavingTasks).
      `still` says whether the page that pressed is still shown; when it
      answers false once the preview arrives, nothing happens at all. A
      paused save refuses before anything is read, since the read would
      wait for the connection. `removed` runs once the access is gone: the
      server accepted the removal this press made, or the preview says it
      was gone already. */
  startRemoval: async (
    change: AccessRemoval,
    still: () => boolean,
    removed: () => void = () => {},
  ): Promise<RemovalAnswer | null> => {
    if (refusePausedEdit()) return null
    const answer = await PLANNER.previewRemoval(change)
    if (!still()) return null
    if (answer === null) {
      toast(REMOVAL_UNCHECKED())
      return null
    }
    if (answer.state === 'unavailable' || (answer.state === 'ok' && !answer.pending)) {
      toast(tr('nothingChanged', { reason: PLANNER.removalGoneText(change) }), 'info')
      removed()
      return null
    }
    if (answer.state !== 'ok') {
      toast(readOnlyRefusal(answer) ?? asSentence(answer.message))
      return null
    }
    if (answer.tasks === 0) {
      void PLANNER.removeAccess(change, { to: null }).then((ok) => {
        if (ok) removed()
      })
      return null
    }
    if (answer.leave_only || !settlesRemoval(answer)) {
      void PLANNER.removeLeavingTasks(change, answer).then((ok) => {
        if (ok) removed()
      })
      return null
    }
    return answer
  },

  /** Applies a removal with the choice made in the removal window, for
      `shown`, the preview the person read there: keep its people as Viewers
      ('keep_as_viewer', when it names anyone), or hand every lost task to
      `to` (null clears them) when it counts any task, else leave them.
      With `leave`, check the chosen person but leave the tasks in place.
      Without `shown` it sends 'leave' and paints the removal alone, as the
      staging check's cleanup and the write recipes call it. A person's or a
      team's grant, a member leaving a team, or a deleted team goes in one
      server write that works out at commit which tasks leave sight and
      settles them (projects.removeAccess, teams.removeMember,
      teams.deleteDeep), so a refusal changes nothing. Resolves whether the
      server accepted the removal. */
  removeAccess: async (
    change: AccessRemoval,
    choice: RemovalChoice,
    shown?: RemovalAnswer,
  ): Promise<boolean> => {
    if (refusePausedEdit()) return false
    const teamName = removalTeamName(change)
    const name = removalPersonName(change, '')
    const stays = () => {
      const team = teamNoun(teamName)
      const person = name || tr('thisPerson')
      switch (change.kind) {
        case 'userGrant':
          return tr('personKeepsAccess', { person })
        case 'teamGrant':
          return tr('teamKeepsAccess', { team })
        case 'teamMember':
          return tr('personStays', { person, team })
        case 'deleteTeam':
          return tr('teamStays', { team })
      }
    }
    // the server refuses to delete the last team: Settings › Teams turns
    // Delete off from the server's count, and the preview refuses the last
    // team over the whole organization (assertNotLastTeam)
    const removed = await removeAtOnce(change, removalSettlement(change, choice, shown), stays)
    if (removed && change.kind === 'deleteTeam' && teamName)
      toast(tr('teamDeleted', { name: teamName }), 'success')
    return removed
  },
  /* URL support (0081). An org-prefixed link names the organization by slug;
     these two turn that segment into the handle/project the app threads. */
  orgBySlug: (slug: string) =>
    PLANNER.orgs.find((o) => o.slug === String(slug || '').toLowerCase()) || null,

  createOrg: async (name: string, acceptGuest = false): Promise<boolean> => {
    try {
      await sendAwaited(
        api.identity.createOrganization,
        { name: name.trim(), ...(acceptGuest ? { accept_guest: true } : {}) },
        'none',
      )
    } catch (e) {
      const msg = refusalMessage(errData(e))
      toast(msg ? msg.charAt(0).toUpperCase() + msg.slice(1) : tr('createOrganizationFailed'))
      return false
    }
    try {
      await initStore()
    } catch (e) {
      // The organization exists, so a second create would be refused. The
      // workspace on screen shows as out of date with edits paused, and a
      // read that stopped its subscriptions starts them again, as Try
      // again does, so its first delivery ends the trouble.
      console.error('[qivo] workspace load failed:', e)
      snapshotFailed(e)
      if (!parts) {
        const epoch = storeEpoch
        parts = startParts(() => epoch === storeEpoch && !demoDisposed)
      }
      toast(tr('organizationLoad'))
    }
    emit()
    return true
  },
  /* Invite someone to ONE project by email (0082). Awaited: the server
     decides known-vs-new guest, and a refusal is toasted with its own
     sentence (capitalized, like createOrg's). The new grant/seat arrives
     with the snapshot delivery — no refetch. Null on a refusal; otherwise
     `emailed` is the new seat that an invitation email goes to, or null when
     the server found a seat for the address and mailed nothing. `shown`
     is a page's lookup of the address on the server
     (P.projectInviteTarget): the project's organization, the person at
     that address and their grant, with null for no person or grant. Without it,
     as the write recipes call it, nothing is expected. */
  inviteToProject: async (
    metaId: string,
    email: string,
    level = 'user',
    shown?: ProjectShown & {
      level: GrantLevel | null
      person: Pick<PersonRow, 'id' | 'invitation_revision'> | null
    },
    signInMethod?: SignInMethod,
  ): Promise<{ emailed: string | null } | null> => {
    const org = shown?.orgId ?? orgOfProject(metaId)
    if (!org) return null
    const expected = shown && {
      expected: { level: shown.level },
      expected_target: shown.person && {
        profile_id: shown.person.id,
        invitation_revision: shown.person.invitation_revision ?? null,
      },
    }
    let invited: { id: string; emailed: boolean }
    try {
      invited = await sendAwaited(
        api.projects.inviteGuest,
        {
          org_id: org,
          project_id: metaId,
          email: email.trim(),
          level,
          ...(signInMethod ? { sign_in_method: signInMethod } : {}),
          ...expected,
        },
        'none',
      )
    } catch (e) {
      if (errData(e).reason === FIELD_CHANGED) {
        noticeFieldChanged(e)
        return null
      }
      const msg = refusalMessage(errData(e))
      toast(msg ? msg.charAt(0).toUpperCase() + msg.slice(1) : tr('inviteFailed'))
      return null
    }
    return { emailed: invited.emailed ? invited.id : null }
  },
  /* Who may create a top-level project follows the home org's setting, by
     the rule projects.create enforces (convex/lib/projectCreators.ts). It
     gates every New project button; sub-projects need lead access on the
     parent instead. */
  canCreateProject: () => {
    const actor = actorIn(HOME_ORG)
    if (!actor?.active) return false
    return canCreateProjects(
      { org_role: actor.orgRole, can_create_projects: actor.canCreateProjects },
      homeRow()?.project_creators,
    )
  },
  /** How long ago epoch milliseconds `ts` was, as the task window tells a
      comment's or a change's age: just now, then rounded minutes, hours
      or days. */
  fmtAgo: (ts: number) => {
    const m = Math.round((Date.now() - ts) / 60000)
    if (m < 1) return tr('now')
    if (m < 60) return tr('minutesAgo', { count: m })
    const h = Math.round(m / 60)
    if (h < 24) return tr('hoursAgo', { count: h })
    return tr('daysAgo', { count: Math.round(h / 24) })
  },
  /** The lead of project `id`, its own or else its parent's, from the
      project cache, or null where it has none or the cache knows only a
      navigation row's seed of the project or its parent (ProjectFacts
      `partial`), which knows no lead, so no view shows an inherited lead
      that may be wrong. */
  leadOf: (id: string) => {
    const p = PLANNER.project(id)
    if (!p || p.partial) return null
    if (p.lead) return p.lead
    const parent = p.parent ? PLANNER.project(p.parent) : undefined
    if (parent?.partial) return null
    return parent?.lead ?? null
  },
  statusOf: (id: string) => STATUSES.find((s) => s.id === id),
  /* stale — no activity (updated_at) for the organization's standard
     threshold. Purely
     a display/filter notion (0044): nothing is stored on the issue, and done
     issues never count, since finished work isn't stale, it's finished. A
     group's own row is not touched when its subtasks change, so it counts the
     newest activity among itself and its visible subtasks. */
  /* "owned by me" (the assignee, or the reviewer while the task waits In
     Review; #314) — the ONE membership rule, shared by the My tasks filter,
     the "My view" scope (deviation #49) and the router. It spans every
     organization I hold a profile in (0081): one human, several profile uuids. */
  isMine: (it: IssueVM): boolean => !!it.owner && myProfileSet.has(it.owner),
  /* Stale: no change in 120 days, by the task's own stamp. A view's
     answer judges a group's Stale over its subtasks itself. */
  isStale: (it: IssueVM): boolean => {
    if (PLANNER.isDone(it) || !it.updatedAt) return false
    const days = 120
    return Date.now() - it.updatedAt > days * 86400000
  },
  /* The toolbar filter row as ONE predicate for every view that renders it.
     Board and Roadmap each kept a private copy before #24 and they drifted
     (the Board searched descriptions, the Roadmap didn't) — new filters go
     here, not in the views. The text filter is the server's: the Board's
     and the Roadmap's reads match every word over the task's whole text
     (convex/lib/search.ts taskSearchText), label and assignee names
     included, which the store cannot read, so the views pass no `search`
     and narrow the cards on screen by the fields they show while the
     answer for a new text is on its way (views/board/useBoardView.ts
     shownText). A `search` given here is not judged. */
  passesFilters: (it: IssueVM, filters: IssueFilters): boolean => {
    // 'mine' spans every organization I hold a profile in (0081)
    if (filters.mine && !PLANNER.isMine(it)) return false
    if (filters.assignees.length && !filters.assignees.includes(it.owner)) return false
    if (filters.priority && it.priority !== filters.priority) return false
    if (filters.stale && !PLANNER.isStale(it)) return false
    // Focus — hide the not-yet-started and the finished; a per-user persisted
    // mode (user_prefs), not an ephemeral filter: Clear leaves it alone
    if (filters.focus && !PLANNER.isGroup(it) && (it.status === 'backlog' || it.status === 'done'))
      return false
    return true
  },
  /* projected delay (0064) — computed, never stored. delayOf answers for any
     issue; whether the UI paints it is the project's trackDelay toggle,
     folded into delayColor: null means "nothing to paint — the surface stays
     as it is", which now covers three cases that all look alike, not tracked,
     done/no-signal, and on track. A token string otherwise, and only for the
     two states that carry pressure: yellow behind, red late. Every card's
     and bar's delay is a view's verdict, judged from the owner-load cache
     (store/viewDelay.ts), and a verdict that cannot be read is no delay
     here (P.delayUnknown says so). A model no view shaped has none. */
  delayOf: (x: IssueVM | string): DelayInfo | null => {
    const it = typeof x === 'string' ? PLANNER.anyTask(x) : x
    if (!it || !viewRows.factsOf(it)) return null
    const verdict = viewDelays.get(it.uuid)
    return verdict && verdict !== DELAY_UNKNOWN ? verdict : null
  },
  /** The task window's delay verdict for `it`, a task the window shows from
      its own read, the person's new task from its creating answer among
      them. It reads the owner's load from the owner-load cache
      (store/ownerLoadCache.ts), which the store asks for while a window
      shows the task's details (syncWindowLoad), by the Board's rules
      (store/viewDelay.ts judgeDelay), so a window over a Board card shows
      the card's verdict. Null while that load's first answer is on its
      way, DELAY_UNKNOWN where it came back unavailable or failed, or where
      a group's subtasks are not all there. The window's own registration
      is never capped, since a guest's cap counts the calls of one view. A
      task shown from its answer takes its group facts from P.taskDetail,
      or a group's Done and span from the row of a view that still reads
      it where the answer cannot give its dates (windowSpanRow). The
      subtasks an incomplete answer leaves out stay unknown, which no load
      changes. */
  windowDelay: (it: IssueVM): DelayInfo | typeof DELAY_UNKNOWN | null => {
    const { issue, facts } = windowDelayIssue(it)
    return judgeDelay(issue, it.org, viewDelayCtx, facts)
  },
  /** Whether the task's project tracks delays, from the project cache's
      row; false while the cache knows only a navigation row's seed of it
      (ProjectFacts `partial`), so no view paints a delay the project may
      not track. */
  tracksDelay: (x: IssueVM | string): boolean => {
    const it = typeof x === 'string' ? PLANNER.anyTask(x) : x
    const p = it && PLANNER.project(it.project)
    return !!p && !p.partial && p.trackDelay !== false
  },
  /* The remaining time a task in this project gets on entering Review: the
     project's own value, else its parent's, else DEFAULT_REVIEW_HOURS, as
     the project cache's current answer gives it, null while it has none. */
  reviewHoursFor: (projectId: string): number | null => reviewHoursForProject(projectId),
  delayColor: (x: IssueVM | string): string | null => {
    const it = typeof x === 'string' ? PLANNER.anyTask(x) : x
    if (!it || !PLANNER.tracksDelay(it) || !viewRows.factsOf(it)) return null
    const d = PLANNER.delayOf(it)
    return d ? DELAY_COLORS[d.status] : DELAY_NEUTRAL
  },
  subscribe: updates.subscribe,
  updates: updates.channels,

  /** Calls `listener` with every task handle that moved, as a map from the
      old handle to the new, once per repaint (moveHandles). A caller that
      keeps a handle, such as the open task window, applies the whole map
      at once. Answers a function that stops it. */
  watchHandles: (listener: (moved: ReadonlyMap<string, string>) => void) => {
    handleWatchers.add(listener)
    return () => {
      handleWatchers.delete(listener)
    }
  },
  /** The handle task `uuid` shows by now, the window's while it shows the
      task from its own answer, or null. With `org`, of that organization's
      task only, as two organizations can hold one task id. The description
      editor follows its uploads by it, because a new task's handle can
      move to another task meanwhile. */
  shownHandleOf: (uuid: string, org?: string): string | null => {
    const detail = PLANNER.detail
    const ours = detail?.task === uuid && (!org || detail.org === org)
    return ours && detail.answered === 'ok' ? (detail.view?.id ?? null) : null
  },
  /** The task handle or uuid `id` names as the window shows it: the
      window's view from its own answer (P.taskDetail), the person's own
      new task on its way among them before a window watches it, or
      undefined. A window's editors are built for the task this names
      (components/descEditor.tsx), so naming the new task from the window's
      first render builds them once. */
  taskShown: (id: string): IssueVM | undefined => {
    const detail = PLANNER.detail
    const view = detail?.answered === 'ok' ? detail.view : null
    const names = (it: IssueVM) => it.id === id || it.uuid === id
    if (view && names(view)) return view
    for (const uuid of pendingCreates.keys()) {
      const creating = PLANNER.taskDetail(uuid)?.view
      if (creating && detail?.task !== uuid && names(creating)) return creating
    }
    return undefined
  },
  /** The watched task as a window names it, when handle `id` is the one it
      opens by now (P.handleNow): its uuid, organization, key, title and
      project, from the window's own read. Null for any other handle. A
      second window on the same task, as the Inbox pane's pop-out, names it
      so. */
  watchedTask: (
    id: string,
  ): { uuid: string; org: string; key: string; title: string; project: string } | null => {
    const t = watchedComments
    const detail = PLANNER.detail
    if (!t || detail?.task !== t || detail.num == null) return null
    if (PLANNER.handleNow(t, detail.org, detail.num) !== id) return null
    return {
      uuid: t,
      org: detail.org,
      key: `${ISSUE_PREFIX}-${detail.num}`,
      title: detail.view?.title ?? '',
      project: detail.view?.project ?? '',
    }
  },
  /** Whether the window can save a change to task `id` from its own answer
      now (answerTaskOf): the window shows it from a current answer of its
      own read. */
  editsFromAnswer: (id: string): boolean => answerTaskOf(id) !== null,
  /** Whether a save to task `id` waits because the window shows the task
      from its own answer, which is not current now: its read failed or
      runs again (P.editsFromAnswer is false), so Qivo cannot tell whether
      someone changed the task meanwhile. Only the watched task waits so.
      P.taskShown also names the person's new task while no window
      watches it, as before its window watches it or once that window
      closed, and a save then is one whose window is gone (refuseUpload). */
  answerSaveWaits: (id: string): boolean => {
    const shown = PLANNER.taskShown(id)
    return (
      !!shown &&
      watchedComments === shown.uuid &&
      watchedOrgOf() === shown.org &&
      answerTaskOf(id) === null
    )
  },
  /** Refuses a save to task `id` while it waits (P.answerSaveWaits), with
      a toast that says why, so the editor keeps its draft, as
      refusePausedEdit does. Answers whether it refused. */
  refuseStaleEdit: (id: string): boolean => {
    if (!PLANNER.answerSaveWaits(id)) return false
    toast(STALE_SAVE_TEXT(), 'error')
    return true
  },
  /** What Move and Archive or delete take along with task `it` (TaskFamily):
      the whole list of subtasks the watched task's own answer holds,
      neither failed nor running again. Null while it does not know them or
      the list is not whole, so both windows say they cannot read every
      subtask. Null
      too while the window shows the person's new task from its creating
      answer (P.taskDetail saving), whose lists the server has not read. */
  familyOf: (it: IssueVM): TaskFamily | null => {
    // the watched task's answer, of its own organization's task; a
    // creating answer's lists are a new task's, which the server has not
    // stored yet, so Move and Archive or delete wait for its own read
    const watched = watchedComments === it.uuid && watchedOrgOf() === it.org
    const answer =
      watched && sectionFailure.task === 'none' && !creatingShown() ? paintedAnswer() : null
    return answer ? answerFamilyOf(it, answer) : null
  },
  /** The tasks, by uuid, whose text a view's row does not send, their
      description or their labels, that a live write from the window's own
      answer changes, until the views' answers hold it (unsentText). The
      Board counts such a card unsure under a text filter. A label toggle
      leaves this list once the server accepts it, since no view's row
      changes with it. */
  ownUnsentEdits: (): ReadonlySet<string> => {
    const out = new Set<string>()
    for (const layer of layers.ordered()) {
      const uuid = layer.view.view && unsentText.get(layer.view.view)
      if (uuid) out.add(uuid)
    }
    return out
  },
  /** The tasks, by uuid, that a live layer of the person's own writes
      changed in the views' rows: created, removed, edited or given other
      labels, and the parents such a task left or joined
      (store/viewRows.ts paintedTasks). Where a view's own answer and the
      rows on screen disagree about such a task, the rows on screen
      decide. */
  ownPaintedTasks: (): ReadonlySet<string> => new Set(viewRows.paintedTasks()),
  /** Registers view `slot`'s read of the Board's answer (tasks.board) for
      the arguments `key`, JSON in boardArgs.ts's fixed order, or none with
      null, as the view's effect runs. The view passes null while its page
      or the tab is hidden: the read stops and keeps its rows, which show
      again, as refreshing, when it asks for the same arguments. Other
      arguments, or a new `attempt` (Try again), drop what it held.
      Arguments that only narrow the held answer's text filter (`narrows`,
      views/board/useBoardView.ts narrowsText) keep that answer and its
      rows until the answer for `key` arrives, so the Board narrows its
      cards on screen meanwhile. `owner` names the mounted view: a leaving
      page stays mounted, hidden, until the next one painted
      (components/KeptView.tsx), so the one that asks last owns the read,
      and another's null asks nothing. `delays` says whether the view shows
      its cards' delays, which then read owners' loads
      (store/ownerLoadCache.ts). */
  watchBoard: (
    slot: ViewSlot,
    key: string | null,
    attempt = 0,
    owner = 0,
    delays = true,
    narrows = false,
  ) => watchView(slot, BOARD_QUERY, key, attempt, owner, delays, narrows),
  /** What view `slot`'s read of the Board's answer holds: the arguments'
      key its result answers (null for none), its value or error, whether
      it is the live subscription's on the current connection, and whether
      the read held a value before, so a wait is a refresh. */
  boardRead: (slot: ViewSlot) => {
    const { value, fitted: _fitted, ...read } = viewRead(slot)
    return { ...read, ...(value === undefined ? {} : { value: value as BoardAnswer }) }
  },
  /** Forgets view `slot`'s read and rows: its page left. */
  releaseView,
  /** Registers the Roadmap's read of tasks.roadmap for the arguments `key`,
      JSON in views/roadmap/roadmapArgs.ts's fixed order, or none with null
      while its page or the tab is hidden, by P.watchBoard's rules for
      `attempt` and `owner`. When `keep` is set (roadmapArgs.ts keepsRoadmap),
      the Roadmap shows the held answer and its rows as refreshing until
      the answer for `key` replaces them. Other changes drop them. Its
      rows' owners register with the owner-load cache for their bars'
      delays, with Team utilization's people (P.watchRoadmapTeam). */
  watchRoadmap: (key: string | null, attempt = 0, owner = 0, keep = false) =>
    watchView(ROADMAP_SLOT, ROADMAP_QUERY, key, attempt, owner, true, keep),
  /** What the Roadmap's read holds (P.boardRead's fields). */
  roadmapRead: () => {
    const { value, ...read } = viewRead(ROADMAP_SLOT)
    return { ...read, ...(value === undefined ? {} : { value: value as RoadmapAnswer }) }
  },
  /** Registers the Roadmap's read of tasks.roadmapDependencies for the
      arguments `key`, its scope alone, or none with null, by
      P.watchRoadmap's rules. A pan, a filter or a keystroke never changes
      it. */
  watchRoadmapDependencies: (key: string | null, attempt = 0, owner = 0) =>
    watchView(ROADMAP_DEPS_SLOT, DEPENDENCIES_QUERY, key, attempt, owner, false),
  /** What the Roadmap's dependency read holds (P.boardRead's fields). */
  roadmapDependenciesRead: () => {
    const { value, ...read } = viewRead(ROADMAP_DEPS_SLOT)
    return { ...read, ...(value === undefined ? {} : { value: value as DependencyAnswer }) }
  },
  /** Registers Team utilization's people, `owners`, each with how many of
      the Roadmap's shown rows they own, with the owner-load cache under the
      Roadmap's own slot, beside its bars' owners, so a guest's or Viewer's
      calls for both stay under one GUEST_CALLS cap, the owners with the
      most rows first. They read while the Roadmap's read asks, and keep
      their last answers while it is stopped. */
  watchRoadmapTeam: (owners: readonly OwnerNeed[]) => {
    const was = slotExtraOwners.get(ROADMAP_SLOT) ?? []
    if (
      was.length === owners.length &&
      was.every((need, i) => {
        const next = owners[i]
        return need.org === next?.org && need.owner === next.owner && need.cards === next.cards
      })
    )
      return
    if (owners.length) slotExtraOwners.set(ROADMAP_SLOT, [...owners])
    else slotExtraOwners.delete(ROADMAP_SLOT)
    registerViewOwners(ROADMAP_SLOT, (viewReads.get(ROADMAP_SLOT)?.want ?? null) !== null)
  },
  /** Registers the planning panel's owner, owner `owner` of organization
      `org`, with the owner-load cache under the panel's own view key, one
      owner a call that never meets a guest's cap, as the task window's, or
      releases it with null. It reads while `live`, which the Roadmap sets
      while its page shows. */
  watchPlanLoad: (need: { org: string; owner: string } | null, live = true) => {
    if (need) ownerLoads.register(PLAN_LOADS, [{ ...need, cards: 1 }], live)
    else ownerLoads.release(PLAN_LOADS)
  },
  /** Owner `owner` of organization `org`'s load as the owner-load cache
      knows it now (store/ownerLoadCache.ts OwnerLoad). */
  ownerLoad: (org: string, owner: string): OwnerLoad => ownerLoads.loadOf(org, owner),
  /** Owner `owner` of organization `org`'s work as Team utilization and the
      planning panel spread it (store/viewDelay.ts ownerItemsOf): the
      cache's spans and paused tasks reconciled by task with the rows this
      person holds, pending edits counted once. Null while the load is not
      `ok`, so the caller shows it as unknown, never as free time. */
  ownerItems: (org: string, owner: string): OwnerItem[] | null => {
    const load = ownerLoads.loadOf(org, owner)
    return load.state === 'ok' ? ownerItemsOf(org, owner, load, ownerItemsCtx) : null
  },
  /** Forgets the Roadmap's reads, their rows, its milestone reads and the
      phone agenda's (AGENDA_MILESTONE_SLOTS) and their answers, and the
      owners Team utilization and the planning panel registered: its page
      left. A kept page's reads only stop while it hides, so their answers
      show again on its return; App calls this once the page is no longer
      kept. */
  releaseRoadmap: () => {
    slotExtraOwners.delete(ROADMAP_SLOT)
    releaseView(ROADMAP_SLOT)
    releaseView(ROADMAP_DEPS_SLOT)
    ownerLoads.release(PLAN_LOADS)
    for (const slot of [
      ...ROADMAP_MILESTONE_SLOTS,
      ...AGENDA_MILESTONE_SLOTS.upcoming,
      ...AGENDA_MILESTONE_SLOTS.past,
    ])
      PLANNER.releaseMilestones(slot)
  },
  /** Registers the Overview's reads for `key` (store/overviewLists.ts
      overviewKey: its scope and its clock), or none with null while its
      page or the tab is hidden, which stops them and keeps what they held,
      read again with the same arguments when the page asks for them again.
      `owner` names the mounted page, as P.watchBoard's does, and a new
      `attempt` (the page's Try again) asks the summary afresh. A key
      whose day is not the local day now asks for nothing: a kept page shown
      again after midnight renders once with the day it held, and where the
      store has not reached the new day yet, as before its day watch ran
      after sleep (lib/localDay.ts), it moves to it, so the page renders
      again on the new day. */
  watchOverview: (key: string | null, owner = 0, attempt = 0, page: OverviewPage = 'status') => {
    const base = key === null ? null : baseOfKey(key)
    const now = new Date()
    const today = isoFromDate(now)
    const stale = base !== null && base.clock.day !== today
    overviewStep(() => overview.watch(stale ? null : base, owner, attempt, page))
    if (stale && PLANNER.loaded && PLANNER.TODAY_ISO !== today) {
      rebuild(now)
      emit()
    }
  },
  /** Registers the kind of the Needs attention list a project or
      sub-project's Overview shows, `ask`, or none with null, for the page
      `owner` names. A new kind starts again at the first rows. It reads only while the
      Overview's reads ask. */
  watchOverviewNeeds: (ask: NeedsAsk | null, owner = 0) =>
    overviewStep(() => overview.watchNeeds(ask, owner)),
  /** Registers My view's Your work, or none with false, for the page
      `owner` names, as P.watchOverviewNeeds registers Needs attention. */
  watchOverviewWork: (on: boolean, owner = 0) => overviewStep(() => overview.watchWork(on, owner)),
  /** Registers with the owner-load cache, under the Overview's own view
      key, the people its Load this week shows, `owners`, each with how
      many of the listed tasks are theirs, which orders a guest's or
      Viewer's capped calls, and whether it reads now (`live`, while the
      panel and the tab show). Not live, the cache keeps their last
      answers without reading them, for the panel's return. A new list
      replaces the one before, and a call it keeps stays open.
      P.stopOverviewPeople stops the reads and P.releaseOverview releases
      them. */
  watchOverviewPeople: (owners: readonly OwnerNeed[], live: boolean) => {
    if (owners.length === 0) ownerLoads.release(OVERVIEW_PEOPLE)
    else ownerLoads.register(OVERVIEW_PEOPLE, owners, live)
  },
  /** Stops the load reads of the people P.watchOverviewPeople registered,
      keeping them and their last answers for the panel's return: the
      panel left. */
  stopOverviewPeople: () => ownerLoads.setLive(OVERVIEW_PEOPLE, false),
  /** What the Overview's reads hold (store/overviewLists.ts OverviewView)
      for the Overview asked now. */
  overviewRead: (): OverviewView => overview.view(),
  /** Load more on the health table, the Needs attention list or a group
      of Your work. */
  overviewMore: (read: 'health' | 'needs' | WorkGroup) =>
    overviewStep(() =>
      read === 'health'
        ? overview.moreHealth()
        : read === 'needs'
          ? overview.moreNeeds()
          : overview.moreWork(read),
    ),
  /** Asks the health table, the Needs attention list or Your work afresh
      (its Try again), or after a Load more that failed, that Load more
      again (its Retry). */
  overviewRetry: (read: 'health' | 'needs' | 'work') =>
    overviewStep(() =>
      read === 'health'
        ? overview.retryHealth()
        : read === 'needs'
          ? overview.retryNeeds()
          : overview.retryWork(),
    ),
  /** Runs `write` once, as the Overview's page goes for good
      (P.leaveOverviewPage, P.releaseOverview), while the Overview's rows
      are still there: a write the page holds back until another answers,
      which the store sends only for a task its rows hold. Answers a
      function that drops it. */
  beforeOverviewRelease: (write: () => void) => {
    beforeOverviewRelease.add(write)
    return () => {
      beforeOverviewRelease.delete(write)
    }
  },
  /** Runs what waits for the Overview's page to go
      (P.beforeOverviewRelease): a page of the Overview left for good while
      the Overview stays kept, as where a new scope mounts it anew. Its
      reads and rows stay for the page that takes its place. */
  leaveOverviewPage: runBeforeOverviewRelease,
  /** Forgets the Overview's reads and rows, its milestone reads
      (OVERVIEW_MILESTONE_SLOTS) among them: its page left. A kept page's
      reads only stop while it hides; App calls this once the page is no
      longer kept. */
  releaseOverview: () => {
    runBeforeOverviewRelease()
    overviewStep(() => overview.release())
    ownerLoads.release(OVERVIEW_PEOPLE)
    for (const slot of [...OVERVIEW_MILESTONE_SLOTS.upcoming, ...OVERVIEW_MILESTONE_SLOTS.past])
      PLANNER.releaseMilestones(slot)
  },
  /** Registers milestone read `slot` (the milestone reads' header above):
      `ask`, one milestone by id, a section batch or a range of days of
      the milestones of top-level projects (convex/milestones.ts get,
      section and between), or none with null, as the view's effect runs.
      The view passes null while its page or the tab is hidden: the read
      stops and keeps its answer, which shows again, as refreshing, when it
      asks for the same arguments. Other arguments drop what it held, and a
      new `attempt` (Retry) asks afresh and keeps the answer it held until
      the new one arrives, so an editor over it keeps its draft. `owner`
      names the mounted view, as P.watchBoard's does. An ask of more
      top-level projects than MILESTONE_READS.projects reads nothing and
      answers `too_many` (LIMITS.milestoneProjects). */
  watchMilestones: (slot: ViewSlot, ask: MilestoneAsk | null, owner = 0, attempt = 0) => {
    together(() => {
      const read = viewReads.get(slot)
      if (ask === null) {
        if (!read) return
        const was = read.live !== null
        watchView(slot, read.query, null, attempt, owner)
        // the view shows its kept answer as refreshing from now on
        if (was && read.live === null) {
          viewReadsChanged = true
          owe('view')
        }
        return
      }
      if (milestoneAskTooMany(ask)) {
        if (read && read.owner !== owner && read.want !== null) return
        if (milestonesTooMany.has(slot)) return
        milestonesTooMany.add(slot)
        if (read) releaseView(slot)
        else if (milestoneRows.holds(slot)) releaseMilestoneRows(slot)
        viewReadsChanged = true
        owe('view')
        return
      }
      if (milestonesTooMany.delete(slot)) {
        viewReadsChanged = true
        owe('view')
      }
      const key = milestoneKey(ask)
      // an answer kept through a Retry is for the arguments it was asked with
      const kept = milestoneRows.keyOf(slot)
      if (kept !== null && kept !== key) {
        releaseMilestoneRows(slot)
        viewReadsChanged = true
        owe('view')
      }
      watchView(slot, MILESTONE_QUERIES[ask.kind], key, attempt, owner, false)
    })
  },
  /** What milestone read `slot` holds now (MilestoneRead), painted with the
      person's own milestone writes. A failure or refusal after an answer
      keeps that answer beside it. `ask` names the arguments the view shows
      now, which its effect registers after the render: an answer or a
      failure for other arguments says nothing of them, so the read is
      loading until theirs arrives, and an ask of more top-level projects
      than one read names is too_many at once. */
  milestoneRead: (slot: ViewSlot, ask?: MilestoneAsk): MilestoneRead => {
    if (ask ? milestoneAskTooMany(ask) : milestonesTooMany.has(slot)) return { state: 'too_many' }
    const want = ask ? milestoneKey(ask) : null
    const held = viewRead(slot)
    const kept = want === null || milestoneRows.keyOf(slot) === want ? milestoneAnswer(slot) : null
    if (held.error !== undefined && (want === null || held.key === want)) {
      const d = errData(held.error)
      if (d.reason === MILESTONE_TOO_MANY) return { state: 'too_many' }
      if (d.reason !== undefined && MILESTONE_REFUSALS.has(d.reason))
        return {
          state: 'refused',
          reason: d.reason,
          sentence: asSentence(d.message ?? ''),
          kept,
        }
      return { state: 'failed', kept }
    }
    if (!kept) return { state: 'loading' }
    return {
      state: 'ok',
      current: held.current && held.key === milestoneRows.keyOf(slot),
      answer: kept,
    }
  },
  /** Forgets milestone read `slot` and its answer: its view left. Another
      mounted view's read is left alone when `owner` names this one. */
  releaseMilestones: (slot: ViewSlot, owner?: number) => {
    const read = viewReads.get(slot)
    if (owner !== undefined && read && read.owner !== owner) return
    together(() => {
      if (milestonesTooMany.delete(slot)) viewReadsChanged = true
      if (read) releaseView(slot)
      else if (milestoneRows.holds(slot)) {
        releaseMilestoneRows(slot)
        viewReadsChanged = true
        owe('view')
      }
    })
  },
  /** Registers Team sync's read of its agenda (convex/teamSync.ts agenda)
      for the arguments `key` (lib/teamSync.ts syncAgendaKey), or none with
      null while its page or the tab is hidden, which stops it and keeps
      what it held, read again with the same arguments when the page asks
      for them again. `owner` names the mounted page and a new `attempt`
      (Try again) asks afresh, as P.watchBoard's, but keeps the meeting it
      last fitted, not current, until the attempt's answer arrives
      (watchView), so a stale meeting's cards keep their unsent text; with
      no meeting kept it drops what it held. The same meeting, its
      organization and scope, on another day or week grid keeps the meeting
      it held, never as current, until the new day's answer arrives
      (watchView `hold`), so a card's unsent text survives midnight. A key
      whose day is not the local day now asks for nothing and moves the
      store to the new day, as P.watchOverview's. The read registers no
      owner with the owner-load cache: the answer carries its verdicts and
      weeks. */
  watchSync: (key: string | null, owner = 0, attempt = 0) => {
    const now = new Date()
    const today = isoFromDate(now)
    const day = key === null ? null : JSON.parse(key).day
    const stale = day !== null && day !== today
    const held = viewReads.get(SYNC_SLOT)?.held?.key ?? null
    const meeting = key === null ? null : syncMeetingOf(key)
    const hold = meeting !== null && held !== null && syncMeetingOf(held) === meeting
    watchView(SYNC_SLOT, SYNC_QUERY, stale ? null : key, attempt, owner, false, hold)
    if (stale && PLANNER.loaded && PLANNER.TODAY_ISO !== today) {
      rebuild(now)
      emit()
    }
  },
  /** What Team sync's read holds: the arguments' key its result answers
      (null for none), its value or error, whether it is the live
      subscription's on the current connection, whether the read held a
      value before, and `fitted`, the last ok answer whose rows it holds,
      which the page shows under a refusal or a failure that kept them,
      with `until`, when it stopped being the current answer (ms), the
      earliest of the read stopping, as in a hidden tab or on a new day, a
      reconnect leaving it to arrive again and the refusal or failure
      arriving, null while it is current. */
  syncRead: () => {
    const { value, fitted, ...read } = viewRead(SYNC_SLOT)
    return {
      ...read,
      ...(value === undefined ? {} : { value: value as AgendaAnswer }),
      fitted: fitted as {
        key: string
        value: Extract<AgendaAnswer, { state: 'ok' }>
        until: number | null
      } | null,
    }
  },
  /** Forgets Team sync's read and rows, an organization Viewer's people's
      loads and the last comments' marks: its page left, or Done ended the
      sitting. */
  releaseSync: () => {
    releaseView(SYNC_SLOT)
    ownerLoads.release(SYNC_PEOPLE)
    PLANNER.watchTeamSync(null)
  },
  /** Task `uuid` of Team sync's answer as the page shows it, the agenda's
      model shaped from the answer's row (store/viewRows.ts model). */
  syncTask: (uuid: string): IssueVM | undefined => viewRows.model(SYNC_SLOT, uuid),
  /** How the person's own pending writes move each owner's hours in week
      `week` (the app's week index), over the tasks of the answer Team sync
      shows, `saved` by uuid as it sent them (its rows, asks and Done
      tasks): for each such task a live layer changed (P.ownPaintedTasks),
      the hours its row on screen adds for its owner less those its saved
      row adds (lib/teamSync.ts weekHoursOf), unrounded, by owner. So a
      pending Remaining, status, pause or owner edit moves the figure at
      once, an owner change moves the hours from one person to the other,
      and once the answer holds the write the two rows agree and add
      nothing, so nothing counts twice. */
  syncLoadChanges: (saved: ReadonlyMap<string, ViewRow>, week: number): Map<string, number> => {
    const out = new Map<string, number>()
    const add = (hit: { owner: string; hours: number } | null, sign: number) => {
      if (hit) out.set(hit.owner, (out.get(hit.owner) ?? 0) + sign * hit.hours)
    }
    const syncRows = viewRows.rowsOf(SYNC_SLOT)
    for (const uuid of PLANNER.ownPaintedTasks()) {
      const before = saved.get(uuid)
      if (!before) continue
      const after = syncRows?.get(uuid)
      // an owner counts as one of the row's organization unless the store
      // places them in another or the server says they are gone (ownerFacts)
      const factsOf = (row: { project_id: string; org_id: string }, group: boolean) => ({
        isGroup: group,
        projectLive: !!PLANNER.project(row.project_id),
        ownerInOrg: (id: string) => {
          const org = ownerFacts(id).org
          return org === undefined || org === row.org_id
        },
      })
      add(weekHoursOf(before, factsOf(before, before.has_subtasks), week), -1)
      if (after) add(weekHoursOf(after, factsOf(after, after.has_subtasks), week), 1)
    }
    return out
  },
  /** Registers with the owner-load cache, under Team sync's own view key,
      the people an organization Viewer's page shows (the person of a person
      step and of the steps beside it, or the expanded agents), and whether
      it reads now (`live`, while the page and the tab show). A Viewer gets
      one owner a call (store/ownerLoadCache.ts). None releases them. */
  watchSyncPeople: (owners: readonly string[], live: boolean) => {
    const org = PLANNER.homeOrg
    if (!org || owners.length === 0) return ownerLoads.release(SYNC_PEOPLE)
    ownerLoads.register(
      SYNC_PEOPLE,
      owners.map((owner) => ({ org, owner, cards: 1 })),
      live,
    )
  },
  /** Person `owner`'s hours in this week as an organization Viewer's Team
      sync shows them, from the projects the Viewer can see: their load from
      the owner-load cache with the rows on screen, pending edits included,
      in place of the cache's spans of the same tasks (store/viewDelay.ts
      viewLoadOf), rounded to tenths; `waiting` while it is on its way and
      `unknown` where it is unavailable, failed or past the cap. */
  syncPersonLoad: (
    owner: string,
  ): { state: 'ok'; hours: number } | { state: 'waiting' | 'unknown' } => {
    const org = PLANNER.homeOrg
    const load = ownerLoads.loadOf(org, owner)
    if (load.state === 'waiting') return { state: 'waiting' }
    if (load.state !== 'ok') return { state: 'unknown' }
    const spans = viewLoadOf(org, owner, load, viewDelayCtx)
    const week = TODAY_WEEK
    const hours = committedByWeek(spans, null, { from: week, to: week }).get(week) ?? 0
    return { state: 'ok', hours: roundTenths(hours) }
  },
  /** The verdicts of Team sync's tasks `uuids` for an organization Viewer,
      judged by the Board's rule (store/viewDelay.ts judgeDelay) against
      their owners' loads from the owner-load cache (P.watchSyncPeople):
      null while a load is on its way, as a Board card shows no mark then,
      and `unknown` where it is unavailable, failed or past the cap. The
      page asks only for rows whose agenda verdict is unknown and whose
      owner it registered. */
  syncViewerVerdicts: (uuids: readonly string[]): Map<string, SyncVerdict> => {
    const out = new Map<string, SyncVerdict>()
    viewDelayCtx.memo = new Map()
    viewDelayCtx.filed = undefined
    try {
      for (const uuid of uuids) {
        const it = PLANNER.syncTask(uuid)
        if (!it) continue
        const issue = delayIssueOfTask(
          it,
          { isGroup: false, isDone: it.status === 'done', partial: false },
          knownOrDefault(viewDelayCtx.capacity),
        )
        const verdict = judgeDelay(issue, it.org, viewDelayCtx)
        out.set(
          uuid,
          verdict === DELAY_UNKNOWN
            ? 'unknown'
            : verdict === null || verdict.status === 'ok'
              ? null
              : verdict.status,
        )
      }
    } finally {
      viewDelayCtx.memo = undefined
      viewDelayCtx.filed = undefined
    }
    return out
  },
  /** Task `uuid` as the rows on screen show it to view `slot`, for a task
      the person's own pending writes changed (P.ownPaintedTasks): the
      model of the answer's row as painted (store/viewRows.ts). */
  ownOnScreen: (slot: ViewSlot, uuid: string): IssueVM | undefined => viewRows.model(slot, uuid),
  /** The view model of task `uuid` that view `slot`'s answer brings
      (store/viewRows.ts). */
  viewTask: (slot: ViewSlot, uuid: string): IssueVM | undefined => viewRows.model(slot, uuid),
  /** The task handle `id` names among the models the open views' answers
      bring. */
  anyTask: (id: string): IssueVM | undefined => viewRows.byHandle(id),
  /** The tasks a Board looks its cards' parents up in, the views' models
      by handle. The same object while they do not change, and one empty
      object while no view holds a task, so a Board's cell groups stay
      (lib/boardGroups.ts createCellGrouper). */
  boardTasksById: (): Record<string, IssueVM> => {
    const models = viewRows.handles()
    if (models.size === 0) return NO_BOARD_TASKS
    boardLookup ??= Object.fromEntries(models)
    return boardLookup
  },
  /** Whether task `x`'s delay is unknown, in a project that shows delays:
      a view's task whose verdict needs its owner's load, which came back
      unavailable, failed or past the cap (ownerLoadCache.ts), or their
      capacity, which could not be read. */
  delayUnknown: (x: IssueVM | string): boolean => {
    const it = typeof x === 'string' ? PLANNER.anyTask(x) : x
    if (!it || !PLANNER.tracksDelay(it) || !viewRows.factsOf(it)) return false
    return viewDelays.get(it.uuid) === DELAY_UNKNOWN
  },
  /** Whether task `x`'s card shows a delay band: Behind plan, Late or Delay
      unknown (views/kanbanCards.tsx DelayBanner), as the card's height and
      its hierarchy line read it. */
  delayBanner: (x: IssueVM | string): boolean => !!PLANNER.delayColor(x) || PLANNER.delayUnknown(x),
  /** What opening task handle `id` passes on (lib/taskReference.ts): a
      reference with the organization, number and uuid of the view row that
      brings it, as a Board card's, a phone row's or an Overview row's, the
      person's new task on its way where two rows share the handle
      (store/viewRows.ts byHandle), else `id`. */
  openTarget: (id: string): string => {
    const it = viewRows.byHandle(id)
    const row = it && viewRows.peek(it.uuid)
    return it && row ? taskRef({ org: it.org, num: row.num, uuid: it.uuid }) : id
  },
  /** What opening task `uuid`, number `num` of organization `org` passes
      on: a reference that names all three (lib/taskReference.ts), as
      Search, the related rows and an Inbox row open a task. */
  openTask: (uuid: string, org: string, num: number | null): string => taskRef({ org, num, uuid }),
  /** The key a person reads for what `open` opens (QN-n): the number a
      reference names, else `open`, as App names the person's new task in
      its toasts. */
  keyOfOpen: (open: string): string => {
    const named = refParts(open)
    return named?.num !== undefined ? `${ISSUE_PREFIX}-${named.num}` : open
  },
  /** Whether task `uuid` is a create of the person's own the server has not
      taken yet, shown from the views' rows: its card's owner list waits
      (WAITS_FOR_SAVE), as the server has no task to read for it yet. */
  createOnItsWay: (uuid: string): boolean => createOnItsWay(uuid),
  /** Whether the server refused the create of the person's own new task
      `uuid` (refusedCreates), so the writes sent behind it, a comment
      among them, say nothing more than the create's own refusal did. */
  refusedCreate: (uuid: string): boolean => refusedCreates.has(uuid),
  /** The search text of task `uuid` while it is a create of the person's
      own on its way, as the screen shows it with the writes sent behind
      the create. The fields come from its
      row in the views, and its description and labels, which a view's row
      does not send, from the window's painted answer while a window shows
      it from its creating answer, else as the create sent them. Null for
      any other task, and where a change of its description or labels
      went out behind the create that no window shows, or a label or the
      assignee has no name the store knows, so the views count the card as
      unsure. The
      views check such a card against the whole text filter (views/board
      useBoardView.ts), as the server will once it holds the task, and a
      refused write's paint going takes its text back with it. */
  createText: (uuid: string): string | null => {
    const pending = pendingCreates.get(uuid)
    if (!pending) return null
    const shown =
      watchedComments === uuid && creatingShown() && drawnAnswer?.task.id === uuid
        ? drawnAnswer
        : null
    if (!shown && PLANNER.ownUnsentEdits().has(uuid)) return null
    const sent = pendingRow(pending)
    const row = viewRows.peek(uuid) ?? sent
    // the store holds no label name, so a card with labels cannot tell
    if ((shown?.labels ?? []).length > 0) return null
    const labelNames: string[] = []
    // an assignee whose name has not loaded leaves the card unsure too
    const assignee = PLANNER.person(row.assignee_id)
    if (nameUnknown(assignee)) return null
    return taskSearchText({
      key: `${ISSUE_PREFIX}-${row.num}`,
      title: row.title,
      description: shown ? shown.task.description : sent.description,
      status: row.status,
      group: pending.child !== null,
      priority: row.priority,
      assigneeName: assignee?.state === 'ok' ? assignee.name : undefined,
      labelNames,
    })
  },
  /** The handle task `uuid`, number `num` of organization `orgId` opens by
      now: the home organization's key or another organization's uuid
      (handleFor). Read when the task opens, as a role change since a
      search answered can change it. */
  handleNow: (uuid: string, orgId: string, num: number): string =>
    handleFor(uuid, orgId, `${ISSUE_PREFIX}-${num}`),
  /** The handle the views name the task that `open` opens by: a handle as
      it is, and a reference that names a task's organization, number and
      uuid (P.openTask) by the handle that task opens by now (P.handleNow),
      as the Board names a card only its answer brings, so App reveals
      that card. Any other reference as it is. */
  handleOfOpen: (open: string): string => {
    const named = refParts(open)
    return named?.org && named.uuid && named.num !== undefined
      ? PLANNER.handleNow(named.uuid, named.org, named.num)
      : open
  },
  /** Why the live snapshot is stale, or null while it is current. Observe
      it through the `health` channel. */
  snapshotTrouble: (): SnapshotTrouble | null => snapshotTrouble,
  /** The root part's answer when the last boot found no seat it can open,
      because the login's organization is being deleted or deactivated it,
      with when the login may create an organization, otherwise null. */
  seatless: (): Seatless | null => bootSeatless,
  /** Task `it`'s subtasks, links and attachment count as the cap checks
      before a write count them: the larger of the model's and its whole
      section lists' (capInputs). */
  capInputs,
  /** The sections a window on task `uuid` shows: P.sections when they are
      that task's, else null, as for a window that has just switched to a
      task before the store follows it, which says its lists load. */
  sectionsFor: (uuid: string): TaskSectionsVM | null =>
    PLANNER.sections?.task === uuid ? PLANNER.sections : null,
  /** Why Qivo cannot save now, or null (lib/syncStatus). Observe it through
      the `health` channel. */
  savePause,
  savePauseNotice: syncStatus.notice,
  savePauseTopic: syncStatus.noticeTopic,
  offlineNoticeHeld() {
    const held = { refused: false }
    heldNotice = held
    return () => {
      heldNotice = null
      // The press may end in a refused edit. Let the card explain it
      // once React commits, or give retry advice if the pause ended.
      if (held.refused)
        queueMicrotask(() => toastPaused({ message: RETRY_ACTION(), reason: 'offline' }))
    }
  },
  offlineNoticeShown() {
    const hide = syncStatus.offlineShown()
    offlineNoticeAt = Date.now()
    clearConnectionToast()
    return () => {
      hide()
      offlineNoticeAt = Number.NEGATIVE_INFINITY
    }
  },
  /** Whether edits pause: the snapshot is stale or Qivo cannot save. */
  editsPaused: () => snapshotTrouble !== null || savePause() !== null,
  /** Panels calling Convex directly can keep a refusal after reconnection,
      so describe the refused action without claiming Qivo is still offline. */
  cannotSaveText() {
    const pause = savePause()
    return pause ? pauseRefusalText(pause.kind) : null
  },
  /** Whether a change waits for the server's answer. */
  hasUnconfirmed: () => syncStatus.unconfirmed() > 0,
  /** Whether closing the page now would lose work, for the close warning
      (lib/leaveGuard): a change waiting for the server's answer, an upload
      under way, or text an editor has not sent. */
  hasUnsavedWork: () => syncStatus.unconfirmed() > 0 || hasUnsaved(),
  /** What the crash note found at start: the changes a page that closed
      could not confirm, as one sentence, until dismissed. Observe it through
      the `health` channel. */
  unconfirmedReport: (): string | null => unconfirmedReport?.() ?? null,
  dismissUnconfirmedReport: () => {
    unconfirmedReport = null
    emit('health')
  },
  refusePausedEdit,
  refusalSentence,
  retrySnapshot,

  /* Groups retain a dormant workflow status; only their leaf work completes. */
  isGroup: (it: IssueVM | ArchivedIssueVM): boolean => isIssueGroup(it),
  /* A group's own pause is dormant like its status: only leaf work is held. */
  isPaused: (it: IssueVM): boolean => !!it.paused && !PLANNER.isGroup(it),
  isDone: (x: IssueVM | string): boolean => {
    const it = typeof x === 'string' ? PLANNER.anyTask(x) : x
    if (!it) return false
    // a view's model: its group facts, as the answer judged them
    const facts = viewRows.factsOf(it)
    return facts ? facts.done : isIssueDone(it, NO_SUBTASKS)
  },
  /* remaining is own hours for a leaf. A group has no hours of its own
     (0066), and no store lookup lists its subtasks, so a group has none
     here; the window reads its answer's Σ instead. */
  remainingOf: (it: IssueVM): number | undefined =>
    PLANNER.isGroup(it) ? undefined : it.remaining,

  loadUI: preferences.load,
  saveUI: preferences.save,
  saveUINow: preferences.saveNow,

  /* ------------------------------- mutations -------------------------------
     send(mutation, args, view): the view paints its own layer, with
     org_id = THE SUBJECT ROW'S organization (0081: a guest-seat write with
     the home org would be refused — the wrapper picks the caller's seat by
     it). The awaited exceptions carry their own error mapping (§ header). */
  ISSUE_PREFIX,

  /** Creates a task or subtask and returns the reference used to open it
      (P.openTask). The reference names its organization, preview
      number and uuid. The preview number is exact unless someone else
      creates first (0050's organization-wide counter). Once a view's
      answer brings another task with that number, the new task moves to
      the next free one (renumberPending), and the server's answer fixes
      it. The reference moves with the number (P.watchHandles), so a caller
      that keeps it follows it. The new task shows at once in the Board's
      and the Roadmap's rows (newTaskParts) and in a window opened on it,
      from its creating answer (creatingAnswerOf), until the server took
      the create and the views' and the window's own reads answer.
      `onRefused` hears the handle or reference shown just before the
      refusal takes the task away, so an open window can close first. A
      `parent` names the task the window shows from a current answer, whose
      Subtasks list shows the new task at once; any other parent is
      refused, never created as a top-level task. Returns null
      for an invalid target or a refused parent (callers take their
      no-create path). */
  addIssue: (it: NewIssueInput, onRefused?: (open: string) => void) => {
    // Numbering, org and reporter all follow the TARGET project's organization
    // (0081): creating in a foreign project is attributed to my guest
    // profile. The project comes from the project cache's current answer; a
    // create into a project it has not answered refuses with its sentence
    // and sends nothing.
    const proj = PLANNER.project(it.project)
    const state = PLANNER.projectState(it.project)
    if (state !== 'ok' || !proj) {
      toast(PLANNER.writeNote(it.project) ?? PROJECT_LOADING(), 'error')
      return null
    }
    const orgRow = rows.orgs.get(proj.org)
    if (proj.type !== 'project' || !orgRow) return null
    if (refuseOver(LIMITS.title, cleanTitle(it.title)) || refusePausedEdit()) return null
    // a parent is the task the window shows from a current answer; any
    // other is refused rather than created as a top-level task
    const parentId = it.parent ? parentUuidOf(it.parent) : undefined
    if (it.parent && !parentId) {
      if (!PLANNER.refuseStaleEdit(it.parent)) toast(PARENT_UNKNOWN(), 'error')
      return null
    }
    const shownParent = it.parent && parentId ? answerTaskOf(it.parent) : null
    const uuid = crypto.randomUUID()
    const now = new Date().toISOString()
    const previewNum = (orgRow.next_issue_num || 0) + 1
    const hasRemaining = it.remaining != null && it.remaining !== ''
    // born In Review without stated hours: the server gives it the project's
    // review time (createIssueCore); the paint mirrors it
    const reviewStart = (it.status || 'backlog') === 'review' && !hasRemaining
    const reporterId = profileIn(orgRow.id) || undefined
    const assigneeOwner = personalChoiceOwner(orgRow.id, it.assignee)
    const reviewerOwner = personalChoiceOwner(orgRow.id, it.reviewer)
    const row: Row<'issues'> = {
      id: uuid,
      project_id: it.project,
      num: previewNum,
      org_id: orgRow.id,
      title: cleanTitle(it.title),
      // trimmed as the server stores it (cleanDescription)
      description: trimMarkdown(it.description || ''),
      status: it.status || 'backlog',
      priority: it.priority || 'low',
      assignee_id: assigneeOwner || it.assignee || undefined,
      reviewer_id: reviewerOwner || it.reviewer || undefined,
      ...(assigneeOwner && it.assignee && { assignee_agent_id: it.assignee }),
      ...(reviewerOwner && it.reviewer && { reviewer_agent_id: it.reviewer }),
      reporter_id: reporterId,
      created_by: profileIn(orgRow.id) || undefined,
      parent_id: parentId,
      start_week: it.start != null ? weekToISO(it.start) : undefined,
      end_week: it.end != null ? weekToISO(it.end) : undefined,
      due_date: it.due || undefined,
      // to the tenth, as the server stores it
      remaining_hours: hasRemaining
        ? roundTenths(Number(it.remaining))
        : reviewStart
          ? (reviewHoursForProject(it.project) ?? undefined)
          : undefined,
      remaining_set_at: hasRemaining || reviewStart ? now : undefined, // mirror the 0072 stamp
      paused: !!it.paused,
      done_at: (it.status || 'backlog') === 'done' ? now : undefined, // mirror the 0070 stamp
      // mirror createIssueCore's hand-off stamp: born In Review is handed now
      review_at: reviewStamp(
        null,
        { status: it.status || 'backlog', reviewer_id: it.reviewer || undefined },
        now,
      ),
      status_at: now, // mirror createIssueCore's status stamp
      created_at: now,
      updated_at: now,
    }
    const created: Created = { num: null, row: null }
    // the person's level on the new task's project: the window's answer's
    // for a subtask in the project of the task it shows, else the project
    // cache's
    const level =
      (shownParent?.answer.task.project_id === it.project ? shownParent.answer.level : null) ??
      levelOf(PLANNER.levelOn(it.project)) ??
      'viewer'
    // the parent as the new task's window lists it, the window's answer of
    // it
    const parentRow = parentId ? shownParent?.answer.task : undefined
    const parentLevel =
      shownParent?.answer.level ??
      (parentRow ? levelOf(PLANNER.levelOn(parentRow.project_id)) : null) ??
      'viewer'
    const pending = pendingCreate(row, created, level, {
      parent: parentRow ? newParentShort(parentRow, parentLevel, now) : null,
    })
    const parts = newTaskParts(row, created)
    // the window's Subtasks list of the parent shows the new task at once
    const detail: View['detail'] = parentId
      ? {
          task: parentId,
          paint: () =>
            subtaskListPaint(
              parentId,
              newShortRow(row, created.num ?? row.num, false, level),
              uuid,
              now,
            ),
        }
      : undefined
    const withDetail = (view: View): View => (detail ? { ...view, detail } : view)
    void send(
      api.issues.create,
      {
        org_id: row.org_id,
        id: uuid,
        project_id: row.project_id,
        title: row.title,
        description: row.description,
        status: row.status,
        priority: row.priority,
        assignee_id: it.assignee || null,
        reviewer_id: it.reviewer || null,
        parent_id: row.parent_id ?? null,
        start_week: row.start_week ?? null,
        end_week: row.end_week ?? null,
        due_date: row.due_date ?? null,
        // from the INPUT, never the painted review time: the server decides it
        remaining_hours: hasRemaining ? Number(it.remaining) : null,
        paused: row.paused,
      },
      withDetail(parts.sent),
      {
        // the server's number and stored row, painted while a view's read
        // is behind
        keep: (result) => {
          if (result) pending.take({ num: result.num, row: result })
          return withDetail(parts.kept())
        },
        onOk: () => {
          // its window reads its thread and lists from now on
          tookCreate(uuid, row.org_id)
          // the reference a caller keeps names the number shown while the
          // create waited (renumberPending), and moves to the server's
          const from = PLANNER.openTask(uuid, row.org_id, row.num)
          const next = PLANNER.openTask(uuid, row.org_id, created.num ?? row.num)
          if (isTaskRef(next) && isTaskRef(from)) movePendingRef(uuid, from, next)
          tellPendingMoves()
        },
        about: { task: uuid },
        onError: (error) => {
          pending.refused()
          toastWriteError(error)
          // the handle on screen, which a delivery may have moved, or the
          // reference to the number shown
          onRefused?.(PLANNER.openTask(uuid, row.org_id, row.num))
        },
      },
    )
    // the reference to the number it shows, the preview unless another
    // task holds that
    return PLANNER.openTask(uuid, row.org_id, row.num)
  },

  /* Sends the change and paints it at once, or on acceptance for draft
     images. Team sync waits for the agenda when a hand-off or delegation
     can remove a task. Resolves true on acceptance or an unchanged value,
     false on refusal or a repeat of a pending edit the meeting has yet to
     show. Only the original save can mark that task reviewed. Callers that only paint can
     ignore it; removeAccess waits on it before taking a grant away. Only
     the fields that differ from what the person saw go out, each with that
     value as its `expected`. `opts.seen` gives what an editor showed when
     the person began, by wire field, in place of the row on screen, and
     `opts.keepDraft` runs when the server refuses because someone changed
     the field first and the editor keeps the draft, and `opts.keepUnsaved`
     when the save fails for any other reason (SendOptions.keepUnsaved). A
     `parent` names a task by its handle or its uuid, with the Parent
     picker's row of it in `opts.parentRow`; any other is refused
     (PARENT_UNKNOWN) rather than sent as a detach. A new parent also
     paints the window's own answer of the task, so its Parent row shows it.
     A task saves from the window's own answer while the window shows it
     from a current one (updateAnswerTask), else from a view's row
     (updateViewTask). */
  updateIssue: (id: string, patch: IssuePatch, opts: UpdateOptions = {}): Promise<boolean> => {
    if (!patch || !Object.keys(patch).length) return Promise.resolve(false)
    // the task the window shows from its own current answer, else one only
    // an open view's answer brings (store/viewRows.ts)
    const shown = answerTaskOf(id)
    return shown ? updateAnswerTask(shown, patch, opts) : updateViewTask(id, patch, opts)
  },

  setStatus: (id: string, status: Row<'issues'>['status']) => {
    PLANNER.updateIssue(id, { status })
  },

  /** Whether the server would carry subtasks along if the task `id` moved
      to `projectId` (api.issues.moveCarriesSubtasks), archived ones
      included. The window's answer lists no archived subtask, so
      moveFamily cannot tell. It takes the task's organization and uuid
      from its model, the window's from its own answer. Null on transport
      error. */
  moveCarriesSubtasks: async (it: IssueVM, projectId: string): Promise<boolean | null> => {
    try {
      return await convex.query(api.issues.moveCarriesSubtasks, {
        org_id: it.org,
        id: it.uuid,
        project_id: projectId,
      })
    } catch (e) {
      console.error('[qivo] move preview failed:', e)
      return null
    }
  },

  /** Creates a top-level task titled `title` in task `id`'s sub-project and
      makes it that task's parent, for the Parent picker, in one server
      transaction (api.issues.createParent). The view holds no archived
      subtasks, which also keep a task from getting a parent
      (convex/lib/limits.ts), so a refusal shows its sentence and takes
      the new task away again. The new task paints at once, with createIssueCore's defaults, in the Board's and
      the Roadmap's rows with the task under it (newTaskParts), the
      window's Parent row shows it, and a window opened on it shows it from
      its creating answer until the server took it. The task creates from
      the window's current answer of it (answerTaskOf), with that answer's
      parent as the expected value. Resolves whether the server
      accepted it, false when refused here or there. */
  createParent: (id: string, title: string): Promise<boolean> => {
    if (refuseOver(LIMITS.title, title) || refusePausedEdit()) return Promise.resolve(false)
    const shown = answerTaskOf(id)
    const it = shown?.model
    const orgRow = it ? rows.orgs.get(it.org) : undefined
    if (!shown || !it || !orgRow) {
      PLANNER.refuseStaleEdit(id)
      return Promise.resolve(false)
    }
    const level = shown.answer.level ?? levelOf(PLANNER.levelOn(it.project)) ?? 'viewer'
    const parentId = crypto.randomUUID()
    const at = new Date().toISOString()
    const me = profileIn(it.org) || undefined
    const parent: Row<'issues'> = {
      id: parentId,
      project_id: it.project,
      num: (orgRow.next_issue_num || 0) + 1,
      org_id: it.org,
      title: cleanTitle(title),
      description: '',
      status: 'backlog',
      priority: 'low',
      reporter_id: me,
      created_by: me,
      paused: false,
      status_at: at,
      created_at: at,
      updated_at: at,
    }
    const created: Created = { num: null, row: null }
    const pending = pendingCreate(parent, created, level, {
      child: newChildShort(shown.answer.task, shown.answer.level, at),
    })
    const parts = newTaskParts(parent, created, { group: true, child: it.uuid })
    // the window's Parent row
    const detail: View['detail'] = {
      task: it.uuid,
      paint: () => {
        const answer = detailRows.task
        if (!answer || answer.task.id !== it.uuid) return
        answer.task.parent_id = parentId
        answer.task.updated_at = at
        answer.parent = newShortRow(parent, created.num ?? parent.num, true, level)
      },
    }
    const over: Over = overOf('issues', shown.answer.task, ['parent_id'])
    return send(
      api.issues.createParent,
      { org_id: it.org, id: it.uuid, parent_id: parentId, title: title.trim() },
      { ...parts.sent, detail },
      {
        // the server's number for the parent, painted while a view's read
        // is behind
        keep: (answer) => {
          if (answer) pending.take({ num: answer.parent_num })
          return { ...parts.kept(), detail }
        },
        // the new parent's window reads its thread and lists from now on
        // (addIssue)
        onOk: () => tookCreate(parentId, it.org),
        onError: (error) => {
          pending.refused()
          toastWriteError(error)
        },
        over,
        about: { task: it.uuid },
      },
    )
  },

  /** The Link picker's Create new linked task: a new task titled `title` in
      task `id`'s sub-project, linked to it with `type` as seen from task
      `id`, in one server write (api.issues.createLinked), so a refused link
      leaves no new task behind. The view's own link cap check toasts first;
      the server also counts links to tasks this view does not hold. The
      new task paints at once in the
      Board's and the Roadmap's rows (newTaskParts) and in a window opened
      on it, from its creating answer, until the server took it. The task
      creates from the window's current answer of it (answerTaskOf), and
      the window's Linked tasks show the new task with the links answer's
      next delivery. `taskId` is the new task's uuid. Resolves whether the
      server accepted it. */
  createLinked: (
    id: string,
    type: string,
    title: string,
    taskId: string = crypto.randomUUID(),
  ): Promise<boolean> => {
    if (refuseOver(LIMITS.title, title) || refusePausedEdit()) return Promise.resolve(false)
    const shown = answerTaskOf(id)
    const it = shown?.model
    const orgRow = it ? rows.orgs.get(it.org) : undefined
    if (!shown || !it || !orgRow) {
      PLANNER.refuseStaleEdit(id)
      return Promise.resolve(false)
    }
    const full = linkBlock(capInputs(it).links)
    if (full) {
      toast(full)
      return Promise.resolve(false)
    }
    const kind = type === 'blocks' || type === 'blocked_by' ? type : 'relates'
    const level = shown.answer.level ?? levelOf(PLANNER.levelOn(it.project)) ?? 'viewer'
    const at = new Date().toISOString()
    const me = profileIn(it.org) || undefined
    const task: Row<'issues'> = {
      id: taskId,
      project_id: it.project,
      num: (orgRow.next_issue_num || 0) + 1,
      org_id: it.org,
      title: cleanTitle(title),
      description: '',
      status: 'backlog',
      priority: 'low',
      reporter_id: me,
      created_by: me,
      paused: false,
      status_at: at,
      created_at: at,
      updated_at: at,
    }
    const created: Created = { num: null, row: null }
    // the stored form, as addLink and the server's storedLink canonicalize it
    const [source, target] =
      kind === 'blocked_by' || (kind === 'relates' && taskId < it.uuid)
        ? [taskId, it.uuid]
        : [it.uuid, taskId]
    const link: Row<'issue_links'> = {
      id: crypto.randomUUID(),
      source_id: source,
      target_id: target,
      type: kind === 'relates' ? 'relates' : 'blocks',
      pair_key: source < target ? `${source}:${target}` : `${target}:${source}`,
      created_at: at,
    }
    const pending = pendingCreate(task, created, level)
    const parts = newTaskParts(task, created)
    return send(
      api.issues.createLinked,
      { org_id: it.org, id: it.uuid, new_id: taskId, link_id: link.id, title: task.title, kind },
      parts.sent,
      {
        // the server's number and stored row for the new task, painted
        // while a view's read is behind
        keep: (answer) => {
          if (answer) pending.take({ num: answer.num, row: answer })
          return parts.kept()
        },
        // the new task's window reads its thread and lists from now on
        // (addIssue)
        onOk: () => tookCreate(taskId, it.org),
        onError: (error) => {
          pending.refused()
          toastWriteError(error)
        },
        about: { task: it.uuid },
      },
    )
  },

  /** Move an issue to another sub-project. Issue numbers are org-scoped and
      immutable, so the key survives the move unchanged — nothing to
      renumber. A subtask stays in its parent's sub-project, so the move
      detaches the task from a parent that stays behind and carries its
      subtasks along (moveFamily), as the server does. Returns the (unchanged) key, or null for a no-op or
      an invalid target. Whether everyone on the task and its subtasks keeps
      access is the server's to check, at full scope: a refusal
      (moveSubtreeHolderRule, which names the people and their subtasks,
      ASSIGNEE_RULE, REVIEWER_RULE or LIMITS.moveSubtree's
      sentence) is toasted with its sentence and the move taken back,
      and `onSaved` hears whether the server took it, so a caller says the
      task moved only then. The target must be a sub-project the project
      cache answers `ok` with Edit or Lead. A seeded or loading one, and
      one whose level lacks Edit, as after the caller's access there was
      lowered, sends nothing, so the Move window keeps Move off until the
      cache answers its chosen row writable. */
  moveIssue: (id: string, projectId: string, onSaved?: (saved: boolean) => void) => {
    // the task the window shows from its own answer
    const shown = answerTaskOf(id)
    return shown ? moveAnswerTask(shown, projectId, onSaved) : null
  },

  /* Move a task to Deleted items, and with it the `subtasks` (handles) the
     Archive or delete window listed and chose, from the task's family
     (P.familyOf). Every other subtask under a deleted task loses its parent
     and becomes a top-level task; the server checks the subtasks again and
     refuses the whole delete if they changed, and a chosen subtask the
     family no longer holds sends nothing and resolves false
     (chosenSubtaskIds). The task is the one the window shows from its own
     answer (deleteAnswerTask). It waits for the server, as the window
     asks: nothing changes here until it accepts, so a refusal leaves the
     task and the window in place (toasted). Resolves whether the server
     deleted it. `reason` is shown in Deleted items. */
  deleteIssue: (id: string, subtasks: string[] = [], reason?: string): Promise<boolean> => {
    const shown = answerTaskOf(id)
    return shown ? deleteAnswerTask(shown, subtasks, reason) : Promise.resolve(false)
  },

  /* ---- archive (0070): the Active/Archived axis, orthogonal to status ----
     The task is the one the window shows from its own answer, once its
     family is known (P.familyOf). The Archive or delete window waits for
     the server, so nothing
     changes here until it accepts and a refusal leaves the task and the
     window in place (toasted). Resolves whether the server archived it, or
     'already' when it was archived before this call, by another person,
     another tab, the person's own REST or MCP token or auto-archive, so
     this call changed nothing, posted no reason and paints nothing.
     `reason` travels as an argument, and the server posts it as a comment in
     the same transaction. With `keepSubtasks` the server detaches the task's
     active direct children first and archives the task alone, so only the
     task leaves the board and its subtasks become top-level tasks;
     otherwise the whole subtree goes with it. */
  archiveIssue: (
    id: string,
    reason?: string,
    keepSubtasks = false,
  ): Promise<boolean | 'already'> => {
    const shown = answerTaskOf(id)
    if (!shown || !PLANNER.familyOf(shown.model)) return Promise.resolve(false)
    return sendArchive(shown.org, shown.uuid, reason, keepSubtasks, { task: shown.uuid })
  },

  /** Restore from Archived tasks. Awaited, never optimistic, because no
      view holds the archived row. The views' reads bring the restored
      task back, with no refetch. Resolves false on refusal (toasted).
      A subtask whose parent is full, or whose parent's delete still has to
      detach it, comes back as a top-level task, which is toasted too. The
      task's organization is `orgId` when the caller knows it, as an
      archived row does, else that of the loaded project `projectId`, else
      the home organization. */
  unarchiveIssue: async (
    issueUuid: string,
    title?: string,
    projectId?: string,
    orgId?: string,
  ): Promise<boolean> => {
    const org = orgId || orgOfProject(projectId) || HOME_ORG
    try {
      const out = await sendAwaited(api.issues.unarchive, { org_id: org, id: issueUuid }, 'none')
      // the parent was full (LIMITS.subtasks), or was deleted after this
      // task was archived and came back since
      if (out.left_parent) {
        const task = title ? tr('restoredTitle', { title }) : tr('restoredTask')
        toast(
          out.left_parent === 'full'
            ? tr('restoredFull', { task, count: LIMITS.subtasks.max })
            : tr('restoredDeleted', { task }),
          'info',
        )
      }
    } catch (e) {
      console.error('[qivo] restore failed:', e)
      toast(restoreErrorText(e))
      return false
    }
    return true
  },

  /** One page of archived tasks of `scope` for the Archived tasks page,
      most recently archived first, or null on a transport or server error.
      Never part of the snapshot. The scope is some projects of one
      organization, a top-level project standing for its sub-projects, or
      every project of the organization this person sees; the server
      decides which (issues.archivedPage). With `search` the rows are the
      matches only, and a page may hold fewer rows than asked, even none,
      while `nextCursor` says more remain. `scanned` counts the archived
      tasks of the scope the page looked at. `tooWide` says the scope holds
      more of this person's projects than one page lists side by side, so
      the page holds no rows and a narrower scope lists them. */
  fetchArchivedPage: async (
    scope: ArchivedScope,
    o: { cursor?: string | null; search?: string; limit?: number } = {},
  ): Promise<{
    rows: ArchivedListRowVM[]
    nextCursor: string | null
    scanned: number
    tooWide: boolean
  } | null> => {
    let data: FunctionReturnType<typeof api.issues.archivedPage>
    try {
      data = await convex.query(api.issues.archivedPage, {
        scope:
          'all' in scope
            ? { org_id: scope.org, all: true }
            : { org_id: scope.org, project_ids: scope.projectIds },
        ...(o.cursor ? { cursor: o.cursor } : {}),
        ...(o.search ? { search: o.search } : {}),
        ...(o.limit !== undefined ? { limit: o.limit } : {}),
      })
    } catch (e) {
      console.error('[qivo] archived fetch failed:', e)
      return null
    }
    return {
      rows: data.rows.map((row) =>
        shapeArchivedListRow(
          row,
          handleFor(row.id, row.org_id, `${ISSUE_PREFIX}-${row.num}`),
          `${ISSUE_PREFIX}-${row.num}`,
        ),
      ),
      nextCursor: data.next_cursor,
      scanned: data.scanned,
      tooWide: data.too_wide === true,
    }
  },
  /** Stars (`favorite` true) or unstars top-level project `project.id` of
      organization `project.org_id` for this person's seat there
      (projectNav.setFavorite), as the All projects directory's star does.
      A favorite never reaches the workspace, so nothing paints: the
      navigation reads' next answers move the project between their
      groups. The server checks the star by ordinary access and refuses it,
      with the store's toast, for a project the seat cannot see, a
      sub-project or a read-only organization. It changes only the seat's
      own row, so it goes out while the snapshot is stale (UNPAUSED_WRITES)
      and pauses only without a seat, signed out and while Qivo cannot
      save. Resolves whether the server took it. */
  setFavorite: (project: { id: string; org_id: string }, favorite: boolean): Promise<boolean> =>
    send(
      api.projectNav.setFavorite,
      { org_id: project.org_id, project_id: project.id, favorite },
      'none',
    ),
  /** Whether the project `ask` names is open to this person for
      navigation (projectNav.resolve), with its name, number, organization
      and top-level project. `ask` is the project's id, which goes alone,
      or its organization and number, as a project address names it. The
      server judges it by ordinary access, as the project picker's lists,
      so an organization admin resolves only the projects their own leads,
      grants and team shares reach. A check the server could not finish
      answers `unavailable` with reason access_unchecked and its sentence,
      apart from a project the person cannot open. Null for a failed read.
      One read, never subscribed to and never part of the snapshot. Its
      callers are App's check of a project address by organization and
      number, also Team sync's `sync/p/<n>` (components/projectNavRows.tsx
      openResolved), Search's Search in and Settings › Archived tasks. */
  resolveProject: async (ask: ProjectAsk): Promise<ProjectResolved | null> => {
    try {
      return await convex.query(
        api.projectNav.resolve,
        typeof ask === 'string' ? { project_id: ask } : { org_id: ask.org_id, num: ask.num },
      )
    } catch (e) {
      console.error('[qivo] project resolve failed:', e)
      return null
    }
  },
  /** One page of main Search for `text` (search:page): task and project
      results ranked together across every organization of this login, or
      the narrower `scope`. With `labels` it returns only tasks with any
      of those labels. Includes archived tasks when `includeArchived`, from
      `cursor`, the next_cursor of the page before (none for the first). A
      task row gains its display key and the handle the app has for it now,
      the key for a home organization's task and the uuid for another's. A
      refusal answers its code and sentence, and any other failure
      `failed`. One-shot, never part of the snapshot, so a hidden tab reads
      nothing. */
  fetchSearchPage: async (
    text: string,
    o: {
      includeArchived: boolean
      scope?: SearchScope | null
      labels?: SearchLabels
      cursor?: string | null
    },
  ): Promise<SearchPageAnswer> => {
    try {
      const data = await convex.query(api.search.page, {
        text,
        include_archived: o.includeArchived,
        ...(o.scope ? { scope: o.scope } : {}),
        ...(o.labels?.length ? { labels: o.labels } : {}),
        ...(o.cursor ? { cursor: o.cursor } : {}),
      })
      // shaped inside the try, so an answer of another shape is a failure
      return {
        state: 'ok',
        rows: data.rows.map((row) => {
          if (row.kind !== 'task') return row
          const key = `${ISSUE_PREFIX}-${row.num}`
          return { ...row, key, handle: handleFor(row.id, row.org_id, key) }
        }),
        nextCursor: data.next_cursor,
        coverage: data.coverage,
      }
    } catch (e) {
      const { code, message } = errData(e)
      if (code === 'bad_request' || code === 'rule')
        return {
          state: 'refused',
          code,
          message: message ? asSentence(message) : tr('mainSearchRefused'),
        }
      console.error('[qivo] search failed:', e)
      return { state: 'failed' }
    }
  },
  /* --- the task window's relation pickers ------------------------------- */
  /** One batch of the tasks the window's Parent, Subtasks or Linked tasks
      picker offers for task `task` (taskWindow.relationCandidates), read
      once and never subscribed to: after `cursor` (an earlier answer's
      `next` or `all_projects`), matching `search`. A search past its limit
      or a cursor the server no longer accepts answers `refused` with the
      server's sentence, and a failed read null. */
  relationCandidates: async (o: {
    task: { uuid: string; org: string }
    kind: RelationKind
    search: string
    cursor: string | null
  }): Promise<RelationCandidates | null> => {
    try {
      return await convex.query(api.taskWindow.relationCandidates, {
        org_id: o.task.org,
        issue_id: o.task.uuid,
        kind: o.kind,
        ...(o.search === '' ? {} : { search: o.search }),
        ...(o.cursor === null ? {} : { cursor: o.cursor }),
      })
    } catch (e) {
      const { code, message } = errData(e)
      if (code === 'bad_request' || code === 'rule')
        return { state: 'refused', message: message ? asSentence(message) : tr('searchRefused') }
      console.error('[qivo] relation picker read failed:', e)
      return null
    }
  },

  /* --- the task label picker and the editor's mention popup ------------ */
  /** One batch of the task label picker for organization `org`
      (labels.picker), read once and never subscribed to: the labels whose
      name holds every word of `search`, after `cursor`, an earlier answer's
      `next`, or from the start, with `exact` and, in a first batch,
      `can_create`. A search past its limit or a cursor the server no
      longer accepts answers `refused` with the server's sentence, and a
      failed read null. */
  labelChoices: async (o: {
    org: string
    search: string
    cursor: string | null
  }): Promise<LabelChoices | null> => {
    try {
      const batch: LabelPickerBatch | null = await convex.query(api.labels.picker, {
        org_id: o.org,
        ...(o.search === '' ? {} : { search: o.search }),
        ...(o.cursor === null ? {} : { after: o.cursor }),
      })
      // an answer that holds no batch is a failed read, never an empty list
      return Array.isArray(batch?.rows) ? { state: 'ready', ...batch } : null
    } catch (e) {
      const { code, message } = errData(e)
      if (code === 'bad_request' || code === 'rule')
        return { state: 'refused', message: message ? asSentence(message) : tr('searchRefused') }
      console.error('[qivo] label picker read failed:', e)
      return null
    }
  },

  /** One batch of the editor's @ mention popup for a text of task `task`
      in organization `org` (pickers.mentions), read once and never
      subscribed to: the people with access to the task's project whose
      name and initials hold every word of `search`, after `cursor`, an
      earlier answer's `next`, or from the start. A search past its limit
      or a cursor the server no longer accepts answers `refused` with the
      server's sentence, and a failed read null. */
  mentionChoices: (
    o: { org: string; task: string },
    search: string,
    cursor: string | null,
  ): Promise<MentionChoices | null> =>
    pickerRead('mention suggestions', () =>
      convex.query(api.pickers.mentions, {
        org_id: o.org,
        issue_id: o.task,
        ...(search === '' ? {} : { search }),
        ...(cursor === null ? {} : { after: cursor }),
      }),
    ),

  /** The people the view filter's Assignee menu offers above the Board
      or the Roadmap of project `project` in organization `org`
      (pickers.viewOwners), read once and never subscribed to: the owners
      of that project's tasks whose name and initials hold every word of
      `search`, all at once. A search past its limit answers `refused` with
      the server's sentence, and a failed read null. */
  viewOwnerChoices: (
    o: { org: string; project: string },
    search: string,
  ): Promise<ViewOwnerChoices | null> =>
    pickerRead('people filter', () =>
      convex.query(api.pickers.viewOwners, {
        org_id: o.org,
        project_id: o.project,
        ...(search === '' ? {} : { search }),
      }),
    ),

  /** One batch of organization `org`'s teams for Team sync's scope menu
      and the Users page's Teams (teams.picker), read once and never subscribed to: the teams whose
      name holds every word of `search`, after `cursor`, an earlier
      answer's `next`, or from the start. Null for a failed read, which the
      menu shows with Try again. */
  teamChoices: (o: {
    org: string
    search: string
    cursor: string | null
  }): Promise<ScopeTeamChoices | null> =>
    pickerRead('team picker', () =>
      convex.query(api.teams.picker, {
        org_id: o.org,
        ...(o.search === '' ? {} : { search: o.search }),
        ...(o.cursor === null ? {} : { after: o.cursor }),
      }),
    ),

  /** One batch of the people the follower popover's Add list offers for
      task `task` (pickers.taskFollowers), read once as P.ownerChoices
      reads its batches: those who may follow it and do not yet, whose name
      holds every word of `search`. */
  followerChoices: (o: {
    task: { uuid: string; org: string }
    search: string
    cursor: string | null
  }): Promise<FollowerChoices | null> =>
    pickerRead('follower picker', () =>
      convex.query(api.pickers.taskFollowers, {
        org_id: o.task.org,
        issue_id: o.task.uuid,
        ...(o.search === '' ? {} : { search: o.search }),
        ...(o.cursor === null ? {} : { after: o.cursor }),
      }),
    ),

  /* --- the task owner pickers and Team sync's Mention window ---------- */
  /** One batch of the people who could become task `task`'s assignee or
      reviewer (`field`, pickers.taskOwners), read once and never
      subscribed to. It holds the people whose name holds every word of
      `search`, after `cursor`, an earlier answer's `next`, or from the
      start. A search past its limit or a cursor the server no longer
      accepts answers `refused` with the server's sentence, and a failed
      read null. */
  ownerChoices: (o: {
    task: { uuid: string; org: string }
    field: 'assignee' | 'reviewer'
    search: string
    cursor: string | null
  }): Promise<OwnerChoices | null> =>
    pickerRead('owner picker', () =>
      convex.query(api.pickers.taskOwners, {
        org_id: o.task.org,
        issue_id: o.task.uuid,
        field: o.field,
        ...(o.search === '' ? {} : { search: o.search }),
        ...(o.cursor === null ? {} : { after: o.cursor }),
      }),
    ),

  /** One batch of the people Team sync's Mention window may notify about
      task `task` (pickers.syncRecipients), read once as P.ownerChoices
      reads its batches. */
  recipientChoices: (o: {
    task: { uuid: string; org: string }
    search: string
    cursor: string | null
  }): Promise<OwnerChoices | null> =>
    pickerRead('mention recipients', () =>
      convex.query(api.pickers.syncRecipients, {
        org_id: o.task.org,
        issue_id: o.task.uuid,
        ...(o.search === '' ? {} : { search: o.search }),
        ...(o.cursor === null ? {} : { after: o.cursor }),
      }),
    ),

  /** Whether each person of `ids` could be chosen now in task `task`'s
      picker for `field` (pickers.canOwn), read once: their row, null for
      an id the organization does not hold, and `eligible`. More ids than
      the server takes answers `refused` with the server's sentence, and a
      failed read null. */
  ownerChecks: (o: {
    task: { uuid: string; org: string }
    field: 'assignee' | 'reviewer' | 'recipient'
    ids: string[]
  }): Promise<OwnerChecks | null> =>
    pickerRead('owner check', () =>
      convex.query(api.pickers.canOwn, {
        org_id: o.task.org,
        issue_id: o.task.uuid,
        field: o.field,
        ids: o.ids,
      }),
    ),

  /** Subtask `uuid` of the watched task as the window's own answer lists
      it, painted, as a Subtasks picker's row without a parent
      (convex/lib/relationPicker.ts RelationCandidate), so a picker that
      took it off can make it a subtask again (P.setSubtaskParent needs the
      row for a task the workspace does not hold). Null for a task the
      answer does not list. Reads the answer's own list, never the
      workspace's tasks. */
  subtaskPickRow: (uuid: string): RelationCandidate | null => {
    const short = paintedAnswer()?.subtasks.rows.find((row) => row.id === uuid)
    if (!short) return null
    const { has_subtasks: _group, ...fields } = short
    return fields
  },

  /** Whether the person may edit some live sub-project of organization
      `org`, for Link task on a task they only view: a link needs Edit on
      either task (convex/model/issues.ts linkAccess), and the Linked tasks
      picker then lists the projects they can edit. True once the first
      batch of projectNav.targets in that organization holds a row, false
      once it answers an empty last batch, and null while it is asked or
      could not answer (a stopped batch, a refusal or a failure), when the
      offer waits. The task window asks it while it shows a task the person
      only views (P.watchEditsSomeProject). */
  editsSomeProject: (org: string): boolean | null => {
    const answer = editsSome.get(org)?.answer
    if (answer === undefined || answer === 'asked') return null
    return answer
  },
  /** Keeps one projectNav.targets read of organization `org`'s first batch
      while some task window shows a task the person only views there and
      the page shows, for P.editsSomeProject, and answers its release. Every
      window of one organization shares the read. One that joins it takes
      its answer at once, and the read stops and its answer goes only once
      the last of them lets go. While the page is hidden the read stops and
      the answer reads unknown. */
  watchEditsSomeProject: (org: string): (() => void) => {
    let entry = editsSome.get(org)
    if (entry) entry.owners++
    else {
      const read: EditsSomeRead = { owners: 1, answer: 'asked', read: null, stop: () => {} }
      editsSome.set(org, read)
      entry = read
      /** Takes in the read's batch, telling the store when the answer moved. */
      const take = () => {
        if (!read.read) return
        let value: unknown
        try {
          value = live.read(read.read.token)
        } catch {
          value = undefined
        }
        const batch = value as { state?: string; rows?: unknown[]; next?: unknown } | undefined
        const now =
          batch?.state === 'ok' && Array.isArray(batch.rows)
            ? batch.rows.length > 0
              ? true
              : batch.next === null
                ? false
                : 'asked'
            : 'asked'
        if (read.answer === now) return
        read.answer = now
        emit()
      }
      const off = live.onTransition(
        (transition) => {
          if (read.read && transition.tokens.has(read.read.token)) take()
        },
        { view: true },
      )
      // the read follows the hidden-tab gate (lib/viewVisibility.ts), as the
      // project cache and the targets pickers do. It stops while the page is
      // hidden, keeping the answer it had, which counts as unknown until the
      // read runs again on show. A watch that joins a subscription another
      // reader holds, such as an open Move window's first batch, hears no
      // transition for the answer that subscription has, so it reads it now.
      const stopGate = watchVisibility(({ visible }) => {
        if (visible && !read.read) {
          const watched = live.watch(api.projectNav.targets, { org_id: org })
          read.read = watched
          if (watched.joined) take()
          return
        }
        if (!visible && read.read) {
          read.read.stop()
          read.read = null
          if (read.answer !== 'asked') {
            read.answer = 'asked'
            emit()
          }
        }
      })
      read.stop = () => {
        stopGate()
        off()
        read.read?.stop()
        read.read = null
      }
    }
    const held = entry
    let released = false
    return () => {
      if (released) return
      released = true
      held.owners--
      if (held.owners > 0 || editsSome.get(org) !== held) return
      held.stop()
      editsSome.delete(org)
      emit()
    }
  },

  /** Makes task `child` a subtask of the window's task `open` with `on`,
      or takes it off `open`, for a pick in the Subtasks picker and a
      Subtasks row's ×. `open` is the window's handle of its task, shown
      from a current answer; for any other it sends nothing and says why
      (P.refuseStaleEdit). The write's expected value is the child's
      parent as the window showed it (`child.parent`), so a change someone
      made meanwhile is refused rather than overwritten. It sends issues.update from what the window
      showed of the child, and paints the window's Subtasks list
      (subtaskListPaint) and the views' copies of the child. Resolves
      whether the server accepted it, false when refused here or there,
      with a toast that says why. `onRefused` runs on such a refusal,
      before the paint goes. */
  setSubtaskParent: (
    open: string,
    child: SubtaskEnd,
    on: boolean,
    onRefused?: () => void,
  ): Promise<boolean> => {
    const refuse = () => {
      onRefused?.()
      return Promise.resolve(false)
    }
    if (refusePausedEdit()) return refuse()
    const shown = answerTaskOf(open)
    if (!shown) {
      PLANNER.refuseStaleEdit(open)
      return refuse()
    }
    const { uuid: openUuid, org } = shown
    const parentId = on ? openUuid : null
    if (child.parent === parentId) return Promise.resolve(true)
    if (on && !child.row) return refuse()
    const at = new Date().toISOString()
    const patch: IssueWirePatch = { parent_id: parentId }
    const kid = on && child.row ? shortOfCandidate(child.row, false) : null
    const uuid = child.uuid
    const view: View = {
      view: viewPaint([uuid], () => {
        for (const copy of viewCopiesIn(uuid, org)) stampTaskPatch(copy, patch, at)
      }),
      detail: { task: openUuid, paint: () => subtaskListPaint(openUuid, kid, uuid, at) },
    }
    return send(api.issues.update, { org_id: org, id: uuid, patch }, view, {
      over: { table: 'issues', id: uuid, fields: { parent_id: child.parent } },
      about: { task: uuid },
      onRefused,
    })
  },

  /** Links the window's task `open` to task `other`, `kind` as seen from
      `open`, for a pick in the Linked tasks picker. `open` is shown from a
      current answer, as for P.setSubtaskParent. It sends issues.addLink in
      its stored form after the link limit check of `open` (the other
      end's is the server's), and the window's Linked tasks show it with
      the links answer's next delivery. Resolves whether the server
      accepted it; `onRefused` runs when it is refused, here or there. */
  linkTasks: (
    open: string,
    kind: string,
    other: { uuid: string },
    onRefused?: () => void,
  ): Promise<boolean> => {
    const refuse = () => {
      onRefused?.()
      return Promise.resolve(false)
    }
    if (refusePausedEdit()) return refuse()
    const it = answerTaskOf(open)?.model
    if (!it) {
      PLANNER.refuseStaleEdit(open)
      return refuse()
    }
    if (other.uuid === it.uuid) return refuse()
    const full = linkBlock(capInputs(it).links)
    if (full) {
      toast(full)
      return refuse()
    }
    const [source, target, type] = storedLinkOf(it.uuid, kind, other.uuid)
    return send(
      api.issues.addLink,
      { org_id: it.org, id: crypto.randomUUID(), source_id: source, target_id: target, type },
      'none',
      { about: { task: it.uuid }, onRefused },
    )
  },

  /** Removes the link between the window's task `open` and task `other`,
      for a Linked tasks row's × and a pick of a linked task in the
      picker, with `shownKind`, the relation the window showed as seen from
      `open`, as the one expected, so a link someone changed meanwhile is
      refused rather than removed unseen. The window's Linked tasks follow
      the links answer's next delivery. Resolves whether the server
      accepted it; `onRefused` runs when it is refused, here or there. */
  unlinkTasks: (
    open: string,
    other: { uuid: string },
    shownKind: string,
    onRefused?: () => void,
  ): Promise<boolean> => {
    const refuse = () => {
      onRefused?.()
      return Promise.resolve(false)
    }
    if (refusePausedEdit()) return refuse()
    const it = answerTaskOf(open)?.model
    if (!it) {
      PLANNER.refuseStaleEdit(open)
      return refuse()
    }
    const a = it.uuid
    const b = other.uuid
    const kind = shownKind === 'blocks' || shownKind === 'blocked_by' ? shownKind : 'relates'
    return send(api.issues.removeLink, { org_id: it.org, a, b, expected: { kind } }, 'none', {
      notice: { deletes: true },
      about: { task: a },
      onRefused,
    })
  },

  /* --- attachments ---------------------------------------------------------- */
  /** Per-file cap in bytes belongs to the task's organization `orgId`,
      including when the current user is working on a project shared by
      another org, from the root part's organizations, the largest cap for
      one it does not name. The demo stores at most DEMO_FILE_BYTES
      whatever the organization allows. */
  orgAttachmentLimit: (orgId: string) => {
    const org = rows.orgs.get(orgId)
    const cap = LIMITS.attachmentSize.max
    const limit = Math.min(org?.max_attachment_mb ?? cap, cap) * MIB
    return DEMO_MODE ? Math.min(limit, DEMO_FILE_BYTES) : limit
  },

  /** Takes a derived key or the issue uuid, like addAttachment: the size
      limit of its project, also for the task the window shows from its own
      answer (P.taskShown). */
  attachmentLimit: (issueKey: string) =>
    PLANNER.orgAttachmentLimit(PLANNER.taskShown(issueKey)?.org ?? ''),

  /** Upload + register one file: files.uploadUrl → POST the bytes →
      files.attach. Awaited by the drawer so it can show an uploading row;
      resolves the new attachment id, or null on failure or cancellation.
      `inline` marks description images, which the attachments list hides.
      Aborting `signal` stops the transfer silently and releases its upload
      ticket. Once files.attach has been sent, a success still returns the
      id so a discarded draft can remove the attachment.

      files.uploadUrl gets the file's size and name, after compression, since
      the compressed file is what is sent. Outside the private demo it answers
      an upload ticket's URL on the API origin, which stores one file of that
      size, and only this person's attach of that file to this task takes it,
      with the ticket's id as the attachment's (uploadTicket); in the demo it
      reserves that size in the demo's shared storage, and the attachment's
      id is a new one. A refusal from the URL's receiver is toasted in its
      own words, a lost answer with UPLOAD_NOT_FINISHED.

      No optimistic row until the server accepts it: three awaited hops make
      optimism pointless, and the server deletes oversize bytes inside attach
      itself (the returned refusal). The accepted row shows with the
      attachments answer, which Convex delivers before the write resolves
      (lib/convexOrdering.test.ts). bc022c2's pendingIssueInserts gate is
      dead too — mutations from one ConvexClient are ordered on one socket, so
      by the time uploadUrl's handler runs, a just-dispatched issues.create
      has already been accepted or refused server-side. The task is the one
      the window shows from its own answer, with its organization, project
      and cap from that answer (uploadTarget), and none while that answer is
      not current (P.refuseStaleEdit). So is the person's new task the
      window shows from its creating answer, and a file of it resolves null
      without a toast once the server refused the create, whose own toast
      said why (refusedCreates). The upload follows the task `issueKey`
      names when it starts, by its uuid and organization, whatever that
      handle names later. With `opts.org` it is that organization's task,
      as two organizations can hold one task id. */
  addAttachment: withUpdateBlock(
    async (
      issueKey: string,
      input: File,
      opts?: { inline?: boolean; org?: string; signal?: AbortSignal },
    ): Promise<string | null> => {
      const signal = opts?.signal
      if (signal?.aborted) return null
      // issueKey may be a derived key ("QN-482") or the issue uuid — the
      // New-issue modal and the drawer attach by uuid, which survives the rare
      // INSERT renumbering that reassigns the derived key mid-flight
      const first = uploadTarget(issueKey, opts?.org)
      // a task the window shows from an answer that is not current takes no
      // file yet, and says why, as does one the window no longer shows
      if (!first) {
        refuseUpload(issueKey, input.name)
        return null
      }
      if (refusePausedEdit()) return null
      // Shrink BEFORE the cap is applied: a 12 MB screenshot that re-encodes to
      // 600 KB should attach, not bounce. This is the choke point every caller
      // reaches, so the guard lives here rather than in each of the three
      // surfaces; the two that also pre-compress (to show an honest size, or to
      // name the file) hand over WebP, which comes straight back out.
      // Re-encoding is real wall-clock work — re-check the issue after it: the
      // row can be deleted from another tab while we encode, and a handle
      // can move to another task, so it is checked by the uuid and the
      // organization found first.
      const file = await compressImage(input)
      if (signal?.aborted) return null
      const target = uploadTarget(first.uuid, first.org)
      if (!target) {
        refuseUpload(first.uuid, file.name)
        return null
      }
      const { uuid, org } = first
      // the per-task cap, before any bytes are sent (the server checks too);
      // an image a description save took out no longer counts
      const full = attachmentBlock(target.count)
      if (full) {
        toast(tr('uploadReason', { name: file.name, reason: full }))
        return null
      }
      const limit = PLANNER.orgAttachmentLimit(org)
      if (file.size > limit) {
        toast(attachmentTooLarge(file.name, limit))
        return null
      }
      const inline = !!opts?.inline
      const about: WriteAbout = { task: uuid }
      let ticket: string | null = null
      try {
        const url = await sendAwaited(
          api.files.uploadUrl,
          { org_id: org, issue_id: uuid, size: file.size, name: file.name },
          'none',
          { about },
        )
        ticket = uploadTicket(url)
        const attId = ticket ?? crypto.randomUUID()
        const posted = await postUpload(url, file, signal)
        if (!ticket && 'unanswered' in posted) cancelDemoReservation(url)
        if (signal?.aborted) {
          if (ticket) cancelAttachmentUpload(org, uuid, ticket)
          return null
        }
        if (!('storageId' in posted)) {
          const why = 'refused' in posted ? asSentence(posted.refused) : UPLOAD_NOT_FINISHED()
          toast(tr('uploadReason', { name: file.name, reason: why }))
          return null
        }
        const { storageId } = posted
        const out = await sendAwaited(
          api.files.attach,
          {
            org_id: org,
            id: attId,
            issue_id: uuid,
            storage_id: storageId as Id<'_storage'>,
            name: file.name,
            ...(file.type ? { mime: file.type } : {}),
            inline,
          },
          'none',
          { about },
        )
        if ('refused' in out) {
          if (signal?.aborted) return null
          // the server's cap verdict (size from storage metadata, never ours) —
          // a RETURNED refusal so its byte-delete commits; belt-and-braces
          // behind the pre-check above
          toast(tr('uploadReason', { name: file.name, reason: asSentence(out.refused.message) }))
          return null
        }
        return attId
      } catch (e) {
        if (signal?.aborted) {
          // A thrown refusal leaves the ticket unspent. A lost answer
          // cannot tell us whether the server attached the file.
          if (ticket && e instanceof ConvexError) cancelAttachmentUpload(org, uuid, ticket)
          return null
        }
        console.error('[qivo] upload failed:', e)
        // a file sent behind a create the server refused was refused for a
        // task that never existed, which the create's own refusal said
        if (refusedCreates.has(uuid)) return null
        const msg = refusalMessage(errData(e)) || ''
        toast(
          msg
            ? tr('uploadReason', { name: file.name, reason: asSentence(msg) })
            : tr('uploadFailed', { name: file.name }),
        )
        return null
      }
    },
  ),

  /** Request attachment removal. The server keeps an inline image that
      a saved description references or that Undo can still bring back.
      With `deferWhilePaused`, for an upload only a discarded draft held, a
      paused delete says nothing and runs once edits resume
      (reapPausedUploads). `task` names the task of an upload no list
      holds, with `org` its organization, which the uploader kept (removeFile).
      Resolves whether the server accepted the request. */
  removeAttachment: (
    attId: string,
    opts: { deferWhilePaused?: boolean; task?: string; org?: string } = {},
  ): Promise<boolean> => removeFile(attId, opts),

  /** Resolve an attachment to a fetchable gateway URL — minted fresh through
      the mint queue (files.mintUrls) when the cache has nothing younger than
      the skew. download=true appends &download=1 (Content-Disposition:
      attachment with the original file name); the token covers the uuid,
      not the query flags, so a download can reuse a cached token. Resolves
      null on refusal, a failed mint or a missing row, deliberately silent:
      its callers (imgActions, the Attachments section's Open and Download)
      do nothing then. A file resolves while the watched task's attachments
      answer holds it (sectionAttachment), or
      while the task the window shows from its answer names it in its
      description (detailAttachment), and null once those stop: the row gate
      the inline image loader asks before every show (attachmentHeld). */
  attachmentUrl: async (attId: string, download = false): Promise<string | null> => {
    if (!attachmentHeld(attId)) return null
    const key = `att:${attId}`
    let url = mintedUrl(key)
    if (!url) {
      await primeMint([{ kind: 'attachment', id: attId }])
      url = mintedUrl(key)
    }
    if (!url) return null
    return download ? `${url}&download=1` : url
  },

  /** Subscribe to one task's thread (subscribeThread), and to its history
      while a window shows All (showHistory). Comment changes still waiting
      for their answer paint over it again, and saved ones of other tasks
      go. `orgId` is the task's organization as its window knows it, which
      the task takes its thread, its history and its task answer through
      (P.taskDetail). A later call for the watched task that brings an
      organization the first did not starts the watch over with it. */
  watchComments: (issueUuid: string | null, orgId?: string) => {
    // the organization a later call brings for the watched task starts its
    // watch over, so the empty thread and lists of a task without one go,
    // and so does another organization's, whose task of the same id is
    // another task
    if (watchedComments === issueUuid) {
      if (!issueUuid || !orgId || watchedOrg === orgId) return
      watchedComments = null
    }
    ++commentsWatchEpoch
    // a create the server took shows from its creating answer only in the
    // window that watched it then
    for (const [uuid, pending] of pendingCreates)
      if (pending.taken && uuid !== issueUuid) pendingCreates.delete(uuid)
    watchedComments = issueUuid
    watchedOrg = orgId ?? null
    stopThread()
    stopHistory()
    resetHistory()
    stopSections()
    resetSections()
    commentsSnap = null
    olderComments = []
    dropCommentsGap()
    pinnedComments.clear()
    apartComments.clear()
    // the places and the press named rows of the task before
    threadPlaces.clear()
    pressKeep = new Set()
    acceptedCommentChanges.clear()
    threadStart = false
    earlierLoad = 'idle'
    threadCurrent = false
    detailFresh = false
    layers.dropSaved('thread', issueUuid ?? undefined, true)
    // a write's paint of another task's own answer can never show again
    layers.dropSaved('detail', issueUuid ?? undefined, true)
    PLANNER.commentsLoaded = false
    PLANNER.commentsFailure = 'none'
    // threadComments is org-scoped: the organization comes from the task's
    // window. A uuid without one loads an empty thread rather than
    // spinning forever, and so does a new task whose create is on its way:
    // it has no comments yet, and its thread subscribes once the server
    // took its create (subscribeWaitingThread).
    const creating = watchedCreating()
    // a create the server refused never existed: its window shows it as
    // gone (watchedGone) and reads nothing
    const refused = !!issueUuid && refusedCreates.has(issueUuid)
    if (issueUuid && creating) {
      PLANNER.commentsLoaded = true
      threadStart = true
      if (historyOwners.size > 0) startHistory()
    }
    // the thread, and with it the sections and the task answer
    // (syncSections), then the emptied thread and lists show, in the
    // organization the window named
    const org = watchedOrg
    if (issueUuid && org && !creating && !refused) subscribeThread(issueUuid, org)
    repaint({ thread: true, sections: true })
  },

  /** Registers whether the window `owner` shows All for the watched task,
      which shows its history beside the comments. The history subscribes
      while at least one window does (startHistory), and stops as soon as
      none does, which drops every history row, so a window back on
      Comments asks for no history at all. Each window passes one object of
      its own, since the Inbox pane and its pop-out can show one task under
      different filters. The history's start and its stop close the
      comments' gap with the comments above it (dropAboveGap): the window
      opens the other filter at its newest end, and with the gap kept, All
      would show Show earlier activity and Show newer activity over a gap
      in the comments its newest changes never reach. A second window on
      the task under Comments loses its place then. */
  showHistory: (owner: object, on: boolean) => {
    const before = historyOwners.size
    if (on) historyOwners.add(owner)
    else historyOwners.delete(owner)
    if (before > 0 === historyOwners.size > 0) return
    const gap = commentsGap !== null
    dropAboveGap()
    if (on) {
      if (startHistory() || gap) repaint({ thread: true })
      return
    }
    stopHistory()
    resetHistory()
    repaint({ thread: true })
  },

  /** Registers whether the window `owner` shows the watched task's
      Subtasks, Linked tasks and Attachments (P.sections), as showHistory
      does for the history. Their side queries subscribe while at least one
      window does, with the task's organization, and stop as soon as none
      does, which drops their answers (syncSections). The task answer stays
      while a window shows the task from it (P.taskDetail), so a phone's
      switch to Activity or a closed pop-out keeps it. A second window on
      the same task, such as an Inbox pane at phone width and its pop-out,
      subscribes nothing more, and a new one subscribes only the sides not
      running. Each window passes one object of its own. */
  showSections: (owner: object, on: boolean) => {
    const before = sectionOwners.size
    if (on) sectionOwners.add(owner)
    else sectionOwners.delete(owner)
    if (before > 0 === sectionOwners.size > 0) return
    repaint({ sections: true })
  },

  /** Retry for one section, as retryHistory is for the history: a fresh
      subscription of its side query, with 'retrying' until the server
      answers it. Does nothing unless that section failed. */
  retrySection: (name: SectionName) => retrySide(SECTION_SIDE[name]),

  /** The task the window shows from its own read while the workspace does
      not hold it (store/taskDetail.ts), when `uuid` is the watched task and
      its organization is known, and with `org`, when that organization is
      `org`, as two organizations can hold one task id; else null. Its read
      is the task side of the sections, which runs while a window shows the
      sections or the workspace does not hold the watched task. The
      person's own new task on its way that no window watches yet shows
      from its creating answer (creatingDetailOf), of organization `org`
      when named, so a window App opens on it shows it on its first
      render. */
  taskDetail: (uuid: string | null | undefined, org?: string): TaskDetailVM | null => {
    if (!uuid) return null
    const detail = PLANNER.detail
    if (detail?.task === uuid) return !org || detail.org === org ? detail : null
    if (watchedComments === uuid) return null
    const creating = creatingDetailOf(uuid)
    return creating && (!org || creating.org === org) ? creating : null
  },

  /** Retry for the window's read of the task it shows from its answer
      (P.taskDetail): a fresh subscription of the task answer, with
      'retrying' until the server answers, whether or not the sections
      show. A failure keeps the answer delivered before it. Does nothing
      unless the read failed. While the reference read serves the task, a
      failure of that read runs it again instead, and a uuid every seat
      said unavailable for is read in the seats again, from the first. */
  retryTask: () => {
    const read = refRead
    const walked = !!read && refWalkEnded(read)
    if (
      read &&
      (walked || (read.state === 'failed' && read.args && sectionFailure.task === 'none'))
    ) {
      if (walked) read.tried.clear()
      read.rechecking = false
      read.state = 'retrying'
      // a fresh subscription runs the failed query again
      parts?.stopSide('reference')
      runRefRead(read)
      repaint({ sections: true })
      return
    }
    retrySide('task')
  },

  /** Registers the reference `ref` a window opens a task by
      (lib/taskReference.ts), or none. It reads a reference that does not
      name both the task's uuid and organization until an answer does
      (P.reference), and moves the reference to the task's handle in the
      repaint in which the workspace first holds the task
      (P.watchHandles). One reference at a time, as one task is watched;
      the Inbox pane's pop-out leaves it to the pane. None stops the
      boot's read of its address, which no window took over, as when the
      workspace holds the task the address names. */
  watchTaskRef: (ref: string | null) => {
    const named = refParts(ref)
    if (!refRead && !named) {
      if (parts?.sideArgs('reference')) parts.stopSide('reference')
      return
    }
    if ((refRead?.ref ?? null) === (named ? ref : null)) return
    const known = named?.uuid && named.org ? { uuid: named.uuid, org: named.org } : null
    refRead =
      ref && named
        ? {
            ref,
            parts: named,
            tried: new Set(),
            args: null,
            answer: null,
            state: known ? 'resolved' : 'loading',
            task: known && {
              ...known,
              num: named.num ?? null,
              title: null,
              project: null,
              owner: null,
            },
            rechecking: false,
          }
        : null
    if (refRead) runRefRead(refRead)
    else parts?.stopSide('reference')
    repaint({ sections: true })
  },

  /** Retry for the history, as retryComments is for the comments: a fresh
      subscription, with 'retrying' until the server answers it. Does
      nothing unless the history failed. */
  retryHistory: () => {
    const watched = historyWatched
    if (!watched || PLANNER.historyFailure !== 'failed') return
    PLANNER.historyFailure = 'retrying'
    emit('comments')
    subscribeHistory(watched.task, watched.org)
  },

  /** Retry. A fresh subscription makes the server run the watched thread's
      failed query again (it never caches a failed run), and 'retrying'
      lasts until the server answers it. The comments on screen stay
      meanwhile. Does nothing unless the
      thread failed. */
  retryComments: () => {
    const org = watchedOrgOf()
    if (!watchedComments || !org || PLANNER.commentsFailure !== 'failed' || watchedGone()) return
    PLANNER.commentsFailure = 'retrying'
    // the new subscription has delivered nothing yet
    threadCurrent = false
    emit('comments')
    subscribeThread(watchedComments, org)
  },

  /** Loads the comments before the oldest loaded one in the watched thread
      (snapshot.commentsBefore, one page) and adds them above it. One load at
      a time. A failure shows as commentsEarlier 'failed', and calling this
      again retries. When the oldest loaded comment was deleted meanwhile, it
      is dropped and the load asks before the next one. Past the budget the
      store then lets go of the rows nearest the newest end, outside the
      live window (keepThread), and keeps the page and the row the window
      measures. Never throws. */
  loadEarlierComments: async (): Promise<void> => {
    const issueUuid = watchedComments
    const watchEpoch = commentsWatchEpoch
    const org = watchedOrgOf()
    if (!issueUuid || !org || commentsSnap === null || threadStart || earlierLoad === 'loading')
      return
    const current = () => watchedComments === issueUuid && commentsWatchEpoch === watchEpoch
    // the anchors may have changed too, so the thread paints again
    const show = (state: typeof earlierLoad) => {
      earlierLoad = state
      repaint({ thread: true })
    }
    startPress('earlier')
    show('loading')
    for (;;) {
      const first = olderComments[0] ?? commentsSnap?.[0]
      if (!first) return show('idle')
      let page: FunctionReturnType<typeof api.snapshot.commentsBefore>
      try {
        page = await convex.query(api.snapshot.commentsBefore, {
          org_id: org,
          issue_id: issueUuid,
          before: first.id,
        })
      } catch (e) {
        if (!current()) return
        // The one bad_request this query answers means `before` is no comment
        // now. Drop it, unless my own delete already did, and ask again before
        // the next one. Each pass drops a comment, so this ends.
        if (errData(e).code === 'bad_request') {
          dropComment(first.id)
          continue
        }
        console.error('[qivo] earlier comments failed to load:', e)
        return show('failed')
      }
      if (!current()) return
      // Added only above the comment the page was asked about. When the
      // thread started over from its live window meanwhile, the next click
      // asks again.
      if ((olderComments[0] ?? commentsSnap?.[0])?.id === first.id) {
        const known = new Set(
          [...olderComments, ...newerComments, ...(commentsSnap ?? [])].map((r) => r.id),
        )
        const added = anchor(page.comments.filter((r) => !known.has(r.id)))
        olderComments = [...added, ...olderComments]
        if (!page.earlier) threadStart = true
        for (const r of added) pressKeep.add(r.id)
        keepThread('earlier')
      }
      return show('idle')
    }
  },

  /** Loads the history before the oldest loaded row of the watched task
      (snapshot.historyBefore, one page) and adds it above. One load at a
      time, and only once the live page is delivered. An answer that comes
      after the history stopped or the task changed is dropped. A failure
      shows as historyEarlier 'failed', and calling this again retries.
      Past the budget the store then lets go of the rows nearest the
      newest end, outside the live page (keepThread), and keeps the page
      and the row the window measures. Never throws. */
  loadEarlierHistory: async (): Promise<void> => {
    const issueUuid = watchedComments
    const epoch = historyEpoch
    const org = watchedOrgOf()
    if (!issueUuid || !org || historySnap === null || historyStart || historyLoad === 'loading')
      return
    const current = () => watchedComments === issueUuid && historyEpoch === epoch
    const show = (state: typeof historyLoad) => {
      historyLoad = state
      repaint({ thread: true })
    }
    const before = historyNext
    if (!before) return
    startPress('earlier')
    show('loading')
    let page: FunctionReturnType<typeof api.snapshot.historyBefore>
    try {
      page = await convex.query(api.snapshot.historyBefore, {
        org_id: org,
        issue_id: issueUuid,
        before,
      })
    } catch (e) {
      if (!current()) return
      console.error('[qivo] earlier history failed to load:', e)
      return show('failed')
    }
    if (!current()) return
    // Added only above the row the page was asked about. When the history
    // started over from its live page meanwhile, the next click asks again.
    if (historyNext === before) {
      const known = new Set(
        [...olderEvents, ...newerEvents, ...(historySnap ?? [])].map((r) => r.id),
      )
      const added = anchor(page.events.filter((r) => !known.has(r.id)))
      olderEvents = [...added, ...olderEvents]
      historyNext = page.next
      if (!page.earlier) historyStart = true
      for (const r of added) pressKeep.add(r.id)
      keepThread('earlier')
    }
    show('idle')
  },

  /** Loads back comments the store let go between its two runs of the
      watched thread (Show newer comments): snapshot.commentsBefore with the
      watched task in its organization, before the 50th released id, or the
      first comment kept below the gap when fewer are released
      (lib/threadBudget.ts newerAnchor), and joins the page to the run above
      (joinNewer). A page that reaches no comment of that run and does not
      start the thread, which only comments past the server's page bytes
      make, reads on before its own first comment. An anchor the server
      calls no comment (bad_request) leaves the gap, or the run below it,
      and the read asks before its neighbour above, so the page still
      reaches the run. Any other failure shows as commentsNewer 'failed',
      and calling this again retries. One read at a time; an answer that
      comes after the task changed or the gap moved is dropped. Then the
      store lets go of the rows at the oldest end (keepThread). Never
      throws. */
  loadNewerComments: async (): Promise<void> => {
    const issueUuid = watchedComments
    const watchEpoch = commentsWatchEpoch
    const org = watchedOrgOf()
    if (!issueUuid || !org || commentsSnap === null || commentsGap === null) return
    if (newerLoad === 'loading') return
    startPress('newer')
    const ask = ++newerAsk
    const show = (state: typeof newerLoad) => {
      if (newerAsk !== ask) return
      newerLoad = state
      repaint({ thread: true })
    }
    show('loading')
    // the run above the gap and the gap's first id, which must stay as they
    // were for the pages to join (a refusal below moves the latter)
    const top = olderComments.at(-1)?.id
    let head = commentsGap[0]
    const mine = () =>
      watchedComments === issueUuid && commentsWatchEpoch === watchEpoch && newerAsk === ask
    const current = () =>
      mine() && commentsGap !== null && olderComments.at(-1)?.id === top && commentsGap[0] === head
    // an answer that came after the runs moved is dropped, and the row
    // offers the read again
    const dropped = () => {
      if (mine()) show('idle')
    }
    const below = () => (newerComments[0] ?? commentsSnap?.[0])?.id
    let before = newerAnchor(commentsGap, below())
    let from: string | undefined
    const pages: Row<'comments'>[] = []
    for (let reads = 0; before !== undefined && reads < 100; reads++) {
      let page: FunctionReturnType<typeof api.snapshot.commentsBefore>
      try {
        page = await convex.query(api.snapshot.commentsBefore, {
          org_id: org,
          issue_id: issueUuid,
          before,
        })
      } catch (e) {
        if (!current()) return dropped()
        if (errData(e).code !== 'bad_request' || pages.length || commentsGap === null) {
          console.error('[qivo] newer comments failed to load:', e)
          return show('failed')
        }
        // `before` is no comment now. It leaves the gap, or the run below
        // it, and the read asks before its neighbour above in the gap
        // (G[48] for G[49]), whose page still reaches the run above; a
        // first released id or a first row below asks by the rule again.
        const gone = before
        const at = commentsGap.indexOf(gone)
        if (at !== -1) {
          commentsGap = commentsGap.filter((id) => id !== gone)
          head = commentsGap[0]
        } else dropComment(gone)
        before = at > 0 ? commentsGap[at - 1] : newerAnchor(commentsGap, below())
        continue
      }
      if (!current()) return dropped()
      from ??= before
      pages.unshift(...anchor(page.comments))
      const joined = joinNewer(olderComments, commentsGap, from, pages, !page.earlier, false)
      if (joined.kind !== 'join') {
        before = page.comments[0]?.id
        continue
      }
      if (joined.gap === null) {
        olderComments = [...joined.older, ...newerComments]
        dropCommentsGap()
        newerAsk = ask
      } else {
        olderComments = joined.older
        commentsGap = joined.gap
      }
      if (joined.added.length === joined.older.length && !page.earlier) threadStart = true
      for (const r of joined.added) pressKeep.add(r.id)
      keepThread('newer')
      return show('idle')
    }
    if (current()) show(before === undefined ? 'idle' : 'failed')
    else dropped()
  },

  /** Loads back changes the store let go between its two runs of the
      watched task's history (Show newer activity), as loadNewerComments
      does for comments, through snapshot.historyBefore. A page that reaches
      no change of the run above and holds only released ids reads on from
      its `next`. One that holds a change the store never had without
      reaching that run, which a change in what the person may see makes,
      starts the history over from what it read, with nothing above it, so
      no gap is stitched across unproven (joinNewer `restart`). */
  loadNewerHistory: async (): Promise<void> => {
    const issueUuid = watchedComments
    const epoch = historyEpoch
    const org = watchedOrgOf()
    if (!issueUuid || !org || historySnap === null || historyGap === null) return
    if (historyNewerLoad === 'loading') return
    startPress('newer')
    const ask = ++historyNewerAsk
    const show = (state: typeof historyNewerLoad) => {
      if (historyNewerAsk !== ask) return
      historyNewerLoad = state
      repaint({ thread: true })
    }
    show('loading')
    const top = olderEvents.at(-1)?.id
    let head = historyGap[0]
    const mine = () =>
      watchedComments === issueUuid && historyEpoch === epoch && historyNewerAsk === ask
    const current = () =>
      mine() && historyGap !== null && olderEvents.at(-1)?.id === top && historyGap[0] === head
    const dropped = () => {
      if (mine()) show('idle')
    }
    const below = () => (newerEvents[0] ?? historySnap?.[0])?.id
    let before = newerAnchor(historyGap, below())
    let from: string | undefined
    const pages: Row<'activity_events'>[] = []
    // at most a read for every page of the gap and two more
    const most = Math.ceil(historyGap.length / 50) + 2
    for (let reads = 0; before !== undefined && reads < most; reads++) {
      let page: FunctionReturnType<typeof api.snapshot.historyBefore>
      try {
        page = await convex.query(api.snapshot.historyBefore, {
          org_id: org,
          issue_id: issueUuid,
          before,
        })
      } catch (e) {
        if (!current()) return dropped()
        if (errData(e).code !== 'bad_request' || pages.length || historyGap === null) {
          console.error('[qivo] newer history failed to load:', e)
          return show('failed')
        }
        // as for comments: the row leaves the gap or the run below it
        const gone = before
        const at = historyGap.indexOf(gone)
        if (at !== -1) {
          historyGap = historyGap.filter((id) => id !== gone)
          head = historyGap[0]
        } else newerEvents = newerEvents.filter((r) => r.id !== gone)
        before = at > 0 ? historyGap[at - 1] : newerAnchor(historyGap, below())
        continue
      }
      if (!current()) return dropped()
      from ??= before
      pages.unshift(...anchor(page.events))
      const joined = joinNewer(olderEvents, historyGap, from, pages, !page.earlier, true)
      if (joined.kind === 'short') {
        before = page.next ?? undefined
        continue
      }
      if (joined.kind === 'restart') break
      if (joined.gap === null) {
        olderEvents = [...joined.older, ...newerEvents]
        dropHistoryGap()
        historyNewerAsk = ask
      } else {
        olderEvents = joined.older
        historyGap = joined.gap
      }
      if (joined.added.length === joined.older.length && !page.earlier) {
        historyStart = true
        historyNext = null
      }
      for (const r of joined.added) pressKeep.add(r.id)
      keepThread('newer')
      return show('idle')
    }
    if (!current()) return dropped()
    // No page could be shown to meet the run above. The history starts over
    // from the run below the gap, with nothing above it, and Show earlier
    // activity reads on before its oldest row, so nothing is stitched across
    // a gap the server did not prove.
    historyEpoch++
    olderEvents = newerEvents
    apartEvents.clear()
    dropHistoryGap()
    historyNewerAsk = ask
    historyStart = false
    historyNext = (olderEvents[0] ?? historySnap?.[0])?.id ?? null
    historyLoad = 'idle'
    show('idle')
  },

  /** Registers the comment the window `owner` has open in its editor, or
      none, as the window's editingComment changes and with null when it
      unmounts. A release passes over such a comment and holds it apart
      (P.pinnedComments), so its editor and draft stay. Once no editor
      holds a comment held apart, it goes, and the store lets go of rows on
      an arrival's side (keepThread). Each window passes one object of its
      own, as for P.showHistory. */
  holdComment: (owner: object, id: string | null) => {
    const was = commentHolds.get(owner) ?? null
    if (was === id) return
    if (id === null) commentHolds.delete(owner)
    else commentHolds.set(owner, id)
    if (was === null || [...commentHolds.values()].includes(was)) return
    const pinned = pinnedComments.delete(was)
    if (keepThread('arrival') || pinned) repaint({ thread: true })
  },

  /** Reports the first comment or change on screen in the window `owner`,
      by its id, or null while the window shows the thread's newest end, as
      the reader scrolls. Every release keeps the rows around each place,
      and a comment or change that arrives past the budget lets go of rows
      on the side farther from the topmost window's place (keepThread).
      Called with no
      `first`, it drops the window's report, as on unmount. A window that
      never reported counts as at its newest end. */
  threadPlace: (owner: object, first?: string | null) => {
    if (first === undefined) threadPlaces.delete(owner)
    else threadPlaces.set(owner, first)
  },

  /* ---- Team sync (deviation #316) ----
     The page's one fact the snapshot lacks: when each open task was last
     commented on (api.teamSync.lastComments), for its "untouched" and
     "changed" marks. Subscribed only while the page is open, and only for
     `ownerIds`, the people whose cards it shows or shows next, most needed
     first. The server takes SYNC_OWNERS_MAX people a call and cuts an answer
     short past its task and byte budgets, so the people are asked in parts
     of SYNC_OWNERS_MAX, and a part whose answer comes back cut short is
     asked again as two halves, down to one person. Someone whose own answer
     is still cut short is listed in P.lastCommentsCut, which the page names
     so no card lacks its mark without a word. The page calls this with the
     home organization whenever they change, and follows the hidden-tab
     gate (lib/viewVisibility.ts) with `live`: false while the page or the
     tab is hidden, and on unmount, stops every part and keeps the marks it
     has; true asks again, the kept marks shown until every part has
     answered. Null, when the page leaves the kept pages or Done ends the
     sitting (P.releaseSync), stops the parts and empties the marks. No
     owners means no subscription. A new organization empties the marks; new
     owners in the same one keep the old marks until every part has
     answered, so stepping through the walk does not blank them. A part that
     fails shows no marks for its people until its subscription answers
     again. Nothing here is optimistic, so no paint gate is needed. */
  watchTeamSync: (orgId: string | null, ownerIds: readonly string[] = [], live = true) => {
    const owners = orgId ? [...new Set(ownerIds)] : []
    const key = owners.join(',')
    const paused = !!orgId && !live
    if (watchedSyncOrg === orgId && watchedSyncOwners === key && syncPaused === paused) return
    const watchEpoch = ++syncWatchEpoch
    syncFallback = PLANNER.lastComments
    stopSyncParts()
    watchedSyncOwners = key
    syncPaused = paused
    if (watchedSyncOrg !== orgId) {
      watchedSyncOrg = orgId
      syncFallback = new Map()
      PLANNER.lastComments = new Map()
      PLANNER.lastCommentsCut = []
      emit('teamSync')
    }
    if (paused || !orgId || !owners.length) return
    const publish = () => {
      const answered = syncParts.every((part) => part.rows !== null)
      const marks = new Map(answered ? [] : syncFallback)
      for (const part of syncParts) {
        for (const row of part.rows ?? []) {
          marks.set(row.issue_id, row.at === null ? null : Date.parse(row.at))
        }
      }
      PLANNER.lastComments = marks
      PLANNER.lastCommentsCut = syncParts
        .filter((part) => part.rows !== null && !part.complete)
        .flatMap((part) => part.owners)
      emit('teamSync')
    }
    const watch = (part: string[], at: number) => {
      // a stop asked before onUpdate returns (an answer delivered at once)
      // ends the subscription as soon as it exists
      let stopped = false
      let unsub: (() => void) | undefined
      const entry: SyncPart = {
        owners: part,
        unsub: () => {
          stopped = true
          unsub?.()
        },
        rows: null,
        complete: true,
      }
      syncParts.splice(at, 0, entry)
      unsub = convex.onUpdate(
        api.teamSync.lastComments,
        { org_id: orgId, owner_ids: part },
        (answer) => {
          if (syncWatchEpoch !== watchEpoch || !syncParts.includes(entry)) return
          if (!answer.complete && part.length > 1) {
            // cut short: ask again in halves, in the same place in the order
            const i = syncParts.indexOf(entry)
            entry.unsub()
            syncParts.splice(i, 1)
            const half = Math.ceil(part.length / 2)
            watch(part.slice(0, half), i)
            watch(part.slice(half), i + 1)
            return
          }
          entry.rows = answer.rows
          entry.complete = answer.complete
          publish()
        },
        (err) => {
          if (syncWatchEpoch !== watchEpoch || !syncParts.includes(entry)) return
          // fail closed to "nothing known" for this part's people, so none
          // of their cards claims untouched. The subscription stays, and its
          // next good answer brings their marks back.
          console.error('[qivo] team sync subscription failed:', err)
          entry.rows = []
          entry.complete = true
          // the marks kept from before cover this part's people too
          syncFallback = new Map()
          publish()
        },
      )
      if (stopped) unsub()
    }
    for (let i = 0; i < owners.length; i += SYNC_OWNERS_MAX) {
      watch(owners.slice(i, i + SYNC_OWNERS_MAX), syncParts.length)
    }
  },

  /** Record that a change was just made on page owner `person` (a walker
      of the meeting, often not me) through the Team sync page of
      organization `org`: the server stamps it by the shared sitting rule
      (convex/lib/teamSync.ts nextSyncStamp) and the agenda, which answers
      every walker's stamp, runs again and brings the new one, so nothing is
      painted. A person's first stamp carries the day their page was reading
      from (`first_since`), worked out from the agenda's stamp, so a first
      sitting that runs past midnight keeps its reading point. Only staff
      run a sync (the server's rule, asked the same positive way here), so
      anyone else sends nothing rather than earn a refusal. Never throws. */
  syncStamp: (person: Pick<SyncPerson, 'id' | 'stamp'>, org: string) => {
    const me = actorIn(org)
    if (!(me?.active && (me.orgRole === 'admin' || me.orgRole === 'user'))) return
    // the stamp follows an edit, which already said that editing is paused
    if (snapshotTrouble || savePause()) return
    const first_since =
      person.stamp === null
        ? firstSittingDay(Date.now(), rows.orgs.get(org)?.week_start ?? DEFAULT_WEEK_START)
        : undefined
    void send(api.teamSync.stamp, { org_id: org, profile_id: person.id, first_since }, 'none', {
      quietPause: true,
    })
  },

  /** Post a comment (issue uuid — modal-side, like addAttachment). Resolves
      whether the server saved it, so the caller keeps the draft until it
      did. A body the server would refuse after trimming (textRefusal), or
      any comment while edits are paused, is refused here with a toast,
      before the optimistic row. A server refusal, such as lost access, is
      toasted and its row taken away before the promise resolves false. A
      task the workspace does not hold takes the organization its window
      named (orgOfTask); without one the comment is refused. */
  addComment: (issueUuid: string, body: string): Promise<boolean> => {
    const org = orgOfTask(issueUuid)
    if (!org) return Promise.resolve(false)
    const text = trimMarkdown(body || '')
    if (!text || refuseText(LIMITS.comment, text) || refusePausedEdit())
      return Promise.resolve(false)
    const rec: Row<'comments'> = {
      id: crypto.randomUUID(),
      issue_id: issueUuid,
      author: profileIn(org),
      body: text,
      created_at: new Date().toISOString(), // ISO-Z, as the server stamps it
    }
    return send(
      api.comments.create,
      { org_id: org, id: rec.id, issue_id: issueUuid, body: text },
      {
        thread: {
          task: issueUuid,
          paint: () => {
            if (!rows.comments.has(rec.id)) rows.comments.set(rec.id, { ...rec })
          },
        },
      },
    )
  },

  /** Replaces a comment's body with `body`, trimmed, and stamps the edit.
      Resolves whether the server saved it, so the editor keeps the draft
      until it did; the same text resolves true without a write, and a
      missing comment or a blank body false. A body the server would refuse
      (textRefusal) is refused here with a toast, before the paint, even when
      it is the stored body. */
  updateComment: (
    id: string,
    body: string,
    opts: { seen?: string; keepDraft?: (shown: unknown) => boolean } = {},
  ): Promise<boolean> => {
    const rec = rows.comments.get(id)
    const text = trimMarkdown(body || '')
    if (!rec || !text || refuseText(LIMITS.comment, text)) return Promise.resolve(false)
    if (rec.body === text) return Promise.resolve(true)
    if (refusePausedEdit()) return Promise.resolve(false)
    // the task's organization, also for a task shown from its answer; the
    // home one only for a comment of a task neither held nor watched
    const org = orgOfTask(rec.issue_id) ?? HOME_ORG
    // the server stamps the profile I hold in the ISSUE's org (0081) — mirror
    // that optimistically, or a foreign edit would flash my home identity
    const edit = {
      body: text,
      edited_at: new Date().toISOString(),
      edited_by: profileIn(org) || CURRENT_USER,
    }
    return send(
      api.comments.update,
      { org_id: org, id, body: text },
      {
        thread: {
          task: rec.issue_id,
          paint: () => {
            const live = rows.comments.get(id)
            if (live) Object.assign(live, edit)
          },
        },
      },
      {
        about: { task: rec.issue_id },
        // the body the editor began from, which a delivery may have passed
        over: overOf('comments', rec, ['body'], opts.seen === undefined ? {} : { body: opts.seen }),
        keepDraft: opts.keepDraft,
        onError: (error) => {
          toastWriteError(error)
          // an older comment gets no delivery, so it is read again to show
          // the text that refused this edit
          if (errData(error).reason === FIELD_CHANGED && heldBeforeWindow(id))
            void refreshOlderComment(id)
        },
        // A comment older than the live window gets no delivery, so the saved
        // edit goes into the run that holds it, the truth the thread is built
        // from, or into the comment held apart for its editor.
        onOk: () => {
          acceptedCommentChanges.set(id, edit)
          patchHeldComment(id, edit)
        },
      },
    )
  },

  deleteComment: (id: string) => {
    const rec = rows.comments.get(id)
    if (!rec || refusePausedEdit()) return
    // as updateComment does for an edit
    void send(
      api.comments.remove,
      { org_id: orgOfTask(rec.issue_id) ?? HOME_ORG, id },
      {
        thread: {
          task: rec.issue_id,
          paint: () => {
            rows.comments.delete(id)
          },
        },
      },
      {
        about: { task: rec.issue_id },
        over: overOf('comments', rec, ['body']),
        notice: { deletes: true },
        onError: (error) => {
          toastWriteError(error)
          // as for an edit: an older comment is read again to show the
          // text that refused this delete
          if (errData(error).reason === FIELD_CHANGED && heldBeforeWindow(id))
            void refreshOlderComment(id)
        },
        onOk: () => {
          acceptedCommentChanges.set(id, null)
          patchHeldComment(id, null)
        },
      },
    )
  },

  /* ---- inbox messages (0074) ----
     Rows are created only by the server; the client's whole write surface is
     read_at (and delete). The Inbox acts on an ITEM, every message for one
     task, by its organization and task with the row's cutoff (readItem,
     unreadItem, removeItem, snoozeItem), and the bulk actions on every
     seat (markAllMessagesRead, deleteReadMessages). The store holds no
     message: each action's mark shows the Inbox's row at once
     (P.inboxMarks), and the badge follows the unread summary. */
  /** Marks the person's inbox item about task `task` in organization `org`
      read (messages.readItem), every unread message the server stored up
      to `through`, the item's newest _creationTime as inbox.item or a page
      row answered it, and answers whether it sent the read. The badge
      changes once the unread summary answers again. `quiet` refuses a paused read without a toast and leaves it
      out of what the notice counts, for the read that opening a task sends
      on its own (P.readOnOpen). Its read mark turns the Inbox's row read
      at once (P.inboxMarks). Once the server accepts it, a read of the
      watched task supersedes every Mark as unread or snooze that went out
      before it, accepted, waiting or failed, so their hold goes
      (holdWatched). A read on open the hold turned away then runs, as it
      does once a refusal frees the hold, and reads news that came past
      this read's cutoff, or sends nothing when the item holds no unread
      message. Later news on the task is read on open again, as the
      person's newest choice is read. A Mark as unread or snooze that went
      out after it is newer and holds while it waits or once accepted, and
      holds nothing once refused or failed. The read on open never frees
      it. */
  readItem: (
    target: { org: string; task: string; through: number },
    { quiet = false } = {},
  ): boolean => {
    const before = holdWrites
    return sendItemRead(target, quiet, () => {
      const watched = threadWatched
      if (watched?.task !== target.task || watched.org !== target.org) return
      const hold = itemHold
      hold.readThrough = Math.max(hold.readThrough, before)
      // the read superseded the unread choices before it, so a read on
      // open the hold turned away runs now, unless a newer choice still
      // holds, for news past this read's cutoff
      if (heldBack(hold) || !hold.keptBack) return
      hold.keptBack = false
      PLANNER.readOnOpen(target.task)
    })
  },
  /** The read on open of task `task`, which a window shows once it froze
      where its unread part starts. It reads the task's inbox item with the
      organization, the task and the `through` of its item answer
      (P.inboxItem), once that answer is ok and current with unread
      messages and no snooze. It sends that read with sendItemRead, never
      P.readItem, whose acceptance frees the hold below. Nothing goes out
      while the item loads, while the seat's items are building, after a
      failure, for no item, a read item or a snoozed one, or for a task the
      store does not watch. Once the person marked the task unread from
      this client, with Mark as unread, a snooze or its end, it sends
      nothing more until the thread changes or stops, or until a row's
      accepted Mark as read of the task frees the hold (P.readItem), so
      their choice holds while the task stays open, from the moment that
      write goes out. One the server refused or that failed holds nothing
      once answered. A read the hold turned away runs again once nothing
      holds, after a refusal, a failure or a row's accepted Mark as read
      (holdWatched, P.readItem). It sends each `through` once a visit of
      the watched task, so the Inbox pane and its pop-out send one read,
      and once more when the server confirmed that read and the item's
      answer, one that came after the read went out, still holds unread
      messages at the same `through`, as for a message whose mutation
      started before the read and committed after it. It checks that at
      the confirmation too, since Convex brings the answer that holds the
      read before the read's promise resolves, so the answer that came
      with it may hold such a message, and no later answer may come. A
      paused read is refused quietly and goes out once the pause ends, and
      a refusal by the server is not sent again for its `through`. While
      the page is hidden the item is not current (watchWindowVisibility),
      so news that arrives then stays unread, counted on every device,
      and the confirmation's and the hold's runs again send nothing
      either; the item's first answer after the page shows sends the read.
      This ended the read in a hidden tab that row 434 had kept. Answers
      whether it sent one. */
  readOnOpen: (task: string): boolean => {
    const shown = PLANNER.inboxItem
    if (!shown || shown.task !== task || shown.state !== 'ok' || !shown.current) return false
    // the person chose unread for this visit, or the write that does waits
    if (heldBack(itemHold)) {
      itemHold.keptBack = true
      return false
    }
    const item = shown.item
    if (!item || item.unread_count === 0 || item.snoozed_until !== null) return false
    const last = itemRead?.task === task && itemRead.org === shown.org ? itemRead : null
    if (last && item.through < last.through) return false
    const again = last !== null && item.through === last.through
    // the same `through` again only once, after the confirmation, for an
    // answer that came after the read went out
    if (
      last &&
      item.through === last.through &&
      (last.again || !last.confirmed || itemAnswers <= last.sent)
    )
      return false
    const read: NonNullable<typeof itemRead> = {
      task,
      org: shown.org,
      through: item.through,
      sent: itemAnswers,
      confirmed: false,
      again,
    }
    const sent = sendItemRead({ org: shown.org, task, through: item.through }, true, () => {
      if (itemRead !== read) return
      read.confirmed = true
      // the answer that came with the confirmation may still hold a
      // message committed after the read
      PLANNER.readOnOpen(task)
    })
    if (sent) itemRead = read
    return sent
  },
  /** Runs the unread summary again from a fresh subscription when its
      latest answer is a failure, as opening the Inbox does once a press,
      so the badge says it is loading until the answer arrives. */
  retryInboxSummary: () => {
    if (PLANNER.inboxSummary.state !== 'failed' || !parts?.rerunSide('summary')) return
    PLANNER.inboxSummary = { state: 'loading', answer: null, current: false }
    emit('inbox')
  },
  /* Mark every current notification read, including messages the
     workspace did not load and notifications in other organization seats.
     Each seat keeps the cutoff bulkReach answered at the press, so new
     arrivals stay unread (bulkInboxAction). The Inbox passes `ask`, so a
     long action waits for the keep-open notice, and the rows it shows,
     `shown`, so they turn read at once. */
  markAllMessagesRead: async (ask = false, shown: readonly ShownInboxRow[] = []): Promise<void> => {
    if (!PLANNER.canMarkAllRead) return
    await bulkInboxAction<FunctionReturnType<typeof api.messages.markAllRead>>(
      'read',
      ask,
      { ref: api.messages.markAllRead, count: (answer) => answer.marked },
      (seat, previous, onOk) =>
        sendAwaited(
          api.messages.markAllRead,
          { org_id: seat.org, before: previous?.before ?? seat.before },
          'none',
          { onOk },
        ),
      shown,
    )
  },
  /* Inbox cleanup spans every seat and the full server inbox, loaded or
     not. Each bounded batch selects current read rows, so unread arrivals
     and messages reopened on another device survive (bulkInboxAction).
     Completion means all writes settled. The Inbox passes `ask` and
     `shown`, as for markAllMessagesRead, so its read rows leave at once. */
  deleteReadMessages: async (ask = false, shown: readonly ShownInboxRow[] = []): Promise<void> => {
    if (!PLANNER.canRemoveRead) return
    await bulkInboxAction<FunctionReturnType<typeof api.messages.removeRead>>(
      'remove',
      ask,
      { ref: api.messages.removeRead, count: (answer) => answer.removed },
      (seat, _previous, onOk) =>
        sendAwaited(api.messages.removeRead, { org_id: seat.org }, 'none', { onOk }),
      shown,
    )
  },
  finishDisplayed: (save: boolean) => displayedAnswer?.(save),
  actOnDisplayed: async (
    action: BulkAction,
    shown: readonly (ShownInboxRow & { revision?: string })[],
  ): Promise<void> => {
    const ref = api.messages.actOnDisplayed
    if (bulkBusy(PLANNER.inboxBulk) || refusePausedWrite(ref)) return
    const selected = shown.filter((row) => !row.snoozed && (action === 'remove' || !row.read))
    const targets = selected.flatMap((row) =>
      row.revision ? [{ ...row, revision: row.revision }] : [],
    )
    if (targets.length !== selected.length) return toast(tr('refreshInbox'))
    if (!targets.length) return
    const epoch = storeEpoch
    const live = () => epoch === storeEpoch
    const seats = new Map<string, typeof targets>()
    for (const row of targets) {
      const group = seats.get(row.org)
      if (group) group.push(row)
      else seats.set(row.org, [row])
    }
    const lanes = [...seats.values()]
    const many = lanes.some((rows) => rows.length > 1)
    const long = roundsOf(lanes.map((lane) => lane.length)) > 1
    let bulk: InboxBulk = {
      action,
      displayed: targets.length,
      state: 'notice',
      long,
      why: many ? 'many' : long ? 'seats' : null,
      done: 0,
      seats: seats.size,
      seatsDone: 0,
      stops: [],
    }
    if (long) {
      if (!noticeHost?.prepare()) return
      const press = { host: noticeHost }
      asking = press
      setInboxBulk(bulk)
      const go = await new Promise<boolean>((resolve) => {
        noticeAnswer = resolve
      })
      if (!live() || asking !== press) return
      asking = null
      if (!go || refusePausedWrite(ref)) return setInboxBulk(null)
    }
    const marks = setInboxMarks(
      targets.map(({ org, task, through, revision }) => ({
        org,
        task,
        mark: {
          through,
          revision,
          ...(action === 'read' ? { read: true } : { removed: true as const }),
        },
      })),
    )
    const queued = new Map(targets.map((row, i) => [row, marks[i]]))
    const current = ({ org, task, mark }: MarkOf) =>
      inboxMarks.get(inboxMarkKey(org, task)) === mark
    let sent = 0
    const displayed = () => sent + [...queued.values()].filter(current).length
    countDisplayed = displayed
    const clearPending = () => {
      countDisplayed = null
      settleInboxMarks(marks, false)
    }
    setInboxBulk({ ...bulk, state: 'undo' })
    const save = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => displayedAnswer?.(true), 6000)
      displayedAnswer = (go) => {
        clearTimeout(timer)
        displayedAnswer = null
        resolve(go)
      }
    })
    if (!live()) return
    const remaining = displayed()
    if (!save || !remaining || refusePausedWrite(ref)) {
      clearPending()
      return setInboxBulk(null)
    }
    bulk = { ...bulk, displayed: remaining, state: 'running' }
    setInboxBulk(bulk)
    try {
      type Answer = { index: number; changed: boolean }
      const { pauseOf, reasonOf, getReason } = inboxRefusals()
      const ran = await runLanes<typeof targets, Answer>({
        lanes,
        pool: long ? LANE_POOL : undefined,
        live,
        send: async (lane, previous) => {
          const index = previous ? previous.index + 1 : 0
          const row = lane[index]
          const mark = queued.get(row)
          queued.delete(row)
          if (!mark || !current(mark)) return { index, changed: false }
          sent += 1
          const changed = await sendAwaited(
            api.messages.actOnDisplayed,
            {
              org_id: row.org,
              issue_id: row.task,
              through: row.through,
              revision: row.revision,
              action,
            },
            'none',
            { onOk: (accepted) => settleInboxMarks([mark], accepted) },
          )
          return { index, changed }
        },
        more: (lane, { index }) => index + 1 < lane.length,
        pauseOf,
        reasonOf,
        onAnswer: (lane, { index, changed }) => {
          bulk = {
            ...bulk,
            displayed: displayed(),
            done: bulk.done + Number(changed),
            seatsDone: bulk.seatsDone + Number(index === lane.length - 1),
          }
          setInboxBulk(bulk)
        },
      })
      if (!ran) return
      const total = displayed()
      clearPending()
      const left = total - bulk.done
      setInboxBulk({ ...bulk, displayed: total, state: left ? 'stopped' : 'finished' })
      const key = 'inbox-displayed'
      dropStopToast(key)
      const result = () => tr(action === 'read' ? 'markedRead' : 'removed', { count: bulk.done })
      if (left) {
        const [stop] = ran.stops
        const reason = stop
          ? getReason(stop.lane[0].org, stop.paused)
          : () => tr('notificationsChanged')
        showStopToast(key, () =>
          tr('unchanged', {
            result: result(),
            count: left,
            reason: reason(),
          }),
        )
      } else if (long && bulk.done) toast(result(), 'success')
    } catch (fault) {
      if (!live()) return
      clearPending()
      reportFault(fault)
      setInboxBulk(null)
      toast(tr('savingStopped'))
    }
  },
  /* The person's answer to the keep-open notice of the bulk action that
     waits for it (bulkInboxAction): true starts it, false sends nothing. A
     cancel ends the action's state at once, so the Inbox's buttons are back
     as the notice closes. */
  answerInboxNotice: (go: boolean) => {
    const answer = noticeAnswer
    noticeAnswer = null
    // a notice nothing waits on any more, after a fault, just closes
    if (!go && PLANNER.inboxBulk?.state === 'notice') setInboxBulk(null)
    answer?.(go)
  },
  /* Registers `host` as what shows the keep-open notice, while the Inbox
     shows (it calls this from an effect, which a kept Inbox's hiding ends).
     The answered function unregisters it, and a press it showed that still
     asks bulkReach or waits for its notice then ends as if cancelled, so
     none opens its notice in an Inbox shown again, with an old plan and
     cutoff. */
  hostInboxNotice: (host: NoticeHost) => {
    noticeHost = host
    return () => {
      if (noticeHost === host) noticeHost = null
      // the press this Inbox showed ends, asking or waiting for its notice
      if (asking?.host !== host) return
      asking = null
      const answer = noticeAnswer
      noticeAnswer = null
      setInboxBulk(null)
      answer?.(false)
    }
  },
  /** Marks the person's inbox item about task `task` in organization
      `org` unread (messages.unreadItem), every message of it, loaded or
      not, and answers whether it sent the write. An unread mark turns the
      Inbox's row, whose cutoff is `through`, unread at once (P.inboxMarks).
      On the watched
      task it holds off the read on open for the rest of the visit, unless
      the server refuses it or it fails (holdUnreadOfItem). The pause
      refuses it first, with no mark. */
  unreadItem: (target: { org: string; task: string; through: number }): boolean => {
    if (refusePausedWrite(api.messages.unreadItem)) return false
    const { org, task } = target
    const mark = setInboxMark(org, task, { through: target.through, read: false })
    void send(
      api.messages.unreadItem,
      { org_id: org, issue_id: task },
      'none',
      settlingMark(org, task, mark, holdUnreadOfItem(org, task)),
    )
    return true
  },
  /** Removes the person's inbox item about task `task` in organization
      `org` (messages.removeItem), every message the server stored up to
      `through`, the row's cutoff, loaded or not, and answers whether it
      sent the write. A message stored after it stays as the item's only
      one. A removed mark hides the Inbox's row at once (P.inboxMarks). The
      pause refuses it first, with no mark. */
  removeItem: (target: { org: string; task: string; through: number }): boolean => {
    if (refusePausedWrite(api.messages.removeItem)) return false
    const { org, task } = target
    const mark = setInboxMark(org, task, { through: target.through, removed: true })
    void send(
      api.messages.removeItem,
      { org_id: org, issue_id: task, through: target.through },
      'none',
      settlingMark(org, task, mark),
    )
    return true
  },
  /** Snoozes the person's inbox item about task `task` in organization
      `org` until the ISO instant `until`, or with null wakes it now
      (messages.snoozeItem), and answers whether it sent the write. Both
      leave it unread, as a reminder returns bold, and the timed return is
      the server's scheduled wake. A snooze mark shows the Inbox's row,
      whose cutoff is `through`, snoozed or woken at once (P.inboxMarks).
      On the watched task
      either holds off the read on open for the rest of the visit, unless
      the server refuses it or it fails (holdUnreadOfItem). The pause
      refuses it first, with no mark. */
  snoozeItem: (
    target: { org: string; task: string; through: number },
    until: string | null,
  ): boolean => {
    if (refusePausedWrite(api.messages.snoozeItem)) return false
    const { org, task } = target
    const mark = setInboxMark(org, task, { through: target.through, snoozedUntil: until })
    void send(
      api.messages.snoozeItem,
      { org_id: org, issue_id: task, until },
      'none',
      settlingMark(org, task, mark, holdUnreadOfItem(org, task)),
    )
    return true
  },
  /** Only accepted marks from this render can end. A later write on the
      same task may already have replaced one. */
  endInboxMarks: (marks: readonly InboxMark[]) => {
    const ended = new Set(marks.filter((mark) => mark.settled))
    if (!ended.size) return
    const remaining = new Map<string, InboxMark[]>()
    for (const [key, changes] of PLANNER.inboxConfirmed) {
      const kept = changes.filter((change) => !ended.has(change))
      if (kept.length) remaining.set(key, kept)
    }
    PLANNER.inboxConfirmed = remaining
    for (const [key, mark] of inboxMarks) if (ended.has(mark)) inboxMarks.delete(key)
    showInboxMarks()
  },

  /* How long this person keeps a message they have read (0110); null = for
     ever. Fans out across every seat of this login server-side (auth +
     address arms); the paint walks the auth arm, exactly as the old echo
     did — the delivery trues any invited-seat stragglers. Answers whether
     the change was sent. */
  setMessageRetention: (days: number | null): boolean => {
    const me = rows.profiles.get(CURRENT_USER)
    if (!me || refusePausedWrite(api.profiles.setMessageRetention)) return false
    const account = me.auth_user_id
    const view: View = {
      workspace: () =>
        rows.profiles
          .where((p) => !!p.auth_user_id && p.auth_user_id === account)
          .forEach((p) => {
            p.message_retention_days = days == null ? undefined : days
          }),
    }
    void send(api.profiles.setMessageRetention, { days }, view)
    return true
  },

  /* Account appearance stays separate from the navigation prefs blob and the
     planner snapshot. The app provider (AppearanceProvider.tsx) is its one
     caller. It applies it across every planner view and hands it to
     Preferences › Appearance, which reads no copy of its own. It watches on
     the live transport (lib/liveView.ts watchLive), outside the visibility
     gate, since the theme and background paint also a page shown again,
     with `seen` for the connection each answer came on and `sharing` for
     Try again. */
  watchAppearance: (
    take: (result: LiveResult<AppearancePreferences>, connection: number | null) => void,
    seen?: (connection: number) => void,
    sharing?: WatchSharing,
  ) => watchLive<AppearancePreferences>(api.appearance.get, {}, take, seen, sharing),
  setLanguage: (choice: FunctionArgs<typeof api.preferences.setLanguage>) =>
    sendAwaited(api.preferences.setLanguage, choice, 'none'),
  setAppearance: (preferences: Pick<AppearancePreferences, 'mode' | 'image_source'>) =>
    sendAwaited(api.appearance.save, preferences, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  setInboxFilters: (inbox_filters: NonNullable<AppearancePreferences['inbox_filters']>) =>
    sendAwaited(api.appearance.setInboxFilters, { inbox_filters }, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  setRoadmapHideBacklog: (hide: boolean) =>
    sendAwaited(api.appearance.setRoadmapHideBacklog, { roadmap_hide_backlog: hide }, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  /** Saves Hide Done in Roadmap for the account. The appearance watch, not
      this answer, owns what Settings and the Roadmap show. */
  setRoadmapHideDone: (hide: boolean) =>
    sendAwaited(api.appearance.setRoadmapHideDone, { roadmap_hide_done: hide }, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  setCollapseCodeBlocks: (collapse: boolean) =>
    sendAwaited(api.appearance.setCollapseCodeBlocks, { collapse_code_blocks: collapse }, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  /** Saves where the account's desktop alerts appear
      (notifications.setDelivery), which spends one change on the demo. It
      changes no local switch and asks for no permission, and the server's
      settings watch, not its answer, owns what the Notification delivery
      field shows. A refusal rejects with no toast of its own, for the field
      to word in one. */
  setNotificationDelivery: (delivery: Delivery) =>
    sendAwaited(api.notifications.setDelivery, { delivery }, 'none'),
  setNotificationPreference: (change: FunctionArgs<typeof api.notifications.setPreference>) =>
    send(api.notifications.setPreference, change, 'none'),
  removeAppearanceImage: () =>
    sendAwaited(api.appearance.removeCustom, {}, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  mintAppearanceImageUrl: async () => {
    const image = await convex.query(api.appearance.mintCustomUrl, {})
    return image
      ? {
          ...image,
          url: browserBackendUrl(image.url),
          preview_url: image.preview_url ? browserBackendUrl(image.preview_url) : null,
        }
      : null
  },
  uploadAppearanceImage: (file: File, signal: AbortSignal): Promise<AppearancePreferences> => {
    // the receiver's sentence for a file it refused, which says what to do
    let refused: string | undefined
    const pending = (async () => {
      const ticket = await sendAwaited(
        api.appearance.createUpload,
        { name: file.name, size: file.size },
        'none',
      )
      try {
        if (signal.aborted) throw new DOMException(tr('uploadCanceled'), 'AbortError')
        const response = await fetch(browserBackendUrl(ticket.upload_url), {
          method: 'POST',
          headers: { 'Content-Type': file.type },
          body: file,
          signal,
        })
        const result = await response.json()
        if (!response.ok) {
          refused = String(result?.error?.message || tr('imageUploadFailed'))
          throw new Error(refused)
        }
        return result as AppearancePreferences
      } catch (error) {
        await sendAwaited(
          api.appearance.cancelUpload,
          { ticket_id: ticket.ticket_id },
          'none',
        ).catch(() => {})
        throw error
      }
    })()
    // Leaving account settings cancels an in-flight upload, which is not a
    // failed preference save to report in the next screen.
    void pending.catch((error) => {
      if (signal.aborted) return
      if (refused) toast(asSentence(refused))
      else toastWriteError(error, false)
    })
    return pending
  },

  /* Your own name (0116) — renames EVERY seat this login holds. Awaited,
     never optimistic (refusable, and an optimistic write would be taken back
     in front of the person who made it); the server RETURNS the rule
     sentence rather than throwing it, and the snapshot delivery repaints
     every seat — no manual fan-out echo. Returns an error string, or null
     when it landed. `save.seen.name` is the name the field's draft began
     from, sent as the one seen, and `save.keepDraft` runs on a
     field_changed refusal (FieldSave). */
  setDisplayName: async (name: string, save: FieldSave = {}): Promise<string | null> => {
    const me = rows.profiles.get(CURRENT_USER)
    if (!me) return tr('signInRequired')
    // collapse runs of whitespace as well as trimming, exactly as the server
    // does, so what the field echoes back is what would be stored
    const next = cleanName(String(name ?? ''))
    if (!next) return tr('nameBlank')
    if (overText(LIMITS.personName, next)) return limitSentence(LIMITS.personName)
    if (next === me.name) return null
    let sentence: string | null
    const epoch = storeEpoch
    try {
      // the name this seat shows: another seat of the person may differ
      const seen = typeof save.seen?.name === 'string' ? save.seen.name : me.name
      const expected = { profile_id: me.id, name: seen }
      sentence = await sendAwaited(api.profiles.setDisplayName, { name: next, expected }, 'none')
    } catch (e) {
      console.error('[qivo] rename failed:', e)
      if (epoch === storeEpoch) keepAwaitedDraft(e, save, rows.profiles.get(me.id)?.name)
      if (errData(e).reason === FIELD_CHANGED) return keptFieldText(e)
      return refusedAsPaused(e) ? refusalPauseText(e) : tr('nameFailed')
    }
    if (sentence) return sentence.charAt(0).toUpperCase() + sentence.slice(1)
    return null
  },

  /* ---- agent keys (Settings → Organization → Users) ----
     An agent's key is its login (0100). Keys live outside the snapshot, so
     they are read on demand, once, and every mutator is AWAITED, since the
     secret exists only in createAgentKey's return value, minted in the
     browser, and the server keeps a SHA-256 and a display fingerprint,
     nothing more. */

  /** The keys of the agents of organization `orgId` among `agentIds`
      (tokens.agentKeys), each agent with its newest keys and `more`, or
      null when a read failed. One read, never subscribed, because machine
      auth stamps a key on every API call; ids go in calls of at most
      LIST_BATCH, together, and one failed call fails the answer. Each
      key's organization is recorded from `orgId`, so revoke and delete
      reach the agent's organization whether or not the store holds the
      agent. */
  agentKeys: async (
    orgId: string,
    agentIds: readonly string[],
  ): Promise<AgentKeysAnswer | null> => {
    const ids = [...new Set(agentIds)]
    if (ids.length === 0) return { agents: [] }
    const calls: string[][] = []
    for (let at = 0; at < ids.length; at += LIST_BATCH) calls.push(ids.slice(at, at + LIST_BATCH))
    let answers: AgentKeysAnswer[]
    try {
      answers = await Promise.all(
        calls.map((agent_ids) => convex.query(api.tokens.agentKeys, { org_id: orgId, agent_ids })),
      )
    } catch (e) {
      console.error('[qivo] agent key list failed:', e)
      return null
    }
    const agents = answers.flatMap((a) => a.agents)
    // revoke/delete take only the key id, and the wrapper needs the
    // AGENT's organization to pick the caller's seat
    for (const agent of agents) for (const k of agent.keys) agentKeyOrg.set(k.id, orgId)
    return { agents }
  },

  /** Mints an agent's key in the browser and stores only its hash. Returns
      the secret once, or null when it could not be made or the server refused
      it. It never throws, because both callers on the Users page recover
      only from null. */
  createAgentKey: withUpdateBlock(async (agentId: string, name: string) => {
    const agent = rows.profiles.get(agentId)
    const org = agent ? agent.org_id : HOME_ORG
    try {
      const { id, secret, hash } = await mintCredential('qva')
      await sendAwaited(
        api.tokens.createAgentKey,
        {
          org_id: org,
          id,
          agent_id: agentId,
          name,
          key_prefix: `${secret.slice(0, 7)}...${secret.slice(-5)}`,
          key_hash: hash,
        },
        'none',
      )
      agentKeyOrg.set(id, org)
      return { id, secret }
    } catch (e) {
      console.error('[qivo] agent key create failed:', e)
      return null
    }
  }),

  revokeAgentKey: async (id: string) => {
    // a paused revoke says why, beside the panel's own failure line
    if (refusePausedWrite(api.tokens.revokeAgentKey)) return false
    try {
      await sendAwaited(
        api.tokens.revokeAgentKey,
        { org_id: agentKeyOrg.get(id) || HOME_ORG, id },
        'none',
      )
      return true
    } catch (e) {
      console.error('[qivo] agent key revoke failed:', e)
      return false
    }
  },

  deleteAgentKey: async (id: string) => {
    if (refusePausedWrite(api.tokens.deleteAgentKey)) return false
    try {
      await sendAwaited(
        api.tokens.deleteAgentKey,
        { org_id: agentKeyOrg.get(id) || HOME_ORG, id },
        'none',
      )
      return true
    } catch (e) {
      console.error('[qivo] agent key delete failed:', e)
      return false
    }
  },

  /* ---- API access (Settings → Organization → API access) ----
     An admin's view of every credential in the home organization with its
     calls in one usage period, read on demand: the period list and figures,
     one page of credentials, and the people the person filter offers. Each
     API call changes the rows, so a subscription would re-render on every
     call. Each answers null when the read failed. */
  apiAccessSummary: async (period?: string) => {
    try {
      return await convex.query(api.apiAccess.summary, {
        org_id: HOME_ORG,
        ...(period === undefined ? {} : { period }),
      })
    } catch (e) {
      console.error('[qivo] API access summary failed:', e)
      return null
    }
  },

  /** One page of credentials for `args`: the period, the filters, the
      search and the cursor of the page's start (apiAccess.page). */
  apiAccessPage: async (args: ApiAccessPageArgs) => {
    try {
      return await convex.query(api.apiAccess.page, { org_id: HOME_ORG, ...args })
    } catch (e) {
      console.error('[qivo] API access page failed:', e)
      return null
    }
  },

  /** One batch of the people the person filter offers, matching `search`,
      from `cursor`, an earlier batch's `next`, or from the start. */
  apiAccessPeople: async (search: string, cursor: string | null) => {
    try {
      return await convex.query(api.apiAccess.people, {
        org_id: HOME_ORG,
        ...(search === '' ? {} : { search }),
        ...(cursor === null ? {} : { cursor }),
      })
    } catch (e) {
      console.error('[qivo] API access people failed:', e)
      return null
    }
  },

  /** The people Deleted items offers in organization `orgId` for Deleted
      by (`of` 'deleters') or Assigned to ('assignees'), matching `search`
      (deletedItems.people): only those who appear on a deleted item the
      seat sees, all at once in name order. Read once, never subscribed to
      and kept out of the workspace; null when the read failed. */
  deletedPeople: async (orgId: string, of: 'deleters' | 'assignees', search: string) => {
    try {
      return await convex.query(api.deletedItems.people, {
        org_id: orgId,
        of,
        ...(search === '' ? {} : { search }),
      })
    } catch (e) {
      console.error('[qivo] Deleted items people failed:', e)
      return null
    }
  },

  /** Revokes any credential in the home organization as its admin. Resolves
      whether the server accepted it; revoking one that is already revoked
      counts as accepted. */
  revokeApiCredential: async (table: ApiCredentialTable, id: string) => {
    if (refusePausedWrite(api.apiAccess.revoke)) return false
    try {
      await sendAwaited(api.apiAccess.revoke, { org_id: HOME_ORG, table, id }, 'none')
      return true
    } catch (e) {
      console.error('[qivo] API credential revoke failed:', e)
      return false
    }
  },

  /* ---- OAuth connections (self-service, separately listed from tokens) ---- */
  getOAuthConnectionContext: (oauthQuery: string) =>
    sendAwaited(api.oauthConnections.getContext, { oauth_query: oauthQuery }, 'none', {
      onError: (e) => toastWriteError(e, false),
    }),
  /** One batch of my connected apps (connectedApps.list), 25 at most,
      newest approval first, matching `search` when it is not empty and
      after `cursor`, an earlier batch's `next`, when given; null when the
      read failed. Read once a batch and never subscribed, because every
      call made with a connection stamps its last use. */
  connectedApps: async (
    search: string,
    cursor: string | null,
    scope?: Pick<FunctionArgs<typeof api.connectedApps.list>, 'agentId' | 'excludeAgentIds'>,
  ): Promise<ConnectedAppBatch | null> => {
    try {
      return await convex.query(api.connectedApps.list, {
        ...scope,
        ...(search === '' ? {} : { search }),
        ...(cursor === null ? {} : { cursor }),
      })
    } catch (e) {
      console.error('[qivo] connected apps list failed:', e)
      return null
    }
  },
  /** Deletes one of my connected apps. Resolves true once it is gone,
      including when the server no longer has it (a removal from the
      organization deletes that seat's connections). The caller shows any
      other refusal, so nothing is toasted here. */
  revokeOAuthConnection: async (id: string) => {
    if (refusePausedWrite(api.oauthConnections.revoke)) return false
    try {
      await sendAwaited(api.oauthConnections.revoke, { id }, 'none')
      return true
    } catch (e) {
      return errData(e).code === 'not_found'
    }
  },

  personalAgents: () => convex.query(api.personalAgents.list, { org_id: HOME_ORG }),
  agentPicture: (id: string): AgentPicture | undefined => {
    const known = profileCache.look(id, HOME_ORG)
    if (known.state !== 'face' || !known.face.picture_version) return
    const { avatar, portrait, default_portrait, picture_version, sample_avatar } = known.face
    return {
      id,
      avatar,
      portrait: portrait ?? null,
      ...(default_portrait !== undefined && { default_portrait }),
      picture_version,
      ...(sample_avatar && { sampleUrl: sampleAvatarUrl(sample_avatar) }),
    }
  },
  agentPictureUrl: ({ id, avatar, portrait, default_portrait, sampleUrl }: AgentPicture) =>
    avatar
      ? avatarSources.url(`avatar:${id}:${avatar}`)
      : agentPortraitUrl(id, portrait, sampleUrl, default_portrait),
  setAgentPicture: withUpdateBlock(
    async (
      agent: AgentPicture,
      next: { prepared: File } | number | null,
    ): Promise<string | null> => {
      const org_id = HOME_ORG
      const expected_version = agent.picture_version
      try {
        let picture: Id<'_storage'> | number | null
        if (next === null) picture = null
        else if (typeof next === 'number') picture = next
        else {
          const result = await uploadAvatar(agent.id, {
            prepared: next.prepared,
            agentOrgId: org_id,
          })
          if (result.error !== undefined) return result.error
          picture = result.stored
        }
        await sendAwaited(
          api.files.setAgentPicture,
          { org_id, agent_id: agent.id, expected_version, picture },
          'none',
        )
        return null
      } catch (e) {
        return avatarErrorText(e, tr('avatarFailed'))
      }
    },
  ),
  createPersonalAgent: (name: string) =>
    sendAwaited(api.personalAgents.create, { org_id: HOME_ORG, name }, 'none'),
  renamePersonalAgent: (agent_id: string, name: string) =>
    sendAwaited(api.personalAgents.rename, { org_id: HOME_ORG, agent_id, name }, 'none'),
  retirePersonalAgent: (agent_id: string) =>
    sendAwaited(api.personalAgents.retire, { org_id: HOME_ORG, agent_id }, 'none'),
  createPersonalAgentKey: withUpdateBlock(async (agent_id: string, name: string) => {
    const org_id = HOME_ORG
    const { id, secret, hash } = await mintCredential('qva')
    await sendAwaited(
      api.personalAgents.createKey,
      {
        org_id,
        agent_id,
        id,
        name,
        key_hash: hash,
        key_prefix: `${secret.slice(0, 7)}...${secret.slice(-5)}`,
      },
      'none',
    )
    return secret
  }),
  revokePersonalAgentKey: (agent_id: string, id: string) =>
    sendAwaited(api.personalAgents.revokeKey, { org_id: HOME_ORG, agent_id, id }, 'none'),

  /* ---- personal MCP tokens (Settings → Account → MCP access) ----
     Read a batch at a time on demand, as the connected apps are. The owner
     manages their own tokens here (authedMutations, no org_id) and nothing
     narrates; an organization admin can also list and revoke them on API
     access (apiAccessPage above). */

  /** One batch of my personal tokens across my seats
      (tokens.personalTokens), 25 at most, newest first, matching `search`
      when it is not empty and after `cursor`, an earlier batch's `next`,
      when given; null when the read failed. Read once a batch and never
      subscribed, because machine auth stamps a token's last use on every
      call made with it. */
  personalTokens: async (
    search: string,
    cursor: string | null,
  ): Promise<PersonalTokenBatch | null> => {
    try {
      return await convex.query(api.tokens.personalTokens, {
        ...(search === '' ? {} : { search }),
        ...(cursor === null ? {} : { cursor }),
      })
    } catch (e) {
      console.error('[qivo] personal token list failed:', e)
      return null
    }
  },

  /** Mints a personal token in the browser and stores only its hash. Returns
      the secret once, or null when it could not be made or the server refused
      it. It never throws, because the New token dialog recovers only from
      null. crypto.subtle and randomUUID are missing outside a secure context. */
  createMcpToken: withUpdateBlock(async (name: string, { access, expiresAt }: McpTokenChoice) => {
    try {
      const { id, secret, hash } = await mintCredential('qvt')
      await sendAwaited(
        api.tokens.createMcpToken,
        {
          id,
          profile_id: CURRENT_USER,
          name,
          token_prefix: secret.slice(0, 11),
          token_hash: hash,
          access,
          ...(expiresAt === undefined ? {} : { expires_at: expiresAt }),
        },
        'none',
      )
      return { id, secret }
    } catch (e) {
      console.error('[qivo] mcp token create failed:', e)
      return null
    }
  }),

  revokeMcpToken: async (id: string) => {
    if (refusePausedWrite(api.tokens.revokeMcpToken)) return false
    try {
      await sendAwaited(api.tokens.revokeMcpToken, { id }, 'none')
      return true
    } catch (e) {
      console.error('[qivo] mcp token revoke failed:', e)
      return false
    }
  },

  deleteMcpToken: async (id: string) => {
    if (refusePausedWrite(api.tokens.deleteMcpToken)) return false
    try {
      await sendAwaited(api.tokens.deleteMcpToken, { id }, 'none')
      return true
    } catch (e) {
      console.error('[qivo] mcp token delete failed:', e)
      return false
    }
  },

  /** Creates a project or sub-project and returns its uuid. It paints
      nothing, since the workspace holds no project: the sidebar, Settings
      and the views show it once their reads hold it. `onSaved` runs once
      the server has stored it, with the create's answer (its id, number
      and key: the server keeps `p.key` while it is free, else the first
      free candidate of the name, model/projects.ts allocateKey) and the
      organization the create went to. `onRefused` runs after the refusal
      toast with the changed or unavailable selection, if any.
      `shown` is the organization the dialog
      that read the parent from the server showed it in (ProjectShown), or
      for a top-level project the home organization's; without it a
      sub-project's organization is the project cache's parent's, else the
      home organization. The caller's seat there is the lead when `p.lead`
      names none. It sends no sort_order, so the server places the project
      after every sibling (convex/model/projects.ts nextSiblingPlace). An
      organization the workspace has no row for sends nothing and says so
      in a toast. */
  addProject: (
    p: NewProjectInput,
    onSaved?: (created: ProjectCreated) => void,
    onRefused?: (changedRecipient?: ProjectRecipientRefusal) => void,
    shown?: ProjectShown,
  ) => {
    const { type, name } = p
    const what = () => tr(type === 'meta' ? 'projectNamed' : 'subprojectNamed', { name })
    const orgId = shown?.orgId || (p.parent ? orgOfProject(p.parent) : '') || HOME_ORG
    const orgRow = rows.orgs.get(orgId)
    if (!orgRow) {
      window.showToast?.(tr('createNotLoaded', { label: what() }), 'error')
      return
    }
    if (refusePausedEdit()) return
    const uuid = crypto.randomUUID()
    const lead = p.lead || profileIn(orgId)
    let created: ProjectCreated | null = null
    // ONE mutation carries row + access map; the follow-up grant upsert died
    const sent = send(
      api.projects.create,
      {
        org_id: orgId,
        id: uuid,
        type: p.type,
        parent_id: p.type === 'meta' ? null : p.parent,
        key: p.key,
        name: p.name,
        lead_id: lead,
        description: p.description || '',
        track_delay: true,
        access: p.access || {},
        team_access: p.teamAccess,
        expected_recipients: p.expectedRecipients,
      },
      {},
      {
        keep: (answer) => {
          created = { id: uuid, org: orgId, num: answer.num, key: answer.key }
          return {}
        },
        onError: (error) => {
          toastCreateProjectError(error, what())
          const { changed_recipient: id, reason, recipient_changed } = errData(error)
          const unavailable = reason === 'recipient_unavailable'
          const recipientChanged = !unavailable || recipient_changed === true
          onRefused?.(id ? { id, unavailable, recipientChanged } : undefined)
        },
      },
    )
    // once the server stored it, with its number and key
    if (onSaved)
      void sent.then((ok) => {
        if (ok && created) onSaved(created)
      })
    return uuid
  },

  /* Sends a change of a project's settings. Resolves true when the server
     accepts it or nothing needed sending, false when there is no page to
     send it for or the server refused it (toasted). Access changes one
     grant at a time (setProjectAccess, setProjectTeamAccess, removeAccess).
     `save` is a settings field's draft (FieldSave). `shown` is the project
     as a page that read it from the server showed it (ProjectShown): the
     write goes to its organization with `expected` from `save.seen`, which
     must hold every field the patch changes. It paints nothing, since the
     workspace holds no project; the page's own read and the project
     cache's next answer show the change. Without `shown` it sends nothing
     and resolves false. */
  updateProject: (
    id: string,
    patch: ProjectPatch,
    save: FieldSave = {},
    shown?: ProjectShown & { expectedRecipient?: string | null },
  ): Promise<boolean> => {
    if (!shown) {
      console.error('[qivo] a project change needs the page that showed the project')
      return Promise.resolve(false)
    }
    if (refusePausedEdit()) return Promise.resolve(false)
    if ('name' in patch && refuseOver(LIMITS.projectName, patch.name ?? ''))
      return Promise.resolve(false)
    if ('description' in patch && refuseOver(LIMITS.projectDescription, patch.description ?? ''))
      return Promise.resolve(false)
    const wire: FunctionArgs<typeof api.projects.update>['patch'] = {}
    if ('name' in patch) wire.name = patch.name
    if ('lead' in patch) wire.lead_id = patch.lead || null
    if ('description' in patch) wire.description = patch.description || ''
    if ('key' in patch) wire.key = patch.key
    if ('trackDelay' in patch) wire.track_delay = !!patch.trackDelay
    if ('reviewHours' in patch) wire.review_hours = patch.reviewHours ?? null
    if (!Object.keys(wire).length) return Promise.resolve(true)
    const fields: string[] = []
    if ('name' in patch) fields.push('name')
    if ('lead' in patch) fields.push('lead_id')
    if ('description' in patch) fields.push('description')
    if ('key' in patch) fields.push('key')
    if ('trackDelay' in patch) fields.push('track_delay')
    if ('reviewHours' in patch) fields.push('review_hours')
    // the values the page showed are the write's expected values
    const over = overOf('projects', { id }, fields, save.seen)
    return send(
      api.projects.update,
      { org_id: shown.orgId, id, patch: wire, expected_recipient: shown.expectedRecipient },
      {},
      { over, ...fieldSendOptions(save) },
    )
  },

  /* Archive a project (0106) in the organization the page that showed it
     named (ProjectShown). The server cascade carries the active subs on the
     parent's own stamp. The workspace holds no project, so it paints only
     the milestone reads, which hide the project's milestones at once, and
     the tasks of the project leave the views with their next answers.
     Without `shown` it sends nothing. */
  archiveProject: (id: string, shown?: ProjectShown) => {
    if (!shown || refusePausedEdit()) return
    const view: View = {
      // milestones sit on top-level projects, so a sub-project's archive
      // takes none from the milestone reads
      milestones: hideProjectMilestones(id),
    }
    void send(api.projects.archive, { org_id: shown.orgId, id }, view)
  },

  /** Restore an archived project. Awaited rather than optimistic: its tasks
      are not in this client at all, and the snapshot pulls them back in
      reactively. Resolves false when the write was refused (toasted).
      `shown` names the organization a page that read the project from the
      server showed it in (ProjectShown, as Archived projects reads it).
      Without it it sends nothing and resolves false. */
  unarchiveProject: async (id: string, shown?: ProjectShown): Promise<boolean> => {
    const org = shown?.orgId
    if (!org) return false
    try {
      await sendAwaited(api.projects.unarchive, { org_id: org, id }, 'none')
    } catch (e) {
      console.error('[qivo] restore failed:', e)
      toast(restoreErrorText(e))
      return false
    }
    return true
  },

  /** What archiving or deleting a project takes along, for its Archive or
      delete window: the sub-projects, archived ones included, and the tasks
      of the whole tree, archived ones included (the server stops counting
      past 5,000 and says so with `more`). Asked only when the window opens,
      because only the project's lead may read it. Null when refused or
      unreachable, and without `shown`, the organization the page that
      showed the project named (ProjectShown). */
  projectRemovalSummary: async (
    id: string,
    shown?: ProjectShown,
  ): Promise<ProjectRemovalSummary | null> => {
    const org = shown?.orgId
    if (!org) return null
    try {
      return await convex.query(api.projects.removalSummary, { org_id: org, id })
    } catch (e) {
      console.error('[qivo] removal summary failed:', e)
      return null
    }
  },

  /** Restore Deleted items (Settings, Deleted items). Awaited, never
      optimistic: the work comes back through the snapshot, and the page's
      list drops the items as the server does. Runs on the shared runner
      (runDeletedItems), per organization, 25 ids a call, its progress in
      P.deletedAction, and refuses at once while another restore or Delete
      now runs. `bulk` marks every call as part of a restore of several
      items, so that a call left with one task item sends no Restored
      notice; a single row's Restore leaves it out. A deferred item is sent
      again once its project is back, also after the page is left. Toasts
      only for an action of more than one round, which may end while the
      page is gone; the page words every other outcome. */
  restoreDeletedItems: (
    items: readonly DeletedTarget[],
    { bulk = false }: { bulk?: boolean } = {},
  ): Promise<DeletedItemsOutcome<RestoreRefusal>> =>
    runDeletedItems(items, RESTORE_CALLS(bulk), { bulk }),

  /** Delete now, where an organization admin deletes Deleted items for good.
      Awaited like restoreDeletedItems, on the same runner, and never toasts
      for an action of one round either. */
  purgeDeletedItems: (
    items: readonly DeletedTarget[],
  ): Promise<DeletedItemsOutcome<PurgeRefusal>> => runDeletedItems(items, PURGE_CALLS),

  /* Move a project, its sub-projects and every task in them to Deleted
     items. Awaited, as the Archive or delete window asks. Nothing changes
     here until the server accepts, so a refusal (toasted) leaves the project
     and the window in place. `reason` is shown in Deleted items. Resolves
     whether the server deleted it. `shown` names the organization the page
     that showed the project named (ProjectShown); without it it sends
     nothing and resolves false. Once accepted it hides the project's
     milestones from the milestone reads; the views drop its tasks with
     their next answers. */
  removeProject: (id: string, reason?: string, shown?: ProjectShown): Promise<boolean> => {
    const org = shown?.orgId
    if (!org || refusePausedEdit()) return Promise.resolve(false)
    const text = (reason || '').trim()
    const epoch = storeEpoch
    return sendAwaited(
      api.projects.deleteDeep,
      { org_id: org, id, ...(text ? { reason: text } : {}) },
      'none',
      { keep: () => ({ milestones: hideProjectMilestones(id) }) },
    ).then(
      () => true,
      (error) => {
        console.error('[qivo] project delete failed:', error)
        // it painted nothing, so a refusal has nothing to revert
        if (epoch === storeEpoch) toastWriteError(error, false)
        return false
      },
    )
  },

  /* Organization settings — the old six independent UPDATEs fold into ONE
     patch mutation. A name or number outside its limit is refused here with
     the limit's sentence, never clamped. Narrates nothing, name included. Resolves whether
     the server saved the change: false without sending when it refused the
     change first (toasted) or there is no home organization here, and false
     after a refusal, which is toasted and taken back. A refused first day
     of the week (WEEK_START_REFUSALS) names the projects, dates and weeks
     to change, so its toast stays until the person closes it or chooses a
     day again. `save` is a settings field's draft (FieldSave). */
  setOrg: (patch: OrgPatch, save: FieldSave = {}): Promise<boolean> => {
    const org = homeRow()
    // before the pause check, so a choice made while paused takes it away too
    if ('weekStart' in patch) window.dismissToast?.(WEEK_START_TOAST)
    if (!org || refusePausedEdit()) return Promise.resolve(false)
    if ('name' in patch && refuseOver(LIMITS.orgName, patch.name ?? ''))
      return Promise.resolve(false)
    if (
      'defaultPlannableHours' in patch &&
      refuseOutside(LIMITS.plannableHours, Number(patch.defaultPlannableHours))
    )
      return Promise.resolve(false)
    if (
      'maxAttachmentMb' in patch &&
      refuseOutside(LIMITS.attachmentLimit, Number(patch.maxAttachmentMb))
    )
      return Promise.resolve(false)
    const wire: FunctionArgs<typeof api.orgs.update>['patch'] = {}
    if ('name' in patch) wire.name = patch.name
    if ('dateFormat' in patch && DATE_FORMATS.includes(patch.dateFormat))
      wire.date_format = patch.dateFormat
    if (
      'weekStart' in patch &&
      Number.isInteger(patch.weekStart) &&
      patch.weekStart >= 0 &&
      patch.weekStart <= 6
    )
      wire.week_start = patch.weekStart
    if ('weekOneRule' in patch && (WEEK_ONE_RULES as readonly string[]).includes(patch.weekOneRule))
      wire.week_one_rule = patch.weekOneRule
    if ('defaultPlannableHours' in patch)
      wire.default_plannable_hours = Number(patch.defaultPlannableHours)
    if ('maxAttachmentMb' in patch) wire.max_attachment_mb = Number(patch.maxAttachmentMb)
    if ('projectCreators' in patch && isProjectCreators(patch.projectCreators))
      wire.project_creators = patch.projectCreators
    if (!Object.keys(wire).length) return Promise.resolve(true)
    const orgId = org.id
    const weekStart = 'week_start' in wire
    // the rebuild re-anchors the grid when the week settings moved
    const view: View = {
      workspace: () => {
        const live = rows.orgs.get(orgId)
        if (live) Object.assign(live, wire)
      },
    }
    // the field shows the default limit for an organization that stores
    // none (shapeOrg), so a limit seen that reads as the stored one is it
    const seen = { ...save.seen }
    if (seen.max_attachment_mb === (org.max_attachment_mb ?? LIMITS.attachmentSize.max))
      seen.max_attachment_mb = org.max_attachment_mb
    return send(api.orgs.update, { org_id: orgId, patch: wire }, view, {
      over: overOf('organizations', org, Object.keys(wire), seen),
      ...fieldSendOptions(save),
      ...(weekStart && {
        onError: (error: unknown) => {
          const d = errData(error)
          if (d.message && weekStartRefusal(d))
            window.showToast?.(asSentence(String(d.message)), 'error', {
              sticky: true,
              key: WEEK_START_TOAST,
            })
          else toastWriteError(error)
        },
      }),
    })
  },

  /** Change the organization's address — the first segment under /app/.
      Returns an error string, or null when it landed. AWAITED, never
      optimistic: the slug is the one organization column whose local value
      IS an address, so an optimistic write would move the address bar to a
      slug the server never accepted. The refusal taxonomy — taken /
      reserved / malformed — survives as sentences via ConvexError
      {code:'conflict', reason}; the FORMAT rule is mirrored here so the
      obvious typo answers without a round trip. `save.seen.slug` is the
      address the field's draft began from, sent as the one seen, and
      `save.keepDraft` runs on a field_changed refusal (FieldSave). */
  setOrgSlug: async (next: string, save: FieldSave = {}): Promise<string | null> => {
    const org = homeRow()
    if (!org) return tr('addressMembership')
    const slug = String(next || '')
      .trim()
      .toLowerCase()
    if (!slug) return tr('addressEmpty')
    if (slug === org.slug) return null
    if (overText(LIMITS.slug, slug) || !SLUG_SHAPE.test(slug)) return limitSentence(LIMITS.slug)
    const orgId = org.id
    const seen = typeof save.seen?.slug === 'string' ? save.seen.slug : org.slug
    const epoch = storeEpoch
    try {
      // the accepted address paints now, so the address-bar sync moves now
      // rather than a delivery later
      await sendAwaited(
        api.orgs.setSlug,
        { org_id: orgId, slug, expected: { slug: seen } },
        'none',
        {
          keep: () => ({
            workspace: () => {
              const live = rows.orgs.get(orgId)
              if (live) live.slug = slug
            },
          }),
        },
      )
    } catch (e) {
      console.error('[qivo] slug change failed:', e)
      if (epoch === storeEpoch) keepAwaitedDraft(e, save, rows.orgs.get(orgId)?.slug)
      return slugErrorText(e)
    }
    return null
  },

  /** Creates a team of the home organization and resolves whether the
      server created it. Resolves false without sending when it refused the
      change first (toasted), and false after a refusal, which is toasted.
      It paints nothing: the workspace holds only the signed-in person's own
      teams, and a new team has no member, so Settings › Teams keeps the
      team it created in view from what it sent until a batch lists it.
      `uuid` is the new team's id, a fresh one unless the caller passes its
      own, as that page does. */
  addTeam: (name: string, uuid: string = crypto.randomUUID()): Promise<boolean> => {
    const org = homeRow()
    if (!org || !String(name || '').trim() || refusePausedEdit()) return Promise.resolve(false)
    return send(api.teams.create, { org_id: org.id, id: uuid, name }, 'none')
  },

  /** Sends `patch` to team `id` as the page showed it (`shown`, TeamShown):
      to its organization, with the name the page showed as `expected`
      under the draft's `save.seen`, whether or not the store holds the
      team, and paints only where it does. Resolves whether the server saved
      it, false without sending when it refused the change first (toasted),
      and false after a refusal, which is toasted and taken back. */
  updateTeam: (
    id: string,
    patch: TeamPatch,
    save: FieldSave,
    shown: TeamShown,
  ): Promise<boolean> => {
    if (refusePausedEdit()) return Promise.resolve(false)
    if ('name' in patch && refuseOver(LIMITS.teamName, patch.name ?? ''))
      return Promise.resolve(false)
    const wire: FunctionArgs<typeof api.teams.update>['patch'] = {}
    if ('name' in patch) wire.name = patch.name
    if ('trackDelayDefault' in patch) wire.track_delay_default = !!patch.trackDelayDefault
    if (!Object.keys(wire).length) return Promise.resolve(true)
    const view: View = {
      workspace: () => {
        const live = rows.teams.get(id)
        if (live) Object.assign(live, wire)
      },
    }
    // the page shows no default of a team's delay setting, so only a name
    // goes out with an expected value
    const checked = Object.keys(wire).filter((key) => key === 'name')
    return send(
      api.teams.update,
      { org_id: shown.orgId, id, patch: wire },
      rows.teams.has(id) ? view : {},
      {
        ...(checked.length
          ? { over: overOf('teams', { id }, checked, { name: shown.name, ...save.seen }) }
          : {}),
        ...fieldSendOptions(save),
      },
    )
  },

  /* --- team membership (managed in Team settings) ------------------------- */
  /** Resolves whether the server added the membership. Resolves false
      without sending for a membership the store holds already or a paused
      change (toasted), and false after a refusal, which is toasted and
      taken back. It goes to the organization the page showed (`shown`),
      whether or not the store holds the team, and paints only a membership
      of the signed-in person's own, the one kind the root part sends. A
      team's page keeps the added member in view from the picker's row
      until its list holds them, and asks the list whether it passed their
      place only once this resolved. */
  addTeamMember: (
    teamId: string,
    uid: string,
    shown: { orgId: string; expectedRecipient?: string | null },
  ): Promise<boolean> => {
    if (rows.teamMembers.some((m) => m.team_id === teamId && m.profile_id === uid))
      return Promise.resolve(false)
    if (refusePausedEdit()) return Promise.resolve(false)
    // the server always inserts a plain member; leadership is its own verb
    const view: View = {
      workspace: () => {
        if (!rows.teams.has(teamId) || !rows.profiles.has(uid)) return
        if (rows.teamMembers.some((m) => m.team_id === teamId && m.profile_id === uid)) return
        rows.teamMembers.push({ team_id: teamId, profile_id: uid, is_leader: false })
      },
    }
    return send(
      api.teams.addMember,
      {
        org_id: shown.orgId,
        team_id: teamId,
        profile_id: uid,
        expected_recipient: shown.expectedRecipient,
      },
      view,
    )
  },

  /** Makes member `uid` of team `teamId` a leader or not, as the page
      showed them (`shown`, MemberShown): nothing when the page already
      showed them so, else to the page's organization, painting only where
      the store holds the membership. Answers whether the server accepted
      it, or undefined when nothing was sent. */
  setTeamLeader: (
    teamId: string,
    uid: string,
    isLeader: boolean,
    shown: MemberShown,
  ): Promise<boolean> | undefined => {
    if (shown.isLeader === isLeader || refusePausedEdit()) return undefined
    const view: View = {
      workspace: () => {
        const live = rows.teamMembers.find((m) => m.team_id === teamId && m.profile_id === uid)
        if (live) live.is_leader = isLeader
      },
    }
    return send(
      api.teams.setLeader,
      {
        org_id: shown.orgId,
        team_id: teamId,
        profile_id: uid,
        is_leader: isLeader,
        expected_recipient: shown.expectedRecipient,
      },
      view,
    )
  },

  /** Adds a person or an agent to the home organization. Answers null when
      a client rule refused it first (toasted): a person's address must
      look valid, a name fit LIMITS.personName and hours, when given,
      LIMITS.plannableHours. An agent's hours are never sent. Else it answers the new
      person as the page showed them (`row`, from what it sent, with a color
      from the new id) and whether the server created them (`saved`),
      after a refusal, such as an address that already has a seat, which
      the server checks over the whole organization, false and toasted with
      the server's sentence. `teamGone` answers, with `saved`, whether the
      refusal was that a chosen team is gone (CHOSEN_TEAM_GONE). It paints
      nothing: the workspace holds only the signed-in person's own seats, so
      Settings › Users keeps the added row from `row` until a page holds
      them. */
  addUser: (
    rec: NewUserInput,
  ): {
    id: string
    row: AddedPerson
    saved: Promise<boolean>
    teamGone: Promise<boolean>
  } | null => {
    const org = homeRow()
    if (!org || refusePausedEdit()) return null
    // A person's address is REQUIRED (0104) — it is what their login is
    // matched against when they claim the seat. An agent's is always null;
    // its login is a key. Refusing here is only so the caller hears WHY.
    const isAgent = rec.kind === 'agent'
    const email = isAgent ? null : normalizeEmail(rec.email)
    if (!isAgent && !PLANNER.emailLooksValid(email)) {
      toast(emailRefusal(rec.email))
      return null
    }
    // the SAME rule the server applies on a rename (0116), so a person's
    // initials do not silently change shape the first time they rename, and
    // the cap counts the name as stored
    const name = cleanName(String(rec.name ?? ''))
    if (refuseOver(LIMITS.personName, name)) return null
    const hours = isAgent ? undefined : rec.plannableHours
    if (hours !== undefined && refuseOutside(LIMITS.plannableHours, hours)) return null
    const uuid = crypto.randomUUID()
    const orgRole = rec.orgRole === 'viewer' ? 'viewer' : isAgent ? 'user' : rec.orgRole || 'user'
    const color = avatarColorFor(uuid)
    const teams: string[] = [...(rec.teams || [])]
    let teamGone = false
    // ONE mutation: profile + memberships land or none do (the two-step
    // insert died with the phase-5 port)
    const saved = send(
      api.profiles.create,
      {
        org_id: org.id,
        id: uuid,
        name,
        email: email,
        org_role: orgRole,
        kind: isAgent ? 'agent' : 'person',
        color,
        teams,
        ...(!isAgent && rec.signInMethod ? { sign_in_method: rec.signInMethod } : {}),
        ...(hours === undefined ? {} : { plannable_hours: hours }),
      },
      'none',
      {
        onError: (e) => {
          const d = errData(e)
          teamGone = d.code === 'rule' && d.message === CHOSEN_TEAM_GONE
          toastWriteError(e, false)
        },
      },
    )
    const row: AddedPerson = {
      id: uuid,
      name,
      initials: nameInitials(name),
      color,
      org_role: orgRole,
      kind: isAgent ? 'agent' : 'person',
      active: true,
      // an invitation until the person claims it; an agent never waits
      pending: !isAgent && !DEMO_MODE,
      ...(!isAgent && !DEMO_MODE ? { sign_in_method: rec.signInMethod ?? 'any' } : {}),
      email,
      can_create_projects: false,
      // without hours the server stamps the organization's default week
      plannable_hours: isAgent
        ? null
        : (hours ?? (Number(org.default_plannable_hours) || DEFAULT_PLANNABLE_HOURS)),
      guest: orgRole === 'guest' ? { projects: [], more: false } : null,
    }
    return { id: uuid, row, saved, teamGone: saved.then(() => teamGone) }
  },

  /** Emails pending seat `profileId` of organization `orgId` its invitation
      again (api.invites.sendAgain), which counts against the organization's
      hourly cap. Resolves whether the server took it; a refusal, such as a
      full hour, is toasted. The seat's delivery row then shows the send. */
  sendInvitationAgain: (orgId: string, profileId: string, email: string): Promise<boolean> =>
    send(
      api.invites.sendAgain,
      { org_id: orgId, profile_id: profileId, expected_email: email },
      'none',
    ),

  /** Applies an admin's edit to one seat. Returns false when a client
      rule refused the whole patch (with a toast), so an inline editor can
      put the stored value back. `save` is a settings field's draft
      (FieldSave), for each write the patch makes. */
  /** Sends `patch` to person `id` as the page showed them (`shown`,
      PersonShown): the client's refusals come from what the page showed,
      a field equal to what it showed goes unsent, and the rest go to its
      organization with those values as their `expected`, the draft's
      `save.seen` over them. It paints only where the workspace holds the
      person. Answers whether anything was sent, or whether nothing needed
      sending. */
  updateUser: (
    id: string,
    patch: UserPatch,
    save: FieldSave,
    shown: PersonShown,
    requiredMethod?: (email: string) => Exclude<SignInMethod, 'any'> | undefined,
    accessConfirmation?: string,
  ): boolean => {
    // deactivation alone only takes access away, so it goes on while paused,
    // unless every seat is gone
    const deactivation = Object.keys(patch).length === 1 && patch.active === false
    const paused = deactivation ? refusePausedWrite(api.profiles.deactivate) : refusePausedEdit()
    if (paused) return false
    // the page showed no value to send as expected for these
    if ('email' in patch && shown.email === undefined) return false
    if ('signInMethod' in patch && (!shown.pending || shown.isAgent || !shown.signInMethod))
      return false
    if ('canCreateProjects' in patch && shown.canCreateProjects === undefined) return false
    /* The client-predicted refusals stay audible first (the server states
       the same rules); a refusal here aborts the whole patch, matching the
       server's all-or-nothing mutation. */
    if ('name' in patch) {
      const next = cleanName(String(patch.name ?? ''))
      if (!next) {
        toast(tr('nameBlank'))
        return false
      }
      if (refuseOver(LIMITS.personName, next)) return false
    }
    if ('email' in patch) {
      const next = normalizeEmail(patch.email)
      // an address another seat holds is the server's to refuse, over the
      // whole organization, with its sentence; the store holds no one else
      if (shown.isAgent) {
        toast(tr('agentEmail'))
        return false
      }
      // a person who is not an invitation any more has signed in
      if (!shown.pending) {
        toast(tr('emailLocked'))
        return false
      }
      if (!PLANNER.emailLooksValid(next)) {
        toast(emailRefusal(patch.email))
        return false
      }
    }
    if (
      'plannableHours' in patch &&
      !shown.isAgent &&
      refuseOutside(LIMITS.plannableHours, Number(patch.plannableHours))
    )
      return false
    // the row as the page showed it, by the row's field names
    const shownRow: Record<string, unknown> = {
      name: shown.name,
      org_role: shown.orgRole,
      active: shown.active,
      email: shown.email ?? null,
      sign_in_method: shown.signInMethod,
      can_create_projects: shown.canCreateProjects ?? null,
      plannable_hours: shown.plannableHours,
    }
    // Capacity has its own write path (0094): the column may also be set by
    // a team's LEADER, so it is its own mutation (orgMutation, not admin),
    // with its own layer. An agent has no plannable week (0103), so its
    // hours are skipped; hours outside LIMITS.plannableHours were refused
    // above, never clamped. Hours equal to what the page showed go unsent.
    if ('plannableHours' in patch && !shown.isAgent) {
      const h = Number(patch.plannableHours)
      const hours: View = {
        workspace: () => {
          const live = rows.profiles.get(id)
          if (live) live.plannable_hours = h
        },
      }
      if (h !== (shown.plannableHours ?? null))
        void send(
          api.profiles.setPlannableHours,
          { org_id: shown.orgId, profile_id: id, hours: h },
          hours,
          {
            over: overOf('profiles', { id }, ['plannable_hours'], { ...shownRow, ...save.seen }),
            ...fieldSendOptions(save),
          },
        )
      else save.onSettled?.()
    }
    const db: Partial<Row<'profiles'>> = {}
    const wire: FunctionArgs<typeof api.profiles.update>['patch'] = {}
    if ('orgRole' in patch) {
      db.org_role = patch.orgRole
      wire.org_role = patch.orgRole
    }
    // Activation contributes to the billable count at monthly renewal.
    if ('active' in patch) {
      db.active = !!patch.active
      wire.active = !!patch.active
    }
    // the server stores the same value (projectRightAfterUpdate)
    if ('canCreateProjects' in patch) wire.can_create_projects = !!patch.canCreateProjects
    /* The admin door onto the name pair (deviation #93): writes ONE row —
       an admin's authority stops at their organization; set_display_name's
       every-seat fan-out is the other door, and they are different rules. */
    if ('name' in patch) {
      const next = cleanName(String(patch.name ?? ''))
      if (next !== shown.name) {
        db.name = next
        db.initials = nameInitials(next)
        wire.name = next
      }
    }
    if ('email' in patch) {
      const next = normalizeEmail(patch.email)
      db.email = next || undefined
      wire.email = next
    }
    // teams: the membership the server diffs to, exactly
    const teams = 'teams' in patch ? [...(patch.teams || [])] : null
    if (teams) wire.teams = teams
    // a patch may name orgRole unchanged, and only a real change clears
    // the right; worked out on the row the paint finds, before the role
    // lands, as the server does
    const rightUpdate = {
      org_role: patch.orgRole,
      can_create_projects: 'canCreateProjects' in patch ? !!patch.canCreateProjects : undefined,
    }
    const view: View = {
      workspace: () => {
        const live = rows.profiles.get(id)
        if (!live) return
        if (teams) {
          const prev = rows.teamMembers.filter((m) => m.profile_id === id).map((m) => m.team_id)
          workspaceRows.keepList(
            'teamMembers',
            (m) => !(m.profile_id === id && !teams.includes(m.team_id)),
          )
          teams
            .filter((t) => !prev.includes(t) && rows.teams.has(t))
            .forEach((t) => {
              rows.teamMembers.push({ team_id: t, profile_id: id, is_leader: false })
            })
        }
        const right = projectRightAfterUpdate(live, rightUpdate)
        Object.assign(live, db)
        if (right !== live.can_create_projects) live.can_create_projects = right
      },
    }
    // Deactivation alone has its own door, which an admin can still use while
    // billing has paused editing. Every other change, reactivation included,
    // goes through update.
    for (const key of ['org_role', 'active', 'email', 'can_create_projects'] as const)
      if (key in wire && (wire[key] ?? null) === (shownRow[key] ?? null)) delete wire[key]
    if (
      patch.signInMethod &&
      (wire.email !== undefined || patch.signInMethod !== shown.signInMethod)
    ) {
      wire.sign_in_method = patch.signInMethod
    }
    const deactivateOnly = wire.active === false && Object.keys(wire).length === 1
    const pending = shown.pending && !shown.isAgent
    const target = { org_id: shown.orgId, id }
    if (deactivateOnly) {
      void send(
        api.profiles.deactivate,
        pending ? { ...target, expected_invitation_email: shown.email ?? null } : target,
        view,
        fieldSendOptions(save),
      )
    } else if (Object.keys(wire).length) {
      // teams is a list the server diffs, not a field the check compares
      const checked = Object.keys(wire).filter((key) => key !== 'teams')
      const args: FunctionArgs<typeof api.profiles.update> = {
        ...target,
        patch: wire,
      }
      if (
        pending &&
        (wire.email !== undefined ||
          wire.sign_in_method ||
          wire.org_role ||
          wire.active ||
          wire.can_create_projects)
      ) {
        args.expected_invitation = {
          email: shown.email ?? null,
          org_role: shown.orgRole,
          active: shown.active,
          can_create_projects: shown.canCreateProjects === true,
          sign_in_method: shown.signInMethod ?? 'any',
          original_domain_method: requiredMethod?.(shown.email ?? ''),
          new_domain_method: wire.email ? requiredMethod?.(wire.email) : undefined,
        }
        if (wire.email && accessConfirmation !== undefined)
          args.access_confirmation = accessConfirmation
      } else if (pending && (wire.can_create_projects === false || wire.active === false)) {
        args.expected_invitation_email = shown.email ?? null
      }
      void send(api.profiles.update, args, view, {
        ...(checked.length
          ? { over: overOf('profiles', { id }, checked, { ...shownRow, ...save.seen }) }
          : {}),
        ...fieldSendOptions(save),
      })
    } else if (!('plannableHours' in patch)) save.onSettled?.()
    return true
  },

  /** Whether `v` is an address the app can store: the server's own rule
      (convex/lib/email.ts cleanEmail). The UI asks before offering to
      write one. */
  emailLooksValid: (v: unknown) => normalizeEmail(v) !== null,

  /* --- profile picture ------------------------------------------------------
     Who may: that person, or an admin of their organization. The server owns
     that rule; the UI mirrors it in what it offers. Both mutators are
     AWAITED, returning an error sentence or null. An accepted change paints
     until a delivery holds it. */

  /** True when this session may change the picture of person `profileId`
      of organization `orgId`: their own, or as an admin of that
      organization, whether or not the store holds them. Mirrors the server
      rule so the UI can hide a control that would be refused. */
  canSetAvatar: (profileId: string, orgId: string) => {
    if (myProfileSet.has(profileId)) return true
    const me = rows.profiles.get(profileIn(orgId))
    return !!me && me.org_id === orgId && me.org_role === 'admin'
  },

  /** Upload a picture and hang it on the profile: files.avatarUploadUrl →
      POST → files.setAvatar. Returns an error string, or null when it landed.
      The type and LIMITS.avatarSize pre-checks mirror the server's (the old avatars
      bucket's rules, now enforced in files.setAvatar) so a refusal is caught
      before any bytes move. bc022c2's bytes-first/rows-first ceremony
      collapses server-side: row-swap and old-byte delete commit atomically. */
  setAvatar: withUpdateBlock(async (profileId: string, file: File, shownAvatar: string | null) => {
    // the picture on screen when the person picked the file
    const expected = { avatar_storage_id: shownAvatar as Id<'_storage'> | null }
    try {
      const result = await uploadAvatar(profileId, file)
      if (result.error !== undefined) return result.error
      const { stored } = result
      // the accepted portrait paints until a delivery holds it; a rebuild
      // prunes and revokes the replaced portrait source
      await sendAwaited(
        api.files.setAvatar,
        { profile_id: profileId, storage_id: stored, expected },
        'none',
        {
          keep: () => ({
            workspace: () => {
              const live = rows.profiles.get(profileId)
              if (live) live.avatar_storage_id = stored
            },
          }),
        },
      )
    } catch (e) {
      console.error('[qivo] avatar upload failed:', e)
      return avatarErrorText(e, tr('avatarFailed'))
    }
    return null
  }),

  /** Drop the uploaded picture `shownAvatar`, the one the page showed. The
      person falls back to their initials, or to their sample portrait in the
      demo. */
  clearAvatar: async (profileId: string, shownAvatar: string | null) => {
    if (!shownAvatar) return null
    try {
      const expected = { avatar_storage_id: shownAvatar as Id<'_storage'> }
      await sendAwaited(api.files.clearAvatar, { profile_id: profileId, expected }, 'none', {
        keep: () => ({
          workspace: () => {
            const live = rows.profiles.get(profileId)
            if (live) live.avatar_storage_id = undefined
          },
        }),
      })
    } catch (e) {
      console.error('[qivo] avatar clear failed:', e)
      return avatarErrorText(e, tr('avatarRemoveFailed'))
    }
    return null
  },

  /* Removes a person or agent from the organization. The local copy mirrors
     what the server's removal clears in its own transaction, the person's
     team memberships and profile; the views' answers bring the tasks the
     server cleared them from (the SET NULL fires the touch server-side).
     The server clears those at once, unless the profile holds hundreds. Then its
     first background steps clear the rest a moment later, and the server's
     copy names the id until they do. Archived tasks, comments, messages and
     the removed profile's subscriptions are cleared later in the background,
     and this client holds only its own subscriptions. The server also owns
     the avatar bytes, so there is no client-side reap. The page supplies
     the organization and any pending recipient even when the store does
     not hold the person. The server refuses the last admin over the whole organization
     (assertNotLastAdmin). Resolves whether the server accepted it. */
  removeUser: (id: string, shown: PersonShown): Promise<boolean> => {
    if (id === CURRENT_USER) return Promise.resolve(false)
    // removal only takes access away, so it goes on while edits are paused,
    // unless every seat is gone
    if (refusePausedWrite(api.profiles.remove)) return Promise.resolve(false)
    const view: View = {
      workspace: () => {
        workspaceRows.keepList('teamMembers', (m) => m.profile_id !== id)
        rows.profiles.delete(id)
      },
    }
    // the server clears the person from tasks, grants and leads in one
    // transaction, so the rows the workspace holds clear at once, though
    // the store holds the person only when they are the signed-in one
    const target = { org_id: shown.orgId, id }
    return send(
      api.profiles.remove,
      shown.pending ? { ...target, expected_invitation_email: shown.email ?? null } : target,
      view,
    )
  },

  /* Roles are viewer / user / lead; exactly one lead per project (the
     Lead field). Promoting someone hands the lead over and steps the old
     lead down to user, through updateProject, one mutation for grants and
     lead. Any other level is one grant, sent alone (projects.setAccess), so
     a page loaded before someone else changed access cannot undo that
     change. Removing access goes through the removal window
     (PLANNER.removeAccess). `shown` is what a page that read the project
     from the server showed (GrantShown): the person's grant level there
     and the project's own lead. The write decides and checks from it, goes
     to its organization and paints nothing, since the workspace holds no
     grant; without `shown` it sends nothing and resolves false. */
  setProjectAccess: (
    metaId: string,
    userId: string,
    role: AccessLevel,
    shown?: GrantShown,
  ): Promise<boolean> => {
    if (!shown) return Promise.resolve(false)
    const lead = shown.leadId
    if (
      shown.effectiveLead?.id === userId &&
      shown.expectedRecipient !== undefined &&
      shown.expectedRecipient !== (shown.effectiveLead.invitation_revision ?? null)
    ) {
      toast(tr('recipientChanged'))
      return Promise.resolve(false)
    }
    if (role === 'lead') {
      // Writing an inherited lead would pin them to the sub-project and drop their grant.
      if (lead === userId || shown.effectiveLead?.id === userId) return Promise.resolve(true)
      return PLANNER.updateProject(metaId, { lead: userId }, { seen: { lead_id: lead } }, shown)
    }
    // the lead's access is the Lead field: hand it over first
    if (lead === userId || refusePausedEdit()) return Promise.resolve(false)
    const level = shown.level
    if (level === role) return Promise.resolve(true)
    // the level on screen, none included, so a change made meanwhile refuses
    return send(
      api.projects.setAccess,
      {
        org_id: shown.orgId,
        id: metaId,
        user_id: userId,
        level: role,
        expected: { level },
        expected_recipient: shown.expectedRecipient,
      },
      {},
    )
  },

  /* One team's level on a project, sent alone like setProjectAccess, with
     `shown` as setProjectAccess takes it (its lead unread). */
  setProjectTeamAccess: (
    metaId: string,
    teamId: string,
    role: TeamAccessLevel,
    shown?: Omit<GrantShown, 'leadId' | 'effectiveLead'>,
  ): Promise<boolean> => {
    if (!shown || refusePausedEdit()) return Promise.resolve(false)
    const level = shown.level
    if (level === role) return Promise.resolve(true)
    return send(
      api.projects.setAccess,
      {
        org_id: shown.orgId,
        id: metaId,
        team_id: teamId,
        level: role,
        expected: { level },
      },
      {},
    )
  },

  /** Moves milestone `id` to week `week`, as a flag's drag does. `seen` is
      the milestone as the flag showed it, its stored name and day from the
      answer it came from; updateMilestone sends only the fields it
      changes, so the move's expected value is the day in `seen`. Without
      it the row on screen gives it. */
  setMilestone: (id: string, week: number, seen?: { name: string; week: string }) => {
    void PLANNER.updateMilestone(id, { week }, seen)
  },

  /* Milestones sit on a project's roadmap (0078). The caller passes the meta
     project; a sub-project id is folded up to it. Paints the milestone at
     once and resolves whether the server created it: false without sending
     when it refused the change first (toasted), and false after a refusal,
     which is toasted and taken back. */
  addMilestone: (m: { project: string; name: string; week: number }): Promise<boolean> => {
    const meta = PLANNER.metaOf(m.project)
    if (!meta || refusePausedEdit()) return Promise.resolve(false)
    const uuid = crypto.randomUUID()
    const week = weekToISO(m.week)
    const milestone: Row<'milestones'> = {
      id: uuid,
      project_id: meta.id,
      name: m.name,
      week,
      created_at: new Date().toISOString(),
    }
    // every milestone read that would answer it, in its place
    const view: View = {
      milestones: milestonePaint({ ids: [uuid], rows: [milestone] }, () =>
        milestoneRows.insert(milestone),
      ),
    }
    return (
      recordRoadmapChange(
        { kind: 'milestone_create', id: uuid, project_id: meta.id, name: m.name, week },
        view,
      ) ??
      send(
        api.projects.addMilestone,
        { org_id: meta.org, id: uuid, project_id: meta.id, name: m.name, week },
        view,
      )
    )
  },

  /** Paints the change at once and resolves whether the server saved it.
      Resolves false without sending when it refused the change first
      (toasted), or when the milestone or its organization is not known here:
      the row comes from a milestone read (milestoneOnScreen), and the
      organization from a `get` answer, else the project's (milestoneOrg).
      Resolves false after a refusal, which is toasted and taken back.
      `seen` is the milestone as an editor showed it when opened, which goes
      out as the expected values, and `keepDraft` runs when the server
      refuses because someone changed it first (SendOptions). The paint
      changes every copy a milestone read holds, and adds the changed row
      to a read it now belongs to from a copy another read shows; it skips
      while no read shows the milestone (store/milestoneRows.ts update). */
  updateMilestone: (
    id: string,
    patch: { name?: string; week?: number },
    seen?: { name: string; week: string },
    keepDraft?: () => boolean,
  ): Promise<boolean> => {
    const row = milestoneOnScreen(id)
    const org = row ? milestoneOrg(row) : ''
    if (!row || !org) return Promise.resolve(false)
    const db: FunctionArgs<typeof api.projects.updateMilestone>['patch'] = {}
    // only what differs from what the person saw goes out: a rename alone
    // leaves the date as stored, and neither undoes a change made meanwhile.
    // The week compares as the week shown, so a stored day off the week grid
    // stays unless the person picks another week.
    const shown = seen ?? row
    if ('name' in patch && (patch.name ?? '').trim() !== shown.name.trim()) db.name = patch.name
    if (patch.week != null && patch.week !== isoToWeek(shown.week)) db.week = weekToISO(patch.week)
    if (!Object.keys(db).length) return Promise.resolve(true)
    if (refusePausedEdit()) return Promise.resolve(false)
    if ('name' in patch && refuseOver(LIMITS.milestoneName, patch.name ?? ''))
      return Promise.resolve(false)
    const fields = { ...db }
    // every copy, each read keeping its rows where the server would
    const view: View = {
      milestones: milestonePaint({ ids: [id], rows: [{ ...row, ...fields }] }, () =>
        milestoneRows.update(id, fields),
      ),
    }
    // moved/renamed verb logic is server-side now (it diffs against its row)
    const over = overOf('milestones', row, Object.keys(db), seen)
    return (
      recordRoadmapChange({ kind: 'milestone_update', id, patch: db }, view, over, keepDraft) ??
      send(api.projects.updateMilestone, { org_id: org, id, patch: db }, view, { over, keepDraft })
    )
  },

  /** Removes the milestone from every milestone read at once, and resolves
      whether the server deleted it, as updateMilestone does, with its row
      and organization found as there.
      `seen` is the milestone as an editor showed it, the values the delete
      is checked against. */
  removeMilestone: (id: string, seen?: { name: string; week: string }): Promise<boolean> => {
    const row = milestoneOnScreen(id)
    const org = row ? milestoneOrg(row) : ''
    if (!row || !org || refusePausedEdit()) return Promise.resolve(false)
    const view: View = {
      milestones: milestonePaint({ ids: [id] }, () => milestoneRows.hide(id)),
    }
    // what an editor showed, which may be older than the row on screen
    const over = overOf('milestones', row, ['name', 'week'], seen)
    return (
      recordRoadmapChange({ kind: 'milestone_remove', id }, view, over) ??
      send(api.projects.removeMilestone, { org_id: org, id }, view, {
        over,
        notice: { deletes: true },
      })
    )
  },

  /* --- labels: one shared, curated list per organization (0078) ------------ */
  /** Creates a label of the home organization. Returns its id, its color
      and whether the server created it; it paints nothing, as the store
      holds no label. Null when it refused the
      change first (toasted) or there is nothing to create. A name over
      LIMITS.labelName is refused with its sentence before anything else.
      It reads no label list: the label picker and Settings › Labels call it
      only once the server's `exact` said no label of that name exists, or
      after that read failed, and the server refuses a name another label
      holds in any case, which is toasted and taken back (a toggle that
      follows it is refused with it, toggleIssueLabel `created`). The color
      comes from the new id (labelColorFor) unless `rec.color` gives one. */
  addLabel: (rec: {
    name?: string
    color?: string
  }): { id: string; color: string; saved: Promise<boolean> } | null => {
    const name = (rec.name || '').trim()
    const org = homeRow()
    if (!name || !org || refuseOver(LIMITS.labelName, name)) return null
    // paused first, so a paused create never reads as done
    if (refusePausedEdit()) return null
    const uuid = crypto.randomUUID()
    const color = rec.color || labelColorFor(uuid)
    // the store holds no label: the picker and Settings keep the new one
    // named from what they sent (panels/taskLabels.ts keepNamed)
    return {
      id: uuid,
      color,
      saved: send(api.labels.create, { org_id: org.id, id: uuid, name, color }, 'none'),
    }
  },

  /** Renames or recolors label `id` as the page showed it (`shown`,
      LabelShown). Returns false when nothing was written, either refused
      with a toast or already as shown, so an inline editor can keep or put
      back its text, else the write's promise, which resolves whether the
      server accepted it, so a page that shows a label the store does not
      hold takes the new name or color as saved only then. It goes to the
      organization the page showed, with the name and color the row showed
      as `expected`, the draft's `save.seen` over them. The store holds no
      label, so it paints nothing. The server refuses a name another label
      holds, in any case, and a refusal keeps the draft. */
  updateLabel: (
    id: string,
    patch: { name?: string; color?: string },
    save: FieldSave,
    shown: LabelShown,
  ): Promise<boolean> | false => {
    if (refusePausedEdit()) return false
    const wire: FunctionArgs<typeof api.labels.update>['patch'] = {}
    if ('name' in patch) {
      const name = (patch.name || '').trim()
      if (!name || refuseOver(LIMITS.labelName, name)) return false
      if (name !== shown.name) wire.name = name
    }
    if ('color' in patch && patch.color?.toLowerCase() !== shown.color.toLowerCase())
      wire.color = patch.color
    if (!Object.keys(wire).length) return false
    return send(
      api.labels.update,
      { org_id: shown.orgId, id, patch: wire },
      {},
      {
        over: overOf('labels', { id }, Object.keys(wire), {
          name: shown.name,
          color: shown.color,
          ...save.seen,
        }),
        ...fieldSendOptions(save),
      },
    )
  },

  /** Deletes label `id` as the page showed it (`shown`, LabelShown): to its
      organization, with the name and color the page showed as `expected`.
      The attach rows go with the label server-side, and the answers that
      show the label follow. Resolves whether the server deleted it: false
      without sending when it refused the change first (toasted), and false
      after a refusal, which is toasted. */
  removeLabel: (id: string, shown: LabelShown): Promise<boolean> => {
    if (refusePausedEdit()) return Promise.resolve(false)
    return send(api.labels.remove, { org_id: shown.orgId, id }, 'none', {
      over: overOf('labels', { id }, ['name', 'color'], {
        name: shown.name,
        color: shown.color,
      }),
      notice: { deletes: true },
    })
  },

  /** Puts the label on the task or takes it off. `created` is the `saved`
      answer of an addLabel this toggle follows: when the server refuses
      that create, it refuses the toggle too, and only the create's refusal
      is toasted. The store need not hold the label, such as one the
      picker's batch or labels.byIds named: the server checks that it is
      one of the task's organization (labels.toggle), and a refusal takes
      the paint back with its toast. A label deleted meanwhile is refused
      as another organization's is, which the toast says as "This label no
      longer exists.", after which labelGone says so. The task is the one
      the window shows from its own answer (toggleAnswerLabel). Resolves
      whether the server accepted it, or is null when nothing was painted
      or sent: no window shows the task from its answer, edits pause, or
      the task is full. `onRefused` runs when a toggle it started is
      refused, before the paint goes. */
  toggleIssueLabel: (
    issueId: string,
    labelId: string,
    created?: Promise<boolean>,
    onRefused?: () => void,
  ): Promise<boolean> | null => {
    const shown = answerTaskOf(issueId)
    return shown ? toggleAnswerLabel(shown, labelId, created, onRefused) : null
  },

  /** Whether the server refused a toggle of label `id` because the label
      no longer exists in the task's organization (toggleIssueLabel), so a
      label picker drops it from a batch it read before the delete. */
  labelGone: (id: string) => goneLabels.has(id),

  /* Adds or removes another person's follow, for a lead or an admin, on
     the task the subscriber popover shows, by the organization and uuid
     its roster reads (components/IssueSubscribers.tsx, issues.subscribers).
     The popover's own roster owns who follows; the shared window's answer
     owns the current user's eye indicator. */
  setIssueSubscriber: (
    issue: IssueVM,
    profileId: string,
    subscribed: boolean,
    onSettled: () => void,
    onSuccess?: () => void,
  ) => {
    void send(
      api.issues.setSubscriber,
      { org_id: issue.org, issue_id: issue.uuid, profile_id: profileId, subscribed },
      'none',
      {
        onOk: () => onSuccess?.(),
        onSettled,
        about: { task: issue.uuid },
      },
    )
  },

  /* Follow / stop following a task (0114). The server also subscribes users
     when they are assigned, mentioned or comment. */
  setIssueSubscribed: (issueId: string, on: boolean) => {
    // the task the window shows from its own answer, which anyone it shows
    // the task to may follow
    const shown = answerTaskOf(issueId)
    if (shown) followAnswerTask(shown, on)
  },

  /** Signs out and reloads, or leaves the demo. Work that is not saved is
      never dropped behind the person's back: while a change waits for the
      server or a field holds typed text, the first press says what would be
      lost, and only a second press within SIGN_OUT_CONFIRM_MS goes ahead,
      without the close warning asking again. Signing out works offline
      too, and when the server answers with a failure, because the request
      itself clears the sign-in stored in this browser (lib/authSession.ts
      signOut). A press while a sign-out runs does nothing. Returns the
      sign-out request when this press started one, for the control to show
      that it runs. */
  signOut: (): Promise<void> | undefined => {
    const waiting = syncStatus.unconfirmed()
    if ((waiting || hasUnsaved()) && Date.now() - signOutWarnedAt > SIGN_OUT_CONFIRM_MS) {
      signOutWarnedAt = Date.now()
      if (waiting) toast(tr(DEMO_MODE ? 'leaveChanges' : 'signOutChanges', { count: waiting }))
      else if (onlyExportUnsaved()) toast(tr(DEMO_MODE ? 'leaveExport' : 'signOutExport'))
      else toast(tr(DEMO_MODE ? 'leaveDraft' : 'signOutDraft'))
      return
    }
    // a demo can start again in this page, so its warning stays armed
    if (DEMO_MODE) {
      unconfirmedNote.forgetAll()
      clearAvatarSources()
      notifyDemoEnded(new DemoSessionEnded('lost'))
      return
    }
    if (signingOut) return
    signingOut = true
    // a deliberate sign-out ends the session itself, so the leader sends no
    // end at the page's close
    stopAlerts()
    return authSignOut()
      .then(() => {
        unconfirmedNote.forgetAll()
        clearAvatarSources()
        leaveDeliberately()
        reloadPage()
      })
      .finally(() => {
        signingOut = false
      })
  },
}

/* --- loading --------------------------------------------------------------
   The workspace is the root part (convex/workspace.ts root): the caller's
   seats, organizations and own profiles, team memberships and teams, which
   the registry (store/liveParts.ts) adopts once per Convex transition. Its
   first complete transition settles initStore; every later one that
   changed it is the new anchor the rows are built from (owe). No part
   sends a task: every view and the task window show their own answers
   (the views' slots, P.taskDetail), and every delay comes from the owners'
   loads (store/ownerLoadCache.ts). A root that fails after the first
   answer is snapshot trouble (see snapshot health), and so is a later
   answer with no seat left. Network drops only delay transitions until
   Convex reconnects and resubscribes. The last workspace stays on screen
   and shared edits pause until a later complete transition arrives and
   reaches the screen. */

/* Whether the server delivered a workspace, never undone by a later answer
   with no seat. Its rows are staged in the base (store/workspaceBase.ts),
   which a repaint applies before it paints every live layer over them, so
   they run ahead of the rows on screen until then. The parts' answers are
   not kept beside it: the base keeps each unchanged row's earlier object. */
let hasSnapshot = false
/* The root part's answer when the boot found no seat it can open, because a
   running organization deletion holds the login's seats or an organization
   deactivated it (convex/lib/workspaceParts.ts readRoot), so AuthGate says
   so and offers a new organization only when the server allows one. */
let bootSeatless: Seatless | null = null
/* The live parts of the running store, null before boot and after
   disposal. */
let parts: LiveParts | null = null
let cancelDemoBoot: (() => void) | null = null
let stopDayWatch: (() => void) | null = null
/* Try again resubscribes at most once per window; `retrying` lasts it. */
const RETRY_GAP_MS = 5000
let retryTimer: ReturnType<typeof setTimeout> | null = null

/** Whether `error` refuses the demo itself, which ends it with the error as
    the cause the demo gate reads (lib/demoMode.ts notifyDemoEnded). */
function isDemoLifecycleRefusal(error: unknown) {
  const data = errData(error)
  return (
    ['demo_expired', 'demo_missing', 'demo_unavailable', 'demo_not_ready'].includes(
      data.reason || '',
    ) ||
    (data.code === 'forbidden' &&
      /demo.*(expired|missing|unavailable)|active demo/i.test(data.message || ''))
  )
}

/** Forgets any snapshot trouble without notifying (boot and disposal). */
function resetSnapshotTrouble() {
  snapshotTrouble = null
  recoveryHeld = false
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
}

/** Records snapshot trouble of `kind` after the first delivery. Keeps when
    the trouble began and a running retry. */
function beginTrouble(kind: SnapshotTrouble['kind'], detail: string, reason?: string) {
  snapshotTrouble = {
    kind,
    since: snapshotTrouble?.since ?? Date.now(),
    asOf: lastDeliveryAt,
    retrying: snapshotTrouble?.retrying ?? false,
    detail,
    ...(reason === undefined ? {} : { reason }),
  }
  // a held delivery from before this trouble no longer ends it
  recoveryHeld = false
  emit('health')
}

/** Records a failed snapshot query after the first delivery. A lost sign-in
    (the server's `forbidden('not signed in')`) is `signed_out`; anything
    else is `failed`, except after every seat is gone. A fault says nothing
    about access, so `no_access` holds until a snapshot brings a seat back.
    A part that refused to load says why in a sentence (lib/liveParts.ts),
    which the notice shows as it is, as the load-failed screen does. */
function snapshotFailed(err: unknown) {
  const d = errData(err)
  const signedOut = d.code === 'forbidden' && d.message === 'not signed in'
  if (!signedOut && snapshotTrouble?.kind === 'no_access') return
  if (d.code === 'rule' && d.message) {
    const reason = loadFailureText(err)
    beginTrouble('failed', reason, reason)
    return
  }
  const text = err instanceof Error ? err.message : String(err)
  beginTrouble(
    signedOut ? 'signed_out' : 'failed',
    // Convex appends where the call came from; support needs the rest
    text.replace(/\s*Called by client\s*$/, '').trim(),
  )
}

/** Ends snapshot trouble when a delivery succeeds, and says so. */
function snapshotRecovered() {
  if (!snapshotTrouble) return
  resetSnapshotTrouble()
  toast(tr('current'), 'success')
  emit('health')
  reapPausedUploads()
  resumeAfterPause()
}

let savePauseKind: SavePause['kind'] | null = null
/* Whether P.rootStale was true when the screen last heard of it, so a
   change emits the store's health once (noteRootStale). */
let rootStaleShown = false
/* Tells the screen when P.rootStale changed, after a transition and when
   the socket drops or comes back. */
function noteRootStale() {
  const now = PLANNER.rootStale()
  if (now === rootStaleShown) return
  rootStaleShown = now
  emit('health')
}
syncStatus.subscribeDown(() => {
  if (syncStatus.down()) clearConnectionToast()
  noteRootStale()
})
syncStatus.subscribe((ended, announceRecovery) => {
  if (!PLANNER.loaded) return
  const kind = savePause()?.kind ?? null
  if (savePauseKind === 'offline' && kind !== 'offline') clearConnectionToast()
  // views read P.editsPaused(), such as the read that opening a task sends
  // once the pause ends; the count alone concerns only the notice
  emit(kind === savePauseKind ? 'health' : 'workspace')
  savePauseKind = kind
  if (!ended) return
  if (announceRecovery) {
    const text =
      ended === 'offline'
        ? tr(snapshotTrouble ? 'online' : 'onlineEditing')
        : tr(snapshotTrouble ? 'savingCaughtUp' : 'savingEditing')
    if (ended === 'offline') connectionToast(text, 'success')
    else toast(text, 'success')
  }
  reapPausedUploads()
  resumeAfterPause()
  // after the failed save's own handler, which runs once this one returns
  setTimeout(() => preferences.retry(), 0)
})

/* Whether the page is hidden, which pauses the task window's reads, the
   view sides of the live parts (watchWindowVisibility). */
let windowHidden = false
let windowVisibility: (() => void) | null = null
/* The view sides registered when the page showed again that have not
   answered or failed on their fresh subscriptions, null while none
   waits (P.windowRefreshing). */
let refreshingSides: Set<SideName> | null = null
/* How many times the page showed again after it was hidden
   (P.windowReturns). */
let windowReturns = 0

/** Pauses the task window's reads while the page is hidden
    (lib/viewVisibility.ts, by visibility and not focus), the thread, the
    history, the task with its links and attachments, the reference read
    and the inbox item, the view sides of the live parts (VIEW_SIDES).
    Everything they loaded stays, the thread's runs and gap, the held
    comments, places and press keeps, the history, the sections' answers
    and failures, the item's answer and the reference read's, and none
    counts as current: no delivery from before holds a write accepted
    since, and the read on open sends nothing. On return each registered
    view side subscribes afresh, and their news goes through the usual
    receive rules (threadNews, historyNews, sectionNews, itemNews,
    referenceNews), the thread budget's among them. The summary and the
    feed keep running. Started with the first registry, it lasts as long
    as the page, and every registry started while the page is hidden
    starts paused (startParts). */
function watchWindowVisibility() {
  if (windowVisibility) return
  windowVisibility = watchVisibility(({ visible }) => {
    if (visible !== windowHidden) return
    windowHidden = !visible
    if (windowHidden) pauseWindow()
    else resumeWindow()
  })
}

/* The pause of watchWindowVisibility. */
function pauseWindow() {
  clearConnectionToast()
  parts?.pauseViews(true)
  refreshingSides = null
  threadCurrent = false
  detailFresh = false
  // the item's part of staleInboxReads, never the summary's
  itemFresh = false
  const item = PLANNER.inboxItem
  if (item?.current) PLANNER.inboxItem = { ...item, current: false }
  emit('comments')
}

/* The return of watchWindowVisibility. */
function resumeWindow() {
  windowReturns++
  if (parts) {
    const registered = VIEW_SIDES.filter((side) => parts?.sideArgs(side) !== undefined)
    refreshingSides = registered.length > 0 ? new Set(registered) : null
    parts.pauseViews(false)
  }
  emit('comments')
}

/* P.windowRefreshing, forgetting a side that stopped since the return. */
function windowRefreshingNow(): boolean {
  if (!parts) return false
  if (windowHidden) return VIEW_SIDES.some((side) => parts?.sideArgs(side) !== undefined)
  if (!refreshingSides) return false
  for (const side of refreshingSides) if (!parts.sideArgs(side)) refreshingSides.delete(side)
  if (refreshingSides.size === 0) refreshingSides = null
  return refreshingSides !== null
}

/* Takes the view sides that answered or failed in one report out of those
   the window waits for since its return, and tells the window once none
   waits, also when their answers changed nothing on screen. */
function settleRefreshing(sides: PartsReport['sides']) {
  if (!refreshingSides || !sides) return
  for (const name of SIDE_NAMES) if (sides[name]) refreshingSides.delete(name)
  if (refreshingSides.size > 0) return
  refreshingSides = null
  emit('comments')
}

/* The side queries' news that came with the boot's transitions, before the
   first workspace settled the boot, the latest of each side, with the
   socket connection its transition arrived on. initStore hands it on once
   the store holds that workspace, except a side a later transition brought
   newer news of, so news held across a reconnect during the boot is not
   current. */
const bootSideNews = new Map<SideName, { news: SideNews; connection: number }>()

/** Starts the workspace's live parts. With `first`, the first transition
    that completes or fails the workspace settles it (boot); without, every
    report updates the store (a retry's or re-init's fresh parts). A boot
    that fails before its first workspace ignores everything after. initStore stops those parts, and a later error must
    not report trouble behind the load-failed screen, where the pause would
    refuse the next boot's seat claim. */
function startParts(
  stillCurrent: () => boolean,
  first?: {
    resolve: (snap: Snapshot | null) => void
    reject: (err: unknown) => void
    /** the task the boot's address names, read with the first parts */
    address?: AddressedTask
  },
): LiveParts {
  let settled = !first
  let bootFailed = false
  // saves pause offline, and a stalled part is no fault while they do
  const online = () => savePause()?.kind !== 'offline'
  // a registry started while the page is hidden starts with its view
  // sides paused
  watchWindowVisibility()
  return createLiveParts(
    live,
    (news) => {
      if (!stillCurrent() || bootFailed) return
      // a reconnect shows here first, also while no view read hears
      // transitions, so a side's answer from before it is not current
      latestConnection = Math.max(latestConnection, news.connection)
      const ws = news.workspace
      if (!settled) {
        staleInboxReads()
        for (const name of SIDE_NAMES) {
          const side = news.sides?.[name]
          if (side) bootSideNews.set(name, { news: side, connection: news.connection })
        }
        settleRefreshing(news.sides)
        if (ws.state === 'held') return
        settled = true
        if (ws.state === 'failed') {
          bootFailed = true
          if (DEMO_MODE && isDemoLifecycleRefusal(ws.error)) notifyDemoEnded(ws.error)
          first?.reject(ws.error)
          return
        }
        const snap = ws.value && anchor(ws.value)
        hasSnapshot = snap !== null
        bootSeatless = ws.seatless ?? null
        if (snap) {
          snapshotCurrent = true
          snapshotDeliveries++
          base.stage(snap)
          tookDelivery(snap.delivered_at)
        }
        first?.resolve(snap)
        return
      }
      // the workspace and the side queries of one transition repaint once
      together(() => {
        staleInboxReads()
        receiveWorkspace(ws, news.at)
        for (const name of SIDE_NAMES) {
          const side = news.sides?.[name]
          if (!side) continue
          bootSideNews.delete(name)
          SIDE_NEWS[name](side, news.connection)
        }
        settleRefreshing(news.sides)
      })
      noteRootStale()
    },
    online,
    { ...(first?.address ? { address: first.address } : {}), paused: windowHidden },
  )
}

/** Takes in the workspace's state after a transition at `at`, past boot. */
function receiveWorkspace(ws: PartsReport['workspace'], at: number) {
  // A root still to answer again, as after a reconnect, holds the
  // workspace: what is on screen stays, and writes accepted meanwhile stay
  // saved until a complete transition.
  if (ws.state === 'held') {
    snapshotCurrent = false
    return
  }
  if (ws.state === 'failed') {
    // Convex keeps the subscription and reruns the failed part when the data
    // it read changes, and a later complete transition ends the trouble.
    const demoEnded = DEMO_MODE && isDemoLifecycleRefusal(ws.error)
    if (demoEnded) notifyDemoEnded(ws.error)
    console.error('[qivo] workspace part failed:', ws.error)
    snapshotCurrent = false
    if (!demoEnded) snapshotFailed(ws.error)
    return
  }
  // No seat left means every seat vanished mid-session. The last workspace
  // stays on screen and stays the anchor, so a refused edit still takes
  // only its own paint away, and the notice says access ended. A
  // recovering delivery not painted yet ends no trouble now.
  if (ws.value === null) {
    snapshotCurrent = false
    if (DEMO_MODE) {
      recoveryHeld = false
      notifyDemoEnded()
    } else beginTrouble('no_access', '', ws.seatless?.deleting ? ORG_DELETING_TEXT : undefined)
    return
  }
  hasSnapshot = true
  snapshotCurrent = true
  snapshotDeliveries++
  if (ws.changed) {
    const snap = anchor(ws.value)
    base.stage(snap)
    tookDelivery(snap.delivered_at)
  } else tookDelivery(new Date(at).toISOString())
  subscribeWaitingThread()
  // a complete transition holds every write accepted before it
  const dropped = layers.dropSaved('workspace')
  // Snapshot trouble ends with the paint of this delivery (endHeldRecovery)
  if (snapshotTrouble) recoveryHeld = true
  if (ws.changed || dropped || recoveryHeld) owe('workspace')
}

/** Try again. Runs the failed parts again from fresh
    subscriptions (Convex never caches a failed run). Does nothing unless the
    workspace failed, and at most once per RETRY_GAP_MS; it cannot cure a
    limit the data itself exceeds. */
function retrySnapshot() {
  const trouble = snapshotTrouble
  if (trouble?.kind !== 'failed' || trouble.retrying) return
  snapshotTrouble = { ...trouble, retrying: true }
  emit('health')
  retryTimer = setTimeout(() => {
    retryTimer = null
    if (!snapshotTrouble?.retrying) return
    snapshotTrouble = { ...snapshotTrouble, retrying: false }
    emit('health')
  }, RETRY_GAP_MS)
  // the parts run again have delivered nothing yet
  snapshotCurrent = false
  noteRootStale()
  if (parts?.retry()) return
  // nothing failed any more, such as a stall: start every part afresh
  const epoch = storeEpoch
  stopParts()
  parts = startParts(() => epoch === storeEpoch && !demoDisposed)
  watchFeed()
}

/** Stops the live parts and the thread, history and sections riding along.
    No thread delivery holds a write accepted after this, so none counts as
    current until the next subscription answers. What the thread, its
    history and the sections delivered stays until the next parts deliver
    again (subscribeWaitingThread). */
function stopParts() {
  parts?.stop()
  parts = null
  threadWatched = null
  historyWatched = null
  for (const side of SECTION_SIDES) sectionsWatched[side] = null
  threadCurrent = false
  detailFresh = false
  // the summary and the item answers held stay, not current, until the
  // next registry's answer arrives
  summaryFresh = false
  itemFresh = false
  staleInboxReads()
  bootSideNews.clear()
  // the reference read runs again on the next registry (syncRefRead)
  refLast = null
  refreshingSides = null
}

/** Destroy demo memory before rendering the expired/session-loss screen.
 * Epoch guards prevent late write and file responses repopulating the cache. */
export function disposeDemoStore() {
  if (!DEMO_MODE) return
  discardRevokedWorkspace()
}

export function discardRevokedWorkspace() {
  storeEpoch++
  demoDisposed = DEMO_MODE
  // a bulk Inbox action, and the notice it waits on, end with the store,
  // and a press in the next demo waits on none of this demo's writes
  asking = null
  countDisplayed = null
  displayedAnswer?.(false)
  noticeAnswer?.(false)
  noticeAnswer = null
  PLANNER.inboxBulk = null
  inboxWrites.clear()
  stopToasts.clear()
  inboxMarks.clear()
  PLANNER.inboxMarks = new Map()
  PLANNER.inboxConfirmed = new Map()
  // a Deleted items action and its deferred items' watches end with it too
  PLANNER.deletedAction = null
  stopDeferredWatches()
  stopDayWatch?.()
  stopDayWatch = null
  cancelDemoBoot?.()
  cancelDemoBoot = null
  stopAlerts()
  stopParts()
  resetSnapshotTrouble()
  watchedComments = null
  watchedOrg = null
  commentsSnap = null
  olderComments = []
  dropCommentsGap()
  commentHolds.clear()
  pinnedComments.clear()
  apartComments.clear()
  threadPlaces.clear()
  pressKeep = new Set()
  historyOwners.clear()
  resetHistory()
  sectionOwners.clear()
  resetSections()
  PLANNER.sections = null
  PLANNER.detail = null
  // the next demo's summary and item load afresh, and the rebuild below
  // derives the bulk actions' flags from that
  PLANNER.inboxSummary = { state: 'loading', answer: null, current: false }
  PLANNER.inboxItem = null
  itemRead = null
  itemRerun = false
  itemHold = freeHold()
  summaryFresh = false
  summaryConnection = 0
  itemFresh = false
  itemConnection = 0
  itemAnswers = 0
  acceptedCommentChanges.clear()
  threadStart = false
  earlierLoad = 'idle'
  ++syncWatchEpoch
  stopSyncParts()
  syncFallback = new Map()
  watchedSyncOrg = null
  watchedSyncOwners = ''
  syncPaused = false
  PLANNER.lastComments = new Map()
  PLANNER.lastCommentsCut = []
  tookCreates.clear()
  pendingCreates.clear()
  refusedCreates.clear()
  hasSnapshot = false
  layers.clear()
  for (const read of viewReads.values()) read.stop?.()
  viewReads.clear()
  viewRows.clear()
  milestoneRows.clear()
  shapedMilestones.clear()
  milestonesTooMany.clear()
  overview.clear()
  viewDelays = new Map()
  boardLookup = null
  ownerLoads.clear()
  owed.workspace = false
  owed.thread = false
  owed.sections = false
  owed.view = false
  if (payTimer) clearTimeout(payTimer)
  payTimer = null
  snapshotDeliveries = 0
  threadDeliveries = 0
  viewDeliveries = 0
  detailDeliveries = 0
  milestoneDeliveries = 0
  threadCurrent = false
  detailFresh = false
  detailConnection = 0
  detailRows = { from: null, task: null }
  drawnAnswer = null
  parentShaped = null
  familyShaped = null
  preferences.dispose(DEMO_MODE ? myProfileSet : [])
  clearAvatarSources()
  // Settings hold only appearance mode and layout here, never image bytes or credentials.
  if (DEMO_MODE) {
    try {
      localStorage.removeItem('qivo-appearance-mode')
      localStorage.removeItem('qivo-appearance-layout')
    } catch {
      /* storage unavailable */
    }
  }
  // every row, the server's and the paints'
  workspaceRows.reset()
  rows.comments = new Map()
  rows.threadEvents = []
  // the demo's seats end with it, and its sign-out is this disposal
  if (DEMO_MODE) unconfirmedNote.forgetAll()
  unconfirmedReport = null
  HOME_ORG = ''
  CURRENT_USER = ''
  myProfiles.clear()
  myProfileSet.clear()
  agentKeyOrg.clear()
  lastDeliveryAt = null
  snapshotCurrent = false
  reapAfterPause.clear()
  roadmapVisit = null
  roadmapBatch = null
  roadmapDetailOpen = false
  PLANNER.loaded = false
  PLANNER.commentsLoaded = false
  PLANNER.commentsFailure = 'none'
  PLANNER.historyLoaded = false
  rebuild(new Date(), true)
  emit()
}

/* Takes the identity from the server's rows (base). The snapshot says which
   roster rows are mine (myProfileIds), so the blend can be re-keyed on every
   delivery. The HOME pick mirrors the old boot: first non-guest seat, else
   the first seat (guest-only logins have no home org, only a display
   fallback). */
function adoptIdentity() {
  const ids = base.scalars()?.myProfileIds ?? []
  const profById = base.map('profiles')
  myProfiles = new Map()
  myProfileSet.clear()
  const mine: Snapshot['profiles'] = []
  ids.forEach((pid) => {
    const p = profById.get(pid)
    if (!p) return
    myProfiles.set(p.org_id, pid)
    myProfileSet.add(pid)
    mine.push(p)
  })
  const home = mine.find((p) => p.org_role !== 'guest') || mine[0] || null
  HOME_ORG = home && home.org_role !== 'guest' ? home.org_id : ''
  CURRENT_USER = home ? home.id : ''
}

/** Load the blended snapshot for the signed-in user. Returns the HOME profile
    (or the first guest seat for a guest-only login), null when the login has
    no profile it can open, and THROWS when
    the load itself failed. The difference matters: "you have no seat" and
    "the network blinked" look identical in a null, and answering the second
    with a create-an-organization form invites an existing customer to make a
    duplicate tenant.

    Boot order: session → claimMySeats → subscribe. The
    claim runs BEFORE the subscription so a fresh invitee's seat is live in
    the very first snapshot instead of painting an empty workspace. createOrg
    re-runs the whole thing (unsubscribe → resubscribe), which is what swaps
    the blend over to the new home org. */
export async function initStore(
  onAuthenticated?: (accountId: string) => void,
  knownSession?: Awaited<ReturnType<typeof authClient.getSession>>,
  /** `address` is the task the boot's address names under an
      organization's slug (lib/router.ts addressedTask), which the live
      parts read with their first parts, so the window shows it with the
      first paint (store/liveParts.ts). */
  opts?: { address?: AddressedTask },
): Promise<{ profileId: string; homeOrg: string } | null> {
  stopDayWatch?.()
  stopDayWatch = null
  clearAvatarSources()
  demoDisposed = false
  bootSeatless = null
  const epoch = storeEpoch
  const stillCurrent = () => epoch === storeEpoch && !demoDisposed
  // AuthGate already had to establish this session before it could render
  // the workspace. Reuse that result on the first boot; retries and callers
  // such as DemoGate omit it and perform their own session read.
  const session = knownSession ?? (await authClient.getSession(NO_QUERY))
  if (session.error) throw new Error(session.error.message || 'could not reach the sign-in service')
  if (!session.data?.session) return null
  // a session exists but the Convex socket may still be anonymous (the
  // import-time token fetch ran before sign-in) — re-arm and wait for the
  // socket to authenticate, or the very next mutation is refused
  const authed = await armConvexAuth()
  if (!authed) throw new Error('could not authenticate with the data service')
  // Account appearance needs authentication, but no planner snapshot. Let it
  // load while seat claiming, workspace data and navigation preferences follow.
  onAuthenticated?.(session.data.user.id)
  avatarSources.setPersistent(
    DEMO_MODE
      ? null
      : createAvatarImageCache(
          avatarCacheScope(configuredConvexDeploymentUrl(), session.data.user.id),
        ),
  )
  // invitations that arrived after this login existed are claimed here, so a
  // guest seat is live on the very first snapshot (0081); a failure THROWS
  // (loadFailed), never masquerades as noProfile
  if (!DEMO_MODE) await sendAwaited(api.identity.claimMySeats, {}, 'none')
  if (!stillCurrent()) return null
  // Both reads use the post-claim seat set. Preferences resolve the home
  // profile on the server, so they do not wait for the snapshot's roster.
  const bootPreferences = preferences.beginBoot()
  stopParts()
  // the new parts have delivered nothing yet; what shows stays partial, if
  // it is, until their first delivery paints
  snapshotCurrent = false
  // New parts start from a clean state; their first complete transition
  // settles the boot, so it never reports recovery from earlier trouble.
  if (snapshotTrouble) {
    resetSnapshotTrouble()
    emit('health')
  }
  let bootParts: LiveParts | null = null
  const first = await new Promise<Snapshot | null>((resolve, reject) => {
    if (DEMO_MODE) cancelDemoBoot = () => resolve(null)
    parts = bootParts = startParts(stillCurrent, {
      resolve,
      reject,
      address: opts?.address,
    })
  }).catch((err: unknown) => {
    // a failed boot keeps no subscription (see startParts)
    if (parts === bootParts) stopParts()
    throw err
  })
  if (epoch === storeEpoch) cancelDemoBoot = null
  if (!stillCurrent()) return null
  if (first === null) {
    stopParts()
    return null
  }
  // a thread and its history watched before a re-init ride along with the
  // new parts, and ones watched during the boot hear what the boot's
  // transitions brought, which repaints once; the desktop alerts' feed
  // rides along again too, and starts at the first boot with a seat
  subscribeWaitingThread()
  watchFeed()
  const bootNews = [...bootSideNews]
  bootSideNews.clear()
  together(() => {
    for (const [name, side] of bootNews) SIDE_NEWS[name](side.news, side.connection)
  })
  // the rows, with any layer from before a re-init painted over them
  paintRows(true, false)
  syncPictureKeys()
  if (!stillCurrent()) return null
  /* Avatar restoration is a warm cache and may finish after the first paint.
     Navigation preferences stay awaited: App reads them while constructing
     its initial route, so letting that query race the first render could
     overwrite the user's saved view with the local warm copy. */
  const restoreAvatars = avatarSources.restore().catch((error) => {
    console.warn('[qivo] avatar cache load failed:', error)
  })
  let savedPrefs = await bootPreferences
  if (!stillCurrent()) return null
  if ('error' in savedPrefs) {
    // Naming the now-known profile gives Convex a fresh query key. The
    // original query can still have its error cached in this transition.
    savedPrefs = await preferences.beginBoot(savedPrefs)
    if (!stillCurrent()) return null
    if ('error' in savedPrefs) {
      if (parts === bootParts) {
        stopParts()
        resetSnapshotTrouble()
      }
      throw savedPrefs.error
    }
  }
  preferences.adopt(savedPrefs)
  startAlerts()
  rebuild()
  PLANNER.loaded = true
  // The store outlives view switches. Stop its clock on disposal or reinitialization.
  if (typeof document !== 'undefined' && typeof window.addEventListener === 'function') {
    stopDayWatch = watchLocalDay((now) => {
      if (!stillCurrent() || isoFromDate(now) === PLANNER.TODAY_ISO) return
      rebuild(now)
      emit()
    })
  }
  emit()
  void restoreAvatars.then(() => {
    if (!stillCurrent()) return
    rebuild()
    emit()
  })
  // Changes an earlier page sent and never heard back about, said once. With
  // seats in several organizations, each change says which one.
  void unconfirmedNote.collect(noteScopes()).then((changes) => {
    if (!changes.length || !stillCurrent()) return
    const several = myProfiles.size > 1
    const report = changes.map(({ scope, ...change }) => ({
      change,
      org: several ? rows.orgs.get(scope.split(':')[0])?.name : undefined,
    }))
    unconfirmedReport = () =>
      unconfirmedText(
        report.map(({ change: { task, what }, org }) => {
          const description = changeDescription(what)
          if (!org) return { task, what: description }
          return task
            ? { task: tr('inOrganization', { item: task, org }), what: description }
            : { task, what: tr('inOrganization', { item: description, org }) }
        }),
      )
    emit('health')
  })
  return { profileId: CURRENT_USER, homeOrg: HOME_ORG }
}

export const P = PLANNER

/* The scope description P.scopeInfo answers with, the shape App threads
   to every view. Derived after the store so the type can name
   the method's own return. */
/** The scope the Overview, the Board and the Roadmap share (P.scopeInfo):
    My view, or one project with its facts and its top-level project's from
    the project cache, and where the two stand there. */
export type ScopeInfo = {
  /** My view, the scope that names no project and narrows to my tasks */
  mine: boolean
  /** the scope's own narrowing, My view's P.isMine */
  only: ((it: IssueVM) => boolean) | null
  id: string
  /** the project's name from the cache, '' while it knows none */
  name: string
  /** the project's facts, null in My view and while the cache knows none */
  proj: ProjectFacts | null
  /** whether the project is a top-level project */
  isMeta: boolean
  /** the top-level project's facts, the project itself for a top-level
      one, null in My view and while the cache knows none */
  meta: ProjectFacts | null
  /** the top-level project's id once the scope's facts name it */
  topId: string | null
  /** the worse of the project's and its top-level project's cache states,
      ok for My view */
  state: CachedState
}

/* How bad each cache state is for a scope (P.scopeInfo), gone the worst. */
const STATE_RANK: Record<CachedState, number> = {
  ok: 0,
  loading: 1,
  failed: 2,
  unchecked: 3,
  gone: 4,
}
/** The worse of two cache states. */
const worseState = (a: CachedState, b: CachedState): CachedState =>
  STATE_RANK[a] >= STATE_RANK[b] ? a : b

// the design prototype exposed the store as window.PLANNER; keep that hook —
// verify drives (scripts/verify-*.mjs) reach mutations through it directly
window.PLANNER = PLANNER
