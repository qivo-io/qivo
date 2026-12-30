/* What main Search's palette (panels/Palette.tsx) says under its input
   about a page the server answered (search:page): no results, results
   that might be missing, organizations left out, or a page with nothing
   left to show while more follow. It never calls an unfinished search no
   results (the specification's main Search loading). */

import { messages } from '../i18n/text'

const t = messages('inbox')

/** How far a search covered what it was asked to, as search:page answers
    it (convex/lib/mainSearch.ts Coverage). */
export type SearchCoverage =
  | { complete: true }
  | {
      complete: false
      stopped: 'projects' | 'reads' | 'candidates' | 'organizations'
      searched: number
      of: number
    }

/** The lines the palette shows for a page, in order, and the label of the
    button that moves to its Search in choice, when the lines offer one. */
type SearchNote = { lines: string[]; offer: string | null }

export {
  missing as MIGHT_BE_MISSING,
  missingProject as MIGHT_BE_MISSING_IN_PROJECT,
} from '../i18n/locales/en/inbox.json'

/**
 * What the palette says about the page of `text` it shows: its `rows`, its
 * next_cursor `next` and its coverage. A complete search with no rows and
 * no next page has no results; one whose budget, candidate cap or access
 * rule stopped it (`projects`, `reads`, `candidates`) might miss results,
 * with or without rows, and offers a project to search in, or, when the
 * search is of a chosen project (`inProject`), asks for more words; one that
 * left organizations out says so; and a page with no rows that a next page
 * follows says Next goes on. Nothing for a complete page with rows.
 */
export function searchNote(
  text: string,
  {
    rows,
    next,
    coverage,
    inProject = false,
  }: { rows: number; next: string | null; coverage: SearchCoverage; inProject?: boolean },
): SearchNote {
  if (!('stopped' in coverage)) {
    if (rows > 0) return { lines: [], offer: null }
    if (next === null) return { lines: [t('noResults', { text })], offer: null }
    return { lines: [t('emptyPage')], offer: null }
  }
  const missing = coverage.stopped !== 'organizations'
  const left = coverage.searched < coverage.of
  if (missing && inProject) {
    const lines = [t('missingProject')]
    if (rows === 0 && next !== null) lines.push(t('emptyPage'))
    return { lines, offer: null }
  }
  const lines = [missing && left ? t('missingOrgs') : missing ? t('missing') : t('omittedOrgs')]
  if (rows === 0 && next !== null) lines.push(t('emptyPage'))
  return { lines, offer: missing ? t('chooseProject') : t('chooseOrg') }
}
