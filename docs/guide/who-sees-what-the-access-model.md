Projects can be shared with teams and individual people. Access also applies
to their tasks and sub-projects.

- **Org admin** manages the organization and every project's
  settings, sharing and sub-projects, including users, billing, teams and
  labels. Like anyone else, an admin sees and works on only the projects they
  lead, hold a grant on or reach through a team share. Admin status alone
  gives no access to a project's tasks.
- **Team leader** manages the team and its members. Only people can lead a
  team, never agents. Leadership alone grants no project access.
- **Project Viewer** reads the project and tasks without editing.
- **Project User** creates and edits tasks, comments, attaches files and plans work.
- **Project Lead** manages that project, its settings, sharing and sub-projects.

In project settings, **Project access** groups grants under **Teams** and
**Users**. Each list shows 25 grants at a time in name order, with a search
of its own and **Load more**. The lists show the grants on this project, so
access through a team or the parent project shows on neither, and a person
missing from **Users** may still have access that way. The project's lead
shows first under **Users**. Use **Add team or user** to add individual
people or teams: it lists 25 teams and people at a time, teams first, with a
search over the whole organization and **Load more**, and offers
organization admins like anyone else. The team or person you choose, and
the role beside it, stay chosen while you search again. Team grants can be
**User** or **Viewer**. New team members receive the grant; removing a
member removes that source of access.

The strongest applicable role wins. A Viewer team grant does not reduce an
individual User grant. Removing one grant leaves access through other teams
or individual grants intact.

When you remove a person's or team's project grant, Qivo checks who would
lose sight of open tasks they are assigned to or reviewing in that project
and its sub-projects. When you remove a team member or delete a team,
Qivo checks all the team's shared projects and their sub-projects.
For a task with active subtasks, Qivo includes the group's assignee if
any active subtask is still open. The group's saved status and reviewer
do not count. Qivo checks each open subtask separately. Done tasks keep
their assignments. If nobody loses sight of open work, Qivo removes
the access without asking about tasks.

If someone would lose sight of open work and editing is enabled, the
review depends on what you remove.

- For a person's direct **Viewer** grant, only **Reassign** applies.
  Qivo asks only if you can still edit every affected task after the
  removal. An organization admin without that access skips the review.
- For any other removal, Qivo asks if you can manage sharing on every
  project where someone would need a Viewer grant. A team leader who can
  edit the tasks may still lack that permission.

If you can remove access but lack the permission needed for review,
Qivo removes access at once and leaves assignments and reviews in place.
A message summarizes who lost access and counts the tasks they can no
longer see. A project lead can reassign them later.

