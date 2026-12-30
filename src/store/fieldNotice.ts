/* The notice for an edit the server refused because someone else changed
   the same field first (convex/model/expected.ts, reason `field_changed`).
   The store (store/planner.ts) owns when a notice shows; this module only
   words it, from the refusal's `changes` and what the store knows about the
   write. */

import type { FieldChange } from '../../convex/lib/functions'
import { currentLocale, messages, type TextKey } from '../i18n/text'

const t = messages('store')
const settings = messages('settings')
const modals = messages('modals')

/** What a refused write was and what became of the person's change. */
export type Refusal = {
  changes: readonly FieldChange[]
  /** A delete or a link removal, which the notice says was not done. */
  deletes?: boolean
  /** The draft stays in its editor, so the person can save it again. */
  kept?: boolean
  /** The kept draft is a settings field's (lib/savedDraft.ts), which saves
      over the other change only once the person chooses Keep mine. */
  keepMine?: boolean
  /** How many Roadmap changes the refused batch held. */
  batch?: number
  /** How many of the person's changes this one notice line stands for,
      later edits built on the refused one included. */
  count: number
  /** The write waited through a lost connection and the other change was
      made meanwhile. */
  offline?: boolean
  /** The record's name as the person saw it before the refused write, which
      names the record in place of the name on screen. */
  seenName?: string
}

/** Who wrote a value: the person's own seat elsewhere (`you`), a name, or
    unknown (null). */
export type Writer = 'you' | { name: string } | null

/** What the wording needs from the store. */
export type Lookup = {
  /** The record a change is about, as the notice names it: a task key, or
      `this comment on QN-12`, `Ana's access to Website` and so on. */
  record: (change: FieldChange, seenName?: string) => string
  writer: (profileId: string) => Writer
}

/* How the notice names each field, by record kind. */
const WORDS: Partial<Record<FieldChange['record'], Record<string, TextKey<'store'>>>> = {
  task: {
    title: 'fieldTitle',
    description: 'fieldDescription',
    status: 'fieldStatus',
    priority: 'fieldPriority',
    assignee_id: 'fieldAssignee',
    reviewer_id: 'fieldReviewer',
    start_week: 'fieldStartDate',
    end_week: 'fieldEndDate',
    due_date: 'fieldDueDate',
    remaining_hours: 'fieldRemainingHours',
    paused: 'fieldPause',
    parent_id: 'fieldParent',
    project_id: 'fieldProject',
  },
  milestone: { name: 'fieldName', week: 'fieldDate', date: 'fieldDate' },
  project: {
    name: 'fieldName',
    description: 'fieldDescription',
    key: 'fieldKey',
    track_delay: 'fieldDelayTracking',
    review_hours: 'fieldReviewTime',
    lead_id: 'fieldLead',
  },
  team: {
    name: 'fieldName',
    track_delay_default: 'fieldDefaultDelayTracking',
  },
  label: { name: 'fieldName', color: 'fieldColor' },
  profile: {
    org_role: 'fieldRole',
    sign_in_method: 'fieldSignInMethod',
    active: 'fieldStatus',
    name: 'fieldName',
    email: 'fieldEmail',
    can_create_projects: 'fieldProjectCreationRight',
    plannable_hours: 'fieldPlannableHours',
    avatar_storage_id: 'fieldProfilePicture',
  },
  organization: {
    name: 'fieldName',
    date_format: 'fieldDateFormat',
    week_start: 'fieldWeekStart',
    week_one_rule: 'fieldWeekOneRule',
    default_plannable_hours: 'fieldDefaultPlannableHours',
    max_attachment_mb: 'fieldAttachmentSizeLimit',
    project_creators: 'fieldProjectCreators',
    slug: 'fieldAddress',
  },
}

const PLURAL = new Set([
  'fieldRemainingHours',
  'fieldPlannableHours',
  'fieldDefaultPlannableHours',
  'fieldProjectCreators',
])

/* Records whose one checked field is the whole record, so the notice names
   the record alone: "Emil Berg changed this comment on QN-12". */
const WHOLE = new Set<FieldChange['record']>(['comment', 'grant', 'link'])

/* Each editor that keeps a draft sends `expected` only for the fields it
   edits, so the refusal's first change tells where the draft waits. */
