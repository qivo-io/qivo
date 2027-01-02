# Qivo MCP server

The temporary `demo.qivo.io` service is browser-only: it does not issue or
accept external agent credentials or OAuth connections. Its MCP endpoint
answers every MCP `POST` with HTTP `403`, and it serves no OAuth metadata. Use
a regular Qivo workspace for this interface.

Qivo exposes the planner to Claude (and any MCP client) through a
[Model Context Protocol](https://modelcontextprotocol.io) server — a Convex
HTTP action, speaking MCP Streamable HTTP at protocol revision
**2026-07-28** (and still answering 2025-era clients — see
[Protocol revision](#protocol-revision)):

```
https://api.qivo.io/mcp
```

Against a dev deployment: `https://<deployment>.convex.site/mcp`

## Deployments and client refresh

MCP agents do not load the website's JavaScript bundle. Each `tools/call`
POST is handled by the deployed Convex server, so new backend behavior is
available to subsequent calls without reloading the website or reconnecting
an existing server session. There is no server session on this endpoint.

Tool discovery is separate: a client can retain the tool names, descriptions
and argument schemas it previously fetched. The modern `tools/list` and
`server/discover` responses advertise a private one-hour cache lifetime, and
this server does not send tool-catalog change notifications. Task events use
the separate webhook interface below. After a tool-surface change,
refresh the client's tool discovery (or reconnect it if that is how the
client refreshes tools); older clients control their own discovery cache.
`serverInfo.version` is a fixed API identity, not the website's build version
or a deployment-change signal. Backend releases must still preserve
compatibility with older tool schemas that clients may hold.

The task Reviewer added a `reviewer_id` argument to `create_task` and
`update_task` and changed several tool descriptions. A client holding the
older catalogue keeps working, but its model does not learn about
`reviewer_id` or the review time until the client refreshes its tool list.
Task parity added plan weeks, `parent`, moves, labels and `archive_reason`
to those two tools, `owner_id`, `offset` and status lists to `list_tasks`,
and the `set_task_link`, `list_labels` and `set_label` tools.

Parity with the app also added `get_me`; `update_comment` and
`delete_comment` for comments; `list_inbox`, `update_inbox` and
`set_following` for the inbox and follows; and `delete_attachment`,
`list_task_activity` and `get_workload` for files, task history and workload.
`create_task` now also takes `paused`. A client holding an older catalogue
does not see these until it refreshes its tool list.

Project parity added `get_project`, `create_project`, `update_project`,
`set_project_access`, `set_milestone` and `delete_milestone`. A client
holding an older catalogue does not see them until it refreshes its tool
list.

Team parity added `set_team` and `set_team_member`, and `list_teams` now
answers each team's `members`. A client holding an older catalogue still
reads the new field, but does not see the two tools until it refreshes its
tool list.

The text limits added `maxLength` 20,000 to `description` on `create_task`
and `update_task`, to `archive_reason` on `update_task` and to `body` on
`add_comment` and `update_comment`. A client holding the older catalogue
keeps working.

Comment paging added `limit` and `before` to `list_comments`, which now
answers a task's newest 50 comments unless asked for fewer, and
`add_comment`'s description now says that a task holds at most 400
comments. A client holding an older catalogue keeps working and reads the
newest comments, but its model does not learn how to read further back, or
about the limit, until the client refreshes its tool list.

The name limits added `maxLength` 80 to `name` on `create_project`,
`update_project`, `set_milestone` and `set_team`. A client holding the older
catalogue keeps working.

In October 2026 `list_tasks` changed in two ways. It returns active tasks in
creation order, oldest first, like REST, instead of by project key and task
number, so restart any paging with `offset` after this change. With
`archived: true` it now needs `project` and answers
`{next_cursor, tasks}`, paged with the new `cursor` argument (see
[Task results](#task-results)). A client holding the older catalogue does
not see `cursor` until it refreshes its tool list.

Later in October 2026 a task stopped limiting its comments and stopped
deleting its oldest history. `add_comment`'s description no longer names a
comment limit, `list_task_activity` added `before` to read a task's history
further back, and `archive_reason` on `update_task` declares `maxLength` 500,
the server's new limit. A client holding the older catalogue keeps working
and reads the newest history, but its model does not learn how to read
further back until the client refreshes its tool list.

The subtask limits added a sentence to the `create_task`, `update_task`
and `set_following` descriptions: a task has one level of subtasks, at most
100 of them, and at most 100 followers. A client holding the older catalogue
keeps working, and the server refuses such a call with the rule's sentence.

The subtask project rule added a sentence to the `create_task` and
`update_task` descriptions, which said that a parent must be in the task's
top-level project, that a move to another top-level project carries the
subtasks along, and that a subtask moved there must leave its parent in the
same call. The rule that a subtask stays in its parent's own sub-project
(the release after v0.1.168) changed those sentences: a parent must be in
the same sub-project, every move carries the subtasks along, and a subtask
that moves must leave its parent in the same call or get one in the
destination. A client holding an older catalogue keeps working, and the
server refuses such a call with the rule's sentence, but its model does not
learn the rule until the client refreshes its tool list.

File uploads added `start_attachment_upload`, `confirm_attachment_upload`
and `attach_text_file` (see [Attachments](#attachments)). A client holding
an older catalogue does not see them until it refreshes its tool list. At
the same time every tool began to refuse a string argument, or a string
inside an object argument such as `on_held_tasks`, holding an unpaired
surrogate, such as a lone `\ud83c` escape, with the schema message
`Invalid string: has an unpaired surrogate, which UTF-8 cannot encode`.
Such a call answered `internal error` before. A request body that is not
UTF-8 is now refused with a parse error (see
[Request limits and billing](#request-limits-and-billing)). Before, Qivo
replaced each invalid byte sequence with U+FFFD and ran the call.

Every tool that takes arguments now refuses one its schema does not know,
before anything runs, with `Input validation error: Invalid arguments for
tool <name>: Unrecognized key: "<argument>"`. Before, such an argument was
dropped, and only `create_task`, `update_task` and `update_project` named it
in `ignored_arguments`, which no tool returns now. Their descriptions no
longer mention it, and a client holding the older catalogue reads the old
sentence until it refreshes its tool list. A misspelled `on_held_tasks`
therefore no longer removes access with the default. `arguments` that is not
an object, such as a string, is refused too, rather than read as no
arguments. A tool that takes no arguments (then `get_me`, `list_teams`,
`list_users` and `list_labels`, and since November 2026 `get_me` alone)
still ignores what it is sent, because some clients send a placeholder
argument to such tools.

The per-task limits changed the `create_task` and `update_task`
descriptions. `create_task` now says a task has at most 100 active
subtasks, archived ones aside, and `update_task` that a subtask restored
under a parent with 100 active subtasks comes back without it. The tools
take the same arguments, so a client holding the older catalogue keeps
working, and the server answers such a call as described here.

The comment limits added a sentence to the `add_comment` and `update_task`
descriptions: a task holds at most 1,000 comments, and one person or agent
posts at most 10 on one task in any 60 seconds, archive reasons included.
The tools take the same arguments, so a client holding the older catalogue
keeps working, and the server refuses such a call with the limit's
sentence.

Description saves that settle their images changed the `delete_attachment`
description from "Description images (`inline: true`) are left to the app."
to "A description image (`inline: true`) goes when the description stops
showing it." The tool takes the same arguments.

Deleted items changed the `delete_task` description to "Move a task to
Deleted items, where a person can restore it in the app." The tool takes the
same arguments and answers the same way, so a client holding the older
catalogue keeps working. Its model reads the old description, which does not
say that a person can restore the task, until the client refreshes its tool
list.

In October 2026 every `list_tasks` and `get_task` result gained `progress`
and `last_comment_at`, and `get_project`, `create_project` and
`update_project` gained `completion` (see [Task results](#task-results) and
[Projects, access and milestones](#projects-access-and-milestones)). The
three read tools' descriptions now name the new fields. A client holding the
older catalogue reads them too, but its model does not learn what they mean
until the client refreshes its tool list.

Later in October 2026 every `list_tasks` and `get_task` result gained
`delay`, the app's projected delay (see [Task results](#task-results)). The
`list_tasks` and `get_task` descriptions now name it. A client holding the
older catalogue reads it too, but its model does not learn what it means
until the client refreshes its tool list.

At the end of October 2026 the `delay` of a `get_task` result gained the
status `unavailable`, for an owner whose other open work Qivo cannot read
in one request (see [Task results](#task-results)), and the `get_task`
description now names it. A client holding the older catalogue receives it
too, but its model learns what it means only after the client refreshes its
tool list.

The label limit added `maxLength` 40 to `name` on `set_label`. A client
holding the older catalogue keeps working.

Late in October 2026 a top-level project began to hold at most one
milestone in each calendar week of its organization, and the `set_milestone`
description now says so. The tool takes the same arguments. A call that adds
a milestone, or moves one, into a week that already holds another of the
project's milestones is refused (see [Projects, access and
milestones](#projects-access-and-milestones)). A client holding the older
catalogue gets the refusal too, but its model does not learn the rule until
the client refreshes its tool list.

In October 2026 the server's sentences lost their em dashes. A refusal
that read `that project is archived — restore it first` now reads `that
project is archived, so restore it first`, and the activity rows that MCP
and REST writes sign join their detail and provenance with a comma, such as
`(status To Do → In Progress), via MCP`. A link row reads `(blocks QN-12)`
and a label row names the label in quotes, such as `“Bug”`. Rows stored
before keep their old text. Match a refusal by its error code or HTTP status,
not its wording. The descriptions of `list_projects`, `list_users` and
`update_user` changed the same way, and a client holding the older catalogue
reads the old text until it refreshes its tool list.

Single-use upload URLs changed the `start_attachment_upload` description,
which now says to send exactly `size` bytes in one POST. The tool takes the
same arguments and answers the same way. Its `upload_url` now points at
Qivo and stores one file, where before it was a Convex URL that stored a
file for every POST until it expired (see [Attachments](#attachments)).

A confirm sent again after a lost answer changed the
`confirm_attachment_upload` description, which now says that only the user
that started the upload can confirm it, for the same task, that the file
attaches once, that a confirm sent again with the same `ticket` and
`storage_id` answers the same attachment and that any other ticket is
refused. The tool takes the same arguments, and a client holding the older
catalogue keeps working. Its model reads the old description until the
client refreshes its tool list.

In October 2026 `update_task`, `update_comment`, `delete_comment`,
`update_project`, `set_project_access`, `set_milestone`, `delete_milestone`,
`set_label`, `set_team` and `update_user` gained an optional `expected`
argument, the values you last read of the fields the call changes, and their
descriptions end with a sentence about it. A call whose fields someone else
changed since is refused and saves nothing (see [Refusing a change when a
field changed since you read
it](#refusing-a-change-when-a-field-changed-since-you-read-it)). A client
holding the older catalogue keeps working, but its calls save without the
check until the client refreshes its tool list and its model learns to send
`expected`.

Later in October 2026 the schema of `expected` gained the rules of the
typed keys' fields: a date pattern on the date keys, the ranges of the hour
keys and the color pattern. A
value that breaks the rule, such as `expected.due_date: "2026-02-31"`, is
now refused with its own sentence before Qivo compares anything, where
before it could be answered as a changed field. `expected` on
`create_task`, `add_comment` and `create_project` now answers `expected
applies only when changing an existing task` (or `comment`, `project`)
instead of `Unrecognized key: "expected"`.

Later in October 2026 the text keys of `expected` gained their fields'
rules too. A task's `title`, a name and a comment's `body` must not be
blank, a `title` has at most 80 characters and a label's `name` at most 40.
A value that breaks the rule, such as
`expected.title: ""`, is refused with its own sentence before Qivo compares
anything, where before it was answered as a changed field. The schema of
`expected` carries `minLength` and these `maxLength` values. At the same
time `remaining_hours` got one limit on every interface, 0 to 99999.9 hours.
The schemas of `create_task` and `update_task` already said so, but REST and
the app took any finite nonnegative number, so a task given more over REST
could not be sent back through `update_task`. The server now checks the
range on all three, and `create_task` and `update_task` refuse a number
outside it, `1e309` and negative numbers included, with REST's
`remaining_hours must be a number of hours from 0 to 99999.9, or null`
instead of a schema message such as `Input validation error: …
remaining_hours: Too big: expected number to be <=99999.9`. A value that is
neither a number nor `null` still gets the schema message.

Hours later, a milestone's `expected.date` on `set_milestone` and
`delete_milestone` became checked for the `YYYY-MM-DD` shape only, because a
milestone saved until 2026-10-16 can hold a day that does not exist, such as
`2026-02-31`. Such a day is compared, and text of another shape is refused
with `expected.date must be a date as YYYY-MM-DD` instead of `expected.date
must be a calendar date as YYYY-MM-DD`, which these tools answered from
2026-10-20.

Late in October 2026 every limit got one definition, which the
[Limits](#limits) table lists, and one rule for text: a text counts UTF-16
code units once trimmed, and the trimmed text is stored. A title or name
padded with spaces within its limit is now taken on every interface, and an
emoji counts as two characters in a title or name too, where it counted as
one. A task's `title` holds at most 255 characters, where it held 80, and
the `title` schemas of `create_task` and `update_task` say so. The schema
check stopped applying `maxLength`, `minLength`, `minimum`, `maximum`,
`minItems` and `maxItems`. The schemas still carry them as hints, and the
server checks each one with the limit's own sentence, the one REST answers, such as
`a task title must be at most 255 characters. Shorten it.` or `limit must be
a whole number of tasks from 1 to 200.`, instead of a schema message such as
`Input validation error: … title: Too big: expected string to have <=80
characters`. A JSON Schema validator counts a string's `maxLength` in code
points, so a client that checks arguments itself can accept a title of
emoji that the server, counting UTF-16 code units, refuses; the server's
answer decides. `list_tasks` gained `maxLength` 200 on `search`, and its
description and `list_inbox`'s now give the page size, 50 by default and at
most 200. `update_inbox` says a snooze reaches at most 366 days ahead. An
events/subscribe `ttlMs` outside one minute to seven days is refused
instead of moved into the range, a full subscription quota names both
quotas, and a rate-limited request's `Retry-After` is the seconds left in the
current minute instead of 60. The keys of `expected` follow their fields'
limits too: a `title` has at most 255 characters, a team's, project's or
milestone's `name` is not blank and has at most 80, a comment's `body` and a
task's or project's `description` have their fields' limits, and
`remaining_hours` is at most 99999.9. An id key such as `assignee_id`,
`parent_id`, `project_id` or `lead_id` takes a uuid, and its schema carries
`format: "uuid"`. A client holding the older catalogue keeps working, but
its model reads the old title limit until the client refreshes its tool
list.

In November 2026 `list_tasks` began to answer active tasks as
`{next_cursor, tasks}` too, paged with `cursor`, in the same order. An
`offset` other than `0` is refused with `offset does not apply to active
tasks; pass next_cursor as cursor`, and `cursor` no longer needs `archived:
true`. Active lists no longer refuse a page, a search or an organization as
too large to read in one call. Each page reads a bounded amount instead,
and only a list too large to read at all is refused (see [Task
results](#task-results)). A `list_tasks` row's `delay` can now say
`unavailable` too, and the `completion` of `get_project`, `create_project`
and `update_project` gained `status`, `ok` or `unavailable` (see [Projects,
access and milestones](#projects-access-and-milestones)). The `list_tasks`
and `get_project` descriptions say so. A client holding the older catalogue
gets the new answers too, so code that read an active list as an array must
read its `tasks` and follow `next_cursor`. Its model learns how to page
active tasks and what the new statuses mean only after the client refreshes
its tool list.

Later in November 2026 `get_workload` began to answer one page of people at
a time, as `{next_cursor, week_starts, project, hidden, people}`, with a
`status` on each person, `ok` or `unavailable`, and took `limit`, `cursor`,
`offset` (refused unless `0`) and `person` (see [Workload](#workload)). A
project's `completion` gained `counting`, for a moment after any project of
the organization is archived or restored. A client holding the older catalogue
gets the new answers too. The answer kept `people`, so code that read every
person from one answer now reads the first page, at most 50 people, as if
it were the whole organization, without any error. Such code must follow
`next_cursor` until it is `null`. Its model learns the new arguments and
statuses only after the client refreshes its tool list.

Later in November 2026 `list_users`, `list_labels` and `list_teams` began
to answer one page at a time, as `{next_cursor, users}`, `{next_cursor,
labels}` and `{next_cursor, teams}`, in name order, and took `search`,
`limit`, `cursor` and `offset` (refused unless `0`). A team in `list_teams`
and in `set_team`'s result is `{id, name, member_count}`, and the new
`list_team_members` lists a team's members a page at a time (see
[Teams](#teams) and [Lists of users, labels and
teams](#lists-of-users-labels-and-teams)). A client holding the older
catalogue gets the new answers too, so code that read these lists as
arrays, or a team's `members`, must read the page's field and follow
`next_cursor`, and its model learns the new arguments and tool only after
the client refreshes its tool list. A call from such a client that sends a
placeholder argument and no real one is still answered, as the first page.
The people and teams come in name order, ignoring case and accents, and the
labels by name in any case, compared by UTF-8 bytes, which differs from the
earlier order for some names.

Later in November 2026 `get_task` began to answer at most 50 of each of its
`subtasks`, `links`, `followers` and `attachments`, each with its cursor
before it, `subtasks_next_cursor`, `links_next_cursor`,
`followers_next_cursor` and `attachments_next_cursor`, `null` when the list
ends there, and the new `list_task_related` pages each of those lists (see
[Task results](#task-results)). An archived group's subtasks now page to the
end, and followers come in name order compared by UTF-8 bytes, which differs
from the earlier order for some names. A client holding the older catalogue
gets the new answer too. The arrays kept their names, so code that read one
of them as the whole list now reads its first 50 rows without any error.
Such code must follow the cursors until they are `null`, and its model
learns the new tool only after the client refreshes its tool list.

Later in November 2026 `list_projects` began to answer one page at a time,
as `{next_cursor, projects}`, in tree order, each top-level project by key
followed by its sub-projects by key, and took `search`, `limit`, `cursor`
and `offset` (refused unless `0`), see [Projects, access and
milestones](#projects-access-and-milestones). A client holding the older
catalogue gets the new answer too, so code that read the list as an array
must read its `projects` and follow `next_cursor` until it is `null`, and
its model learns the new arguments only after the client refreshes its tool
list.

Later in November 2026 `get_project` and the answers of `create_project`
and `update_project` began to hold at most 50 of a project's milestones, of
its user grants and of its team grants, each with its cursor,
`milestones_next_cursor`, `user_grants_next_cursor` and
`team_grants_next_cursor`, `null` where the list ends there, and the new
`list_project_related` pages each of those lists. `list_project_users`
began to answer one page at a time, as `{next_cursor, users}`, in name
order, and took `limit`, `cursor` and `offset` (refused unless `0`), see
[Projects, access and milestones](#projects-access-and-milestones).
Milestones now come by date, then by name ignoring case and accents, and
grants and users by name in the same way, compared by UTF-8 bytes, which
differs from the earlier order for some names. A client holding the older
catalogue gets the new answers too. The details kept their arrays, so code
that read one of them as the whole list now reads its first 50 rows without
any error, and code that read `list_project_users` as an array must read
its `users`; such code must follow the cursors until they are `null`, and
its model learns the new arguments and tool only after the client refreshes
its tool list.

Later in November 2026 `update_task` added `maxItems` 20 to `add_labels`
and `remove_labels`, and its description says so. A list of more than 20,
which could pass before, or end in an `internal error` result past 8,192
entries, is now refused with the sentence in [Limits](#limits) and changes
nothing. A client holding the older catalogue keeps working, unless it
sends such a list.

Later in November 2026 `list_inbox` began to answer one page of items at a
time, as `{next_cursor, items}`, and took `cursor`. An `offset` other than
`0` is refused with `offset does not apply to inbox items; pass next_cursor
as cursor`, `truncated` is gone, and each item holds every message it has
(see [Comments, inbox and following](#comments-inbox-and-following)). A
client holding the older catalogue gets the new answer too. The answer kept
`items`, so code that read it reads the first page without any error, but a
page can now hold fewer than `limit` items, or none, while `next_cursor` is
set. Such code must follow `next_cursor` until it is `null`, and its model
learns the new argument only after the client refreshes its tool list.

Later in November 2026 `list_tasks` and `get_task` results lost
`has_hidden_parent`, which was always `false`, and the `expected` of
`update_task` stopped taking it (see [Task results](#task-results) and
[Refusing a change when a field changed since you read
it](#refusing-a-change-when-a-field-changed-since-you-read-it)). A client
holding an older catalogue still finds the key in the schema of
`expected`, and a call that sends it, alone or beside `parent_id`, is
refused with `unknown field "expected.has_hidden_parent"; expected takes
…` and changes nothing. Such a client must send `parent_id` alone and stop
reading the field. The catalogue just before this change says so in the
descriptions of `get_task` and `update_task`, and a client holding an
earlier one learns it only after it refreshes its tool list.

In December 2026 the comment posting rate rose from 10 to 60 comments by one
person or agent on one task in any 60 seconds, and the `add_comment`
description says so. The tool takes the same arguments, so a client holding
the older catalogue keeps working, but its model reads the old figure until
the client refreshes its tool list.

Later in December 2026 `list_tasks` rows stopped holding `description`, and
the tool gained `include_description`. With `include_description: true` the
rows hold it as before, and `get_task` still answers one task's full text.
A `search` still matches the text. At the same time the result of every
tool call that succeeds became compact JSON, without the line breaks and
indentation it had, while a refused call still answers a sentence with
`isError: true`. The JSON holds the same values with the same keys in the
same order, so a client that parses it needs no change, but code that
compared or cut the text as printed must. A client holding the older catalogue gets rows
without `description`. Code that read `description` from `list_tasks` rows
must pass `include_description: true` or call `get_task` for the task, and
its model learns about the argument only after the client refreshes its
tool list (see [Task results](#task-results)).

In the same month `assignee_id` and `owner_id` on `list_tasks`,
`assignee_id` and `reviewer_id` on `create_task` and `update_task`, and
`person` on `get_workload` began to take `me`, the user the credential acts
as, beside a user id. The task properties lost `format: "uuid"` and their
pattern accepts `me`, and each of these properties gained a description
that says so, as does the `list_tasks` description. A string in one of the
task properties that is neither a uuid nor `me` is refused with `Invalid
user id: expected a uuid, or "me" for yourself` instead of `Invalid UUID`,
and `null` still clears an assignee or reviewer. On `get_workload` an empty
`person` still answers as if it were left out, and any other string that is
neither `me` nor a user of the organization still answers `person "<id>"
not found`. An active list filtered by `assignee_id` now looks only at that
person's tasks as assignee, and one filtered by `owner_id` alone at their
tasks as assignee and the tasks in review that name them as reviewer, so it
answers the same tasks in the same order but can break into pages at other
places. A client holding the older catalogue keeps working and needs no
change, but its model learns about `me` only after the client refreshes its
tool list.

Also in December 2026 the `initialize` answer of every 2025-era revision and
the `server/discover` answer gained `instructions`, text that a client hands
to its model (see [Protocol revision](#protocol-revision)). Every tool gained
`annotations`, which say whether it only reads, only adds or can change or
remove what is stored (see [Tool annotations](#tool-annotations)), and the
`get_me` description no longer says to call it first. The tools take the same
arguments and answer the same way, so a client needs no change. A client
reads the instructions at its next `initialize`, or when it next reads
`server/discover`, whose answer it may keep for an hour. One that cached the tool list
gets the annotations once it refreshes the list, and until then treats every
tool as one that may change data, as it did before.

Later in December 2026 every tool's `annotations` gained `title`, the same
text as the tool's top-level `title` (see [Tool
annotations](#tool-annotations)). The tools take the same arguments and
answer the same way, so a client needs no change. One that cached the tool
list gets the title in the annotations once it refreshes the list.

In the same month a `list_tasks` call without `limit` began to answer
at most 25 tasks a page instead of 50, on active and archived lists alike,
and the `list_tasks` description says so. A call may still ask for up to
200, and REST's `GET /v1/tasks` still answers at most 50 without `limit`. A
client that follows `next_cursor` until it is `null` reads every task as
before and needs no change. Code that relied on up to 50 tasks in one call
without `limit` must pass `limit: 50`. A client holding the older catalogue
gets the shorter pages too, and its model reads the old figure until the
client refreshes its tool list.

Also in December 2026 the `delete_task` description gained the sentence "Its
subtasks are not deleted but become top-level tasks, and restoring the task
does not bring them back under it." A delete did this before too. The
`list_users` description lost the number of an internal change after
"the work week minus meetings and other overhead". The tools take the same
arguments and answer the same way, so a client needs no change, but its
model reads the old descriptions until the client refreshes its tool list.

Also in December 2026 every OAuth connection began to renew until it is
deleted or revoked (see [OAuth protocol and
deployment](#oauth-protocol-and-deployment)). Qivo adds `offline_access` to
an authorization request that leaves it out, a refresh request that names a
`scope` keeps renewing, and a refresh token lasts 100 years from its issue.
A refresh token issued before then, with its 30-day lifetime, also lasts 100
years from its issue. A client needs no change. A connection approved before
then without `offline_access` holds no refresh token, so its access still
ends with its access token, and one whose refresh token ran out and was
deleted before then has none left. Connecting either again gives it renewal.

Also in December 2026 the `instructions` lost their last line, which named
the guide for agents at `https://qivo.io/skill.md`. Their line on statuses
gained the names the app shows for them, and their line on read-only
credentials gained that a personal token or an OAuth connection cannot gain
access later, so making changes takes a new token created with **Allow
changes**, or a new connection approved with it, and that an agent key can
make changes once an organization admin makes its agent an active Standard
user (see [Protocol revision](#protocol-revision)). The `body` of `add_comment`
and `update_comment` gained a description that gives the form of a mention,
`@[Name](user:<user id>)`, and says that a plain @name, or a mention inside a
code span or a fenced block, is only text. The `update_comment` description
now says that a mention message goes only to people the edit newly mentions.
The `get_me` description now names
`organization.week_start` and how it counts the days, `create_task` says
that a parent loses its own `remaining_hours`, `set_following` says that it
changes only your own following, `get_task` gives the app's names for the
delay statuses, and `set_project_access` says that an agent's credential
is refused whatever its role or grants. The tools take the same arguments
and their answers have the same shape, so a client needs no change. One
rule behind them changed: the server now reads mentions from the same parse
of the text that the app shows, so a mention notifies, and counts toward the
limit of 100 distinct people mentioned in a text, exactly where the app shows
it as one. A
mention near backticks or an escape can therefore notify where it did not
before, or stop notifying where it did. A client reads the
new instructions at its next `initialize`, or when it next reads
`server/discover`, whose answer it may keep for an hour, and its model reads
the old descriptions until the client refreshes its tool list.

Later in December 2026 a refresh token became usable for 60 seconds after
its first use (see [OAuth protocol and
deployment](#oauth-protocol-and-deployment)). A refresh request that sends a
used refresh token again in that time, such as a retry after a lost answer
or a second refresh sent at the same moment, gets the tokens of the first
refresh, where it revoked the connection before. It is refused with
`invalid_grant`, without revoking the connection, when those tokens can no
longer be used or the first refresh failed, and with `invalid_scope` when it
names other scopes than they hold. It revokes the connection when the
refresh token of the first refresh has been used already. Sending a used
refresh token to the revocation endpoint changes nothing, as before. Reuse
after the 60 seconds revokes the connection as before, and reuse of a
consumed code still revokes it at once. Qivo still stores only hashes of
tokens. A client needs no change. One with several workers uses the
replacement refresh token only after every request it sent with the older
one has been answered, and waits 30 seconds for a request whose answer
never arrived.

Also in December 2026 the app renamed its list of the people who get a
task's updates from **Subscribers** to **Followers**, the name the tools
already used, and the `set_following` description now says "in the app's
Followers list" where it said "in the app's Subscribers list". Its
sentence on the follower limit now reads "Following a task that has 100
followers or more is refused unless you follow it already. Qivo still makes
the people a task is assigned or handed to follow it, so a task can have
more than 100." where it said "A task has at most 100 followers, so
following one that has 100 is refused." The limit did not change, and
neither did the calls it refuses, but its refusal now reads `this task has
100 followers or more. Following it, and adding a follower, work only while
it has fewer than 100.` where it read `this task already has 100 followers,
the most a task can have. Someone must unfollow it first.` The tool takes
the same arguments, so a client needs no change unless it matched on the
old refusal, and its model reads the old text until the client refreshes
its tool list.

In the same month the tool texts and refusals began to name project access
by the app's levels, **Lead**, **User** and **Viewer**, where they said Edit
or View-only. The rules are the same. In the descriptions:

- `list_users`, `list_project_users`, `create_task` and `update_task` say
  "effective User or Lead access to" where they said "effective Edit or Lead
  permission on". `update_task` also says that a new `assignee_id` is
  checked against the destination when the call also moves the task, that
  sending the current person or organization agent again is not checked, and that a move
  checks the assignee and the reviewer it keeps against the destination.
  Those were the rules before too.
- `delete_attachment`, `start_attachment_upload` and `attach_text_file`
  say "User or Lead access to" where they said "Edit access to", and
  `set_milestone` and `delete_milestone` say it where they said "Edit
  access on".
- `set_label` says of creating a label that "an organization admin may,
  and so may a Standard user (organization role "user") with User or Lead
  access to a top-level project", where it said that creating one "needs
  Edit access to a top-level project". The rule is the same: an
  organization admin always could, and a guest or an organization Viewer
  never could.
- `set_task_link` says "User or Lead access to the project of either" where
  it said "Edit on either".
- `list_users` says "users with Viewer access" where it said "View-only
  users".

Four refusal sentences changed their wording:

- `user "<id>" needs Edit permission or higher on this project to be
  assigned work`, or `to review work`, now reads `user "<id>" needs User or
  Lead access to this project to be assigned work`, or `to review work`.
- `a task can only be assigned to an active user with Edit permission or
  higher on its project` now reads `a task can only be assigned to an active
  user with User or Lead access to its project`.
- `a task can only be reviewed by an active user with Edit permission or
  higher on its project` now reads `a task can only be reviewed by an active
  user with User or Lead access to its project`.
- The refusal of a move that names the people on the subtasks now ends
  `cannot edit that sub-project; change who works on those subtasks first,
  or move the task once they can edit that sub-project` (`that subtask` for
  one subtask) where it ended `cannot edit that sub-project; give them Edit
  access there, or change who works on those subtasks first`. Moving a task
  does not need the right to give access, so the sentence no longer offers
  it.

The tools take the same arguments and refuse the same calls, so a client
needs no change unless it matched on the old text, and its model reads the
old descriptions until the client refreshes its tool list.

Clients need no changes for the optional [server icon](#protocol-revision).
They receive it at the next `initialize` on `2025-11-25` or when they
refresh `server/discover` or `tools/list` on `2026-07-28`. A client can
cache either of those responses for an hour.

The [server instructions](#protocol-revision) include defaults for
presenting tasks in chat. Tool arguments, results and list order stay the
same, so clients need no changes. Clients receive the new text at the next
`initialize` or when they refresh `server/discover`, which they can cache
for an hour.

Personal agents also receive `user.picture` in `get_me`. Refresh the tool
list to discover [`set_my_picture`](#personal-agent-picture). Existing
connections keep their access and identity.

Refresh the tool list for the current robot numbers in `set_my_picture`.
Numbers 21 through 30 are new. Clients that saved 6, 9, 10, 12 or 13
should read the replacement and its version with `get_me` before editing.

In December 2026 the `set_following` description changed from “Follow a
task (`following: true`) to receive its updates in your inbox, or stop
following it” to “Follow a task (`following: true`) or stop following it.”
Refresh the tool list for the new description. Arguments and results are
unchanged. On followed tasks, people can choose whether to receive
comments from their own personal agents separately from comments by
others. See [Comments, inbox and following](#comments-inbox-and-following)
for notification defaults.

Refresh the tool list to use the optional
[`expected_recipient` argument](#checking-the-invitation-recipient) on
`create_project`, `update_project`, `set_project_access` and
`set_team_member`. The two removal tools also accept `expected_recipients`
when keeping people as Viewers, reassigning tasks or leaving them unassigned.
Existing calls still work. User rows can now include `invitation_revision`.

## Access model: the credential is a user

Each connection acts as **one user** in one organization. Prefer **OAuth**
for an assistant that acts as a person or their personal agent. The person
chooses the identity in the browser. Clients need no change to the OAuth
flow. Connections approved before this choice was available and personal
tokens continue to act as the person.

- **OAuth approval.** A supported client opens Qivo's browser sign-in and
  consent screen, which shows the name the client registered, folded to one
  line and cut to 80 characters followed by `…` when it is longer. Under
  **Connect as**, the person can keep **Me** (the default), select an active
  personal agent they own in the displayed organization, or choose
  **Create personal agent** and enter an **Agent name**. Qivo creates the
  agent only on **Create and connect**. Cancelling leaves the slot free. If the
  selected agent is unavailable or has been renamed since the page opened,
  approval fails without switching to the person. Reload the page to
  review the current choices. The approval applies only to the saved
  request for the organization shown. An approval request lasts at most
  10 minutes. Reloading the page does not extend an earlier expiry
  saved for that request. Removing the membership or deleting
  the organization cancels that request. Start again from the client
  with a fresh request. Qivo skips organizations whose deletion has
  begun. The default request includes
  `qivo:read`, `qivo:write` and `offline_access`. For either identity the
  person can turn off **Allow changes** to approve reading only. Every approval
  includes `offline_access`, automatic renewal, also when the client's request
  leaves it out. Opaque access tokens (`qvo_…`) and rotating refresh tokens
  (`qvr_…`) go directly to the client. Once the client exchanges its
  authorization code for tokens, the person sees the connection in
  **Settings → Account → MCP access** and organization admins
  see it in **API access**. Unfinished requests stay out of both lists,
  even after approval. A daily cleanup deletes them and any associated
  consent at least an hour after the request expires.
- **A person's token.** Each person mints their own under **Settings → Account → MCP access → Personal access tokens**. The secret (`qvt_…`, shown once,
  stored as SHA-256 + display prefix, migration 0030) maps to that account,
  and the client then acts as them. Personal tokens remain a secondary option
  below the OAuth setup and its copyable MCP server address. Each token
  records whether it can make changes or only read, and may record an expiry,
  both fixed when it is created. The settings page's **New token** asks for a
  name, **Allow changes** (on by default) and an optional last day; a token
  with a last day expires when that day ends in the creator's time zone. A
  token stored without an access setting, created before tokens had one, can
  only read. From its expiry a token is refused exactly like a revoked one,
  and it stays listed until its owner deletes it. The same token
  also authenticates the [organization REST API](rest-api.md) as that person.
- **An agent's key.** A `qva_` key acts as a named agent with its own
  Inbox. It also works with the [organization REST API](rest-api.md).
  An org admin adds an **organization agent** under **Settings →
  Organization → Users** and gives it its own project access.

Each active Standard user or Org admin can have up to three active personal
agents per organization. Only the owner can connect one. A personal agent
can have several OAuth connections and up to 50 active keys. OAuth needs
no key and uses none of those 50 slots.

In **Settings → Account → MCP access → Personal agents**, select
an agent's name to see its **Connected apps** and **Manual keys**.
**New key** adds a key for REST or manual MCP setup. Creating or revoking a
key leaves all OAuth connections and other active keys intact.

The **Connected apps** list below **Personal agents** shows connections
approved as **Me** and any whose agent isn't listed, including retired
agents and agents in other organizations. Connections for an organization
that requires a different sign-in stay hidden until you sign in with the
required account. Each connection appears in one list and shows who the
app acts as. **Delete** stops access and renewal
for that connection alone and removes it from the list. Previously revoked
connections can also be deleted.

With OAuth or a key, a
[personal agent](https://qivo.io/docs/automation-ai-the-rest-api-and-the-mcp-server/#personal-agents)
uses its owner's current project access, including team shares and projects
they lead. It cannot receive separate grants, join teams, create or lead
projects, or change sharing. It gains no organization admin rights from its
owner. Comments and activity identify the agent and its owner. All clients
acting as that agent share its Inbox. Qivo does not run the agent.

The owner must remain eligible and able to sign in for calls and event
deliveries to continue. Retiring the agent permanently ends all its
connections, renewals and event deliveries
and revokes all its keys. Reusing the name cannot restore access.

When an admin [requires a work account](https://qivo.io/docs/organization-and-team-settings/#sign-in)
for a person or email domain, or switches a person's required provider,
existing OAuth connections, personal access tokens and personal agent keys
for affected people stop working in that organization.

Removing a domain rule invalidates credentials issued under it for anyone
whose individual requirement now calls for a different provider or company
account. This includes the admin removing the rule if Qivo keeps their
current work account to prevent a lockout. Other current credentials keep
working. Allowing **Any method** preserves current credentials. Neither
change restores invalidated credentials. Organization agent keys are unaffected.

Sign in with the required account and reconnect each affected OAuth client,
whether it acts as **Me** or a personal agent. For manual setup, replace
the token or personal agent key. Register task event subscriptions again
with the new credentials.

Organization admins see all three kinds for every member under **Settings →
Organization → API access**, with each credential's owner, access, last use
and calls per usage period, and can revoke any of them there. Personal
agent keys, connections and their calls appear under the human owner.
Billing includes these calls in the owner's total. A connection or
token revoked that way stops working at once, and its owner sees it as revoked
by an admin under **MCP access**.

Global background curation uses the separate
[curation REST API](rest-api.md#background-curation-api) and a `qvc_` key
issued by a Qivo IT administrator. MCP accepts `qvo_`, `qvt_` and `qva_`
credentials and exposes no curation tools. Use the curation REST routes to
browse images, submit source links and record agent prechecks; final image
approval and calendar assignment remain with a Qivo IT administrator in Qivo
Admin.

Everything below is written against *the user the credential resolves to*,
with the credential's own access as an additional ceiling on that user's
access. That ceiling is the OAuth scopes, the personal token's access or the
agent's organization role, as **Read-only credentials** below describes.

Every tool call runs as that user, through the same access layer the app
itself queries. Readable data stays within the user's access, and writes
require both the user's permission and a credential that can make changes.
Projects and sub-projects have named leads and no owning team; products can
span teams through explicit access grants. Projects can be shared with teams as well as individual users. A team grant
applies to its current members as `user` or `viewer`, and the strongest direct
or team grant wins under the organization Viewer ceiling. Grants on a project
inherit to its sub-projects; a child grant does not spill to siblings.
Removing membership removes that access path while preserving
any direct grant or access through another team. Sharing with a team's leader
does not give them ownership rights over another team's project. Manage these
grants in the app's **Project access** list or with `set_project_access`, one
user or team at a time; only a person may change them, never an agent.
Revoking a credential cuts access immediately — and so does switching the
user to **Inactive**, which stops every key or token they hold at once
without anything having to be revoked one by one: both the credential row
and the profile behind it are read fresh on every request. A request already
accepted when its credential is revoked or expires can still finish.
Qivo checks the owner's sign-in requirement again when each tool runs.
If a change invalidates the credential between calls in a batch, the
next tool can't use it.

**Read-only credentials.** Every credential either can make changes or can
only read. One shared rule decides it (`credentialAccess` in
`convex/lib/access.ts`), and MCP, the REST API and webhook management all use
it. `get_me` reports the result as `credential.access`:

- A personal token can make changes only when it has change access and has
  not expired. The settings page sets both when the token is created, as
  described above.
- An OAuth connection can make changes only with both `qivo:read` and
  `qivo:write`.
- An agent key can make changes only when its agent's organization role is
  `user` (Standard user). A **Viewer agent** is fully read-only.

Qivo refuses every writing tool called with a read-only credential before it
resolves any reference, so the refusal reveals nothing about what exists. An
agent key gets `this agent is a Viewer and can only read` and a personal
token gets `this credential can only read`, both as the tool's error result.
A read-only OAuth connection gets the HTTP 403 `insufficient_scope` challenge
described under [OAuth protocol and deployment](#oauth-protocol-and-deployment).
A read-only credential still reads everything its user can, and
`list_projects` and `get_project` show `access.write` as `false` on every
project. It can still create, list and remove its own
[webhook subscriptions](#task-events-and-webhook-delivery).

**The Viewer role.** A user whose **organization role** is `viewer`
(migration 0102) holds a seat and signs in, reads exactly the projects they
can access directly or through a team, and changes no project, so every
project shows `access.write` as `false`. A Viewer
person's credential may be able to make changes, but every change to a task,
and every new comment, link or attachment, still refuses with the same `your
account has no write access to that project` a missing grant produces, and
they are never handed a task. Changes to a project, its access and milestones,
project creation, labels, teams and plannable hours refuse a Viewer person
with each rule's own sentence, the one anyone without that right gets, such as
`requires lead access to this project` or `only an organization admin or a
leader of one of this person's teams can set their plannable hours`. As in the
app, a Viewer person may still follow tasks, manage their own inbox and edit
or delete comments they wrote. It is a ceiling, not a grant. It opens no
project and only stops any other path (an individual or team grant, a
project-lead title, a team leadership) from exceeding read. An **organization agent** can
be a viewer too, which is how a read-only key is made, with one setting on the
Users page instead of a grant list audited project by project. That key's
agent is then refused as a Viewer agent, as described above. The cap lives in
the shared access layer (`cappedLevel` and `credentialAccess` in
`convex/lib/access.ts`), so the same profile is read-only over MCP, over the
REST API and in the browser alike.

Note that `viewer` is also the name of the lowest **project** role — a grant on
one project. The two are the same idea one altitude apart, which is why they
share a word; `list_users` reports the organization role as `org_role`, and
`get_project` reports project roles as the `level` of each grant.

**A token names one organization.** Since migration 0081 a login can hold a
seat in several — its own, plus any that invited it as a guest on a project
— and the app blends them into one view. MCP deliberately does not: a token
belongs to one *profile*, and every query is additionally
fenced to that profile's organization. So a token minted in your own
organization never reaches a project someone else shared with you, and vice
versa. The current settings UI mints for the home profile, falling back to
the first guest profile for a guest-only login; it has no profile selector.
OAuth shows the same organization during approval. The connection keeps
that organization and the selected identity even if the person's home
profile changes.
Use the browser for guest work or an admin-created agent in the target
organization for automation there. Without
that fence a bare `QN-482` would be ambiguous — task and project numbers are
per-organization — and could resolve into whichever one matched first.

Writes leave the app's usual trail: activity feed rows with that user as
actor and detail `via MCP`. An update's row names both sides of every
changed field first, e.g. `(status To Do → In Progress, remaining
80 h → 40 h), via MCP`; description edits quote both sides as ~80-char
excerpts (`description “old…” → “new…”`). Task numbers come from the
shared per-org counter. Comments are
the deliberate exception — adding one writes no activity row, matching the
app, where the comment itself is the feed entry on the discussion spine.
So is `update_user`: capacity is a setting on a person, not an event in a
project's history, and the app writes no feed row for it either.

The feed never names the credential. `delete_task` also records it in
Deleted items. Everyone who sees the deleted task there sees an agent key's
name, while a personal token's or connected app's name shows only to
organization admins and to the person who deleted.

## Request limits and billing

MCP and the organization REST API share **300 authenticated HTTP requests
per minute** across all tokens, keys and OAuth connections used by a person
and their personal agents. Each organization agent has its own limit across
its keys. A deployment-wide limit of about **6,000 requests per
minute** applies before authentication. It is kept as 16 counters of 375
requests each, and every request counts on one picked at random, so a busy
minute can be refused a little before 6,000. Both limits use fixed minute
windows. MCP limits apply
to POST requests; CORS preflights do not consume them.

Rate limiting returns HTTP `429` with `Retry-After` set to the whole seconds
left in the current minute, from 1 to 60, and the same number in its
sentence. The shared per-seat limit answers such as `{"error": "too many requests,
at most 300 a minute for one person or agent. Try again in 17 seconds."}`, and
the deployment-wide limit such as `{"error": "Qivo is receiving too many
requests right now. Try again in 17 seconds."}`. Wait that long before
retrying. Each authenticated POST that passes rate limiting counts as one API
call, including discovery, invalid tool arguments, permission refusals and
other protocol or routing errors. A batch is still one HTTP request. During a
paid billing period, calls count toward the organization's pooled API
allowance. Personal agents use their owner's seat. Their calls and stored
files count toward pooled usage without adding any allowance.
Without a paid billing period, calls are counted per calendar month
(UTC) and are never charged. Missing or invalid credentials, and requests
refused by one of these two request limits, are not counted. A tool call
refused by a limit of the data, such as a comment past the comment limits
(see [Comments, inbox and following](#comments-inbox-and-following)),
passed the request limits and counts as a call. OAuth
MCP requests follow the same metering and limits as personal tokens and agent
keys; this does not meter authorization or token-exchange endpoints as tool
calls.

A request body may hold at most **1 MiB** (1,048,576 bytes of UTF-8). Qivo
checks the size after authentication and answers a longer body with HTTP
`413` and `{"jsonrpc": "2.0", "error": {"code": -32600, "message": "Bad
Request: a request body must be at most 1 MiB. Send less in one request."},
"id": null}`. Such a request still counts as a call.

Qivo answers a request only after its whole body has arrived, even when the
answer does not depend on it, such as a `401`, a `429` or this `413`. Once
Qivo knows such an answer, it waits at most 5 seconds more for the rest of
the body, and less when no bytes arrive for 1 second. It reads at most
32 MiB of the rest, and does not wait at all for a body whose
`Content-Length` declares more than 32 MiB. If the rest takes longer, which
for a body just over the limit means an upload slower than about 2 Mbit/s,
or the body is longer than 32 MiB, the request can end with the connection
closed, or with a `502` from the hosting front end, instead of Qivo's
answer. Treat either like a network error, and check the credential and the
body's size before you send it again. An MCP request's body that Qivo reads
to answer, such as an authenticated request's body within the limit, has no
such deadline. A client that sends `Expect: 100-continue` over HTTP/1.1 gets `100 Continue` at
once, so it sends the whole body before any answer. Over HTTP/2 the hosting
front end sends no `100 Continue`, so such a client sends the body only once
its own wait for one ends, after 1 second for curl.

The hosting front end hands a request to Qivo only once about 0.5 MiB of its
body, or about 5 seconds of a steady upload, has arrived. A body that stops
arriving before that gets no answer, and the front end resets the
connection after about 15 seconds. Treat that like a network error too.

MCP messages must be UTF-8. A body holding bytes that are not UTF-8, such as
text a client encoded as Latin-1 or Windows-1252, is answered with HTTP
`400` and `{"jsonrpc": "2.0", "error": {"code": -32700, "message": "Parse
error: the request body is not UTF-8"}, "id": null}` before any tool runs,
so it cannot store garbled text. Such a request still counts as a call.

A request's `id` must be a string, a number or `null`. Any other `id`, such
as an array or an object, is answered with HTTP `400` and `{"jsonrpc": "2.0",
"error": {"code": -32600, "message": "Bad Request: the request body is not a
valid JSON-RPC message"}, "id": null}`. A protocol error that repeats a tool
name, a method, a protocol version or an `Mcp-Method` or `Mcp-Name` header
shows at most 100 characters of it and ends a longer one with `…`. It names
an array or object by its kind, such as `Tool [object Array] not found`.
A tool's own refusal repeats a value such as a task ref in full.

When enabled organization billing has expired or needs payment, writing tools
return a readable billing refusal while reading keeps its normal access rules.
The same rules apply during the organization's 30-day read-only period.
The refusal then includes the scheduled deletion date and time in UTC.
Once deletion begins, every call into the organization is refused with
`this organization is being deleted`. A
request whose key, token or OAuth connection the deletion has already
removed, or that belongs to a member deactivated in that organization, gets
that refusal as an HTTP `403` with an `error` body when the credential would
otherwise still work. A credential refused for another reason, such as a
revoked key or a connection whose browser session ended, keeps its `401`.
An organization admin restores editing through **Settings → Organization →
Billing**, where they can subscribe, open the customer portal and inspect
usage by account, each with **View credentials**, which opens **API
access** on that account. **API access** shows each credential's calls in
the current or an earlier period. MCP does not expose
billing subscription management tools. While writes are paused, an
organization admin can still revoke any credential on **API access**, revoke
or delete organization agent keys and make users Inactive in the app.
People can still revoke their own personal tokens, OAuth connections
and personal agents' keys or retire their personal agents. Each of these also
stops reads with the affected credentials.

An organization admin using a personal token or an OAuth connection as
**Me** can also take access away while writes are paused, as in the app.
`set_project_access`
with `level: null` removes someone from a project, and `set_team_member`
with `member: false` removes someone from a team, when `on_held_tasks` is
`leave`, the default. Keeping them as Viewers or reassigning their tasks
writes more, so it gets the same refusal as any other writing tool until
writes are allowed again, and so does the same removal by anyone who is not
an organization admin.

## Limits

Each limit below is the same here, over REST and in the app, and the
[Limits](guide/limits.md) guide page lists every one. A text counts UTF-16
code units, the count a browser's text field uses, after Qivo trims spaces
and line breaks from both ends, and Qivo stores the trimmed text. A task
description or comment keeps the spaces that start its first line, because
Markdown reads them. Most emoji count as two. The tool schemas carry these limits as `maxLength`, `minimum`
and `maximum`, but the server checks them, so a call past one gets the
sentence in the table as its error result, the same sentence REST answers,
and changes nothing. A number outside its range is refused, never moved into
the range.

<!-- limits:start (written by scripts/limits-docs.mjs) -->

### Text

| Limit | Value | Past the limit |
| --- | --- | --- |
| Task title | 255 characters | a task title must be at most 255 characters. Shorten it. |
| Task description | 20,000 characters | a task description must be at most 20,000 characters. Formatting counts too. Shorten it. |
| Comment | 20,000 characters | a comment must be at most 20,000 characters. Formatting counts too. Shorten it. |
| Project or sub-project name | 80 characters | a project name must be at most 80 characters. Shorten it. |
| Project description | 500 characters | a project description must be at most 500 characters. Shorten it. |
| Team name | 80 characters | a team name must be at most 80 characters. Shorten it. |
| Milestone name | 80 characters | a milestone name must be at most 80 characters. Shorten it. |
| Label name | 40 characters | a label name must be at most 40 characters. Shorten it. |
| Archive reason | 500 characters | an archive reason must be at most 500 characters. Shorten it. |
| Search text | 200 characters | a search must be at most 200 characters. Search for fewer words. |

### Files and images

| Limit | Value | Past the limit |
| --- | --- | --- |
| Attachment file name | 255 characters | a file name must be at most 255 characters. Rename the file and attach it again. |
| Attachment media type | 255 characters | a file's media type must be at most 255 characters. Send a media type such as application/pdf. |
| Attachment size | 20 MiB per file | a file must be at most 20 MiB, this organization's attachment limit. Attach a smaller file. |
| Personal agent picture via REST or MCP | 256 KiB before base64 encoding | a personal agent picture must be at most 256 KiB. Choose a smaller image. |
| Personal agent picture dimensions via REST or MCP | 256 pixels per side | a personal agent picture must be at most 256 pixels per side. Resize the image. |
| Text file from attach_text_file | 256 KiB as UTF-8 | text must be at most 256 KiB (262,144 bytes) as UTF-8. Split it into several files. |
| Uploads in progress | 20 uploads in progress per person in an organization | you already have 20 uploads in progress, the most one person can have at once. Try again once one has finished. An upload that is never finished stops counting an hour after it started. |

### Tasks and organizations

| Limit | Value | Past the limit |
| --- | --- | --- |
| Active subtasks per task | 100 active subtasks | the parent task already has 100 active subtasks, the most a task can have. Archive or remove one of them first. |
| Subtasks a move to another sub-project carries | 200 subtasks, archived ones included | this task has more than 200 subtasks, archived ones included, and a move to another sub-project carries them all. Restore some archived subtasks and remove them from this task first. |
| Attachments per task | 100 attachments, description images included | this task already has 100 attachments, images in its description included, the most a task can have. Remove one first. |
| Links per task | 100 links | this task already has 100 links, the most a task can have. Remove one of its links first. |
| Labels per task | 20 labels | this task already has 20 labels, the most a task can have. Remove one first. |
| Comments per task | 1,000 comments | this task has reached 1,000 comments, the most a task can have. Ask a project lead to delete comments until it has fewer than 1,000, then post again. |
| Comments one person or agent posts on one task | 60 comments in any 60 seconds | too many comments on this task, at most 60 in any 60 seconds from one person or agent. Try again in 60 seconds. |
| Followers per task for following and adding followers | 100 followers | this task has 100 followers or more. Following it, and adding a follower, work only while it has fewer than 100. |
| People mentioned in one text | 100 people | a text can mention at most 100 people. Remove some mentions and save again. |
| Milestones per project week | 1 milestone in each calendar week, for a project and its sub-projects together | this project already has a milestone in that week, and a project can have at most 1 milestone a week. Pick another week, or move that milestone first. |
| Tasks one access removal reassigns | 120 tasks | a removal can reassign at most 120 tasks at once, fewer when the change is too large for one request. Keep the people as Viewers or reassign some of the tasks first. |
| Team members with open tasks checked for one access removal | 700 people | more than 700 active team members are assigned to or reviewing open tasks in the projects being checked. Members who keep access count too. To keep people as Viewers or reassign tasks during removal, first finish or reassign work so at most 700 members have open tasks. Ask a project lead with access for help if needed. |
| Sub-projects and access entries one project archive, restore, rename or key change updates | 2,000 sub-projects and access entries | archiving, restoring or renaming a project, or changing its key, can update at most 2,000 sub-projects and access entries at once. Each sub-project counts, and each person or team with access counts once for the project and once for each sub-project they have their own access to. Archive all of its sub-projects on their own first, or remove some access. |

### Numbers and settings

| Limit | Value | Past the limit |
| --- | --- | --- |
| Plannable hours per week | 1 to 168 hours | plannable hours per week must be a whole number of hours from 1 to 168. |
| Remaining hours of a task | 0 to 99,999.9 hours | remaining hours must be a number from 0 to 99,999.9. Enter a number in that range. |
| Review hours of a project | 0 to 999 hours | review hours must be a number from 0 to 999. Enter a number in that range. |
| Snooze | 366 days ahead | a snooze can be at most 366 days ahead. Pick an earlier time. |

### REST and MCP requests

| Limit | Value | Past the limit |
| --- | --- | --- |
| Tasks per list page | 1 to 200 tasks | limit must be a whole number of tasks from 1 to 200. |
| Inbox items per list page | 1 to 200 items | limit must be a whole number of items from 1 to 200. |
| Comments per list page | 1 to 50 comments | limit must be a whole number of comments from 1 to 50. |
| People per workload page | 1 to 200 people | limit must be a whole number of people from 1 to 200. |
| Workload weeks | 1 to 52 weeks | weeks must be a whole number from 1 to 52. |
| Users per list page | 1 to 200 users | limit must be a whole number of users from 1 to 200. |
| Labels per list page | 1 to 200 labels | limit must be a whole number of labels from 1 to 200. |
| Teams per list page | 1 to 200 teams | limit must be a whole number of teams from 1 to 200. |
| Team members per list page | 1 to 200 members | limit must be a whole number of members from 1 to 200. |
| Subtasks per list page | 1 to 200 subtasks | limit must be a whole number of subtasks from 1 to 200. |
| Linked tasks per list page | 1 to 200 linked tasks | limit must be a whole number of linked tasks from 1 to 200. |
| Followers per list page | 1 to 200 followers | limit must be a whole number of followers from 1 to 200. |
| Attachments per list page | 1 to 200 attachments | limit must be a whole number of attachments from 1 to 200. |
| Projects per list page | 1 to 200 projects | limit must be a whole number of projects from 1 to 200. |
| Project users per list page | 1 to 200 users | limit must be a whole number of users from 1 to 200. |
| Milestones per list page | 1 to 200 milestones | limit must be a whole number of milestones from 1 to 200. |
| User grants per list page | 1 to 200 user grants | limit must be a whole number of user grants from 1 to 200. |
| Team grants per list page | 1 to 200 team grants | limit must be a whole number of team grants from 1 to 200. |
| Labels one task update adds or removes | 20 labels in each list | add_labels and remove_labels must each name at most 20 labels, the most a task can have. Name fewer labels. |
| Tasks per inbox change | 100 tasks | tasks must name at most 100 tasks per call. Send the rest in another call. |
| Webhook subscription lifetime | 60,000 to 604,800,000 milliseconds | ttlMs must be a whole number of milliseconds from 60,000 (1 minute) to 604,800,000 (7 days), or null for no expiry. |
| Webhook subscriptions per organization | 100 subscriptions | an organization can have at most 100 unexpired webhook subscriptions, and one agent key, token or OAuth connection at most 20. Delete an unused subscription first. |
| Webhook subscriptions per agent key, token or OAuth connection | 20 subscriptions | an organization can have at most 100 unexpired webhook subscriptions, and one agent key, token or OAuth connection at most 20. Delete an unused subscription first. |
| Webhook callback URL | 2,048 characters | a callback URL must be at most 2,048 characters. Use a shorter URL. |
| Event subscription request | 16,384 characters | an event subscription request must be at most 16,384 characters. Send fewer or shorter parameters. |
| Request body | 1 MiB | a request body must be at most 1 MiB. Send less in one request. |
| Requests per person (including personal agents) or organization agent | 300 requests per minute | too many requests, at most 300 a minute for one person or agent. Try again in 60 seconds. |

<!-- limits:end -->

## Connecting Claude

In Claude Desktop, open **Connectors** and add `https://api.qivo.io/mcp` as
a custom connector. Follow the browser sign-in steps below. The JSON
example on this page is for other clients.

For an OAuth-capable remote MCP client, add `https://api.qivo.io/mcp` and start
its browser authorization flow. Sign in as yourself and check the app and
organization. Under **Connect as**, keep **Me**, choose your personal agent,
or choose **Create personal agent** and enter an **Agent name**.
**Allow changes** starts checked for a write request. Turn it off if the
assistant should only read. Choose **Connect** for yourself or an existing
agent, or **Create and connect** for a new agent. Every connection includes
automatic renewal.
The client handles code exchange and credential storage; users do not paste
secrets. The app name is
client-supplied, so users should approve only a flow they initiated.
The page names where the connection returns: a web redirect URI by its
origin, and a private-use one as an app on this device with its scheme, such
as `claude://`, without its host. With a private-use redirect URI the browser
hands the redirect to the app and the page stays open. It then says how the
request ended, from the redirect's own result: an approval tells the person
to go back to the app to finish, a declined request says so, and a redirect
that carries any other error says to try again from the app. Each says they
can close the tab. The page does not offer the redirect again, because a
second use of the authorization code revokes the connection.

For manual setup as yourself, use a client that accepts custom headers and
create a token in **Settings → Account → MCP access → Personal access tokens**.
Copy the token before closing **Token created**. Under **Setup instructions**,
**Claude Code** is selected by default. Its command and the **Other MCP
clients (JSON)** configuration both include the token. The
[Codex command](#connecting-codex) uses an environment variable.

Claude Code:

```sh
claude mcp add --transport http qivo \
  "https://api.qivo.io/mcp" \
  --header "Authorization: Bearer qvt_…"
```

**Other MCP clients (JSON)** fills in your token in the format below.
Use the copied configuration only if your client accepts this exact
format for remote servers. If the format differs, follow your client's
instructions to configure the same URL and Authorization header. Keep
any existing server entries.

```json
{
  "mcpServers": {
    "qivo": {
      "type": "http",
      "url": "https://api.qivo.io/mcp",
      "headers": { "Authorization": "Bearer qvt_…" }
    }
  }
}
```

OAuth supports authorization code with S256 PKCE and dynamic client
registration. Client ID Metadata Documents and device-code authorization are
not implemented. Client-specific compatibility should be checked against
these mechanisms; support is not a claim that every assistant has been tested.

## Connecting Codex

This section was checked against Codex 0.175.0. Add Qivo and sign in with
OAuth:

```sh
codex mcp add qivo --url https://api.qivo.io/mcp
```

Codex writes the server to `~/.codex/config.toml`, finds Qivo's OAuth
support and opens the browser for Qivo's sign-in and approval. Under
**Connect as**, choose **Me** or a personal agent as described in the
[access model](#access-model-the-credential-is-a-user). To sign in again
later, run `codex mcp login qivo`, or type `/mcp login qivo` in a
thread. In a terminal without a browser, `codex mcp login qivo --no-browser`
prints the address to open and asks for the address the browser lands on.

With a personal token or an agent key, set the `QIVO_TOKEN` environment
variable to the secret before starting Codex. Codex sends it as
`Authorization: Bearer` and skips OAuth sign-in. When you create a personal
token, choose **Codex** under **Setup instructions** to copy this command.

```sh
codex mcp add qivo --url https://api.qivo.io/mcp --bearer-token-env-var QIVO_TOKEN
```

When a thread starts, Codex gives each MCP server 1 second by default to
connect and list its tools, and leaves a server that takes longer out of the
thread's first turn. It keeps no copy of the tool list of a server it signed
in to with OAuth, so it has to reach Qivo again on every new thread. To have
Codex wait for Qivo, set `mcp_optional_startup_grace_ms` in
`~/.codex/config.toml`. It is a top-level setting, so it goes above the
first table, such as the `[mcp_servers.qivo]` that `codex mcp add` wrote:

```toml
mcp_optional_startup_grace_ms = 10000

[mcp_servers.qivo]
url = "https://api.qivo.io/mcp"
```

The value is how long, in milliseconds, Codex waits for every server not
marked as required when a thread starts. A server that does not connect in
that time is left out, and the thread starts without it. `required = true`
under `[mcp_servers.qivo]` makes Codex wait for Qivo instead, up to the
server's `startup_timeout_sec`, 30 seconds unless set. Codex then does not
start a thread, and `codex exec` ends with an error, while Qivo cannot
connect, for example while its sign-in has run out.

Type `/mcp` in a thread to see each server, whether it connected or needs
a sign-in, and how many tools it has. `/mcp verbose` also names the tools.
When Qivo shows `authentication required`, sign in again. When it failed or
has no tools, check that the token's environment variable is set where
Codex starts, or the sign-in, then start a new thread.

In its default approval mode, Codex asks before a tool call unless the tool
is marked read-only, or is marked neither destructive nor open-world (see
[Tool annotations](#tool-annotations)). It therefore runs Qivo's read tools
and the tools marked as additive without asking, and asks before every other
change.

## Calling a tool directly

A script, or an agent that a person gave a personal token or an agent key,
can call a tool with one HTTP request, without `initialize` or any other
call first. Keep the secret in an environment variable, here `QIVO_TOKEN`,
rather than typing it into the command. In this revision's style the body
carries the protocol envelope in `params._meta`, and the `Mcp-Method` and
`Mcp-Name` headers repeat the method and the tool's name:

```sh
curl -sS https://api.qivo.io/mcp \
  -H "Authorization: Bearer $QIVO_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Mcp-Method: tools/call" \
  -H "Mcp-Name: list_tasks" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_tasks","arguments":{"assignee_id":"me","status":["todo","progress","review"]},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

The answer is one JSON-RPC object. Check it in this order. An HTTP status
other than 200 with Qivo's `error` in the body, such as `401` for an
expired or revoked credential, means Qivo ran no tool. A top-level `error`
with status 200 means the same, for example for an unknown tool name.
`result.isError: true` means the tool did not finish, and
`result.content[0].text` is then a sentence that says why. Otherwise that
text is the tool's answer as JSON. After an `isError` result of
`internal error`, or when no answer came, Qivo cannot say whether a change
was saved, so read what the call would have changed, such as the task or
its comments, before you send it again (see [Tools](#tools)). In the
2025-era style the body carries no envelope, no `Mcp-*` header is needed,
and `Accept` must name both media types:

```sh
curl -sS https://api.qivo.io/mcp \
  -H "Authorization: Bearer $QIVO_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_tasks","arguments":{"assignee_id":"me","status":["todo","progress","review"]}}}'
```

That answer is one SSE frame, an `event: message` line and a `data:` line
that holds the same JSON-RPC object.

## OAuth protocol and deployment

Browser clients can register and exchange or revoke tokens across origins.
Public CORS applies only to those three machine endpoints, which
ignore session cookies and return no credentialed CORS headers. Browser
sign-in, consent and Qivo Admin routes retain the app-origin restrictions.

Dynamic client registration needs no credentials, so Qivo limits it. Each
source address may send **60 registration requests per hour**, and the whole
server accepts **600 per hour**. An IPv6 address counts as its /64 network,
and each IPv6 /48 network may send at most **120 per hour** over all of its
/64 networks. All limits use fixed hourly windows. Past any limit, registration
returns HTTP `429` with `Retry-After` set to the seconds left in the hour.
When Qivo cannot check the limits, it refuses the registration with HTTP
`503` and `Retry-After: 60`. Client metadata may be at most 8 KiB of JSON;
larger registrations get HTTP `400` with `invalid_client_metadata`, and one
whose body is over 64 KiB gets HTTP `413` (see below). A registration that
succeeds answers HTTP `201`. Every client Qivo registers is public: it uses
PKCE and gets no secret, and its `token_endpoint_auth_method` is `none`
whatever the registration asked for. Registration takes no initial access
token and ignores an `Authorization` header. Each redirect URI must be
absolute, with no fragment and no user name or password. A registration
whose redirect URIs are all `https` on hosts other than loopback registers a
`web` client. One with a redirect URI to `http://localhost`,
`http://127.0.0.1` or `http://[::1]` (any port and path), or with a
private-use scheme, registers a `native` client. A private-use redirect URI
is either a scheme with a period and no host, such as
`com.example.app:/callback`, or a scheme with a host and a path, such as
`cursor://anysphere.cursor-retrieval/oauth/callback`. Any other redirect URI
gets HTTP `400` with `invalid_redirect_uri`, for example `myapp://callback`
(no path), `myapp:/callback` (no period), `http://localhost./callback`,
plain `http` on any other host, and a loopback URI in a registration that
asks for `"application_type": "web"`. Qivo issues Bearer tokens
only and does not support DPoP: the token endpoint ignores a `DPoP` header,
an authorization request with `dpop_jkt` gets `invalid_request`, and a
registration's `dpop_bound_access_tokens` is dropped. Register
once and keep the client ID. A daily cleanup deletes a client that no
connection was finished with on its first run after the client turns three
days old, which is three to four days after it registered. A client stays
while a consent, a token or a finished connection refers to it, also a
connection revoked or deleted since. A connection request that nobody
approved keeps the client until the request runs out. An approved request
that the client never finishes keeps it until the cleanup of connection
requests deletes the request with its consent, at the earliest an hour after
the request ran out. After the cleanup deletes a client, its next
authorization request fails with `invalid_client` and the client must
register again. Qivo serves no other client management endpoints, so a
client cannot be changed after it registered.

The MCP endpoint advertises its protected-resource metadata in
`WWW-Authenticate` on HTTP 401, and serves
`/.well-known/oauth-protected-resource/mcp` plus the root alias. The metadata
names the canonical MCP resource and authorization server. Use those values
for discovery instead of guessing authorization or token endpoints.
The authorization server's metadata is at
`/.well-known/oauth-authorization-server/api/auth`, at the root alias
`/.well-known/oauth-authorization-server` and at
`/api/auth/.well-known/oauth-authorization-server`. Qivo publishes no OpenID
Connect discovery document, so the `openid-configuration` locations get HTTP
`404`. Every client is public, so the metadata lists `none` as the only
client authentication method of the token and revocation endpoints: a
request names its client with `client_id` alone. One that sends an
`Authorization` header gets HTTP `401` with `invalid_client` and a
`WWW-Authenticate` challenge of the same scheme, or HTTP `400` with
`invalid_request` when the scheme is malformed, and one that sends a secret
or an assertion in the body gets HTTP `400` with `invalid_client`. An empty
header or field counts as absent. Qivo serves no token introspection endpoint, which its MCP
endpoint does not need, so the metadata names none. Qivo serves the
endpoints that metadata names and the browser sign-in and consent routes. Every other path under `/api/auth` gets HTTP `404`, for
example an OpenID Connect userinfo or end-session request.
The initial 401 challenge advertises
`scope="qivo:read qivo:write offline_access"` so clients following it request
normal task access and automatic renewal. A client can request a smaller
scope set, and consent can remove write access. Qivo adds `offline_access`
to an authorization request that leaves it out, so the consent page lists
automatic renewal and every approved connection renews. Authorization sends
a login that belongs to no organization to the consent page, which says why and what
to do next. Consent refuses such a login, or one whose organization seat left
after the consent page opened, with `403` and `access_denied`. Its
`error_description` says why and what to do next, and the refusal grants
nothing and issues no code.

`MCP_RESOURCE_URL` defaults to `CONVEX_SITE_URL + /mcp`. Set it explicitly to
`https://api.qivo.io/mcp` for the public custom domain, whose metadata paths
must reach the same Convex backend. The issuer is `CONVEX_SITE_URL + /api/auth`
and the browser consent page uses `SITE_URL + /app/~/connect`. Each client
is linked to the canonical resource when it registers, and Qivo refuses a
client that is not linked to it with `invalid_target`. An access token stops
working at its next request once its client loses that link, and the
connection's webhook subscriptions get no events or deliveries from then on.
Changing the
canonical resource therefore ends every existing connection, and each
client must register again, which usually means removing the connector and
adding it again. See `.env.example`.

Authorization requests use `response_type=code`, S256 PKCE, an exactly
registered redirect URI, scopes and the canonical `resource`. Token and
refresh requests should specify that same single resource. For compatibility,
an omitted resource selects this sole canonical default; foreign or repeated
values are refused. `qivo:read` permits
discovery and reading; `qivo:write` permits writing subject to current account
and project permissions. `offline_access` stands for automatic renewal and
is an authorization-server scope. Every connection holds it, so a client
cannot give renewal up. Read-only grants receive HTTP 403 with
`insufficient_scope` when attempting a writing tool, on either MCP protocol
leg. OAuth tokens also support REST webhook management. They are refused by
other REST routes and background curation, so an OAuth connection attaches
files with the MCP upload tools (see [Attachments](#attachments)).

A request to the authorization server, such as a registration, token or
revocation request, may hold a body of at most 64 KiB. Qivo waits at most 5
seconds for it, counted from when the hosting front end hands the request
on. A longer body is answered with HTTP `413` and a slower one with HTTP
`408`, each with `{"error": "invalid_request", "error_description": "..."}`
naming the reason. A client still sending its body may get the connection
closed or reset instead of the `408`, and a body that stops before the front
end hands it on gets no answer (see
[Request limits and billing](#request-limits-and-billing)). Treat those like
a network error. Send the request again with a shorter body or over a better
connection.

A registration whose metadata has the wrong form, such as a number in
`redirect_uris`, is answered with HTTP `400` and `{"error":
"invalid_redirect_uri", "error_description": "redirect_uris[0] must be a
string"}`. Most other registration fields that have the wrong form get
`invalid_client_metadata`. The token and revocation endpoints
answer a body with the wrong form with HTTP `400` in the same shape, with
`invalid_request`, or `unsupported_grant_type` for an unknown `grant_type`.
The description names the first problem and its place in the body. Fix what
it names and send the request again.

Each approval binds the signed-in person, the selected person or agent,
the organization, client and resource for the life of the connection,
including renewals. Changing identity requires a new approval. Qivo checks
revocation, current membership, sign-in requirements and token expiry on
each request. A change to an individual or domain sign-in requirement that
invalidates credentials ends both access and renewal for
affected connections. Deleting a connection prevents access and refresh
and hides the grant from the person's list. Signing out of the browser
session that approved a connection ends the
access tokens issued in that session, so the client's next request gets HTTP
`401`; its refresh token renews access without a new approval. Apart from
the account checks and the replay rules this section names, a connection
keeps renewing until the person deletes it or the client revokes its refresh
token at the revocation endpoint. A refresh token lasts 100 years from its
issue, so it renews however long the connection goes unused. A refresh
request may name a `scope`, with or without `offline_access`, and keeps
renewing before and after the browser session ends. A request that names
less than the connection holds, such as `qivo:read` alone on a connection
with `qivo:write`, gets an access token with only the access it names, and
the token response's `scope` lists `offline_access` beside it. The
connection keeps that smaller scope for every later refresh, so the rest
needs a new approval. A request that names a scope the connection does not
hold is refused with `invalid_scope`, and the connection and the refresh
token it sent stay usable.
The access tokens also end when the session is deleted some
other way, such as when Qivo removes an expired session that is used again,
and for every session that ends at once. A password reset ends no session,
so the connections and their access and refresh tokens keep working, as do
personal tokens and agent keys. A ban ends every access token of
the login, also one a refresh issued after its session ended, and a banned
login cannot renew access until the ban is lifted. A session that expires
ends at its expiry. Qivo deletes expired sessions every night, and the
access tokens issued in one before it expired stop working then or at their
own expiry, at most one hour after they were issued, whichever comes first.
A deleted connection's revoked grant is retained, with the hash of its code, so old signed
consent and credentials cannot revive it. Reuse of a consumed code revokes
the connection at once. A refresh token stays usable for 60 seconds after
the first refresh request with it that Qivo admitted, also when a later
request with it does the rotation. When that request failed before the
rotation and its 60 seconds passed, the next refresh with the token that
succeeds starts them again. A refresh request that sends it
again in that time, such as a retry after the answer to a refresh was lost
or a second refresh sent at the same moment, gets the access token and
refresh token that refresh issued, with `expires_in` counted from the
retry, and the connection stays. A request that names no `scope` gets them
as they are, and so does one that names the scopes they hold, in any
order, with or without `offline_access`. One that names other scopes, such
as `qivo:read` alone after a first refresh with `qivo:write`, is refused
with `invalid_scope` and may be sent again without a `scope`; a refresh
that names less than the connection holds gets an access token with only
that access only on its first use. When the request arrives before the
refresh that rotated the token has stored its tokens, Qivo waits for them,
gives them as soon as it finds them and stops after about 15 seconds. The
request is refused
with `invalid_grant`, and the connection stays, when those tokens can no
longer be used: at once when the refresh token among them was revoked or
the access token expired, and at the end of that wait when one of
them is still missing, because the refresh failed before it stored it or
the client revoked the access token. So when the refresh that rotated the
token failed before it stored its tokens, every request that sends the
token again inside the 60 seconds waits those 15 seconds before it is
refused. A client that then holds no newer refresh token connects again. When the refresh token among those tokens has been used
already, the request revokes the connection, as a reuse after the 60
seconds does, since the client that holds the newer token does not send the
older one. Sending a used refresh token to the revocation endpoint changes
nothing: the token still gets its tokens again until its 60 seconds end,
and the connection and its newer tokens keep working, so a client may
revoke the refresh token it has just replaced. A client ends its renewal by
revoking its newest refresh token, and the person ends the connection by
deleting it. Qivo makes the
tokens a refresh issues from the refresh token it rotates, with a key that
only the server holds, so it can give them again while it stores nothing
but their hashes, as for every token. Reuse of a consumed refresh token
more than 60 seconds after its first use revokes the connection, including
the tokens its refreshes issued, so always refresh with the newest refresh
token. A client with several workers that share a connection may send
the same refresh token from several of them at once, and they get the same
tokens, but it uses the replacement refresh token only after every request
it sent with the older one has been answered. For a request whose answer
never arrived, it waits 30 seconds from when it sent the request, which is
well beyond the time a token request normally takes, since Qivo waits about
15 seconds for the tokens of a rotation. A request with the older token that is still waiting on the
server when the replacement is used revokes the connection, and the order
in which the client sends them does not prevent that.
A code exchange that the client that
received the code sends and that is refused with `invalid_grant`, such as
one with the wrong PKCE verifier or redirect URI, revokes the connection
too, so a corrected request needs a new approval. Qivo keeps a consumed refresh token's hash
for at least 31 days after its use, until the next nightly cleanup after
then deletes it. A reuse of the token after that is still refused, but it
no longer revokes the connection. A client that
refreshes at most once an hour keeps at most 768 such hashes a connection,
32 days of refreshes. A fresh connection creates a new grant.

The OAuth provider is Better Auth `1.7.32`, which includes the fix for the resource-binding
advisory [GHSA-p2fr-6hmx-4528](https://github.com/advisories/GHSA-p2fr-6hmx-4528)
of the 1.6 line: the provider binds each grant to the resource it was
approved for. The MCP endpoint is the one resource Qivo configures, and the
provider refuses a client that is not linked to it. Qivo also
checks resource parameters and stores an immutable resource binding on each
grant; regression tests cover foreign and repeated resource indicators and
the canonical default when omitted. Do not add another resource without
revisiting these checks.

## Protocol revision

Qivo supports **2026-07-28**, which makes each request independent.
Existing clients can keep using `initialize`. If you call the endpoint
directly with the newer revision, the following rules apply.

- **No handshake.** `initialize` and `notifications/initialized` are gone.
  Every request carries its own context in `params._meta`:
  `io.modelcontextprotocol/protocolVersion` and
  `io.modelcontextprotocol/clientCapabilities` are required,
  `io.modelcontextprotocol/clientInfo` should be there. The `protocolVersion`
  key doubles as the leg selector: a request carrying it is judged by this
  revision's rules, and one **without** it is indistinguishable from a
  2025-era request, so it takes the backward-compatible leg below — no
  refusal, the old grammar. On this revision's leg a missing
  `clientCapabilities` is refused with `-32602`, and an unsupported
  `protocolVersion` value with `-32022`, naming the versions the server does
  support; the server is not allowed to remember the last one.
- **The headers mirror the body.** `Mcp-Method` on every POST, plus
  `Mcp-Name` carrying `params.name` on `tools/call`, so a proxy can route
  without parsing the body. Disagree with the body and the request is refused
  `400` with `-32020` (`HeaderMismatch`) — including when a required one is
  simply missing. Those two are the only headers enforced: the protocol
  version is read from the body envelope, never from a header (the lowercase
  `mcp-protocol-version` on the CORS allow-list is a courtesy to clients
  that send it, not a check).
- **`server/discover`** answers what `initialize` used to: supported versions,
  capabilities, identity and instructions. Identity also rides in *every*
  result's `_meta` as `io.modelcontextprotocol/serverInfo`, since no client
  can be assumed to have asked. Every result carries a `resultType`,
  `"complete"` for all of ours.
- **`tools/list` and `server/discover` are cacheable.** Both come back with
  `ttlMs` (an hour) and `cacheScope: "private"`. The tools are
  identical for every credential, but the response sits behind a bearer
  token, so cache it per client and never in a shared cache. Stop re-listing
  on every turn.
- **No sessions, no server-initiated stream.** `Mcp-Session-Id` is gone (sent,
  it is ignored — never minted, never echoed), and so are the GET stream and
  the DELETE that ended a session: both verbs answer `405`. Streams are not
  resumable, so `Last-Event-ID` does nothing. `ping` and `logging/setLevel`
  were removed from the protocol and answer `404` with `-32601` on this leg
  (a 2025-era client's `ping` still works — see below).
- **Not offered here:** `subscriptions/listen` (no resource-notification
  stream), the Tasks extension, and multi-round-trip requests —
  no tool asks the caller for anything mid-call, so no result is ever
  `input_required`.

**2025-era clients keep working.** Without the `protocolVersion` envelope,
Qivo supports `initialize`, `ping` (which returns `{}`), `tools/list` and
`tools/call`. It offers the same tools and keeps no session between requests.
`initialize` echoes a supported legacy revision and otherwise selects
`2025-11-25`. Qivo sends each result in a single SSE `event: message` frame.
The `Accept` header must name both `application/json` and `text/event-stream`
or Qivo returns `406`. Modern requests use plain JSON without that requirement.
Qivo allows the `mcp-session-id` header through CORS for older browser
clients and ignores its value.

**Server icon.** When `initialize` selects `2025-11-25`, `serverInfo.icons`
contains one 64×64 PNG as a data URL. On `2026-07-28`, both `server/discover`
and `tools/list` include the same icon in `io.modelcontextprotocol/serverInfo`
under `_meta`. Each client decides whether to display it.

**Instructions.** The `initialize` answer of every 2025-era revision carries
`instructions` after `serverInfo`, and the `server/discover` answer carries
the same text after `capabilities`, where each revision's schema puts the
field. Clients such as Codex, Claude Code and VS Code hand it to their
model. It is plain text in short lines. The first line says what Qivo
is and how to list your own tasks in one call, and the lines after it give
the rules that span tools, such as the statuses and the names the app shows
for them, when `get_me` is needed, how lists page, which refusals are safe
to send again and how each kind of read-only credential gets to make changes.
The first line holds at most 250 characters, because Codex shows only that
much of it until the tools load, and the whole text stays under the 4,096
characters Claude Code keeps.

For chat, the instructions ask the model to follow the user's scope, format
and order. By default, the model should link task keys, keep titles in their
original language and wording, and show open work in a compact table with
overdue tasks first, then by priority and due date. A group's progress takes
the place of its status. Its stored pause and reviewer do not apply. The
instructions also cover task overviews, distinguishing assignments from
**Waiting on your review**, flagging incomplete or summarized results and
checking a created or updated task with `get_task` before confirming it.

## Task events and webhook delivery

Qivo supports the draft MCP Events extension through `events/list`,
`events/subscribe` and `events/unsubscribe` on the modern MCP protocol leg
(`2026-07-28`). `server/discover` advertises `events: {}`. These are protocol
methods, not additional tools. Legacy tool clients keep their existing behavior.
The contract follows [MCP Events](https://developers.openai.com/plugins/build/mcp-events)
and its [draft specification](https://github.com/modelcontextprotocol/experimental-ext-triggers-events/blob/main/docs/design-sketch-proposal.md).
Client support is required. Connecting a tool-only MCP client does not make it
receive events or start work automatically.

Available events are `task.created`, `task.updated`, `task.deleted`,
`task.restored` and `comment.created`. `task.deleted` means the task moved to
Deleted items, and `task.restored` that a person restored it there.
`task.updated` covers stored task-field changes made through
the app, REST and MCP model paths, subtree archiving, the subtasks a move
carries to another sub-project, restoration, automatic
archiving and profile-removal cleanup. No-op updates do not emit events. A
group's dates are calculated from its subtasks, so a subtask date change emits
no event for the group. Comment edits/deletes, labels, links, attachments, project
changes and seed/import writes do not have event types in this version.
Deleting or restoring a project, deleting an organization and deleting work
for good from Deleted items deliver no events for their tasks. Deleting a
project can still emit `task.updated` when it detaches a child task in a
surviving project.

Optional `arguments.task_id` and `arguments.project_id` filters take UUIDs,
not QN refs or project keys. A project filter must name a task-containing
sub-project. A parent meta-project is refused because it cannot contain tasks;
filters do not expand child projects. With no filters, Qivo monitors matching
events from projects the subscribing account can read. Both filters together must identify
a task in that project. A task move is delivered only when the subscriber can
read both its previous and new project. Project filters match the destination
project on a move; a task moving out of the filtered project no longer matches.

For direct requests, send `Mcp-Method` matching the JSON-RPC method on every
POST. For example, `events/subscribe` requires `Mcp-Method: events/subscribe`;
`events/list` and `events/unsubscribe` require their corresponding header values.
Include the normal authentication, JSON content type and MCP `_meta` envelope.

Example `events/subscribe` params, in addition to that envelope:

```json
{
  "name": "task.updated",
  "arguments": { "task_id": "<task UUID>" },
  "delivery": {
    "mode": "webhook",
    "url": "https://receiver.example/qivo",
    "secret": "whsec_<base64-encoded signing key>"
  },
  "cursor": null,
  "ttlMs": 86400000
}
```

Only `webhook` delivery is offered. Callbacks require public HTTPS on port 443,
without URL credentials, fragments or redirects. Qivo validates every resolved
address and pins validated addresses when opening the TLS connection. It can
try another validated address during TCP connection setup, but does not resend
an HTTP request after transmission starts. Local, private, reserved and
Tailscale addresses are refused. IPv6 destinations must be global unicast
addresses within `2000::/3`. TLS hostname verification remains enabled.
The signing secret must use the Standard Webhooks `whsec_` prefix and canonical base64 encoding of
24 through 64 bytes. Qivo encrypts stored signing secrets using AES-256-GCM and
a key derived from the deployment's `BETTER_AUTH_SECRET`, bound to the
subscription ID. Changing that deployment secret requires recreating webhook
subscriptions. Subscription listings and organization exports reveal no secrets.

Before activation, the callback receives a signed verification request:

```json
{ "type": "verification", "challenge": "<random challenge>" }
```

It must return a `2xx` JSON response containing the same `challenge`.
Verification failure returns MCP error `-32015` with a categorized reason;
invalid input returns `-32602`. Reasons are `connection_refused`, `timeout`,
`tls_error`, `http_4xx`, `http_5xx` and `challenge_failed`. A `2xx` with invalid
JSON or a missing or mismatched challenge is `challenge_failed`. Verification
responses must finish within the callback deadline and stay within 64 KiB.
Qivo does not store an active subscription if verification fails. Every refresh verifies the callback again. Subscription
identity combines the authenticated credential record, event name, canonical
filters and normalized callback URL, so repeated subscriptions refresh one row.

Other event-method errors use the draft extension codes:

| Code | Meaning |
| --- | --- |
| `-32011` | Unknown event or missing/inaccessible filtered task or project |
| `-32012` | The credential or requested operation is no longer authorized |
| `-32013` | Subscription quota reached |
| `-32014` | Unsupported delivery mode or replay cursor |
| `-32603` | Server configuration or unexpected internal error |

Personal tokens and agent keys own separate subscriptions, even for the same
account. OAuth subscriptions belong to the approved connection grant. Access
tokens issued for that grant share its subscriptions; token expiry, rotation or
revocation of an individual access token does not cancel them. Disconnect the
connected app or unsubscribe to stop its subscriptions. An OAuth connection
created after disconnecting is a new owner and cannot recover the old grant's
subscriptions.

Refreshing an unexpired subscription preserves pending deliveries and retries.
Registering after deletion or expiry starts a new registration, so queued events
from the previous registration cannot be delivered through its replacement.

The response includes `id`, `refreshBefore`, `cursor: null` and `truncated: false`.
On MCP, omitting `ttlMs` requests seven days. `ttlMs` is a whole number of
milliseconds from 60,000 (one minute) to 604,800,000 (seven days). Any other
number is refused with `-32602` and `ttlMs must be a whole number of
milliseconds from 60,000 (1 minute) to 604,800,000 (7 days), or null for no
expiry.`, and so are params that hold a number too large for a double, such
as `1e309` (`-32602`, `Invalid params: a number is too large to represent`).
Until October 2026 Qivo moved a value outside the range to its nearer end.
Send `ttlMs: null` for no expiry. Qivo returns `refreshBefore: null` for
these subscriptions, which need no renewal. REST defaults to no expiry when
`ttlMs` is omitted, as webhook APIs usually do. Existing subscriptions keep
their stored expiry until registered again.
Each registration applies these rules, so an MCP renewal that omits `ttlMs` sets
a new seven-day expiry even if the subscription previously had no expiry.
Renew finite subscriptions before `refreshBefore`. There is no replay; non-null
cursors are refused. Events occurring without an active subscription cannot be
recovered through this interface. Limits are 20 unexpired subscriptions per
credential or OAuth grant and 100 per organization, including disabled
subscriptions retained for inspection. A subscription past either is
refused with `-32013`, `data: {"limit": "subscriptions"}` and `an organization
can have at most 100 unexpired webhook subscriptions, and one agent key, token
or OAuth connection at most 20. Delete an unused subscription first.` REST
answers it as HTTP `409`.
Delete unwanted subscriptions to release that capacity. Registration automatically
removes expired registrations and reclaims capacity held by subscriptions whose
credential was revoked, expired, deleted or invalidated by a sign-in
change, whose account was removed, or whose connected app no
longer exists in Qivo. Register again with the replacement credential. Temporary
deactivation and lost project access do not remove subscriptions. A personal
token's subscriptions stop delivering when the token expires, and the next
registration in the organization removes them.

Each delivery contains one event:

```json
{
  "eventId": "<event UUID>",
  "name": "task.updated",
  "timestamp": "2026-10-04T12:00:00.000Z",
  "data": {
    "task_id": "<task UUID>",
    "task_ref": "QN-482",
    "project_id": "<project UUID>",
    "actor_id": "<profile UUID>",
    "changed_fields": ["status"]
  },
  "cursor": null
}
```

`actor_id` is null for maintenance and profile-removal cleanup. Payloads carry
identifiers and changed field names, not task titles, descriptions or comment
bodies. Use the existing read tools to retrieve current content. Creation,
deletion, restore and comment events use an empty `changed_fields` list. A
deleted task cannot be fetched while it is in Deleted items. After
`task.restored` it can, with the same uuid and key. `changed_fields` contains stored task-column names,
including server-maintained fields such as `remaining_set_at`. These names do
not form an API write payload. Names can include `created_by`, `done_at`,
`review_at`, `start_week`, `end_week` and `parent_id`. For example, the event
reports `archived_at`, while a machine API write uses `archived`. A move to
another sub-project lists `done_at` and `review_at` next to `project_id` for
a task whose Done time or review hand-off the move restarts. Changes only
to `updated_at` are excluded.

An integration receives matching events from its own writes. Receivers that
write back to Qivo must prevent feedback loops through idempotent changes or
processed-work tracking. They can use `actor_id` to ignore their own actor when
that fits the integration. Deduplicating by `eventId` alone does not prevent a
loop that creates a new event on each write.

Verify deliveries with Standard Webhooks using `webhook-id`,
`webhook-timestamp` and `webhook-signature`. `webhook-id` equals `eventId` for
application events. `X-MCP-Subscription-Id` identifies the subscription. Signatures
cover the event ID, signing timestamp and exact body bytes. Secret refreshes
allow signatures from both the old and new key for five minutes. Refreshing again
with the same key preserves that old key and the original grace deadline,
including the first refresh of a subscription stored before keyed secret hashes
were introduced.

Task writes commit with durable event records containing the subscriptions that
matched at the time of the change. Background workers expand these records into
deliveries in bounded batches, then send callbacks with durable leases. A new
subscription or newly granted project access cannot collect earlier events. Qivo
checks credential validity, account activity and project visibility when recording
the match, before creating a delivery and before attempting it. Move events retain
the previous project so both project permissions can be rechecked. Recurring
recovery resumes unfinished event expansion and delivery after worker or scheduler
failures, including work that never reached its first attempt. Shared background
reservations combine wake requests into one expansion worker and one dispatcher.
Each worker atomically hands its reservation to the next generation or releases
it; stale generations do no work. Task transactions do not read these shared
reservations. Dispatch permits at most five queued or running callback workers
per organization and one per subscription. Scheduled callback job IDs prevent
a queued or running callback worker from being duplicated
merely because a dispatch interval elapsed. Dispatch continues immediately for
due work or one coalesced wake received while its reservation is active. That
fresh run prevents work arriving after the current transaction's snapshot from
being missed. Completion and terminal refusal wake waiting work; retry timers
and recurring recovery handle future deadlines without multiplying dispatch
chains. Routine acknowledgments and failures update separate health records. They do not rewrite the subscription documents
read during task changes and outbox expansion; disabling delivery updates the
subscription because it changes eligibility. Disconnecting OAuth, revoking/deleting
a key, removing project access, unsubscribing or expiration stops subsequent
attempts. A request already in flight may still arrive. Pending events for a
task moved into an unreadable project are dropped.

A `2xx` acknowledges receipt, not completion of agent work. Event delivery
accepts the HTTP status without waiting for a response body. Transient failures
receive up to eight total attempts, including the first. The seven retry delays
are 10, 20, 40, 80, 160, 320 and 640 seconds, totaling 21 minutes 10 seconds.
Request duration and queue delays add to that elapsed time. The retry budget is
separate from the seven-day subscription health rule below. Retries preserve
`eventId` and body bytes but use a fresh signing timestamp. `408`, `425` and
`429` retry; other `3xx`/`4xx` responses stop that delivery. `410 Gone` stops only the event and leaves the subscription and
its failure streak unchanged. Deliveries can be duplicated or out of order;
receivers must deduplicate by `eventId`. Completed delivery state
is retained for seven days. The 15-minute retention job removes expired
subscriptions and old completed state in bounded pages, scheduling continuations
when more rows remain. There is no delivery-history API or manual replay in
this version.

The delivery registration binding and dispatch timestamp are optional schema
fields so existing deployments can upgrade without a reset. Recovery marks old
queued deliveries without a registration binding as failed, since their
subscription ID may have been reused. Legacy move events without a stored
source-project binding also fail closed. Existing subscriptions survive and
new events deliver normally. These retired events are not replayed. Existing
health fields remain readable until the first health update creates a separate
health record. That record owns cleared fields too, so an old failure streak
cannot reappear after recovery. Removing a registration also removes its health.

A failed attempt other than `410` starts a failure streak. A `2xx` acknowledgment
clears it. If another attempt fails at least seven days after the streak began,
without an intervening acknowledgment, Qivo disables the subscription and stops new
queues and further attempts. One failed event that exhausts its retries does
not disable the subscription by itself. Quiet subscriptions remain active;
Qivo sends no periodic health probes. A finite subscription can expire before
another failure reaches this health window; renew it before expiry to keep it
active. The default seven-day MCP lifetime does not extend automatically.
A receiver acknowledging events while ignoring their contents cannot be detected through this mechanism.

Disabled subscriptions remain visible through REST `GET /v1/webhooks`, with
`status: "disabled"`, `disabled_reason: "delivery_failures"`, `disabled_at`,
`failed_since`, `last_failure_at`, `last_success_at` and `last_status`.
Timestamps and unknown HTTP statuses use null when absent. Status zero records
an attempt without an HTTP response, including a connection or local delivery
error. Renewing an active subscription verifies the callback without clearing
its failure streak or any health history. Replies already in flight still
contribute to that active subscription's health.

Repeating `events/subscribe` or REST POST for a disabled subscription verifies the
callback, re-enables delivery and clears `failed_since` and the disabled fields.
It preserves `last_success_at`, `last_failure_at` and `last_status` as history.
Failed verification leaves it disabled. Replies from attempts started before
this recovery cannot change the recovered subscription's health. Those requests
can still acknowledge their event or retry a transient failure using the refreshed
registration. Previously failed events are not replayed.

Use the same personal token, agent key or a current OAuth access token from the
owning grant with REST `GET /v1/webhooks` to inspect health. MCP `events/list`
lists event definitions, not subscriptions. Organization administrators can use
REST `GET /v1/webhooks/organization` and `DELETE /v1/webhooks/organization/{id}`
to inspect and reclaim shared quota with a personal token or an OAuth
connection approved as **Me**. A personal agent cannot use these routes.
That list shows `status: "unauthorized"` for a subscription whose owner can no
longer authorize it, which holds no quota and goes at the next registration.
It shows `status: "suspended"` for an active subscription whose owner Qivo
refuses for now, such as an inactive user. That subscription receives nothing
but keeps its quota until its owner is allowed again.
Deleting another owner's subscription needs a credential that can make
changes: a personal token with change access, or an OAuth connection with
`qivo:write`. A read-only personal token gets HTTP 403 with
`this credential can only read` there, and a read-only OAuth connection gets
HTTP 403 with `OAuth connection does not have the required scope`. Managing
your own subscriptions, and
listing the organization's, works with a read-only credential too, so OAuth
needs only `qivo:read` for them.

For `events/unsubscribe`, send the original event name, arguments and
`delivery: { "url": "<original callback URL>" }`. The optional `mode` field may
be `"webhook"`. The secret is unnecessary. Unsubscribe is idempotent and returns
an empty result.
Webhook subscriptions persist in the database; the MCP handler remains
stateless and does not add sessions, GET streams or `subscriptions/listen`.

## Tools

Task refs are **permanent**: `QN-482` (any case), bare `482`, or the task
uuid — task numbers are org-scoped (one counter per organization, migration
0050), assigned at creation, and survive moves between sub-projects and
project renames. Project refs are a per-org project number, a key like `ENC`
(the app has no screen that changes a key, but prefer numbers/uuids in
anything stored), or a uuid.
The website, MCP and REST share the same noun: **task** for one work item
and **tasks** for collections. MCP uses `list_tasks` for the collection and
`get_task`, `create_task`, `update_task`, and `delete_task` for individual
operations, `list_task_related` for more of a task's subtasks, links,
followers and files, `set_task_link` for links between tasks, `list_labels` and
`set_label` for the organization's labels, `start_attachment_upload`,
`confirm_attachment_upload`, `attach_text_file` and `delete_attachment` for
a task's files, `list_task_activity` for its history, `get_workload` for
planned hours per person, `update_comment` and `delete_comment` for comments,
`list_inbox` and `update_inbox` for your inbox, `set_following` to follow a
task, `get_project`, `list_project_related`, `create_project`,
`update_project`, `set_project_access`, `set_milestone` and
`delete_milestone` for projects,
and `list_team_members`, `set_team` and `set_team_member` for teams. This
pre-launch rename replaces the former tool names; clients with a cached tool
catalogue must refresh discovery or reconnect.

A refused tool call answers its refusal sentence as the tool's error result
(`isError: true`). A call whose change keeps conflicting with changes other
calls make to the same data at that moment, such as many comments posted at
once to one task, or many tasks created at once in one organization, answers
`the request conflicted with other changes made at the same time and changed
nothing; send it again` there. Qivo first retries
the change itself, twice at most, and answers this only when none of it was
saved, so wait a second and make the same call again. A change that keeps
running out of time, which a busy server and such conflicts can cause, is
retried the same way and answers `the request took too long and changed
nothing; send it again, or change less at once if it keeps happening`,
which you handle the same way. A change too large to finish in time runs
out every time, so if the time out repeats, split the change into smaller
calls. A conflict or time out before the tool runs, while Qivo counts or
authenticates the request, is an HTTP `503` with `Retry-After: 1` and the
matching sentence as `error`, and the request is safe to send again in the
same way. A call that sent `expected` and is refused because someone
changed one of those fields since answers a sentence that ends `so nothing
was saved; read <record> again and resend your change`, or for a delete `so
nothing was deleted; read <record> again before you delete it` (see [Refusing a
change when a field changed since you read
it](#refusing-a-change-when-a-field-changed-since-you-read-it)). Unlike the
conflict above, never make that call again unchanged, because Qivo refuses
it again. Read the record, decide whether your change still applies, and
send it with the values you read now. A failure that is not a refusal, such as a server limit, answers `internal error` there instead, and outside a tool call
it is an HTTP `500` with the same error. Qivo keeps its details in its own
logs. `internal error` does not say whether a change was saved, so read the
task or list before you make a changing call again.

Qivo checks the arguments against the tool's schema before the tool runs.
An argument the schema does not know is refused, and the call changes
nothing. For example, `set_project_access` with a misspelled `on_held_task`
answers `Input validation error: Invalid arguments for tool
set_project_access: Unrecognized key: "on_held_task"`, and several unknown
arguments read `Unrecognized keys: "a", "b"`. The list names at most 10
arguments and then counts the rest, such as `and 5 more`. A name longer than
100 characters is cut and ends with `…`. `arguments` must be a JSON
object, or absent or `null` for none. Any other value is refused, for
example `Invalid input: expected object, received string`. Only `get_me`,
the one tool that takes no arguments, ignores what it is sent. `list_users`,
`list_labels` and `list_teams` took no arguments before November 2026. A
call to one of them that sends none of its own arguments, such as a
placeholder alone, is read as a call of the older catalogue, which drops
the unknown arguments and answers the first page. A call that sends one of
its own arguments refuses an unknown one beside it, and `next_cursor` is
refused even alone, so a loop that passes the answer's `next_cursor` back
under that name, instead of as `cursor`, is told so. The schema check covers
each argument's type, its allowed values and the pattern of a uuid or a date.
A text's length, a number's range and a list's size are the server's checks,
which answer the limit's sentence from [Limits](#limits) as REST does, such
as `a task title must be at most 255 characters. Shorten it.`

| Tool | What it does |
|---|---|
| `get_me` | Who the credential acts as, as `user`, with `organization`, `billing`, `credential` and, when present, `personal_agents`. See [Who am I](#who-am-i). Call it when you need your user id, one of these settings or whether the credential can make changes. Your own tasks need no call first |
| `set_my_picture` | [Change your own picture](#personal-agent-picture) as a personal agent with write access. Send `expected_version` from `get_me` and a robot number, a reset or an image. Returns `{picture}` |
| `list_teams` | One page of the teams in your organization, as `{next_cursor, teams}`, each `{id, name, member_count}`, in name order, with `search`, `limit` (50 by default, at most 200) and `cursor` (see [Lists of users, labels and teams](#lists-of-users-labels-and-teams)). `member_count` is `null` for a moment while Qivo counts the team, never `0` for a count it does not have. Teams group users for project sharing and administration. A team's project grants are in `get_project`, and `list_project_users` shows who has access through them. Neither project type has an owning team (renamed from `list_workspaces` by migration 0078). See [Teams](#teams) |
| `list_team_members` | One page of the members of `team_id`, as `{next_cursor, team, members}`, each member `{id, name, leader}`, in name order, with `search`, `limit` (50 by default, at most 200) and `cursor`. `team` is the team as `list_teams` lists it, its `member_count` the whole team's whatever the search. See [Teams](#teams) |
| `list_projects` | One page of the projects (meta + sub) you can see, `{next_cursor, projects}`, in tree order, each with its durable `num`; both types have a lead and a nullable legacy `team_id` that is `null` for new rows, while team sharing remains explicit access; ACTIVE ones by default; `archived: true` lists the ones that have been put away instead (0106). `search` finds projects by their own name or key; follow `next_cursor` until it is `null`. Each row has `archived` and your `access` (`read`, `write`) on that project, as REST's rows do. See [Projects, access and milestones](#projects-access-and-milestones) |
| `list_tasks` | Filter by `project` (number/key/uuid; metas include their subs), `status` (one status or a list of them), `priority`, `assignee_id`, `owner_id`, `search` (all word fragments across the fields the app's task filter searches: task ID, title, description, status name except on a task with subtasks, priority name, assignee name and label names; case-insensitive and in any order; `*` stays literal), `limit` (25 by default, at most 200) and `cursor`; every result includes reporter, assignee, reviewer and owner. A row leaves out the task's `description` unless the call passes `include_description: true`; `get_task` answers one task's full text. `assignee_id` matches the [visible assignee](#personal-agent-delegation), also while a reviewer owns the task; `owner_id` matches whose work it is, the reviewer while the task is in review with one and the assignee otherwise. Both take a user id, or `me` for the user you act as. Every result also has `progress` (for a group, the done and total tasks without subtasks under it), `delay` (the app's projected delay when the task's project tracks it, `unavailable` when Qivo did not read the owner's other work) and `last_comment_at`. Answers `{next_cursor, tasks}`; pass `next_cursor` back as `cursor` until it is `null`, even after a short or empty page. `offset` is refused unless `0`. Active tasks only by default, oldest first by creation. `archived: true` lists archived tasks instead (0070), one `project` at a time with all its sub-projects you can read (see [Task results](#task-results)). Tasks in an ARCHIVED PROJECT are left out of active lists unless `project` names that project (0106). That is a different axis, and the one without a flag |
| `get_project` | One `project` (number/key/uuid) you read or manage, as the `list_projects` row plus `lead_id`, `lead_name`, `review_hours` (its own, `null` when it uses its parent's or the default), `effective_review_hours`, `track_delay`, `completion` (how much of the project is Done: its active tasks without subtasks and how many of them are Done, `status: "counting"` for a moment after any project is archived or restored, or `status: "unavailable"` in a project with very many sub-projects or one you manage without reading), the first 50 of the top-level project's `milestones` (`null` for a project you manage without reading) and of its own `grants`, each list with its cursor (`milestones_next_cursor`, `user_grants_next_cursor`, `team_grants_next_cursor`) that `list_project_related` continues. See [Projects, access and milestones](#projects-access-and-milestones) |
| `list_project_related` | One page of one of a `project`'s lists, which `list` names: `milestones`, `user_grants` or `team_grants`, as `{next_cursor, <list>}`, with `limit` (50 by default, at most 200) and `cursor`, such as `get_project`'s `user_grants_next_cursor`. Milestones are the top-level project's by date; grants are the project's own by name, each with its `level`. See [Projects, access and milestones](#projects-access-and-milestones) |
| `create_project` | Personal agents cannot create projects. Create a top-level project from `name` (at most 80 characters), or with `parent` (number/key/uuid) a sub-project; optional `lead_id` (you by default) and `description`. Answers like `get_project` |
| `update_project` | Change a project you manage, as its lead or an organization admin: `name` (at most 80 characters), `description`, `review_hours`, `track_delay`, `archived: true/false` to archive or restore it, and `lead_id` to hand over the lead (people only). An archive or restore and a rename in one call share one budget of 2,000 sub-projects and access entries (see [Limits](#limits)) and of the data one change can read; a project tree past that data is refused with `this project, or the top-level project above it, has sub-projects that hold more data than one change can read, so it cannot be archived or restored at once. Shorten the longest project names or descriptions there, or delete some of those sub-projects first.` and nothing changes. When a call that archives or restores and renames is refused on that budget, make the archive or restore and the rename two calls, which each get the whole budget. A top-level project that more people have among their favorites than one change can update is refused with `more people have this project among their favorites than one change can update, so it cannot be archived, restored or renamed at once. Contact support@qivo.io so we can help.` and nothing changes; one call that archives or restores and renames it updates each favorite once, so two calls would meet the same refusal. Answers like `get_project`. It takes no `archive_reason`, which only tasks take. `expected` holds what you last read of the fields it changes, `lead_id` as `get_project` shows it. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `set_project_access` | Give one `user_id` or `team_id` `level` `user` or `viewer` on a `project`, or with `level: null` remove it, settling the open tasks it hides by `on_held_tasks`. People only, as the project's lead or an organization admin; an agent's credential is refused whatever its role or grants. With a level, `expected` holds the `level` you last read in `get_project`'s `grants` or `list_project_related`, `null` only when neither lists one with `list_project_related` followed until `next_cursor` is `null`; with `level: null` it is refused. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `set_milestone` | Add a milestone (`name` of at most 80 characters, `date`) to a `project`'s top-level project, or with `milestone` rename or move one; then `expected` holds the `name` and `date` you last read of the fields it changes. A top-level project holds at most one milestone a week. See [Projects, access and milestones](#projects-access-and-milestones) and [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `delete_milestone` | Delete a `milestone` of a `project`. `expected` holds the `name` and `date` you last read, either or both. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `set_team` | Without `team_id`, create a team called `name` (at most 80 characters, organization admins only); with `team_id`, rename it (an organization admin or a leader of the team), and then `expected` holds the `name` you last read. Answers the team as `list_teams` lists it, `{id, name, member_count}`, with `created`. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `set_team_member` | Add (`member: true`) or remove (`member: false`) one `user_id` in a team, and with `member: true` make or unmake them a leader (`leader`). People only, as an organization admin or a leader of the team. A removal settles the user's open tasks by `on_held_tasks` |
| `list_users` | One page of people and organization agents, for general roster discovery, as `{next_cursor, users}` in name order, with `search`, `limit` (50 by default, at most 200) and `cursor` (see [Lists of users, labels and teams](#lists-of-users-labels-and-teams)). The row is `id`, `name`, `org_role`, `kind`, `active`, `plannable_hours` and an optional [`invitation_revision`](#checking-the-invitation-recipient), with no email address and no profile picture. Presence here does **not** prove access to a destination project; use `list_project_users` to check eligibility and `get_me` for [delegation](#personal-agent-delegation). `plannable_hours` is the **whole** hours a week that user has for **planned project work** (the work week minus meetings and other overhead). It is what the planner divides by, so plan someone at most that many hours in a week, shared across every project they work on (0092). For an organization agent it is `null`, meaning no weekly limit. A user missing from the pages you have read is not gone until `next_cursor` is `null` |
| `list_project_users` | One page of people and organization agents with access to `project` (number/key/uuid), and therefore valid non-null `reporter_id` values, as `{next_cursor, users}` in name order, with `limit` (50 by default, at most 200) and `cursor`; a user missing from the pages you have read is not ineligible until `next_cursor` is `null`. On a parent project these are the people with access to the parent itself (its lead and the people its individual or team grants reach, an organization admin only through these); someone who reaches the parent only through one of its sub-projects is listed under that sub-project. It returns the `list_users` shape plus `assignable`: only active users with effective User or Lead access to the project have `assignable: true` and are valid new `assignee_id` or `reviewer_id` selections. An eligible person can also [delegate either role](#personal-agent-delegation). Inactive users and users with only Viewer access remain valid reporters when they can see the project, because reporter is attribution rather than work or permission |
| `get_task` | One task with full description and reporter, assignee and reviewer, `progress` for a group, `delay` and `last_comment_at`, plus its `labels`, whether you follow it (`following`), the first 50 of each of its `subtasks`, `links`, `followers` and `attachments` (with download links), each with its cursor before it (`subtasks_next_cursor` and so on, `null` when the list ends there, and `has_more_subtasks` when the subtasks go on), and, for a group, `group_remaining_hours` (see [Task results](#task-results)); `ref` is `QN-482`, `482`, or a uuid. It resolves archived tasks too (`archived_at` is non-null on them) |
| `list_task_related` | One page of one of a task's lists, `list` being `subtasks`, `links`, `followers` or `attachments`, as `{next_cursor, <list>}` with the rows of `get_task`'s same list, in its order, `limit` of them (50 by default, at most 200). Pass `get_task`'s `<list>_next_cursor`, or the page's `next_cursor`, as `cursor` with the same `ref` and `list` until it is `null`. An archived group's subtask page can hold fewer rows than `limit`, or none, while `next_cursor` is set. `offset` is refused unless `0`. Download links are minted for the page's files alone. See [Task results](#task-results) |
| `list_comments` | The task's newest comments, oldest first, with author and edit attribution. `limit` (50 by default, at most 50) caps how many, and `before`, a comment's `id`, reads the comments posted before it. See [Comments, inbox and following](#comments-inbox-and-following) |
| `add_comment` | Comment on a task **as yourself** (the credential's user is the pinned author); markdown body of at most 20,000 characters, in which a mention is written as `@[Name](user:<user id>)`, while a plain @name, or a mention inside a code span or a fenced block, is only text; returns the comment `id`, task reference as `task`, and `created_at`; leaves no activity row, because the comment is its own feed entry. A task holds at most 1,000 comments, and you post at most 60 on one task in any 60 seconds (see [Comments, inbox and following](#comments-inbox-and-following)) |
| `create_task` | New task in a sub-project you can write to; `project` names it directly, or names a meta with `sub_project` naming one of ITS subs. Another project's sub-project is a hard error; move a task later with `update_task`. `parent` (a task ref) makes it a subtask; you need User or Lead access to the parent's project, because the parent becomes a group and loses its own `remaining_hours`, and the parent must be in the same sub-project. `start_week` and `end_week` plan it (week starts, both or neither), and `paused` holds it. Optional `reporter_id` is a user returned by `list_project_users`. It defaults to the credential's user or, for a personal agent, its human owner. `null` is refused, and the reporter cannot be changed after creation. Optional `reviewer_id` follows the `assignee_id` rule, including [delegation](#personal-agent-delegation). Created straight into `review`, the task gets its project's review time as `remaining_hours` unless the call sends hours. `title` holds at most 255 characters and `description` 20,000 (see [Limits](#limits)). Returns `id` and `key` |
| `update_task` | Patch title/description/status/priority/assignee/reviewer/due date/plan weeks/remaining hours/paused (`paused: true` holds work; only a To Do, In Progress or In Review task without subtasks can be paused, and a move to Done or Backlog resumes it), plus `archived: true/false` to archive/restore (archiving carries the subtasks along; restoring surfaces the parent chain, and a subtask whose parent already has 100 active subtasks comes back without it) and `archive_reason`, posted as your comment when the call archives the task, which the comment limits can refuse, archiving nothing. It also moves the task (`project`, `sub_project`; its subtasks move along, and a subtask must leave its parent in the same call or get one in the destination), sets or clears its parent (`parent`, `null` detaches) and adds or removes labels (`add_labels`, `remove_labels`, label ids or names). See [Moving, parents and labels](#moving-parents-and-labels). The reporter is immutable: any `reporter_id` argument, including `null` or the current reporter, is refused before any other field is changed. `title` holds at most 255 characters, `description` 20,000 and `archive_reason` 500 (see [Limits](#limits)). The result's `updated` lists the fields you sent (`parent_id` for `parent`, `project_id` for a move, `labels` for label changes, and `archived_at` for a toggle), never a value the server set on its own, such as the review time. `expected` holds what you last read of the fields the call changes, keyed as `get_task` reads them, with `parent_id` for `parent` and `project_id` for a move. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `delete_task` | Move a task to Deleted items with its comments, attachments, links, labels and follows. Its subtasks become top-level tasks, the active ones at once and the archived ones a moment later. Followers of the active subtasks can receive Inbox messages about the change moments later. The deleted task's Inbox messages are permanently removed. A person can restore it in the app for 30 days, and no tool restores. A restore does not bring the subtasks back under it. Answers `{deleted: true, key}` |
| `set_task_link` | Add (`linked: true`) or remove (`linked: false`) the link between `ref` and `other`, with `kind` `blocks`, `blocked_by` or `relates` as seen from `ref`. Two tasks share at most one link. It needs read access to both tasks and User or Lead access to the project of either, the app's rule. Adding the link that exists, or removing one that does not, changes nothing; `changed` in the result says whether the call did. A different link between the same tasks is refused with `these tasks are already linked`. A task is an end of at most 100 links, and a new link to a full task is refused naming it, such as `QN-9 already has 100 links, the most a task can have. Remove one of its links first.`. `get_task` lists the first links, and `list_task_related` the rest |
| `list_labels` | One page of the organization's labels as `{next_cursor, labels}`, each `id`, `name` and `color`, by name in any case, with `search`, `limit` (50 by default, at most 200) and `cursor` (see [Lists of users, labels and teams](#lists-of-users-labels-and-teams)) |
| `set_label` | Without `label`, create a label from `name` (at most 40 characters) and `color` (`#` and six hex digits); this needs an organization admin, or a user (person or agent) with the Standard user role and User or Lead access to a top-level project. When the caller's own project access, teams and led projects are too many to read in one request, the create is refused with `you belong to too many projects and teams for Qivo to check in one request whether you may create labels; an organization admin can create this label` and creates nothing. With `label` (an id or name), rename or recolor that label; only organization admins may, as on the app's Labels settings page, and `expected` holds the `name` and `color` you last read of the fields it changes. Returns the label with `created`. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `delete_attachment` | Delete a file attached to the task `ref`; `attachment` is an id from the `attachments` of `get_task` or `list_task_related`. It needs User or Lead access to the task's project, as in the app, and leaves description images (`inline: true`) to the app. See [Attachments](#attachments) |
| `start_attachment_upload` | Start attaching a file to the task `ref`, given its `name` (1 to 255 characters), its exact `size` in bytes and an optional `content_type`. Answers `ticket`, an `upload_url` that stores one file and `expires_at`, an hour on. Send exactly `size` bytes to `upload_url`, then call `confirm_attachment_upload`. It needs User or Lead access to the task's project. See [Attachments](#attachments) |
| `confirm_attachment_upload` | Attach the file sent to `upload_url`, given the task `ref`, the `ticket` and the `storageId` the upload answered as `storage_id`. Only the user that started the upload can confirm it, for the same task, and the file attaches once. A confirm sent again with the same `ticket` and `storage_id` answers the same attachment, and any other ticket is refused. Answers the attachment as `get_task` lists it |
| `attach_text_file` | Attach text you write yourself, such as notes, a CSV table or a log, to the task `ref` as a file called `name`, with an optional `content_type` (`text/plain; charset=utf-8` by default). Qivo stores `text` as UTF-8, at most 256 KiB and within the organization's per-file limit. It needs User or Lead access to the task's project and answers the attachment as `get_task` lists it |
| `list_task_activity` | The task's newest history, at most 500 rows, oldest first, as the task window's Activity shows it: `id`, `created_at`, `actor_id`, `actor_name`, `verb` and `detail`. `before` (a row's `id`) reads the rows before it. See [Task activity](#task-activity) |
| `get_workload` | Each person's planned hours per week from the week holding `from_week` (default this week) for `weeks` weeks (1 to 52, default 8), optionally limited to one `project`, one page of people in name order (`limit` 1 to 200, 50 by default), paged with `cursor` until `next_cursor` is `null`, or one `person` alone, a user id or `me` for yourself. See [Workload](#workload) |
| `update_comment` | Replace a comment's `body` (at most 20,000 characters); `comment` is its `id` from `list_comments`. A mention is written as in `add_comment`. The comment's author may, and so may a lead of the task's project. `expected` holds the `body` you last read. See [Comments, inbox and following](#comments-inbox-and-following) and [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |
| `delete_comment` | Delete a comment, by the same rule as `update_comment`. `expected` holds the `body` you last read, because a deleted comment cannot be restored |
| `list_inbox` | One page of your inbox as `{next_cursor, items}`, one item per active task you can read, latest activity first, with `unread_only`, `include_snoozed`, `limit` (50 by default, at most 200), `cursor` and `offset` (refused unless 0) |
| `update_inbox` | `read`, `unread`, `remove` or `snooze` your items about `tasks`, or with `all: true` mark every item read or remove every read item. `snooze` takes `until` |
| `set_following` | Follow a task (`following: true`) or stop following it. It changes only your own following; in the app's Followers list, the lead of the task's project, or an organization admin who can see the task, adds or removes other followers |
| `update_user` | Set a user's `plannable_hours`. Allowed for an **organization admin**, or a **leader of a team that person belongs to**. Nobody else may, your own account included. An agent is never an organization admin (0100/0102) and never leads a team (only people do), so a leaked agent key cannot rewrite the organization's capacity plan. The database decides (0094), so a refusal here is the same refusal the app gives; the value is a **whole number of hours**, 1 to 168, and the schema turns a fraction away (0095). It applies to **people only**. A personal agent is not a valid target. An organization agent is refused with "an agent has no plannable week, because its capacity is unbounded". Qivo checks a team leader against at most 256 of the person's teams in one request, so a leader setting the hours of a person in more teams is refused with "Qivo could not finish checking this person's teams in one request. Ask an organization admin to change these hours." `expected` holds the `plannable_hours` you last read. See [Refusing a change when a field changed since you read it](#refusing-a-change-when-a-field-changed-since-you-read-it) |

### Tool annotations

Every tool in `tools/list` carries `annotations`, after `inputSchema`, with
the tool's `title` and all four hints of the MCP schema. A client reads the
hints to decide, for example, which calls it runs without asking the person.
They change nothing about what a credential may do.

- `title` is the same text as the tool's top-level `title`. The MCP schema
  has a place for a tool's title in both. A client of revision 2025-03-26
  finds it only in `annotations`, because that revision's tools have no
  top-level `title`. Later revisions tell a client to show the top-level
  `title` first and `annotations.title` when it is missing, and some
  directories of MCP servers look for the title in the annotations. Both
  hold the same text, so a client may read either.
- `readOnlyHint` is `true` for the 16 tools that only read: `get_me`,
  `list_teams`, `list_team_members`, `list_projects`, `get_project`,
  `list_project_related`, `list_users`, `list_project_users`, `list_tasks`,
  `get_task`, `list_task_related`, `list_comments`, `list_labels`,
  `list_task_activity`, `get_workload` and `list_inbox`. It is `false` for
  every other tool. It follows the tool's read or write access, the same
  flag that decides whether an OAuth connection needs `qivo:write` for the
  tool.
- `destructiveHint` is `false` for the read tools and for the tools marked as
  additive, which add a comment, an upload ticket, a file or a project and
  change or remove no task, project, comment or file that exists:
  `add_comment`, `start_attachment_upload`, `confirm_attachment_upload`,
  `attach_text_file` and `create_project`. A comment's notices can wake a
  snoozed inbox item, as the notices of every change can, and a confirm
  refused because the file is over the organization's limit erases the
  uploaded bytes, which no attachment holds yet. Every other tool is marked
  `true`, because it can change or remove what is stored, in at least one of
  its modes. `create_task` with `parent` clears the parent's own remaining
  hours, because the parent becomes a group, `set_following` with
  `following: false` removes your follow, and `set_task_link` with
  `linked: false` removes a link.
- `idempotentHint` is `true` for the read tools and for every tool whose
  second identical call leaves the stored data as the first left it. It is
  `false` for `create_task`, `add_comment`, `start_attachment_upload`,
  `attach_text_file`, `create_project` and `set_team`, which can add a new
  record on each call, for `update_task`, which stamps the task's change time
  on every call, also on one that changes no field, and for `update_inbox`,
  whose `all: true` changes one more batch on each call.
- `openWorldHint` is `false` on every tool, because each acts on Qivo's own
  data alone.

### Checking the invitation recipient

An admin can correct an invitation's email address without changing its
user ID. When selecting a person in `list_users` or `list_project_users`,
keep the optional `invitation_revision` string with their ID. Send that
string as `expected_recipient`, or send `null` if the row had no revision.
A new user can already have a revision. Always use the value you read,
even if the address has never changed. Omitting the argument skips this check.

Use it with an explicit `lead_id` on `create_project` or `update_project`,
with a `user_id` on `set_project_access` (including removal), and on
`set_team_member` for membership and leadership changes. Omit it for a
team grant. The check is independent of `expected`, which checks fields
such as the grant level.

For `set_project_access` or `set_team_member`, you can also check who
keeps access or hands over work. When removing access with `on_held_tasks`
set to `"keep_as_viewer"` or a `reassign_to` choice, pass
`expected_recipients` alongside it. Map each affected user's ID to the
`invitation_revision` you reviewed or `null` if absent. Include everyone
losing sight of an open task and the person taking over, if any. You can
include all reviewed team members. Qivo ignores extra entries and stops
the whole removal if a required entry is missing or stale. Omit the map
for `"leave"`. When unassigning tasks, include the current holders only.

If Qivo says `The invitation recipient changed. Select the person again before saving.`,
nothing changed. Ask the user to confirm the intended person before
retrying. Never retry automatically with a new revision.

### Refusing a change when a field changed since you read it

Two callers can read the same task and both change it, and the second call
then overwrites the first without either of them knowing. To prevent that,
`update_task`, `update_comment`, `delete_comment`, `update_project`,
`set_project_access`, `set_milestone`, `delete_milestone`, `set_label`,
`set_team` and `update_user` take an optional `expected` argument, an object with the value you last read of each field the call
changes. Qivo saves the change only when nobody else changed those fields
since. A call without `expected` saves as before. The rule, for each key:

- The key names a field the same call changes, and its value is the field as
  you last read it, `null` for unset.
- Qivo refuses the call when the stored value differs from the value you read
  and also from the value the call would store. Two callers who choose the
  same value both pass, and so does a field someone changed and changed back.
- A field without a key is not checked, so someone else's change to another
  field never refuses yours.
- If any field conflicts, the call saves nothing, its other fields, moves,
  labels and archive toggle included.

| Tool | Keys of `expected` |
|---|---|
| `update_task` | `title`, `description`, `status`, `priority`, `assignee_id`, `reviewer_id`, `start_week`, `end_week`, `due_date`, `remaining_hours`, `paused`, `parent_id`, `project_id` |
| `update_comment`, `delete_comment` | `body` |
| `update_project` | `name`, `description`, `track_delay`, `review_hours`, `lead_id` |
| `set_project_access` with a `level` other than `null` | `level` |
| `set_milestone` with `milestone`, `delete_milestone` | `name`, `date` |
| `set_label` with `label` | `name`, `color` |
| `set_team` with `team_id` | `name` |
| `update_user` | `plannable_hours` |

Each key belongs to the argument of the same name, with two exceptions on
a task. `parent_id` belongs to `parent`, and `project_id` to `project` or
`sub_project`. A delete takes any of its keys.
`archived`, `archive_reason`, `add_labels` and `remove_labels` take no key
and are never checked. A call that creates a record takes no `expected`.
A call that creates a task, comment, project, milestone, label or team
refuses it with the sentence below.

Send each value as a read tool answered it:

- `get_task` gives a task's fields. Send `parent_id` as the parent's uuid,
  or `null` for no parent. A parent you read matches while it stays the
  parent. `expected` no longer takes `has_hidden_parent`, so a call that
  still sends it, alone or beside `parent_id`, is refused with `unknown
  field "expected.has_hidden_parent"; expected takes …`. An active task
  with subtasks reads `remaining_hours: null`, also while it stores hours
  of its own, so send `null`.
- `get_project` gives a project's fields, the first 50 of its milestones'
  `name` and `date` and the first 50 of its user grants and of its team
  grants (`grants`), and `list_project_related` the rest of each. `lead_id`
  is the lead it shows, so a sub-project without a lead of its own compares
  its parent's lead. A grant's `level` is `null` only when neither `grants`
  nor the pages of `list_project_related`, followed until `next_cursor` is
  `null`, list a grant of that user or team.
- `list_labels` gives a label's `color` as clients paint it, so a label
  stored before the `#rrggbb` rule compares as `#8A8F98`.
- `list_comments`, `list_teams` and `list_users` give a comment's `body`, a
  team's `name` and a person's `plannable_hours`. A person or team on a page
  you have not read yet is found by `search` on its name.

A value also follows the rule of its field. `start_week`, `end_week` and
`due_date` are real calendar dates written `YYYY-MM-DD`. `remaining_hours`
is from 0 to 99999.9, `review_hours` from 0 to 999, `plannable_hours` a
whole number from 1 to 168, and a label's `color` is `#` followed by six hex
digits. A task's `title`, a name and a comment's `body` are not blank once
trimmed, and a text has its field's limit from [Limits](#limits), counted
the same way: a `title` at most 255 characters, a team's, project's or
milestone's `name` at most 80, a label's `name` at most 40, and a comment's
`body` and a task's or project's `description` their fields' limits. The
schema of `expected` in the tool list carries the date shape, the hour
ranges, the color pattern, the text lengths and the `uuid` format of the
id keys, and Qivo also checks that a task date exists and that text is not
blank. Every read answers values that follow these rules.

A milestone's `date` is checked for the `YYYY-MM-DD` shape only, because a
milestone saved until 2026-10-16 can hold a day that does not exist, such
as `2026-02-31`, and a stale read of it must compare.

An id key is checked for its shape only. A well-formed uuid that names no
person, task or project is compared like any other value and can answer as
a changed field. Qivo does not check that it exists, because a refusal that
did would tell you which ids exist.

Qivo trims titles and names before comparison. A task's or project's
description treats `""` as `null`. For task and project descriptions and
comments, Qivo ignores leading blank lines and trailing whitespace but
keeps spaces on the first line. Project descriptions are plain text and
Qivo trims them on save, so send the value you read. Qivo rounds
`remaining_hours` and `review_hours` to 0.1. Ids and label colors compare
in any case.

A malformed `expected` is refused before anything is saved or compared,
with the sentences [REST](rest-api.md#refusing-a-change-when-a-field-changed-since-you-read-it)
gives, such as `expected must be an object of the fields as you last read
them` (also for `null`), `expected must name at least one field`, `unknown
field "expected.colour"; expected takes name, color`,
`expected.remaining_hours must be a number from 0 to 99,999.9, or null`,
`expected.due_date must be a calendar date as YYYY-MM-DD or null`,
`expected.title must be a string that is not blank, of at most 255
characters`, `expected.name must be a string that is not blank, of at most
40 characters` (a label's), `expected.assignee_id must be a profile uuid or
null`, `expected.date must be a date as YYYY-MM-DD` and
`expected.parent_id applies only when the request sends parent`. `expected`
on a call that creates is refused with `expected applies only when changing
an existing <record>`: `task` for `create_task`, `comment` for
`add_comment`, `project` for `create_project`, and `label`, `team` and
`milestone` for `set_label`, `set_team` and `set_milestone` without the
record. It is this sentence, not `Unrecognized key`, although the schemas of
`create_task`, `add_comment` and `create_project` have no `expected`.
On `set_project_access` with `level: null` it is refused with `expected
applies only when level is not null`.

A conflict answers one sentence as the tool's error result. It names the
fields by their argument, never their values, and names a person only where
Qivo can prove who wrote the stored value, from the task's history you may
read or, for a comment, its last editor:

```
<Name> changed <fields> of <record> since you read it, so nothing was saved; read <record> again and resend your change
<fields> of <record> changed since you read it, so nothing was saved; read <record> again and resend your change
```

For example, `Aisha Rahman changed status of QN-12 since you read it, so
nothing was saved; read QN-12 again and resend your change`. `it` becomes
`them` for several fields, and `<record>` reads as REST describes. A refused
delete ends `so nothing was deleted; read <record> again before you delete
it` instead of `so nothing was saved; read <record> again and resend your
change`. Never make the same call
again unchanged. Read the record, look at the other change, decide whether yours
still applies, and send it with the new values in `expected`.

### Stays in the app

These actions have no REST route or MCP tool. A person does them in the app
at https://qivo.io/app.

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

### Who am I

`get_me` takes no arguments and returns the following four objects, plus
`personal_agents` when applicable.

```json
{
  "user": {
    "id": "…uuid…", "name": "Priya Patel", "org_role": "user", "kind": "person",
    "active": true, "plannable_hours": 31, "email": "priya@example.com"
  },
  "organization": {
    "id": "…uuid…", "name": "Northstar Labs", "slug": "northstar-labs",
    "date_format": "YYYY-MM-DD", "week_start": 1, "week_one_rule": "first4day",
    "default_plannable_hours": 32, "max_attachment_mb": 20,
    "project_creators": "users", "can_create_projects": true
  },
  "billing": { "read_only": false, "reason": null },
  "credential": {
    "kind": "personal_token", "access": "write",
    "expires_at": null, "name": "Laptop"
  }
}
```

- `user.id` and `user.name` identify who the client acts as. For a
  personal agent, `user.personal_owner_id` and `user.personal_owner_name`
  identify the human owner. Check these fields even with OAuth.
  `credential.kind` is `oauth` for both choices. Only a personal agent
  also gets [`user.picture`](#personal-agent-picture).
- A person with active personal agents and those agents also get a
  top-level `personal_agents` array of `{id, name}` pairs for all of that
  person's active agents. This includes the caller if it is one of them.
  Otherwise the field is absent. Use the IDs for mentions and, as the
  person, for [delegation](#personal-agent-delegation).
- `organization.week_start` is the **Workdays start on** setting, `0`
  (Sunday) through `6` (Saturday), the first day of every planning week.
  `week_one_rule` is **Week 1 of the year** (`first4day`, `jan1` or
  `firstfull`), and `date_format` is how the app displays dates; tools always
  use `YYYY-MM-DD`. `default_plannable_hours` is the capacity a new person
  starts with unless the admin who adds them sets other hours,
  `max_attachment_mb` the upload limit per file in MiB, and `slug` the
  organization's part of app links.
- `project_creators` is the **Who can create new projects?** setting
  (`admins`, `users`, the default, or `selected`). `can_create_projects` says
  whether this user may create a top-level project under it, by the same
  rule as the app's **New project** button. An organization agent with the
  Standard user role counts as a standard user. Viewer agents and personal
  agents always get `false`.
- `billing.read_only` is `true` while billing pauses editing or the organization
  awaits deletion. In either case, `reason` gives the message returned for a
  blocked write. If the organization awaits deletion, `reason` includes the
  scheduled deletion date and time in UTC. When `read_only` is `false`,
  `reason` is `null`.
  An organization admin can still remove access
  ([Request limits and billing](#request-limits-and-billing)). No plan, price
  or usage is included.
- `credential.kind` is `personal_token`, `oauth` or `agent_key`. `access` is
  `write` when the credential may make changes and `read` when it can only
  read, from the same rule that refuses writing tools (see
  **Read-only credentials** above). A change still needs the user's project
  permission and an organization that billing does not pause. `name` is the
  token's or key's name, or the connected app's name for OAuth. `expires_at`
  is the instant a personal token stops working, and `null` for a token
  without an expiry, an OAuth connection or an agent key.

The answer omits credential secrets, their hashes and display prefixes. A read-only
OAuth connection may call `get_me`, because it only reads.

### Personal agent picture

As a personal agent, call `get_me` to read `user.picture`. With a key or
an OAuth connection that allows changes, use `set_my_picture` to change
your own picture. The organization must allow changes. The tool takes
no target ID. It cannot change a human's or an organization agent's picture.

For example, to choose Orbit, replace the placeholder with the exact
`user.picture.version` you read and call `set_my_picture` with these arguments.

```json
{"expected_version":"<current version>","portrait":3}
```

The available robots are 1 Gizmo, 2 Blossom, 3 Orbit, 4 Chomp, 5 Disco,
7 Ollie, 8 Ace, 11 Pixel, 14 Buzz, 15 Snap, 16 Fin, 17 Punk, 18 Fennec,
19 Frost, 20 Baron, 21 Pearl, 22 Harbor, 23 Clay, 24 Sage, 25 Slate,
26 Dune, 27 Iris, 28 Sterling, 29 Ember and 30 Cove.
Numbers 6, 9, 10, 12 and 13 are no longer available. If you saved one of
those numbers, read the current picture again before changing it.

Keep `expected_version` for every choice. Set `portrait` to `null` to
restore the default. To upload, omit `portrait` and send `image_base64` and
`content_type` (`image/png`, `image/jpeg` or `image/webp`). Use standard
base64 with padding when needed, all on one line with no spaces, line
breaks or data URL prefix. Use a still image up to 256 pixels per side
and 256 KiB before encoding. Qivo removes embedded metadata such as
camera location before saving.

The result looks like
`{"picture":{"kind":"portrait","portrait":3,"version":"<new version>"}}`.
This is the same picture that `get_me` returns under `user.picture`.
The other kinds, `default` and `upload`, have `portrait: null`. A version
is opaque. The tool returns no file address or storage ID.

Each change gets a new version, even when restoring a previous choice.
Repeating a request for the current picture succeeds. If the owner or
another connection chose a different picture, the tool reports an error
and keeps that picture. Call `get_me` again and check whether the change
still makes sense before using the latest version.

### Projects, access and milestones

`list_projects` answers one page of projects at a time, the cursor first,
as `{next_cursor, projects}`. A page with a top-level project and one of
its sub-projects:

```json
{
  "next_cursor": "…",
  "projects": [
    { "id": "…uuid…", "key": "SENS", "num": 1, "name": "Luma Sensor", "type": "meta",
      "parent_id": null, "team_id": null, "description": "",
      "archived": false, "archived_at": null,
      "access": { "read": true, "write": false } },
    { "id": "…uuid…", "key": "ENC", "num": 2, "name": "Enclosure", "type": "project",
      "parent_id": "…uuid…", "team_id": null, "description": "",
      "archived": false, "archived_at": null,
      "access": { "read": true, "write": true } }
  ]
}
```

`limit` is the most projects a page holds, 50 by default and 1 to 200. The
order is the tree's: each top-level project by key, followed by its
sub-projects by key, with the ids breaking ties. Keys compare by their
bytes, so digits come before letters and a key before the longer keys it
begins. Pass `next_cursor` back unchanged as `cursor` for the next page,
with the same `archived` and `search`, and stop when it is `null`. A page
can hold fewer than `limit` projects, or none, while `next_cursor` is set,
because each page reads a bounded amount however many projects you reach.
A short or empty page is never the end of the list. Only a `null`
`next_cursor` is. `limit` may change from one page to the next.

The active list holds every active top-level project you can see, also one
you see only because you can read one of its sub-projects, and every active
sub-project you can read. `archived: true` holds every archived top-level
project you can see, each followed by its archived sub-projects you can
read, and the archived sub-projects you can read of an active project, at
that project's place without the project's own row; their `parent_id`
names it.

`search` keeps the projects whose own name holds every whitespace-separated
word of it, in any order, ignoring case and accents, or whose key is the
whole search, ignoring case. A match does not bring its sub-projects along,
and a matching sub-project shows without its parent's row. The search runs
over the whole list on the server before `limit`, so it can answer short or
empty pages with a `next_cursor` before it reaches a match, and it reads no
task and no file. An empty `search` lists everything, and a `search` holds
at most 200 characters.

A cursor works only for the organization, caller, side of the archive and
search it came from, on MCP and REST alike, so a `next_cursor` from
`list_projects` continues `GET /v1/projects`. Two searches that differ only
in case or accents share their cursors. Pages are not a snapshot. A project
created, archived, restored, shared or unshared while you page, or one
whose key changes, lands where it then belongs, so a page may miss it or
show it again until you start again from the first page.

These calls are refused. The schema refuses a `limit` or `offset` that is
not a whole number and an `archived` that is not a boolean first; then,
in this order:

- `limit` that is not a whole number from 1 to 200: `limit must be a whole
  number of projects from 1 to 200.`
- `offset` other than `0`: `offset does not apply to projects; pass
  next_cursor as cursor`
- a `search` longer than 200 characters: `a search must be at most 200
  characters. Search for fewer words.`
- a page before Qivo has prepared the organization's projects for these
  pages: `this list cannot be read until this organization's projects are
  ready; try again in a few minutes`
- a `cursor` that is not the `next_cursor` of an earlier page of the same
  list, an empty one included: `cursor must be the next_cursor of an
  earlier page`
- a caller far past the sizes Qivo is built for, whose check of which
  projects they can see stops at the fixed limits of one request: `Qivo
  could not finish checking which projects you can see in one request.
  Contact support@qivo.io so we can help.` The whole page is refused, never
  answered with a project missing.

Until November 2026 `list_projects` answered every readable project at
once, as an array in key order, and took only `archived`.

- `access` is what you hold on the project, by the same rule as REST's
  project rows. `read` is `true` on every row `list_projects` returns, and
  `false` on a project `get_project` answers that you manage without reading
  it. `write` is `true` when you may create, edit and delete tasks in the
  project and comment on them. It needs User or Lead access there
  and a credential that can make changes, so a read-only credential and a
  Viewer get `false` on every project. Changing the project's settings or
  its access needs managing it, as its lead or an organization admin, which
  `access` does not show.
- `write` does not look at archiving or billing, so an archived project
  still takes no new tasks and a billing pause still refuses changes.
- `archived` is `true` when `archived_at` is set, the instant the project
  was put away.

`get_project` answers the `list_projects` row with these fields added:

```json
{
  "lead_id": "…uuid…", "lead_name": "Leo Martins",
  "review_hours": null, "effective_review_hours": 2, "track_delay": true,
  "completion": { "status": "ok", "done": 12, "total": 30, "percent": 40 },
  "milestones_next_cursor": null,
  "milestones": [{ "id": "…uuid…", "name": "Prototype validated", "date": "2026-11-02" }],
  "user_grants_next_cursor": "…",
  "team_grants_next_cursor": null,
  "grants": {
    "users": [{ "id": "…uuid…", "name": "Emil Strand", "level": "user" }],
    "teams": [{ "id": "…uuid…", "name": "Hardware", "level": "viewer" }]
  }
}
```

A sub-project without a lead of its own is led by its parent's lead.
`review_hours` is the project's own review time, and `effective_review_hours`
the time a task entering `review` gets. `completion` is how much of the
project is Done. It counts the active tasks without
subtasks in the project, or for a top-level project in its sub-projects you
can read that are not archived, and `done` counts those that are Done. A
task with an active subtask counts as a group and is left out, as in the
app. `percent` is rounded, and `0` when
`total` is `0`. Its `status` is `ok`. Qivo keeps these counts as tasks
change, so they hold whatever the project's size. For a moment after any
project of the organization is archived, restored, moved to Deleted items
or brought back from it, and while Qivo counts an organization again, it is
`{"status": "counting", "done": null, "total": null, "percent": null}`, so
ask again later. That includes a project in another top-level project. An
`update_project` that restores a project
answers its completion as `counting` too, unless it is a top-level project
with no live sub-project you can read, which answers `ok` with zero counts,
and one that archives a project answers `null`. In a project with
so many sub-projects that the call has no room left to read their counts,
it is `{"status": "unavailable", "done": null, "total": null, "percent":
null}` instead. Neither ever fails the read or `update_project`.
`completion` is `null` for an archived project, and `create_project` answers
`ok` with zeros, because a new project holds no tasks, unless you manage it
without reading it, such as a sub-project an organization admin creates
under a project they only manage with someone else as its lead, which
answers `unavailable` as described below. `status` arrived in
November 2026, and `counting` later that month, so treat a `status` you do
not know as no completion.
`milestones` are the first 50 milestones of the top-level project, which
they belong to, so a sub-project shows its parent's, by date, then by name
ignoring case and accents, then by id; an archived project's are listed
too. `grants` are the first 50 of the project's own individual grants and
the first 50 of its team grants, as its **Project access** list shows them,
each by name ignoring case and accents, then by id, a row placed by a name
that changed a moment ago at the earlier name's place; a sub-project also
inherits its parent's. Each list's cursor comes right before it in the
text, and `team_grants_next_cursor`, which continues `grants.teams`, comes
before `grants` with the users' cursor: pass one as `cursor` to
`list_project_related` with the same `project` and its `list` for the
rest, and stop when it is `null`. A page of grants lists the explicit
grants, not who can work in the project, which `list_project_users` answers.
The first pages read within a bound of their own, so a read or an
`update_project` never fails for them. Where that bound, or a moment while
Qivo prepares the organization's names, leaves a list no room, it answers
no rows and a cursor at its start, never an empty list as complete.

Where a fixed limit of one call stops the check of your access to the
project, `get_project` is refused with `Qivo could not finish checking which
projects you can see in one request. Contact support@qivo.io so we can
help.`, never answered with `access` guessed, and so are `create_project`
and `update_project`, whose change is then not saved. Only a person far past
the sizes Qivo is built for, such as one in hundreds of teams, meets it.

`list_project_related` answers one page of one list, `{next_cursor,
milestones}`, `{next_cursor, user_grants}` or `{next_cursor, team_grants}`,
the cursor first, rows as in `get_project`, at most `limit` (50 by default,
1 to 200). A page can hold fewer than `limit` rows, or none, while
`next_cursor` is set. The milestones are for a project you read; the grants
for one you read or manage, as `get_project` resolves it. A cursor works
only for its list, organization, caller and project, on MCP and REST alike,
so a cursor of `get_project` or of `GET /v1/projects/{ref}/access/users`
continues here. Pages are not a snapshot.

`list_users`, `list_project_users` and `list_team_members` exclude personal
agents. Use [`get_me`](#who-am-i) for your active agents.

`list_project_users` answers one page of a project's users, `{next_cursor,
users}`, the cursor first, in name order, ignoring case and accents, then
by id, at most `limit` (50 by default, 1 to 200), paged as above. Who is
listed and `assignable` are decided from the project's own access before
`limit`, so a user missing from the pages you have read is not ineligible
until `next_cursor` is `null`.

These calls are refused. The schema refuses a `list` it does not name and a
`limit` or `offset` that is not a whole number first; then, in this order:

- `limit` that is not a whole number from 1 to 200: `limit must be a whole
  number of users from 1 to 200.` for users, and `limit must be a whole
  number of milestones from 1 to 200.`, `limit must be a whole number of
  user grants from 1 to 200.` and `limit must be a whole number of team
  grants from 1 to 200.` for `list_project_related`'s lists
- `offset` other than `0`: `offset does not apply to project users; pass
  next_cursor as cursor`, `offset does not apply to milestones; pass
  next_cursor as cursor`, `offset does not apply to user grants; pass
  next_cursor as cursor` and `offset does not apply to team grants; pass
  next_cursor as cursor`, each on its list
- a `project` you cannot use the call for: `project "<ref>" not found (or
  not visible to you)`
- for users and grants, a page before Qivo has prepared the organization's
  names for name order: `this list cannot be read until this
  organization's names are ready; try again in a few minutes`
- a `cursor` that is not the `next_cursor` of an earlier page of the same
  list, project and caller, an empty one included: `cursor must be the
  next_cursor of an earlier page`
- for users, a project whose access is too large to check in one request:
  `this project's access is too large to check in one request, so Qivo
  cannot list its users. Contact support@qivo.io so we can help.`

Until November 2026 `get_project` held every milestone and grant, and
`list_project_users` answered every user at once, as an array, and took
only `project`.

An organization admin manages every project of the organization, also one
they take no part in. Admin status gives no access to a project's work, so
`list_projects` leaves such a project out, while `get_project`,
`update_project`, `set_project_access` and `create_project`'s `parent` find
it. `get_project` then answers its row with `access.read` `false`, its
lead, settings and grants, `completion` as `unavailable` (`null` once it is
archived) and `milestones` as `null`, because completion and milestones are
planning data. `set_milestone`, `delete_milestone` and `list_project_users`
need to read the project. A project you neither read nor manage answers
`project "<ref>" not found (or not visible to you)`, exactly like an unknown
one.

**Names.** Project and milestone names are trimmed, may not be blank and hold
at most 80 characters, counted as in [Limits](#limits), so most emoji count
as two. A longer one is refused with `a project name must be at most 80
characters. Shorten it.` or `a milestone name must be at most 80
characters. Shorten it.`

**Creating.** `create_project` without `parent` makes a top-level project,
which follows the organization's **Who can create new projects?** setting
(`get_me` reports it as `can_create_projects`). An organization agent with
the Standard user role counts as a standard user, including the **Can create
projects** box under `selected`. Viewer agents and personal agents cannot
create projects or sub-projects. With `parent` the tool makes
a sub-project, which needs managing that parent, as its lead or an
organization admin (`requires lead access to this project` for someone who
only reads it); a parent you neither read nor manage answers `parent project
"<ref>" not found (or not visible to you)`. Qivo
picks the number, the key (from the name) and the position. `lead_id`
defaults to you, and only a person may name someone else. An organization agent always
leads what it creates, and naming another lead gets `only people can change
who has access, not agents`. An agent that leads projects cannot be made a
Viewer until an organization admin hands them over, so setting it to
Inactive is the way to stop it at once. A creator who names someone else
as lead of a top-level project gets User access to it, as in the app, an
organization admin too, since admin status gives no access to a project's
work. The tool takes no grants; add them with `set_project_access`.

**Changing.** `update_project` needs managing the project, as its lead or
an organization admin (`requires lead access to this project` for someone
who only reads it). A lead handover alone on a top-level project follows the rule
for managing its users instead, so someone who is neither an organization
admin nor its lead gets `no permission to manage users on this project`. In
one call it restores (`archived: false`) or archives (`archived: true`) first,
then applies the fields and the lead, so a lead can archive a project and hand
it over together. Archiving a top-level project carries its active
sub-projects, and restoring brings back the ones archived with it. A lead
handover keeps the outgoing lead as User and drops the new lead's own grant,
and only a person may make one. A project takes no archive reason, as in the
app, where only archiving a task asks for one. `update_project` does not know
`archive_reason`, so a call that sends it is refused and changes nothing.

**Access.** `set_project_access` names exactly one of `user_id` and
`team_id` (uuids from `list_users` and `list_teams`). It needs a person who is
an organization admin or the project's lead (`no permission to manage users
on this project` otherwise; `only people can change who has access, not
agents` for an agent). A Viewer only receives `viewer`, and the lead's access
is the lead role (`that user leads this project; hand the lead to someone
else first`). With a level the result is `{project, user | team, level,
changed}`.

With `level: null` it removes the grant. Open tasks of the project and its
sub-projects that someone works on (as assignee, or reviewer of a task
without subtasks) and can no longer see afterwards are settled by
`on_held_tasks`:

- `"leave"`, the default, removes the access and lists them as `stranded`,
  or counts them in `hidden` when you cannot see them;
- `"keep_as_viewer"` gives those people a Viewer grant on the project, which
  is refused for a person whose removed grant was already Viewer;
- `{"reassign_to": "<user uuid>"}` hands each one over in the same role, and
  `{"reassign_to": null}` unassigns them; the new holder must be able to work
  on each task once the access is gone.

When keeping people as Viewers or handing over tasks, you can
[check the recipients](#checking-the-invitation-recipient) with
`expected_recipients`. The removal and its choice land together or not at all. One removal reassigns
at most 120 tasks, and fewer when the change is too large for one call. Their
followers' inbox messages arrive moments after the removal. A larger handover,
or Viewer grants too many for one call, is refused and nothing changes.
Removing a team's access can also be refused with
`more than 700 active team members are assigned to or reviewing open tasks
in the projects being checked. Members who keep access count too. To keep
people as Viewers or reassign tasks during removal, first finish or reassign
work so at most 700 members have open tasks. Ask a project lead with access
for help if needed.`
For a group, only its assignee counts, and only while at least one active
subtask is open. Qivo ignores the group's stored status and reviewer and
checks each open subtask separately. The 700-member limit does not apply
to `"leave"`.
Any removal whose people and tasks are too many to check in one call is
refused with `a removal can check only as many people and tasks as fit in one request, so
remove fewer people at once, such as some of a team's members, or reassign
some of the tasks first`. The
result adds `stranded`, `kept_as_viewer`, `reassigned` and `hidden`;
`stranded` and `reassigned` list `{id, key, title, user_id, role}` for the
tasks you can see once the access is gone, and `hidden` is `{tasks,
user_ids}`, the number of the other tasks and the ids of the people who
held them, with no task id, key or title. An organization admin who
manages a project without reading it, or anyone who removes their own
access, gets those tasks in `hidden`. `changed` is `false` when there was no grant to
remove. `on_held_tasks` with a level is refused, and so is a misspelled
`on_held_tasks`, like any argument the schema does not know.

**Milestones.** `set_milestone` without `milestone` adds one from `name` and
`date` (`YYYY-MM-DD`, a real calendar day) to the top-level project of
`project`; with `milestone` (an id from `get_project` or `list_project_related`) it renames or moves it.
`delete_milestone` removes one. A milestone that is not on the top-level
project of `project` answers `milestone "<id>" not found (or not visible to
you)`. Both need User or Lead access to the top-level project, and an archived
project takes no new milestone. Results are `{id, name, date, project_id,
created}` and `{deleted: true, id}`.

A top-level project holds at most one milestone in each calendar week of
its organization, whose weeks begin on the organization's first day of the
week, and a milestone named on a sub-project counts for its top-level
project. `set_milestone` that adds a milestone, or changes a `date`, into a
week that already holds another of the project's milestones is refused with
a sentence that names the week, in the organization's date format, and that
milestone, such as `this project already has the milestone “Launch” in the
week of 2026-11-02 (W45), and a project can have at most 1 milestone a week.
Pick another week, or move that milestone first.`, and changes nothing. A
rename is not refused, and neither is a move within the milestone's own
week, unless another milestone stored before the rule shares that week.
Different projects can each have a milestone in the same week.

Creating, renaming, archiving and restoring a project, handing over its lead,
changing its access and changing its milestones write the app's activity
rows, signed `via MCP`. A `set_milestone` call that changes neither a
milestone's name nor its date writes none. Changes to the description, review time or delay
tracking write none, as in the app. A call that renames a project and hands
over its lead writes only `renamed`.

### Lists of users, labels and teams

`list_users`, `list_labels`, `list_teams` and `list_team_members` answer one
page at a time, the cursor first, as `{next_cursor, users}`,
`{next_cursor, labels}`, `{next_cursor, teams}` and `{next_cursor, team,
members}`. `limit` is the most rows a page holds, 50 by default and 1 to
200. Users, teams and members come in name order, ignoring case and
accents, then by id, and that order compares names by their UTF-8 bytes, so
it differs from a browser's sort for some scripts. Labels come in the order
of the app's Labels settings page, by name in any case, compared by UTF-8
bytes, so a name that starts with an accented letter comes after z.

Pass `next_cursor` back unchanged as `cursor` for the next page, with the
same `search` (and for members the same `team_id`), and stop when it is
`null`. A page can hold fewer than `limit` rows, or none, while
`next_cursor` is set, because each page reads a bounded amount however
large the organization is. A short or empty page is never the end of the
list. Only a `null` `next_cursor` is. `limit` may change from one page to
the next. A cursor works only for the organization, caller and search it
came from, on MCP and REST alike, so a `next_cursor` from `list_users`
continues `GET /v1/users`. A changed search starts a new list, from the
first page, but two searches that differ only in case or accents, such as
`Café` and `cafe`, share their cursors. Pages are not a snapshot. A user or
team added or renamed while you page lands where its name puts it, so a
page may miss it or show it again. A user missing from the pages you have
read is not gone until `next_cursor` is `null`.

`search` keeps the rows whose name holds every whitespace-separated word of
it, in any order, ignoring case and accents, so `"lee sam"` finds Sam Lee.
It runs over the whole list on the server before `limit`, so a search that
matches few rows can answer short or empty pages with a `next_cursor`
before it reaches them. An empty `search` lists everything, and a `search`
holds at most 200 characters.

These calls are refused, checked in this order:

- `limit` that is not a whole number from 1 to 200: `limit must be a whole
  number of users from 1 to 200.`, with `labels`, `teams` or `members` for
  the other lists. A `limit` that is not a whole number is refused by the
  schema first.
- `offset` other than `0`: `offset does not apply to users; pass
  next_cursor as cursor`, with `labels`, `teams` or `team members`.
- a `search` longer than 200 characters: `a search must be at most 200
  characters. Search for fewer words.`
- for `list_team_members`, a team outside your organization: `team "<id>"
  not found in your organization`.
- for users, teams and members, a page before Qivo has prepared the
  organization's names for name order: `this list cannot be read until this
  organization's names are ready; try again in a few minutes`. The labels
  list needs no prepared names.
- a `cursor` that is not the `next_cursor` of an earlier page of the same
  list, an empty one included: `cursor must be the next_cursor of an
  earlier page`.

Until November 2026 `list_users`, `list_labels` and `list_teams` answered
every row at once, as an array, and took no arguments.

### Teams

`list_teams` answers one page of your organization's teams, as
`{next_cursor, teams}`, each team `{id, name, member_count}`, in name order,
ignoring case and accents, then by id. `member_count` is the number of the
team's members as `list_team_members` counts them, people and agents,
inactive ones included. It is `null` for a moment while Qivo counts the
team, never `0` for a count it does not have, so do not read `null` as an
empty team. Right after someone is removed from the organization, the count
can still include them for a moment while the member list no longer does.
Everyone in the organization reads every team and its members, guests and
Viewers included, as in the app. Paging, `search` and the refusals work as
in [Lists of users, labels and teams](#lists-of-users-labels-and-teams),
with `limit must be a whole number of teams from 1 to 200.`

```json
{
  "next_cursor": "…",
  "team": { "id": "…uuid…", "name": "Hardware", "member_count": 4 },
  "members": [
    { "id": "…uuid…", "name": "Leo Martins", "leader": true },
    { "id": "…uuid…", "name": "Release Bot", "leader": false }
  ]
}
```

`list_team_members` answers one page of the members of `team_id`, each
`{id, name, leader}`, with the team as `list_teams` lists it on every page.
`leader` is `true` for a person who leads the team. Only people with the
organization admin or Standard user role lead teams, so an agent or a Viewer
never reads `true`. A guest is never a member, so an old membership a guest
still holds is neither listed nor counted. Members come in name order,
ignoring case and accents, then by id. `search` keeps the members whose name
holds every word of it, within this team only, and `member_count` stays the
whole team's. A member renamed a moment ago can sort and match by the
earlier name for a moment, so a search by the new name can miss them until
then; their `name` is always the current one. Paging and the refusals work
as for the other lists, with `limit must be a whole number of members from
1 to 200.` and `offset does not apply to team members; pass next_cursor as
cursor`, and a cursor works only for the team it came from. A member missing
from one page you hold is not removed from the team. Teams are named by
`team_id`, a uuid from `list_teams`, because two teams may share a name. One
outside your organization answers `team "<id>" not found in your
organization`, checked after the paging arguments.

Until November 2026 `list_teams` answered every team at once, as an array,
and each team embedded its whole `members` array, as did `set_team`'s
result.

**Creating and renaming.** `set_team` without `team_id` creates a team from
`name`, which only an organization admin may do (`only organization admins
can create teams`). With `team_id` it renames that team, which an
organization admin or a leader of the team may do (`requires an organization
admin or a leader of this team` otherwise). `name` is trimmed, may not be
blank and holds at most 80 characters. The result is the team as `list_teams`
lists it, `{id, name, member_count}`, plus `created`, and a new team's
`member_count` is `0`. Neither writes an activity row, as in the app.
Deleting a team stays in the app ([Stays in the app](#stays-in-the-app)).

**Members and leaders.** `set_team_member` changes one `user_id` in a team.
Members decide who sees the projects shared with the team, so it needs a
person who is an organization admin or a leader of the team; an agent gets
`only people can change who has access, not agents`, whatever its role.

- `member: true` adds the user as a plain member when they are not one yet,
  and `leader: true` or `false` makes or unmakes them a leader. A guest is
  never a member, and making an agent or a Viewer a leader is refused (`an
  agent cannot lead a team`, `a viewer is never a team leader`), in which
  case nobody is added. The result is `{team, user, member: true, leader,
  changed}`, with `team` and `user` as `{id, name}`.
- `member: false` removes the user, leadership included. Their open tasks in
  the projects the team shares, and in those projects' sub-projects, that
  they can no longer see afterwards are settled by `on_held_tasks`, as for
  `set_project_access`. `"leave"` (the default) lists them as `stranded`,
  or counts them in `hidden` when you cannot see them,
  `"keep_as_viewer"` gives the user a Viewer grant on the project the team
  shared that showed each task (the task's own sub-project when the team
  shares it, else its top-level project), and `{"reassign_to": user id or
  null}` hands them over. For these choices you can
  [check the recipients](#checking-the-invitation-recipient) with
  `expected_recipients`. Keeping someone as a Viewer needs the right to
  manage that project's users, so a team leader without it is refused with
  `no permission to manage users on this project` and can still leave the
  tasks. The removal and its choice land together or not at all. One removal
  reassigns at most 120 tasks, and fewer when the change is too large for one
  call. Their followers' inbox messages arrive moments after the removal. A
  larger handover, or Viewer grants too many for one call, is refused and
  nothing changes. The result is `{team,
  user, member: false, leader: false, changed}` plus `stranded`,
  `kept_as_viewer`, `reassigned` and `hidden`, as for `set_project_access`;
  `changed` is `false` when the user was not a member.

`leader` with `member: false`, and `on_held_tasks` with `member: true`, are
refused. Every membership change writes the app's activity row, signed `via
MCP`.

### Personal agent delegation

Only the human owner can set `assignee_id` or `reviewer_id` in
`create_task` or `update_task` to an active agent's UUID from
`get_me`'s `personal_agents`. The person must be eligible for that role.
Selecting their own human ID or `me` takes the role back. A personal agent
cannot select itself with `me` or assign a personal agent by UUID. Omit
unchanged roles on `update_task`.

`get_task` and `list_tasks` show the delegated agent's ID and name in
that role to the owner and their personal agents. Everyone else sees
the person, as do all callers after retirement. `owner_id` follows the
visible reviewer while In Review with one and the visible assignee
otherwise. When updating a role, send the UUID you read in `expected`.
The human keeps the workload.

On active and archived lists, `assignee_id`, `owner_id` and assignee-name
search match those visible values. When acting as a personal agent through
OAuth or a key, `owner_id: "me"` finds work handed to that agent. With a
personal token or OAuth as **Me**, it finds the person's own work,
excluding roles delegated to their agents.

### Task results

`list_tasks` rows and `get_task` share these fields besides the task's own
columns: `owner_id` (whose work it is, the reviewer while the task is in
`review` with one, else the assignee, and always the assignee on a group),
`parent_id`, `start_week` and `end_week`, and `url`, the address the
app's **Copy link** gives. `parent_id` is the parent's uuid, or `null` for
a task without a parent. A parent is in its subtask's own sub-project, so
if you can read a subtask you can read its parent. Tasks no longer have
`has_hidden_parent`, which was always `false`, so a client that reads it
must stop. A group's `start_week` and `end_week` come from its subtasks.

Both `list_tasks` and `get_task` include `project_name`, the name of the
task's sub-project. MCP and REST both return `project_id`, `project_key`
and `project_num`. REST task results omit `project_name`.

`progress` is `null` for a task without subtasks. For a group it is the
**Progress** of the app's task window, `done` of `total` of its subtasks,
for example `{"done": 2, "total": 3,
"percent": 67, "partial": false}`. It counts the same subtasks as the
group's dates, scheduled or not, and `done` counts those that are Done.
`percent` is rounded, and `0` when `total` is `0`. `partial` is `true` when
Qivo could not read the whole group, so the true completion is unknown. The app then says "Completion unknown".

`delay` is the app's projected delay, the verdict its Roadmap and task
window show, for example `{"status": "behind", "projected_end_week":
"2026-10-26"}`. `status` is `ok`, `behind` or `late`, the app's **On
track**, **Behind plan** and **Late**. `projected_end_week` is the
first day of the week the work is projected to finish. It is `null` when
`late` rests only on a passed due date, and for a finish after the year
9999. `delay` itself is `null` when the task's project does not track delay
(`track_delay` in `get_project`), when the task or its project is archived,
and when the app shows no verdict, such as for a Done task or one with
neither a plan nor a due date. The projection uses the owner's plannable
hours and their other scheduled work, counted as the app counts it for you.
For organization admins and users that includes work in projects they
cannot read, without naming it. For viewers and guests it includes only
work they can read or own, so two users can get different verdicts for one
task. The server judges today's date in UTC, so near midnight or a week
boundary it can differ from the app, which uses the browser's time zone.

The projection shares the owner's plannable hours week by week among their
planned unfinished tasks. Each task asks for its remaining hours divided by the
weeks left in its plan, or for all of them once its plan has ended, from
the week its remaining hours were last updated or its planned start,
whichever is later. When a week is overbooked every task gets the same
share of its ask, and the rest moves to the next week. A task is projected
to finish in the first week that gives it all its remaining hours, which an
overbooked week never does. An unfinished task is never projected to
finish before the current week. So a task with remaining hours that gets
its ask every week is projected to finish in its planned end week, or in
the current week once that end has passed. An owned task with 0 remaining
hours is projected to finish in the current week, or in its planned start
week if that is later. A task without a plan,
or a paused one, is fitted on its own into the hours the planned tasks
leave free, so two such tasks can each be projected into the same free
hours. Until the end
of November 2026 each task was projected alone against the plans of the
owner's other tasks, so a task on track could be projected to finish before
its planned end.

`delay` can also be `{"status": "unavailable", "projected_end_week":
null}`. Qivo says this when the owner's other open work is too large for it
to read in one request, or it could not finish checking which projects you
can see. It can happen for any user, a viewer or guest included, also when
most of that work is in projects they cannot read. A `list_tasks` row also
says it when its page did not read the owner's other work. A list reads the
other open work of each page's owners within a fixed share of the page's
budget, so the rows of a person with very much open work can say
`unavailable` on every page. An organization admin or user gets every owner
that share holds. A guest or
organization Viewer gets the work of the first owner on the page whose task
needs it, and the tasks of other owners on that page that need their
owner's work say `unavailable`. Call `get_task` for such a task's own
verdict. Qivo never counts the work it could not read as free time.
`unavailable` also replaces `late` on a task whose due date has passed,
because the projected week rests on that work. `unavailable` arrived on
`get_task` in October 2026 and on `list_tasks` in November 2026, so treat a
`status` you do not know as no verdict.

`last_comment_at` is when the newest comment on the task was posted, or
`null` when it has none. Editing a comment does not change it, and deleting
the newest one makes the one before it the newest.

A `list_tasks` row leaves out the task's `description` unless the call
passes `include_description: true`, active and archived alike. `get_task`
always holds it. A row's `last_comment_at` is one read besides the task,
and with `include_description: true` so is its `description`. A
`list_tasks` page whose rows do not all fit in one request ends early and
answers a `next_cursor`, active and archived alike.

`get_task` adds twelve fields, which name only tasks you can read:

```json
{
  "group_remaining_hours": 6.5,
  "labels": [{ "id": "…uuid…", "name": "Hardware", "color": "#4C9AFF" }],
  "subtasks_next_cursor": null,
  "subtasks": [{ "id": "…uuid…", "key": "QN-4", "title": "…", "status": "todo" }],
  "has_more_subtasks": false,
  "links_next_cursor": null,
  "links": [{ "kind": "blocks", "id": "…uuid…", "key": "QN-9", "title": "…", "status": "backlog" }],
  "following": false,
  "followers_next_cursor": "…cursor…",
  "followers": [{ "id": "…uuid…", "name": "Priya Patel" }],
  "attachments_next_cursor": null,
  "attachments": [{ "id": "…uuid…", "name": "wiring.pdf", "size_bytes": 48213, "…": "…" }]
}
```

`subtasks`, `links`, `followers` and `attachments` each hold the first page
of one of the task's lists, at most 50 rows, and the cursor before each is
the cursor of the rest of that list, `null` only when the list ends on that
page. Most tasks hold fewer than 50 of each, so every cursor is `null` and
the arrays are whole. `has_more_subtasks` is `true` exactly when
`subtasks_next_cursor` is set. `labels` holds every label of the task, at
most 20. `following` says whether you follow the task, from your own
follow, also when you are past the first page of `followers`, which come by
name, ignoring case and accents and comparing the names by their UTF-8
bytes. `attachments` lists the task's files, oldest first, described under
[Attachments](#attachments). When one call cannot read every first page,
a list it had no room for holds no rows and a cursor at its start, and an
archived group's subtasks, which always read their first subtask, hold the
subtasks the room allowed and a cursor, so a list is never shown as
complete when it is not.

`list_task_related` reads the rest, one page of one list at a time,
without reading the task's text or its other lists. `list` is `subtasks`,
`links`, `followers` or `attachments`, and the answer is `{next_cursor,
<list>}`, cursor first, with rows in the shape and order of `get_task`'s
same list and ties broken by id. A page holds at most `limit` rows, 50 by
default and 1 to 200. Pass the task's `<list>_next_cursor`, or the page's
`next_cursor`, as `cursor` with the same `ref` and `list`, and stop when
`next_cursor` is `null`. `limit` may change from one page to the next. An
archived group's subtask page can hold fewer than `limit` rows, or none,
while `next_cursor` is set, so a short or empty page is never the end of a
list. A cursor works only for the organization, caller, task and list it
came from, and for subtasks only while the task stays active, or archived,
as it was. It works on REST and MCP alike, so a cursor from `get_task`
continues on REST `GET /v1/tasks/{ref}/subtasks` too. Pages are not a
snapshot. A subtask, link, follower or file added, removed or renamed while
you page can be missed or shown twice; call `get_task` again to start
afresh. A task holds at most 100 files, so `list_task_related` with
`list: "attachments"` and `limit: 200` answers every file in one page, and
the description's `att:<id>` images with it.

`list_task_related` checks `limit` (`limit must be a whole number of
subtasks from 1 to 200.`, or of linked tasks, followers or attachments),
then `offset` (`offset does not apply to subtasks; pass next_cursor as
cursor`, `offset does not apply to linked tasks; pass next_cursor as
cursor`, `offset does not apply to followers; pass next_cursor as cursor`
or `offset does not apply to attachments; pass next_cursor as cursor`),
then the task (`task "QN-482" not found (or not visible to you)`), then
`cursor` (`cursor must be the next_cursor of an earlier page`, also for an
empty one). A `limit` that is not a whole number is refused by the schema
first, with `Input validation error: Invalid arguments for tool
list_task_related: limit: …`. A list with more rows than one call reads
and sorts, twice its
per-task limit, which only data stored before that limit, or followers that
a new assignee or reviewer added past theirs, can reach, is refused with
`this task has more subtasks than Qivo can list in one request. Contact
support@qivo.io so we can help.`, `this task has more linked tasks than
Qivo can list in one request. Contact support@qivo.io so we can help.`,
`this task has more followers than Qivo can list in one request. Contact
support@qivo.io so we can help.` or `this task has more attachments than
Qivo can list in one request. Contact support@qivo.io so we can help.`, and
`get_task` then holds no rows of that list and a cursor at its start. A
check of which projects you can see that a fixed limit of one call stopped
refuses `get_task`, `list_task_related` and the answer of a REST create or
update whole with `Qivo could not finish checking which projects you can
see in one request. Contact support@qivo.io so we can help.` Only a person
far past the sizes Qivo is built for meets it.

`subtasks` are the first page of the direct subtasks, by number. An active
task lists its active ones, and an archived task lists all of them. `links`
are the
task's links whose other task you can read, `kind` as seen from this task.
`group_remaining_hours` is `null` for a task without subtasks. For a group it
holds the remaining hours the app shows, the sum over its unfinished
subtasks, or `null` when none has hours. Like the group's
dates, it counts only active subtasks of an active group.

An archived group can have more subtasks than one request can read, such
as thousands. `get_task` then still lists the first page of its
`subtasks`, but `start_week` and `end_week` are `null`, `progress` is `0`
of `0` with `partial: true` and `group_remaining_hours` is `null`. The
dates, `progress` and `group_remaining_hours` always come from all of the
group's subtasks, never from the first page of `subtasks`. An archived group's subtasks page
in number order through `list_task_related` to the end, however many there
are.

`list_tasks` answers active tasks as an object, cursor first:

```json
{
  "next_cursor": "…",
  "tasks": [{ "id": "…uuid…", "key": "QN-3", "archived_at": null, "…": "…" }]
}
```

Tasks come in creation order (`created_at`), oldest first, with tasks
created at the same moment ordered by number, as on REST. Pass
`next_cursor` unchanged as `cursor` for the next page and stop when it is
`null`. A page can hold fewer than `limit` tasks, or none, while
`next_cursor` is set, because each page reads a bounded amount however
large the organization is. A short or empty page is never the end of the
list. Only a `null` `next_cursor` is. `limit` is 25 by default and may
change from one page to the next, while REST's `GET /v1/tasks` answers at
most 50 tasks a page without `limit`. A `limit` that is not a whole number
from 1 to 200 is refused with `limit must be a whole number of tasks from 1
to 200.`, as on REST. With `include_description: true` each row's
`description` reads the task's description. Each row's `last_comment_at`
reads the task's newest comment, and a row whose parent is not on the page
reads that parent. A row whose reads do not fit
in the rest of a page ends the page before it, and the next page starts
with it. The first task a page looks at always answers, so paging moves on.
A group's row reads all of its active subtasks, so its dates and `progress`
come from all of them, and its `progress` is never `partial` on this list.

A `search` holds at most 200 characters, on active and archived lists
alike, and a longer one is refused with `a search must be at most 200
characters. Search for fewer words.`, before the cursor or the page is
read. A `search` of active tasks reads, in list order, the label names of
the tasks their other fields do not match, then the descriptions of those
their labels do not match either. It reads a task's labels only when one of
the organization's label names contains a fragment of the search, or when
the organization has more than 1,000 labels. It goes on across pages like
any list, so a search that matches few tasks, such as one by task ID, may
answer several short or empty pages with a `next_cursor` before it finds
them.

A cursor works only for the organization, caller, project, filters and
search it came from, whether you name the project by number, key or uuid. A
changed filter or search starts a new list, from the first page.
`include_description` is no filter, so like `limit` it may change from one
page to the next, and the list goes on with the same tasks. A cursor
from REST's `GET /v1/tasks` does not continue on `list_tasks`, even with the
same search, because a `*` in a REST search widens it and here it stays
literal. `me` and your own user id are the same filter, so a cursor of one
continues the other.

Pages are not a snapshot. A task created while you page lands at the end of
the list. A task restored from Deleted items or from the archive keeps its
creation time, so once you have paged past that time you miss it until you
start again from the first page. So does a task of a project you gain
access to while you page.

A page reads only the projects the list covers, side by side, and never
tasks of projects you cannot read. With `assignee_id` it looks only at that
person's tasks as assignee in each of them, and with `owner_id` alone only
at their tasks as assignee and the tasks in review that name them as
reviewer. In a very large organization a list can be refused when the call
has no room for a page beside your projects and access, or when the list
covers more projects than one page can open side by side. If the list
covers too many projects, name a project to list one project's tasks
instead.

These active list calls are refused: an `offset` other than `0`, negative
ones included (`offset does not apply to active tasks; pass next_cursor as
cursor`), a `cursor` that is not the `next_cursor` of an earlier page of the
same list (`cursor must be the next_cursor of an earlier page`) and a list
too large to read, as above, for either cause (`the task list could not be
read within the request's limits; pass project to list one project's
tasks`). Naming a project helps only when the list covers too many
projects. A fractional `offset` is refused by the input schema before the
tool runs.

With `archived: true` it lists archived tasks one project at a time and
needs `project`. Naming a project lists its archived tasks and those of all
its sub-projects you can read, archived sub-projects included. The app's
Archived tasks page leaves out a sub-project archived on its own. Tasks come
most recently archived first, and tasks archived at the same moment keep one
fixed order across pages. The answer is the same object as an active
list's, with the same rows:

```json
{
  "next_cursor": "2~9c41e07a…",
  "tasks": [{ "id": "…uuid…", "key": "QN-3", "archived_at": "…", "…": "…" }]
}
```

Pass `next_cursor` unchanged as `cursor` for the next page and stop when it is
`null`. The cursor is encrypted and has no readable parts. Older cursors that
start with `1~` are refused, so start again from the first page. A page can
hold fewer than `limit` tasks, or none, while `next_cursor` is set, because
each page reads a bounded amount however large the archive is. Tasks archived
after you start paging appear at the start of the list, so start again to see
them. If an archived group has more tasks under it than one request can read,
such as thousands of subtasks, its row has `start_week` and `end_week` set to
`null` and a `progress` of `0` of `0` with `partial: true`, so paging still
moves past it.

To find every archived task you can read, take two steps. First page
`list_projects`, once without `archived` and once with `archived: true`,
each until its `next_cursor` is `null`.
Archived tasks can sit in active projects as well as archived ones, and both
lists include sub-projects. Then page `list_tasks` with `archived: true` for
each top-level project, the rows whose `parent_id` is `null`. Each covers all
its sub-projects you can read, even when you can read only some of them. To
read one sub-project's archive alone, name that sub-project.

A page reads only the projects it lists, side by side, and never tasks of
projects you cannot read. A project with more than 200 projects to list,
itself and its sub-projects you can read, is refused, for an organization
admin as for anyone. Name its sub-projects one at a time instead.

These calls are refused: `archived: true` without `project` (`archived:
true needs project, because archived tasks are listed one project at a
time`), an `offset` other than `0` with `archived: true` (`offset does not
apply to archived tasks; pass next_cursor as cursor`), a `cursor` that is
not a `next_cursor` (`cursor must be the next_cursor of an earlier page`)
and a project too wide to list together, as above (`this project has too
many sub-projects to list their archived tasks together; name one of its
sub-projects`).

### Moving, parents and labels

`update_task` moves a task with `project` and `sub_project`, named as in
`create_task`; `sub_project` without `project` is refused. The move follows
the app's Move dialog. You need User or Lead access to the current and the
destination sub-project; a destination you can read but not write is
refused with `your account has no write access to that project`, and one you
cannot read reads `project "<ref>" not found (or not visible to you)`. The
task's assignee, and the reviewer of a task without subtasks, must be able to
work in the destination. An `assignee_id` or `reviewer_id` in the same call, null
included, takes the place of the current one in this check, and a new one is
checked against the destination. A moved task keeps its key, labels, links
and subtasks.

A subtask stays in its parent's own sub-project, and tasks live only in
sub-projects, so every move also moves every subtask, archived ones
included, to another sub-project of the same project as to another project.
The assignee and the reviewer of each active subtask the move carries must
be able to work in the destination. Otherwise the refusal names them with their subtasks,
such as `Aisha Rahman (on QN-14, QN-15) and Leo Martins (on QN-16) cannot
edit that sub-project; change who works on those subtasks first, or move
the task once they can edit that sub-project`,
up to five people with up to three subtasks each,
the rest counted. A group's own reviewer who cannot work there is
cleared. A task with more than 200 subtasks, archived ones included,
cannot move (otherwise `this task has more than 200 subtasks, archived ones
included, and a move to another sub-project carries them all. Restore some
archived subtasks and remove them from this task first.`). A move whose
task and subtasks are too large for one call is refused with `this task and
its subtasks are too large to move in one request; remove some subtasks
from this task first, restoring archived ones to do so`. A task with 200 subtasks, archived ones included, moves in one
call when their titles and descriptions are of ordinary length. Long
descriptions on many of them can make a smaller family too large. Any
other change whose task and subtasks are too
large for one call, such as an archive, a new parent or a restore, is
refused with `this task and its subtasks are too large to change in one
request; detach some subtasks first`. Each moved subtask sends `task.updated`.
Only the task itself gets an activity row and can trigger an inbox message.
A subtask that moves must
leave its parent in the same call, with `parent: null` or a new parent in
the destination; otherwise the call is refused with `a subtask stays in its
parent task's sub-project; to move it to another sub-project, detach it from
its parent in the same change`.

A task has one level of subtasks, at most 100 active ones; archived
subtasks do not count. `parent` is refused with `the parent task is a
subtask, and a subtask cannot have subtasks of its own` for a parent that is
a subtask, with `this task has subtasks, so it cannot become a subtask; a
subtask cannot have subtasks of its own` for a task with subtasks, and with
`the parent task already has 100 active subtasks, the most a task can have.
Archive or remove one of them first.` for a full parent. `parent: null`
always detaches. Restoring a subtask (`archived: false`) whose parent
already has 100 active subtasks brings it back as a top-level task: the
task you read back has no parent, and the change can notify followers who
receive parent changes. The same applies when restoring a subtask whose parent was deleted after the
subtask was archived, even when the parent is back from Deleted items,
because that delete takes every such subtask off the parent. Naming that
parent as `parent` to keep it is refused with `this task's parent was
deleted after this task was archived, so the task comes back as a top-level
task; restore it without naming that parent`.

`parent` (a task ref) makes the task a subtask of that task, and `null`
detaches it. You need User or Lead access to the parent's project, because the
parent becomes a group and loses its own remaining hours. A parent you
cannot read reads `parent task "<ref>" not found (or not visible to you)`.
A subtask stays in its parent's own sub-project, so a parent in any other
sub-project, after any move in the same call, is refused with `a subtask
must be in the same sub-project as its parent task`.
The task cannot become its own parent, an active task cannot go under an
archived parent, and a task has one level of subtasks (see above).

`add_labels` and `remove_labels` take label ids or names in any case from
`list_labels`. Labels change one at a time, never as a replacement list, and
asking for a label the task already has, or removing one it lacks, changes
nothing. An unknown label, or one in both lists, is refused. A task carries
at most 20 labels. `remove_labels` applies before `add_labels`, so one call
can swap labels on a full task, and a label past 20 is refused with `this
task already has 20 labels, the most a task can have. Remove one first.`
Each list names at most 20 labels, a name sent twice counted twice, and a
longer one is refused with `add_labels and remove_labels must each name at
most 20 labels, the most a task can have. Name fewer labels.` before any
label is looked up.

One call may combine all of it. It applies the move, then the parent, then
the other fields with the archive toggle, then the labels, then
`archive_reason`. Everything lands or nothing does. Each step that changes
something writes its own activity row signed `via MCP`, and a call that
changes nothing writes none.

### Attachments

`get_task` lists the first 50 files of the task, oldest first, including the
images inside its description, and `list_task_related` with `list:
"attachments"` pages the rest, up to 200 a page, so one call answers every
file a task holds:

```json
{
  "id": "…uuid…", "name": "wiring.pdf", "size_bytes": 48213,
  "content_type": "application/pdf", "inline": false,
  "uploaded_by_id": "…uuid…", "uploaded_by_name": "Priya Patel",
  "created_at": "…",
  "url": "https://api.qivo.io/files/…?e=…&m=…&t=…",
  "url_expires_at": "…"
}
```

`inline` is `true` for a description image, which the description names as
`![alt](att:<id>)`. `url` is a signed download link that expires after
10 minutes (`url_expires_at`). Only files on the current page get links.
Call `get_task` or `list_task_related` again for a fresh link. Each download
checks that your user is still active and can see the task's project.
Revoking the credential alone does not invalidate an existing link.
Images open in the browser and other types download.

Once deletion of the organization starts, even an unexpired download link
returns HTTP `404`. For MCP calls made with a credential, see
[Request limits and billing](#request-limits-and-billing).

`delete_attachment` deletes one file and writes a `removed an attachment
from` activity row signed `via MCP`. No link serves the file from then on,
and Qivo erases its contents within 7 days
([Deleted items](guide/how-work-is-organized.md#deleted-items)). Anyone with User or Lead access to the
project may delete any file, not only their own. An id that is not a file of
that task reads `attachment "<id>" not found on QN-<n>`. A description
image goes when the description stops showing it, so `delete_attachment`
refuses one with `this image belongs to the task description; remove it by
taking it out of the description`, and neither upload tool adds one.
When `update_task` rewrites a description, keep every `![alt](att:<id>)`
reference whose image should stay. A description save, from the app or a
tool, that takes out an image's last reference removes the image from the
task at once: it no longer counts toward the 100 attachments and no longer
appears in `attachments`. A save within a day that names it again brings it
back, unless the task has 100 attachments by then, which is refused with
the full-task sentence below. After a day the image is deleted, and Qivo
erases its contents within 7 days after that
([Deleted items](guide/how-work-is-organized.md#deleted-items)). A task
keeps at most the 100 most recently removed images, so the oldest goes at
once when a save removes more. An image that no saved description has named a day after its upload, such as one a
closed browser tab left, is removed by the task's next description save.

A description can only show images attached to its own task.
`create_task` or `update_task` with a description that adds a reference to
any other image, such as one copied from another task, or one deleted
since, is refused with `the description shows an image that is not
attached to this task, such as one from another task; remove it, or upload
the image to this task`.

Uploading a file takes three steps, the same as on REST:

1. `start_attachment_upload` with the task `ref`, the file's `name` (1 to
   255 characters after trimming), its exact `size` in bytes and optionally
   its `content_type`. It needs User or Lead access to the task's project. A task
   holds at most 100 attachments, images in its description included, so a
   full task is refused before any bytes are sent, with `this task already
   has 100 attachments, images in its description included, the most a task
   can have. Remove one first.`, and the confirm checks it again. A `size`
   over the organization's per-file limit (`max_attachment_mb` in `get_me`,
   at most 20 MiB) is refused with `a file must be at most 20 MiB, this
   organization's attachment limit. Attach a smaller file.` The 20 MiB
   ceiling is Qivo's product rule: attachments are for images, PDF files and
   similar documents, and Qivo is not a file store. One user has at most 20
   uploads in progress in an organization, here, over REST and in the app
   together, so a 21st start is refused with `you already have 20 uploads in
   progress, the most one person can have at once. Try again once one has
   finished. An upload that is never finished stops counting an hour after
   it started.` An upload started over MCP counts until confirmation
   or ticket expiry, even if no file was sent. In the app, discarding a
   description draft cancels its pending image upload and frees its place
   once Qivo receives the cancellation. The start request answers
   `{ "ticket": "…uuid…", "upload_url": "…", "expires_at": "…" }`.
2. `POST` the file's bytes, exactly `size` of them, to `upload_url`, with
   the file's type as `Content-Type` and no Authorization header, for example
   `curl -X POST -H "Content-Type: application/pdf" --data-binary @wiring.pdf "<upload_url>"`.
   It answers `{ "storageId": "…" }`.
3. `confirm_attachment_upload` with the `ref`, the `ticket` and that
   `storageId` as `storage_id`. It answers the attachment and writes an
   `attached a file to` activity row signed `via MCP`.

The file goes straight to storage, so it never passes through an MCP call or
the model's context, and the upload URL needs no credential. The ticket and
its upload URL expire after an hour. The upload URL stores one file. While
a `POST` is storing the file, and once it has, another `POST` answers `409`
with `this upload URL has already been used; start a new upload` and stores
nothing. A body of another size than declared answers `400` with `the upload
must be exactly the 48213 bytes declared` and stores nothing, after which
the URL can be tried again, unless, rarely, Qivo could not free it, when it
answers `409` for at most 15 minutes. A `POST` that conflicts with other
`POST`s sent to the same URL at that moment, or that a busy server kept from
finishing in time, answers `503` with `Retry-After: 1` and stores nothing,
so wait and send it again, or, rarely, `409` when Qivo could not free the
URL either. Qivo reads the body in one of
its own request handlers, which stays busy until the file has arrived, for
at most 5 minutes plus a second for every 32 KiB of `size`, and never more
than 8 minutes, so a 20 MiB file needs about 44 KB/s or more. Send large
files a few at a time. A refusal such as
the `409` or the size `400` waits only 5 seconds more for the rest of the
body, so a large upload that is refused can end with the connection closed,
or with a `502` from the hosting front end, instead of the answer. Treat
either like a network error. Once the upload is confirmed,
its URL answers
`404` like an expired one (see [REST attachments](rest-api.md#attachments)
for every answer). Only the user that started
the upload can confirm it, only for the same task, and the file attaches
once. A confirm sent again by the same user for the same task with the same
ticket and `storage_id` after the first one attached the file, for example
because its answer was lost, answers that attachment and changes nothing. A
ticket belongs to the user, not the credential, so a ticket started over MCP
can be confirmed over REST by the same user, and the reverse, and a confirm
sent again on the other surface answers the same attachment. The confirm
follows REST's rules. Any other ticket answers `upload not found or expired;
start a new upload`, whatever file it names, including an expired ticket,
one that never existed, one Qivo deleted and another of the user's confirmed
tickets. A `storage_id` that is not the `storageId` the upload URL answered
is refused with `storage_id must be the
storageId the upload answered`, or with `no file has been sent to this upload
URL; send it there, or start a new upload` before the upload URL has stored
one. If the organization lowered its per-file
limit after the upload started and the file now exceeds it, Qivo deletes the
file, refuses the confirm and spends the ticket. Bytes uploaded but never
confirmed are usually deleted within an hour after their ticket expires.
After a restore of Qivo's database they are kept for up to 7 days first, in
case a later restore needs them, and the rare file that a failed upload
could not clean up waits for Qivo's weekly storage sweep.

Uploading a task attachment needs a client that can send an HTTP request with the file, such
as a coding agent with a shell. Chat assistants that cannot make HTTP
requests can still attach text they write
with `attach_text_file`. It takes the task `ref`, a file `name`, the `text`
and an optional `content_type` (`text/plain; charset=utf-8` by default) and
stores the text as a UTF-8 file in one call. The text may hold at most 256
KiB once encoded, and the organization's per-file limit and the 100
attachments per task apply too, both checked before the text is stored. Longer
text is refused with `text must be at most 256 KiB (262,144 bytes) as UTF-8.
Split it into several files.`
The request body limit of 1 MiB counts the text as JSON escapes it, so text
made mostly of control characters, which JSON writes as six bytes each, can
meet the body limit's `413` first.
A request that is not valid UTF-8 is refused before anything is stored, as
[Request limits and billing](#request-limits-and-billing) describes.
It needs User or Lead access to the task's project like the upload, answers the
attachment and writes the same activity row. A refused call keeps no
file.

### Task activity

`list_task_activity` answers the task's newest history, oldest first, the
rows the task window's **All** filter shows beside the comments
(`list_comments` has those):

```json
[
  {
    "id": "…uuid…", "created_at": "…",
    "actor_id": "…uuid…", "actor_name": "Leo Martins",
    "verb": "changed", "detail": "(status To Do → In Progress), via MCP"
  }
]
```

For a personal agent, `actor_id` and `actor_name` identify the agent.
The optional `actor_personal_owner_id` and `actor_personal_owner_name`
identify its human owner for every task reader, including after retirement
while both profiles exist.

You receive the rows the task window's **All** filter shows you. Every
user, an organization admin as anyone, does not receive a row that names a
project they cannot access, such as where the task was before a move, or
another task they cannot read, such as the other end of a link. An
archived task's history is answered too, by the same rule. `actor_id` and
`actor_name` are `null` once the user who made the change has been removed
from the organization. A task keeps all its activity rows, and an answer
holds at most 500 of them. To read further back, pass the `id` of the first
row as `before`, and repeat until the list is empty. Only an empty list means
there is no earlier history. A `before` that is not the `id` of a row in this
task's history is refused with `before must be the id of a row in this task's
history`. The call reads on past rows you do not receive, and when it cannot
find one you receive before it has read as much as one call may, it is
refused with `too many of this task's changes are hidden from you to read them
at once`. When Qivo cannot finish
checking which projects you can see for the projects a page's rows name, the
call is refused with `Qivo could not finish checking which projects you can
see in one request. Contact support@qivo.io so we can help.` rather than
answering without those rows. Deleting a task for good from Deleted items
deletes its history.

### Workload

`get_workload` answers each person's planned hours per week, as the
Roadmap's Team strip and the planning panel count them, one page of people
at a time:

```json
{
  "next_cursor": "…",
  "week_starts": ["2026-10-12", "2026-10-19"],
  "project": null,
  "hidden": "counted",
  "people": [
    {
      "id": "…uuid…", "name": "Leo Martins", "org_role": "user", "kind": "person",
      "active": true, "plannable_hours": 32, "status": "ok",
      "hours": [30, 22], "hidden_hours": [4, 0]
    }
  ]
}
```

- `from_week` is any day of the first week (`YYYY-MM-DD`), by default the
  current week. Weeks begin on the organization's `week_start` from
  `get_me`. `weeks` is 1 to 52, 8 by default. A window with a week that
  starts before 0000-01-01 or after 9999-12-31 is refused with `the workload
  window must fall within the years 0000 to 9999`.
- `project` (number, key or uuid) limits the hours to that project and its
  sub-projects; `project` names it in the result.
- `hours[i]` is the week starting `week_starts[i]`, rounded to a tenth. A
  task counts toward its owner (the reviewer while it is In Review with one,
  else the assignee) when it is scheduled, not Done, not paused, has
  remaining hours and is not archived. Its remaining hours spread evenly from
  the week of its `remaining_set_at`, or its start week if later, through its
  end week.
- Compare `hours` with `plannable_hours`. An organization agent's is `null`
  because it has no weekly limit. Work delegated to a personal agent uses
  the human owner's capacity.
- Organization admins and Standard users also receive the hours of projects
  they cannot see, in `hours` and `hidden_hours`, without naming the task or
  project, and `hidden` is `counted`. `hidden_hours` is the part of `hours`
  from those projects, so do not add the two. Viewers and guests receive
  only work they can see or own, and `hidden` is `own_only`, so another
  person's hours are not their whole workload. With `project`,
  `hidden_hours` is all zeros.
- A person's `status` is `ok`, or `unavailable` with `hours` and
  `hidden_hours` set to `null` when their open work is too large to read in
  one call. That is more than 2,000 open tasks, scheduled tasks in more than
  200 live projects or more than 500 scheduled tasks to check for subtasks,
  or where checking which of those projects you can see, or the first person
  of a page alone, does not fit in one call. Never read `unavailable` as free
  time. With `project` a person can be unavailable because of open work
  outside it.
- `people` lists every active person and organization agent, any inactive one with hours
  in the window, and any inactive one whose hours are `unavailable`, in name
  order, ignoring case and accents, then by id.
- A page holds at most `limit` people, 50 by default and 1 to 200. Pass
  `next_cursor` back as `cursor` until it is `null`. A page can hold fewer
  than `limit` people, or none, while `next_cursor` is set, because it ends
  before a person whose open work does not fit beside the people before
  them, who opens the next page. Only a `null` `next_cursor` ends the list,
  and `limit` may change from one page to the next. A guest's or Viewer's
  page holds at most one person, so where a page ends never depends on work
  they cannot see; an inactive person without hours costs them a page that
  lists nobody.
- A cursor works only for the organization, user, project and window it
  came from, also on REST's `GET /v1/workload`. Another `weeks`, or a
  `from_week` in another week, starts a new list, so pass `from_week` while
  you page. Without it a page asked for after the week turns in UTC refuses
  the cursor. Pages are not a snapshot, so a person added or renamed while
  you page lands where their name puts them.
- The paged list omits personal agents. A person and their agents can look
  up any of their active agents directly with `person`. For a personal
  agent, `person: "me"` identifies the agent and shows no separate
  workload. Use `user.personal_owner_id` from `get_me` for the person's hours.
- `person` (a user id from `list_users`, or `me` for the user you act as)
  answers that person alone with
  `next_cursor` `null`, also when they are inactive and have no hours. It
  takes `project`, ignores `limit` and `offset`, and refuses `cursor`. An id
  that is not a user of the organization is refused with `person "<id>" not
  found`.
- Qivo refuses a `limit` outside 1 to 200 (`limit must be a whole number of
  people from 1 to 200.`), an `offset` other than `0` (`offset does not
  apply to workload; pass next_cursor as cursor`), a cursor of another list
  or a changed one (`cursor must be the next_cursor of an earlier page`),
  `cursor` with `person` (`cursor does not apply with person`), and a page
  before Qivo has prepared the organization's names for name order (`this
  list cannot be read until this organization's names are ready; try again
  in a few minutes`). The tool's schema refuses a `limit` or `offset` that is
  not a whole number before the call reaches Qivo.

### Comments, inbox and following

`list_comments` answers a task's newest comments, oldest first in the order
they were posted. It holds at most `limit` comments (50 by default and at
most), and fewer when they are long, because one call reads at most about 8
MiB of comments. To read further back, pass the `id` of the first comment in
the result as `before`, and repeat until the result is an empty list. Only
an empty list means there are no earlier comments. A `limit` that is not a
whole number from 1 to 50 is refused with `limit must be a whole number of
comments from 1 to 50.`, and a `before` that is not the id of a comment on
this task with `before must be the id of a comment on this task`.

If a personal agent wrote a comment, `author_id` and `author_name` identify
the agent. The optional `author_personal_owner_id` and
`author_personal_owner_name` identify its owner. A personal agent edit adds
`edited_by_personal_owner_id` and `edited_by_personal_owner_name`. All task
readers see this attribution, including after retirement while both
profiles exist. `add_comment` returns only `id`, `task` and `created_at`.

`update_comment` and `delete_comment` take the comment's `id` from
`list_comments`. As in the app, the comment's author may edit or delete it,
and so may a lead of the task's project, an organization admin only as its
lead; anyone else is refused with `only the author or a project lead can
edit this comment` (or `delete`). A comment on a task you cannot read reads
`comment "<id>" not found (or not visible to you)`, like an unknown one. The
new body is trimmed and may not be blank. Sending the text the comment
already has changes nothing, and the result's `changed` says so. An edit
records `edited_at` and `edited_by_id`. Only new mentions in an edit can
trigger a follow or a notification. Neither tool writes an activity row or a
task event.

Comment bodies, like task descriptions, hold at most 20,000 characters,
counted as UTF-16 code units (JavaScript string length) after trimming, so
most emoji count as two, and the server refuses a longer one with `a comment
must be at most 20,000 characters. Formatting counts too. Shorten it.`, as
for REST and the app.

A task holds at most **1,000 comments**, counted across every author and
every way of posting: the app, REST, MCP and archive reasons. `add_comment`
on a task that already has 1,000 or more is refused with `this task has
reached 1,000 comments, the most a task can have. Ask a project lead to
delete comments until it has fewer than 1,000, then post again.` Only a
comment's author or a lead of the task's project can delete it. A task that
held more than 1,000
before the limit keeps them all and takes no new comment until deletes bring
it under 1,000. Each comment deleted frees one place, and editing a comment
changes nothing. A delete that is refused, or of a comment already gone,
frees nothing.

You may post at most **60 comments on one task in any 60 seconds** of server
time, shared by every credential of yours, the app and REST, archive
reasons included. Each post stops counting 60 seconds after it was saved; a
deleted comment still counts until then. Past the allowance `add_comment` is
refused with a sentence that names the wait, such as `too many comments on
this task, at most 60 in any 60 seconds from one person or agent. Try again
in 42 seconds.` Other authors, and your posts on other tasks, are not
affected. Waiting does not promise that the task still has room then.

A task stored before Qivo counted comments is counted when someone first
posts on it. A thread too long to count in that call, more than about
1.5 MiB of comments, is refused with `Qivo is still counting this task's
comments. Try again in 60 seconds.`, and the comment is not saved. That
refusal starts the count in the background, which takes seconds for most
threads, so the same call sent after the wait passes. Each of these
refusals saves nothing, so the same call can be sent again later, and each
still counts as an API call (see [Request limits and
billing](#request-limits-and-billing)).

`set_following` follows a task (`following: true`) or stops following it.
Following needs only read access to the task, and the result's `changed`
is `false` when nothing changed. Following makes you eligible for updates
about the task. Qivo also makes you follow a task when you are assigned or
handed it, mentioned on it or comment on it. You can change only your own
follow; in the app's Followers list, the lead of the task's project, or an
organization admin who can see the task, adds or removes other followers.
Follower lists omit other people's personal agents.
Following a task that has 100 followers or more, when you do not follow it
yet, is refused with `this task has 100 followers or more. Following it, and
adding a follower, work only while it has fewer than 100.`, and a comment or
a mention there adds no follower, though the
mention can still notify. Qivo still makes the people a task is assigned or
handed to follow it, so a task can have more than 100.
A comment or description can mention at most 100 distinct people. A tool
call whose text mentions more is refused with `a text can mention at most
100 people. Remove some mentions and save again.` and saves nothing.

`list_inbox` reads only the caller's Inbox. A person's **My settings →
Preferences → Notifications** choices apply to updates made through REST
and MCP too. By default the Inbox receives mentions and
`Ready for your review` messages, even from the recipient's personal agents.

**Tasks assigned by others or handed back to you** is on by default for
Inbox. It covers assignments from other people, their personal agents and
organization agents, plus work handed back after review, even by the
recipient's own personal agents. **Tasks assigned to you by your agents**
covers assignments by the recipient's own personal agents at task creation
or later. It is off by default for both Inbox and Email. The assignee
still follows the task.

**Comments from others on tasks you follow** covers new comments from
other people, their personal agents and organization agents. It is on
by default for Inbox. **Comments from your agents on tasks you follow**
is a separate choice for new comments from the recipient's own personal
agents. It is off by default for both Inbox and Email.

**Tasks you follow marked Done** covers a change to `done`. It is off by
default for both Inbox and Email, even for people who already receive
status updates. **Other status changes on tasks you follow** covers moves
to any other status, including reopening a task. Creating a task in any
status and recalculating a parent's progress from its subtasks trigger
neither setting.
Both status settings and **Other changes on tasks you follow** are
independent, opt-in choices that exclude edits by the recipient's own
personal agents. Moving a task with a reviewer from `review` to `done`
still hands it back to the assignee. If both updates reach the
assignee's Inbox, they appear in one message.

Email is independent and off by default. Email-only updates create no
Inbox message. Changing these choices leaves existing messages unchanged.
Credentials acting as a person read that person's Inbox. Agents have no
notification preferences and never receive email. Eligible agents receive
all kinds of updates on tasks they follow. Viewer and Inactive agents
receive no new messages.

A personal agent receives
delegated assignments and review hand-offs in its own Inbox, available
only through REST and MCP. Reading or clearing it leaves its owner's Inbox
unchanged. A mention or assignment does not start the agent.

`list_inbox` answers one page at
a time, the cursor first, one item per task, latest activity first. A page
with one item:

```json
{
  "next_cursor": "…",
  "items": [
    {
      "task": { "id": "…uuid…", "key": "QN-3", "title": "Fix hinge tolerance", "status": "progress" },
      "unread_count": 1,
      "dropped_count": 0,
      "latest_at": "2026-10-14T09:12:03.000Z",
      "snoozed_until": null,
      "messages": [
        {
          "id": "…uuid…", "kind": "comment", "detail": "New comment",
          "actor_id": "…uuid…", "actor_name": "Priya Patel",
          "created_at": "2026-10-14T09:12:03.000Z", "read_at": null
        }
      ]
    }
  ]
}
```

`task` is the task as it is now, its current title included. As in the app,
items are listed only for active tasks you can read in active projects.
If you lose access to a task, its messages disappear from the list.
Any that remain reappear when access returns.

Archiving or deleting a task permanently removes all its Inbox messages
for every recipient, including unread and snoozed messages. This applies
to automatic archives, subtasks archived or deleted with a task and all
tasks in an archived or deleted project or sub-project. The items
disappear immediately. Qivo deletes the messages in batches in the
background. Restoring the task or project before cleanup ends never
brings them back. Archiving sends no Inbox message, and Qivo delivers
no task notifications while the task or its project is archived.

Restoring a single task to active work from the archive or Deleted items
can send a new `Restored` message to other followers who receive
**Other changes on tasks you follow**. Parents restored with a subtask
send no `Restored` message. Restoring a project or restoring several
items at once from Deleted items sends none.

`messages` holds every message of the item, oldest first.
`kind` is `mention`, `comment` or `change`, `detail` is the line the app
shows, and `actor_name` is the name of the person or agent of your
organization who caused it, or `null`. When a personal agent sends the
message, `actor_personal_owner_id` and `actor_personal_owner_name` identify
its human owner. `latest_at` is the newest message's
time, or the end of a snooze when that is later, and orders the list,
newest first. Items with the same `latest_at` come in descending order of
their task's `id`. Snoozed items are left out unless `include_snoozed` is
`true`, and `unread_only` keeps the items with an unread message. Both apply
before the page is cut. An
item keeps at most 50 unread messages. When more arrive, Qivo drops the
oldest unread ones but keeps the item's first unread message and the newest
message of each `kind`. Email delivery has no effect on which messages
stay. Dropping a message to make room leaves any pending email eligible.
On a task with many followers Qivo applies the limit moments
after the arrival, so an item can briefly hold one more. The item's
`dropped_count` says how many it dropped, until the item is read, and the
app's **Inbox** shows it as **N earlier updates on this task are not
listed**. The task's comments and history still hold what those messages
announced. On a task with more than 128 followers, Qivo checks the first
128 for updates at once and the rest moments later. Delivery can also
take longer when many of the people a write mentions or notifies
have snoozed a long thread about the task, because each message wakes
theirs. Inbox messages about a roadmap save, an access removal or the
active subtasks a task delete detaches arrive moments after the change.

A page holds at most `limit` items, 50 by default and 1 to 200. Pass
`next_cursor` back unchanged as `cursor` for the next page, with the same
`unread_only` and `include_snoozed`, and stop when it is `null`. A page can
hold fewer than `limit` items, or none, while `next_cursor` is set, because
each page reads a bounded amount however large the inbox is, the items
about tasks it does not list included. A short or empty page is never the
end of the inbox. Only a `null` `next_cursor` is. `limit` may change from
one page to the next. A cursor works only for the organization, caller and
filters it came from, on MCP and REST alike, so a `next_cursor` from
`list_inbox` continues `GET /v1/inbox`. Pages are not a snapshot. An item
that gets a new message, wakes from a snooze or, with `unread_only`, is
read while you page moves, so a page may miss it or show it again; start
again from the first page to see the inbox as it is. An item about a task
that a large move took into a project you can read shows moments after the
move.

These calls are refused, checked in this order:

- `limit` that is not a whole number from 1 to 200: `limit must be a whole
  number of items from 1 to 200.` A `limit` that is not a whole number is
  refused by the schema first, and so is an `offset` that is not one, or an
  `unread_only` or `include_snoozed` that is not `true` or `false`.
- `offset` other than `0`: `offset does not apply to inbox items; pass
  next_cursor as cursor`
- a `cursor` that is not the `next_cursor` of an earlier page of the same
  list, an empty one included: `cursor must be the next_cursor of an
  earlier page`
- an inbox Qivo has not finished preparing: `your inbox cannot be read
  until Qivo has finished preparing it. Try again in a few minutes, or
  contact support@qivo.io if it stays so.`
- a check of which projects you can see that a fixed limit of one request
  stopped: `Qivo could not finish checking which projects you can see in
  one request. Contact support@qivo.io so we can help.` Only a person far
  past the sizes Qivo is built for, such as one in hundreds of teams, meets
  it.

Marking items read keeps only each item's latest message, so `update_inbox`
with `action: "read"` and `all: true`, repeated while `has_more` is `true`,
shrinks the inbox.

Until November 2026 `list_inbox` answered `{items, truncated}`, read at
most 500 unread and 500 read messages and paged with `offset`. Code that
read `items` now reads the first page and must follow `next_cursor` until
it is `null`.

`update_inbox` applies `action` to your items about `tasks`, at most 100
task refs per call with repeats counted (a longer list is refused with
`tasks must name at most 100 tasks per call. Send the rest in another
call.`), or with `all: true` to every item:

- `read` marks the items read and, like opening an item in the app, keeps
  only each item's latest message. With `all`, it marks every item read
  except snoozed ones, and the result adds `before`, a number. Pass it back
  unchanged as `before` on each later call, so messages that arrive
  meanwhile stay unread. `before` with `tasks` or another action is
  refused.
- `unread` marks the items unread again.
- `remove` removes the items. With `all`, it removes every read message
  except snoozed ones and leaves unread messages alone.
- `snooze` hides the items until `until`, an ISO date-time in the future and
  at most 366 days ahead, and marks them unread, so they return bold.
  `until: null` brings snoozed items back now. A new Inbox message about
  the task also brings its item back.

When you act for a person, marking an item read, removing it or snoozing
it cancels pending email for the updates the action covers. This also
applies to each completed batch of `read` with `all`. Marking the item
unread or ending the snooze leaves that email canceled. Updates the
person chose for email alone stay eligible and do not end a snooze.

The result is `{ "action": "read", "tasks": ["QN-3"], "has_more": false }`,
where `tasks` lists the items the call changed. With `all`, each call
changes up to 160 messages; repeat it while `has_more` is `true`. Like the
app's bulk actions, `all` also reaches messages about tasks that are not
listed, including messages awaiting deletion after an archive and messages
about tasks you can no longer read. The result names only tasks you can
read. Qivo checks your access to each affected project.
Where a fixed limit of one request stops that
check, the call is refused with `Qivo could not finish checking which
projects you can see in one request. Contact support@qivo.io so we can
help.`, and nothing changes. A task ref you cannot read refuses the whole call
with `task "<ref>" not found (or not visible to you)`. Naming neither or
both of `tasks` and `all`, `all` with `unread` or `snooze`, `until` on
another action and `snooze` without `until` are refused.

`unread` and `snooze`, with a date or `null`, refuse a task that is archived
or in an archived project. The refusal names the task:
`QN-3 is archived and must be restored first`,
`QN-3 is in an archived project, which must be restored first` or
`QN-3 and its project are archived and must be restored first`. One such
task refuses the whole call, even when you hold no messages about it, and
nothing changes. A task ref you cannot read is refused first, as above.
`read` and `remove` still work on messages awaiting deletion.

The nightly cleanup removes read messages after your retention period, which
a person sets in the app. An agent has no settings page, so its read
messages are removed after 7 days. Unread messages are never removed by it.

Personal agents need an eligible owner to receive messages. Of the
organization agents, only active Standard users receive them. A Viewer agent
and an Inactive one cannot mark messages read or remove them, so Qivo sends
them no messages and does not make them followers, whether by a mention, a
comment, an assignment or a project lead. Messages they already hold stay. A
Viewer agent can still read them with `list_inbox`, and both receive new ones
again once the agent is an active Standard user.

### Import attribution

Task results from `list_tasks` and `get_task` expose Reporter
(`reporter_id`/`reporter_name`), Assignee (`assignee_id`/`assignee_name`) and
Reviewer (`reviewer_id`/`reviewer_name`).
The reporter is fixed at creation; task results contain no separate creator
fields. The activity trail still records the authenticated user who actually
performed each operation.

For an import, resolve the destination project first, page
`list_project_users` for that project until its `next_cursor` is `null`,
and map source identities only to IDs returned by that tool. Then pass the mapped ID as `reporter_id` to
`create_task`. A source name, email address, or external-system user ID is
never accepted in a Qivo user field. Omitting `reporter_id` uses the
credential's user, or the human owner if a personal agent creates the task.
A personal agent cannot be the reporter. An explicit `null` is
refused. Apart from [personal agent delegation](#personal-agent-delegation),
the same project-visibility rule applies to `assignee_id`, with the
additional requirement that its roster row says `assignable: true`: active
with effective User or Lead access, including inherited team/parent
access and the organization Viewer ceiling. Existing assignments survive a
permission downgrade, an account marked **Inactive** and updates that omit
`assignee_id`. Resubmitting the current person or organization agent
passes even when that user is no longer eligible, as in the app,
unless the same call moves the task, which checks that person against the
destination. Only the human owner can take delegated work back by
selecting their own ID. Another caller resubmitting that person's ID
keeps the delegation. Any new assignee must be eligible.
`reviewer_id` follows the same rule, including delegation, and `null`
clears it. The refusal sentences are the assignee's,
except that the one about project access ends `to review work`. A reviewer may be
the same user as the assignee. `assignee_id` and `reviewer_id` also take
`me`, the user the credential acts as, under the same rules; `reporter_id`
does not.
The browser always uses its signed-in user as reporter and never offers a
reporter picker.

`update_task` does not accept `reporter_id`. Supplying it returns an
`isError: true` input-validation result containing
`reporter_id is set when a task is created and cannot be changed`; the entire
update is refused, including any other fields in that call.

Tasks with active subtasks are groups. `list_tasks` and `get_task` include
`is_group: true`; their stored `status` is dormant and must not be displayed
or counted as their own workflow status. Status filters exclude groups.
`update_task` with `status` on a group refuses with
`status cannot be set on a task with subtasks, so update its subtasks instead`.
An active task counts its active subtasks, and when the last one is
detached, deleted or archived, the task resumes its saved status. Archiving
or restoring a project changes no task's group. Archived parents retain
`is_group: true` while they have attached subtasks. A group has no reviewer of its own:
setting a new non-null `reviewer_id` on one refuses with `a task with
subtasks has no reviewer of its own; set reviewers on its subtasks`, while
clearing one always passes.

While a task is in `review` with a reviewer set, it is the reviewer's task:
the app counts its remaining hours against the reviewer's week and shows the
reviewer as its owner. In every other status the assignee owns it.

The hours field on tasks is `remaining_hours` — named `estimate_hours` until
2026-07-17 (0063; it now means hours of work *left*). The old name is no
longer in the `create_task`/`update_task` schemas. A client still sending
`estimate_hours` is refused with `Unrecognized key`, and the call changes
nothing. Update the client. A task **with
active subtasks** has no remaining hours of its own (0066; archived
subtasks stopped counting in 0070). `update_task` with a non-null
`remaining_hours` for one is refused with `remaining_hours cannot be set on a
task with subtasks, because it is the sum of their remaining hours`. `null`
passes as a no-op. The hours live on the
subtasks, and the app shows the parent's value as the sum over its unfinished
subtasks; such tasks read back `remaining_hours: null` and
`remaining_set_at: null`, also while they still store hours of their own
from before their subtasks counted.

Tasks also read back `remaining_set_at` (0072) — the server-stamped moment
`remaining_hours` was last saved. Remaining hours are a measurement, and the
app's planning math anchors on when they were taken. The stamp moves when the
value genuinely *changes* (re-sending the same number is a no-op there) and
when the task enters `review` and takes the review time (below), not when
the task moves to another sub-project. It clears together with the hours and cannot be written over
MCP. It is not in any tool schema, so a call
that sends it is refused like any unknown argument.

A task that enters `review`, created there or moved there, gets its project's
review time as `remaining_hours`. That is `effective_review_hours` in
`get_project`, 2 hours unless a lead sets another in the app or with
`update_project` (see [Projects, access and
milestones](#projects-access-and-milestones)). The task gets a fresh
`remaining_set_at` even when the hours are unchanged. A non-null
`remaining_hours` in the same call wins, and moves the stamp only if it
changes the value; `null` or no value takes the review time. Leaving `review` keeps whatever is left, and a call that stays in
`review` changes nothing. `update_task` does not add `remaining_hours` to
`updated` for this; read the task back to see it.

Archived tasks (0070) are a separate axis from `status`: they leave the
default `list_tasks` result (`archived: true` with `project` pages them, see
[Task results](#task-results)), stop counting as workload, and in the app live
on the Archived tasks page. A nightly sweep archives tasks that have been `done`
for 30 days. Restoring a still-`done` task restarts its
auto-archive clock (0071), so a restore holds for the full threshold. A move
to another sub-project restarts it too, for the task and each subtask that
moves with it.
`create_task` rejects `archived` outright, because tasks are created
active. The schema declares the key so that the refusal names the fix,
rather than a bare unknown key.
In the app, archiving unfinished work requires a written reason, stored as a
comment. `update_task { archived: true }` does not require one, but
`archive_reason` in the same call posts it the same way, as your comment at
the moment of the archive. It is posted only when the call archives the
task, so not for a task that is already archived, and a blank reason posts
nothing. `archive_reason` without `archived: true` is refused. It is at most
500 characters after trimming, the same limit as the app's delete reason, and
a longer one is refused with `an archive reason must be at most 500
characters. Shorten it.` before the call changes anything, also for a task that is
already archived. The reason is a comment, so it needs room under the
comment limits (see [Comments, inbox and
following](#comments-inbox-and-following)). On a task with 1,000 comments or
more, past your 60 comments in 60 seconds there, or while Qivo counts its
comments, the call archives nothing, changes no other field and is refused
with the limit's sentence, which says that the task was not archived and
what to do, such as archiving without a reason or asking a project lead to
delete comments. The same call without `archive_reason` archives the task,
because it posts nothing.

Archived **projects** (0106) are the same idea one altitude up, and a
separate axis again. A project that has been put away in the app keeps
everything it had, but it is not part of the working set: it is absent from
`list_projects` unless you pass `archived: true`, its tasks are absent from
`list_tasks` unless `project` names it, and `create_task` into one is
refused with a sentence naming the project to restore. Naming a LIVE project
asks for it as it stands, so a sub-project archived out of it stays out;
naming an archived one asks for it as it was put away, and everything under
it comes. A project lead archives or restores a project with `update_project`
(`archived: true` or `false`), as in the project's settings in the app, and
REST does the same with `PATCH /v1/projects/{ref}`.

Task descriptions and comments accept [Markdown](./guide/the-task-window.md#the-discussion-column).
Use pipe tables with a header and separator row, two spaces per nested
list level, `- [ ]` or `- [x]` for checklist items and `---` for a divider.
Top-level lists can start with up to three spaces. Use `0.` to start at
zero or repeat `1.` for automatic numbering. A jump in numbering starts
a new list at that number. To restart at 1 under the same parent, switch
from `1.` to `1)` or back. Repeating the same marker continues the list.
Lists and collapsible sections each support 12 levels of nesting.
Wrap a passage in `<details>` and `</details>` with a
`<summary>Title</summary>` at the start. The app collapses these sections
and, by default, fenced code blocks. A task ID such as `QN-123` in text
links to that task in the same organization. It creates no dependency.
Web addresses starting with `https://` or `http://` become links. The link
includes paired parentheses, paths such as `/c++/ref` and query parameters
such as `?filter[status]=open`. Bold, italic, strikethrough and inline
code can follow an address without a space. Use an explicit link to
show where the address ends, as in `[Ref](https://example.org/ref)**new**`,
or to keep formatting characters in the address, as in
`[Logs](https://logs.example/search?q=*timeout*)`.
In a link label, square brackets inside inline code are literal, as in
``[Match `]` in a pattern](https://example.org/ref)``.
To show a literal backtick in a link label, escape it with a backslash,
as in ``[a\`b](https://example.org/ref)``.

Qivo treats `++` and `++++` as literal text, including in web addresses.
Saved text such as `++word++` shows all four plus signs. A line that
begins with a single `+` and a space starts a bulleted list.
Outside code, `C\+\+` and `C\++` both display as `C++`, and `\<` displays
a literal `<`. Use inline code for paths such as `C:\Users\<name>\AppData`
to keep every backslash visible.

**Mentions (0074/0075/0114).** Use `@[Display Name](user:<profile uuid>)`
in a description or comment to mention someone who can see the task. The
label cannot contain square brackets. Plain `@Name` and mentions inside
code spans or fenced blocks are only text.

Only the owner and their personal agents can direct mentions to those
agents. One can ask another to check a task with `add_comment`. Use the
task's `ref` and Finch's actual `id` from `personal_agents` in `get_me`.

```json
{"ref":"QN-42","body":"@[Finch](user:f62e279a-4342-46c8-a0cc-c89aa5b62a6d) Please check the totals."}
```

A personal agent can mention its owner using `user.personal_owner_id`.
The owner's mention preferences apply even if they don't follow the task
or have turned off comments from their agents. If a new comment mentions
a person who already follows the task, either their mention setting or
the comment setting for that author can notify them. They receive the
update at most once per channel. For a mention added in an edit, only
the mention setting applies. The caller never gets a message for its
own action.

Being @mentioned or leaving a comment makes you follow as well, unless
the task already has 100 followers or more. Whoever a task passes to
starts following it too. That includes the reviewer when the task enters
`review` with a reviewer set (or a reviewer is set while it is there), and
the assignee when it leaves `review` again or loses its reviewer there. A reviewer set
in any other status does not follow yet.

Following a task yourself is `set_following`, and you read and clear what
arrives with `list_inbox` and `update_inbox` (see [Comments, inbox and
following](#comments-inbox-and-following)). No tool reads or changes anybody
else's inbox or follows; theirs change only through the messages and
follows described above. Qivo handles notifications on the server.
Unknown/out-of-org uuids, users without visibility into the project and
agents that receive no inbox messages (Viewer or Inactive agents) are
silently skipped. A follower who loses access to the task's project
receives no messages about it while the access is gone, and receives them
again if it returns. They stay among the task's `followers` meanwhile.

Tool errors are readable sentences ("not found (or not visible to you)",
"your account has no write access to that project") — a denial by the access
layer looks like the object not existing, matching the app.

## Implementation notes

- Hand-rolled stateless JSON-RPC over one POST route — a Convex HTTP action
  (`convex/machine/mcp.ts`), no MCP SDK. Qivo resolves the credential before
  dispatch. Each tool checks the caller's profile, access and the owner's
  current sign-in requirement in its own transaction. OAuth also rechecks
  the live grant and scopes before each call. A writing tool refuses a
  read-only credential first.
  `get_me` also takes the credential row that authenticated
  the request, and shares its read with REST's `GET /v1/me`. For an uploaded
  picture, `set_my_picture` checks access before decoding the file, then
  checks access and the picture version when saving it. Ref resolution, the rules a write must satisfy, the write
  and its activity trail all run in one transaction. What the surface file itself holds is the MCP grammar: the
  two protocol legs, the header rules, tool names, schemas and transport.
  The verbs and the sentences a refusal is phrased in live in the shared
  model layer the REST API and the app run on too, so the surfaces cannot
  drift apart again.
- `convex/tests/mcp.test.ts` pins the tool catalogue and response bytes on both
  protocol legs by SHA-256 — changing a tool description is a deliberate act
  that fails a test, never drift.
- The bearer is an OAuth `qvo_` access token, a `qvt_` token or a `qva_` agent
  key; the HTTP action is the authenticator. A `401` carries
  `WWW-Authenticate: Bearer` with protected-resource metadata and
  `qivo:read qivo:write offline_access` scope guidance. Existing manual
  credentials keep three refusal sentences:
  `missing credential (Authorization: Bearer qvt_… or qva_…)`,
  `unknown, revoked or deactivated agent key` and
  `unknown, expired or revoked MCP token`. They deliberately do not disclose
  the credential's exact state. The one exception is an organization whose
  deletion has begun, which a credential of that organization that would
  otherwise work hears as a `403` with `this organization is being deleted`.
- Any verb but POST and the CORS preflight answers `405` with `Allow: POST,
  OPTIONS` and the body `stateless MCP server, which takes JSON-RPC by POST only`, before
  any authentication or work: an old client probing for the removed GET
  stream costs nothing.
- **Numbers are numbers.** `remaining_hours` is a finite JSON number from
  0 that rounds to at most 99,999.9, rounded to one decimal place (or `null`
  to clear), the same limit REST and the app use. So `99999.94` saves
  `99999.9`. Any other number, numeric overflow such as `1e309` included,
  is refused with `remaining hours must be a number from 0 to 99,999.9.
  Enter a number in that range.`, before anything is compared. Task dates are real calendar days in `YYYY-MM-DD`
  form (or `null` to clear), so impossible dates are refused instead of
  rolling into the next month. Timestamps are full ISO strings.
  `plannable_hours` is integer-or-null — for an agent it is `null` (0103),
  the absence of a weekly capacity, not a small one.
- Conformance runs twice: `convex/tests/mcp.test.ts` (part of
  `npx vitest run`) pins the in-repo dispatch, and
  `tests/contract/mcp.test.mts` (`npm run test:contract`) replays its
  byte-stable subset over the real wire against a running deployment.
