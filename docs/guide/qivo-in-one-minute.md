Your organization contains projects, each with sub-projects where tasks live.
On desktop, `qivo.io/app` reopens your last project or sub-project. On your
first visit, or if that project is no longer available, Qivo opens the
first project in the sidebar.

Select another project in the sidebar or [**My view**](./finding-your-way-around.md#my-view)
for your own tasks. The **Projects** title opens
[**All projects**](./finding-your-way-around.md#all-projects), which lists the
projects you take part in, your favorites first. Projects and My view
offer [three views](./finding-your-way-around.md#the-three-views). A project
opens in the view you used last, starting with the **Board**.

- **Overview** shows overdue, late, blocked and paused tasks, each person's
  load and the milestones. On desktop, check **Tasks left** and **Hours left**
  in the bar above the list.
- **Board** groups tasks by status.
- **Roadmap** schedules tasks by week and shows each person's workload in
  the **Team** strip.

On desktop, use the bar above [your Inbox](./working-together.md#your-inbox)
to find messages and act on the current page. In
[Team sync](./planning-against-real-capacity.md#team-sync), use the bar to
choose whose work to review and see how many tasks you've covered.

To plan work, create a task, add an assignee, remaining hours and a due date,
then drag its bar on the Roadmap. Assign the task to a person or an organization
agent, or delegate it to one of your [personal agents](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents).
Qivo updates the plan as you edit
and flags projected delays. Other users see saved changes live.

Views and dialogs may show **Loading…** the first time you open them.

Qivo never loads every task for a page or an action. The Board, the task
list, the Overview, the Roadmap, Team sync, Search and the task window
show what the server answers for them. A task you open from
Search, a link, a bookmark, Back or Forward, an Inbox row, or a task's
subtasks or linked tasks shows at once, and you can change it at once, its
parent, its subtasks and its links included. A task opened by the number
in its link takes changes once the window has read it on its own. Moving,
archiving and deleting such a task work at once too, once its window has
read every subtask of it. A task you create from **New task** or a
status column's **+** opens at once and takes changes at once, which Qivo
saves after the task. Its assignee and reviewer, its **Parent**,
**Subtasks** and **Linked tasks** pickers, **Followers**, **Plan on
roadmap**, **Move to sub-project…** and **Archive or delete…** wait with
**Available once this task is saved** until Qivo has saved it, a moment
later. An open task's
subtasks, linked tasks and attachments load on their own, and its
**Parent**, **Subtasks** and **Linked tasks** pickers search every task on
the server. Settings and all its pages open at once. A link to one task
opens without loading every task.

If your organization uses Microsoft and sign-in asks for admin approval, see
[Microsoft sign-in and administrator approval](./microsoft-sign-in-and-administrator-approval.md).

## Private demo

The homepage's **Demo** button opens `demo.qivo.io`. Select **Create demo
workspace** for a private copy of Northstar Labs with sample projects, tasks
and teammates. You can use the **Language** menu on the welcome page and
while Qivo prepares your copy. The public demo currently offers only English.
Qivo signs you in as Nora without an email address or password. Opening the
welcome page alone creates nothing. The welcome page links to the
[Privacy notice](/privacy/), which says what Qivo records about a demo.
Other visitors receive separate copies, and sharing a task link does not
give them access to yours.

Qivo keeps a private copy ready so you can usually start right away.
If someone just took that copy, Qivo prepares yours when you select
**Create demo workspace**. A progress bar shows how much is ready.
If you leave during preparation, returning in the same browser continues
where it stopped.

You can edit the sample work, scheduling and team. Demos start with the Dark
theme and **Image of the month** as the Canvas background. If no image is
scheduled for today, Qivo uses the default photo. Change these in **Settings →
Preferences → Appearance**.

Your 24 hours start when you sign in, even if Qivo prepared the copy earlier.
The banner shows the time left. Returning in the same browser resumes
your demo without extending the deadline. At expiry, access ends
and the server removes the workspace and temporary login, even if the
browser is closed. Cleanup may take additional time. **Try again** creates a
fresh copy. Clearing browser storage loses the login, which cannot be
recovered by email.

If opening the demo makes no progress for 30 seconds, Qivo shows a
connection message with **Retry**. Retry keeps the current login and
deadline. Preparation that keeps moving can take longer than 30 seconds.

Sample people are fictional and cannot sign in. Agent connections, API
credentials and additional workspaces require a regular account. Demo
attachments and background images have a 5 MiB file limit, and profile
pictures 2 MiB. Everything you upload in the demo shares 5 MiB of storage:
attachments, images in descriptions, profile pictures, your background and
the preview Qivo makes of it, so one 5 MiB file can fill it. A file counts
while it is stored, so a file of a deleted task counts until you delete it
for good in **Settings → Projects → Deleted items**
([Deleted items](./how-work-is-organized.md#deleted-items)), and a new
background needs room until you remove the old one. When an upload does not
fit, Qivo says how much is free and how to free space, and deletes nothing to
make room. A background that leaves no room for its preview shows without
one, and Settings says so until Qivo makes the preview, usually within a
few minutes of 1 MiB becoming free. **Sign up for Qivo** opens regular
signup without transferring the demo's contents.

## App updates

Qivo announces new versions and reloads after a short pause. It waits while
you have an open draft, pending save or upload, active planning session, or
one-time key or recovery link to copy. It also waits while you use an input
field, choose a file or are offline. A window or tab in the background
updates too, though a tab you cannot see may do so only when you return to
it.

**Update now** becomes available when it is safe to update and keeps the
current address. While you are offline the notice says the update waits for
the connection, also while you edit. While the notice says the update waits
for the connection, for your edits or for you to select **Update now**,
**Hide notice** hides it. It comes back once that wait is over: when the
connection is back, when your work is finished, or when a newer version is
ready.

Shortly after your workspace opens, Qivo downloads every view and dialog, so
they still open if the connection drops later. One you open while the
connection is down, before it has downloaded, opens once the connection is
back. It says **Loading…** until it opens or Qivo shows **You’re offline**.
If a view or dialog fails to download, it offers **Reload**, the only way
to retry it. Closing its message takes you back and leaves the page and
other drafts open. Reload stays disabled while a draft or save needs to finish.

If Qivo can't load the latest changes, a notice says so and shows when your
view was last current. Editing pauses until the changes load again, and Qivo
keeps trying. **Try again** asks right away, and **Details** shows the error
to pass on to support. Text you were typing stays in its field. A change
Qivo had already sent when the notice appeared still saves and stays on
screen, unless the notice says you were signed out or lost access. An upload
still under way stops and says why. Marking
messages read, your own preferences and your favorite projects still save. You can still revoke keys
and tokens, and admins can still deactivate or remove people. If you were
signed out, the notice offers **Reload** to sign in again. Until then nothing
in the workspace saves, and a change you try says you are signed out instead of
appearing. View preferences still change on this device. Losing your internet
connection does not sign you out, unless your sign-in expires meanwhile. If an
admin removes or deactivates you and you belong to no other organization, the notice says you
no longer have access and offers **Reload**. Your view stays as it was, but
comments and images that were not already on screen no longer load, and
attached files no longer download. Nothing in the workspace saves, read marks
and preferences included. You can still change your appearance and delete
connected apps. After a reload, someone deactivated in their home
organization is told so instead of being offered a new organization.

If the connection drops for two seconds or saving takes much longer than usual,
editing pauses, read marks included. The pause protects your work even
before you see a notice. If you try to make a change, Qivo tells you
it can’t save. Text you were typing stays in its field. Qivo saves
nothing on your device to send later, because others may change the same tasks
meanwhile. Changes you made just before the connection dropped still save once
Qivo reconnects. Editing continues once those changes are saved. View
preferences still change on this device and save once the connection is back.

Qivo shows **You’re offline** only if you tap, click, type, press a key,
scroll or drop a file while disconnected. It waits at least two seconds after
the connection drops and three seconds each time you return to Qivo.
If the connection returns before Qivo shows the warning, it gives the
server up to two more seconds to respond, even after a long idle period.
The notice counts changes still waiting to save. If you try to save while
editing is paused but the notice hasn’t appeared yet, Qivo asks you to try
again. That action still needs a retry even if Qivo reconnects right away.

For example, unlocking your phone with an unfinished edit open won’t trigger
an offline warning. If Qivo reconnects before you use it again or within those three
seconds, it skips both messages, even if an earlier change is still saving.
You see **Back online** only if Qivo showed **You’re offline** for that
outage since you last returned.

**Hide notice** hides a notice about loading or saving, so you can read and
reach what is under it. Editing stays paused. The notice comes back when it
has something else to say, such as when being offline turns into being signed
out, and when the trouble ends and starts again.

If you close or reload Qivo while a change is not saved yet, or while a field
holds text you haven't saved, your browser asks before it leaves. The desktop app
asks with **Leave** or **Stay**. Qivo does not sign you out while a change is not
saved yet. If Qivo closes before it can ask, after a crash for example, the next start
names the tasks with changes it could not confirm, so you can check them. For
that, your browser keeps a note of each change until the server answers. The note
holds the task's number and what kind of change it was, never what you typed.
Signing out clears it. Qivo reports a note however old it is, unless it
belongs to an organization you no longer belong to; such a note is dropped
after 30 days, because Qivo can no longer show you those tasks.

Closing a window or dialog that holds text you haven't sent, such as a comment,
a description edit or a new task's title, asks first. So does opening another
task in the task window, moving elsewhere in Qivo or going back in your browser.
Leaving a page that holds such text, such as a Team sync note or remaining
hours in My view's Overview, asks the same, also when Qivo moves you to a task
or project you just created. **Keep editing** returns to the text, and
**Discard** closes the window or leaves the page, and the text is gone. When
every text it asks about has a **Save** of its own, such as a
description, a comment, a milestone name, **Your name** or the organization's
**Address**, it also offers **Save**. While an image uploads in a description,
choose **Keep editing** to let the upload finish or **Discard** to cancel it
and discard the draft. **Save** is unavailable until the upload finishes or
fails. When you choose **Save**, Qivo saves the text, then closes the window
or goes where you were going, such as the other task. If Qivo cannot save
the text, the window stays open with it and says why.
**Keep editing** still works while Qivo saves. A Team sync note offers **Send**
in the same way while its window is open and its own **Send** can be pressed. A
dialog that creates something, such as a new task, asks with **Keep editing**
and **Discard** only. **Esc** in a description or comment
editor, in its text or on its buttons, asks the same, and there **Discard**
clears only that text and **Save** saves it as the editor's own **Save** does. Without
changes, **Esc** leaves a comment you are editing, or leaves the description so
the next **Esc** closes the window. A dialog's **Cancel** and an editor's
**Discard changes** throw the text away without asking. A field that saves when
you leave it, such as a task's title or remaining hours, saves first, so Qivo
asks about it only when that save could not happen, for example while editing
pauses or when the remaining hours you typed are not a number.

Leaving the Roadmap during a **Plan on roadmap** session asks too, when the
session has changed the task's dates. That includes the starter bar of a
task that had no dates and an end that auto-fit set, but not a change
someone else made. **Keep planning** stays on the Roadmap, **Discard**
restores the dates from before your changes and **Confirm** keeps the new ones, and both go
where you were going. Otherwise the session ends without asking. When the
question also asks about text, it asks about the text and says what happens
to the dates. **Save** or **Send**, where offered, also confirms them, and
**Discard** also restores the dates from before your changes
([Plan on roadmap](./planning-against-real-capacity.md#plan-on-roadmap)).

## Desktop app

Windows and Linux desktop apps are in development and not available to
download yet. Use Qivo in a browser at https://qivo.io/app in the meantime.

In supported desktop test builds, open **Settings** and choose **Desktop app**
under **My settings**. **Start Qivo at logon**, **Close to tray**
and **Show notifications** start enabled. **Minimize to tray** starts disabled:

- **Start Qivo at logon** starts Qivo in the system tray when you sign in to
  your computer. Opening Qivo yourself shows its window.
- **Close to tray** keeps Qivo running when you close its window. Turn it off
  to quit on close. Use **Quit Qivo** in the tray menu to quit at any time.
- **Minimize to tray** hides Qivo in the tray when you minimize its window.
  When it is off, minimizing keeps Qivo in the taskbar.
- **Show notifications** controls desktop alerts for Inbox messages and app
  updates. With it on, the desktop app is one of the places alerts can appear
  under **Notification delivery**. It does not remove Inbox messages or in-app
  update notices.

The desktop test builds save an
[organization export](./organization-and-team-settings.md#export-data) into
the Downloads folder without asking where, and tell Qivo when it is saved. The
download runs in the app and cannot be stopped from the page. If the app
can't save an export itself, it downloads it as a browser does, and that
download doesn't count as a saved export.

These settings apply to this computer. The desktop window has no application
menu row. Linux requires a desktop environment with tray support to show the
tray icon. The Linux app does not check spelling.

## Using Qivo on a phone

Qivo uses the phone layout whenever the window is narrower than 1,120 pixels.
At 1,120 pixels and wider, the desktop layout shows the sidebar and Board
columns. As the window narrows from 1,400 to 1,120 pixels, the desktop
layout shrinks from full size to 80% to keep the filters on one row.
The phone layout uses full-size text and controls. Older browsers that
can't scale the desktop layout reliably use the phone layout below 1,400
pixels.

Zooming in with your browser leaves less room for the desktop layout.
Between 1,120 and 1,400 pixels, Qivo shrinks the layout to fit, so text
may stay about the same size until you zoom in enough to see the phone
layout.

The bottom navigation has **Inbox**, **My tasks**, **Projects** and **Sync**.
Opening the app without a page link starts in Inbox. Direct links still open
their named page. **Sync** opens [Team sync](./planning-against-real-capacity.md#team-sync).
You return to an ongoing meeting where you left off. In a new meeting,
you start on your page if you own open work in the meeting, or on the team
summary if you don't. Work delegated to a personal agent doesn't count.
The first time, Sync asks you to choose a team or project. The tab appears
when you belong to an organization.

Use the search icon in the header to find tasks and projects. Phone pages
have no separate text filter and ignore desktop text queries, including in
the full-screen Roadmap. The exceptions are **Projects**, whose search asks
the server, and **Archived tasks** and **Deleted items** in Settings, which
keep their search boxes. Status and
other filters remain available, as do searches inside people, label and
relationship pickers. The relationship pickers search every task you could
choose on the server.

**My tasks** lists active work before backlog and completed tasks. Choose a
status or open **Filters** to narrow the list. In a very long list, rows
below the first screen appear in the first moments after it opens, in shaded
space; searching the page or printing loads them all first. Project pages
also list tasks; tap one to edit it. To create a task, open its sub-project
and use **New task** in the header ([Creating a task](./how-work-is-organized.md#creating-a-task)).

**Projects** opens the same project directory as the sidebar's **Projects**
title on a desktop: your favorites first, 25 projects a page, a star on each project,
**Sub-projects** under each and a search that also finds sub-projects
([All projects](./finding-your-way-around.md#all-projects)). Each project
has a **Project settings** button. Choose **Manage people** there to open
user, team and email invitation controls. The card’s **…** menu holds **Archived
tasks** and, where you may add one, **New sub-project…**.

**Overview** uses two columns when they fit and one otherwise. A project's
**Needs attention** list comes first below the summary. In My view,
**Your work** comes first, with **Your status**, **Milestones** and
**Your projects** beside it or below it.
Each task in **Your work** shows its remaining hours and actions beside the
title when they fit and below it in narrower rows. **Your projects** shows
10 at a time with **Load more**
([My view's Overview](./the-overview-project-health-at-a-glance.md#my-views-overview)). The view switch reads **Overview**,
**Tasks** and **Roadmap**. **Roadmap** starts on milestones,
listed as the Overview lists them, 10 upcoming at a time with **Load more**
and a collapsed **Past** ([Overview
milestones](./the-overview-project-health-at-a-glance.md)), My view's from
the projects that hold your own tasks; **Task schedule** lists planned and unplanned work; a very long schedule
fills in below the first screen as **My tasks** does. Backlog and Done are
hidden by default. In **Settings → Preferences → Appearance**, turn off
**Hide Backlog in Roadmap** or **Hide Done in Roadmap** to show either.
Done tasks need dates that overlap the [Roadmap](./the-roadmap.md) window.
When a scope has nothing to schedule, for example a project without
sub-projects or My view with nothing assigned to you, Roadmap says why, as it
does on a computer. It keeps **Undo** and **Auto-move**, and lists the
scope's milestones below the note when the scope has some or when Qivo
cannot tell.
**Timeline & team** opens the timeline full screen. In a portrait window
up to 760 pixels wide, the timeline turns sideways. Turn your phone to read
it upright, even with screen rotation locked. In wider windows the timeline
stays upright. Planning, dependencies, date-window controls and team
utilization remain available.

**Back to agenda** or browser Back returns to the same agenda section and
planned/unplanned filter, even if you have widened the window. Once Qivo
switches to the desktop layout, leave Roadmap and open it again to see
the desktop timeline.
Back cancels an active **Plan on roadmap** session
and restores the dates from before your changes. Confirm the plan first to
keep your changes.

Tap your portrait to open the **Settings** menu. Under **My settings**,
choose **Preferences** to change **Language** or open **Appearance**,
**Notifications** or **Inbox**. Choose **Account** for **Profile** and
**MCP access**. Each section opens on its own page with a **Back**
control, as do organization settings, project settings and user profiles.
If you narrow the window with unsaved changes
to **Your name**, Qivo keeps your draft open in **Profile** without changing
the address of the page you were on.
