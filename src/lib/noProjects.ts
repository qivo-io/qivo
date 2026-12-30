import { messages } from '../i18n/text'
import { P } from '../store/planner'

const t = messages('workspace')

/* Whether the person sees no project at all is the server's answer
   (components/useHolds.ts, projectNav.holds), since the store holds no
   project. These are the sentences the pages say once it confirmed it. */

/** Why a page is empty for a person who can see no active project, and
    what they can do about it. An organization admin sees, like anyone, the
    projects their own leads, grants and team shares reach, and manages
    every project, so they are told where the organization's projects are
    listed. Anyone else may lack access to projects that exist, which these
    words neither confirm nor deny. */
export function noProjectsHint(): string {
  return P.isAdmin() ? t('noProjectsAdmin') : t('noProjects')
}

/** noProjectsHint for Team sync, which covers the home organization only
    (useHolds with P.homeOrg). A person with seats in more than one
    organization is told which one that is. */
export function syncNoProjectsHint(): string {
  const home = P.orgs.length > 1 ? P.orgs.find((o) => o.id === P.homeOrg) : undefined
  if (!home) return noProjectsHint()
  return P.isAdmin()
    ? t('noSyncProjectsAdmin', { organization: home.name })
    : t('noSyncProjects', { organization: home.name })
}
