## Who a person is

Each person has a name and email address. An admin adds them in
**Settings → Organization → Users**, and Qivo emails them an invitation,
which links to the [Privacy notice](/privacy/). Beside the name and address,
the form sets the person's weekly hours (**h/wk**), which start at the
organization's default, their role and, under **Select teams**, the teams they join.
Qivo adds the person with all of these at once, or not at all.

Leave **Sign-in method** at **Any method** to let the person choose how to
sign in. Choose **Microsoft** to require a Microsoft work or school account
or **Google** to require a Google Workspace account. The requirement applies
every time they sign in to this organization. If a
[company domain rule](./organization-and-team-settings.md#sign-in)
matches the address, Qivo selects and locks the method. Personal Gmail
addresses can't use Google Workspace. Choose **Any method** to let someone
use a personal Google account.

Choose **Accept invitation** in the email to see the organization and the
address it invited. If the organization requires a work account, Qivo offers
only that provider. Otherwise, Qivo fills in the address on the signup and
sign-in forms. You can't change it there. If the address is wrong, ask the
admin to correct it and use the new invitation. If you already have a
Qivo account, see [Required sign-ins](#required-sign-ins).

If you're signed in to a different account, Qivo shows both addresses.
Choose **Switch accounts** to sign out and use the invitation, or
**Stay signed in** to keep working in your current account.

When you paste a name together with its address, as a mail program copies
it, such as `Anna Berg <anna@example.com>`, into the name or the email field,
Qivo puts the name in the name field and the address in the email field. It
fills the other field only when that field is empty.
Before the @ the address holds only letters a to z, digits and . _ ' + -.
It does not start or end with a dot, has no two dots in a row and does not
end with an apostrophe. Its domain ends in at least two letters a to z,
such as .com. A domain such as
bücher.de works. Their seat shows **Invited** until they sign in with that
address and meet any sign-in requirement, or
**invitation not sent** or **invitation may not have arrived** when the email
did not go out; hover it for the reason. When Qivo cannot check whether the
email went out, the seat says **couldn't check invitation**. If the check
failed, choose **Try again**. If the address changed, check the saved
address. Qivo only offers to resend an invitation for the address shown.
While an invitation is pending, an admin can correct
the address or change an unlocked sign-in method. If the invitation requires
a work account and the new address has no domain rule, Qivo asks you to
choose the sign-in method for the new address. It selects the person's
individual work requirement if they have one, or the previous domain's
method otherwise. To allow passwords on a work invitation, choose
**Any method** and confirm with **Allow any method**. Qivo sends one new
invitation with the updated address and method if the person is active.

If the invitation already has project access or team memberships, check
the old and new addresses before you confirm the transfer. This includes
leadership roles and access that could return if someone restores a project
from **Deleted items**. If the access changes before you save, Qivo stops
the transfer so you can review it again.

If an admin corrects an address after you select someone for a team or
project, Qivo asks you to select the person again. Check with the admin
that the invitation now goes to the right person. When creating a project,
you can keep your draft even if the person can no longer take the role.

When you remove access, check who will keep or take over open tasks.
If any of those invitation addresses change during your review, Qivo
stops the removal. Check the names in the warning before you give anyone
**Viewer** access. If the person taking over changed and **Reassign**
is still available, choose again. If neither option is available, select
**Cancel**. See [Project access](./who-sees-what-the-access-model.md)
for the choices that apply to each removal.

Save the address before you change the role or sign-in method, activate
the seat, grant **Can create projects**, resend or cancel the invitation. If Qivo
keeps an unsaved address, correct it or clear the field and leave it to
restore the saved address. You can still choose **Inactive** or take away
the right to create projects.

If another admin changes the recipient, role, sign-in requirement or right
to create projects while you edit an invitation, Qivo stops the change.
The same applies if they activate or deactivate the seat. Check those
details again before you retry, even if you keep the same address.

An organization can send up to 50 invitation emails an hour.
An invitation held back by that limit says so on the seat, with
**Send after 14:10** beside it, the time the hour frees a send. It then reads
**Send invitation** and emails it again. It also appears when an email could
not be sent. People can still join by signing in with the invited address
and the required method.
[Agents](./administration-guard-rails-and-the-demo.md#agent-users) need no
email address or invitation.

After someone joins, an organization admin can still change their
[sign-in requirement](./organization-and-team-settings.md#sign-in)
in **Users**, including for a guest. This doesn't send another invitation.

To change your name, open **Settings → Account → Profile**, edit **Your name**
and press **Save**. This updates your name and fallback initials on existing
seats and pending invitations where your current sign-in meets the
organization's requirements. To update the others, sign in with the
required account and save your name there. Each affected organization
records the change. Invitations created afterward use the name the
inviter enters.

An organization admin can rename people and organization agents in
**Organization → Users**. This changes only that organization's copy.
Changing your own name again updates the copies your sign-in allows.

To [manage a personal agent](./automation-ai-the-rest-api-and-the-mcp-server.md#manage-a-personal-agent),
open **Settings → Account → MCP access → Personal agents**.
Select the agent's name, then choose **Rename**. Select its picture to choose a
robot or upload an image. Organization admins can do the same for
[organization agents](./administration-guard-rails-and-the-demo.md#agent-users)
in **Organization → Users**. A personal agent with write access can also
change its own picture through MCP or REST.

Your profile picture is a picture you upload, or your initials when there
is none. Click **Picture** under **Settings → Account → Profile**,
then **Upload a picture…** or **Change picture…**. Organization admins can
also change pictures in the Users list. **Remove picture** shows your initials
again, or your sample portrait in the demo.

Your browser prepares each picture you upload.
If it can't prepare an image, your current picture stays in place. Try
a smaller image.

Uploaded pictures are visible to members and invited guests in that
organization. Qivo uses temporary download links, which you should treat as
private. Qivo loads your own picture and the pictures of the people the
page, list or picker you have open shows, and shows their initials until a
picture is ready. The **Assignee** filter and the **+ Add** list under
**Followers** load no pictures themselves. They show a picture another
open view has loaded, and initials otherwise. Someone whose details are
still loading shows as a plain square, with **Loading…** in place of their
name, for a moment. Your browser keeps recently shown pictures for your
signed-in account, so a page you open again shows them without loading
them again. They stay in this browser after you sign out, until another
account signs in here or newer pictures need their room, and Qivo shows a
kept picture only for a person whose current details still name it.

Other people's changes appear automatically, also while your own changes are
still saving. Your edits appear immediately. If the server refuses an edit,
Qivo undoes only that edit and shows an error, and your other changes stay.

A task's **Activity** lists comments and changes from oldest to newest. Qivo
keeps every change of a task, and **Show earlier activity** loads older ones.
In a long thread the task window lets go of rows far from where you read, and
**Show newer activity** loads them again ([The task window](./the-task-window.md)).
Changes name the
person or agent responsible and show old and new field values. Description
changes include short excerpts. Departed members appear as **Someone**.
Automated task changes identify **via MCP** or **via the REST API**. REST
changes made with an agent key include the key name in parentheses. Comments carry the author or agent's
name without a separate API label. Everyone who can see the task can see
which personal agent worked on it and who owns the agent.

When people or agents have matching labels in the task window, Qivo uses
short IDs to show who wrote or edited a comment or made a change. Names
in the description of a change, such as the previous and new assignees,
stay as recorded. Invisible formatting characters don't count when
comparing labels. Former personal agents show **Retired** and a short ID.

## Required sign-ins

If you're signed in but can't see an organization, open **Settings →
Account → Profile → View required sign-ins**. This option appears when
an organization or a pending invitation needs a different sign-in. If
no workspace is available with your current sign-in, Qivo shows the
required sign-ins directly. Choose the button for the organization you
want to open and use the work account with the address shown. If you have
several choices here and a Microsoft sign-in fails, **View all required
sign-ins** takes you back to the list.

If you're waiting to join your company, sign in with the required account
before you [create a separate organization](./administration-guard-rails-and-the-demo.md#managing-projects-and-accounts).
If you create your own first, you'll join the company as a guest, even
if it invited you as an admin. Guests can't join teams. If you were
invited as a Viewer, your existing project access stays read-only.

If Qivo says the email already has an account when you try Microsoft or Google,
choose **Sign in to your existing account**. Use your usual method and
verify your email if prompted. Then choose the required provider for that
organization and use the work account with the same address. If Qivo asks
for a recent sign-in, sign out and back in first.

## When someone else changed it first

Two people can open the same task and both change it before either sees the
other's change. Qivo checks each field you change against the value you saw
when you changed it. If someone else changed the same field since, Qivo does
not save your change. A notice stays until you close it and says what
changed and, where Qivo knows, who changed it, such as **Not saved. Emil
Berg changed the status of QN-12. Your change was discarded.** If you made
the other change yourself, in another tab or on another device, the notice
says so.

- Qivo checks only the fields you change. Someone else's change to another
  field, such as the assignee while you edit the title, does not stop yours,
  and two people who choose the same value both save.
- Your own quick edits in a row save, such as several changes to the
  remaining hours.
- A refused description or comment edit stays in its editor. A refused
  title stays in its field, as do remaining hours typed in My view's
  Overview while it is on screen, and a milestone's name or date refused
  when you save it in the Milestones window stays there. You can copy your
  text or save it again on purpose to replace the other version. Hours
  refused after you left the Overview are discarded, and the notice says so
  ([My view's Overview](./the-overview-project-health-at-a-glance.md#my-views-overview)).
- A Roadmap change that saves several tasks at once, such as **Auto-move**,
  saves all or nothing. If one of its tasks changed since, none of its
  changes are saved.
- Deleting a comment, milestone, label or team that someone changed since
  you saw it is refused too, so you can check it before you delete it again.
  So is removing a link between two tasks after someone changed its kind.
- New tasks and other new records are not checked, because nobody else can
  have changed them yet.

The settings fields keep your text the same way while you edit them: the
organization's name, address, attachment size and default plannable hours,
**Your name**, a person's name and plannable hours and an invitation's email
address in **Organization → Users**, a label's name in **Organization →
Labels**, a team's name and its members' hours, and a project's name,
description and review time. If someone changes the same setting while
you type, your text stays and a line under the field says what it was
changed to, such as **Changed elsewhere to “Northstar Labs”.** It does not
say who made the change. The field saves nothing until you choose **Use
saved**, which shows the saved value, or **Keep mine**, after which your
next save replaces it. Someone else's change to another setting leaves your
text alone. A save that fails for another reason keeps your text too,
unsaved, so you can correct it and save again. An invitation address Qivo
cannot use goes back to the saved one instead.

An edit that was waiting to save when your connection dropped is checked
when it reaches Qivo. If someone changed the same field of a task or a
comment in the meantime, the notice says they changed it **while you were
offline**. For other records Qivo does not know when the change was made,
so the notice says only that it changed.

Agents and scripts can ask for the same check through the REST API and MCP
([Automation and AI](./automation-ai-the-rest-api-and-the-mcp-server.md)).

## Appearance preferences. Themes and the Canvas background

Choose **Dark** or **Light** under
**Settings → Preferences → Appearance → UI theme**. Dark is the default.
Your choice saves automatically and follows your account across organizations
and devices. If you had chosen the former Blue theme, Qivo shows Dark.

Under **Descriptions and comments**, **Collapse code blocks** starts on.
Turn it off to see code expanded when you open a task. You can always
expand or collapse an individual code block while reading. Code stays
visible while you edit a description or comment. Collapsible sections
start closed with either setting.

**Canvas** controls the workspace background, and with it the layout,
independently of the theme:

- **Image of the month** is the default. A special occasion's image takes
  priority from its start date through its end date. On other dates, Qivo
  shows the current month's image. If no scheduled image is available,
  Qivo uses its default photo. The background updates at midnight UTC or
  when you return to an inactive tab.
- **Custom image** uses your uploaded image.
- **No image** uses the theme's solid background without requesting an image.

With an image, the workspace sits centered in the window, and its panels,
cards, windows and menus are tinted glass that lets the image show through.
The sidebar starts level with the Board's column headings or the first
row of content in another main view. The view selector or page title and
the space for filters stay above both. Switching views or projects keeps
the sidebar and the gaps around the top menu in place. Desktop filters
stay on one line. If they need more room, scroll the filter bar sideways.

With **No image** the workspace fills the window. The sidebar runs down the
window's left edge and the view selector sits at the left of a plain top bar.
Below the top bar the view lies on one solid sheet, and its panels have no
frames of their own. On a computer with a mouse or a trackpad and no
touchscreen, a project or sub-project row in the sidebar shows its **…** menu
while you point at it or the keyboard focus is in it, and the current row
always shows it. When the sidebar's **Projects** tree, or the navigation of
**Settings**, holds more than you can see, it fades out where it is cut off,
at its own lower edge or at the window's, until its end is in view.

The main views share the same width, even when a project has no sub-projects
or a sub-project has no tasks. Settings keeps its own width across all its
pages. In windows narrower than 1,120 pixels, all Canvas choices use the
[phone layout](./qivo-in-one-minute.md#using-qivo-on-a-phone).

The settings page shows a preview of the chosen image, the small copy Qivo
made of it. For a shared image without one it shows the background itself.
It also shows any available title, location and creator information for the
shared image. For **No image** it shows a drawing of the layout.

To upload a background, select **Custom image → Choose your image**, or
drop one image file on the preview or the buttons under **Custom image**.
Use JPEG, PNG or static WebP with these limits:

- At least **1600 × 800 pixels**.
- Aspect ratio from **1.3:1 to 3:1**.
- At most **32 megapixels** and **8 MiB**.

**Replace your image** changes it. **Remove custom image** returns to
**Image of the month**. Selecting Image of the month or No image keeps your
upload for later use. Personal backgrounds stay within your account and do
not appear in Qivo Admin.

Images fill the workspace with a centered crop. Crop controls are unavailable.
The workspace opens while images load and uses a solid background, in the
centered layout, if no image is available. Your browser may cache your
chosen background and preview for your account. The public demo does not
keep this persistent cache.

Under **Roadmap**, **Hide Backlog in Roadmap** and **Hide Done in Roadmap**
are both on by default. Turn either off to show those tasks on
[the Roadmap](./the-roadmap.md). When you show Backlog, Backlog tasks
without dates appear as unplanned rows.
Done tasks appear as dim gray bars when their dates overlap the window.
Both choices follow your account across organizations and devices. On the
timeline, **Options → Show Backlog** and **Options → Show Done** change
these same preferences.

## Your inbox

By default, your **Inbox** tells you about mentions in descriptions and
comments, tasks ready for your review and work handed back to you after
review. You also hear when other people, their personal agents or
organization agents assign you a task or comment on a task you follow.

**Choosing notifications.** Under **My settings → Preferences → Notifications**,
choose **Inbox**, **Email**, both or neither for each kind of update.
Each choice saves automatically for all your organizations and devices.
Changing it leaves existing Inbox messages, filters, the tasks you
follow and your agents' Inboxes unchanged.

Email starts off for every kind of update. Two settings control
notifications about tasks assigned or handed back to you.

- **Tasks assigned by others or handed back to you** covers assignments
  from other people, their personal agents and organization agents. It
  also covers work handed back to you after review, even by your own
  personal agents. It is on by default for **Inbox**.
- **Tasks assigned to you by your agents** covers assignments from your
  personal agents when they create a task or edit it later. It is off
  by default for both **Inbox** and **Email**. You still follow the task
  even if both are off.

You can also choose whose new comments you receive on tasks you follow.

- **Comments from others on tasks you follow** covers other people,
  their personal agents and organization agents. It is on by default
  for **Inbox**.
- **Comments from your agents on tasks you follow** covers your own
  personal agents. It is off by default for both **Inbox** and **Email**.
  You can turn it on even if you turn off comments from others.

Three more settings for tasks you follow are off by default for both
**Inbox** and **Email**.

- **Tasks you follow marked Done** tells you when someone moves a task
  to **Done**. To get these updates, turn it on even if you already
  receive other status changes.
- **Other status changes on tasks you follow** covers moves to any other
  status, including reopening a **Done** task.
- **Other changes on tasks you follow** covers changes to the assignee,
  reviewer, priority, title, description, dates, remaining hours, pauses, project or
  parent, as well as restoring a task.

Creating a task in any status, even **Done**, sends no status update.
A task with subtasks takes its dates, status and remaining hours from
them. A change to a subtask that only affects those calculated values
sends no message to the parent's followers.

If someone mentions you in a new comment on a task you already follow,
either your mention setting or the comment setting for that author can
notify you. This includes mentions from your own agents. Even with both
settings on, you get the update only once in each place. If someone edits an
existing comment to add a mention of you, only your **Mentions in comments
and descriptions** setting applies. Editing a comment that already mentions
you does not notify you again.

If one edit mentions you and assigns the task to you or asks for a
review, your Inbox shows the updates you chose together in one message.
If the assignment or review request starts you following the task,
each channel that delivers it also includes the status and other
changes you chose for that channel.
This works even if you turned off mentions. Assignments to you and
requests for your review appear before other changes. If someone creates a task
**In Review** with you as both assignee and reviewer, one message can
show both **Assigned to you** and **Ready for your review**. When this
is the latest message, you can see both details in the Inbox list.

Qivo groups updates about the same task into one email and waits five
minutes after the latest eligible update. The email says who made the
latest update of each kind. For example, if you choose **Other changes
on tasks you follow** and people edit the priority and due date in
separate saves, the email names the last person to change each field.
If you turn on **Email** for both status settings, Qivo includes only
the latest eligible status change in each email.
It names a personal agent and its owner when the agent acts. It
links to the task and your notification preferences. Comment and
description text stays in Qivo.
If you turn off **Email** for a kind of update, Qivo skips any of that
kind still waiting to go out.

If you read, snooze or remove an Inbox message before the email goes out,
Qivo skips the updates shown in that message. You can choose email alone.
For example, if you receive status changes in your Inbox and due date
changes only by email, reading the status change still leaves the due
date change in the email, even when someone saved both together.
Email-only updates create no Inbox message or desktop alert. Task emails
are unavailable in the private demo.

Your own actions do not notify you. Updates made through the REST API and MCP
also generate messages. Agents, and assistants acting for you, read the inbox
through the REST API and MCP
([Automation and AI](./automation-ai-the-rest-api-and-the-mcp-server.md)).
Clearing it and following tasks need a credential that can make changes, so a
Viewer agent can only read the messages it already holds.
Only you can see your Inbox. If you lose access to a task, its updates
disappear from your Inbox and you stop receiving new ones. Losing access
doesn't remove you from the list of followers. If you regain access,
any messages that remain reappear.

Each personal agent has its own Inbox, available only through MCP and REST.
All clients [connected as that agent](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents)
read the same Inbox, whether they use OAuth or an agent key.
Reading your messages leaves the agent's Inbox unchanged.
When you delegate a role, the agent follows the task when it takes the work.
You can follow the task yourself to hear from teammates and, if you
choose, get comments from your agents. Both status settings and **Other
changes on tasks you follow** exclude edits by your own agents.
Your settings for mentions and **Ready for your review** still apply
when your agents mention you or ask for your review. If you're the assignee
and the task has a reviewer, leaving **In Review** counts as handing it
back to you, including when your reviewer marks it **Done**. **Tasks
assigned by others or handed back to you** can still notify you even
with **Tasks you follow marked Done** off.
If both updates reach your Inbox, they appear in one message.
Only you and your personal agents can mention those agents. Other people
can mention you.

**Archiving and deleting.** Archiving or deleting a task permanently
removes all its Inbox messages for everyone, including unread and
snoozed messages. The same applies to automatic archives, to subtasks
archived or deleted with a task and to every task in an archived or
deleted project or sub-project.
The messages disappear at once. Qivo deletes them in the background,
even if you restore the task or project right away. Archiving sends no
Inbox message. You receive no task notifications while the task or its
project is archived.

Restoring a task from the archive or [Deleted items](./how-work-is-organized.md#deleted-items)
can send a new **Restored** update to other followers who receive
**Other changes on tasks you follow**. The task must be active again.
Parents restored with a subtask send no **Restored** update. Restoring
a project or several items at once from Deleted items sends none.

**Following tasks.** Click the eye button in a task window to open
**Followers**, then use the eye beside **Me** to follow the task or stop
following it. Anyone with access to the task, including viewers, can see
people and organization agents who follow it. Other people's personal agents
stay out of the list. The eye and **Followers** work in every task window, except while Qivo
cannot check that task for changes. An archived task's window has no eye button.

Organization admins and the named project lead can remove other followers
with **×** or use **+ Add** to add an active person or organization agent with the Standard user role
who can access the task. **+ Add** lists them 25 at a time, with a
search over names and **Load more**. It shows and searches no email
address. Viewer agents receive no new messages and
cannot be added. People who later lose access stay followers. Managing
followers does not give access to anyone's inbox.

Qivo makes you follow a task when you are assigned or handed it, mentioned
on it, or comment on it. Creating a task alone does not make you follow it.
Removing you as assignee does not stop your following.

Following a task, and adding a follower, work only while the task has fewer
than 100 followers. While it has 100 or more, **+ Add**, and **Me** for
someone not following yet, are disabled with **This task has 100 followers or
more. Following it, and adding a follower, work only while it has fewer than
100.** A follower can still stop following,
and a comment or a mention no longer makes anyone follow. People can still
receive mentions. A new assignee or reviewer still follows. A comment
or description can mention at most 100 people. Qivo refuses to save one that
mentions more, keeps your draft and says **A text can mention at most 100
people. Remove some mentions and save again.** A task can pass 100
followers through its assignee and reviewer. **Followers** then shows
the people and agents you can see among the first 100 and says **Showing
followers from the earliest 100. Later ones show here as earlier ones
unfollow.** Other people's personal agents count toward the limit even
though you can't see them in the list. Retiring an agent frees its places
as Qivo removes its follows in the background. On such a task, a comment or a
change reaches the first Inboxes at once and the rest a few seconds
later. The same holds when many of the people it mentions or notifies have
snoozed a long thread about the task, because each message wakes theirs. Changes saved for many tasks at once, from the Roadmap, by
reassigning tasks when someone loses access or by detaching the active
subtasks of a deleted task, reach Inboxes a few seconds after the save.

A hand-off happens when a task enters **In Review** with you as reviewer, you
become the reviewer during review, or work returns to you as assignee when it
leaves review or loses its reviewer. If you stopped following, a hand-off
makes you follow again, even if you hold both roles. **Ready for your review**
controls notifications to the reviewer. Setting a reviewer before review does not make
them follow yet. Tasks with subtasks stay
with their assignee and do not hand over ([Task ownership](./how-work-is-organized.md#the-task)).

**Reading messages.** Each task has one row showing its current title, its
age, and its project and sub-project. If a personal agent sent the latest
message, the row also names the agent and its owner. The Inbox shows up
to 50 tasks a page,
with **Previous** and **Next** at the list's end. Sorting, filters and search
apply across all pages of the main list. New updates move a task to the
start of **Newest first**, or to the end of **Oldest first**, where it can
show again on a later page. If a task moves from an earlier page to the
page you're reading, use **Previous** and then **Next** to see it.

New updates refresh a task's row and increase its unread counter. Unless
the task is snoozed, opening the row or the task marks its messages read and
leaves only the latest message in the Inbox. Further updates start the unread
counter again on the same row. A row keeps at most 50 unread updates.
Beyond that, Qivo drops the oldest ones but keeps the first unread update
and the newest mention, comment and change. On a task with many followers
it does so moments after the update arrives. Your email choices have no
effect on which updates stay. Dropping an update to make room leaves its
email pending. Reading, snoozing or removing the row still cancels the
updates it covers. The row says how many it dropped, such as
**12 earlier updates on this task are not listed**, and the task's comments
and history still show what those updates were about.

To stay fast, Qivo can stop a page early, as when a search or filter
matches few tasks of a long Inbox. The end of the page then says how far it
looked, such as **Qivo looked through your messages back to** a date and
time, and **Next** looks further. It never says nothing matches before it
has looked through everything. While your messages in an organization are
still being prepared, as for a new seat, the list says **Messages in**
that organization **are still being prepared and are not listed yet.** and
lists your other organizations' messages. When Qivo could not check some
messages, it says **Some messages could not be checked and are not
listed.**

The Inbox badge counts the tasks with unread updates you have not snoozed,
across all your organizations, and shows **99+** above 99. While Qivo is
counting, or can't count right now, it shows **…** instead of a number,
never 0. When it could count only part of them, it shows the count it
reached with a plus, such as **12+**. Read state follows you across devices.

**Finding messages on desktop.** Use the bar above the Inbox to choose
**Newest first** (the default) or **Oldest first** and filter the list.
Filters affect what you see in the list. Your notification preferences
control what arrives. A raised filter button is on. Press it again to turn it off.

- **Mentions**, **Changes** and **Comment** start on. A task matches if your
  Inbox still holds at least one message of a type you leave on. Turn all
  three off to hide every row in the main list.
- **Unread** starts off. Turn it on to narrow the results to tasks with
  at least one unread message.
- **Search** checks task titles, task IDs, project names, message authors
  and summaries once you pause typing. You can enter up to 200 characters
  ([Limits](./limits.md)).

Qivo saves the sort order and all four filters with your account. If the
settings fail to load, choose **Try again**. Search text stays while the
Inbox is loaded and clears on reload. **Snoozed** has a separate list at
the bottom left.

On desktop, selecting a row opens the task's discussion pane. The pane
shows when it's loading the task from the server or can't open it. Click
**Description** to expand its collapsed description. The pane shows the
current assignee or reviewer, Activity and comment box. Use the pop-out button
for editable details, attachments and links; a related task opened there
opens in both the pane and the pop-out. **Open task on Board**, in the
pane's **Task actions** menu or a row's right-click menu, opens the full
task window over its Board, scrolls to the task's card and rings it until a
moment after the window closes. It shows for every task with a project,
and Qivo says so if you cannot open that project.

Select the project or sub-project in the task's breadcrumb to close the task
and [open that Board](./the-board.md#showing-a-task-on-the-board).
If you have unsent comments in both the pane and the pop-out, Qivo counts
both in the question. **Save** posts both comments and **Discard** drops
both. **Keep editing** leaves you in the Inbox with your drafts.

The address follows the selected task, such as `/app/<org>/inbox/tasks/qn-14`,
so saved links and reloads reopen it. **Esc** closes a pop-out first, then the
selected task, then the inbox. New updates on an open task are marked read as
they arrive while you can see it. In a browser tab or desktop window that is
hidden or minimized, Qivo leaves them unread, so your other devices still
count them, and when you come back it shows them under **New** and marks
them read. Once you mark the task unread or unsnooze it, Qivo leaves it
unread while it stays open, until you mark it read from its row. A **New**
divider marks unread comments and stays in place while you read. It marks
where the unread part starts. Unread changes without comments show a note
instead.

On phones, use **Unread / Mentions / All** and **Filter** to choose the
order and filters. These settings are separate from the desktop ones.
Tap a row to open the full task, including **Details**. **Back to inbox**
restores your list position. Each row's actions button provides read, snooze
and removal controls. Use global search to find tasks and projects on a
phone. A desktop Inbox search does not filter the phone list.

**Desktop notifications.** In a desktop browser, choose **Actions → Enable
notifications** in the Inbox when available. This turns on a notification
for each new Inbox event in that browser while Qivo runs, even with the Inbox
closed and the tab in the background. In supported
Windows and Linux desktop builds, **Settings → Desktop app →
Show notifications** turns them on for the desktop app and is on by default.
**Settings → Preferences → Notifications → Notification delivery**
chooses where they appear. With **Most recently active session**, the default,
they appear only in the browser or desktop app you used last that can show
them, and the next one takes over when it closes or goes offline. With **All
enabled sessions** they appear in every browser and desktop app that can show
them, once in each, so a computer with both may show both. Qivo counts pointer,
key, touch and wheel use as using it, never what you type. Only one tab of a
browser shows a notification, and clicking it opens your Inbox in that tab.
Choosing where notifications appear turns nothing on and asks for no
permission. Phones and tablets show no desktop notifications. Signing in or
reloading shows no notification for each message already there. After your
computer sleeps or Qivo loses its connection, when a burst of updates is too
large to show one by one, and after you enable notifications or they move to
another of your browsers or devices, one notification may say that new unread
activity arrived, with no count; it opens your Inbox. So after you move to
another device, its first notification is often that summary. In the desktop
app, a wake from sleep checks for missed activity at once. Notifications and
their clicks mark nothing read, and the unread count stays current in every
tab and device. **Show notifications** also controls update alerts, and
turning it off leaves your Inbox messages available. Your operating system's
notification settings also apply.

**Managing messages.** Right-click a row or use its **Message actions**
button to choose **Mark as read**, **Mark as unread** or **Remove
notification**. Tasks with a project also have **Open task on Board**.
Read and removal apply
to the task's messages up to the newest one the row shows, so an update
that arrives meanwhile stays unread, or stays as the row's only message
after a removal.

**Desktop actions.** Open **Actions** and check the counts under
**Displayed notifications**. Each number counts the tasks the action would
affect on the current filtered page, including rows you need to scroll to
see. Other pages, hidden rows and **Snoozed** stay as they are.

- **Mark as read** marks unread rows read and keeps the latest message on
  each task.
- **Remove** clears every row on the page, including unread ones.

Both actions cover all messages on each affected task. For example, with
only **Mentions** on, **Remove** also clears notifications about comments and
changes on those tasks. Tasks, their comments and open drafts stay intact.

If the action takes several steps, Qivo asks you to confirm and keep it open.
You have six seconds to choose **Undo** before Qivo saves, or you can
choose **Save now**. If you act on a row yourself during those six seconds,
your choice takes precedence and the count drops. If that was the last
row, the page action ends. If a notification changes elsewhere before
Qivo saves it, Qivo skips that row and tells you how many it left unchanged.

**Phone actions.** The toolbar and the list's menu
offer two actions across all your organizations, even outside the current
page and filters. Both skip snoozed messages and leave tasks, comments and
open drafts intact.

- **Mark all as read** leaves updates that arrive after it starts unread.
- **Remove all read notifications** preserves unread updates, including
  those on a task with older read messages.

These actions include hidden messages about tasks you lost access to
and any messages Qivo is still removing after an archive. An action
stays available if it can change any messages or if Qivo has no count
yet. So **Mark all as read** can be available even when every row looks
read.

Older versions of Qivo kept read messages about archived tasks. These
messages stay hidden even after a restore, but they can keep **Remove
all read notifications** available. Choose it to clear them along with
your other read messages, even if **Remove read messages** is set to **Never**.
Archiving a task now permanently removes its messages. Archiving a
project does the same for all its tasks, including those already archived.

The phone actions work in steps of up to 160 messages. Qivo checks how many
messages each organization has for the action. If it cannot check, it
changes nothing and asks you to try again. When an action needs more than
one round, Qivo tells you before it starts and shows how many messages it
has handled. If it cannot finish in an organization, it tells you how many
messages it handled there. Starting again uses the messages as they are then.

On both layouts, keep Qivo open until the action finishes. You can switch
to another view while it runs. Closing or reloading Qivo stops the action.
Changes already saved stay in effect.

**Snoozing.** In a row's menu, set the number beside **Hours**, **Days** or
**Weeks**, then press that row's **Snooze** button. A snooze reaches at most
366 days ahead ([Limits](./limits.md)). Hover the button to see the return time.
Snoozing marks the task's messages unread, hides the row across your devices
and removes it from the badge count.

On desktop, open **Snoozed** at the bottom left to see when each snoozed
notification returns. A **+** after the count means there may be more.
This list has its own pages and ignores the main list's search, filters
and sort order. It starts collapsed each time you open the Inbox. On a
phone, open the filter menu and choose **Show snoozed**.

Opening a snoozed row leaves it unread. Choose **Unsnooze** in **Message
actions** to end the snooze immediately. The notification returns unread
and appears on the page where it matches your search, filters and sort
order. If the desktop list can't refresh, a notification that belongs
in a different position may stay out of view. Choose **Try again** above
**Snoozed** to load the latest messages.

If you leave the notification snoozed, it returns unread at the chosen
time with a desktop notification if enabled. A new Inbox message about
the task brings it back early. Email-only updates leave it snoozed.
Automatic retention leaves snoozed rows alone.

**Retention.** In **Settings → Preferences → Inbox → Remove read messages**,
choose 1, 7, 30 or 90 days, or **Never**. The change applies where your
current sign-in meets the organization's requirements. New users start at **7 days**. The
period starts when you read the latest message on a task. A nightly cleanup
removes expired read rows without removing unread messages, tasks or comments.
Agents have no settings page, so an agent's read messages are removed after
7 days.
