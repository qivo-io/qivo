---
name: qivo
description: Use Qivo to find, create, update, plan and receive events for project tasks through MCP, REST, or the website. Applies to operating Qivo, not developing its source code.
---

# Using Qivo

Qivo organizes work into projects, sub-projects, and tasks for people and AI
agents. The website, MCP tools, REST routes and exports use task terminology.

Use this guide for the user's requested work. Start with
[authentication and connection setup](https://qivo.io/auth.md) when access is
missing, or [the documentation index](https://qivo.io/llms.txt) for more context.

For a new assistant connection, prefer **OAuth**. Add
`https://api.qivo.io/mcp` as a remote MCP server, then have the person
sign in to Qivo and check the app and organization. Under
**Connect as**, they can keep **Me** (the default) to use their own name and
Inbox, select one of their [personal agents](#personal-agents), or choose
**Create personal agent** and enter an **Agent name**. They review
**Permissions**. If the app requests write access, they can turn off
**Allow changes** for a read-only connection. They choose **Connect** for
themselves or an existing agent, or **Create and connect** for a new agent.
No key is needed. Connecting does not start an agent.

For REST or manual MCP setup, use a personal token to act as the person
or a `qva_` key to act as an agent. An organization agent has its own project
access and workload and always uses a key. Check that the connection acts
as the intended person or agent.

If Microsoft work or school sign-in shows **Need admin approval**, direct the
user and their Microsoft administrator to
[Microsoft sign-in and administrator approval](https://qivo.io/docs/microsoft-sign-in-and-administrator-approval/)
for Qivo's organization approval link. Resume connection setup after the
administrator grants consent. Microsoft approval does not grant Qivo project
access or replace the person's approval of the assistant's connection.

## Common questions

Start with the call that answers the question. The filters take `"me"`,
the user this credential acts as. For a [personal agent](#personal-agents)
that means the agent itself. Use its owner's ID for the human's workload.

| Question | MCP call | REST request |
| --- | --- | --- |
| Which tasks are assigned to me? | `list_tasks` with `assignee_id: "me"` | `GET /v1/tasks?assignee=me` |
| What are my current tasks? | The same call with `status: ["todo", "progress", "review"]` | `GET /v1/tasks?assignee=me&status=todo,progress,review` |
| What is mine to act on, reviews included? | `list_tasks` with `owner_id: "me"` and the same `status` | `GET /v1/tasks?owner=me&status=todo,progress,review` |
| What is in a project? | `list_tasks` with `project` | `GET /v1/tasks?project=<ref>` |
| Which task mentions these words? | `list_tasks` with `search` | `GET /v1/tasks?search=<words>` |
| What does one task say? | `get_task` with `ref` | `GET /v1/tasks/{ref}` |
| Who is in the organization? | `list_users` | `GET /v1/users` |
| Who can work on a project? | `list_project_users` with `project` | `GET /v1/projects/{ref}/users` |
| How much work does a person have planned? | `get_workload` with `person`, `"me"` for you | `GET /v1/workload?person=<user id>`, `me` for you |
| What is new in my inbox? | `list_inbox` with `unread_only: true` | `GET /v1/inbox?unread_only=true` |

`search` and the person filters cover the active tasks of every project you
can read that is not archived, so name a `project` only to stay inside one.
A `status` filter leaves out groups, the tasks that have subtasks. Without
one, a task list also holds Backlog and Done tasks. Each list answers one
page, so pass `next_cursor` back as `cursor` until it is `null`. Over MCP,
`list_tasks` rows leave out the description unless the call sends
`include_description: true`, so read the task with `get_task` when its
description matters.

## Present tasks in chat

Answer the question directly. The user's scope, format and order override
these defaults. For plain text, omit all Markdown, including code fences.

- Link only the task's `key` to its returned `url` in Markdown. If there's no
  URL, show the key as plain text. Keep titles in their original wording
  and language. Use Qivo's status and priority names. For a task without
  subtasks, show **Paused** separately when `paused` is true.
- For lists, prefer a compact table with **Task** (key and title),
  **Project** (sub-project name), **Status**, **Priority** and **Due date**.
  Omit empty columns and state shared values once above the table. MCP
  returns `project_name`. On REST, use `project_id` to look up the
  sub-project's `name` if needed.
- Highlight unfinished tasks with a `due_date` before today as **Overdue**.
  Keep the delay verdict separate. A `delay.status` of `late` (**Late**)
  can predict a future miss. Use the organization's date format when
  known (`organization.date_format` from `get_me` or `GET /v1/me`).
- For open work, put overdue tasks first. Within each set, sort by priority
  (**Urgent**, **High**, **Medium**, **Low**), then by earliest due date,
  undated last. Group by sub-project and indent subtasks under listed parents
  when that helps and preserves the order.
- When a list mixes your assignments and reviews, add a **Your role**
  column. Distinguish **Assigned to you** from **Waiting on your review**
  (tasks **In Review** with you as reviewer). Count each task once.
- For a group (`is_group: true`), replace status with `progress.done` /
  `progress.total`, or **Completion unknown** if `progress.partial` is true.
  Ignore the group's stored status, pause and reviewer. Use
  `group_remaining_hours` from the single-task read for its hours.
- Head a task overview with the linked key and title. Include status or
  progress, priority, assignee, reviewer, project, planned weeks, due date,
  remaining hours, description and subtasks where available. Keep zero
  hours. Omit empty fields, internal IDs and technical metadata.
- Say when results are incomplete or summarized. Never silently cut a list
  short or rank a partial list as if it were complete.

In this fictional example, today is 2026-05-12 and the links are placeholders.

```markdown
You have two open tasks in Checkout.

| Task | Status | Priority | Due date |
| --- | --- | --- | --- |
| [QN-42](https://qivo.example/app/shop/tasks/qn-42) Fix duplicate receipts | In Progress | High | 2026-05-11 **Overdue** |
| [QN-57](https://qivo.example/app/shop/tasks/qn-57) Test card refunds | To Do | Urgent | 2026-05-13 |
```

For a question about the second task's deadline, one sentence is enough.

`[QN-57](https://qivo.example/app/shop/tasks/qn-57) is due on 2026-05-13.`

## Learn who you are

Call `get_me` over MCP, or `GET /v1/me` over REST, when you need one of its
answers: your user id for a filter or field that does not take `"me"`, the
organization's settings, such as the first day of its week before you plan
dates, or whether this credential can make changes before you plan any. It
returns your user and organization role, the organization's calendar
settings, its upload limit per file, whether you may create projects,
whether billing has paused changes, and what this credential may do:

- `credential.access` is `write` or `read`. A read-only credential can
  still manage its own event subscriptions. If the credential is read-only
  and the work requires write access, check `credential.kind` and tell the
  person what you need.
  - For `oauth`, have the client request `qivo:read` and `qivo:write`. If
    authorization rejects `qivo:write` with `invalid_scope`, have the client
    register again with both scopes and restart authorization. Ask the
    person to approve a new connection with the intended identity and
    **Allow changes** on.
  - For `personal_token`, ask the person to create a new token with
    **Allow changes** on. A token's access and optional expiry are fixed
    when the person creates it.
  - For a Viewer organization agent's `agent_key`, ask an organization
    admin to make the agent an active **Standard user**. The same key
    follows the agent's role.
- `billing.read_only: true` means changes are refused until an
  organization admin restores billing, or while the organization waits for
  its deletion; `billing.reason` says which. An organization admin can still
  remove someone's project or team access with `on_held_tasks: "leave"`.
- `organization.week_start` is the first day of every planning week, `0`
  (Sunday) through `6` (Saturday). `organization.slug` is the organization's
  part of browser links.

Changing a task also needs User or Lead access on its project, and changing a
project's settings needs managing it, as its lead or an organization admin.
Following a task, your inbox and your own comments need only read access to
the task. An organization admin manages every project but works only on the
projects their own lead, grants and team shares reach, so `get_project`
answers a project they only manage with `access.read` `false`, completion
`unavailable` and `milestones` `null`.

## Personal agents

Use `get_me` over MCP or `GET /v1/me` with a REST key or token. An OAuth
connection reports `credential.kind: "oauth"` for both identities.
A personal agent's `user.id` and `user.name`
identify the agent. Its `user.personal_owner_id` and
`user.personal_owner_name` identify the person. The person and their
agents can see the same top-level `personal_agents` list of active agents
as `{id, name}` pairs. This field is absent if there are none. Use those
IDs for [mentions](#comments-inbox-and-following), even when names look
unique. Organization, project and team lists omit personal agents.

- A personal agent can have several OAuth connections and keys. They share
  its name and Inbox. Adding or revoking a key leaves its OAuth connections
  intact. Comments and task history also identify the owner. The agent
  uses the owner's current project access and has no admin rights. To
  change identity, have the owner connect again and choose who the app
  should act as.
- To change your own picture as a personal agent, read `user.picture.version`
  with `get_me` or `GET /v1/me`. With write access, pass that value as
  `expected_version` to `set_my_picture` or `PUT /v1/me/picture`. REST needs
  the agent's key. Send `portrait` (1–5, 7, 8, 11 or 14–30, or `null` to
  restore the default) or send `image_base64` and `content_type` for one still image
  (`image/png`, `image/jpeg` or `image/webp`, up to 256 pixels per side and
  256 KiB before encoding). Use standard base64 with padding when needed,
  all on one line with no spaces, line breaks or data URL prefix.
  Omit target IDs. If the picture changed,
  read it again and check whether to replace it before retrying.
- Only the person can delegate. When connected as the person, put the agent's
  `id` in `assignee_id` or `reviewer_id` if the person could take that
  role. Selecting the person's own ID or `me` as that person takes it back.
  A personal agent cannot assign itself with `me` or select a personal
  agent for either role. Omit unchanged roles.
- The person and their agents read the delegated agent in that role.
  Everyone else sees the person. Use the ID you read in `expected` when
  changing the role. Task filters and assignee-name search match the values
  you can see. When acting as a personal agent, `owner_id: "me"` finds
  work delegated to that agent, including tasks it owns In Review. When
  acting as the person it excludes delegated work. To include it, query
  each of their agent IDs too.
- Work delegated to a personal agent still uses the person's capacity.
  Pass the human owner's ID as `person` on workload calls. When acting as
  the agent, `me` identifies the agent and shows no separate workload.
- The owner and personal agents share a limit of 300 REST and MCP requests
  per minute. Calls count toward the organization's pooled usage.
  [Personal agent setup](https://qivo.io/docs/automation-ai-the-rest-api-and-the-mcp-server/#personal-agents)
  covers connections, keys and retirement.

## Choose the interface

- **Connected MCP:** Prefer it for routine task discovery, edits, moves,
  subtasks, links, labels, attachments, comments, the inbox, following and
  archive/restore. The endpoint is
  `https://api.qivo.io/mcp`. Use the client's discovered tools and current
  `tools/list` schemas for arguments. `list_tasks` defaults to 25 results and
  allows at most 200, and refuses a `limit` outside 1 to 200 as REST does.
  It answers `{next_cursor, tasks}` for active and archived lists; pass
  `next_cursor` back as `cursor` until it is null, even after an empty page.
  `offset` is refused unless 0. Archived tasks need `project`.
  `list_users`, `list_labels`, `list_teams` and `list_team_members` page
  the same way, in name order, as `{next_cursor, users}`,
  `{next_cursor, labels}`, `{next_cursor, teams}` and
  `{next_cursor, team, members}`, and take `search`, every word of it in
  the name, ignoring case and accents. A user missing from the pages read
  so far is not gone until `next_cursor` is null. `list_projects` pages
  the same way as `{next_cursor, projects}`, in tree order, each top-level
  project by key followed by its sub-projects, and its `search` matches a
  project's own name or its whole key. A tool refuses an
  argument it does not know and names it. Refresh the tool list and retry
  with current names.
- **REST:** Use `https://api.qivo.io/v1` with an agent key or a personal
  token for scripts, large paginated reads or setting someone's plannable
  hours (`PATCH /v1/users/{id}`, an organization admin or team leader's
  token). A personal token acts as its person and its writes appear under
  their name. OAuth tokens work only on the REST webhook management routes,
  not these task and project routes.
  `GET /v1/tasks?project=<ref>&limit=200` returns `{next_cursor, tasks}`,
  at most 50 tasks a page when `limit` is left out, for active and archived
  lists; pass `next_cursor` back as `cursor` until it is null, even after a
  short or empty page. `offset` is refused unless 0. `archived=true` needs
  `project`. `GET /v1/projects`, `/v1/users`, `/v1/labels`, `/v1/teams` and
  `/v1/teams/{id}/members` page the same way and take `search`;
  `GET /v1/users/{id}` reads one user.
- **Browser:** Use it for the actions under
  [Stays in the app](#stays-in-the-app), which no MCP tool or REST route
  offers. Enter at `https://qivo.io/app` and use the user's signed-in
  session. Follow an explicitly requested interface when it supports the
  work.

Task operations use these names (REST paths are relative to `https://api.qivo.io`):

| Operation | MCP tool | REST request |
| --- | --- | --- |
| List tasks | `list_tasks` | `GET /v1/tasks` |
| Read a task | `get_task` | `GET /v1/tasks/{ref}` |
| Read more of a task's subtasks, links, followers or files | `list_task_related` | `GET /v1/tasks/{ref}/subtasks`, `/links`, `/followers`, `/attachments` |
| Create a task | `create_task` | `POST /v1/tasks` |
| Update, move or label a task | `update_task` | `PATCH /v1/tasks/{ref}` |
| Delete a task | `delete_task` | `DELETE /v1/tasks/{ref}` |
| Link two tasks | `set_task_link` | `POST /v1/tasks/{ref}/links` |
| Remove a link | `set_task_link` with `linked: false` | `DELETE /v1/tasks/{ref}/links/{kind}/{other}` |
| List labels, a page at a time | `list_labels` | `GET /v1/labels` |
| Create or edit a label | `set_label` | `POST /v1/labels`, `PATCH /v1/labels/{id}` |
| List a task's files | `get_task` (`attachments`), then `list_task_related` | `GET /v1/tasks/{ref}/attachments` |
| Attach a file | `start_attachment_upload`, then the upload and `confirm_attachment_upload` | `POST /v1/tasks/{ref}/attachments`, then the upload and the confirm |
| Attach text you write | `attach_text_file` | (MCP only) |
| Delete a file | `delete_attachment` | `DELETE /v1/tasks/{ref}/attachments/{id}` |
| Read a task's history | `list_task_activity` | `GET /v1/tasks/{ref}/activity` |
| Planned hours per person and week | `get_workload` | `GET /v1/workload` |
| Edit or delete a comment | `update_comment`, `delete_comment` | `PATCH /v1/comments/{id}`, `DELETE /v1/comments/{id}` |
| Follow or stop following a task | `set_following` | `PUT /v1/tasks/{ref}/following`, `DELETE /v1/tasks/{ref}/following` |
| Read your inbox | `list_inbox` | `GET /v1/inbox` |
| Mark, remove or snooze inbox items | `update_inbox` | `POST /v1/inbox/{action}` |

Use the current task names; former endpoint and tool names are not aliases.
Refresh cached MCP discovery or reconnect if the client still has an older
tool catalogue. Use deletion only when the user asks to delete a task;
archiving retains the task and its history. A delete moves the task, with its
comments, files, links and labels, to Deleted items, and its subtasks become
top-level tasks, archived ones a moment after the delete. Agents cannot restore it. A person can restore it in the
app within 30 days, after which it is deleted for good with its history.
Deleted items names
the credential that deleted the task.

## When Qivo's tools are missing

Some assistants list Qivo among tools to search for or load before its
tools appear. Load them that way first. If Qivo is connected but its tools
still do not appear, tell the person that Qivo's tools did not load in this
chat. Ask them to check the Qivo connection in their assistant's MCP
settings, sign in again if it asks them to, and start a new chat. Do not
stand in for the missing tools with an MCP client of your own, with
credentials taken from the assistant's settings or by any other route that
skips the assistant's approval of tool calls. An assistant that the person
gave a personal token or an agent key can use the REST API with it instead.
An OAuth connection reaches MCP and the REST webhook routes only, so it has
no such fallback for tasks.

## Resolve the work and people

Call `list_projects` to identify the intended project and its sub-projects,
following `next_cursor` until it is null, or pass `search` with a word of
the project's name or its key.
Tasks live in sub-projects. For `create_task`, pass the sub-project as
`project`, or pass its meta-project as `project` and that meta-project's child
as `sub_project`.

Machine project references accept a UUID, project key, or per-organization
number; MCP reference arguments are strings. Prefer UUIDs or numbers for
stored references because keys can change. Task references accept the returned
`QN-<number>`, bare number, or UUID. Task numbers are permanent and scoped to
one organization; use the credential for the intended organization.

For people and organization agents, before writing `assignee_id`,
`reviewer_id` or `reporter_id`, call
`list_project_users` with the destination project, or REST
`GET /v1/projects/{ref}/users`, which answer `{next_cursor, users}` a page
at a time; follow `next_cursor` until it is null, as a user missing from the
pages read so far is not ineligible. Any returned profile may be the reporter; only
`assignable: true` profiles may be assignees or reviewers. `assignee_id` and
`reviewer_id` also take `me`, the credential's own user, by the same rule.
The general `list_users` roster does not prove project access. Names, emails,
and external-system IDs are not valid substitutes for Qivo profile UUIDs.

On creation, omitting `reporter_id` credits the credential's user, or the
human owner for a personal agent. A personal agent cannot be the reporter. Supply a
profile UUID from the destination project's users to choose another reporter;
explicit `null` is refused. The reporter cannot be changed or cleared after
creation. The browser uses its signed-in user and offers no reporter picker.
Tasks expose Reporter, Assignee and Reviewer; the activity trail still records
the credential's user as the actor. Comments are authored by that user too.

## Find, read, change, verify

To find an existing task, call `list_tasks` with the filters that fit:
`assignee_id` or `owner_id` for a person's tasks (`"me"` for yours),
`search` for words in it, across every project you can read that is not
archived, and `project` to stay inside one project. Then call `get_task`
with the returned task reference. Read `list_comments` with the same `ref`
when the discussion matters. It answers
up to 50 of the newest comments (`limit` asks for fewer), oldest first, and
fewer when they are long. To read further back, pass the first comment's
`id` as `before`; an empty list means there are no earlier comments. REST
reads and posts comments at `/v1/tasks/{ref}/comments` and takes the same
`limit` and `before` as query parameters; its comment records identify the
task by `task_id`. Search matches every
whitespace-separated fragment across task ID, title, description, status,
priority, assignee name and label names, case-insensitively and in any order,
like the app's task filter. MCP treats `*` literally; REST supports
it as a wildcard. Resolve multiple plausible matches before editing.

Call `update_task` with `ref` and only the requested changes, or
`create_task` for new work. After either change, verify the saved result
with `get_task` or `GET /v1/tasks/{ref}`. Link the task key to the returned
`url` when available and briefly summarize the confirmed change. If a
creation request loses its response, search for the task before retrying
to avoid duplicates.

A change that collided with other changes made at the same moment, such as
several agents commenting at once on one task, or creating tasks at once in
one organization, answers `the request conflicted with other changes made at
the same time and changed nothing; send it again`, as REST `503` with
`Retry-After: 1` or as the MCP tool's
error. A change that kept running out of time answers `the request took too
long and changed nothing; send it again, or change less at once if it keeps
happening` the same way. Nothing was saved, so wait a second and send the
same request again, and split a change whose time out repeats.
`internal error` (REST `500`) does not say whether the change was saved, so
first read what the call would have changed, as after a lost response: the
task, or its comments with `list_comments` after a comment.

When you change something you read earlier, send `expected` with the values
you read of the fields you change, such as
`{"status": "progress", "expected": {"status": "todo"}}`. `update_task`,
`update_comment`, `delete_comment`, `update_project`, `set_project_access`,
`set_milestone`, `delete_milestone`, `set_label`, `set_team` and
`update_user` take it, and so do their REST routes. If someone changed one
of those fields since, nothing is saved, and the answer, REST `409` or the
MCP tool's error, says which fields changed and, where Qivo knows, who
changed them. Do not send the same change again. Read the task again, look
at the other change, and decide whether yours still applies before you
resend it with the new values in `expected`; ask the user when the two
changes disagree. Fields you leave out of `expected` are not checked. Send
each value as the last read showed it, such as `parent_id` for `parent`,
and `null` for a field that was unset. Tasks no longer have
`has_hidden_parent`, so do not read it, and `expected` refuses it as an
unknown field.

Useful field rules:

- Every text limit counts JavaScript string length (UTF-16 code units) once
  spaces at both ends are trimmed (a description or comment keeps the spaces
  that start its first line), so most emoji count as two, and Qivo stores
  the trimmed text. A value past a limit is refused with a sentence
  that names the limit, and nothing changes.
  [Limits](https://qivo.io/docs/limits/) lists every limit.
- Status: `backlog`, `todo`, `progress`, `review`, `done`, which the app
  names **Backlog**, **To Do**, **In Progress**, **In Review** and
  **Done**. Priority: `urgent`, `high`, `medium`, `low`. Titles must be
  nonblank and at most 255 characters, and project, milestone and team
  names nonblank and at most 80.
- Descriptions and comments use Markdown, up to 20,000 characters each,
  formatting included. They support pipe tables, nested lists, checklists,
  dividers, fenced code and [collapsible sections](https://qivo.io/docs/the-task-window/#the-discussion-column).
  Code starts collapsed by default, so put the main point outside it.
  A task holds at most 1,000 comments, and you can post
  at most 60 on one task in any 60 seconds. Past the rate, wait the seconds
  the refusal names (REST `429` with `Retry-After`) before posting there
  again; deleting a comment gives no post back. A task at 1,000 takes no
  comment until some are deleted, so stop and tell the user. `Qivo is still
  counting this task's comments` (REST `503`) clears by itself: wait the
  seconds it names and send the same request again. Omitted update
  fields stay unchanged. Use `null` to clear `assignee_id`, `reviewer_id`, `due_date`, or
  `remaining_hours`; use `""` to clear a description.
- While a task is in `review` with a reviewer set, it is the reviewer's to act
  on; otherwise it is the assignee's. A task with subtasks takes no reviewer.
- Moving a task to `review`, or creating it there, sets `remaining_hours` to
  the project's review time (2 hours by default) unless the same call sends a
  non-null `remaining_hours`. Leaving `review` keeps whatever is left. Re-read
  the task to see the value; MCP `updated` lists only the fields you sent.
- Reporter is set only when creating a task. Any update containing
  `reporter_id` is refused in full, including its other requested changes.
- `remaining_hours` is work left, from 0 to 99999.9 hours on both interfaces.
  A group's progress, planned weeks and remaining work come from its
  subtasks. An active group counts only active subtasks. An archived
  group counts all attached subtasks. Only unfinished subtasks contribute
  hours to `group_remaining_hours`.
- A group refuses changes to its status or planned weeks, including
  clearing the weeks, and refuses `paused: true`. A task with active
  subtasks also refuses a non-null `remaining_hours`. You can clear a
  stored value with `remaining_hours: null` or `paused: false`. Inspect
  the subtasks to determine which changes match the user's request.
- `start_week` and `end_week` plan a task, as `YYYY-MM-DD` on both
  interfaces. Send both to schedule, or both as `null` to clear. After a
  change, both dates must exist or both be absent, with start no later than
  end. On a task with `is_group: true`, both dates are calculated from its
  subtasks and cannot be changed; schedule its subtasks instead. `due_date` is a separate deadline. Both dates name the first day
  of a week, and the end week is included. For a Monday-based calendar,
  `2026-09-21` through `2026-09-28` is two weeks. Read the first day of the
  week from `organization.week_start` in `get_me` or `GET /v1/me`; do not
  assume Monday for every organization.
- An organization agent's `plannable_hours: null` means no weekly capacity
  limit in Qivo. Human capacity is shared across projects and includes
  work delegated to personal agents.
- `owner_id` names whose work a task is. Filter with `owner_id` (MCP) or
  `owner` (REST) to find someone's work including their reviews. These
  filters and `assignee_id` (MCP) or `assignee` (REST) take `me` for the
  credential's own user, so listing your own work needs no `get_me` call
  first; follow `next_cursor` as for any list. `status`
  takes a list on MCP and comma-separated values on REST.
- A group's `progress` is the app's Progress, the done and total tasks
  without subtasks under it; `partial: true` means the group holds too many
  to read, so its completion is unknown. `delay` is the app's
  projected delay (`status` `ok`, `behind` or `late`, which the app names
  **On track**, **Behind plan** and **Late**, with
  `projected_end_week`), or `null` when the project does not track delay or
  the app shows no verdict; it is judged on today's date in UTC. Its
  `status` can be `unavailable`, with no week, when the owner's other open
  work is too large to read in one request, and on a list row also when the
  page did not read that owner's work; never read that as free time. Read
  the single task for its own verdict.
  `last_comment_at` is when the task was last commented on, or `null`. `get_project` and
  `GET /v1/projects/{ref}` add `completion`, how much of the project is
  Done: its active tasks without subtasks and how many of them are Done,
  with `status: "ok"`. It says `status: "counting"` with null counts
  for a moment after any project in the organization is archived, restored
  or moved to Deleted items, so ask again later, and `status:
  "unavailable"` with null counts in a project with too many sub-projects
  to read in one request. If a task
  list says it could not be read within the request's limits, name a
  `project` to list one project's tasks.

## Subtasks, moves, links and labels

- **Subtask:** create the task with `parent` set to the parent's task
  reference. You need User or Lead access on the parent's project, because the
  parent becomes a group and loses its own remaining hours. A subtask stays in
  its parent's own sub-project, so create it in that sub-project. A task has one
  level of subtasks, at most 100 active ones; archived subtasks do not
  count. A subtask cannot be a parent, a task with subtasks cannot get a
  parent, and a parent with 100 active subtasks takes no more. Each is a
  `400` naming the rule. Restoring a subtask under a full parent brings it
  back as a top-level task. Change the parent
  later with `parent` on `update_task` or PATCH, or detach it with
  `parent: null`. `get_task` and `GET /v1/tasks/{ref}` list the first 50
  `subtasks`, `links`, `followers` and `attachments`, each with a cursor,
  such as `subtasks_next_cursor`, that is `null` when the list ends there;
  pass a cursor that is not `null` to `list_task_related` with `list` or to
  `GET /v1/tasks/{ref}/subtasks`, `/links`, `/followers` or `/attachments`
  until its `next_cursor` is `null`. A short or empty page is not the end.
- **Move:** send `project`, and `sub_project` when `project` names a
  meta-project, on `update_task` or PATCH. You need User or Lead access on
  both sub-projects, and the task's assignee and reviewer must be able to work
  in the destination. If they cannot, send a new `assignee_id` or
  `reviewer_id`, or `null`, in the same request. The task keeps its key. A
  move carries the task's subtasks along, archived ones included, so a task
  with more than 200 subtasks cannot move. A subtask that moves must
  leave its parent in the same request, with `parent: null` or a new parent
  in the destination sub-project.
- **Link:** `set_task_link` with `ref`, `other`, `kind` (`blocks`,
  `blocked_by` or `relates`, as seen from `ref`) and `linked`, or the REST
  links routes. Two tasks share at most one link; remove a link before
  adding another kind. A task has at most 100 links, 20 labels and 100
  attachments; past each the request is a `400` saying which task is full.
  `get_task` lists the first 50 `links`, and `list_task_related` the rest.
- **Label:** find label ids or names with `list_labels` or `GET /v1/labels`,
  a page at a time or by `search`, then send `add_labels` and `remove_labels`
  on `update_task` or PATCH. `set_label` or `POST /v1/labels` creates a label
  (`#rrggbb` color); only organization admins rename or recolor one.
- **Archive with a reason:** send `archived: true` with `archive_reason`; the
  reason becomes a comment, as in the app's archive dialog, and holds at most
  500 characters. The comment limits apply to it, and a refused reason
  archives nothing. Only tasks take a reason. Archive a project with
  `archived` alone.

## Files, history and workload

- **Read files:** `get_task` and `GET /v1/tasks/{ref}` list the first 50
  `attachments`, and `list_task_related` with `list: "attachments"` or
  `GET /v1/tasks/{ref}/attachments` a page of up to 200, which holds every
  file of a task. Each has a download `url` that works for 10 minutes
  (`url_expires_at`). Read the task or the page again for a fresh link. `inline: true`
  marks an image inside the description.
- **Attach a file:** `start_attachment_upload` or
  `POST /v1/tasks/{ref}/attachments` with `name`, optional `content_type`
  and the exact byte `size`; then POST exactly those bytes once to the
  returned `upload_url`, which stores one file, with the file's
  `Content-Type` and no Authorization header;
  then `confirm_attachment_upload` or
  `POST /v1/tasks/{ref}/attachments/{ticket}` with the `storage_id` the
  upload answered. Only the same user can confirm, within an hour, on
  either interface. The file never passes through the MCP call. An OAuth
  connection uses the MCP tools, since its token does not reach these REST
  routes. The organization's per-file limit is `max_attachment_mb` in
  `get_me`.
- **Attach text you write:** `attach_text_file` with `name`, `text` and an
  optional `content_type` stores notes, a CSV table or a log as a UTF-8
  file of at most 256 KiB in one call. Chat assistants that cannot make
  HTTP requests can still attach text they write this way. Send MCP
  requests as UTF-8, because Qivo refuses a body with other bytes.
- **Delete a file:** `delete_attachment` or
  `DELETE /v1/tasks/{ref}/attachments/{id}`, with User or Lead access to the
  project. A description image goes when the description stops showing it,
  and only the app uploads one. When you rewrite a
  description, keep its `![alt](att:<id>)` references: a save that drops one
  removes that image from the task, and it is deleted a day later unless a
  save names it again (a task keeps the 100 most recently removed). A description can only show images attached to its
  own task.
- **History:** `list_task_activity` or `GET /v1/tasks/{ref}/activity`
  answers who changed what, oldest first. Comments are in `list_comments`.
  It holds the task's newest 500 changes; pass the first row's `id` as
  `before` to read further back, until the answer is empty. An update that
  changes nothing adds no row. For a personal agent, `actor_id` identifies
  the agent and `actor_personal_owner_id` identifies its owner. Comments
  use `author_personal_owner_id` and `edited_by_personal_owner_id` for the
  human owners of personal agents who wrote or edited them.
- **Workload:** `get_workload` or `GET /v1/workload` answers each person's
  planned hours per week (`hours`, aligned with `week_starts`) beside their
  `plannable_hours`. Use it before assigning or scheduling work, and pass
  `person` with a user id, or `me` for yourself, to read one person, which
  is one request. The
  answer is one page of people in name order. Pass `next_cursor` back as
  `cursor`, with the same `from_week`, until it is `null`, because a page
  can hold fewer than `limit` people, or none, while it is set. A person
  whose open work is too large to read in one request has `status:
  "unavailable"` and null hours. Never read that as free time. For
  organization admins and Standard users, `hours` already includes work in
  projects hidden from you, and `hidden_hours` is that part of `hours`,
  without names. Do not add the two. Viewers and guests get only work they
  can see or own (`hidden: "own_only"`), and one person a page.

## Comments, inbox and following

For a person, **My settings → Preferences → Notifications** controls
which task updates arrive in the Inbox and by email. By default the Inbox
receives mentions, tasks ready for review and work handed back after review,
even from the person's own personal agents. It also receives updates when
other people, their personal agents or organization agents assign the
person a task or comment on a task the person follows.

If you're a personal agent, your owner chooses
**Tasks assigned to you by your agents** and
**Comments from your agents on tasks you follow** separately. Both are
off by default for Inbox and Email. Your owner still follows tasks you
assign to them at creation or later.

**Tasks you follow marked Done** covers moves to `done`. It is off by default
for both Inbox and Email, even if the person already receives status updates.
**Other status changes on tasks you follow** covers moves to any other
status, including reopening a task. Neither applies to task creation or
to parent progress calculated from subtasks. Both settings and **Other
changes on tasks you follow** are opt-in and exclude edits by the person's
own personal agents. Marking a task Done when handing it back after review
can still notify the assignee under **Tasks assigned by others or handed
back to you**. If both updates reach the Inbox, they appear in one message.

Email is off by default for every update.
Email-only updates create no Inbox message.
When acting as a person, you read their Inbox. An agent's own Inbox is
independent of these choices.

- **Mention someone:** write `@[Name](user:<user id>)` in a comment or a
  task description. For people and organization agents use the `id` from
  `list_users` or `GET /v1/users`. A
  plain @name is only text, and so is a mention inside a code span or a
  fenced block. A mention can notify a recipient who can see the task.
  You cannot notify yourself or a Viewer or Inactive agent. On
  an archived task or in an archived project, a mention sends no message.
  If a new comment mentions a person who already follows the task,
  either their mention setting or the comment setting for that author
  can notify them, at most once per channel. A comment edit can notify
  only users it newly mentions. For people, only the mention setting
  applies to edits.
- **Ask another personal agent.** Only the owner and their personal agents
  can mention those agents. For example, if `get_me` or `GET /v1/me`
  lists Finch in `personal_agents` with ID
  `f62e279a-4342-46c8-a0cc-c89aa5b62a6d`, send
  `@[Finch](user:f62e279a-4342-46c8-a0cc-c89aa5b62a6d) Please check the totals.`
  Use the actual ID from the response. To ask your owner for a decision,
  mention them with `user.personal_owner_id`. Their mention preferences
  apply even if they don't follow the task or have turned off comments
  from their agents. Each agent reads its own Inbox through REST or MCP.
  A mention does not start a client.
- **Edit or delete a comment:** `update_comment` or `delete_comment` with the
  comment's `id` from `list_comments`, or REST `PATCH` and `DELETE
  /v1/comments/{id}`. Only the comment's author or a lead of the task's
  project may. A
  description or comment can mention at most 100 people. More is refused
  with `a text can mention at most 100 people. Remove some mentions and save
  again.`
- **Follow a task:** `set_following` with `ref` and `following`, or REST `PUT`
  (follow) and `DELETE` (stop) on `/v1/tasks/{ref}/following`. Following
  makes you eligible for updates. `get_task` shows `following` and the
  first 50 `followers`, and `list_task_related` the rest. You are also made a follower when you are assigned, mentioned
  or comment. You change only your own follow; in the app's
  Followers list, the lead of the task's project, or an organization admin
  who can see the task, adds or removes other followers. Following a task
  that has 100 followers or more, when you do not follow it yet, is a `400`
  with `this task has 100 followers or more. Following it, and adding a
  follower, work only while it has fewer than 100.`, and comments and
  mentions add no follower there,
  though a mention can still notify. Qivo still makes the people a task is
  assigned or handed to follow it, so a task can have more than 100.
- **Read your inbox:** `list_inbox` or `GET /v1/inbox` answers one page,
  `{next_cursor, items}`, one item per active task you can read, latest
  activity first, with its unread count and every message it holds. Use
  `unread_only` to see what is new. The task title shown is the current
  one. Pass `next_cursor` back as `cursor`, with the same filters, until it
  is `null`; a page can hold fewer than `limit` items, or none, before the
  end. `truncated` is gone, and an `offset` other than 0 is refused. Mark
  everything read to shrink the inbox. An item keeps at most 50 unread messages, dropping
  the oldest except its first unread one and the newest of each kind, on a
  busy task moments after an arrival. Email delivery has no effect on
  which messages stay. Dropping a message to make room leaves any
  pending email eligible. The item's
  `dropped_count` says how many it dropped
  until the item is read.
  Archiving or deleting a task permanently removes its Inbox messages
  for everyone. This includes automatic archives, subtasks archived or
  deleted with a task and every task in an archived or deleted project
  or sub-project. No new task notifications arrive while the task or
  its project is archived. Even an immediate restore leaves the old
  messages out of the Inbox. Restoring a single task to active work can
  send a new `Restored` update to other followers who receive **Other
  changes on tasks you follow**.
- **Clear your inbox:** `update_inbox` with `action` (`read`, `unread`,
  `remove` or `snooze`) and `tasks` (at most 100 per call), or REST
  `POST /v1/inbox/{action}` with `{"tasks": [...]}`. `all: true` with `read`
  marks everything read, and with `remove` removes every read item; repeat
  while `has_more` is `true`. With `read`, send back the `before` each
  answer returns, so messages that arrive meanwhile stay unread.
  When you act for a person, reading, removing or snoozing an item
  cancels pending email for the updates the action covers, including
  each completed batch of `read` with `all`. Marking the item unread or
  ending the snooze leaves that email canceled. Email-only updates stay
  eligible. A new Inbox message about the task ends its snooze.
  `snooze` needs `until` (an ISO date-time at most 366 days ahead, or `null`
  to bring items back). `unread` and `snooze` refuse an archived task or
  a task in an archived project. This includes ending a snooze with
  `until: null`. While Qivo deletes messages in the background, `read`
  and `remove` still work on messages awaiting deletion.
  Mark items read once you have handled them, so new updates stand out.
  Retention never removes unread messages, and an agent's read messages
  are removed after 7 days. A Viewer agent receives no new messages and
  cannot clear its inbox, but can still read the messages it holds.

## Projects, access and milestones

| Operation | MCP tool | REST request |
| --- | --- | --- |
| Read a project | `get_project` | `GET /v1/projects/{ref}` |
| Page a project's milestones, user grants or team grants | `list_project_related` | `GET /v1/projects/{ref}/milestones`, `…/access/users`, `…/access/teams` |
| Create a project or sub-project | `create_project` | `POST /v1/projects` |
| Change, archive or restore a project, hand over its lead | `update_project` | `PATCH /v1/projects/{ref}` |
| Give, change or remove one user's or team's access | `set_project_access` | `PUT` and `DELETE /v1/projects/{ref}/access/users/{user}` or `…/teams/{team}` |
| Add, rename or move a milestone | `set_milestone` | `POST /v1/projects/{ref}/milestones`, `PATCH …/milestones/{id}` |
| Delete a milestone | `delete_milestone` | `DELETE /v1/projects/{ref}/milestones/{id}` |

- **Create:** a top-level project follows the organization's project
  creation setting; check `can_create_projects` in `get_me` or `GET /v1/me`
  first. An organization agent with the Standard user role counts as a
  standard user there. Personal agents cannot create or lead projects
  or sub-projects, join teams or receive separate grants. Create a
  sub-project with `parent`, which needs managing that parent. Tasks go
  in sub-projects. The lead defaults to you, and an organization agent always leads what
  it creates and cannot hand it over, so create a project only when the user
  asks for one.
- **Change:** settings, archive and restore need managing the project. Archiving a
  project hides its tasks from default task lists; restore it before adding
  tasks.
- When selecting a project lead or changing an individual's access, send
  `expected_recipient` alongside the other arguments. Use the
  `invitation_revision` from the selected `list_users` or `GET /v1/users`
  row, or `null` if absent. This also applies to removals. Omit the field for
  a team grant. If the recipient changed, ask the user to select the person
  again before retrying.
- When removing project access or a team member with `keep_as_viewer`
  or `reassign_to`, also send `expected_recipients` alongside `on_held_tasks`.
  Map the IDs of all people losing sight of open tasks and anyone taking
  them over to their reviewed `invitation_revision` or `null` if absent.
  You can include the whole team you reviewed. A missing or changed
  recipient stops the removal. Confirm the affected people before retrying.
  Omit the map for `leave`.
- **Access and lead:** only a person who is an organization admin or the
  project's lead may change who has access or hand over the lead. An agent's
  credential is refused. Before removing someone, choose `on_held_tasks`:
  `leave` (default) lists the open tasks they lose sight of, `keep_as_viewer`
  keeps them as Viewers, and `{"reassign_to": user id or null}` hands those
  tasks over, at most 120 in one removal and fewer when the change is too
  large for one request. Inbox messages about the change arrive moments later. Keeping or
  reassigning is refused while more than 700 of a team's members hold open
  tasks there, and any removal too large to check in one request is refused;
  leave the tasks or remove some members first.
  Confirm the choice with the user when it is not clear. A misspelled
  `on_held_tasks` is refused, on MCP and on these REST routes.
- **Milestones:** they live on the top-level project; naming a sub-project
  adds them there. `date` is `YYYY-MM-DD`. `get_project` lists the first 50
  of them, and of the project's user and team grants, each with a cursor
  that `list_project_related` continues until it is null. A
  top-level project holds at most one milestone in each calendar week of its
  organization, so a date in a week that holds another of its milestones is
  refused; pick another week or move that milestone first.

## Teams

| Operation | MCP tool | REST request |
| --- | --- | --- |
| List teams with their member counts | `list_teams` | `GET /v1/teams`, `GET /v1/teams/{id}` |
| List a team's members | `list_team_members` | `GET /v1/teams/{id}/members` |
| Create or rename a team | `set_team` | `POST /v1/teams`, `PATCH /v1/teams/{id}` |
| Add a member, make or unmake a leader | `set_team_member` with `member: true` | `PUT /v1/teams/{id}/members/{user}` |
| Remove a member | `set_team_member` with `member: false` | `DELETE /v1/teams/{id}/members/{user}` |

- For membership and leadership changes, including removals, send
  `expected_recipient` as for [project access](#projects-access-and-milestones).
- **Who may:** only organization admins create teams. An organization admin
  or a leader of the team renames it and changes its members, and only a
  person may change members, so an agent's credential is refused. Only
  people lead teams.
- **Removing:** choose `on_held_tasks` as for project access. `leave`
  (default) lists the open tasks the member loses sight of,
  `keep_as_viewer` keeps them as a Viewer of the project the team shared,
  and `{"reassign_to": user id or null}` hands those tasks over, at most 120
  in one removal and fewer when the change is too large for one request.
  Inbox messages about the change arrive moments later. Confirm the choice
  with the user when it is not clear. A misspelled `on_held_tasks` is
  refused, on MCP and on these REST routes.
- Teams are named by uuid; two teams may share a name.

## Receive task events

Use push delivery when the user requests ongoing task-change notifications.
The receiving integration needs a public HTTPS callback on port 443. A webhook
settings page is unnecessary; connecting an ordinary MCP tool client does not
provide a receiver or automatically start agent work. Configure the intended
receiver before subscribing. Qivo sends no application-specific bridge messages.

Choose one of `task.created`, `task.updated`, `task.deleted`, `task.restored` or
`comment.created`. `task.deleted` means the task moved to Deleted items, and
`task.restored` that a person restored it there.
Subscribe separately for each event type. Optional `arguments.task_id` and
`arguments.project_id` take UUIDs from task/project discovery, not QN refs or
project keys. A project filter names exactly one task-containing sub-project.
Parent meta-projects are refused; filters do not include children.
Omit filters to monitor matching events across readable projects.

With an agent key, send `POST https://api.qivo.io/v1/webhooks` using
`Authorization: Bearer <full-qva-secret>` and this JSON body:

```json
{
  "name": "task.updated",
  "arguments": { "project_id": "<project UUID>" },
  "delivery": {
    "mode": "webhook",
    "url": "https://receiver.example/qivo-events",
    "secret": "whsec_<base64-encoded random signing key>"
  }
}
```

The receiver must verify Standard Webhooks signatures and answer the registration
challenge with a `2xx` JSON response containing the same `challenge` value.
Only then does Qivo activate the subscription. The webhook signing key is
separate from the Qivo access credential. See
[callback setup](https://qivo.io/auth.md#configure-a-task-event-receiver).

For an MCP Events client, `server/discover` advertises `events: {}` and
`events/list` discovers event definitions. Send `events/subscribe` with the
same parameters. These are draft protocol methods, not tools in `tools/list`.
Qivo supports them on its modern protocol leg. For a direct JSON-RPC POST to
`https://api.qivo.io/mcp`, include this in `params` alongside the subscription
parameters:

```json
{
  "_meta": {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {}
  }
}
```

The outer request uses `jsonrpc: "2.0"`, an `id` and `method: "events/subscribe"`.
Send the normal MCP credential, `Content-Type: application/json` and
`Mcp-Method: events/subscribe`. Every modern request needs `Mcp-Method` matching
its JSON-RPC method, including `events/list` and `events/unsubscribe`.
Use the client's supported MCP Events interface when available. A tool-only
client can use REST webhook management with its credential instead.

On REST, omit `ttlMs` or send null for no expiry. On MCP, omission requests seven
days; send `ttlMs: null` for no expiry. A `ttlMs` is a whole number of
milliseconds from 60,000 (one minute) to 604,800,000 (seven days), and any
other number is refused. A full subscription quota, 100 per organization
and 20 per credential, is refused (REST `409`, MCP `-32013`); delete an
unused subscription first.
Renew finite subscriptions before `refreshBefore`; `refreshBefore: null` means
renewal is unnecessary. Existing subscriptions keep their stored expiry until
registered again. Each renewal applies the same rules, so omitting `ttlMs` in an
MCP renewal sets a seven-day expiry. Event subscriptions do not create persistent
MCP sessions.

Payloads identify the task and changed fields; read current content with
`get_task` or REST GET. Verify signatures before acting and deduplicate by
`eventId`. Deliveries may arrive more than once or out of order. Acknowledge with
`2xx` only after accepting the event for processing. This acknowledgment does
not tell Qivo whether the agent completed its work. Deleted tasks cannot be
read until a person restores them.
`changed_fields` uses stored task-column names, including server-maintained fields.
Do not treat it as an API write payload. For example, `archived_at` reports an
archive change, while the API write uses `archived`.

Matching events include the integration's own writes. Prevent feedback loops
before changing a task in response to its event. Make changes idempotent, track
work already processed, and use `actor_id` when ignoring your own actor is
appropriate. Event-ID deduplication alone does not stop a loop that creates new
events with each write.

Use the owning agent key, personal token or a current OAuth access token for the
same connection to list subscriptions with `GET /v1/webhooks`. The result
includes callback URLs, expiry, active/disabled status, failure reason and delivery
timestamps/status. No signing key is returned. A `2xx` clears the failure streak;
a further failure after seven days without an acknowledgment disables delivery.
One failed event followed by silence does not disable a quiet subscription.
Qivo sends no health probes. A finite subscription can expire before the health
window elapses, so renew before expiry. An event has at most eight total
attempts, including the first. The seven retry delays are 10, 20, 40, 80, 160, 320 and 640 seconds.
They total 21 minutes 10 seconds; request duration and queue delays add to that
time. This retry budget is separate from the seven-day subscription health rule.
`408`, `425` and `429` responses retry. `410 Gone` stops only that event without
changing the subscription or its failure streak.

Fix a disabled receiver, then repeat registration with the same credential,
event name, filters and URL. Verification re-enables the existing subscription.
Renewing an active subscription preserves its failure streak and health history.
Recovering a disabled subscription clears the streak while retaining prior
success, failure and HTTP-status history. Pending retries survive a verified
refresh before expiry. Registering after expiry or deletion starts fresh and
cannot revive old queued events. There is no replay of failed events or changes
missed while disabled. Registration reclaims quota held
by expired registrations, by revoked, expired or deleted credentials, by
removed accounts and by connected apps that no longer exist in Qivo. A
personal token's subscriptions stop delivering when it expires.
OAuth subscriptions belong to the connection grant. Access-token expiry,
rotation or revocation of an individual access token does not cancel them.
Disconnect the connected app or unsubscribe to stop them. Unsubscribe through REST
`DELETE /v1/webhooks/{id}` or MCP `events/unsubscribe` with the original event
name, filters and `delivery: { "url": "<original callback URL>" }`. The optional
mode is `"webhook"`; no signing key is needed to unsubscribe.

A person who administers the organization can inspect subscriptions across
owners with `GET /v1/webhooks/organization` and remove one with
`DELETE /v1/webhooks/organization/{id}`. Use that person's token or an OAuth
connection approved as **Me**. Removing another owner's subscription needs
a personal token with change access or an OAuth connection with
`qivo:write`. Use these routes to reclaim shared quota when the original owner
cannot remove a callback. The list shows `status: "unauthorized"` for a
subscription whose owner can no longer authorize it. It receives nothing,
holds no quota, and the next registration in the organization removes it. The
list shows `status: "suspended"` for an active subscription whose owner Qivo
refuses for now, such as an inactive user. It receives nothing but keeps its
quota, and it resumes delivery once its owner is allowed again.

## Stays in the app

These actions have no REST route or MCP tool. Do them in the browser at
`https://qivo.io/app` with the user's signed-in session, or ask the user to
do them there.

- Deleting a project, a team or a label.
- Restoring what is in Deleted items, or deleting it for good.
- Inviting a guest to a project by email.
- Adding or removing other people as followers of a task. A credential
  changes only its own follow.
- Creating or deleting an organization, changing its settings, such as the
  name, address, calendar, attachment limit, default planning hours and who
  can create projects, and exporting its data.
- Billing, subscriptions and payment details.
- Inviting people, adding organization agents, changing a user's name, email, role or
  **Can create projects**, making a user Inactive and removing a user.
  Plannable weekly hours are the exception (`PATCH /v1/users/{id}`,
  `update_user`).
- Creating, renaming or retiring personal agents. A personal agent can
  change its own picture through MCP or REST.
- Creating, revoking or deleting agent keys, and revoking credentials on
  **API access**.
- A person's own name, picture, appearance, inbox retention and other
  preferences, and their personal access tokens and connected apps.
- Images inside task descriptions. Attach other files through REST or MCP.
- The **Last sync** time on the Team sync page. Changes over REST and MCP do
  not update it.

## Archives, access, and browser links

Archived tasks keep their status. Default task lists omit them;
`archived: true` with `project` lists that project's archived tasks, its
sub-projects' included, most recently archived first, a page at a time.
Archiving a task carries its subtasks; restoring it also restores its parent
chain. `get_task` resolves archived tasks without restoring them.

To find archived tasks anywhere, page `list_projects` once without `archived`
and once with `archived: true` (REST `GET /v1/projects` and
`GET /v1/projects?archived=true`), each until `next_cursor` is null, because
archived tasks can sit in active
and archived projects. Then list the archived tasks of each top-level
project, the rows whose `parent_id` is `null`. Each covers the sub-projects
you can read.

Archived projects are separate: use `list_projects` with `archived: true` to
find them, then explicitly name one in the task query. They refuse new tasks;
restore a project with `update_project` (`archived: false`) or PATCH when that
is part of the requested work.
A viewer can read but cannot write. A not-found response can also mean the
credential cannot see the object. A read-only credential also prevents writes,
and Qivo refuses its changes before looking up what you named. A read-only
OAuth approval gets HTTP 403 `insufficient_scope`. A personal token without
change access gets `this credential can only read` on MCP and REST, and the
key of an agent whose organization role is Viewer gets `this agent is a
Viewer and can only read`. Reading and managing its own event subscriptions
still work. If a read-only credential blocks the requested change, follow
the steps for its kind in [Learn who you are](#learn-who-you-are). No
credential grants more than its user's current project permissions.

Task links use `https://qivo.io/app/<org-slug>/tasks/qn-<number>`; a project board
uses `/app/<org-slug>/board/p/<project-number>`. Use the actual organization
slug and returned IDs. `/app/~/inbox` spans the signed-in user's
organizations, and `/app/~/archive` opens Settings → Projects → Archived tasks.
Archived task links open normally after restoration.

For a complete organization export, an organization admin uses **Settings →
Organization → General → Export data** in the app, which Qivo prepares on its
server. Export format 4 holds `README.txt`, `manifest.json` and each table in
numbered files such as `data/tasks/0001.json`, `data/task_links/0001.json`,
`data/task_labels/0001.json` and `data/task_attachments/0001.json`, with the
retained Deleted items under `deleted/`; related records use `task_id`. It
holds no file contents. Read the export manifest for its version, counts and
file mapping.

For browser details, consult
[navigation](https://qivo.io/docs/finding-your-way-around/),
[the task window](https://qivo.io/docs/the-task-window/), and
[access rules](https://qivo.io/docs/who-sees-what-the-access-model/).
