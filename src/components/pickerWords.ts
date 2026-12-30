/* What the server-read pickers say at the end of their lists, and their
   Escape rule, beside the parts that show them (pickerParts.tsx). */
import { currentLocale, messages, type TextKey } from '../i18n/text'
import { sentence } from '../lib/fieldLimits'

const t = messages('projects')

/** The answer of a picker's read with no rows, or of one that failed it. */
export type HeldPick = { state: string; message?: string; reason?: string }

const projectSettings = messages('projectSettings')

export function uncheckedAccess(message: string | undefined) {
  if (!message) return t('accessUnchecked')
  return currentLocale() === 'en' ? message : projectSettings('uncheckedProject')
}

/** What a picker's list says at its end, in its own words. */
export type ChoiceWords = {
  /** the line for `held`, a read with no rows, such as not ready or a
      refusal with the server's sentence */
  held: (held: HeldPick | undefined) => string
  /** a failed read, beside Try again */
  failed: string
  /** a batch the read budget stopped, beside Load more */
  stopped: string
  /** the real end of the list without a search and with no row */
  empty: string
  /** the real end of a search with no row */
  none: string
}

function choiceWords(
  held: ChoiceWords['held'],
  keys: Record<Exclude<keyof ChoiceWords, 'held'>, TextKey<'projects'>>,
): ChoiceWords {
  return {
    held,
    get failed() {
      return t(keys.failed)
    },
    get stopped() {
      return t(keys.stopped)
    },
    get empty() {
      return t(keys.empty)
    },
    get none() {
      return t(keys.none)
    },
  }
}

/** What a people or access picker says of `held`, a read with no rows:
    the server's sentence for a refusal, and its other states in the
    picker's words. */
export function heldLine(held: HeldPick | undefined, people: boolean) {
  if (held?.state === 'refused' && held.message) return sentence(held.message)
  if (held?.state === 'unavailable' || held?.state === 'archived') return t('projectUnavailable')
  return people ? t('peopleNotReady') : t('accessNotReady')
}

/** The Add team or user picker's words, which the New project dialog's
    Project access shares. */
export const ACCESS_WORDS = choiceWords((held) => heldLine(held, false), {
  failed: 'accessFailed',
  stopped: 'accessStopped',
  empty: 'accessEmpty',
  none: 'nothingMatches',
})

/** The words of a list of the organization's teams (teams.picker): Team
    sync's scope menu and the Users page's add form. */
export const TEAM_WORDS = choiceWords(
  (held) => (held?.state === 'refused' && held.message ? held.message : t('teamsNotReady')),
  {
    failed: 'teamsFailed',
    stopped: 'teamsStopped',
    empty: 'teamsEmpty',
    none: 'noMatchingTeams',
  },
)

/** The Add member picker's words on a team's page. A team that is gone
    says so in its own words, since heldLine speaks of a project. */
export const MEMBER_WORDS = choiceWords(
  (held) => (held?.state === 'unavailable' ? t('teamUnavailable') : heldLine(held, true)),
  {
    failed: 'peopleFailed',
    stopped: 'peopleStopped',
    empty: 'membersEmpty',
    none: 'noMatchingPeople',
  },
)

/** A Lead field's words. */
export const LEAD_WORDS = choiceWords((held) => heldLine(held, true), {
  failed: 'peopleFailed',
  stopped: 'peopleStopped',
  empty: 'leadsEmpty',
  none: 'nothingMatches',
})

/** The task label picker's words (panels/LabelPicker.tsx). Its read
    answers no state of its own with no rows, so `held` is a refusal, as of
    a search past its limit, with the server's sentence. */
export const LABEL_WORDS = choiceWords(
  (held) =>
    held?.state === 'refused' && held.message ? sentence(held.message) : t('labelsNotReady'),
  {
    failed: 'labelsFailed',
    stopped: 'labelsStopped',
    empty: 'labelsEmpty',
    none: 'noMatchingLabels',
  },
)

/** The editor's @ mention popup's words (components/mentionSuggestion.ts),
    with the lines a list of people needs beside ChoiceWords': a search on
    its way, a failed Load more under the kept rows, and the cap. */
export const MENTION_WORDS: ChoiceWords & { searching: string; failedMore: string; full: string } =
  {
    held: (held) => taskHeldLine(held, t('mentionUnchecked')),
    get searching() {
      return t('searching')
    },
    get failed() {
      return t('peopleFailed')
    },
    get failedMore() {
      return t('morePeopleFailed')
    },
    get stopped() {
      return t('peopleStopped')
    },
    get full() {
      return t('morePeopleHint')
    },
    get empty() {
      return t('noMatchingMembers')
    },
    get none() {
      return t('noMatchingMembers')
    },
  }

/** What a task's people picker says of `held`, a read with no rows: the
    server's sentence for a refusal, the task gone for `unavailable`, its
    rule past its read budget for `over_budget` (`unchecked`), and names
    not keyed yet for `not_ready`. */
const taskHeldLine = (held: HeldPick | undefined, unchecked: string) => {
  if (held?.state === 'refused' && held.message) return sentence(held.message)
  if (held?.state === 'unavailable') return t('taskUnavailable')
  if (held?.state === 'over_budget') return unchecked
  return t('peopleNotReady')
}

/** The words of a task's Assignee list (components/AssigneeAvatar.tsx
    OwnerPickList). */
export const OWNER_WORDS = choiceWords((held) => taskHeldLine(held, t('ownerUnchecked')), {
  failed: 'peopleFailed',
  stopped: 'peopleStopped',
  empty: 'ownersEmpty',
  none: 'noMatchingAssignees',
})

/** The words of a task's Reviewer list, as OWNER_WORDS. */
export const REVIEWER_WORDS = choiceWords(OWNER_WORDS.held, {
  failed: 'peopleFailed',
  stopped: 'peopleStopped',
  empty: 'reviewersEmpty',
  none: 'noMatchingReviewers',
})

/** The words of Team sync's Mention window (views/teamSync/SyncCard.tsx
    MentionCtl). */
export const RECIPIENT_WORDS = choiceWords((held) => taskHeldLine(held, t('mentionUnchecked')), {
  failed: 'peopleFailed',
  stopped: 'peopleStopped',
  empty: 'recipientsEmpty',
  none: 'noMatchingPeople',
})

/** What the sub-project picker (components/TargetPicker.tsx) says at its
    end and while it cannot list. */
export const TARGET_WORDS = choiceWords(
  (held) =>
    held?.state === 'unavailable' && held.message
      ? held.reason === 'access_unchecked'
        ? uncheckedAccess(held.message)
        : held.message
      : t('targetsNotReady'),
  {
    failed: 'targetsFailed',
    stopped: 'targetsStopped',
    empty: 'targetsEmpty',
    none: 'noMatchingTargets',
  },
)

/** The data attribute of a search box that clears its text on Escape
    before its picker closes. An anchored pop (components/qivo AnchoredPop)
    stays open for that Escape while the box holds text, by the rule
    escapeClearsFirst gives a popover, so the landscape Roadmap's owner
    list and Team sync's reviewer prompt clear first as the popovers do. */
export const ESCAPE_CLEARS = 'data-escape-clears'

/** Keeps a picker's popover open on an Escape in its search box, marked
    `probe`, while the box holds text, which the box then clears. */
export const escapeClearsFirst = (probe: string) => (event: KeyboardEvent) => {
  const field = event.target
  if (field instanceof HTMLInputElement && field.matches(`[${probe}]`))
    if (field.value !== '') event.preventDefault()
}
