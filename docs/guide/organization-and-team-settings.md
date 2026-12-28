Open **Settings → Organization → General** to change the organization's name,
address, attachment limit, calendar, sign-in requirements, who can create
projects and default planning hours. Organization, team, project and milestone names allow up to
80 characters ([Limits](./limits.md)). If someone else changes the name,
address or a number while you edit it, your text stays and the field saves
nothing until you choose **Use saved** or **Keep mine**
([When someone else changed it first](./working-together.md#when-someone-else-changed-it-first)).

- **Date format** offers six formats with a preview.
- **Workdays start on** sets the first day of each roadmap week.
- **Week 1 of the year** offers **First 4-day week (ISO 8601)**,
  **Week containing Jan 1** or **First full week**.

A project has at most one milestone in each week, so Qivo refuses a new
first day that would put two milestones of one project in the same week. It
checks every project, archived projects and projects in Deleted items
included, keeps the old day and lists the projects, dates and weeks in a
message that stays until you close it or choose a day again. Move or delete one milestone of each pair, or ask the
project's lead to, then choose the day again. An organization admin moves
only the milestones of projects they can edit. The milestones of an archived project show only once you restore the
project. For a project in Deleted items, restore it to change its
milestones, or delete it for good. In an organization too large to check at
once, the day cannot be changed here and the message says so. **Week 1 of the year** only numbers the
weeks, so changing it is never refused.

**Max attachment size** limits each new task attachment or description image
to **1–20 MiB**, with a default of **20 MiB**. The task's organization sets the
limit, including for guest uploads. Lowering it leaves existing files intact.
It does not set a combined storage quota. Only organization admins can change it,
and a value outside 1 to 20 is refused instead of changed. A file name can have
up to 255 characters.

Attachments are for images, PDF files and similar documents that belong
with a task. Qivo is not a file store, so 20 MiB is the most any
organization can choose, and a task holds at most 100 attachments,
description images included.

## Sign-in

By default, existing organizations allow **Any method**. An organization
admin can choose a [sign-in method on an invitation](./working-together.md#who-a-person-is)
or change it after the person joins.

For a member or guest, open **Settings → Organization → Users**. Find the
person, change **Sign-in method** and confirm.

- Choose **Microsoft** to require a work or school account or **Google**
  to require a Google Workspace account. If you're changing your own method,
  Qivo verifies that you can sign in with the selected work account before
  saving the change. Sign in with it if prompted. If sign-in fails, return
  to **Users** with your previous account and check the setting before
  trying again.
- Choose **Any method** and confirm with **Allow any method** to let the
  person sign in with a password even without a work account.

For an individual requirement, the first qualifying work sign-in sets the
Microsoft directory or Google Workspace domain that person must keep
using. To specify the company in advance, set a domain rule.

A domain rule takes priority and locks the choice for everyone with a
matching address, including guests and future invitees. To set one, open
**Settings → Organization → General → Sign-in**. Under **Require a method
for an email domain**, Qivo suggests the method chosen for the first
admins in Qivo Admin, or **Any method** by default. Choose the provider.
If prompted, sign in to Qivo with that work account first.

- **Microsoft**. Use your work or school account. Enter the email domain,
  for example `example.com`, choose **Require Microsoft** and confirm.
  Microsoft checks that the domain belongs to your directory. Repeat for
  other domains in the same directory.
- **Google**. Check the managed domain Google confirms for your current
  Google Workspace account, choose **Require Google** and confirm. For
  each additional domain, a Qivo organization admin must sign in with a
  Google Workspace account from that domain.

You don't need to change your domain's DNS records or grant additional
permissions. The rule applies only in this Qivo organization. People still
need invitations to join. The domain must match the part after `@` exactly,
so `example.com` leaves `sales.example.com` unchanged.

Requiring a work account for a person or domain takes effect immediately.
Tell affected people to [sign in with the required account](./working-together.md#required-sign-ins)
and [reconnect their assistants](./automation-ai-the-rest-api-and-the-mcp-server.md).
They must also replace any personal access tokens and personal agent keys
for this organization. Allowing **Any method** keeps current credentials
working but won't restore old ones. Organization agent keys keep working.

To remove a domain rule, choose **Remove** beside the domain, then
**Remove requirement**. Individual requirements apply again. People who
now need a different provider or company account must replace their
personal credentials and reconnect assistants.

If your own earlier requirement would lock you out, the confirmation
explains that Qivo will keep your current work account as your individual
requirement. You keep access, but you must replace your personal
credentials and reconnect assistants.

## Who can create projects

**Who can create new projects?** in **Settings → Organization → General →
People** decides who can create top-level projects. Only organization admins
can change it.

- **Org admins**. Only organization admins.
- **Standard users**. Organization admins and every standard user. This is
  the default.
- **Selected users**. Organization admins and the standard users with **Can
  create projects** turned on in **Organization → Users**
  ([Four ways to be a user](./administration-guard-rails-and-the-demo.md#four-ways-to-be-a-user)).

An organization agent whose role is **Standard user** counts as a standard user, so it
can create projects through the REST API or MCP under **Standard users**, and
under **Selected users** when its box is ticked. Viewers and guests never
create projects, whatever the choice, and neither do **Viewer** agents or
[personal agents](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents).
Changing it leaves existing projects as they are, and project leads still
create sub-projects under every choice
([Creating projects and sub-projects](./who-sees-what-the-access-model.md#creating-projects-and-sub-projects)).

An organization agent leads every project it creates, and only a person can hand those
projects over. Until an organization admin does, the agent cannot be made a
**Viewer**, so set it to **Inactive** to stop it at once
([Agent users](./administration-guard-rails-and-the-demo.md#agent-users)).

The line under the setting names who can create projects now. It lists up
to three names, organization admins first, then standard users, each in name
order. With more, it shows two names and counts the others exactly up to
100, saying how many of them are agents, such as **Nora Berg, Leo Martins and
37 more, including 2 agents, can create projects.** Past 100 it says **and
more than 100 others**, naming agents when it saw some. Pending invitations
and organization agents with the **Standard user** role count, and an agent's name says so, such as
**Code Reviewer (agent)**. Inactive users, viewers and guests do not. Right after
you change the setting, the line says **Checking who can create projects…**
until Qivo has counted under the new choice, and it says so when it cannot
check or count. With **Org admins**, it adds **Project leads still create
sub-projects.** With **Selected users**, it adds **Choose who in Users.** The
**Users** link opens **Organization → Users**.

## Export data

Organization admins can export the organization's data from
**Settings → Organization → General → Export data**. Qivo prepares the export
on its server, so you can leave the page, or close it, while it runs. The
organization has one export at a time: **Export data** while another admin's
export is being prepared shows it with **Join export**, and joining it gives
you its download too. Any admin can **Cancel export** for everyone who joined
it. Exports keep working while an organization is read-only before its
deletion.

The ZIP archive contains every project of the organization, also the ones you
have not joined:

- Projects and tasks, including archived work, comments and activity.
  When work is delegated to a personal agent, the task row names only the
  person responsible for that role. Activity can name both the agent who
  did the work and the agent chosen for an assignment or review.
- People and roles, including inactive people, organization agents, personal
  agents with their names and owners, and unclaimed seats.
- Teams, access grants, labels, task relationships, milestones, organization
  settings, legacy billing metadata and agent-key metadata.
- The organization's change history, including changes to the organization
  itself and to its projects, milestones, teams, people, labels and agent keys.
- The [Deleted items](./how-work-is-organized.md#deleted-items) Qivo still
  keeps, in a `deleted/` folder of their own, each marked complete or partial.
  Exporting an item does not restore it.

It leaves out the contents of files: attachment files, images in descriptions
and comments, and profile pictures. Their names and references stay, but the
export cannot bring those files back. It also leaves out personal inboxes,
who follows which task, preferences, project favorites, private backgrounds, login
data, sign-in requirements for domains and individuals, OAuth connections
and credentials. Agent-key metadata contains neither
the key nor its hash. Billing plans, subscriptions, usage and delivery records
are also excluded. Review current usage in **Billing** and invoices through
**Manage billing**.

The archive is format version 4. It holds `README.txt`, `manifest.json` with
record counts and file locations, each table in numbered files such as
`data/tasks/0001.json` and `data/task_links/0001.json`, and the Deleted items
under `deleted/<table>/` and `deleted/items/`. Related records use `task_id`.
A move to another sub-project clears a task's `status_at` and sets its
`done_at` and `review_at`, where it has them, to the move time, for the task
and each subtask that moves with it, while `remaining_set_at` stays. Later
changes stamp them again. The move changes no activity, so the task's history
still shows when it was completed.

Qivo reads the organization while the export runs, so changes made meanwhile
may appear at different times in the files. The export is not a snapshot of
one point in time. Qivo has no import or restore for exports.

A ready export stays available for 4 hours, or until a newer export of the
organization is ready, and then asks you to prepare a new one. An export may
hold at most 95 MiB as one download, 2 MiB on the public demo
([Limits](./limits.md#files-and-images)); a larger one stops with a message
and its files are deleted.

Each admin who asked for an export gets one automatic download when it is
ready on their open page, and any admin can use **Download** or **Save
export…** while it is available. How the file is saved depends on where you
run Qivo:

- **The desktop app** (in its
  [test builds](./qivo-in-one-minute.md#desktop-app)) saves exports in your
  Downloads folder without asking where, and tells Qivo when one is saved.
- **Chrome and Edge on a computer** ask where to save when you start or join
  the export, or when you choose **Save export…**, and save the file there.
  The file stays empty until the export is saved.
- **Other browsers** download the file as their downloads do.

Only a save the app saw finish counts as a saved export. The desktop app and
Chrome and Edge on a computer tell Qivo when the file is saved; other
browsers cannot, so their downloads do not count. A save counts only when it
finishes within 30 minutes after the export stops being available, so start
a large download well before then. The page shows the date of the last
confirmed save. A save that stops or fails says so on the page until you
save or start another export, also once a newer export replaced the one it
was saving.

## Deleting an organization

An organization's service ends in one of these ways:

- **Cancelling.** An admin chooses **Cancel subscription** in **Billing**, or
  cancels in **Manage billing**. The subscription stops renewing and ends with
  the period already paid for. The organization keeps full access until then,
  and nothing is refunded. Before that date, **Uncancel** in **Manage
  billing** keeps the subscription. While a payment is overdue, **Billing**
  asks for the payment first, and cancelling in **Manage billing** pauses
  editing at once.
- **Deleting.** An admin chooses **Delete organization** under **Settings →
  Organization → General** and types the organization address. Any paid
  subscription ends at once, and nothing is refunded.
- **Access ending.** Polar ends a subscription, for example after failed
  payments. Overdue payments alone only pause editing.

When the service ends, the organization becomes read-only and Qivo
schedules deletion for 30 days later.
Members can still read their work, and admins can export it. Admins can also
still take access away, as while billing pauses editing
([Billing](./administration-guard-rails-and-the-demo.md#billing)).
The app shows the scheduled deletion date and time in your local time zone. Qivo
emails the admins unless it confirmed that one of them saved an
export in the 7 days before the service ended
([Export data](#export-data)). The email and error messages for blocked
changes show the same deadline in UTC (Coordinated Universal Time).

Finish your export before the deadline. Deletion can start later. Qivo
checks hourly for organizations due for deletion. When billing is enabled,
Qivo waits for Polar to confirm there is no live subscription or open checkout.

Qivo deletes everything the organization owns, including uploaded files.
When deletion starts, Qivo stops serving the organization's files, even
through existing links. Qivo erases their contents within 7 days
([Deleted items](./how-work-is-organized.md#deleted-items)). Each person's
sign-in and their other organizations remain. While Qivo deletes it, the
app, the REST API and MCP refuse every call into the organization and say
that it is being deleted, also to people, keys and connections it has
already removed. Someone with no other organization sees that in the app,
also after a reload. A guest can create a new organization at once. A
member can once the deletion has removed them from this one, which is its
first step, and **Check again** on that screen then shows the form.

If Qivo scheduled deletion because the subscription ended, subscribing
again before the deadline keeps the organization. If an admin requested
deletion, any admin can stop it with **Keep organization** before the deadline.
The button works once the organization could edit again without the deletion,
so if the deletion ended a subscription, subscribe again first.

When **Billing** gives an organization a date to complete checkout by, Qivo
deletes the organization if checkout is not completed by then.

## Organization address

The address is the organization name used in URLs, such as `acme` in
`qivo.io/app/acme/…` ([Links you can share](./finding-your-way-around.md#links-you-can-share)). Qivo creates a unique address
from the organization's name, adding a number if needed, such as `acme-2`.
Renaming the organization does not change its address.

Only an organization admin can change the address. Before saving, note:

- The change takes effect immediately. Old links stop working, with no redirect.
- The old address becomes available for another organization to claim.
- Taken or reserved addresses cannot be saved. Qivo explains the refusal.
- If someone else changes the address while you edit it, your text stays,
  the line under the field shows their address, and **Save** waits until
  you choose **Use saved** or **Keep mine**.
- The organization's change history records the old address, new address and
  person who changed it. Organization admins find it in the
  [export](#export-data).

If a previously visited address belongs to a different organization, Qivo
asks you to confirm before opening it.

## Planning hours and teams

**Plannable hours per week** means time available for planned project work,
excluding meetings and other overhead. It sets the person's full capacity in
the Team strip, auto-fit and delay projections. Enter a whole number from
**1–168 hours**. Qivo refuses any other value and keeps the saved one.

**Default plannable hours per week** in **Organization → General** starts at
**32** and applies to new users. Changing it leaves existing users' hours intact.
The **h/wk** field of the form that adds a person in **Organization → Users**
shows the default until you change it, and the person starts on the hours it
shows. An emptied field goes back to the default. **Add** stays off while
the field holds anything but a whole number from 1 to 168. An organization agent has no
weekly hours, so the form shows **no weekly limit** in their place.

Set individual hours in the **h/wk** field in **Organization → Users** or a
team's member list. Organization admins can change anyone's hours. Team
leaders can change their members' hours. Other users cannot edit their own
capacity. A person's hours apply across teams and projects in that organization.
Guests have a separate capacity value in each organization that invites them.

**Organization → Teams** lists 25 teams at a time in name order, and **Load
more** adds the next 25. The search finds any team by the words of its name,
in any order and ignoring case and accents, also teams not shown yet. Team
leaders who are not organization admins see the teams they lead. Each team
shows how many members it has. Where Qivo has no count yet, it reads **Not
counted yet**, never 0. Right after someone leaves the organization, the
count can be one higher than the members listed for a moment. A new team shows once Qivo has
created it. The organization's last team can't be deleted, so its **Delete**
stays off.

A team's page shows its member count and lists 25 members at a time, with a
search over the whole team and **Load more**. **Add member** lists 25 people
at a time who can join the team, with a search and **Load more**. You can
add people and organization agents who are not members yet, including
Viewers, invited people and anyone marked **Inactive**. Guests cannot join. After 200
members, or 500 people in **Add member**, the list asks you to search for the
rest.

**Select teams** in the form that adds a person or an agent in **Organization →
Users** lists the organization's teams 25 at a time in name order, with a
search and **Load more**, and you check the teams the new person or agent
joins. They join as members, never as leaders. No team is chosen at first,
because each team gives access to the projects shared with it. **Selected**
at the top of the list shows the teams that were checked when you opened the
list or last changed the search. If a chosen team is deleted before you add
the person, Qivo adds no one, says "A team you chose no longer exists.
Choose the teams again." and clears the chosen teams. Guests never join
teams.

Open **Settings → Organization → Teams → the team** to edit its name,
membership, **Leader** checkboxes and planning hours. Organization admins and
team leaders can manage the team. Only people can lead a team. Organization
agents can join teams. Personal agents use their owner's access to team
projects without joining the team. A team can have no leader, and
organization admins still manage it. Members receive access to projects shared
with their team ([Project access](./who-sees-what-the-access-model.md)). Team leadership alone does not grant project authority.

When you remove a member or delete a team, Qivo checks who would lose
sight of open tasks they are assigned to or reviewing. If someone would
lose access, editing is enabled and you can manage sharing for all affected
projects, Qivo asks you to review the removal. The window names everyone
affected, lists up to 120 tasks you can see and says how many more there
are. For tasks you cannot see, it shows only a count.

**Keep as Viewer** lets those people keep their tasks and read the projects.
**Reassign** requires permission to edit all affected tasks after the removal.
Choose **Unassigned** or someone who can take all the tasks. The list shows
25 people at a time, with search and **Load more**. If **Reassign** is
unavailable, the window explains why.

If you cannot manage sharing for all affected projects, the removal goes
ahead without this choice. The same applies when an organization admin
removes access while editing is paused. A message summarizes the affected
people and counts the tasks they can no longer see. A project lead can
reassign those tasks later.

Deleting a team removes at most 3,000 of
its memberships, project shares and their access entries at once, one or two
entries for each share, so remove some of its members or project shares
before you delete a larger one.

## Labels

**Organization → Labels** holds the shared label list. It shows 25 labels in
name order, and **Load more** adds the next 25. The search box finds any
label by the words of its name, in any order, ignoring case and accents,
also labels the list has not shown yet.

Each label shows how many active tasks use it across the organization:
open tasks and Done tasks not yet archived, in every project, archived
projects included. Where Qivo has no count yet, the label reads
**Counting…** while Qivo counts the organization's labels, or **Not counted
yet**, never 0.

Renaming a label updates it everywhere. A name another label already has,
in any case, is refused, and your text stays so you can change it. If
someone else renames the same label while you type, your text stays and a
line under the name says what it was changed to, with **Use saved** and
**Keep mine**. Click its color dot and choose a swatch to save a new color.
Escape or clicking outside cancels without changes. A label you created or
renamed shows at the top of the list while the loaded labels do not include
it, and so does one whose name you are still editing when you search.

**Add label** checks the name as you type. While Qivo checks it, the line
beside the button says **Checking the name…**, and **Add label** turns on
once Qivo has found no label of that name. When a label has that name, in
any case, the line says **A label with that name already exists**. If Qivo
could not check the name, **Add label** stays on, and Qivo refuses a name
another label has when you add it. A new label gets a color from the
palette, which you can change with its color dot.

**Delete** asks first. The window says how many active tasks use the label
when Qivo has counted them, and that deleting it removes it from all tasks,
archived tasks included. Deleting a label cannot be undone. New
organizations start with **Electronics** and **Mechanical**.

People with task-editing access can apply labels. Organization admins manage
the list in Settings. Organization users with User or Lead access to a
top-level project can also create labels from a task's label picker. If you
belong to so many projects and teams that Qivo cannot check this in one
request, the label picker says so in place of **Create new label**, Qivo
refuses to create the label, and an organization admin can create it for
you. Guests can apply existing labels but cannot manage the list.
