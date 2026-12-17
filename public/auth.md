# Connecting an agent to Qivo

Qivo uses credentials created by a signed-in person or organization admin.
Each credential acts as one Qivo user within one organization, with that
user's current permissions. Read [skill.md](https://qivo.io/skill.md) for
workflows and [llms.txt](https://qivo.io/llms.txt) for documentation discovery.

**OAuth is the preferred way for a person to connect their assistant to
Qivo's MCP server.** The person signs in and approves access in the browser;
the assistant receives its credentials directly, without copying a token.

## Microsoft sign-in and administrator approval

If a person's Microsoft work or school sign-in shows **Need admin approval**,
send their Microsoft administrator the
[Microsoft sign-in and administrator approval guide](https://qivo.io/docs/microsoft-sign-in-and-administrator-approval/).
It includes Qivo's organization approval link, administrator requirements and
troubleshooting. A Qivo admin role alone cannot grant Microsoft consent.
After approval, restart the assistant's connection flow. Microsoft approval
does not grant Qivo membership, project access or permission for an assistant
to act as the person. The person must still approve the connection in Qivo.

## Choose a credential

| Credential | Acts as | Accepted by |
| --- | --- | --- |
| OAuth connection | The person who approves it or a personal agent they choose | MCP and REST webhook management |
| Personal token, `qvt_…` | The person who created it | MCP and the organization REST API |
| Agent key, `qva_…` | A personal agent or organization agent | MCP and the organization REST API |

For REST or manual MCP setup, use a personal token to act as the person
or an agent key to act as an agent. Manual MCP setup requires a client that
accepts a custom Authorization header. A
[personal agent](https://qivo.io/docs/automation-ai-the-rest-api-and-the-mcp-server/#personal-agents)
uses its owner's current project access in one organization. An organization
agent has its own seat, project access and workload and always uses a key.
Actions only a person may take, such as setting someone's plannable hours,
need a connection acting as that person or their personal token.

## Connect a person's assistant with OAuth

1. Add `https://api.qivo.io/mcp` to the assistant's remote MCP connections
   and start the connection.
2. Sign in to Qivo as yourself. Check the app, account and organization.
3. Under **Connect as**, keep **Me** (the default) for your name and Inbox.
   For a separate name and Inbox, choose one of your personal agents or
   choose **Create personal agent** and enter an **Agent name**.
4. Review **Permissions**. **Allow changes** starts on when the app
   requests write access. Turn it off for read-only access with either identity.
5. Choose **Connect** for yourself or an existing agent. For a new agent,
   choose **Create and connect**. **Cancel** creates nothing. You don't need a key.

Each active Standard user or Org admin can have up to three active personal
agents in their organization. If you have three, choose one of them or
retire one first. Connecting does not start the agent.

Only approve a connection you started in the intended assistant. For Codex,
[Connecting Codex](https://github.com/qivo-io/qivo/blob/main/docs/mcp.md#connecting-codex)
gives the commands and the setting that makes it wait for Qivo when a thread
starts.

OAuth clients use authorization code with S256 PKCE, authorization-server
discovery and dynamic client registration. Qivo does not implement Client ID
Metadata Documents, device-code approval or WorkOS `auth.md` registration
endpoints. OAuth client registration creates no Qivo user or project access;
a signed-in person must approve access. A registration that succeeds answers
HTTP `201` with a public client, whose `token_endpoint_auth_method` is `none`
and which gets no secret. Registration ignores an `Authorization` header.
Token and revocation requests name the client with `client_id` alone. One
that sends an `Authorization` header gets HTTP `401` with `invalid_client`
and a `WWW-Authenticate` challenge, or HTTP `400` with `invalid_request` when
its scheme is malformed, and one that sends a secret or an assertion in the
body gets HTTP `400` with `invalid_client`. An empty header or field counts
as absent. Qivo serves no token introspection endpoint.
A redirect URI must be `https`, `http` on an exact loopback host, or a
private-use scheme with a period and no host (`com.example.app:/callback`)
or with a host and a path (`cursor://anysphere.cursor-retrieval/oauth/callback`);
any other gets HTTP `400` with `invalid_redirect_uri`. Qivo issues Bearer
tokens only, not DPoP-bound ones. Register once and keep the client ID.
Each hour Qivo accepts 60 registration requests from one source address, 120
from one IPv6 /48 network over all of its /64 networks, and 600 for the whole
server. Past a limit, registration returns HTTP `429` with `Retry-After`. A
daily cleanup deletes a client that no connection was finished with on its
first run after the client turns three days old. A connection request that
nobody approved keeps the client until the request runs out, and an approved
request that the client never finishes keeps it until a daily cleanup
deletes that request, at the earliest an hour after the request ran out. A
deleted client must register again. OAuth access tokens are bound
to the MCP server, so on REST they reach only webhook management; REST task,
project and user routes take personal tokens and agent keys.
The MCP endpoint's initial HTTP 401 challenge advertises
`qivo:read qivo:write offline_access`; clients can request a smaller scope set.
Qivo adds `offline_access` to an authorization request that leaves it out, so
every approved connection renews.

## Manual credentials

Sign in at [Qivo](https://qivo.io/app) and choose the intended identity.

- **Personal token.** Open **Settings → Account → MCP access →
   Personal access tokens** and choose **New token**. Enter a name, leave
   **Allow changes** on unless the client only needs to read, and keep
   **Never** or pick the last day the token works. Neither choice can be
   changed later. Copy the token, which is shown only once. The same token
   works with MCP and the REST API.
- **Personal agent key.** Open **Settings → Account → MCP access →
  Personal agents**. Add an agent if needed, then select its name. Under
  **Manual keys**, choose **New key**, enter a key name, choose **Create key**
  and **Copy key**. Only the owner can issue these keys. Each agent can
  have up to 50 active keys. OAuth connections don't count toward that limit.
  **New key** adds a way to connect as the same agent without replacing
  any existing connection or key.
- **Organization agent key.** An organization admin opens **Settings → Organization →
   Users**, creates an **Agent**, and copies its key. Existing agents can
   receive another key from their row. Grant the agent the necessary project
   access directly or through a team using the project's **Project access**
   list. Set its organization role to **Viewer** for read-only automation.
   Its keys can then only read.

Store the full secret in the client's credential settings or secret store.
It is shown once. Qivo retains only its hash and a display identifier.

## Connect and verify

- **MCP:** `https://api.qivo.io/mcp`, using Streamable HTTP and the client's
  OAuth connection, or `Authorization: Bearer <full-qvt-or-qva-secret>`.
  Discover the tools through the MCP client, then call `get_me` to check
  who the credential acts as (`user.id`, `user.name`) and whether it can
  make changes (`credential.access` is `write` or `read`). For a personal
  agent, `user.personal_owner_id` identifies the person who owns it.
  `credential.kind` is `oauth` for either OAuth choice. Call `list_projects`
  to verify readable access and `list_tasks` with a returned project reference to read
  its tasks. Task tools include `list_tasks`, `get_task`, `create_task`,
  `update_task`, `delete_task` and `set_task_link`. `tools/list` names every
  tool, including those for comments, labels, files, the inbox, projects and
  teams. Refresh discovery or reconnect if the client has an older tool
  catalogue.
- **Organization REST API:** `https://api.qivo.io/v1`, using
  `Authorization: Bearer <full-qvt-or-qva-secret>`. `X-Api-Key` is also
  accepted by REST. Check the credential with `GET https://api.qivo.io/v1/me`, which
  returns its user, kind and access, verify readable access with
  `GET https://api.qivo.io/v1/projects`, which answers a page of projects,
  then use
  `GET /v1/tasks?project=<ref>` for tasks in a returned project and
  `GET /v1/tasks/{ref}` for one task, on the same API origin.

Manual credentials use the exact `Bearer ` prefix. Send personal tokens and
agent keys only to the intended Qivo API origin over HTTPS. OAuth clients
follow the discovered authorization-server endpoints for authorization, code
exchange and renewal, and send access tokens to the Qivo MCP resource. Keep
tokens and keys out of URLs, tasks, comments and public output. OAuth access
tokens can also authenticate `/v1/webhooks` management requests, and no other
REST route. A successful empty project list means no matching visible active
projects; it is not an authentication failure.

## Configure a task event receiver

Task events use REST webhooks with an agent key or personal token, or the
draft MCP Events extension with a valid MCP credential. OAuth subscriptions require `qivo:read`
and stay bound to the approved organization. A read-only agent can subscribe
to events it can read. Registering grants no additional project access.

The integration must host a public HTTPS callback on port 443. Qivo rejects
private/local destinations and redirects. Generate a separate Standard Webhooks
signing key, `whsec_` followed by the base64 encoding of 24 to 64 cryptographically
random bytes. Store it at the receiver and send it as `delivery.secret` when
subscribing. Never use the agent key, OAuth token or personal MCP token as the
webhook signing key, and never send those Qivo credentials to the receiver.
Qivo encrypts the stored signing key and does not return it in listings.

Verify each callback using `webhook-id`, `webhook-timestamp` and
`webhook-signature` with the Standard Webhooks signing key. Use a compatible
verification library rather than rebuilding the signature algorithm.
`X-MCP-Subscription-Id` identifies the subscription. Registration sends
`{ "type": "verification", "challenge": "<random value>" }`; verify the signed request, then return a
`2xx` JSON response containing `{ "challenge": "<same value>" }`. The response
itself does not need a signature. Reject invalid request signatures.

Use [the event workflow](https://qivo.io/skill.md#receive-task-events) to register,
inspect and remove subscriptions. There is no Qivo webhook settings UI.
REST subscriptions default to no expiry; MCP subscriptions default to seven days.
Send `ttlMs: null` for no expiry on either interface. Renew finite subscriptions
before `refreshBefore`. Existing subscriptions keep their expiry until registered
again, when the same TTL rules apply. A lifetime is a whole number of
milliseconds from 60,000 (one minute) to 604,800,000 (seven days), and any
other number is refused.

OAuth subscriptions belong to the approved connection grant, independently of
its current access token. Access-token expiry, rotation or revocation of an
individual access token does not cancel subscriptions. Disconnect the connected
app or unsubscribe to stop them. A newly approved connection is a different
owner. Continue renewing access tokens for later MCP and webhook-management
requests.
Qivo rechecks the owning credential or grant and project visibility before
delivery. Grant or key revocation, deactivation, lost project access and
unsubscribe stop further attempts. A request already in flight may still arrive.

Continued delivery failures across seven days disable the subscription when a
further attempt fails. An acknowledgment clears the failure streak. Fix the
receiver and register again to verify and re-enable it. Renewing an active
subscription preserves its failure streak and health history. Recovery from a
disabled state clears the streak while keeping historical success, failure and
HTTP status. A finite subscription can expire before the health window elapses
unless renewed. A `410` callback response
stops only that event and leaves the subscription and its failure streak unchanged.
`408`, `425` and `429` retry. Pending retries survive a verified refresh before expiry.
Registering after expiry or deletion cannot revive old queued events. Signing-key
refreshes allow both old and new signatures for five minutes; receivers must
accept rotation during that window.

Inspect your own subscriptions with `GET /v1/webhooks` using the same personal
token, agent key or a current access token from the owning OAuth grant.
Organization administrators can inspect and remove organization subscriptions
through `/v1/webhooks/organization` with a personal token or an OAuth
connection approved as **Me**. A personal agent cannot use this route.
Removing another owner's subscription needs a credential that can make
changes: a personal token with change access, or an OAuth connection with
`qivo:write`. Managing your own subscriptions works with a read-only
credential and, for OAuth, requires only `qivo:read`. No listing exposes
signing keys.

## Scope and permissions

A credential belongs to its user's organization. A personal token does not
combine all organizations visible in the browser. For automation in another
organization, have that organization's admin create an organization agent
with the necessary access there. Keep its credential and task references separate.

A personal agent can reach its owner's projects even before any task is
delegated. It has no separate grants, team memberships or admin rights.
Both keys and OAuth connections use the agent's own Inbox. Its comments
and task activity identify the agent and its owner. Its connections, keys
and task event deliveries stop working if the owner loses eligibility or
is blocked from signing in. The owner and personal agents share one seat,
its allowances and a combined limit of 300 REST and MCP requests per minute.
All their calls count under the same metering rules.

A personal agent with write access can change only its own picture. Use
`get_me` and `set_my_picture` over MCP with the agent's OAuth connection
or key. For REST, use the agent's key with `GET /v1/me` and
`PUT /v1/me/picture`. See [Personal agents](https://qivo.io/skill.md#personal-agents).

An OAuth connection keeps its identity and organization across renewals.
Qivo skips organizations being deleted. It shows the person's active
home organization during approval, or the first active guest organization
if there is no available home organization. If the membership or organization
is removed, start a new request from the client. The connection does not
follow later changes to the home account. To switch identity, connect
again. Creating an agent leaves existing connections and personal tokens
unchanged. OAuth read access permits discovery and readable MCP tools.
Write access never overrides the chosen person's or agent's permissions.

Each credential either can make changes or can only read. An OAuth
connection can make changes only with `qivo:write`. A personal token can make
changes only if it has change access and has not expired; a token stored
without an access setting can only read. In the app, **Allow changes** gives
a new token change access, and a token with a last day expires when that day
ends. An agent key can make changes only for an
agent whose organization role is **Standard user**; a **Viewer** agent's key
is read-only. A read-only credential still reads everything its user can and
manages its own task event subscriptions, but Qivo refuses every change before
it looks up the task or project you named. An agent key gets `this agent is a
Viewer and can only read`, a personal token gets `this credential can only
read`, and an OAuth connection without `qivo:write` gets the MCP 403
`insufficient_scope` challenge.

Project access follows the user's direct grants, current team memberships
and applicable leadership rights. Sub-projects inherit access from their
meta-project. A project **Viewer** role permits reading; **User** and **Lead**
permit task writes. An organization **Viewer** role caps every project at
read-only and grants no project access by itself. Credential creation does
not grant additional permissions. Only a person changes who has access to a
project, hands over its lead or changes a team's members and leaders, so an
agent cannot grant access, even to itself, with either OAuth or a key.

## Revocation and connection failures

Once the client exchanges its authorization code for tokens, the person
sees the connection in **Settings → Account → MCP access** and
organization admins see it in **API access**. Unfinished requests stay out
of both lists, even after approval. A daily cleanup deletes them and any
associated consent at least an hour after the request expires.

Each connection appears in one **Connected apps** list under **MCP access**.
Select the agent's name under **Personal agents** to see its connections.
The list below **Personal agents** shows connections approved as **Me**
and any whose agent isn't listed, including retired agents and agents in
other organizations.

Each entry shows who the app acts as. **Delete** removes that connection
and prevents subsequent access and refresh requests. This leaves the agent,
its other connections and its keys intact. Previously revoked connections
can also be deleted. Connecting again requires fresh approval in the assistant. OAuth
access tokens expire after an hour; clients renew them with the rotating
refresh token every connection gets. A connection keeps renewing, also after
the browser session that approved it ends and however long it goes unused,
until it is deleted here, the client revokes its refresh token, or a rule
in this section ends it. A refresh request that names a `scope` renews too.
One that names less than the connection holds, such as `qivo:read` alone,
gets an access token with only that access, and the connection keeps the
smaller scope from then on; reconnect to get the rest back. One that names
more is refused with `invalid_scope`, and the connection stays usable.
Reusing a consumed authorization code revokes that connection. A consumed
refresh token sent again within 60 seconds of the first refresh request
with it that Qivo admitted (or of the next refresh with it that succeeds,
when that request failed before the rotation and its 60 seconds passed),
such as in a
retry after the answer to a refresh was lost or in a second refresh sent at
the same moment, gets the same tokens as the first refresh, and the
connection stays. Send it without a `scope` or with the scope of the first
refresh; another scope is refused with `invalid_scope`. It is refused with
`invalid_grant`, and the connection stays, at once when the refresh token
of that answer was revoked or its access token expired, and when a token of
that answer is still missing after Qivo waited about 15 seconds for it,
because the refresh failed before it stored it or the
client revoked the access token. So when the refresh that rotated the token
failed before it stored its tokens, every request that sends the token
again inside the 60 seconds waits those 15 seconds before it is refused.
A client that then holds no newer refresh token connects again. Once the refresh token of that answer was
used, sending the older one revokes the connection, also from a request
still waiting on the server, so a client uses a replacement refresh token
only after every request it sent with the older one has been answered. For
a request whose answer never arrived, wait 30 seconds from when it was
sent, which is well beyond the time a token request normally takes, since
Qivo waits about 15 seconds for the tokens of a rotation.
Several requests with the same refresh token at once get the same tokens.
Reusing a consumed refresh token
later, for at least 31 days after its use, revokes that connection, so
always refresh with the newest refresh token. Sending a used refresh token
to the revocation endpoint changes nothing: the token still gets its tokens
again until its 60 seconds end, and the connection and its newer tokens
keep working, so a client may revoke the token it has just replaced. A
client ends its renewal by revoking its newest refresh token; deleting the
connection here ends it.
A code exchange by the
client that received the code that is refused with `invalid_grant`, such as
one with the wrong PKCE verifier or redirect URI, revokes the connection
too, so a corrected request needs a new approval. Once the nightly cleanup
has removed a consumed refresh token's record, reusing it is refused without
revoking the connection.

Revoke personal tokens under **Personal access tokens** in **MCP access**.
For a personal agent, select its name and use **Revoke** under
**Manual keys**. Only that key stops working. Retiring a personal
agent revokes all its keys and permanently stops its connections,
renewals and event deliveries. Giving a new agent the same name cannot
restore access. Admins revoke organization agent keys from
the agent's **Users** row. Organization admins can also revoke any member's
personal token, connected app or agent key under **Settings → Organization →
API access**, which lists every credential with its calls. Personal agent
keys, connections and calls are grouped under the human owner. Revocation
takes effect on subsequent requests.
Switching a user to **Inactive** disables all their credentials. Agent keys
and personal tokens have no refresh-token flow. An agent key never expires on
its own. A personal token created with a last day is refused once that day
ends, like a revoked one, and stays listed until its owner deletes it. To
rotate, create a replacement, update and verify the client, then revoke the
old one.

- **HTTP 401:** An initial unauthenticated MCP request starts OAuth discovery;
  let the client follow its authorization flow. For an existing connection,
  the credential may be expired, revoked or invalid, or its user inactive or
  unavailable. Let the OAuth client renew access or reconnect with the
  person's approval. For manual credentials, check configuration and ask the
  owner/admin to restore access or create a replacement.
- **REST 401 for a personal token:** `unknown personal access token`,
  `this personal access token has been revoked or has expired` or
  `this account has been deactivated`. A missing credential answers
  `missing agent key (Authorization: Bearer qva_…)` whatever was meant.
- **REST 403:** Authentication succeeded, but the operation is forbidden. A
  Viewer agent's key answers `this agent is a Viewer and can only read` and a
  personal token without change access `this credential can only read` for
  every change. Both can still create, list and remove their own task event
  subscriptions. A credential that can make changes on a project its user
  cannot edit gets `your account has no write access to that project`
  (`this agent has no write access to that project` for an agent key).
- **MCP 403 with `insufficient_scope`:** The OAuth connection lacks the
  requested read or write access. Start a new approval for the required access.
- **REST 404:** The route or resource is absent, or the resource is unreadable.
  Check the current `/v1/tasks` route, organization and project access, and
  task reference. Former task endpoint names are not aliases.
- **MCP tool errors:** Inspect `isError` and the returned message; an HTTP
  success alone does not establish that the operation succeeded.

See the [automation guide](https://qivo.io/docs/automation-ai-the-rest-api-and-the-mcp-server/)
for product context. Separate `qvc_` curation keys, issued by a Qivo IT
administrator, cannot access organization projects or MCP tools.