While [billing](./administration-guard-rails-and-the-demo.md#billing) or
a pending organization deletion pauses editing, only organization admins
can remove project grants or team members. Qivo skips the review, leaves
the tasks in place and shows the same message. Nobody can delete a team
until editing resumes.

The review window names everyone affected. It lists up to 120 tasks you
can see and counts the rest. For tasks you can't see, it shows only a
separate count. It explains why an option is disabled.

- **Keep as Viewer** covers all affected tasks, including hidden tasks and
  those beyond the first 120. Each person keeps their tasks and gets an
  individual Viewer grant on the whole project whose grant you remove.
  For a member leaving or a team deletion, Qivo checks each person's own
  tasks. It grants Viewer access to each task's project if shared directly
  with the team, otherwise to its parent. The window shows where other
  grants still allow edits.
- **Reassign** moves all affected assignments and reviewer roles to one
  person or clears them with **Unassigned**. Qivo disables this option
  unless you can still edit every affected task after the removal.
  An admin without that access can still use **Keep as Viewer** where
  offered. The list of people who can take over includes only those
  who will keep **User** or **Lead** access to every affected task's
  project. It shows 25 at a time in name order, with search and **Load
  more**. New assignees get an Inbox message by default. Followers who
  choose **Other changes on tasks you follow** also get an update.

When you save, Qivo checks the tasks, the people losing access and the
person you chose to take over. Qivo checks that person even if editing
has paused or the last task became **Done**. If an invitation address
changed during review or while Qivo was saving, the removal stops.
Check the names in the warning. If **Reassign** is still available but
the person you chose has changed or is no longer eligible, choose again
or select **Unassigned**.

When you review a team grant removal or team deletion, Qivo checks that
exactly the same people are affected when it saves. If the list changes,
even while your request is on its way to Qivo, the removal stops. This
also applies if editing has paused. Check the updated list before saving
again. If no tasks remain or editing has paused for a team grant, select
**Cancel** and start the removal again from Settings.

If editing pauses during review and the invitation recipients are
unchanged, an organization admin can still remove a grant or member.
For a team grant, the same people must still be affected. Saving then
removes the access and leaves the tasks in place. Team deletion waits
until editing resumes.

While editing is enabled, Qivo saves the removal and your choice together.
If it can't check or save the whole change, it explains why and removes
nothing.

- **Reassign** is unavailable above 120 tasks. Even fewer may be too
  many to save at once. Reassign some tasks first or, if available,
  choose **Keep as Viewer** and reassign them later.
- Both options are disabled if more than 700 active team members are
  assigned to or reviewing open tasks in the projects being checked.
  Each person counts once, even if they keep access.
  Before removing access, finish or reassign work so at most 700 members
  have open tasks. Ask a project lead with access for help if needed.
- If there are too many Viewer grants to save or too many people and
  tasks to check at once, remove fewer people at a time or reassign
  some tasks first.

Only organization admins and the named project lead can manage sharing and
invitations, and only people can change sharing, never agents. Renaming,
archiving, deleting or changing project settings also needs the project's
lead or an organization admin.

[Deleted items](./how-work-is-organized.md#deleted-items) follows project
access too. Organization admins see every deleted task and project, except
one that is being deleted for good, and a task item whose project they cannot
read shows without its title. A project lead sees what they deleted and what
was deleted in projects they lead.
Everyone else sees what they deleted. Except for admins, an item stays in
view only while you can still open the project it was in. Restoring needs
edit access where the work goes back, or for a project its lead or an
organization admin. Only
organization admins can delete an item for good before it expires.

Each project and sub-project has one named lead. Choosing a new lead changes
the outgoing lead to **User**. An active guest with access to the project can
become its lead. Only a person can hand over a lead. An organization agent
that leads a project keeps it until a person changes the lead.

[Personal agents](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents)
use their owner's current access to projects in the same organization,
including team shares. You cannot grant them access separately, add them
to a team or name them as lead. They cannot change sharing, even when
their owner leads the project.

Parent **User** and **Viewer** grants apply to sub-projects at the same level.
The parent lead has **User** access to a sub-project with a different lead.
A stronger grant on the sub-project takes precedence. Access granted only to
a sub-project makes its parent visible for read-only navigation, without
opening sibling projects or the change history of the parent's own tasks.

Qivo checks what you can see within fixed limits on every request. Your
own access can pass them if you belong to more than 256 teams, or to more
than 128 teams that together hold more than 1,000 team shares. The
workspace then does not open. Qivo says it could not finish checking which
projects you can see and asks you to contact support, instead of leaving
projects or their tasks out. **Archived tasks** shows **Couldn't load the
archive.** with **Retry**. The project lists of **Search in** and **Archived
tasks** show the same note in place of your projects, and keep their **All
projects** rows. A task's activity under **All** can show
**Couldn't load activity.** with **Retry** for the same reason, instead of
leaving changes out.

An organization-level **Viewer** role ([User roles](./administration-guard-rails-and-the-demo.md#four-ways-to-be-a-user)) limits all project access to
reading, even if the person has a stronger project role. It does not make
unshared projects visible. Viewers can open tasks and roadmap
bars, but cannot drag them or use editing and creation controls.

Unshared projects are absent from navigation, search, pickers, feeds and your
inbox. Direct links do not open them. For organization admins and users,
capacity views count hidden work anonymously under **Other projects**. Guests
and organization Viewers receive workload only for tasks they can access or
own; they cannot see other people's hidden workload. When a person has a
very large amount of open work, a guest's or Viewer's workload and delay for
that person can show as unavailable, even when most of that work is in
projects they cannot see. In REST and MCP task lists, a guest's or Viewer's
page reads the other work of only one person, so the delay of another
person's task that depends on their other work says unavailable until the
task itself is read. For the same reason a guest's or Viewer's REST and MCP
workload reads one person a page. The Overview reads one person's other work at a time
for them too. In a project, where the projected delays need more than one
person's work, **Needs attention** shows the counts of **Projected to
miss**, **Behind plan** and **All** as unknown and says those tabs may
leave tasks out, and **Sub-projects** shows **Late** and **Behind plan** as
**unknown**. In My view the delays of your tasks need only your own work,
which Qivo reads for you, so they show as for anyone else.

Change history follows the same rules. You see a task's changes only if you
can access the task and every project a change involves, such as both ends of
a task move. A change that names another task, such as a new parent or a
linked task, also requires access to that task where it is now. When a task
moves to a project you cannot access, its history leaves your view. People who
can access only the new project see the changes made after the move. A task
that moved out of a project before the project was deleted keeps that earlier
history for everyone who can open the task. Changes that name a deleted task
reach no one in the app, the REST API or MCP. The
[organization export](./organization-and-team-settings.md#export-data), which
only organization admins can download, keeps them, together with changes to
the organization itself, such as its address, and changes to projects,
milestones, teams, people, labels and agent keys. It also keeps every
revocation an admin makes on
[API access](./administration-guard-rails-and-the-demo.md#api-access). A
task restored from Deleted items shows its history again to everyone who can
open it, and deleting a task for good deletes its history.

Organization admins add people through **Organization → Users**. A team
chosen there gives the new person the projects shared with that team, as
any team membership does. There is no
purchased-seat limit on adding or reactivating users, though online billing
supports up to 1,000 active billable users ([Limits](./limits.md)). Billing counts active
users at renewal, including pending invitations ([Billing](./administration-guard-rails-and-the-demo.md#billing)). Signing up does not
let someone join your organization without an invitation.

## Creating projects and sub-projects

**New project** asks for a name, lead, optional description and optional team
or individual shares. Organization admins can always use it. For everyone
else, [Who can create projects](./organization-and-team-settings.md#who-can-create-projects)
decides. The lead starts as you. **Lead** lists the people who may lead the
project 25 at a time, with a search over the organization's people and
**Load more**. **Project access** lists the organization's teams and then its
people 25 at a time, with a search and **Load more**, and offers organization
admins like anyone else. The teams and people you check stay checked while
you search, and with the search empty they are listed first under
**Selected**.

If you pick someone else as lead, Qivo adds you to **Project access** as
**User**, an organization admin as anyone, since admin status gives no access
to a project's work. The field then names you, such as
**Aisha Rahman (you)**, or **You, 1 team** when there are other shares. You
can change that level or remove the entry. If you make yourself lead again,
Qivo removes the entry unless you changed it. A changed entry stays alongside
the lead role, and the higher access wins. Once the project exists, its
settings show you only as **Lead**. If someone else later becomes lead, you
keep **User** access.

If someone you selected can no longer lead the project or receive the
access you chose, Qivo keeps your draft. Check the selection and choose
an eligible person or remove the grant before creating the project.

The dialog footer warns you before you create the project:

- When someone else leads and you are not an organization admin, it names
  them, such as **Only Leo Martins and org admins can manage it.** Only the
  lead and organization admins can change the project's settings and access,
  archive it or delete it. An organization admin keeps managing it, so gets
  no such note.
- When you would have no access, it says **You won't see this project.**
  instead, an organization admin too. That happens when you are not the
  lead, have no individual entry in **Project access** and are in no team
  it is shared with.

Qivo normally opens the new project. If you cannot see it, you stay where you
are, and a message confirms the project was created, such as **Project “Luma
Mount” created. You don't have access to it.**

**New sub-project** asks for a name, parent project and lead. Add optional
shares in its settings. The sub-project starts empty. If you have edit
access, you can [add the first task](./how-work-is-organized.md#creating-a-task)
from its Board.

Only the parent project's lead or an organization admin can create a
sub-project. **Who can create new projects?** does not affect this.
**Project** lists the
projects you may add a sub-project to in the organization you opened it
from, 25 at a time with a search: every project of the organization for an
organization admin, and the projects you lead for anyone else. If the project
you opened it from can't take a sub-project, the dialog says why and asks you
to choose another. **Lead** lists that organization's people who may lead
it, 25 at a time, and starts as you. When someone else leads and you are not
an organization admin, the footer names them with the same note. As the
parent's lead, you keep **User** access to the sub-project. An organization
admin who names someone else as lead under a parent they take no part in will
not see the sub-project, and the footer says **You won't see this
sub-project.** Qivo then stays where you are and says **Sub-project “Docs”
created. You don't have access to it.**

## People outside your organization

Invite a guest by email in project settings, choosing **Viewer** or **User**.
Under **Sign-in method for new guests**, leave **Any method** or require
**Microsoft** (work or school) or **Google** (Google Workspace). A matching
[domain rule](./organization-and-team-settings.md#sign-in) locks the choice.
Sharing another project with an existing user leaves their sign-in method
unchanged.

When you paste a name together with its address, as a mail program copies
it, the field keeps only the address.
Qivo emails them an invitation to join your organization as a guest, and
says once the email went out. If it could not be sent, a line under the form
says so. Check the address. An organization can send up to 50 invitation emails
an hour. When the email was held back by that limit or could not be sent,
**Send invitation** beside that line emails it again, or **Send after 14:10** says
when the hour frees a send. Organization admins can use it, and so can the
project lead who invited the guest while they still lead one of the guest's
projects.
An organization admin or the named project lead can later make them **Lead**.
Guests receive access to that project and its sub-projects, subject to their
role.

Guests can see the organization's name, people's names, team names and
shared labels needed for collaboration, where a list or picker they open
shows them; Qivo no longer sends the whole list at once. Typing **@** in a
task offers a guest, like everyone else, only the people who have access
to that task's project, by name and without an email address. A guest with User access can
work on tasks, comments, attachments and plans, and apply labels. Qivo adds
milestones to the top-level project, so changing them needs User access
there, not only on a sub-project.
Guests cannot manage the label list, join teams, create top-level projects,
or open Organization settings or billing. They appear in the separate
**Guests** list.

An invitation waits until the person signs in with its email address and
meets any [sign-in requirement](./working-together.md#required-sign-ins)
for the inviting organization. They can use their existing Qivo account
without a separate acceptance step, even if the invitation email didn't
arrive. Shared projects appear in their sidebar among their own
projects, each with the inviting organization's name. Revoking access
removes the project unless another grant still gives access.

An active guest is billable to the inviting organization only if they have no
active membership in a home organization. Qivo matches by email, including
before signup. If they have no active home membership, each inviting
organization counts them. Billing lists billable and non-billable people
without showing their other organization's identity or membership details.

If you sign up without an invitation, Qivo may tell you **Your company
already uses Qivo**. Ask your organization's admin for an invitation to join it.
If you create your own organization, you become its first admin, with an
initial team. Invitations to other organizations then add guest access
alongside your home organization. Team memberships from such an invitation
end, because guests cannot join teams. You can have only one home
organization. Before another organization can make you a member or admin,
your original home membership must end. Deactivating it keeps that
membership.
