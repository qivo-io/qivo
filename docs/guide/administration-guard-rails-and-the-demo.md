Organization admins manage users, project access and billing in Settings.
Qivo Admin is a separate area for Qivo IT administrators.

## Four ways to be a user

Open **Settings → Organization → Users** to manage account status:

- **Org admin** manages every project's settings, sharing and sub-projects
  and can always create projects. Like anyone else, an org admin sees and
  works on only the projects they lead, hold a grant on or reach through a
  team share.
- **Standard user** can access projects shared with them, directly or through
  a team. They can create projects when the organization allows it
  ([Who can create projects](./organization-and-team-settings.md#who-can-create-projects)).
- **Viewer** can read shared projects, and a Viewer person can follow tasks.
  Viewers cannot change project work, comment, lead a project or team, or
  receive new assignments.
  Hand over leadership before changing someone to Viewer. Existing assignments
  and access grants remain, and active viewers count toward billing.
- **Inactive** has no access and does not count toward the next renewal.
  Existing assignments, reviewer roles, comments and history remain. New work
  cannot be assigned until the account is reactivated. Removing an account
  instead clears its assignee and reviewer roles. A pending invitation that
  is **Inactive** waits: signing in with its address does not take it up
  until an admin reactivates it.

Removing a user takes effect at once. The account loses all access, its
API keys and MCP tokens stop working, and it leaves the Users list, its teams,
project sharing, project leads and open tasks. If it holds hundreds of open
tasks, team memberships, project shares or keys, some are cleared shortly
after. Qivo then clears it from archived tasks, comments and notifications in
the background, usually within a few minutes. Until then, an archived task,
or one restored from the archive in that time, can still show the removed
user as an unknown person. A user who leads more than 1,000 projects cannot
be removed: give some of those projects another lead first, or make the user
**Inactive** to end their access at once.

While **Who can create new projects?** is set to **Selected users**, the list
has a **Can create projects** column. It holds a checkbox for each active
standard user, including pending invitations and organization agents with
the **Standard user** role.
The value stays when the organization picks another choice, but it counts
only under **Selected users**. Changing someone's role to **Org admin** or
**Viewer** clears it; making them **Inactive** keeps it. Active org admins
show a ticked checkbox that cannot be changed, because they can always create
projects. Viewers, including **Viewer** agents, have none.

You cannot remove or deactivate yourself, demote or deactivate the last admin,
or delete the last team. An organization needs at least one team, so create
another team before you delete the last one. Adding or reactivating a user requires no prepaid
seat. An active guest counts toward billing only without an active home membership ([Guest billing](./who-sees-what-the-access-model.md#people-outside-your-organization)).

**Organization → Users** lists 25 users at a time in name order, people and
organization agents first, then guests with their projects and roles, with **Previous**
and **Next**. The search finds anyone by the words of their name, ignoring
case and accents, or by their email address as it is stored, also people on
other pages. A person you add shows at the top until their page is open. A
name, address or hours you are typing or saving stays on screen when you
search or change page, and so does an agent whose keys are open. A guest row names up to ten projects and
says when there are more. The last admin's role and **Remove** stay locked
while the organization has one active admin, counted across the whole
organization, not just the page on screen.

## Agent users

An **organization agent** has its own seat, project access and workload.
For an assistant that uses your project access and leaves the workload
with you, choose or create a [personal agent](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents)
when you approve the MCP connection in your browser. Personal agents do
not appear in **Users**.

An organization agent uses an **API key**. It needs no email address or password.
To add an organization agent, open **Settings** as an organization admin.
In **Organization → Users**, choose **Agent** and enter a name. To add the
agent to teams, open **Select teams** and check the teams it should join.
Press **Add agent** and copy the key.
Qivo shows it once and stores only its hash and a display fingerprint, such as
`qva_d9e...58b76`. To rotate a key, create another from the agent's row, update
your client, then choose **Revoke** beside the old key. Check the key name
and fingerprint before you confirm. Revoking the key also ends its task
event subscriptions. Other keys keep working. Agent and key names, like
personal token names, allow up to 80 characters.

Qivo picks one of 11 robots at random for each new organization agent.
As an organization admin, select the agent's picture in **Organization → Users**
to open **Agent picture**. Choose from 25 robots or use **Upload image**.
**Use default** restores the agent's default picture. If the original robot
is no longer available, Qivo shows its replacement. Check the preview and
choose **Save**.

An agent's row shows its newest active key's fingerprint, read when the page
opens, and its keys load when you open them. Both are read again when you
return to the tab. If another admin has already revoked the key, the
confirmation closes when the list refreshes. If two admins confirm at the
same time, Qivo records only the first revocation.

While a read is on its way, the row says **Checking
keys…** rather than an earlier answer. If Qivo cannot check them, the row
says so rather than claiming the agent has no key. A key panel lists the
newest 50 keys, and **Organization → API access** lists every key.

Organization agents use the same project roles as people. They cannot be organization
admins or lead a team. Set the organization role to **Viewer** for read-only
automation. A Viewer agent's keys can only read. REST and MCP refuse every
change with `this agent is a Viewer and can only read`, whatever project roles
the agent holds. It can still create, list and remove its own task event
subscriptions. Viewer and Inactive agents receive no inbox messages and
cannot follow tasks, because they could never clear their inbox. Changes and
comments name the agent. Active organization agents count toward billing. Setting one to
**Inactive** disables all its keys.

An organization agent with the **Standard user** role can create top-level projects whenever
[Who can create projects](./organization-and-team-settings.md#who-can-create-projects)
lets standard users create them. It leads every project it creates and
cannot hand one over or change who has access. An agent that leads projects
cannot be made a **Viewer** until an organization admin hands those projects
to someone else, so **Inactive** is the way to stop it at once.

Organization agents have **no weekly limit**. The Team strip shows their planned hours
without utilization percentages or overload warnings. Qivo does not model
agent rate limits, budgets or queues. One agent key works with both REST and
MCP ([Automation and AI](./automation-ai-the-rest-api-and-the-mcp-server.md)).

The Northstar Labs demo includes eight fictional people and an organization
agent named **Code Reviewer**. Its default picture is **Pearl**, the white robot.
The Luma Sensor, Luma Cloud and Pilot & Launch projects contain planned work,
reviews, comments and archived tasks. Nora is the organization admin. Her
teams' shares give her **User** on every project, so she works on all of
them but leads none, and like any admin she manages every project from
Settings. Ingrid Holm is a **Viewer**. Her team gives her every project to
read, and she holds no work. The private demo signs you in as Nora and does not support external agent keys ([Private demo](./qivo-in-one-minute.md#private-demo)).

## API access

**Settings → Organization → API access** lists every credential in the
organization in one table: each member's personal tokens and connected apps
and every agent key. A personal agent's keys, connected apps and calls
appear under its owner. As in the member's **MCP access** settings, an app
appears only once it finishes connecting. Each row shows
the person, kind, whether it can make changes or only read, the expiry of a
token that has one, its last use and its calls in the selected period.
Credentials with calls come first, most
calls first, then the ones without calls by name. The table shows 25
credentials at a time. **Next** and **Previous** move through the whole
list, and the line above the table names the rows on screen, such as
26–50. The summary above it shows the whole organization's calls in the
period against the plan's included calls, whichever page you are on.
Choose an earlier period to see its calls. An earlier paid period shows the
allowance of the seats it was billed for, and other earlier periods show
only their calls. Under **All**, credentials and calls of people who left the
organization stay listed as **Removed user**, and deleted credentials as
**deleted**. So does a connection to an app that no longer exists in Qivo,
which can never act again.

From the Settings menu, the page opens on **Active** and **Everyone**. Choose
**All** to include revoked, expired and deleted credentials and those of
inactive accounts. If the owner becomes inactive, the personal agent’s
keys and connections show **account inactive**. If the owner is active
but becomes a Viewer, they show **Personal agent unavailable**.
A connection marked **Personal agent retired** or
**Personal agent unavailable** appears under its owner in **All** only.
You can still revoke it. Calls by these credentials count toward the period total.
When you choose an earlier period, **Active** uses each credential's
current status. Call counts refer to the selected period.

You can filter by kind and person and search by name, prefix or person.
Qivo applies the filters and search to the whole list. Every filter change
returns you to the first page. The person filter is a list you can search, with your own account
right after **Everyone**. A person you choose stays chosen, even in a period where they have
no credentials, and the page then says so. When one page has to look
through many credentials that do not match, it shows what it found and says
that Qivo checked part of the list; **Next** continues with the rest. After
an update, the page can say that API access is not ready yet while Qivo
prepares the organization's credentials and usage.
**Refresh** reads current figures for the page on screen. Calls made while
you browse can move a credential to another page, so a credential can be
missed or shown twice; going back to the first page with **Previous**, or
changing a filter, shows the current order.

**View credentials** beside an account on [Billing](#billing)
opens API access on that account and Billing's usage period, with every
kind and state and no search. If that period is no longer available, the
page says so and **Show the current period** changes it.

**Revoke** asks for confirmation and permanently ends the credential and
its task event subscriptions. If the account is **Inactive**, the credential
is already unusable and will stay that way when access returns. The owner
sees a token or connected app revoked this way as revoked by an admin.
With an active account, they can create a new token or connect the app again.
Admins create replacement keys for organization agents in
**Users**. Only a personal agent's owner can create a replacement key.
In **Settings → Account → MCP access → Personal agents**, select the agent's name and choose
**New key** under **Manual keys**. A revocation is kept in
the organization's change history, which organization admins read in the
[organization export](./organization-and-team-settings.md#export-data). The demo does not offer API
access.

## Managing projects and accounts

**Settings → Projects → All projects** lists 25 projects a page in name
order, with **Previous** and **Next**, and a search that finds projects and
sub-projects, each sub-project with the project it is in. Organization
admins see every project of the organization here, also one they take no
part in, which they manage from here; everyone else sees the projects they
can see. With seats in several organizations, you choose the
organization at the top, your own first. Open a project to see its
sub-projects, which load 25 at a time as you scroll, or use its **…** menu
to open settings or to create a sub-project, which leads and organization
admins can. Org admins, and standard users the organization allows
([Who can create projects](./organization-and-team-settings.md#who-can-create-projects)),
can choose **New project** and set its name, lead and optional team/user
shares ([Creating projects and sub-projects](./who-sees-what-the-access-model.md#creating-projects-and-sub-projects)).

A project's settings page opens by the project's number, such as
`qivo.io/app/acme/settings/project/7`, and an address opened that way keeps
the number through a reload, Back and Forward. It opens for anyone who sees
the project or manages it, so an organization admin's bookmark of a project
they only manage opens its page. A number you cannot open shows **Preferences**.

Project settings includes the name, description, lead, access, delay tracking
and review time. The **Lead** field lists the people who may lead the
project 25 at a time, with a search over the organization's people and
**Load more**. Names allow up to 80 characters and descriptions up to 500
([Limits](./limits.md)). A description saves when you click outside; clearing the field removes
the description. Renaming a project or changing its key updates the access
entry of every person and team who reaches it in one change, at most 2,000
([Limits](./limits.md)). Lead access is required to change **Review time**. An empty
sub-project value follows its parent project ([Review time](./will-it-be-ready-in-time-the-delay-status.md#review-time)).
Its last section, **Archive or delete**, archives the project or moves it to
Deleted items ([Deleting a project](./how-work-is-organized.md#deleting-a-project)).
Every role has **Settings → Projects → Deleted items**. It lists what you
deleted, a lead also sees what was deleted in projects they lead, and
organization admins see everything deleted in the organization
([Deleted items](./how-work-is-organized.md#deleted-items)).

Choose **Create an account** on the pricing or sign-in page to sign up.
The sign-in page links to the [Terms of service](/terms/) and the
[Privacy notice](/privacy/), and the terms apply to everyone who uses Qivo.

Use the **Language** dropdown on the first signup screen or the sign-in
page. The public app currently offers only English. Qivo starts with the
last language you chose in this browser. If you haven't chosen one, Qivo
uses the website link's suggestion or defaults to English. Your browser's
language setting has no effect.

To keep the language shown at signup, verify your email in the same
browser within an hour. Otherwise, choose your language again in
**My settings → Preferences**. When you sign in, Qivo uses your account
language or English if you haven't set one. Choosing a different language
on the sign-in page updates your account.

After you create an account with a password, check your inbox and spam
folder for an email from Qivo. Click **Verify email** in the browser you
used to create the account to sign in automatically. If you open the link
in a different browser or on another device, enter your password there
to verify your address and sign in. Opening the link there leaves the
account inactive until you enter the correct password. If you close or
reload the password page, reopen the link in the email.
If the organization starts requiring a work account during signup, finish
verifying your address, then use the required provider to join.

If another account is signed in, choose **Switch accounts** to continue
with the address in the email or **Stay signed in** to keep using the
current account. Ignore verification emails you didn't request.

Verification links expire after one hour. If you need a new link, sign
in with your email and password. Open the new link in the browser where
you entered your password to finish signing in automatically. On the
**Verify your email address** screen, choose **Resend verification email**
to request another link.

If Qivo cannot send a verification or password reset email, the page
explains what to do next. Signing up with an address that
already has an account emails that address a note to sign in, and a password
reset for an address with no account emails a note saying so, so the answer
looks the same for every address. Resetting your password keeps you signed
in on your other devices and browsers, and your connected apps, personal
tokens and agent keys keep working. Google sign-in supplies a verified email address.
Microsoft sign-in still requires verification. Choosing Google or Microsoft on the
regular sign-in page first signs the browser or desktop app out of any account
it is still signed in to. To [connect a work account to an existing account](./working-together.md#required-sign-ins),
start from that verified Qivo account.

Complete Google or Microsoft sign-in in the browser or desktop app where
you started it, within 10 minutes. If a regular sign-in fails or expires,
Qivo stays signed out and shows **Sign-in failed. Try again.** or the reason.
When you connect Microsoft to an existing Qivo account, you stay signed
in to that account. If the attempt expires, try again from **View required
sign-ins** or reopen the invitation. If you were changing your own sign-in
requirement, check it in **Settings → Organization → Users** and start
the change again if needed.

Starting another sign-in with a password, a new account or a provider ends a Google
or Microsoft sign-in you started and have not finished, in a browser and in
the desktop app, also when the new attempt fails. Its return then signs
nobody in, and a password sign-in or new account that fails says the earlier
sign-in has ended. While the desktop app waits for the browser, it says so
under the provider buttons, and you can still sign in another way. When 10
minutes pass without a return while the provider buttons are on screen, it
shows **Sign-in failed. Try again.** A sign-in's return opened anywhere else
signs nobody in. A browser that is
signed in there stays signed in as before, and a signed-out browser shows
**Sign-in failed. Try again.** A browser hands
the return of a sign-in started in the desktop app to the desktop app. When
Qivo cannot check whether you are signed in, because the service cannot be
reached or fails, it shows **Couldn't reach Qivo** with **Try again** instead
of the sign-in page. **Verify your email address** shows the address
you signed in with. Qivo accepts pending invitations for that verified
address when you meet each organization's
[sign-in requirement](./working-together.md#required-sign-ins).

If you see **Your company already uses Qivo**, check the email address
under the heading. It's the address you signed in with. This message
doesn't show the organization's name or anyone else's name or email address.
If your admin invited a different address, choose **Use another account**
and sign in with that address.

If you need an invitation, ask your organization's admin. If you were a
guest there and your access was deactivated, ask the admin to reactivate
it. Then choose **Check for invitation**.

Qivo can show this message when your sign-in provider has supplied the
same Microsoft work or school directory or managed Google domain for you
and an active organization admin. An admin who signed in before Qivo
started recording these details may need to sign in again with that
provider. If Qivo can't finish the check, it tells you so. Ask for an
invitation if you expect to join an existing organization, even if you
don't see the message.

Choose **Create a separate organization** only if you want your own
projects, users and subscription. The form shows your signed-in address.
The new organization becomes your home organization. You become its first
admin and accept the terms on its behalf.

If you have a pending invitation to join a company with a work account,
you can still create your own organization. First, check the box to
confirm that any earlier invitations you accept afterward will give you
guest access, even if you were invited as an admin. To join the company
in the invited role, sign in with the required work account before
creating an organization. Guest invitations alone don't block creation
or trigger this warning.

If your only organization deactivates your membership, you can't create
another organization while you're still a member there, unless you were
a guest. The deactivation and deletion screens show your signed-in address.
On the deactivation screen, choose **Check again** after an admin
reactivates you to open your workspace. If the admin removes your last
membership, **Check again** starts organization setup. You may see the
company warning before the form.

Former guests may go straight to organization setup. After an admin
restores your access, choose **Check for invitation** on the warning.
If you're already on the creation form, choose **Use another account**
and sign back in with the same account.

When creating an organization goes on to payment,
the form shows the monthly price per user and its button reads **Continue to
payment**. It creates the organization and opens Polar checkout. If checkout
cannot open, the new organization opens on Billing, which says why. The
browser's Back button on the checkout page also opens Billing. The desktop
app opens checkout in your browser and opens the organization, read-only
until the subscription is active.

If Microsoft blocks sign-in until an administrator approves Qivo, follow
[Microsoft sign-in and administrator approval](./microsoft-sign-in-and-administrator-approval.md).
Approval requires a Microsoft Entra administrator with consent permissions;
a Qivo organization admin role alone is not enough.

Destructive controls ask for a second click. Compact delete buttons first
expand to **Delete?**; larger controls state what will be removed. The second
click must come after a short pause, so a double click does not confirm. Every
confirmation expires after a few seconds if unused. Tasks and projects work
differently. **Archive or delete…** opens a window that lists what goes with
them, and deleting moves them to Deleted items, where they can be restored.
Deleting a parent project also deletes its sub-projects and tasks. Only an
organization admin can delete an item for good before it expires, with
**Delete now…**, which asks first and cannot be undone. Deleting a team
removes memberships and sharing grants but preserves project work. If members
would lose sight of open tasks they work on, Qivo first asks whether to keep
them as Viewers or reassign the tasks.

Users without management access see read-only team and project settings.
Organization General, Billing, Users, API access and Labels require an
organization admin.
Team leaders can open **Teams** and manage their own teams; only admins create
or delete teams.

## Billing

Admins can view the plan, billable accounts, renewal date and usage in
**Settings → Organization → Billing**. **Subscribe** opens Polar checkout;
**Manage billing** opens payment details, invoices and cancellation. Confirmed
payment activates access automatically. After you pay, checkout returns to
the organization, which says **Waiting for payment confirmation. Your
subscription will activate automatically.** while Polar confirms the payment,
for up to 30 minutes. Billing shows the same message. During the 30-day
read-only period, it also shows the scheduled deletion date and time in
your local time zone. When the subscription becomes active while Qivo is open, also on
a Settings page, it says **Your subscription is active.** Leaving checkout
without paying returns to Billing.

When billing is disabled, the page says so and the organization remains
usable. When enabled, the page says whether the organization must subscribe
to keep editing. Paused editing
leaves existing readable work and personal settings available. Admins can
still take access away while editing is paused. They can revoke any
credential on [API access](#api-access), revoke or delete agent
keys, make users **Inactive**, remove users, remove users from teams and
remove a person's or team's access to a project. The last two also work
through the REST API and MCP with an admin's personal token, or through MCP
with a connection the admin approved as **Me**. Such a removal leaves open
tasks with the people who hold them, because keeping
people as Viewers or reassigning their tasks saves more than the removal. In
the app it therefore does not ask about the tasks. A message says who can no
longer see how many tasks, so a project lead can reassign them once editing
resumes. Project leads and team leaders who are not admins cannot remove
access then. You can still revoke your own personal agents' keys or retire
those agents. Reactivating users, deleting teams and other changes wait
until billing is active again. If you try a removal you cannot make then, or
try to delete a team, the app says the organization is read-only and does not
ask about the tasks.

Each organization keeps its assigned plan version. New plans do not change
existing prices or allowances. The published plan costs $1 per user/month,
with a five-user minimum. Active people and organization agents count,
including Viewers and pending invitations. Guests with an active home
membership are exempt. Each **Standard user** or **Org admin** can have up
to three active [personal agents](./automation-ai-the-rest-api-and-the-mcp-server.md#personal-agents)
in the organization. They add no seats or allowances. Their REST and MCP
calls and stored files count toward the same shared usage as everyone else's.
The number of active billable users at renewal sets the next month's charge,
with no mid-month proration or credit.

Online billing supports up to 1,000 active billable users. Checkout refuses a
larger organization. An organization that grows past 1,000 users keeps its
last billed count, and the Billing page says it passed the limit. Email
[support@qivo.io](mailto:support@qivo.io) to arrange billing for a larger
organization ([Limits](./limits.md)).

Billing counts active and inactive accounts and guests with their own
billing. **Who counts toward your bill** and **Who does not count toward your
bill** load 25 names at a time when you open them, with **Load more** and a
search of names. Billing also shows shared storage and API allowances, API
calls and current storage. **API calls by account** lists the accounts with
the most calls first, 25 at a time with **Load more** and a search of account
names across the whole list, each with its total over all its credentials and
**View credentials**. Your total includes calls by your personal agents.
Accounts of people who left show as **Removed user**.
Current storage counts task attachments and description images, files in
Deleted items included until they are deleted for good
([Deleted items](./how-work-is-organized.md#deleted-items)). Profile pictures
and backgrounds are part of the base price and do not count. **Storage by
project** lists projects largest first, 25 at a time with **Load more**, with
a search of project names across the whole list, and labels archived
projects, projects in Deleted items and removed ones. Usage can change while
you browse. **Refresh** reads current usage and starts every list over,
keeping its search. In the private demo, files in Deleted items also count
toward its 5 MiB of shared upload storage until they are deleted for good with
**Delete now…** ([Private demo](./qivo-in-one-minute.md#private-demo)).

API calls accumulate during each paid subscription period. Qivo samples storage
at the start of the period and collects its extra charge, plus API overages, on
the invoice at the end of the period. That is the renewal invoice, or the final
one when a cancelled subscription ends. The sample counts the same files as
current storage, files in Deleted items included, and Billing shows it beside
current storage, which changes during the period. A sample that is delayed,
for example while Qivo counts the organization's storage again, measures
storage when it is taken, files added meanwhile included. When that is a day
or more after the period started, Billing shows the date it was measured.
Polar handles checkout taxes and recurring payments.

Without a paid billing period, for example before you subscribe or after a
subscription ends, Billing counts API calls per calendar month (UTC). These
calls are never charged.

Polar retries failed payments. Qivo allows seven days from the recorded
past-due state before pausing editing, and a 24-hour grace period for delayed
renewal confirmation on an otherwise active subscription. API calls made
while a renewal awaits confirmation are counted but not charged. A cancelled
subscription keeps access through the paid period, without a refund, unless a
payment is overdue
([Deleting an organization](./organization-and-team-settings.md#deleting-an-organization)).
Restoring payment restores editing.

## Separate app and admin sign-in

**Qivo Admin** at `/admin` is only for Qivo IT administrators and has a
separate session. Signing in or out there does not change your planner session.

In **Qivo Admin → Users**, filter by **Org admin**, **Standard user**,
**Viewer** or **Guest**. Choose **No organization** to find accounts that
do not belong to an organization. When you copy a one-time recovery link,
**Copied** confirms the copy. If the browser refuses, select and copy the
link yourself before choosing **Done**.

On pages with **Refresh**, the button reads **Refreshing…** and stays
disabled until the page finishes loading.

Qivo Admin pauses changes the way the app does. If the connection drops,
**You’re offline** waits for you to use Qivo Admin and for at least two
seconds after the drop. Each time you return, it also waits three seconds
and needs a new interaction. If Qivo Admin refuses a change because
of the connection, it asks you to try again, even while the warning is delayed.
A slow save has its own notice. **Hide notice** hides
the current warning and leaves editing paused. Changes sent just before the
connection dropped still save once it is back, and the notice counts them. Some changes
cannot be sent again, such as creating an organization, sending invitations,
recovery links, bans and billing plan setup. If the connection drops while one
of them is underway, Qivo Admin says it may or may not have happened, so check
before you try it again.

**Billing plans** creates fixed monthly plan versions. Connect a draft once to
its matching Polar product and usage meters. **Use for new customers** changes
the default without changing existing organizations. Open an organization to
assign its plan before checkout. The audit log of Qivo Admin records plan
changes.

## Organizations and invitations. Qivo IT administrators

In **Qivo Admin → Organizations**, **New organization** creates an
organization and invites its first people in one step. Qivo suggests an
address from the name, and you can change it before creating. The
organization starts with a team of the same name, led by the first org admin
you add while creating it. Choose its billing plan.

Add each person with a name, email address and role, either **Org admin**,
**Standard user** or **Viewer**. The first person must be an org admin,
and no other role can be invited until the organization has one.
**Sign-in method for org admins** applies to all admins invited at creation.
For everyone else, choose **Sign-in method** on each invitation. Leave
**Any method** or require **Microsoft** (work or school) or **Google**
(Google Workspace). Only an organization admin can set a
[domain rule](./organization-and-team-settings.md#sign-in).

Each person receives an invitation email from no-reply@qivo.io.
**Accept invitation** shows the organization and the invited address,
which the recipient cannot edit. If a method is required, only that
provider appears. Signing in before the invited org admin doesn't change
a person's role. Anyone who already has a home organization joins as a
guest, even if invited as an org admin.

If that leaves the organization without an org admin, open the organization
in Qivo Admin. Invite a new org admin or change an eligible person's role
to **Org admin**. Nobody else becomes an admin automatically. A guest who
still has a home organization elsewhere can't become an org admin here,
even when you're restoring admin access.

When you change a role here or choose **Make org admin** in **Users**,
Qivo checks the name, email address, role, invitation sign-in method and
whether the person is active. If any of these changed, reload the page and
check who will get the role before trying again.

When you paste a name together with its address, as a mail program copies
it, into the name or the email field of a person's row, here or when you
invite more people to an organization, Qivo Admin puts the name in the name
field and the address in the email field. It fills the other field only when
that field is empty.

Open an organization to invite more people, change roles, edit, resend or
cancel a pending invitation, or copy the sign-up link when an email could not
be sent. **Copy sign-up link** gives you a link to the same invitation
without sending another email. It shows the invited address, organization
and current sign-in requirement. Share it only with the intended recipient.
Editing the address or sign-in method sends a new invitation. A matching
domain rule locks the method. If you move an invitation from a domain with
a rule to one without, Qivo selects the person's individual work requirement
or, if they have none, the previous domain's method. Check it before saving.
To allow passwords on a work invitation, choose **Any method** and confirm
with **Allow any method**. If the invitation, sign-in settings, active status
or permission to create projects changed while you were editing, Qivo
refuses the edit. Reload the page and review the invitation again.

If the invitation already has project access or team memberships, Qivo
shows the saved address and the new address. Confirm the transfer only
if the new recipient should inherit that access, including any leadership
roles and access that could return when someone restores a project from
**Deleted items**. Guests can't join teams. If the access changes before
you confirm, review it again.
When cancelling or resending an invitation, check the address in **People**.
Qivo stops the request if another admin has since corrected the address.

The last org admin cannot be demoted. The only invited org admin can be cancelled only while
nobody else is in the organization. Qivo Admin does not invite guests.
Org admins and project leads invite them from project settings. The audit log of Qivo Admin
records the invitations, email attempts and role changes made in Qivo Admin,
and each billing reminder or deletion notice whose delivery the mail service
never confirmed. Its detail says whether a day of hourly attempts ran out
(`out_of_attempts`) or the notice stopped being due after a failed attempt
(`no_longer_due`), for example because the organization subscribed.
Qivo deletes audit entries after 90 days. A pending person whose last
invitation email is older than that then shows only **Invited**, without
whether or when it was sent and without **Copy sign-up link**. **Resend
invite** sends only to the address shown. If the address has changed,
reload the page and check the recipient before trying again.

## Organization usage. Qivo IT administrators

**Qivo Admin → Usage** shows what each organization used in one month, so
limits and add-on prices can follow real use. Pick a month. Early on the 1st,
Qivo stores the month that just ended for every organization that existed
then; the current month is counted when you open the page. If the job stops
partway, it continues within a day, and the page says how many
organizations it has stored so far. Each column sorts, and the first rows
give the median, the 90th and 99th percentile and the maximum across
organizations. **Download CSV** saves the month.

The columns are billable seats, guests, active organization agents, people active in the month
(signed in, made a change, commented or called the API), active tasks,
projects, changes, comments, REST and MCP calls, stored bytes (attachments,
description images, files in Deleted items and profile pictures), webhook
deliveries and the requests they took, and invitation, billing, deletion
and task notification emails. **Task mail** counts emails for tasks in
that organization. Seats, guests, agents, tasks, projects and bytes are counted when
the month is stored. Calls from a paid billing period that crosses the
month's start or end are split by time and marked ≈. Verification, password
reset and other account emails and account backgrounds belong to a login,
not to one organization, so the page and the CSV show them as separate
totals that no organization's row includes. They also show the bytes of
deleted files that Qivo still holds for up to 7 days
([Deleted items](./how-work-is-organized.md#deleted-items)) as a total of
their own, because no organization's stored bytes include them.

Activity by a personal agent counts toward its owner's activity.
A sign-in belongs to a login, so a person counts as signed in in every
organization where they hold an active seat. A person who signed in and
later signed out still counts as active in the months they were signed in.
Qivo counts emails, finished webhook deliveries and signed-out sessions
from the day this page was added, so the page marks the month it was added
in, and any earlier month, as partial.

Open an organization to see its months side by side. **Show people** counts
each person's changes, comments and calls per key for one month, from the
records Qivo already keeps. Organization admins never see this page. Qivo
deletes a stored month after 800 days, and deleting an organization deletes
its usage.

## Demo usage. Qivo IT administrators

Open **Qivo Admin → Demos** on the regular site. The deployment manager must
connect reporting first; the private demo site has no Qivo Admin.

The page shows recorded, recent and active demo counts, plus workspaces being
cleaned up. Deleted demos remain in historical totals. Qivo counts a workspace
once, when a visitor receives it. Opening the welcome page and preparing
an unused copy in the background leave these counts unchanged.
The Dashboard also shows the demo-creation graph.

Choose seven days, 30 days or 12 months to compare creation counts with the
preceding period. Dates use UTC; current days and months are incomplete. Daily
history lasts 800 days and the lifetime total remains. The page identifies
when recording began. Earlier deleted demos cannot be recovered.

**Demo visitors** groups created workspaces by browser and operating system.
One person creating two workspaces counts twice. Browser details may be
inaccurate. Missing details appear as **Unknown**. Reporting retains only these
broad categories, without IP addresses or locations.

**Demo storage** shows approximate database and uploaded-file sizes and daily
averages. Storage samples arrive hourly and usage reports every 15 minutes.
**Refresh** reads the latest received report. Old samples are labelled and
missing samples appear as gaps. Use hover, keyboard focus, arrow keys or
**View data table** to inspect graph values. On phones, scroll navigation and
graphs horizontally.

**Estimated monthly cost** uses Convex Professional Europe storage rates,
checked September 15, 2026 against
[Convex's published rates](https://docs.convex.dev/production/state/limits):

- Database storage costs $0.26 per GB/month.
- File storage costs $0.039 per GB/month.
- One GB is 1,073,741,824 bytes.

Edit prices, currency and other costs as needed. Settings stay in that browser;
**Use Convex Professional EU rates** restores the preset. The estimate projects
a month from the current month's sampled average and shows the sampled days.
It excludes authentication and index overhead, included allowances, tiered
pricing, the developer subscription and any other costs you have not entered.
Convex's shared 50 GB database and 100 GB file allowances are not subtracted.

## Background images. Qivo IT administrators

In **Qivo Admin → Background images**, choose **Upload images**. For one image,
review its **Title**, optional **Location** and **Creator**, then choose
**Save image**. Embedded metadata prefills these fields. Saving confirms the
permission statement and names the file from the title and creator, preserving
its bytes and full details.

You can select several files. Suitable images with an embedded title and
author enter Pending review automatically. The result lists skipped files,
failed uploads and duplicates. Choose a single image to enter missing details.

Review images before assigning them in **Calendar**. **Approve and next** in
**Board preview** approves the current image and opens the oldest pending
image matching the agent-precheck filter. It reports when the queue is empty.
If loading stalls, retry or close after ten seconds; the approval remains.
Approval makes an image available for selection without scheduling it.

In **Calendar → Image of the month**, choose **Assign image** beside a month,
select an approved image and choose **Save assignment**. It repeats every
year for that whole month. **Unassign image** clears just that month.

For a special occasion, choose **Add override** under **Image overrides**.
Enter a **Start date** and **End date**, select an approved image and choose
**Save override**. Both dates are included in UTC. For one day, enter the
same date twice. Each override runs once and can cross months or years.
You can schedule several as long as they share no dates. Use **Edit** or
**Remove** beside an override to change or cancel it.

Canvas uses the active override first. Back-to-back overrides switch
directly from one image to the next. On other dates, Canvas uses the
current month's image, then **Default background**. If none is available,
the background is solid.

Images show their original and preview dimensions and file sizes, credits and
available license links. Use **Preview in board** to inspect a selection.
There is no automatic provider import or scheduled refill.

## Contact support

For help with Qivo, email [support@qivo.io](mailto:support@qivo.io).
Account verification, password resets, invitations, billing reminders,
deletion notices and [task notifications](./working-together.md#your-inbox)
come from no-reply@qivo.io. Replies go to the support inbox. To update a
task, open it in Qivo.
