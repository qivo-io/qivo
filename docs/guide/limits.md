Every limit in Qivo is the same in the app, the REST API and the MCP server. A refused change keeps nothing and says which limit it passed and what to do. The app keeps what you typed or pasted, shows how many characters a field holds as it nears its limit and turns Save off until the text fits.

A character is one UTF-16 code unit, the count a browser's text field uses. Most letters count as one and most emoji as two. Qivo trims spaces and line breaks from both ends of a text before counting and stores the trimmed text. A task description or comment keeps the spaces that start its first line, because Markdown reads them.

A view never shows a number it could not count whole as if it were complete. Where a view cannot read everything a figure needs in one request, such as a count over a very large project, it shows that figure as unavailable or asks you to narrow the view, and the other figures stay.

## Text

| Limit | Value | Past the limit |
| --- | --- | --- |
| Task title | 255 characters | A task title must be at most 255 characters. Shorten it. |
| Task description | 20,000 characters | A task description must be at most 20,000 characters. Formatting counts too. Shorten it. |
| Comment | 20,000 characters | A comment must be at most 20,000 characters. Formatting counts too. Shorten it. |
| Project or sub-project name | 80 characters | A project name must be at most 80 characters. Shorten it. |
| Project description | 500 characters | A project description must be at most 500 characters. Shorten it. |
| Team name | 80 characters | A team name must be at most 80 characters. Shorten it. |
| Milestone name | 80 characters | A milestone name must be at most 80 characters. Shorten it. |
| Organization name | 80 characters | An organization name must be at most 80 characters. Shorten it. |
| Person name | 80 characters | A name must be at most 80 characters. Shorten it. |
| Agent key name | 80 characters | An agent key name must be at most 80 characters. Shorten it. |
| Personal token name | 80 characters | A personal token name must be at most 80 characters. Shorten it. |
| Label name | 40 characters | A label name must be at most 40 characters. Shorten it. |
| Delete reason | 500 characters | A delete reason must be at most 500 characters. Shorten it. |
| Archive reason | 500 characters | An archive reason must be at most 500 characters. Shorten it. |
| Search text | 200 characters | A search must be at most 200 characters. Search for fewer words. |
| Email address | 254 characters | An email address must be at most 254 characters. Use a shorter address. |
| Organization address | 40 characters | An organization address must be at most 40 characters of lowercase letters, digits and single hyphens between them. Choose another address. |

## Files and images

| Limit | Value | Past the limit |
| --- | --- | --- |
| Attachment file name | 255 characters | A file name must be at most 255 characters. Rename the file and attach it again. |
| Attachment media type | 255 characters | a file's media type must be at most 255 characters. Send a media type such as application/pdf. |
| Background image file name | 255 characters | An image file name must be at most 255 characters. Rename the file and upload it again. |
| Attachment size | 20 MiB per file | A file must be at most 20 MiB, this organization's attachment limit. Attach a smaller file. |
| Profile picture size | 2 MiB | A profile picture must be at most 2 MiB. Choose a smaller image. |
| Personal agent picture via REST or MCP | 256 KiB before base64 encoding | a personal agent picture must be at most 256 KiB. Choose a smaller image. |
| Personal agent picture dimensions via REST or MCP | 256 pixels per side | a personal agent picture must be at most 256 pixels per side. Resize the image. |
| Background image size | 8 MiB | A background image must be at most 8 MiB. Choose a smaller image. |
| Text file from attach_text_file | 256 KiB as UTF-8 | text must be at most 256 KiB (262,144 bytes) as UTF-8. Split it into several files. |
| Uploads in progress | 20 uploads in progress per person in an organization | You already have 20 uploads in progress, the most one person can have at once. Try again once one has finished. An upload that is never finished stops counting an hour after it started. |
| Organization export size | 95 MiB as one download | An organization export must be at most 95 MiB as one download. Qivo stops a larger export and deletes its files. |
| Organization export size on the public demo | 2 MiB as one download | An organization export on the public demo must be at most 2 MiB as one download. Qivo stops a larger export and deletes its files. |
| Organization export availability | 4 hours after it is ready | An organization export stays available for 4 hours after it is ready, or until a newer export of the organization is ready. Prepare a new export after that. |

## Tasks and organizations

