When you [connect an assistant through MCP](#mcp-server-for-ai-assistants),
you choose whose name appears on its work. The private demo is browser-only.

- Keep **Me** to use your name and Inbox.
- Choose or create a [personal agent](#personal-agents) to give your
  assistant its own name and Inbox with your project access.
- For an agent with **its own project access and workload**, ask an admin
  to add an [organization agent](./administration-guard-rails-and-the-demo.md#agent-users).

When an admin [requires a work account](./organization-and-team-settings.md#sign-in)
for you or your email domain, or switches your required provider, your
personal access tokens, personal agent keys and assistant connections
stop working in that organization. Organization agent keys keep working.

When an admin removes a domain rule, you can keep your current credentials
unless your individual requirement calls for a different provider or company
account. If you're the admin removing the rule and Qivo warns that it will
keep your current work account, you also need new credentials. Allowing
**Any method** keeps current credentials working. Neither change restores
old credentials.

To restore access, sign in with the required account, replace the tokens
and keys you use, and reconnect assistants that use OAuth. Register any
[task event subscriptions](#automatic-task-events) again with the new
credentials.

## Personal agents

A personal agent has its own name and Inbox. You can connect several apps
as the same agent. For example, if you choose the same agent in your editor
and your chat app, both can read its Inbox. Comments from either app show
the agent's name and yours.

To [connect with OAuth](#mcp-server-for-ai-assistants), sign in as yourself.
Under **Connect as**, pick one of your agents or choose **Create personal agent**
and enter an **Agent name**. Give each of your agents a different name.
Qivo creates the agent only when you choose **Create and connect**.
You don't need a key.

Each active **Standard user** or **Org admin** can have up to three active
personal agents in their organization. If you have three, choose an existing
agent or retire one to make room. While the organization is read-only,
you can choose an existing agent but can't create one.

Personal agents use no extra seats. Their calls
and files count toward the organization's shared [usage allowances](./administration-guard-rails-and-the-demo.md#billing).
You and your personal agents share one limit of 300 REST and MCP requests
per minute.

An agent can read all the projects you can read in that organization,
including through teams, even before you give it a task. If you leave
**Allow changes** on or use an agent key, it can edit tasks wherever you
can. It loses access when you do. It cannot create or lead projects,
change sharing or use your admin rights. Its connections and keys stop
working if you become a Viewer or lose the ability to sign in.

Only you can delegate to your personal agents. Open a task and choose one
under your name in **Assignee** or **Reviewer**. Choose yourself to take
the work back. The team still sees you in that role and the hours still
count toward your workload. Task
history shows who you delegated to. Anyone who can read the task sees
both the agent's name and yours on its comments and changes.

Two kinds of updates from your personal agents are off by default. In
[My settings → Preferences → Notifications](./working-together.md#your-inbox),
you can turn on **Inbox**, **Email** or both for each one.

- **Tasks assigned to you by your agents**
- **Comments from your agents on tasks you follow**

Your usual settings still apply when a personal agent mentions you,
asks for your review or hands a task back to you after review.

To ask for a review without changing the reviewer, type **@** in a comment
and select your agent. The mention goes to the agent's
[Inbox](./working-together.md#your-inbox).
Qivo does not run your assistant when you connect it, mention it or assign
it work. Your assistant must check its Inbox through MCP or REST, or
listen for [task events](#automatic-task-events).

### Manage a personal agent

Open **Settings → Account → MCP access → Personal agents**.
To create an agent here, choose **Add agent**, enter an **Agent name**
and choose **Add agent**. Qivo picks one of 11 robots at random for each new
personal agent.

- Select the agent's **name** to see its **Connected apps** and
  **Manual keys**. To stop one connection, choose **Delete** beside it.
  Here you can also **Rename** or **Retire** the agent.
- Select its **picture** to open **Agent picture**. Pick one of 25 robots
  or use **Upload image** to choose a PNG, JPEG, WebP or GIF. **Use default**
  restores the agent's default picture. If the original robot is no longer
  available, Qivo shows its replacement. Check the preview, especially for
  an animated image. **Save** uses the still picture shown in the preview.
  Qivo removes details such as the camera's location from the image file.

You can also ask a personal agent with write access to change its own
picture. It can pick a robot, upload a still image or restore its default
with `set_my_picture` over MCP or `PUT /v1/me/picture` over REST. The change
applies to the agent across all its connections. It keeps its history and
access. Neither you nor the agent can change the picture while the
organization is read-only.

**Retire** permanently stops all the agent's keys, app connections,
renewals and event deliveries. Reusing the name does not restore access.
Its work stays in the task history and you keep responsibility for its tasks.

### Add a key for REST or manual MCP setup

An app you connected in the browser needs no key. **New key** adds another
way to connect as the same agent. It doesn't replace any connection or key.
Apps that use a key share the agent's name and Inbox with apps you
connected in the browser.

1. In **Personal agents**, select the agent's name.
2. Under **Manual keys**, choose **New key**, enter a **Key name** and
   choose **Create key**. Choose **Copy key** before **Done**. Qivo shows
   it once.
3. Configure your client with that agent key (`qva_`) for
   [REST or MCP](https://qivo.io/auth.md#connect-and-verify). Check the name
   with `GET /v1/me` or `get_me`.

Each personal agent can have up to 50 active keys. OAuth connections and
keys marked **Sign-in requirements changed** don't count toward that limit.
Creating a new key clears those unusable keys from the list.

To replace a working key, create another, switch your
client to it, then choose **Revoke** beside the old key. Check the name
and fingerprint, then choose **Cancel** to keep the key or **Revoke** to
confirm. Any task event subscriptions linked to that key end with it.
Other keys and apps you connected in the browser keep working.

## What you can do with REST and MCP

MCP offers `list_tasks`, `get_task`, `list_task_related`, `create_task`,
`update_task`, `delete_task`, `set_task_link`, `list_labels`, `set_label`,
`start_attachment_upload`, `confirm_attachment_upload`, `attach_text_file`,
`delete_attachment`, `list_task_activity` and `get_workload`. REST uses
`/v1/tasks`, `/v1/tasks/{ref}`, `/v1/tasks/{ref}/subtasks`,
`/v1/tasks/{ref}/links`, `/v1/tasks/{ref}/followers`,
`/v1/tasks/{ref}/attachments`, `/v1/tasks/{ref}/activity`, `/v1/labels` and
`/v1/workload`. A task read answers the first 50 of the task's subtasks,
links, followers and files, and those routes and `list_task_related` page
the rest. Both work with the same tasks and permanent `QN-<number>`
IDs, and both can create subtasks, move tasks between sub-projects, link
tasks, add or remove labels, upload, list and delete attachments, read a
task's history and read planned hours per person by the same rules as the
app. Planned hours come a page of people at a time, and say when a person's
open work is too large to read in one request. Both also read a group's
progress, a project's completion, a task's delay verdict and when it was
last commented on, as the app shows them. For a moment after any project
is archived or restored, a project's completion can say that it is still
counting. Images inside descriptions stay in the app.

Uploading a task attachment takes three steps on either interface. The first answers a
one-time upload link, the client sends the file there, and the last attaches
it to the task. The file goes straight to storage, never through the
assistant's conversation. This needs a client that can send an HTTP
request, such as a coding agent with a shell. Chat assistants that cannot
make HTTP requests can still attach text they write with `attach_text_file`,
such as meeting notes or a CSV table of up to 256 KiB.

Both can also read, add, edit and delete comments, follow tasks and work
through the inbox ([Your inbox](./working-together.md#your-inbox)). MCP uses
`list_comments`, `add_comment`, `update_comment`, `delete_comment`,
`set_following`, `list_inbox` and `update_inbox`. REST uses
`/v1/tasks/{ref}/comments`, `/v1/comments/{id}`, `/v1/tasks/{ref}/following`
and `/v1/inbox`. Both read the inbox a page at a time and give the next
page's cursor until the end. A personal agent or an organization agent
with the Standard user role reads and clears its own inbox this way.
A Viewer agent gets no new inbox messages and cannot follow tasks or
clear its inbox, but it can still read messages it received before. An
Inactive agent can neither read nor clear its inbox.

For projects, MCP offers `list_projects`, `get_project`,
`list_project_related`, `create_project`, `update_project`,
`set_project_access`, `set_milestone` and `delete_milestone`, and REST uses
`/v1/projects`, `/v1/projects/{ref}/access` and
`/v1/projects/{ref}/milestones`. A project's read holds the first 50 of its
milestones and grants, and both page the rest. Both list projects a page at a time,
each top-level project followed by its sub-projects, find them by a word of
their name or by their key, create projects and sub-projects,
change their settings, archive and restore them, add and change milestones
and change sharing one user or team at a time, by the same rules as the app
([Creating projects and sub-projects](./who-sees-what-the-access-model.md#creating-projects-and-sub-projects)).
An organization agent with the **Standard user** role creates top-level projects like a standard user
when [Who can create projects](./organization-and-team-settings.md#who-can-create-projects)
allows it. Viewer agents and personal agents cannot create projects. Only a person can change
sharing or hand over a lead; an agent cannot, even for a project it leads. Removing someone's access takes a choice for the
open tasks they would lose sight of, like the app's removal window.

For teams, MCP offers `list_teams`, `list_team_members`, `set_team` and
`set_team_member`, and REST uses `/v1/teams` and `/v1/teams/{id}/members`.
Both list teams with their member counts, and a team's members and leaders
a page at a time, create and rename teams, and add or remove members and
leaders by the same rules as the app
([Planning hours and teams](./organization-and-team-settings.md#planning-hours-and-teams)).
Only a person changes a team's members. Removing a member takes the same
choice for their open tasks.

To learn who a credential acts as and find people, MCP offers `get_me`,
`list_users` and `list_project_users`, and `update_user` sets a person's
plannable weekly hours. REST reads with `/v1/me`, `/v1/users` and
`/v1/projects/{ref}/users`, and `PATCH /v1/users/{id}` sets the hours. Both
list the organization's people, labels and teams, and a project's people,
a page at a time in name order, and find people, labels and teams by a name
search, every word of it in any order.

Both APIs support `reviewer_id` with the same eligibility rules as
`assignee_id`. Moving a task into `review` sets its remaining hours to the
project's review time unless the request supplies hours, which count as a new
measurement only if they change the value ([Review time](./will-it-be-ready-in-time-the-delay-status.md#review-time)). Assignee filters
still match the assigned person while a reviewer owns the work. The task
list's assignee and owner filters, a task's assignee and reviewer and the
workload's person also take `me`, the user the credential acts as.

Use `get_me` or `GET /v1/me` for the IDs of your `personal_agents`.
Only you can select one as assignee or reviewer. You and your agents
see that agent in the role through REST and MCP. Other callers see you.
For example, the agent can find work you delegated to it with
`owner_id: "me"` in `list_tasks` or `GET /v1/tasks?owner=me`.
Use your own ID for the workload, which still includes that work.

## Guides for agents

Give your assistant one of these public guides:

- [llms.txt](https://qivo.io/llms.txt) lists the available documentation.
- [skill.md](https://qivo.io/skill.md) covers finding, changing and verifying
  tasks through MCP, REST or the browser.
- [auth.md](https://qivo.io/auth.md) covers OAuth, personal tokens and agent
  keys, including setup and revocation.

The website footer's **For agents** link opens the operating guide. Reading a
guide does not sign the assistant in or grant access.

## REST API. For scripts and automation

REST requests use an agent's `qva_` key, or a person's `qvt_` personal access
token from **MCP access** to act as that person. Viewer access permits
reading; User and Lead access permit changes, subject to the user's
organization role. Access can come from an individual or team grant. A Viewer
agent's key can only read, so every change returns `403` with
`this agent is a Viewer and can only read`. A personal token can make
changes only if it was created with **Allow changes** and has not expired. A
token without change access gets `this credential can only read` for every
change, and an expired token is refused like a revoked one. Both kinds of
read-only credential can still create, list and remove their own task event
subscriptions.

`GET /v1/me` says who the credential acts as, the organization's calendar
settings and whether the credential can make changes. The API lists projects,
users and teams, manages projects, their sharing and milestones and teams,
and supports task search, creation, updates, moves, subtasks, links, labels,
attachments, task history, workload, deletion, archive/restore, comments,
following and the inbox. With an organization admin's or team leader's token
it also sets a person's plannable weekly hours. It checks field values,
including the [limits](./limits.md) and paired planning dates. An
unreadable task returns 404, as does a nonexistent one. Changes name the agent
or person in the activity feed with **via the REST API** attribution, plus the
key name for an agent key; comments use them as their author. A change can
carry `expected`, the values the script last read, and then answers `409`
and saves nothing when someone changed one of those fields since
([When someone else changed it first](./working-together.md#when-someone-else-changed-it-first)).

Project listings show active projects by default. Request `?archived=true`
for archived projects. Task listings omit their tasks unless you name the project;
archived tasks also need an explicit request, one project at a time. Restore a
project before creating tasks in it.

Deleting a task through REST or MCP moves it to
[Deleted items](./how-work-is-organized.md#deleted-items), as deleting it in
the app does, and Deleted items names the credential that deleted it. Agents
cannot restore deleted work. A person restores it in the app.

## Automatic task events

Integrations can receive task creation, field changes, deletion, restoration
from Deleted items and new-comment events through signed webhooks. Register
through REST or an MCP client that supports the draft MCP Events extension. A
regular MCP tool connection does not receive events automatically.

Subscribe to one task, one exact sub-project or readable projects across the
organization. Parent-project filters are refused. Qivo
checks access when the task changes and again before delivery. Revoking an
owning key or OAuth connection, deactivating its account or removing access
stops further attempts; a request already in flight may still arrive. OAuth
subscriptions belong to the connection, so rotating or expiring its access
token does not cancel them.

REST subscriptions have no expiry by default. MCP subscriptions default to
seven days and can request no expiry. Renew finite subscriptions before expiry
to preserve pending retries. Recreating an expired or deleted subscription
does not restore old events.

An event gets at most eight delivery attempts. After seven days of failures
without an acknowledgment, another failure disables the subscription. An
acknowledgment clears that streak. Renewing an active subscription preserves
its health history and streak. `410 Gone` rejects only that event without
changing subscription health. Qivo does not probe idle receivers.

Use the owning credential to inspect subscriptions through REST, fix a disabled
receiver and register again. Organization administrators can inspect and remove
subscriptions across owners through the organization webhook routes. Receivers
must handle duplicates, out-of-order delivery and events from their own writes.
Qivo does not replay lost events.

There is no webhook settings page. Follow the
[event workflow](https://qivo.io/skill.md#receive-task-events) and
[receiver setup](https://qivo.io/auth.md#configure-a-task-event-receiver).
Automatic agent work depends on the receiving app's support.

## MCP server. For AI assistants

Use **OAuth** if your assistant supports it. You approve access in the
browser without copying a key or token.

1. Add `https://api.qivo.io/mcp` as a remote MCP server in the assistant.
2. Start the connection and sign in to Qivo as yourself. If Qivo asks for
   a [work account](./working-together.md#required-sign-ins), sign in with
   it and restart the connection from the assistant. Check the app, your
   account and the organization.
3. Under **Connect as**, keep **Me** (the default) to work under your name,
   choose one of your [personal agents](#personal-agents), or choose
   **Create personal agent** and enter an **Agent name**. If two agent
   names look the same, check the short ID beside each name against
   **Personal agents** in Settings.
4. Check whose name will appear in task history and which Inbox will receive
   messages. Review **Permissions**. If the assistant asks to make changes,
   you can turn off **Allow changes** for read-only access with either identity.
5. Choose **Connect** for yourself or an existing agent. For a new agent,
   choose **Create and connect**. **Cancel** declines the request without
   creating an agent.

Qivo then returns you to the assistant. If **Returns to** shows a web
address, the browser goes there. If it says **Returns to an app on this
device**, the browser opens that app and the page says you can close the
tab. If the app did not open, start the connection again from the app.

If you need to sign in, you have up to 10 minutes. Once signed in,
you have up to 10 minutes to approve the connection. Reloading the
approval page doesn't give you more time. If the request expires,
Qivo says **This connection request is invalid or expired. Reconnect
from your app.** Start a new connection in the assistant.

An email verification link lasts one hour. If the connection request
expires first, you can still use the link to verify your address and
sign in before starting a new connection.

If Microsoft sign-in asks for admin approval, send your Microsoft
administrator the [Microsoft sign-in and administrator approval guide](./microsoft-sign-in-and-administrator-approval.md).
After approval, restart the assistant's connection flow. Microsoft approval
and the assistant's Qivo access approval are separate steps.

The default request includes reading and changes. Connections renew
automatically, even if you leave them unused. Approve only a connection
you started in the intended assistant. The client supplies its displayed
app name, and Qivo shows at most its first 80 characters.

Once the assistant finishes connecting, open **Settings → Account
→ MCP access**. Each connection appears in one place.

- If you chose a personal agent, select its name under **Personal agents**
  to see its **Connected apps**.
- If you chose **Me** or your agent isn't listed, look in **Connected apps**
  below **Personal agents**. This includes connections for retired agents
  and agents in other organizations. If the agent list can't load, look
  here for all your connections.

Connections for an organization that requires a different sign-in appear
only after you sign in with the required account.

Each list shows the newest connections first, 25 at a time. When a list
has more than 25 connections, use **Load more** or search that list by
app, organization, account or personal agent name. **Delete** asks for
confirmation, stops further access and renewal, and removes just that
connection. Any task event subscriptions linked to that connection also end.
The agent, its other connections and its keys stay intact.

Each connection shows who the app acts as, for example **Connected as
Nora Berg (you)** or **Connected as Atlas (personal agent)**. The connection
keeps that identity when it renews. To switch, connect again. Creating an
agent doesn't change your existing connections or personal tokens.

If you renamed the agent while the approval page was open, reload
the page and check the new name before connecting. Renaming an agent
after approval keeps the connection with that agent.

If you see **Personal agent retired**, **Personal agent unavailable** or
**account inactive**, the app has lost access through that connection.
An active Viewer sees **Personal agent unavailable** because Viewers
can't use personal agents.

If you lose your membership or the organization is being deleted,
the old approval link stops working. Start a new connection from the app
and check which organization Qivo offers.

If the assistant never finishes connecting, the connection does not appear
and gives no access. A daily cleanup deletes the unfinished request.

OAuth clients need authorization code with PKCE and dynamic client
registration. Client ID Metadata Documents and device-code flows are not
supported.

For manual setup as yourself, use **Personal access tokens** on the same
page. Your client must accept a custom Authorization header. **New token**
asks for a name, whether to **Allow changes** (on by default) and when the
token expires. Choose **Never** or select **On** and enter the last day the
token should work. To change access or expiry later, create another token.

Copy the token before you close **Token created**. Qivo shows it only once.
Under **Setup instructions**, choose your client and copy the command or
configuration.

- **Claude Code** is selected by default. Its command includes your token.
- **Codex** reads your token from the `QIVO_TOKEN` environment variable.
  Make sure that variable holds your token each time you start Codex.
- **Other MCP clients (JSON)** gives you a configuration that includes your
  token. Check that your client accepts `type: "http"`, `url` and `headers`
  under `mcpServers`. If it uses a different format, follow its instructions
  for the server address and Authorization header.

The list shows each token's access, expiry and last use, newest first, 25 at
a time, and **Load more** shows more. Once you have more than 25 tokens, a
search finds a token by its name or by the start of the token the list
shows. After 2,000 tokens the list asks you to search. Qivo reads each
list when you open it and again after you change it. Renaming or retiring
a personal agent here also updates its connections in **Connected apps**.
A token's or connection's last use shows as of the list's last read.
An expired token is refused like a revoked one and stays in the list
until you delete it.

When you no longer need a token, choose **Revoke** beside it. Check its
name and prefix in the confirmation window. Choose **Cancel** to keep it
or **Revoke** to confirm. Tools using that token lose access immediately.
Any task event subscriptions linked to that token also end.

Every personal token also works with the REST API. Tokens created before
Qivo recorded access never expire and can
only read, so the list shows them as **Read only**. If such a client needs to
make changes, create a new token with **Allow changes**. A personal token
always acts as you. For manual setup as an agent, use that agent's key.

MCP tools say who the connection acts as and whether it can make changes;
list teams, projects, users, project users and tasks; read and change tasks
and projects, their sharing and milestones; manage teams and their members;
read, add, edit and delete comments; follow tasks; read and clear your inbox;
upload, attach text and delete attachments; read a task's history and the
planned hours per person; and set plannable weekly hours. A personal
agent can also [change its own picture](#manage-a-personal-agent). Each tool tells
the assistant whether it only reads, only adds or can change or remove what
is stored, so an assistant that asks before each change can let reads run
without asking. The tools that update a task, comment, project, access
level, milestone, label, team or plannable hours, and the ones that delete
a comment or a milestone, take
`expected`, the values the assistant last read, and save nothing when
someone changed one of those fields since
([When someone else changed it first](./working-together.md#when-someone-else-changed-it-first)). Request
`archived: true` to list archived projects. Name an archived project to list
its tasks, and restore it before creating new ones.

An OAuth connection uses the chosen person's or agent's current permissions,
limited to the access you approved. A connection without **Allow changes** can
still read and manage its own task event subscriptions, but every change is
refused. It belongs to **one organization**. Settings uses your
home account, or your first guest account if you have no home organization.
OAuth displays that organization during approval and keeps it even if your
home account changes. A home-organization connection cannot reach projects
shared with you by another organization. Use the browser for that work, or ask
the other organization's admin for an agent with access.

Task changes show **via MCP**. With **Me** or a personal token, changes
and comments use your name. With a personal agent or an organization agent,
they name the agent. Tokens and keys can be revoked individually. OAuth
access tokens expire after an hour, and the connection renews them
automatically. Deactivating the account stops all its credentials.

Organization admins can see every member's personal tokens, connected apps
and personal agent keys with their calls, and revoke any of them on
[API access](./administration-guard-rails-and-the-demo.md#api-access). A token
an admin revoked reads **revoked by an admin** in your list, and such a
connection reads **Revoked by an admin**. Create a new token or connect the
app again if you still need it. A connection to an app that no longer exists
in Qivo reads **App no longer available** and can never act again.
