On the desktop layout, all five Board columns fit across the window. Each
has a pinned status heading and a live count. **Focus** hides Backlog and
Done, so the other three columns expand to fill the space.

When you open a sub-project, its Board shows the columns even before
you add the first task. Select a column's **+** to create a task in that
status.

On a project with one sub-project, each column's **+** creates a task in
that sub-project. If the project has no tasks and no filter other than
**Focus** is on, its Board offers **New task** instead. A project's
**Side-by-side boards** have no status columns, so there the sub-project
heading's **+** creates the task in Backlog.

On a Board of several sub-projects the columns have no **+**.
**Swimlanes by project** and
**Side-by-side boards** have a **+** on each sub-project heading, which
creates in Backlog, and **Swimlanes by assignee**, **Pooled, one board**
and My view have none. A sub-project has a heading while it holds a task,
unless a filter other than **Focus** matches none of its tasks, and every
sub-project has one while such a Board holds no task at all and no filter
other than **Focus** is on. To add the first task to a sub-project without
a heading, open that sub-project
([Creating a task](./how-work-is-organized.md#creating-a-task)). A **+** or
**New task** shows only where you can add tasks. Tasks sort by priority
within their card groups.
A Board shows one project, one sub-project or My view. An address that once
named all projects opens as the Board's own address does
([All projects](./finding-your-way-around.md#all-projects)).

Drag a task to change its status. Read-only tasks cannot be dragged. Valid
destinations highlight and dim their existing cards while you hover;
invalid destinations and the task's current cell do neither. Dropping
changes status, assignee or reviewer according to the layout. It does not
create a parent/subtask relationship.

Lane headings stay visible as you scroll. A Board whose lanes fit in the
window does not scroll up or down. In Swimlanes, after reaching a
lane's final row, the next downward wheel or trackpad scroll advances to the
next heading. Scrolling upward from a heading returns to the previous lane's
last tasks, or its heading if it fits in the window. Tall lanes scroll
normally between those points. Reverse direction to reverse a snap.
Keyboard and scrollbar navigation scroll freely.

Select a project or sub-project heading to open that scope. This works in
Swimlanes, Side-by-side boards and Roadmap. On Roadmap, the adjacent chevron
collapses or expands its rows.

## Board layouts

The layout switcher shows **By project**, **By assignee**, **Pooled** or
**Separated**. Its menu offers:

- **Swimlanes by project**. One lane per sub-project that holds a task, or
  per project in My view.
- **Swimlanes by assignee**. One lane per task owner, sorted alphabetically,
  with **Unassigned** last. The owner is the reviewer while a task waits
  In Review with one. This layout also works within a single sub-project.
- **Pooled, one board**. All tasks share status columns. Cards show their
  project and sub-project as needed.
- **Side-by-side boards**. One small Board per sub-project that holds a
  task, or per project in My view.

In project-based layouts, dragging changes status only. Swimlanes by project
and Side-by-side boards accept drops only within the task's existing project
or sub-project. Use **Move** to change its project. Pooled allows status
changes across its shared columns.

In Swimlanes by assignee, dropping within the same person's lane changes
only status, so entering In Review can move the task to its reviewer's lane.
If changing status alone transfers ownership to the target
person, Qivo also keeps the assignee and reviewer unchanged. For example,
moving a task from In Review to In Progress in its assignee's lane returns
the work to that assignee.

Other drops into a person's lane change the assignee, except in **In
Review**, where they change the reviewer. Dropping into the assignee's own
In Review cell clears the reviewer. That column's **Unassigned** lane
rejects a task that has an assignee. Any new assignee or reviewer must be
eligible for the task's project ([Task ownership](./how-work-is-organized.md#the-task)).
A drop that names someone who can't take the task moves the card, then
Qivo puts it back and says why.

## Cards

Siblings share a card within each status column and lane, under their
parent's title, and each shows inside it as a card of its own. Siblings in
different cells repeat the parent heading.
Tasks without active subtasks outside these groups have individual cards.

On very large boards, cards below the first screen appear in the first
moments after the Board opens, in shaded space that keeps the Board's shape.
Searching the page with Ctrl+F or ⌘F, or printing, loads them all first.
Like every page, the Board stays loaded while you use the others, as long as
the sidebar choice stays the same, and checks its tasks again when you come
back ([Pages stay as you left them](./finding-your-way-around.md#pages-stay-as-you-left-them)).

A task's card shows its title, priority, remaining hours, due date and owner.
Click the card or a parent's title to open the task. Drag a task's card to
change its status; parent headings cannot be dragged and do not add to column
counts.
A matching child keeps its parent heading visible even if the parent does
not match the filters. A group with no matching descendants has no card.

Hover a portrait to read the person's name. With editing access, click the
portrait or unassigned indicator to choose an eligible person or agent, or
**Unassigned**. The list shows the people who can take the task, 25 at a
time with a search and **Load more**, after **Unassigned** and the current
owner, as the task window's **Assignee** does
([The details column](./the-task-window.md#the-details-column)). This also
works for parent tasks. While a task is In Review with a reviewer, its
portrait picker changes the reviewer and offers **No reviewer** to clear it.

Paused tasks show an amber mark. Cards show a yellow dot beside
**Behind plan** or a red dot beside **Late**
([Delay status](./will-it-be-ready-in-time-the-delay-status.md)).
A muted **Delay unknown** banner marks a task whose delay depends on its
owner's other work when Qivo could not read that work, so such a task never
looks on track without a check. When the last
active subtask leaves a parent, it returns to a normal card in its saved
status column.

## Which tasks a Board shows

Qivo's server works out which tasks a Board shows, with its filters
applied, and sends each of them with the Board's answer. So a Board shows
all of its tasks once the answer arrives, without loading every task, and
you can move such a task to another column or change its owner at once,
and change anything else in its task window. Until the server answers, as
when the Board opens or after you change a filter, the Board shows its
columns, and the lanes or boards of the project's sub-projects, with
counts at **…** and no card. While you type a text filter that only adds
letters or words to the one the Board shows, the Board keeps the cards
that still match what you typed until the server answers. Your own
changes show at once. Changes by others show once the server answers.
With a text filter, a task you move or give to someone else stays on the
Board until the server has checked it again, as only the server holds all
of its text. If your change may have removed the words the filter found
it by, the counts show **…** meanwhile. While the browser tab or the
desktop window is hidden, the Board stops updating. When you return, it
shows the tasks it had, with its counts at **…**, until it has checked
them again.

Delays on the Board's tasks come from Qivo's server, which reads each
owner's other work. The Board shows no delay status while that read is on its
way. A task you create shows on the Board at once, and its delay comes
from the server like any card's, so its card and its window show the same
verdict.

A Board shows at most 1,000 tasks, subtasks included, across its project
or sub-project with its filters, or across My view
([Limits](./limits.md#tasks-and-organizations)). A selection with more
shows a message in place of the columns: **This selection exceeds the
Board's 1,000-task limit.** For a project, the message offers its
sub-projects to choose from; otherwise, narrow your filters, such as
**Focus**, **Priority**, **Stale** or the text filter. If Qivo could not
read a selection within the Board's limits, as for a long text filter over
a very large project, it says so without a count. For a sub-project it also
offers **Search this sub-project**, which opens Search on it
([Search palette](./finding-your-way-around.md#search-palette)). The filter
row and the layout switcher stay usable beside every message. The phone's
task list also shows parent tasks as rows, so it can list more than 1,000
rows.

When a Board is not available, for example after your access to its
project ended, it says so instead of showing an empty Board.

## Showing a task on the Board

Choose **Open task on Board** on a Team sync row or in the Inbox to open
the task window over its sub-project's Board with the task's card behind
it. Picking an active task in Search while a Board is open shows the
window and card on that Board.

Once the Board has its tasks, it scrolls the card to the middle of the
screen and rings it until a moment after you close the window, following
the task to its new card if a change in the window moved it.

In the [task window](./the-task-window.md), select the project or sub-project
in the breadcrumb to open its Board and close the task. Qivo asks about
unsaved changes first. If the task appears on the Board, the Board scrolls
to its card and briefly rings it.
If you can no longer open the Board, the page says so. In a subtask,
selecting the parent's title opens the parent task.

For a subtask, the Board rings just that subtask's card. For a parent,
it rings the first card that shows the parent's heading and subtasks.
On phones the task list does the same with the task's row. The Board
shows no ring for archived tasks or tasks hidden by a filter or the scope.

## Stale tasks fade

Unfinished tasks untouched for more than 120 days fade until you hover over
them. Under a parent heading, only the stale subtask fades. Use
**Stale** to find these tasks. Done tasks do not count as stale. Only Done
tasks archive automatically ([Archiving](./the-task-window.md#archiving)).