| Limit | Value | Past the limit |
| --- | --- | --- |
| Active subtasks per task | 100 active subtasks | The parent task already has 100 active subtasks, the most a task can have. Archive or remove one of them first. |
| Subtasks a move to another sub-project carries | 200 subtasks, archived ones included | This task has more than 200 subtasks, archived ones included, and a move to another sub-project carries them all. Restore some archived subtasks and remove them from this task first. |
| Attachments per task | 100 attachments, description images included | This task already has 100 attachments, images in its description included, the most a task can have. Remove one first. |
| Links per task | 100 links | This task already has 100 links, the most a task can have. Remove one of its links first. |
| Labels per task | 20 labels | This task already has 20 labels, the most a task can have. Remove one first. |
| Comments per task | 1,000 comments | This task has reached 1,000 comments, the most a task can have. Ask a project lead to delete comments until it has fewer than 1,000, then post again. |
| Comments one person or agent posts on one task | 60 comments in any 60 seconds | Too many comments on this task, at most 60 in any 60 seconds from one person or agent. Try again in 60 seconds. |
| Comments and changes the task window keeps loaded | 150 comments and changes of the open task | The task window keeps about 150 comments and changes of a task loaded and lets go of those farthest from where you read. The page it loaded last and the rows on screen stay until it next lets rows go, so it can hold more for a while. Show earlier and Show newer load them again. |
| Followers per task for following and adding followers | 100 followers | This task has 100 followers or more. Following it, and adding a follower, work only while it has fewer than 100. |
| People mentioned in one text | 100 people | A text can mention at most 100 people. Remove some mentions and save again. |
| Active personal agents per person in an organization | 3 agents | You already have 3 personal agents in this organization. Retire one before adding another. |
| Active keys per personal agent | 50 keys | This personal agent already has 50 active keys. Revoke a key before creating another. |
| Invitation emails per organization | 50 emails per hour | This organization sent 50 invitation emails in the last hour, the most it can send. Send this one again once the hour has passed. |
| Milestones per project week | 1 milestone in each calendar week, for a project and its sub-projects together | This project already has a milestone in that week, and a project can have at most 1 milestone a week. Pick another week, or move that milestone first. |
| Tasks one access removal reassigns | 120 tasks | A removal can reassign at most 120 tasks at once, fewer when the change is too large for one request. Keep the people as Viewers or reassign some of the tasks first. |
| Team members with open tasks checked for one access removal | 700 people | More than 700 active team members are assigned to or reviewing open tasks in the projects being checked. Members who keep access count too. To keep people as Viewers or reassign tasks during removal, first finish or reassign work so at most 700 members have open tasks. Ask a project lead with access for help if needed. |
| Memberships, project shares and access entries one team deletion removes | 3,000 memberships, project shares and access entries | Deleting a team can remove at most 3,000 of its memberships, project shares and access entries at once, and each project share has one or two access entries. Remove some of its members or project shares first. |
| Sub-projects one project deletion takes | 200 sub-projects, archived ones included | A project with more than 200 sub-projects, archived ones included, cannot be deleted at once. Delete some of its sub-projects first, then delete the project. |
| Sub-projects and access entries one project archive, restore, rename or key change updates | 2,000 sub-projects and access entries | Archiving, restoring or renaming a project, or changing its key, can update at most 2,000 sub-projects and access entries at once. Each sub-project counts, and each person or team with access counts once for the project and once for each sub-project they have their own access to. Archive all of its sub-projects on their own first, or remove some access. |
| Projects a removed person may lead | 1,000 projects | This person leads more than 1,000 projects and cannot be removed at once. Give some of those projects another lead first, or make the person Inactive to end their access now. |
| Task groups one Inbox page shows | 50 task groups | The Inbox shows up to 50 tasks a page, newest or oldest first. Previous and Next move between pages. Filters and search apply across pages. On desktop, Snoozed has its own pages and ignores these settings. |
| Tasks one Board shows | 1,000 tasks, subtasks included, across the project or sub-project with its filters, or My view | This selection exceeds the Board's 1,000-task limit. |
| Projects whose milestones one view reads | 200 top-level projects | The app reads the milestones of at most 200 projects at once. Choose fewer projects. |
| Tasks one Team sync meeting holds | 1,000 tasks, excluding work currently delegated to active personal agents. Each open task without subtasks, Backlog task in Needs an owner and task in Done since counts once. | This selection exceeds Team sync's 1,000-task limit. |
| Tasks one Roadmap shows | 1,000 tasks, each task with subtasks and each subtask counted, across the project or sub-project with its filters and window, or My view | This selection exceeds the Roadmap's 1,000-task limit. |
| Active billable users with online billing | 1,000 users | Online billing supports up to 1,000 active billable users. Email support@qivo.io to arrange billing for a larger organization. |

## Numbers and settings

| Limit | Value | Past the limit |
| --- | --- | --- |
| Weeks the Roadmap shows | 260 weeks (5 years) | The Roadmap shows at most 260 weeks (5 years). Move the start or the end closer. |
| Plannable hours per week | 1 to 168 hours | Plannable hours per week must be a whole number of hours from 1 to 168. |
| Remaining hours of a task | 0 to 99,999.9 hours | Remaining hours must be a number from 0 to 99,999.9. Enter a number in that range. |
| Review hours of a project | 0 to 999 hours | Review hours must be a number from 0 to 999. Enter a number in that range. |
| Organization attachment size setting | 1 to 20 MiB | The attachment size limit must be a whole number of MiB from 1 to 20. |
| Read message retention | 1 to 3,650 days | Message retention must be a whole number of days from 1 to 3,650. |
| Snooze | 366 days ahead | A snooze can be at most 366 days ahead. Pick an earlier time. |

## REST and MCP requests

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
