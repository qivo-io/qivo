Open a task to read its discussion and details. In a subtask, the breadcrumb
at the top left shows the parent task's title after the project and
sub-project. Select the title to open the parent task.

Select the project or sub-project in the breadcrumb to open its Board and
close the task. If the task appears on the Board, a ring briefly marks
its card or, on a phone, its row
([Showing a task on the Board](./the-board.md#showing-a-task-on-the-board)).

Before switching to the Board, Qivo checks for unsaved changes just as it
does when you close the task. **Keep editing** leaves you where you are
with your draft. **Discard** drops the draft and opens the Board. If you
choose **Save** when offered, Qivo opens the Board only after the save
succeeds. If it fails, the task stays open with your draft.

Click the task's own title to edit it. Click the task ID at the top right,
such as `QN-24`, to copy it. The header also contains the
**Followers** eye button ([Following tasks](./working-together.md#your-inbox)) and an
**…** menu with **Copy task ID**, **Copy link**, **Move to sub-project…** and
**Archive or delete…**. With edit access, **Archive or delete…** opens one
window for [archiving](#archiving) and [deleting](#deleting) the task.

While a new task is saving, the address bar and **Copy link** use a longer
link that opens the same task once saved. You can copy the ID from the
header or the **…** menu once Qivo confirms the task number.

In the desktop layout, the full task window leaves the same gap on
all four sides. The discussion on the left expands to fill the available
space. The details on the right keep their width. Use **Close** to return.
In the desktop Inbox, the right pane shows only the discussion.
Choose **Open task in a window** to
see the details too, or **Open task on Board** in the menu to open the full
window over the Board with the task's card behind it
([Your inbox](./working-together.md#your-inbox)).

In the [phone layout](./qivo-in-one-minute.md#using-qivo-on-a-phone), tasks
open as pages, even in Inbox. Switch
between **Activity** and **Details** without losing unsent drafts.
**Details** holds the description, properties, attachments and relationships.
When there is enough height, **Activity** also shows Assignee and, on
tasks without active subtasks, Status above the tabs. Use **Back** or
**Back to inbox** to return.

## The discussion column

To edit a description or comment, click or tap its text. The pencil
opens the same editor. If the task has no description, choose
**Add a description…**.

Drag across text to select it. You can follow a link, tick a checkbox
or expand a section without opening the editor.

Descriptions and comments share the same formatting row. You can paste
Markdown, use the buttons or type shortcuts for headings, lists, quotes
and code. In **Text style**, selecting a heading or code block again keeps
that style. Choose **Text** to return to a plain paragraph.
Formatting keys include Ctrl/Cmd+B/I/E, Ctrl/Cmd+Shift+X and
Ctrl/Cmd+K for links.
Shift+Enter or Ctrl/Cmd+Enter starts a new line within a paragraph.

Type a web address starting with `https://` or `http://` and press Space
to make it a link. Keep the same formatting throughout the address.
If you switch to bold or inline code for the next word, that word stays
outside the link. Qivo keeps paired parentheses and query parameters
such as `?filter[status]=open` and `?q=*timeout*` in a typed address.
Click a link while editing to open, edit or remove it.

When you type or paste text or web addresses, Qivo keeps `++` and `++++`
as written. Saved text such as `++word++` shows all four plus signs.
When you paste formatted text into a paragraph, Qivo keeps the words,
backslashes and supported formatting. It drops underlining. To have
Qivo read the text as Markdown, paste without formatting.

In Markdown, `+ Item` starts a bulleted list. Outside code, `C\+\+` and
`C\++` both display as `C++`. Use an explicit link to show where an
address ends, as in `[Ref](https://example.org/ref)**new**`. Qivo reads
`*timeout*` as italic text. To keep the asterisks in an address, paste
a link such as `[Logs](https://logs.example/search?q=*timeout*)`.

To paste a line exactly as written, switch on inline code with Ctrl/Cmd+E.
While the code button is active, even at the end of a word, Qivo uses
the plain text from the clipboard and ignores a final line break. A
pattern such as `.*C\+\+.*` keeps its asterisks and backslashes.
One spreadsheet row keeps its tabs, even if the clipboard also includes
an image of the row. If you select only inline code, even across line
breaks or paragraphs, the pasted line keeps the formatting shared by
the whole selection. A web address replaces the selected code.
In ordinary text, paste a web address on its own to turn the selected
words into a link. The whole address, including any final punctuation,
becomes the destination. If you paste Markdown such as
`https://a.io/c++20**Guide**`, the address and the bold word replace
the selection.

- Use **Insert → Insert table** or paste a table from a spreadsheet, a web
  page or Markdown. The first row contains the headings. Click a cell to
  see the **Table** menu for adding or deleting rows and columns. Scroll
  sideways inside a wide table. Cells support formatting, links and mentions.
  When you select whole cells and paste a spreadsheet row, each value
  goes into its own cell, even if a selected cell contains code. Paste a
  single plain web address to fill every selected cell. Qivo keeps each
  column's alignment when you paste a web address, a formatted link or
  a spreadsheet row, even over selected headings.
- Choose **Checklist** or paste a list using `- [ ]` and `- [x]`. If you can
  edit the text, ticking a box while reading saves the change immediately.
  While editing, ticks are part of the draft. A checklist does not change
  the task's status or create subtasks.
- **Indent** and **Outdent** move items between levels of a bulleted list,
  numbered list or checklist. When pasting Markdown, indent a nested list
  with two spaces. Use `0.` to start at zero or start each line with
  `1.` for automatic numbering. A jump from `401.` to `403.` starts a
  new list at 403, so both numbers survive a save. To start over at 1
  under the same parent, switch from `1.` to `1)` or back.
- To continue a numbered list, copy several steps in Qivo without
  selecting any surrounding text. If the description or comment contains
  nothing but one numbered list, you can use **Select All**, even for a
  single step. Press Enter where you want to add the steps and paste
  into the empty step. If both lists start at 1, the numbering continues.
  After step 3, the pasted steps start at 4 and later steps in that list
  move down. You can also copy steps from a collapsible section.
  Copied steps from a list starting at 0 or 401 keep their original
  numbers. A list pasted as plain Markdown keeps its starting number.
- If you select from the middle of one item to the middle of another
  and paste a different list, the two ends stay in separate items
  with their original checkboxes. If you copy the selection in Qivo
  and paste it back in place in the same editor, the list stays intact.
  This also works if the selection starts in a code block, extends into
  a neighboring paragraph or moves as you edit text above it. You can
  still paste it back after undoing a cut or other edits to the selection,
  or after inserting a numbered step earlier in the list.
- If you paste a single line over parts of two list items, the line
  follows the first fragment and the second stays in its own item.
  The same applies when the selection spans a paragraph and a list
  item. Each keeps its remaining text. For example, select from the end
  of `401. Error` through the next paragraph, `: Unknown`. Pasting
  `: Unknown` as plain text gives you one item, `401. Error: Unknown`.
- When you paste a single line of plain text into a list item, Qivo
  ignores blank lines around it. Paste a list after the last word of
  an item to nest it. A heading, table, paragraph with line breaks or
  several blocks pasted there go after the top-level item and its
  children. The next item keeps its number.
- To replace an item's text, select all of it. If you paste several
  paragraphs, Qivo skips blank paragraphs at the edges. If the first
  paragraph has no line breaks, it replaces the text and keeps the
  item's checkbox and children. The remaining paragraphs go after the
  top-level item and its children.
- Pasting a heading or a paragraph with line breaks over all the text
  of an item removes that item. Its children move up one level. The
  pasted block takes the place of a top-level item. For a nested item,
  the block goes after the top-level item and all its children.
- **Insert → Divider** adds a horizontal line (`---`).
- Write a task ID such as `QN-123` to link to that task in the same
  organization. The link appears when reading. Use inline code to show a
  task ID as plain text.
- Choose **Insert → Collapsible section** to give a long passage a title.
  Select existing paragraphs first to put them in the section. Readers
  can click the title to expand it. In Markdown, put
  `<details>` and `<summary>Title</summary>` before the passage and
  `</details>` after it.
- Code blocks start collapsed. Click a block's heading to read it, or
  turn off **Collapse code blocks** under **Settings → Preferences →
  Appearance** to start with code visible. The editor always shows the
  contents of code blocks and collapsible sections.

Lists and collapsible sections each support 12 levels of nesting. A list
inside a section starts at its own first level.

Type **@** to mention someone who has access to the task's project. The
list offers nobody else, and it shows names only, never an email address,
whoever you are. Qivo searches those people on the server by partial name
or initials, in any order, and shows 8 at a time in name order, with **Load
more** at the end for the next 8. To mention someone who is not in the
list, give them access to the project first. Choose with arrow keys and Enter or a
click. If people cannot load, **Try again** at the end of the list reads
them again, and the arrow keys and Enter reach it too. While a search is
on its way the list says **Searching…**, and an
Enter you press then picks the first person it finds. In a large
organization the list can say **Showing the people found so far.**, and
**Load more** goes on from there. After 64 people it asks you to keep
typing. You can also search for your [personal agents](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents)
or choose one under your name. Only you and your own agents can mention
them. Select a name from the list to mention someone. Their
[notification preferences](./working-together.md#your-inbox) control how
they hear about it. Typing a name alone sends no mention.

Paste or drag images into descriptions. While the images upload, the
description blurs and shows **Uploading file**. Editing and **Save**
are disabled until the last upload finishes or fails. You can still
use the rest of the task window.

Only images that upload successfully replace your selection. If all
uploads fail, the description and its Undo and Redo history stay intact.
Review the result and press **Save** to keep your changes.
**Discard changes** cancels the upload and discards the entire description
draft, including edits you made before adding the images.

When you save a description with new images, other views show the last
saved version until the save finishes. If the save fails, you can retry
in the original editor.

Hover over an image for Copy or Download, or double-click for full size.
Inline images cannot be pasted across tasks.
Images load as you scroll near them, a few at a time, and show "Loading
image…" in a box of their size until then.
**Save** and **Discard changes** appear when the draft changes.
Long drafts scroll between the formatting row and the save controls.
When a phone has little vertical space, scroll the whole task window to
move through **Details** and reach the save controls, even with the
keyboard open. Descriptions and comments can hold up to 20,000
characters, including formatting. Near the limit the
editor shows how many characters the draft holds, and a longer draft
cannot be saved until you shorten it. Older text saved over this limit
can be read but not edited.

**Comments** can show images linked from the web. To upload an image,
attach it to the task. The composer sits below the newest message, or below
the scrolling Activity feed on phones. In a short phone window, scroll down
to reach the composer. Comments and activity run oldest to newest. A long
discussion opens at its newest 50 comments, and fewer when they are very long.
**Show earlier comments** above the oldest one loads up to 50 more and keeps
your place in the thread. It disappears once the first comment is loaded. If
loading fails, **Retry** asks again. Comments that arrive while the task is
open add to the end. The window keeps about 150 comments and changes of the
task loaded, and lets go of the ones farthest from where you read
([Limits](./limits.md#tasks-and-organizations)). The page it loaded last and
the comments on your screen stay until it next lets comments go, so for a
while it can hold more. As you walk back with **Show
earlier comments**, it lets go of comments near the newest end, and **Show
newer comments** stands where they were. It loads up to 50 of them again
under the comment above it, keeps your place and lets go of the oldest ones,
so **Show earlier comments** comes back at the top. A comment that arrives
while you read further up lets go of comments away from the ones you read.
Comments that load again show the edits and deletions other people made
meanwhile. A comment you are editing stays, and so does the comment you are
writing. Edits and deletions that other people, or your other tabs, make to
the comments older than the newest 50 show the next time those comments
load.

A task holds at most 1,000 comments, counted across everyone who comments
and every way of posting, archive reasons included. At 1,000 Qivo refuses a
new comment and says so. Deleting a comment makes room for one more, and
editing one changes nothing. Only a comment's author or a lead of the task's
project can delete it, so ask a project lead when the comments are not
yours. A task that had more than 1,000 comments before this limit keeps them
all, but takes no new comment until it has fewer than 1,000. You can post at
most 60 comments on one task in any minute, wherever you post them from.
Past that, Qivo says how many seconds to wait before you can post there
again. Deleting a comment does not give that post back, and other people,
and your comments on other tasks, are not affected. On a task created before
Qivo counted comments, a very long discussion can make Qivo ask you to try
again in a minute while it counts them; the count starts at once, so the
next try after that usually works.
The composer keeps your comment until Qivo saves it, and the text cannot
change meanwhile. If Qivo refuses it, for example after you lose edit access,
the text stays for another try. A refused edit stays open with your text too.
If you close the task while Qivo saves a comment and Qivo then refuses it,
Qivo says the comment was discarded. Closing the task, or opening another task
in its window, while a comment, a description edit or a title edit is still
unsent asks first. Qivo offers **Save** when it asks only about comments
and the description and no description image is uploading
([App updates](./qivo-in-one-minute.md#app-updates)). With **Save**,
the text is saved before the task closes or the other task opens. If the comments cannot load, for example
after you are signed out or lose access to the organization, the thread says
so with **Retry** instead of looking empty, and the comments already on screen
stay. A task that was deleted or hidden from you shows an empty thread
instead.
**Comments** is the default filter, and loads no changes. **All** adds changes
such as assignments, status moves, dates, labels and attachments, which Qivo
loads when you choose **All**, starting with the newest 50 each time you
choose it. Until they arrive the thread says **Loading activity…**, and if
they cannot load it says so with **Retry** instead of showing the comments
alone. Going back to **Comments** stops loading changes. Choosing **All** or
**Comments** opens the thread at its newest end, and lets go of the comments
above **Show newer comments** if it showed. A task keeps all its changes.
**Show earlier activity** above the oldest row loads what comes before it:
earlier comments or up to 50 earlier changes, whichever the oldest row needs,
or both. The comments and changes count together toward what the window keeps
loaded, and past it **Show newer activity** stands where the window let rows
go and loads them again. Until the first comment and the first change are
loaded, **All** shows only the rows since the later of the oldest loaded
comment and the oldest loaded change, and around **Show newer activity** it
leaves out the rows beside the other kind's gap, so it never shows comments
beside a gap in the changes, or changes beside a gap in the comments. A
comment you are editing stays on screen either way. At one moment, changes
show before comments, in the order they were made. Field-change entries show
before and after values, including short description excerpts. A **New** line
marks unread activity. It sits at the top of the loaded comments when the
first unread one is earlier, and under **Show newer comments** when the first
unread one is among the rows the window let go
([Your inbox](./working-together.md#your-inbox)).
When nothing unread is on screen, such as a change under **Comments** or a
comment that was deleted, a note at the end of the thread says there is new
activity. Under **Comments** it adds that changes show only under **All** when
your unread inbox updates include a change or a mention in the description.

You can edit or delete your own comments. Project leads can moderate other
people's comments. If you switch comments with unsaved edits, Qivo asks
what to do with those edits first. If you already pressed **Save**, wait
for it to finish before editing another comment.
The edit indicator shows when and by whom a comment changed.

On desktop, use the pop-out beside **Description** or **Activity** to read it
in a separate window. It keeps the task's breadcrumb, title and ID, and the
All / Comments filter follows you. A draft does not move between the column
and the window, so opening or closing the window while that section holds
unsent text asks before the text is discarded. Wait for a description or
comment to finish saving before opening or closing that section's window.
This also applies to collapsing **Description** in Inbox. If a formatting
menu is open, clicking outside the window closes the menu first. Close the
window with **X** or **Esc** to return to the task.

## The details column

Details contains priority, reporter, assignee, Remaining, Due and Plan.
Status and reviewer appear only on tasks without active subtasks. Reporter
is read-only. **Remaining** is editable on a task without active subtasks and a
read-only **Σ** total on a group ([Task groups](./how-work-is-organized.md#the-task)).

**Plan** shows the start and end dates and the duration when scheduled.
On a task without active subtasks, set a date to schedule it or choose
[**Plan on roadmap**](./planning-against-real-capacity.md#plan-on-roadmap).
The button is disabled for a Done task without dates. The date pickers
reject an end later than the due week.

A task with active subtasks takes its dates from them. Its date pickers
are disabled with the hint **Dates come from subtasks** and there is no
roadmap button. To change the dates, plan the subtasks.

Viewer access shows the values but disables editing ([Project access](./who-sees-what-the-access-model.md)).
While Qivo is still loading a task's project, the task window takes your
access from the task itself.
**Assignee** and **Reviewer** open a list of the people who can take the
task, 25 at a time with **Load more**, after **Unassigned** or
**No reviewer** and the current assignee or reviewer, checked. Choose
**Unassigned** or **No reviewer** to clear the field. Click outside the
list to close it without changing the field. The search finds a
person when every word you type is in their name, in any order, ignoring
case and accents. After 500 people the list asks you to search. A current
assignee or reviewer who can no longer take the task stays named and
checked, with a note, but can't be chosen again. The list says when people
can't be listed yet, when Qivo couldn't check who can take the task, and
when it shows only the people found so far, and offers **Try again** after a
failed load. If the task has just gained subtasks, **Reviewer** says that a
task with subtasks has no reviewer of its own. Qivo checks the person again
when it saves your choice, and says why if it refuses.

To delegate either role, choose one of your personal agents under your
name or search for it by name. Only you can select your agents. Other
people see you in the field. The task's **Activity** shows the delegation
to everyone who can see the task. Choose yourself to take the work back,
or choose someone else to reassign it.

Use the buttons beside **Labels**, **Parent**, **Subtasks** and **Linked tasks**
to add or change them. Relationship pickers can create a task if no existing
task matches. Attachments support drag-and-drop and follow the
organization's per-file size limit ([Attachment limits](./organization-and-team-settings.md)).

The **Parent**, **Subtasks** and **Linked tasks** pickers search on the
server and show 25 tasks at a time, with **Load more** for the next 25. The
search covers every task you could choose, also tasks that have not loaded
into the workspace yet, and finds a task when every word you type occurs in
its ID or title. The task's current parent, subtasks and links show first,
checked, so you can take them off, and one you take off stays listed,
unchecked, so you can choose it again. When someone else changes one of
them while the picker is open, the picker shows the change once the window
does, also for one you just picked. While the window is still loading them,
or could not load them all, the picker says so, and while their list could
not load, they stay checked and cannot be taken off there. So does one you
can no longer change while the picker is open, as after your access
changed, and if someone else then takes it off, it shows unchecked and
cannot be chosen there. **Parent** and **Subtasks** list the task's own
sub-project alone, where a subtask stays with its parent. **Linked tasks**
lists the task's own sub-project first, then the other sub-projects of its
project, each in the order its tasks were created. If the task moves to
another sub-project meanwhile, the picker lists them again from the start.
**Linked tasks** stops at the end of the task's own project, and **Search
all your projects** goes on into your other projects.
A typed task ID, such as QN-12, finds that task first, anywhere you could
link it. In a large organization a picker can say **Qivo checked part of
the tasks. Load more continues.**, and **Load more** goes on from there.
After 200 tasks a picker asks you to search to find more. **No matching
tasks.** appears only once the whole list and the task's current relations
have loaded, beside the row that creates a task where you can create one.
Enter picks the only task shown, or creates a task when none matches, once
the whole list and the task's current relations have loaded, and in
**Linked tasks** also at the end of the task's own project. A typed task ID
picks its task at once.

The label picker searches the organization's labels on the server and
shows 25 at a time, with **Load more** for the next 25, finding a label
when every word you type occurs in its name, ignoring case and accents.
The task's own labels show first, checked, so you can take them off, also
ones not yet loaded. **Create new label** appears once Qivo has checked
that no label of that name exists, in any case. A label whose name you
type exactly shows first, and Enter picks it. Otherwise Enter picks the
only label shown, or creates one when none matches, once the whole list
has loaded. After 200 labels the picker asks you to search to find more. A
label Qivo is still reading shows **Loading label…** in the Labels section
until it arrives, and one that could not load shows **Couldn't
load this label** with **Try again**, and can still be taken off. If the
names cannot load again later, the section keeps the names it showed and
offers **Try again**. A label deleted since the picker listed it says
**This label no longer exists.** when you pick it, and leaves the list.

A task has at most 20 labels, 100 links and 100 attachments, with images in
its description counted as attachments while the description shows them.
Taking an image out of the description and saving frees its place at once,
and an undo that brings the image back within a day keeps it. A task keeps
the 100 images most recently taken out this way. At a limit the control is
disabled with a sentence such as **This task already has 20 labels, the most
a task can have. Remove one first.**,
and the label picker only takes labels off. A file you drop or paste on a
full task is refused before it uploads. Outside the private demo, one person
can have at most 20 uploads in progress in an organization at once, in the
app, over the REST API and over MCP together. An upload stops counting
when the file is attached or Qivo receives a cancellation after you
discard a description draft. Otherwise it stops counting an hour after
it started. Outside the private demo, a file must also arrive within 5
minutes, plus a second for every 32 KiB of it and at most 8 minutes, so a
20 MiB file needs a connection of about 350 kbit/s. In the private demo a
file must arrive within 30 seconds. If an upload fails, Qivo tells you.
Check your connection and try again, or attach a smaller file. A
link also needs room on the other task, so picking a task that has 100
links is refused with a sentence that names it. The window counts only the links whose other task you can see, so
Qivo can also refuse a link when you make it, naming the task that is full.
A new task you create from the **Linked tasks** picker is then not created
either.

Linked tasks show **Blocks**, **Blocked by** or **Relates to**. When the linked
task is Done, the dependency labels become **Previously blocked** or
**Was blocked by**. Cards show the task's title, project, status and owner;
groups omit status, and unowned tasks omit the portrait.

**Subtasks**, **Linked tasks** and **Attachments** load their own lists when
the window shows them. Until a list arrives, its section says the list is
loading, such as **Loading subtasks…**. A list that could not load says **Couldn't load
subtasks.** with **Retry**. When Qivo no longer lets you
see the task, a section says **Subtasks are not available.** A list too large
to load at once shows the rows that loaded with **Some subtasks could not be
loaded.** under them. **No subtasks.**, **No dependencies yet.** and
**No attachments.** appear only once the whole list has loaded and is empty,
and the count beside a heading appears only for a whole list. Until every
subtask has loaded, Progress says **Subtasks are still loading.** or
**Completion unknown.**, and Remaining says **Loading…** or **Unknown**. In
the desktop Inbox, these lists load only when you open the full task window.
In the phone layout, they load when you choose **Details**.
A file, a subtask and a linked task can be removed from
these lists. A file's or a linked task's row shows that it
is being removed until the list no longer holds it, and a subtask leaves
the list at once. A removal is checked against the list as it showed, so
while **Subtasks** or **Linked tasks** could not load its latest list, the
**×** of its rows waits with **Available once Qivo can check this task for
changes**. A link you make shows in **Linked tasks** with the list's next
answer.

A task you open from these lists, from Search, from a link, a bookmark,
Back or Forward, or from an Inbox row before it has loaded into the
workspace shows at once, read from the server: its fields, labels,
description, comments and lists. Until the server answers, the window says
**Loading QN-12…**, or **Loading this task…** when it knows no number yet.
A task the server will not show says **QN-12 can't be opened. It may not
exist, or you may not have access to it.**, the same for every reason, and
the window and its address stay until you close it. A link that names the
task by its internal identifier rather than its number, as a Team sync link
to another organization's task does, is checked again in each of your
organizations when your access changes, and its note offers **Retry**. If
Qivo cannot reach the server, the window says **Couldn't open QN-12.**,
with **Retry**. A task you open by the number in its link takes no change,
which says **Available once Qivo can check this task for changes**, until
the window has read the task on its own, which comes after the reads
already on their way. Then, if you can edit its project, you can
change it: its fields, its description and the images in it, its
labels and its files, its parent, its subtasks and its links, and create
a parent, subtask or linked task from its pickers, a subtask once Qivo has
loaded the task's project. Each change shows at once and
is saved against the task as the window showed it, so a change someone else
made meanwhile is not overwritten. You can also move, archive or delete it
at once, once the window has read every subtask of it; while it cannot,
**Move to sub-project…** and **Archive or delete…** say **Not available
while Qivo cannot read every subtask of this task**. Without User or Lead
access to its project you cannot change it or comment on it, but you can
link it to a task you can edit, and you can still edit or delete your own
comments. Anyone who can see the task can follow it and open **Followers**.
**Plan on roadmap** appears on tasks without active subtasks, even with
Viewer access. It is disabled for a Done task without dates.
When planning starts, the Roadmap opens and highlights the task once its
timeline holds it, unless you have left the Roadmap meanwhile.

If Qivo cannot check a task for changes, the window keeps showing it as
it last loaded and says so, with **Retry**. Its changes then wait with
**Available once Qivo can check this task for changes**, and a title,
description, hours or comment you are typing stays until you can save it.

A task you create from **New task** or a status column's **+** opens at
once from what you typed, before Qivo has saved it. A task you create from
a picker's **Create new** row shows at once on the Board. A new subtask
or parent shows at once in the window you created it from.
A new linked task shows in **Linked tasks** once Qivo
has saved it. Each opens the same way from there. A new task's title,
description, status, priority, dates, hours, due date, pause, labels,
files, comments and the eye take changes at once, and Qivo saves each of
them after the task. Its assignee and reviewer, **Parent**, **Subtasks**
and **Linked tasks**, **Followers**, **Plan on roadmap** (on tasks without
active subtasks), **Move to sub-project…** and **Archive or delete…**
read the task on the server, so
they wait with **Available once this task is saved** until Qivo has saved
it and the window has read it, a moment later. The owner's portrait on its card waits the same way.
If Qivo has saved the task but the window cannot read it, the window keeps
showing the task as you made it and says so, with **Retry**, and its fields
wait with **Available once Qivo can check this task for changes**. A title,
description, hours or comment you are typing stays. If
Qivo cannot save the task, as when you no longer have access to its
sub-project, the task leaves the Board, the window Qivo opened for it
closes and a message says why, and the changes you made in it meanwhile go
with it.

The **×** button removes a relationship without deleting the task.
**Remove subtask** clears the child's parent and keeps the task.

Qivo allows one level of subtasks. On a subtask, the window shows **Parent**
and hides **Subtasks**. On a task with active subtasks, it shows **Subtasks**
and hides **Parent**. A task with no parent and no active subtasks shows
both sections.

A task can have up to 100 active subtasks. At that limit, **Add subtask**
is disabled with **This task has 100 active subtasks, the most a task can
have. Archive or remove one of them first.** Archived subtasks do not count
toward the limit, but a task with even one archived subtask cannot become
a subtask itself. If a picker finds that the task cannot take a parent,
another subtask or another link, it explains why and offers no option to
create one.

A subtask stays in its parent's own sub-project. Setting a parent changes
both tasks, so it needs edit access to the subtask and to the parent. The
parent and subtask pickers offer only tasks of the task's own sub-project
that you can edit, and leave out tasks the limits above refuse, also for
subtasks that are archived. Links, unlike subtasks, can join tasks of any
sub-project or project. The current parent shows first so you can remove
it. Removing a parent needs edit access to the subtask only. Adding or
removing a link needs edit access to one of the two tasks and access to the
other.

## Moving a task

Choose **Move to sub-project…** to move within the task's organization to a
sub-project you can edit. The window lists those sub-projects under their
projects, 25 at a time with a search and **Load more**, the task's own
marked **Current**, and says "No other sub-project you can move it to." when
there is none. **Move** turns on once Qivo has checked the one you choose.
Under the list the window says it is opening that sub-project while it
checks it, and if the check fails or cannot finish it says so with
**Retry**. If your access there drops below User while the window is open,
**Move** turns off and the window says you can no longer move the task
there.
The task keeps its ID, comments, attachments, labels,
activity, links and subtasks. Its review hand-off and the time it became Done
start again at the move, for the task and each subtask that moves with it.
A Remaining estimate that stays with the task keeps its measurement time, so
the move does not restart its
[delay projection](./will-it-be-ready-in-time-the-delay-status.md#how-the-projection-works).

A subtask stays in its parent's own sub-project, so a move to any other
sub-project, in the same project or another one, also moves the task's
subtasks, archived ones included. A subtask that moves stops being a
subtask of its parent. The dialog says both before you move. Qivo refuses
the move if the task has more than 200 subtasks, archived ones included. Restore some
archived subtasks from **Archived tasks** and remove them from the task
first. A move or a new parent is also refused in
the rare case that the task and its subtasks are too large to change at
once.

The assignee and, for a task without subtasks, reviewer must be active and
have User or Lead access at the destination. Otherwise, clear or change them
before moving. The same holds for each active subtask that moves with the
task. Moving a group clears an ineligible reviewer instead of refusing the
move for that reviewer. Qivo checks everyone on the task and on the subtasks
that move when you choose **Move**, and when someone cannot work there it refuses the
move, names them with the subtasks they work on, and says to change who
works on those subtasks first, or to move the task once they can edit that
sub-project. It
names up to five people with up to three subtasks each and counts the rest.

## Archiving

Archiving hides tasks from the Board, Roadmap, Overview, filters and workload
calculations without deleting them or changing their workflow status.
Both manual and automatic archiving permanently remove all
[Inbox messages](./working-together.md#your-inbox) about the task and any
subtasks archived with it, even if you restore them right away.

**Automatic archiving** runs nightly. A task archives once it has been Done
for 30 days. Moving a Done task to another sub-project
starts this count again, for the task and each subtask that moves with it.

The sweep archives subtasks before their parents. A Done subtask moved to
another sub-project starts its count again. Once a group's active subtasks
are gone, its saved status applies again. A saved Done task can archive on a later sweep when its Done
age meets the threshold; a saved To Do task returns to To Do.

**Manual archiving** uses **Archive or delete…** in the task's **…** menu,
which needs edit access. **Archive** is selected first. For a task with
subtasks, the window lists them, and a box such as **Also archive the 3
subtasks**, selected first, archives its subtasks with it. Qivo refuses
the whole archive when the task and its subtasks are too large to change at
once, such as
several subtasks with very long descriptions saved before Qivo limited
descriptions to 20,000 characters. Clear the box to archive only the task.
The subtasks the window lists stay in the task's sub-project as top-level
tasks, and restoring the task later does not bring them back under it. A subtask
archived earlier stays under the task.

Archiving unfinished work requires a reason, which becomes a task comment.
Because it is a comment, it follows the comment limits above. On a task with
1,000 comments, or after you posted 60 comments there within a minute, Qivo
archives nothing and says why, and the window keeps your reason and choices
for another try. Archiving without a reason, where that is allowed, still
works, so at 1,000 comments you can mark the work Done and archive it without
a reason, or ask a project lead to delete comments.
The reason, for an archive or a delete, holds at most 500 characters. A
Done task with no unfinished work going with it needs none. REST and MCP
archiving always include the subtasks. They accept the same optional reason,
which also becomes a comment, but do not require one
([Automation and AI](./automation-ai-the-rest-api-and-the-mcp-server.md)).

Open **Archived tasks** from a project or sub-project's **…** menu, or from
**Settings → Projects → Archived tasks**. The page opens on that project, or
from Settings on the project you were viewing, and otherwise with nothing
chosen, and reads nothing until you choose. Its project list works like
**Search in**
([Search palette](./finding-your-way-around.md#search-palette)). Choose up to
50 projects and sub-projects of one organization at once, each shown under
the filters with a button that takes it off, or **All projects** of one
organization, which the page never starts on. A project includes its
sub-projects. The page lists one organization at a time, so another
organization's projects wait until you clear your choice. It lists the
projects you can see that are not archived. An organization admin's list,
and **All projects**, hold the projects they lead or hold a grant or team
share on, as anyone's. Opened on a project you cannot read, such as one an
admin only manages, the page says **This page can't show the tasks of the
project it was opened for. The project list shows the projects you take part
in.** and starts with nothing chosen. When Qivo could not finish checking
that project, the page says so with **Retry**, and when the check failed it
says **Couldn't check that project.** with **Retry**. A sub-project archived on its own,
and an archived project, show their tasks again once they are restored. The
page shows 25 tasks at a time, newest archived first, and **Next** and
**Previous** move between pages. The line above the list says which tasks
the page shows, such as **Archived tasks 26 to 50**, and the last page says
these are the oldest.

The search, on desktop and phones, looks through every archived task of
that choice by task ID, title, description, status, priority, assignee and
label, with words in any order. A search reads a large archive in steps,
and each page shows the matches found in its step. When a step stops before
the end, the page says how many archived tasks it has searched, and
**Search older tasks** continues from there. Only a search that has read
every archived task says that nothing matches. A page reads only the
projects you can see. When you can see very many projects, **All projects**
asks you to choose a project instead, a project with very many sub-projects
you can see asks you to choose one of them, and several projects that Qivo
cannot list together ask you to choose fewer, for an organization admin
as for anyone.

Select a task's ID or title to open it read-only over the page, with its
description and comments, and **Restore** for someone who can edit its
project. Closing it returns to the page as you left it, with your choice,
search and page, and the page reads its tasks again, so a task you restored
in the window leaves the list.

**Restore** returns a task to its Board and restores archived parents when
needed. The task leaves the list at once, and the page asks for its tasks
again, so the next archived task moves up into it. A task someone else
restores leaves the list when the page asks for its tasks again. A subtask whose parent already has 100 active subtasks comes back as
a top-level task, and Qivo says so. Followers who receive **Other changes on
tasks you follow** hear that it left its parent. You can give it a parent
again once there is room, as a restore
from Deleted items does.
Parents restored this way send no **Restored** update. Restoring a Done task
restarts its auto-archive clock. Archived tasks appear only in **Archived
tasks** and in Search with **Include archived tasks** on, and open from
either as a shared link to an archived task does, read-only under the note
that it was archived, with **Restore** for someone who can edit its
project. When its project is
archived too, the note says to restore the project first, then the task
from Archived tasks.

When someone else archives a task you have open, its window stays, says the
task was archived and shows the task read-only under that note. If you can
edit its project, **Restore** in the window brings the task back into it.
Otherwise the window says that someone who can edit the project can restore
it from Archived tasks. A task that is deleted while you have it open, or
that you can no longer open, says it is no longer here. If Qivo cannot check
the archive, the window says so, and **Retry** checks again. Text you typed in the window and did not send, such
as a comment, a new title or remaining hours, is discarded then, and Qivo
says so. A reason you typed in **Archive or delete…** stays in the window,
which says it was not used, and **Copy reason** copies it. Once the task is
back, the next **Archive or delete…** starts with that reason. If the task
was already archived when you chose **Archive**, Qivo says that your reason
was not used. While the board still shows the task, **Archive or delete…**
stays open with your reason, and once the task leaves the board, the window
keeps the reason the same way.

Search finds archived tasks when **Include archived tasks** is on ([Search palette](./finding-your-way-around.md#search-palette)).
Opening one shows the task read-only under the same note: its title, fields,
labels, description, comments and, under **All**, its changes, with its
project and when it was archived. **Restore** shows for someone who can edit
its project, and the fields say **Restore this task to change it**. An
archived task's window shows no parent, subtasks, links or attachments, and
has no comment box and no eye.

## Deleting

Choose **Archive or delete…** in the task's **…** menu, then **Delete**. It
moves the task to [Deleted items](./how-work-is-organized.md#deleted-items)
with its comments, attachments, links and labels, and you can restore it from
there. It needs edit access to the task's project. An optional reason is
shown in Deleted items. The button names what goes, such as **Delete QN-142**
or **Delete 4 tasks**.

For a task with subtasks, the window lists them first. A box such as **Also
delete the 3 subtasks**, selected first, deletes the listed subtasks, which
share the task's sub-project. Archived subtasks are not deleted. Clear the
box to delete only the task. A subtask whose parent is deleted, and
that is not deleted itself, stays in its project and becomes a top-level
task; archived subtasks follow a moment after the delete. Restoring the
parent does not bring it back under it. For each subtask that stays active,
followers who enabled **Other changes on tasks you follow** get an update
about the removed parent.

If the subtasks change while the window is open, it shows the new list and
asks again. The window stays open until Qivo has saved the archive or delete,
and a refusal leaves it open. Deleting a task permanently removes its
[Inbox messages](./working-together.md#your-inbox) and those of any
subtasks deleted with it. REST and MCP
deletes also go to Deleted items and keep the subtasks
([Automation and AI](./automation-ai-the-rest-api-and-the-mcp-server.md)).
