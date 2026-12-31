**Organization → Project → Sub-project → Task**.

- An **organization** owns its users, seats, labels and shared settings,
  including date format, calendar-week rules and attachment size limits.
- A **team** groups people for project sharing. Adding or removing a member
  updates their inherited access. A team **leader** manages membership.
  Share teams with projects or individual sub-projects ([Project access](./who-sees-what-the-access-model.md)). Weekly
  capacity belongs to each person ([Planning hours](./organization-and-team-settings.md#planning-hours-and-teams)); delay tracking and archiving belong
  to projects.
- A **project** combines sub-projects in one Board and Roadmap. It has a
  **lead** and can be shared with teams and individuals. Its sub-projects
  inherit that access.
- A **sub-project** has its own lead and Board and contains tasks. Add a
  sub-project before creating tasks in a new project.

## The task

Tasks have these fields:

- **Status**. Backlog, To Do, In Progress, In Review or Done. A task with
  active subtasks acts as a group. Its own status is hidden; progress and
  completion come from descendants without active subtasks. Removing or
  archiving the last active subtask, or giving it another parent, restores
  the parent's previous status. To Do, In Progress and In Review tasks can
  also be paused.
- **Priority**. Urgent, High, Medium or Low.
- **Assignee**. One active person or agent, or **Unassigned**. New selections
  need **User** or **Lead** project access, including inherited access.
  Organization Viewers ([User roles](./administration-guard-rails-and-the-demo.md#four-ways-to-be-a-user)), people with only Viewer access and users marked
  **Inactive** cannot be selected. Reducing access to Viewer keeps existing
  assignments but prevents new ones. Removing someone's access while they
  hold open tasks asks whether to keep them as Viewer or reassign the tasks
  ([Project access](./who-sees-what-the-access-model.md)).
- **Reviewer**. An optional person or agent who meets the Assignee rules and
  may also be the assignee. While a task is **In Review** with a reviewer,
  that reviewer owns its work for My view, Team sync, filters, assignee
  lanes, workload, planning and delay projections. Task portraits show
  the reviewer, who also starts following the task ([Your inbox](./working-together.md#your-inbox)). Otherwise, the
  assignee owns it. Grouping parents have no reviewer of their own; set
  reviewers on their subtasks. You can delegate either role to a
  [personal agent](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents).
  You keep the workload and the agent gets the hand-off in its own Inbox.
  [Team sync](./planning-against-real-capacity.md#team-sync) skips the task
  while the current owner's role is delegated.
- **Reporter**. The person or organization agent credited with reporting
  the task. The app sets this to the signed-in user. A task created by a
  personal agent defaults to its owner as reporter. REST and MCP can name another
  user in the task's organization who can see its project, including a
  Viewer or a user marked **Inactive**. Reporting grants no access and sends no
  notification. The reporter cannot be changed or cleared afterward, except
  when their profile is removed from the organization. Moving the task or
  losing project access does not change it.
- **Remaining**. Hours of work left, from 0 to 99,999.9, saved to one decimal
  place.
  Qivo uses the time of the estimate, or the planned start if later, to
  project progress ([Delay status](./will-it-be-ready-in-time-the-delay-status.md)). Empty means unestimated and displays “—”; **0**
  means no work remains. Gaining a first subtask clears the parent's own
  estimate. The parent then shows the total of its unfinished subtasks,
  marked **Σ**. Done subtasks and linked tasks do not count. The task window
  says **Unknown** when it cannot read every subtask. After the last active
  subtask leaves, the field
  becomes editable and starts empty. Entering **In Review** replaces
  Remaining with the project's review time, 2 h by default. A REST or MCP
  update that supplies remaining hours with that status change keeps the
  supplied value. Leaving In Review keeps the current estimate.
- **Due date**. The latest day the task should finish. Qivo accepts only real
  calendar dates. The today marker and overdue checks refresh at local
  midnight and when you return to a sleeping tab, without changing plan dates.
- **Planned period**. Start and end weeks on the Roadmap. Planning uses whole
  weeks ([The Roadmap](./the-roadmap.md)). A task with active subtasks takes
  its planned period from them, from the earliest start to the latest end of
  the scheduled subtasks. Its own saved dates are hidden and cannot be
  edited. Removing or archiving the last active subtask, or giving
  it another parent, restores them.
- **Paused**. Choose **Pause** in the Status menu to hold work without
  changing its status. Choose **Resume** there, or use the adjacent play
  button on wider screens, to resume it. Paused tasks show an amber mark and
  a hatched Roadmap bar. Their hours do not count toward the owner's load,
  auto-fit or other tasks' delay projections until they resume ([Delay projections](./will-it-be-ready-in-time-the-delay-status.md#how-the-projection-works), [Planning against capacity](./planning-against-real-capacity.md)).
  Add a comment to explain the pause. Backlog and Done cannot be paused;
  moving a paused task to either status resumes it. A task with active
  subtasks shows no pause of its own; pause its subtasks instead. REST and
  MCP use the same `paused` flag.
- **Labels**, a rich-text **description**, **attachments**, **comments**, a
  **parent**, **subtasks** and task **links**. A subtask stays in its
  parent's own sub-project. A task has one level of
  subtasks, at most 100 active ones, and archived subtasks do not count
  ([The details column](./the-task-window.md#the-details-column)). Links can mean “blocks”, “is
  blocked by” or “relates to” and may span projects and teams. You see a link
  only if you can access both tasks. Description
  edits appear in the activity feed with before/after excerpts.

Moving a task requires its assignee and reviewer to be eligible in the
destination. Clear or change either person first if they cannot edit that
project or are **Inactive**. For a grouping parent, an ineligible reviewer
saved before it gained subtasks is cleared instead of preventing the move.
A move to another sub-project takes the task's subtasks along, and a subtask
moved there stops being a subtask of its parent ([Moving a task](./the-task-window.md#moving-a-task)).
Removing a person from the organization clears their assignments and reviewer
roles. Qivo clears open tasks at once, or shortly after for someone with
hundreds of them, and archived tasks within a few minutes.

## Creating a task

Open a sub-project and select **+** in a Board column, even for the first
task. On a project's Board, use the sub-project heading's **+**. A project
with just one sub-project also offers **+** in its columns. If that project
has no tasks and no filter other than **Focus** is on, its Board offers
**New task** instead. The empty Overview of a sub-project or a project with
one sub-project offers **New task** too.

These controls appear only where you can add tasks. The window names
the sub-project under its project's name and never asks for another.
Enter a required **Title**, then select **Create** or press Enter. Qivo
opens the new task so you can add its other details.

**Create** turns on once Qivo has checked that you can add tasks to the
sub-project. While it checks, the window says it is opening that
sub-project, and if the check fails or cannot finish it says so with
**Retry**, keeping the title you typed. If the sub-project is no longer
available to you, or you can't add tasks to it, the window says so and
**Create** stays off. Creating outside the current scope opens the task's
sub-project. A confirmation shows the new task ID, and the task window has a
shareable URL.

New tasks start unassigned with Low priority. A column's **+** uses that
status; other entry points start in Backlog. Creating in **In Review** sets
Remaining to the project's review time ([Review time](./will-it-be-ready-in-time-the-delay-status.md#review-time)).

A Board that shows several sub-projects has no **+** in its columns.
**Swimlanes by project** and **Side-by-side boards** have a **+** on each
sub-project heading. A sub-project has a heading while it holds a task,
unless a filter other than **Focus** matches none of its tasks, and every
sub-project has one while the Board holds no task at all and no filter
other than **Focus** is on, so to add the first task to a sub-project
without a heading, open that sub-project.
**Swimlanes by assignee** and **Pooled, one board** have no **+** then;
when you can add tasks to one of the sub-projects, an empty Board in those
two layouts says to open a sub-project. The empty Overview of a project
with several sub-projects lists them to open. **My view** has no **New
task** and no **+**.

On a phone, **New task** in the header creates a task in the sub-project you
are in, or in a project's only sub-project, where you can add tasks to it.
A project's **Task schedule** on the Roadmap offers **New task** the same
way. Relationship pickers keep their separate quick-create flow for
subtasks, linked tasks and parents. Use **Move** to relocate an existing
task while keeping its ID.

## Permanent task IDs

Qivo assigns `QN-1`, `QN-2`, … from one counter per organization. Numbers do
not change or get reused. Moving a task between projects or sub-projects in
the organization keeps its number and labels. Task links still require
access to the task. A link to an archived task opens it read-only, and
deleted tasks must be restored before their links open.

## Archiving a project. Putting a finished one away

In the project's settings, choose **Archive or delete…** in the **Archive or
delete** section at the end, then **Archive**, to remove a finished project
and its sub-projects from active views and capacity planning. Tasks,
comments, attachments, estimates and history remain stored. The planner stops
loading the archived work. Restore the project before adding tasks.
Archiving permanently removes [Inbox messages](./working-together.md#your-inbox)
about the tasks in the project and its sub-projects, even if you restore
the project right away.

**Settings → Projects → Archived projects** lists archived projects 25 a
page, newest first, with **Previous** and **Next** and a search that also
finds sub-projects. With seats in several organizations, you choose the
organization at the top. **Restore** returns a project to active views;
**Delete** moves it to [Deleted items](#deleted-items). Archiving, restoring
and deleting need the project's lead or an organization admin; organization
admins can restore and delete every archived project of their organization,
also one they take no part in.

Sub-projects archived with a project return with it. A sub-project archived
separately stays archived when its project returns and then has its own row
in the archived list. **Show sub-projects** lists a project's archived
sub-projects, a solid outline for those that return with it and a dashed one
for those archived separately. A search result inside an archived project
says whether it returns with that project and offers to restore the
project.

Archiving or restoring a project updates its sub-projects and the access
entries of the people and teams who reach them in one change. A project and
its sub-projects with more than 2,000 of them together cannot be archived or
restored at once ([Limits](./limits.md)). While a project still has active
sub-projects, archiving it also counts the access entries of the
sub-projects archived on their own before, because restoring the project
reads them all. Archive all of its sub-projects on their own first, so that
archiving the project carries none of them, or remove some access. A
project whose sub-projects have unusually large names or descriptions can
also hold more data than one change can read: names in characters that
Qivo expands to sort and search them, such as some Arabic ligatures and
Japanese unit symbols, or descriptions an earlier version of Qivo stored.
Restoring a sub-project of an archived top-level project reads all the
top-level project's sub-projects. Qivo then says so; shorten the longest
names or descriptions, or delete some of those sub-projects first.

A subtask stays in its parent's sub-project, so archiving a sub-project
archives whole families.

If you can access only a sub-project, the archived list shows its archived
project too, whose **Show sub-projects** lists that sub-project, and a search
for the sub-project finds it inside that project. Restoring a sub-project
also restores its archived project, so it needs Lead access to that project.
Otherwise, ask the project's lead to restore the project.

## Deleting a project

In the same **Archive or delete…** window, **Delete** moves the project, its
sub-projects and all their tasks, archived tasks included, to
[Deleted items](#deleted-items). A sub-project always goes with its project.
The window first counts the work, for example **Field trial Q3 has 2
sub-projects and 48 tasks, including 9 archived tasks.** Its button names the
count, such as **Delete project and 48 tasks**. An optional reason is shown
in Deleted items. **Delete** on the Archived projects page opens the same
window without the Archive choice. Deleting a project permanently removes
the Inbox messages about its tasks. A project with more than 200 sub-projects,
archived ones included, cannot be deleted at once. Delete some of its sub-projects
first, then the project. If the project leaves while the window on its
settings page is open, because someone else archived or deleted it or you can
no longer open it, the window says so and sends nothing more. It shows the
reason you typed with **Copy reason**, and until you copy it, closing the
window asks first. Closing the window then leaves the page.

## Deleted items

Deleting a task or a project moves it to **Settings → Projects → Deleted
items**. The page lists 25 items at a time, deleted projects first and each
part newest first, with **Previous** and **Next**. A nightly job deletes each
item for good 30 days after it was deleted, also while the organization is
read-only.

Deleted tasks show once you choose projects in **Projects**, up to 50
projects and sub-projects of one organization, or every project of one with a
choice such as **All projects in Northstar Labs**, which also lists what was
deleted from archived projects. A project you choose stands for its
sub-projects, archived ones included.
Without projects chosen, the page lists deleted projects and says that
deleted tasks show once you choose projects.

Who sees an item:

- **Organization admins** see everything deleted in the organization. A
  task item whose project they cannot read shows without its title.
- **Project leads** see what they deleted, and everything deleted in projects
  they lead, including the sub-projects of a project they lead.
- **Everyone else** sees what they deleted.

Except for organization admins, you see an item only while you can still open
the project it was in. If you can now only view that project, your own delete
shows without **Restore**, with a line such as **You can only view Luma
Sensor now. Ask its lead, Mira Holm, to restore it.** Without projects
chosen, the deleted projects of every organization you belong to appear
together, and each row names its organization when the page holds more than
one.

Each row shows who deleted the item and when, where it was, and the reason
when one was given. A delete through the REST API or MCP also names the
credential, such as **Daniel Berg via Cursor, personal token**. Everyone who
sees the item sees an agent key's name. The name of a personal token or a
connected app shows only to organization admins and to the person who
deleted, so a project lead reads **Daniel Berg via a personal token**. When
eleven or more tasks in a row were deleted by the same person in the same
way, each within 10 minutes of the next, the list shows seven and folds the
rest into one line with **Show all**.

Filter the list by kind, by search, by **Assigned to** and, for admins and
leads, by **Deleted by**. Without projects chosen, search finds deleted
projects by name or key and a task by its key, such as `QN-12`. With
projects chosen, search finds tasks by the words of their title or
description. Every word must match a whole word, the last one also by its
start, and accents count. Search does not match who deleted an item, the
credential, the reason or the organization, which **Deleted by** covers.
**Deleted by** lists the people who deleted an item you can see here, with a
search, with **Someone no longer in the organization**, and under a person
the way they deleted, in the app, through a personal token or through a
connected app. **Assigned to** lists the tasks assigned to one person and
needs projects chosen. It offers the people who hold a deleted task you may
read. Neither lists anyone else of the organization. In a login with seats in several organizations, **Deleted
by** needs projects chosen too. A search always notes that matching tasks
might not be listed. A task inside a deleted project can only come back with
its project, and a subtask deleted with its task only with that task and its
other subtasks. When search finds such a task, it shows on a line of its
own, and its **Restore** first says what comes back with it.

**Restore** on a row brings the item back at once, where it was, with its
comments, attachments, links and labels. To restore several, select their
rows and choose a button such as **Restore 3 selected**. A window lists where
they go before anything changes. The selection stays while you move between
pages, up to 1,000 items, and is cleared when you change projects or a
filter. Restoring more than 25 items of one organization, or items of more
than two organizations, runs in steps. The window says to keep Qivo open, the
page shows how many are done, you can switch to another view meanwhile, and
Qivo tells you when it is done. Closing or reloading Qivo stops it. The items
already restored stay restored, and the rest stay in Deleted items. When an
organization refuses a step, such as while it is read-only, Qivo stops there,
says how many were restored, refused and not sent, and goes on in the other
organizations. Restored work keeps its keys, such as
`QN-142`, because Qivo never reuses a number
([Permanent task IDs](#permanent-task-ids)). A task saved before the current
length limits whose text was too large to keep in Deleted items, about 1 MB,
comes back with its title cut to 255 characters and its description to
20,000 ([Limits](./limits.md)). Labels deleted since then are
gone, and so are links to work deleted for good and links to a task that has
reached 100 links since. A subtask deleted on its own
returns under its parent when the parent still exists in the subtask's
sub-project, is not a subtask
itself and has fewer than 100 active subtasks, the restored task has no subtasks,
and you can edit the parent. An archived subtask does not count
toward the 100. Otherwise, or when the parent's
subtasks are too large to count during the restore, it returns as a
top-level task and keeps its people and its subtasks, as a subtask restored
from the archive under a full parent does. A restored task comes back without its assignee or
reviewer when that person can no longer edit its sub-project. Work that was
archived when it was deleted returns archived. A restored Done task restarts its auto-archive
clock. A restored project shows to its leads and the people and teams it is
shared with at the same moment, and to organization admins in Settings ›
Projects. Restoring a single task to active work sends a **Restored**
update to other followers who receive **Other changes on tasks you follow**.
Restoring several items at once, or a project, sends none.
Restoring an item never brings back its [Inbox messages](./working-together.md#your-inbox).

You can restore what you see when you can still edit where it goes back:

- A task needs edit access to its project, which holds the subtasks deleted
  with it too. If its project is archived, restore that project from
  Archived projects first.
- A project needs its lead or an organization admin. A sub-project also
  needs its project to be active.
- A task or sub-project deleted before its project can only come back with
  that project. Only organization admins see it, and its **Restore**, also
  on a task that search finds inside it, brings the project back first.
  Qivo then restores the task once the project is back, also when you have
  left the page, and when edits are paused just then, once they resume. If
  you will not have edit access to the task's project once it is back,
  **Restore** brings back only the project, and the task stays in Deleted
  items.
- While the organization is read-only, restoring is paused.

**Delete now…** in a row's menu deletes an item for good at once, with its
comments, attachments and the change history of its tasks. Only organization admins have it, and only while
the organization can make changes. It cannot be undone. Deleting a project
for good also deletes the tasks and sub-projects that were deleted from it
before it, and its window says how many items go with it before you can
confirm. An item that could not finish moving shows
**Couldn't finish moving this item.** to admins. It does not expire, so delete it with **Delete now…** or contact
support.

A file deleted for good, with its item, with **Delete now…** or on its own,
cannot be opened from that moment. Qivo erases its contents within 7 days,
and keeps them until then only so that recovering the service from a backup
can bring the file back. A profile picture or background image you replace
or remove goes the same way, and so do the files of a deleted organization.
The demo erases files at once.

Files in Deleted items count toward the organization's storage until they
are deleted for good. That includes the storage measured at the start of a
paid period, which its storage charge uses
([Billing](./administration-guard-rails-and-the-demo.md#billing)).
The organization export includes the Deleted items Qivo still keeps, in a
folder of their own
([Export data](./organization-and-team-settings.md#export-data)).
