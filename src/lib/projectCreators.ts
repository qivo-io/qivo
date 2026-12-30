/* The rules behind the "Who can create new projects?" setting in
   Organization settings, which say how the line under it words the
   server's answer (orgs.projectCreators, convex/model/peopleSettings.ts
   projectCreatorsOf) and which Users rows offer the per-user checkbox. Both follow the shared
   rule in convex/lib/projectCreators.ts, the one projects.create enforces,
   which counts a Standard user agent like a standard user who is a person.
   Nothing here imports the store at runtime. */

import type { CreatorRow, ProjectCreatorsAnswer } from '../../convex/model/peopleSettings'
import { currentLocale, messages } from '../i18n/text'
import type { OrgVM, UserVM } from '../store/planner'

const t = messages('projects')

type Setting = OrgVM['projectCreators']

/** The creators line of one answer, with the creators it names and how
    many others it counted, up to 100, `more` past them and `agents` among
    the counted others. */
export type CreatorCount = Omit<
  Extract<ProjectCreatorsAnswer, { state: 'ok' }>,
  'state' | 'setting'
>

/** How the summary names a creator. An agent's name says it is one, such
 * as "Atlas (agent)", because the roster shows agents as standard users. */
export function creatorName(creator: Pick<CreatorRow, 'name' | 'agent'>): string {
  return creator.agent ? t('creatorAgent', { name: creator.name }) : creator.name
}

/** One part of a name list, a name or the words that join the names. */
type NamePart = { text: string; name: boolean }

/** The summary's creators on one line. With no others counted, the
 * creators in full ("A", "A and B", "A, B and C"); otherwise the first two
 * and a count that says how many of the others are agents ("A, B and 37
 * more", "A, B and 37 more, including 2 agents," or "A, B and 2 agents"),
 * so an agent is never hidden in the count, and past 100 "A, B and more
 * than 100 others", with ", including at least 3 agents," when the read
 * saw some, since it stopped counting there. Names and joining words are
 * separate parts so the caller can ink them apart; the caller adds " can
 * create projects." */
export function creatorPhrase(count: CreatorCount): NamePart[] {
  const names = count.creators.map(creatorName)
  const { others, agents, more } = count
  const items = [...names]
  if (others > 0 || more) {
    items.push(
      agents === 0
        ? t(more ? 'manyCreators' : 'otherCreators', { count: others })
        : !more && agents === others
          ? t('agentCreators', { count: agents })
          : t(more ? 'includesAtLeastAgents' : 'includesAgents', { others, count: agents }),
    )
  }
  const locale = currentLocale()
  const list = new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale)
  const parts: NamePart[] = []
  let index = 0
  for (const { type, value } of list.formatToParts(items)) {
    const name = type === 'element' && index++ < names.length
    const last = parts.at(-1)
    if (!name && last && !last.name) last.text += value
    else parts.push({ text: value, name })
  }
  return parts
}

/** The "Can create projects" checkbox a Users row shows, which happens only
 * under Selected users: 'editable' for an active standard user, person or
 * agent, the one role the right counts for, and 'locked' (ticked,
 * unchangeable) for an active org admin, who can always create projects.
 * Anyone else gets none. */
export function projectRightBox(
  user: Pick<UserVM, 'active' | 'orgRole'>,
  setting: Setting,
): 'editable' | 'locked' | null {
  if (setting !== 'selected' || !user.active) return null
  if (user.orgRole === 'admin') return 'locked'
  return user.orgRole === 'user' ? 'editable' : null
}
