/* Main Search, the search that Search in the left menu opens, on the
 * server. The app's Search palette (src/panels/Palette.tsx) calls it once
 * typing rests for 250 ms, and once for each page, and never for a text
 * without terms or for the search it already shows. This query trusts the
 * description rows' project and archived copies to narrow its candidates,
 * so it relies on a dry run of internal/descriptionsBackfill that reports
 * zero `missing`, `differ`, `duplicates` and `orphans` on each deployment
 * that serves it (qivo-internal docs/deployment.md). A dry run's
 * `skipped` counts the tasks that have a description row and no copy on
 * their task row, and is no gate.
 *
 * - page: one page of up to 25 task and project results for a search text,
 *   ranked together across every organization where the login holds a
 *   seat, or the narrower scope given (one organization, and in it one
 *   project). Archived tasks come in only with `include_archived`; projects
 *   are live ones only, whatever the toggle. A task matches its number,
 *   title or description, and a project its own name only. Selecting labels
 *   narrows the search to their organizations and keeps only tasks carrying
 *   any selected label (issue_labels by_issue_label and labels by_uuid),
 *   without searching label names. It reads the
 *   caller's profiles, the tasks a text's task numbers name (issues
 *   by_org_num), title and description matches from two Convex search
 *   indexes (issues search_title, issue_descriptions search_description),
 *   at most 512 a source in each place searched, the projects and access
 *   rows that decide what the caller may see, and for each result its task,
 *   its projects and a first subtask (lib/mainSearch.ts). A seat searched
 *   project by project matches the names of the projects it sees with no
 *   query; a seat searched whole asks its organization's project names
 *   (projects search_name, at most 256) and checks each against the
 *   person's project_reach rows (model/projectNav.ts projectSight), and
 *   only once the organization's org_ready row holds nav_at, else it
 *   leaves them out and reports its search incomplete. Its reads stay
 *   within a budget, and `coverage` says when they stopped before covering
 *   everything, as an access check a bound of the caller's own reads
 *   stopped also does (lib/access.ts accessUnchecked), which searches a
 *   person in up to 128 teams in full (lib/mainSearch.ts searchReads); past
 *   that a result it cannot check stays out and the coverage says so.
 *   `next_cursor` says that more results follow.
 *
 * The app calls it once per page, never as a subscription, so a hidden tab
 * reads nothing. */

import { v } from 'convex/values'
import { authedQuery } from './lib/functions'
import { mainSearchPage } from './lib/mainSearch'

export const page = authedQuery({
  args: {
    text: v.string(),
    labels: v.optional(v.array(v.object({ org_id: v.string(), id: v.string() }))),
    include_archived: v.boolean(),
    scope: v.optional(v.object({ org_id: v.string(), project_id: v.optional(v.string()) })),
    cursor: v.optional(v.string()),
  },
  handler: (ctx, a) => mainSearchPage(ctx, ctx.myProfiles, a),
})