function keptTail(first: FieldChange, own: boolean, keepMine?: boolean): string {
  if (keepMine)
    return t(own ? 'keepMineOther' : 'keepMineTheirs', { keepMine: settings('keepMine') })
  if (first.record === 'comment' || (first.record === 'task' && first.field === 'description'))
    return t(own ? 'editorOther' : 'editorTheirs')
  if (first.record === 'milestone')
    return t(own ? 'milestoneOther' : 'milestoneTheirs', { milestones: modals('milestones') })
  return t(own ? 'fieldOther' : 'fieldTheirs')
}

/* The fields of one record's changes as the notice names them. A task's
   start and end date together are its dates. */
function fieldWords(changes: readonly FieldChange[]) {
  const names = new Set(changes.map((c) => c.field))
  const record = changes[0]?.record
  const words: string[] = []
  let plural = false
  for (const field of names) {
    if (record === 'task' && names.has('start_week') && names.has('end_week')) {
      if (field === 'end_week') continue
      if (field === 'start_week') {
        words.push(t('fieldDates'))
        plural = true
        continue
      }
    }
    const key = record && WORDS[record]?.[field]
    if (key && PLURAL.has(key)) plural = true
    words.push(key ? t(key) : field.replaceAll('_', ' '))
  }
  const locale = currentLocale()
  const fields = new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale).format(words)
  return { fields, plural: plural || words.length > 1 }
}

/** Who wrote the values a refusal's `changes` found: one writer for them
    all, or null when they name none or several. */
export function refusalWriter(changes: readonly FieldChange[], look: Lookup): Writer {
  const people = new Set(changes.map((c) => c.by))
  const by = people.size === 1 ? (changes[0]?.by ?? null) : null
  return by === null ? null : look.writer(by)
}

/** The one line a notice shows for refusal `r`. */
export function refusalLine(r: Refusal, look: Lookup): string {
  const first = r.changes[0]
  const link = first?.record === 'link'
  const result = t(r.deletes ? (link ? 'notRemoved' : 'notDeleted') : 'notSaved')
  if (!first) return result
  const record = look.record(first, r.seenName)
  const writer = refusalWriter(r.changes, look)
  let changed: string
  if (WHOLE.has(first.record)) {
    if (writer === 'you') changed = t(r.offline ? 'youChangedOffline' : 'youChanged', { record })
    else if (writer)
      changed = t(r.offline ? 'writerChangedOffline' : 'writerChanged', {
        record,
        name: writer.name,
      })
    else
      changed = t(r.offline ? 'changedOffline' : 'changed', {
        record:
          currentLocale() === 'en' ? record.charAt(0).toUpperCase() + record.slice(1) : record,
      })
  } else {
    const { fields, plural } = fieldWords(
      r.changes.filter((c) => c.id === first.id && c.of === first.of),
    )
    if (writer === 'you')
      changed = t(r.offline ? 'youChangedFieldsOffline' : 'youChangedFields', { record, fields })
    else if (writer)
      changed = t(r.offline ? 'writerChangedFieldsOffline' : 'writerChangedFields', {
        record,
        fields,
        name: writer.name,
      })
    else if (plural)
      changed = t(r.offline ? 'fieldsChangedOffline' : 'fieldsChanged', { record, fields })
    else changed = t(r.offline ? 'fieldChangedOffline' : 'fieldChanged', { record, fields })
  }
  const tail = r.deletes
    ? t(link ? 'checkRemoval' : 'checkDeletion')
    : r.kept
      ? keptTail(first, writer === 'you', r.keepMine)
      : r.batch !== undefined && r.batch > 1
        ? t('roadmapDiscarded', { count: r.batch })
        : r.count > 1
          ? t(writer === 'you' ? 'theseDiscarded' : 'yoursDiscarded', { count: r.count })
          : t(writer === 'you' ? 'thisDiscarded' : 'yourDiscarded')
  return t('notice', { result, changed, tail })
}

/** The most lines one notice shows before it says how many more. */
const NOTICE_LINES = 3

/** The text of a notice holding `lines`, newest last: up to NOTICE_LINES of
    them, then how many more. */
export function noticeText(lines: readonly string[]): string {
  const shown = lines.slice(0, NOTICE_LINES)
  const more = lines.length - shown.length
  return [...shown, ...(more > 0 ? [t('moreNotSaved', { count: more })] : [])].join('\n')
}
