/* The /mcp surface: hand-rolled stateless JSON-RPC over one POST route.
 * The conformance oracle is the live capture of 44 exchanges taken from the
 * previous server before it was decommissioned. The load-bearing findings
 * reproduced here:
 *
 *   - The LEGACY (2025-era, envelope-less) leg answers in SSE framing —
 *     `event: message\ndata: <one-line JSON>\n\n`, Content-Type
 *     text/event-stream + Cache-Control no-cache, no-transform — and gates
 *     on an Accept header that must contain BOTH application/json and
 *     text/event-stream (`*` / `*\/*` does NOT satisfy it): 406 with a
 *     -32000 body otherwise. The MODERN (enveloped 2026-07-28) leg is plain
 *     JSON with NO Accept gate.
 *   - Leg discriminator: the presence of
 *     params._meta['io.modelcontextprotocol/protocolVersion'] selects the
 *     modern rules; absent → legacy, no header enforcement.
 *   - `ping` and `initialize` LIVE on the legacy leg; only the modern leg
 *     404s them with -32601. Legacy initialize echoes a supported version
 *     (2024-11-05 / 2025-03-26 / 2025-06-18 / 2025-11-25) and answers
 *     2025-11-25 to anything else — 2026-07-28-sent-raw included.
 *   - Unknown TOOL name → protocol error -32602 `Tool <x> not found` at
 *     HTTP 200; an out-of-schema tool ARGUMENT → an isError result with the
 *     SDK prefix `Input validation error: Invalid arguments for tool <name>:
 *     …` (zod-v4-flavored issue text). App refusals are the BARE sentence.
 *   - No response-header mirroring on any response; notifications answer
 *     202 with NO body and NO content-type; a batch of one is served as a
 *     single non-array response.
 *
 * Every tool refusal is one isError result; existence questions all answer
 * the ONE sentence `… not found (or not visible to you)`, so MCP, like REST,
 * admits nothing about what the caller cannot read. PROVENANCE 'via MCP' signs every write's activity
 * row through the trusted machine-narration seam (model/issues.ts).
 *
 * Layering: this file owns the MCP grammar and the transport. TOOLS below is
 * the registry (machine/registry.ts). Each tool is declared once with its
 * required read/write `access` flag, its wire `def` and the `run` that calls
 * its ONE internal fn. tools/list answers the defs; the OAuth scope checks
 * derive from the flag (a write tool needs qivo:write). The defs began as the
 * captured tools/list response and are byte-pinned after every deliberate
 * surface change (convex/tests/mcp.test.ts), so keep their key order and text.
 *
 * http.ts calls registerMcpRoutes(http) once at its bolt-on seam and is
 * never edited from here. */

import type { HttpRouter } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { ActionCtx, QueryCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import { hasProjectLevel } from '../lib/access'
import { listActiveIssuesCore } from '../lib/activeTaskPage'
import { archiveCursorText } from '../lib/archivedTasks'
import { AGENT_PORTRAIT_COUNT, portraitNames } from '../lib/avatarColors'
import { ORG_DELETING } from '../lib/billingAccess'
import {
  accessFlags,
  applyTaskUpdate,
  asMachineCaller,
  assertOwnUser,
  CALLER_DEACTIVATED,
  CALLER_GONE,
  type Caller,
  childProjectsCore,
  commentOut,
  credentialVia,
  destinationOf,
  findIssue,
  findProject,
  findProjectRef,
  issueKey,
  listArchivedIssuesCore,
  listCommentsCore,
  loadCatalogue,
  machineActors,
  meCore,
  projectUserPage,
  seesProject,
  taskListRequest,
  taskOut,
  userJson,
  userPage,
} from '../lib/core'
import { byId } from '../lib/db'
import { isDemoDeployment } from '../lib/demo'
import {
  type CredentialAccess,
  ISSUE_STATUSES,
  vCredentialAccess,
  vIssuePriority,
  vIssueStatus,
} from '../lib/enums'
import { badRequest, forbidden, notFound, type Refusal } from '../lib/functions'
import { limitedText } from '../lib/limitRules'
import {
  DEFAULT_PAGE_SIZE,
  grouped,
  LIMITS,
  MCP_TASK_PAGE_SIZE,
  serviceBusy,
  tooManyRequests,
} from '../lib/limits'
import { utcToday } from '../lib/machineDelay'
import { mcpResource, mcpResourceMetadata, OAUTH_SCOPES } from '../lib/oauth'
import { answerAfterBody } from '../lib/requestBody'
import { DEFAULT_REVIEW_HOURS } from '../lib/review'
import {
  EVENT_PARAMS_NOT_FINITE,
  type EventOwner,
  type EventReply,
  eventParamsJson,
  vEventOwner,
  WEBHOOK_MAX_TTL_MS,
} from '../lib/taskEvents'
import { ingressShard, machineRetryAfter } from '../model/billingUsage'
import { postComment } from '../model/comments'
import { moveTasksToTrash } from '../model/deletedItems'
import {
  createExpectedSentence,
  EXPECTED_SENTENCE,
  expectedSchema,
  parseExpected,
  sentKeys,
  vExpected,
} from '../model/expected'
import {
  assertAssignable,
  assertAssignableChange,
  assertLive,
  assertNoGroupDates,
  assertNoSubtasks,
  assertReporter,
  cleanTitle,
  createIssueCore,
  type IssuePatch,
  linkAccess,
  metaNeedsSub,
  pairRule,
  REPORTER_IMMUTABLE_SENTENCE,
  SUB_MUST_NAME,
  TASK_FIELDS,
  taskSentKeys,
} from '../model/issues'
import {
  assertLabelCreator,
  assertLabelManager,
  checkLabelRefs,
  createLabelCore,
  findLabel,
  LABEL_FIELDS,
  labelChanges,
  labelJson,
  labelPage,
  updateLabelCore,
} from '../model/labels'
import {
  addLinkCore,
  removeLinkCore,
  storedLink,
  type TaskLinkKind,
  vTaskLinkKind,
} from '../model/links'
import { newUuid, setPlannableHoursCore } from '../model/orgs'
import { PLANNABLE_FIELDS } from '../model/people'
import { assertRemainingShape } from '../model/taskValues'
import { memberPage, teamPage } from '../model/teams'
import { authenticateSecret, goneWithDeletion, MCP_AUTH_401, mcpAuth401, sha256hex } from './auth'
import { DISCUSSION_TOOLS } from './discussion'
import { SERVER_ICON } from './mcp.icon'
import { orgTeam, PROJECT_TOOLS, projectPage } from './projects'
import { RECORD_TOOLS, TASK_RELATED_TOOL } from './records'
import {
  conflictRetrying,
  type MachineEntry,
  needsWrite,
  type Principal,
  runEntry,
} from './registry'
import {
  CALLER_ME,
  callerRef,
  cursorPaging,
  hasLoneSurrogate,
  internalError,
  LONE_SURROGATE,
  MCP_NO_WRITE,
  NAMES_LISTED,
  namedPaging,
  offsetSent,
  MCP_PROVENANCE as PROVENANCE,
  pageLimit,
  quotedNames,
  READS,
  readBody,
  shownName,
  toolText,
  WRITE_CONFLICT,
  WRITE_CONFLICT_RETRY_AFTER,
  writes,
} from './shared'
import { mcpTeamMissing, TEAM_TOOLS } from './teams'

/* --------------------------------------------------------------- the tools
 * Each tool is ONE registry entry (machine/registry.ts): its required
 * read/write `access` flag, its `def` and the `run` that calls its internal
 * fn. tools/list answers the defs in this order, each with its title repeated
 * in its annotations. Titles, descriptions and
 * JSON-Schema literals are wire bytes (LLM-facing prose is
 * behavior-load-bearing), with key order preserved and hashes pinned by the
 * transport tests. `run` receives validated wire arguments, so its casts are
 * honest. validateArgs already enforced the shapes and, for a tool that takes
 * arguments, refused any the schema does not know, except a call of the
 * older catalogue to a tool that took none then (FORMERLY_BARE). pickArgs
 * then passes only the arguments the schema names, so a tool that takes
 * none gets none. */

type SchemaProp = {
  type?: string
  description?: string
  format?: string
  pattern?: string
  enum?: string[]
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  items?: SchemaProp
  minItems?: number
  maxItems?: number
  anyOf?: SchemaProp[]
  properties?: Record<string, SchemaProp>
  required?: string[]
}

const UUID_FORMS =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff'

/* The uuid pattern every uuid property of the tool schemas carries. */
const UUID_PATTERN = `^(${UUID_FORMS})$`

/* The pattern of a user id property that also takes CALLER_ME. Such a
 * property has no `format: 'uuid'`, because a client that enforces the
 * format would refuse CALLER_ME. */
const USER_PATTERN = `^(${CALLER_ME}|${UUID_FORMS})$`

/* The issue for a value of a USER_PATTERN property that matches neither. */
const NOT_A_USER = `Invalid user id: expected a uuid, or "${CALLER_ME}" for yourself`

/* A task date or week start, or null to clear it. */
const NULLABLE_DATE: SchemaProp = {
  anyOf: [{ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, { type: 'null' }],
}

type ToolDef<Marks = typeof READS | ReturnType<typeof writes>> = {
  name: string
  title: string
  description: string
  inputSchema: {
    type: string
    $schema: string
    properties: Record<string, SchemaProp>
    required?: string[]
    additionalProperties?: boolean
  }
  annotations: Marks
}

/** The principal, the credential row that authenticated the request (for
 *  get_me and delete_task) and the arguments a tool's `run` receives. */
type ToolInput = Principal & {
  credential: EventOwner
  args: Record<string, unknown>
}

type McpEntry = MachineEntry<ToolInput, string>

/** One MCP tool. `run` answers the result text, already stringified. A read
 * tool's def carries READS and a write tool's `writes(…)`, so its
 * readOnlyHint follows the `access` flag the scope check uses. */
type McpTool =
  | (Extract<McpEntry, { access: 'read' }> & { def: ToolDef<typeof READS> })
  | (Extract<McpEntry, { access: 'write' }> & { def: ToolDef<ReturnType<typeof writes>> })

export const TOOLS: McpTool[] = [
  {
    access: 'read',
    def: {
      name: 'get_me',
      title: 'Who am I',
      description:
        'Your own user, your organization\'s settings (calendar, upload limit, who may create projects), whether billing has paused changes, and this credential\'s kind and access (`read` or `write`). Call it when you need one of these, such as your user id, the first day of the week (`organization.week_start`, 0 Sunday to 6 Saturday) or whether you can make changes. Your own tasks need no call first, because list_tasks takes "me". For a person with personal agents or one of those agents, `personal_agents` lists their active agents by id and name for mentions. A personal agent also gets `user.personal_owner_id`, `user.personal_owner_name` and `user.picture` with the version needed by `set_my_picture`.',
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {},
      },
      annotations: READS,
    },
    run: (r, { callerId, access, credential }) =>
      r.runQuery(internal.machine.mcp.getMe, { callerId, access, credential }),
  },
  {
    access: 'write',
    def: {
      name: 'set_my_picture',
      title: 'Set my picture',
      description:
        'Change your own picture. Only an active personal agent with write access in a writable organization can do this. Read `user.picture.version` with `get_me` first. Send `expected_version` and either `portrait` (a robot number or null to reset) or both `image_base64` and `content_type`. Returns `picture` with its kind, portrait number or null, and version.',
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          expected_version: {
            type: 'string',
            minLength: 1,
            description:
              'Copy `user.picture.version` from `get_me`. If the picture changed, read it again before deciding whether to replace it.',
          },
          portrait: {
            description: `Send null for the default picture or choose a robot by number. ${portraitNames.map((name, i) => `${i + 1} ${name}`).join(', ')}.`,
            anyOf: [
              { type: 'integer', minimum: 1, maximum: AGENT_PORTRAIT_COUNT },
              { type: 'null' },
            ],
          },
          image_base64: {
            type: 'string',
            minLength: 1,
            maxLength: 4 * Math.ceil((LIMITS.agentPictureSize.max * 1024) / 3),
            description: `A still PNG, JPEG or WebP, at most ${LIMITS.agentPictureSize.max} KiB before encoding and ${LIMITS.agentPictureEdge.max} pixels per side. Use standard base64 with padding when needed, without a data URL prefix or whitespace.`,
          },
          content_type: {
            type: 'string',
            enum: ['image/png', 'image/jpeg', 'image/webp'],
            description: 'The exact media type of the image in `image_base64`.',
          },
        },
        required: ['expected_version'],
        additionalProperties: false,
      },
      annotations: writes({ destructive: true, idempotent: true }),
    },
    run: async (r, { callerId, access, args }) =>
      toolText(
        await r.runAction(internal.machine.agentPictures.setMyPicture, {
          callerId,
          access,
          input: args,
        }),
      ),
  },
  {
    access: 'read',
    def: {
      name: 'list_teams',
      title: 'List teams',
      description: `Teams in your organization, each as \`id\`, \`name\` and \`member_count\`, the number of its members, null for a moment while Qivo counts them. One page of teams in name order, ignoring case and accents. \`search\` keeps teams whose name holds every word of it, in any order. The answer is \`{next_cursor, teams}\`; pass \`next_cursor\` back as \`cursor\`, with the same \`search\`, until it is null, because a page may hold fewer than \`limit\` teams (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listTeams.max}), even none. \`offset\` is refused unless 0. \`list_team_members\` lists a team's members. Teams group users for sharing and administration. Projects have no owning team; membership grants access only when a team is explicitly assigned permission.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          search: {
            type: 'string',
            maxLength: LIMITS.search.max,
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listTeams.min,
            maximum: LIMITS.listTeams.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listTeams, {
        callerId,
        access,
        ...(args as {
          search?: string
          limit?: number
          offset?: number
          cursor?: string
        }),
      }),
  },
  {
    access: 'read',
    def: {
      name: 'list_team_members',
      title: 'List team members',
      description: `The members of team \`team_id\` (from list_teams), each as \`id\`, \`name\` and \`leader\`, one page in name order, ignoring case and accents, with the team as \`{id, name, member_count}\`. \`leader\` is true for a member who leads the team; only organization admins and Standard users do. \`search\` keeps members whose name holds every word of it, in any order; \`member_count\` stays the whole team's. A member renamed a moment ago can sort and match by the earlier name for a moment, so a search by the new name can miss them until then. Right after someone is removed from the organization, \`member_count\` can count them for a moment while the members listed no longer do. The answer is \`{next_cursor, team, members}\`; pass \`next_cursor\` back as \`cursor\`, with the same \`team_id\` and \`search\`, until it is null, because a page may hold fewer than \`limit\` members (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listTeamMembers.max}), even none. \`offset\` is refused unless 0.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          team_id: {
            type: 'string',
          },
          search: {
            type: 'string',
            maxLength: LIMITS.search.max,
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listTeamMembers.min,
            maximum: LIMITS.listTeamMembers.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
        required: ['team_id'],
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listTeamMembers, {
        callerId,
        access,
        ...(args as {
          team_id: string
          search?: string
          limit?: number
          offset?: number
          cursor?: string
        }),
      }),
  },
  {
    access: 'read',
    def: {
      name: 'list_projects',
      title: 'List projects',
      description: `Projects you can see, one page at a time in tree order: each top-level project by key, followed by its sub-projects you can see by key. type "meta" projects are products with sub-projects (parent_id); both project types are controlled by a lead and have no owning team. \`num\` is the durable per-org project number (usable as a ref). \`access.write\` says whether you may create and change tasks in that project. Active projects by default; \`archived: true\` lists the archived ones instead, an archived sub-project of an active project at its parent's place without the parent. \`search\` keeps projects whose own name holds every word of it, in any order, ignoring case and accents, or whose key it is; it does not bring a match's sub-projects along. The answer is \`{next_cursor, projects}\`; pass \`next_cursor\` back as \`cursor\`, with the same \`archived\` and \`search\`, until it is null, because a page may hold fewer than \`limit\` projects (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listProjects.max}), even none. \`offset\` is refused unless 0. An archived project is one that has been put away, keeps everything it had, takes no new tasks, and does not appear in \`list_tasks\` unless you name it.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          archived: {
            type: 'boolean',
          },
          search: {
            type: 'string',
            maxLength: LIMITS.search.max,
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listProjects.min,
            maximum: LIMITS.listProjects.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listProjects, {
        callerId,
        access,
        ...(args as {
          archived?: boolean
          search?: string
          limit?: number
          offset?: number
          cursor?: string
        }),
      }),
  },
  {
    access: 'read',
    def: {
      name: 'list_users',
      title: 'List users',
      description: `People and organization agents, one page in name order, ignoring case and accents. For personal agents, use \`get_me\`. \`search\` keeps users whose name holds every word of it, in any order. The answer is \`{next_cursor, users}\`; pass \`next_cursor\` back as \`cursor\`, with the same \`search\`, until it is null, because a page may hold fewer than \`limit\` users (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listUsers.max}), even none. \`offset\` is refused unless 0. A user missing from the pages you have read is not gone until \`next_cursor\` is null. Check assignment eligibility with \`list_project_users\` for the destination project and select a row with \`assignable: true\`. \`kind\` is "person" or "agent", and organization agents use the API. An assignee must be active and have effective User or Lead access to the destination project. Users with Viewer access cannot be assigned work, including when their organization role is "user" or "guest". Reporters may be inactive or viewers when they can see the project. \`plannable_hours\` is the whole hours per week they have for planned project work, the work week minus meetings and other overhead. It is what the planner divides by, so plan someone at most that many hours in a week, and remember the week is shared across every project they work on, not just yours. It is null for organization agents, which have no weekly limit. Work delegated to a personal agent still counts against its human owner.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          search: {
            type: 'string',
            maxLength: LIMITS.search.max,
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listUsers.min,
            maximum: LIMITS.listUsers.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listUsers, {
        callerId,
        access,
        ...(args as {
          search?: string
          limit?: number
          offset?: number
          cursor?: string
        }),
      }),
  },
  {
    access: 'read',
    def: {
      name: 'list_project_users',
      title: 'List project users',
      description: `People and organization agents who can see a destination project, one page in name order, ignoring case and accents. \`project\` accepts a project number, a key like ENC, or a uuid and must be visible to your account. Every row is a real Qivo profile; \`assignable\` is true only when that user is active and has effective User or Lead access to the project. Any returned id may be a reporter_id, including an inactive user or viewer. For assignee_id or reviewer_id, choose a row with \`assignable: true\`. If you are an assignable person, you may also delegate either role to your own personal agents from \`get_me\`. The answer is \`{next_cursor, users}\`; pass \`next_cursor\` back as \`cursor\`, with the same \`project\`, until it is null, because a page may hold fewer than \`limit\` users (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listProjectUsers.max}), even none. A user missing from the pages you have read is not ineligible until \`next_cursor\` is null. \`offset\` is refused unless 0.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          project: {
            type: 'string',
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listProjectUsers.min,
            maximum: LIMITS.listProjectUsers.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
        required: ['project'],
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listProjectUsers, {
        callerId,
        access,
        ...(args as { project: string; limit?: number; offset?: number; cursor?: string }),
      }),
  },
  {
    access: 'write',
    def: {
      name: 'update_user',
      title: 'Update user',
      description:
        `Set how many hours a week someone can be planned for, as a WHOLE number of hours from ${LIMITS.plannableHours.min} to ${LIMITS.plannableHours.max}. Allowed for an organization admin, or a leader of a team that user belongs to, and nobody else, your own account included; the database decides, so a refusal here is the same refusal the app would give. An AGENT has no plannable week and cannot be given one (its capacity is unbounded), so this tool applies to people only. ` +
        EXPECTED_SENTENCE,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          user_id: {
            type: 'string',
            format: 'uuid',
            pattern: UUID_PATTERN,
          },
          plannable_hours: {
            type: 'integer',
            minimum: LIMITS.plannableHours.min,
            maximum: LIMITS.plannableHours.max,
          },
          expected: expectedSchema(PLANNABLE_FIELDS),
        },
        required: ['user_id', 'plannable_hours'],
      },
      annotations: writes({ destructive: true, idempotent: true }),
    },
    run: (r, { callerId, access, args }) => {
      const { expected, ...rest } = args as {
        user_id: string
        plannable_hours: number
        expected?: unknown
      }
      return r.runMutation(internal.machine.mcp.updateUser, {
        callerId,
        access,
        ...rest,
        expected: parseExpected(PLANNABLE_FIELDS, expected, sentKeys(PLANNABLE_FIELDS, rest)),
      })
    },
  },
  {
    access: 'read',
    def: {
      name: 'list_tasks',
      title: 'List tasks',
      description: `Tasks you can see, optionally filtered, oldest first by creation. \`assignee_id\` and \`owner_id\` take a user id, or \`me\` for yourself, so \`assignee_id: "me"\` lists the tasks assigned to you. A person and their personal agents see delegated roles under the active agent's name and id. Filters and search use those values. Other callers see the person. Each row leaves out the task's \`description\` unless you pass \`include_description: true\`, and \`get_task\` gives one task's full text. \`is_group: true\` identifies a parent whose stored status is dormant; status filters exclude groups. Every task identifies its reporter (\`reporter_id\`, \`reporter_name\`), assignee (\`assignee_id\`, \`assignee_name\`) and reviewer (\`reviewer_id\`, \`reviewer_name\`); \`owner_id\` is the reviewer for a task in \`review\` with a reviewer and no subtasks, otherwise the assignee. A group's \`progress\` counts the done and total tasks without subtasks under it, \`delay\` is the app's projected delay when the task's project tracks it, \`unavailable\` where the page could not read the owner's other work (get_task reads it for one task), and \`last_comment_at\` is when a task was last commented on. \`project\` accepts a project number, a key like ENC, or a uuid; a meta project includes its sub-projects. \`status\` takes one status or a list. \`search\` matches every whitespace-separated fragment across task ID, title, description, status, priority, assignee name and label names, case-insensitively and in any order. The answer is \`{next_cursor, tasks}\`; pass \`next_cursor\` back as \`cursor\` until it is null, because a page may hold fewer than \`limit\` tasks (${MCP_TASK_PAGE_SIZE} by default, at most ${LIMITS.listTasks.max}), even none. \`offset\` is refused unless 0. Active tasks only by default. \`archived: true\` lists archived tasks instead, most recently archived first, and needs \`project\`, which then includes all its sub-projects you can read, archived ones too; to cover them all, name each top-level project that \`list_projects\` pages, with and without \`archived: true\`. Tasks in an ARCHIVED PROJECT are left out of active lists unless \`project\` names that project. Archiving a project and archiving a task are separate things, and only the second has a flag here.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          project: {
            type: 'string',
          },
          status: {
            anyOf: [
              {
                type: 'string',
                enum: ['backlog', 'todo', 'progress', 'review', 'done'],
              },
              {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['backlog', 'todo', 'progress', 'review', 'done'],
                },
                minItems: 1,
              },
            ],
          },
          priority: {
            type: 'string',
            enum: ['urgent', 'high', 'medium', 'low'],
          },
          assignee_id: {
            description: "The assignee's user id, or `me` for yourself.",
            type: 'string',
            pattern: USER_PATTERN,
          },
          owner_id: {
            description: "The owner's user id, or `me` for yourself.",
            type: 'string',
            pattern: USER_PATTERN,
          },
          search: {
            type: 'string',
            maxLength: LIMITS.search.max,
          },
          archived: {
            type: 'boolean',
          },
          include_description: {
            type: 'boolean',
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listTasks.min,
            maximum: LIMITS.listTasks.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listIssues, {
        callerId,
        access,
        today: utcToday(),
        ...(args as {
          project?: string
          status?: Doc<'issues'>['status'] | Doc<'issues'>['status'][]
          priority?: Doc<'issues'>['priority']
          assignee_id?: string
          owner_id?: string
          search?: string
          archived?: boolean
          include_description?: boolean
          limit?: number
          offset?: number
          cursor?: string
        }),
      }),
  },
  {
    access: 'read',
    def: {
      name: 'get_task',
      title: 'Get task',
      description:
        "One task with its full description, its labels, whether you follow it (`following`), and the first 50 of each of its subtasks, links, followers and attachments (with 10-minute download links), each list with its cursor before it (`subtasks_next_cursor`, `links_next_cursor`, `followers_next_cursor`, `attachments_next_cursor`), null when the list ends there; pass a cursor to list_task_related for the rest. For a group (`is_group: true`, whose stored status is dormant) it has `group_remaining_hours`, which, like `progress`, covers the whole subtree, not the first page. Includes reporter (`reporter_id`, `reporter_name`), assignee (`assignee_id`, `assignee_name`) and reviewer (`reviewer_id`, `reviewer_name`); `owner_id` is the reviewer for a task in `review` with a reviewer and no subtasks, otherwise the assignee. A person and their personal agents see delegated roles under the active agent's name and id. Other callers see the person. `parent_id` names the task's parent, which is in the task's own sub-project, or is null for a task without one. `ref` is a task ID like QN-482 (bare 482 works too) or a uuid. Task IDs are org-wide, permanent, and survive moves. Resolves archived tasks too (archived_at is non-null on them). It also has `progress` for a group, `delay` (the projected delay when its project tracks it; its `status` `ok`, `behind` or `late` is what the app names On track, Behind plan and Late, and it is `unavailable` when the owner's other open work is too large to read in one request) and `last_comment_at`.",
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          ref: {
            type: 'string',
          },
        },
        required: ['ref'],
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.getIssue, {
        callerId,
        access,
        today: utcToday(),
        ...(args as { ref: string }),
      }),
  },
  TASK_RELATED_TOOL,
  {
    access: 'read',
    def: {
      name: 'list_comments',
      title: 'List comments',
      description: `The newest comments on a task, oldest first. When a personal agent wrote or edited a comment, the row identifies both the agent and its human owner. \`ref\` is a task ID like QN-482 (bare 482 works too) or a uuid. \`limit\` caps how many (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listComments.max}), and long comments can make a page shorter. To read further back, pass the first comment's \`id\` as \`before\`. An empty list means there are no earlier comments.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          ref: {
            type: 'string',
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listComments.min,
            maximum: LIMITS.listComments.max,
          },
          before: {
            type: 'string',
          },
        },
        required: ['ref'],
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listComments, {
        callerId,
        access,
        ...(args as { ref: string; limit?: number; before?: string }),
      }),
  },
  {
    access: 'write',
    def: {
      name: 'add_comment',
      title: 'Add comment',
      description: `Comment on a task's discussion thread, as yourself. \`ref\` is a task ID like QN-482 (bare 482 works too) or a uuid; \`body\` is markdown. Commenting does not change the task itself. A task holds at most ${grouped(LIMITS.comments.max)} comments, and you can post at most ${LIMITS.commentRate.max} on one task in any 60 seconds; a refusal says how long to wait.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          ref: {
            type: 'string',
          },
          body: {
            description:
              'Markdown. A mention is written as `@[Name](user:<user id>)`; a plain @name, or a mention inside a code span or a fenced block, is only text. Use the ids in `personal_agents` from `get_me` to mention personal agents.',
            type: 'string',
            minLength: 1,
            maxLength: LIMITS.comment.max,
          },
        },
        required: ['ref', 'body'],
      },
      annotations: writes({ destructive: false, idempotent: false }),
    },
    run: (r, { callerId, access, args }) =>
      r.runMutation(internal.machine.mcp.addComment, {
        callerId,
        access,
        ...(args as { ref: string; body: string }),
      }),
  },
  {
    access: 'write',
    def: {
      name: 'create_task',
      title: 'Create task',
      description: `Create a task in a sub-project you can write to. \`project\` is a project number, a key like ENC, or a uuid; when it names a type "meta" project, \`sub_project\` must name one of ITS sub-projects. A task is never created under another project's sub-project (create it in the right project, or move it later with update_task). \`parent\` (a task ref) makes it a subtask of that task; the parent must be in the same sub-project, becomes a group and loses its own \`remaining_hours\`. A task has one level of subtasks, at most ${LIMITS.subtasks.max} active ones (archived subtasks do not count): the parent cannot be a subtask itself, nor have ${LIMITS.subtasks.max} active subtasks already. \`start_week\` and \`end_week\` plan it as week starts in YYYY-MM-DD, both or neither. Description is markdown. \`reporter_id\` attributes the task to a real Qivo user who can see the destination project; omit it to use your authenticated user or, for a personal agent, its human owner. A personal agent cannot be the reporter. Null is not accepted, and the reporter cannot be changed after creation. A non-null \`assignee_id\` must name an active Qivo user with effective User or Lead access to the destination project. Select a row with \`assignable: true\` from \`list_project_users\`. If you are an assignable person, you can also delegate either role to an id from \`personal_agents\` in \`get_me\`. Agents cannot assign a personal agent, even themselves. \`reviewer_id\` follows the same rule as \`assignee_id\` including delegation. Null clears it. A task with subtasks takes no reviewer. A task that enters \`review\`, created there or moved there, gets its project's review time as \`remaining_hours\` (${DEFAULT_REVIEW_HOURS} hours unless the project sets another) unless the same call sends a non-null \`remaining_hours\`; leaving \`review\` keeps whatever is left.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          project: {
            type: 'string',
          },
          sub_project: {
            type: 'string',
          },
          parent: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
          },
          title: {
            type: 'string',
            minLength: 1,
            maxLength: LIMITS.title.max,
          },
          description: {
            type: 'string',
            maxLength: LIMITS.description.max,
          },
          status: {
            type: 'string',
            enum: ['backlog', 'todo', 'progress', 'review', 'done'],
          },
          priority: {
            type: 'string',
            enum: ['urgent', 'high', 'medium', 'low'],
          },
          assignee_id: {
            description: 'A user id, or `me` for yourself; null for none.',
            anyOf: [
              {
                type: 'string',
                pattern: USER_PATTERN,
              },
              {
                type: 'null',
              },
            ],
          },
          reviewer_id: {
            description: 'A user id, or `me` for yourself; null for none.',
            anyOf: [
              {
                type: 'string',
                pattern: USER_PATTERN,
              },
              {
                type: 'null',
              },
            ],
          },
          reporter_id: {
            description:
              'A user from list_project_users. Defaults to the authenticated user or, for a personal agent, its human owner. Cannot be changed after creation.',
            type: 'string',
            format: 'uuid',
            pattern: UUID_PATTERN,
          },
          start_week: NULLABLE_DATE,
          end_week: NULLABLE_DATE,
          due_date: {
            anyOf: [
              {
                type: 'string',
                pattern: '^\\d{4}-\\d{2}-\\d{2}$',
              },
              {
                type: 'null',
              },
            ],
          },
          remaining_hours: {
            anyOf: [
              {
                type: 'number',
                minimum: LIMITS.remainingHours.min,
                maximum: LIMITS.remainingHours.max,
              },
              {
                type: 'null',
              },
            ],
          },
          paused: {
            type: 'boolean',
          },
          archived: {
            type: 'boolean',
          },
        },
        required: ['project', 'title'],
      },
      annotations: writes({ destructive: true, idempotent: false }),
    },
    run: (r, { callerId, access, args }) =>
      r.runMutation(internal.machine.mcp.createIssue, {
        callerId,
        access,
        ...(args as {
          project: string
          sub_project?: string
          parent?: string | null
          title: string
          description?: string
          status?: Doc<'issues'>['status']
          priority?: Doc<'issues'>['priority']
          assignee_id?: string | null
          reviewer_id?: string | null
          reporter_id?: string
          start_week?: string | null
          end_week?: string | null
          due_date?: string | null
          remaining_hours?: number | null
          paused?: boolean
          archived?: boolean
        }),
      }),
  },
  {
    access: 'write',
    def: {
      name: 'update_task',
      title: 'Update task',
      description:
        `Patch fields on a task in a project you can write to. \`ref\` is a task ID like QN-482 (bare 482 works too) or a uuid. Omitted fields stay unchanged. A task with subtasks is a group. Its stored status and dates are dormant, and \`status\`, \`start_week\` and \`end_week\` cannot be changed until its last active subtask is removed. The reporter is set at creation and cannot be changed or cleared. A non-null \`assignee_id\` must name an active Qivo user with effective User or Lead access to the task's project, or to the destination when the call also moves the task; use \`list_project_users\` for that project and select a row with \`assignable: true\`. An assignable person may also delegate either role to an id from \`personal_agents\` in \`get_me\`, or take it back with \`me\`. Agents cannot assign a personal agent, even themselves. Omit unchanged roles. Sending the current human or organization agent again skips the eligibility check. A move checks the assignee and the reviewer it keeps against the destination. \`archived: true/false\` archives / restores the task (archiving carries its subtasks along; restoring surfaces its parents, and a subtask whose parent already has ${LIMITS.subtasks.max} active subtasks comes back without it); \`archive_reason\` with \`archived: true\` posts the reason as a comment, so the comment limits of add_comment apply to it, and a refused reason archives nothing. \`reviewer_id\` follows the same rule as \`assignee_id\` including delegation. Null clears it. A task with subtasks takes no reviewer. \`project\` and \`sub_project\` move the task, named as in create_task; a move carries its subtasks along, and a subtask that moves must leave its parent in the same call (\`parent\` null, or a task in the destination sub-project). \`parent\` (a task ref) makes it a subtask, null detaches it; a task with subtasks cannot get a parent, and the parent follows create_task's rules. \`add_labels\` and \`remove_labels\` take label ids or names, at most ${LIMITS.taskLabelRefs.max} in each. A task that enters \`review\`, created there or moved there, gets its project's review time as \`remaining_hours\` (${DEFAULT_REVIEW_HOURS} hours unless the project sets another) unless the same call sends a non-null \`remaining_hours\`; leaving \`review\` keeps whatever is left. ` +
        EXPECTED_SENTENCE +
        ' Its keys are the fields as get_task reads them: `parent_id` for `parent`, and `project_id` for a move.',
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          ref: {
            type: 'string',
          },
          title: {
            type: 'string',
            minLength: 1,
            maxLength: LIMITS.title.max,
          },
          description: {
            type: 'string',
            maxLength: LIMITS.description.max,
          },
          status: {
            type: 'string',
            enum: ['backlog', 'todo', 'progress', 'review', 'done'],
          },
          priority: {
            type: 'string',
            enum: ['urgent', 'high', 'medium', 'low'],
          },
          assignee_id: {
            description: 'A user id, or `me` for yourself; null for none.',
            anyOf: [
              {
                type: 'string',
                pattern: USER_PATTERN,
              },
              {
                type: 'null',
              },
            ],
          },
          reviewer_id: {
            description: 'A user id, or `me` for yourself; null for none.',
            anyOf: [
              {
                type: 'string',
                pattern: USER_PATTERN,
              },
              {
                type: 'null',
              },
            ],
          },
          due_date: {
            anyOf: [
              {
                type: 'string',
                pattern: '^\\d{4}-\\d{2}-\\d{2}$',
              },
              {
                type: 'null',
              },
            ],
          },
          start_week: NULLABLE_DATE,
          end_week: NULLABLE_DATE,
          remaining_hours: {
            anyOf: [
              {
                type: 'number',
                minimum: LIMITS.remainingHours.min,
                maximum: LIMITS.remainingHours.max,
              },
              {
                type: 'null',
              },
            ],
          },
          paused: {
            type: 'boolean',
          },
          archived: {
            type: 'boolean',
          },
          archive_reason: {
            type: 'string',
            maxLength: LIMITS.archiveReason.max,
          },
          project: {
            type: 'string',
          },
          sub_project: {
            type: 'string',
          },
          parent: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
          },
          add_labels: {
            type: 'array',
            items: { type: 'string' },
            maxItems: LIMITS.taskLabelRefs.max,
          },
          remove_labels: {
            type: 'array',
            items: { type: 'string' },
            maxItems: LIMITS.taskLabelRefs.max,
          },
          expected: expectedSchema(TASK_FIELDS),
        },
        required: ['ref'],
      },
      annotations: writes({ destructive: true, idempotent: false }),
    },
    run: (r, { callerId, access, args }) => {
      const { expected, ...rest } = args as {
        expected?: unknown
        add_labels?: string[]
        remove_labels?: string[]
      }
      checkLabelRefs({ add: rest.add_labels ?? [], remove: rest.remove_labels ?? [] })
      return r.runMutation(internal.machine.mcp.updateIssue, {
        callerId,
        access,
        expected: parseExpected(TASK_FIELDS, expected, taskSentKeys(rest)),
        ...(rest as {
          ref: string
          title?: string
          description?: string
          status?: Doc<'issues'>['status']
          priority?: Doc<'issues'>['priority']
          assignee_id?: string | null
          reviewer_id?: string | null
          due_date?: string | null
          start_week?: string | null
          end_week?: string | null
          remaining_hours?: number | null
          paused?: boolean
          archived?: boolean
          archive_reason?: string
          project?: string
          sub_project?: string
          parent?: string | null
          add_labels?: string[]
          remove_labels?: string[]
        }),
      })
    },
  },
  {
    access: 'write',
    def: {
      name: 'delete_task',
      title: 'Delete task',
      description:
        'Move a task to Deleted items, where a person can restore it in the app. Its subtasks are not deleted but become top-level tasks, and restoring the task does not bring them back under it. `ref` is a task ID like QN-482 (bare 482 works too) or a uuid.',
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          ref: {
            type: 'string',
          },
        },
        required: ['ref'],
      },
      annotations: writes({ destructive: true, idempotent: true }),
    },
    run: (r, { callerId, access, credential, args }) =>
      r.runMutation(internal.machine.mcp.deleteIssue, {
        callerId,
        access,
        ...(args as { ref: string }),
        credential,
      }),
  },
  {
    access: 'write',
    def: {
      name: 'set_task_link',
      title: 'Link tasks',
      description:
        'Link two tasks, or with `linked: false` remove the link. `kind` is as seen from `ref`: `blocks`, `blocked_by` or `relates`. Two tasks share at most one link. Needs sight of both tasks and User or Lead access to the project of either; get_task lists the first links, and list_task_related the rest.',
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          ref: {
            type: 'string',
          },
          other: {
            type: 'string',
          },
          kind: {
            type: 'string',
            enum: ['blocks', 'blocked_by', 'relates'],
          },
          linked: {
            type: 'boolean',
          },
        },
        required: ['ref', 'other', 'kind', 'linked'],
      },
      annotations: writes({ destructive: true, idempotent: true }),
    },
    run: (r, { callerId, access, args }) =>
      r.runMutation(internal.machine.mcp.setTaskLink, {
        callerId,
        access,
        ...(args as { ref: string; other: string; kind: TaskLinkKind; linked: boolean }),
      }),
  },
  {
    access: 'read',
    def: {
      name: 'list_labels',
      title: 'List labels',
      description: `Your organization's labels, as id, name and color, one page in name order, ignoring case, compared by UTF-8 bytes, so a name that starts with an accented letter comes after z. \`search\` keeps labels whose name holds every word of it, in any order, ignoring case and accents. The answer is \`{next_cursor, labels}\`; pass \`next_cursor\` back as \`cursor\`, with the same \`search\`, until it is null, because a page may hold fewer than \`limit\` labels (${DEFAULT_PAGE_SIZE} by default, at most ${LIMITS.listLabels.max}), even none. \`offset\` is refused unless 0. update_task adds and removes them by id or name.`,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          search: {
            type: 'string',
            maxLength: LIMITS.search.max,
          },
          limit: {
            type: 'integer',
            minimum: LIMITS.listLabels.min,
            maximum: LIMITS.listLabels.max,
          },
          offset: {
            type: 'integer',
            minimum: 0,
            maximum: 0,
          },
          cursor: {
            type: 'string',
            minLength: 1,
          },
        },
      },
      annotations: READS,
    },
    run: (r, { callerId, access, args }) =>
      r.runQuery(internal.machine.mcp.listLabels, {
        callerId,
        access,
        ...(args as {
          search?: string
          limit?: number
          offset?: number
          cursor?: string
        }),
      }),
  },
  {
    access: 'write',
    def: {
      name: 'set_label',
      title: 'Set label',
      description:
        'Without `label`, create a label from `name` and `color` (#rrggbb); an organization admin may, and so may a Standard user (organization role "user") with User or Lead access to a top-level project. With `label` (an id or name), rename or recolor it; only organization admins may. ' +
        EXPECTED_SENTENCE,
      inputSchema: {
        type: 'object',
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        properties: {
          label: {
            type: 'string',
          },
          name: {
            type: 'string',
            maxLength: LIMITS.labelName.max,
          },
          color: {
            type: 'string',
          },
          expected: expectedSchema(LABEL_FIELDS),
        },
      },
      annotations: writes({ destructive: true, idempotent: true }),
    },
    run: (r, { callerId, access, args }) => {
      const { expected, ...rest } = args as {
        label?: string
        name?: string
        color?: string
        expected?: unknown
      }
      if (rest.label === undefined && expected !== undefined) {
        throw badRequest(createExpectedSentence('label'))
      }
      return r.runMutation(internal.machine.mcp.setLabel, {
        callerId,
        access,
        ...rest,
        expected: parseExpected(LABEL_FIELDS, expected, sentKeys(LABEL_FIELDS, rest)),
      })
    },
  },
  ...RECORD_TOOLS,
  ...DISCUSSION_TOOLS,
  ...PROJECT_TOOLS,
  ...TEAM_TOOLS,
]

const TOOL_DEFS = TOOLS.map(({ def }) => ({
  ...def,
  annotations: { title: def.title, ...def.annotations },
}))
const TOOL_INDEX = new Map(TOOLS.map((t) => [t.def.name, t]))

/* ------------------------------------------------------------ wire shells */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate',
}

const SERVER_INFO = { name: 'qivo', version: '1.0.0' }
const SERVER_INFO_WITH_ICON = { ...SERVER_INFO, icons: [SERVER_ICON] }
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo'
const SERVER_META = { [META_SERVER_INFO]: SERVER_INFO }
const DISCOVERY_META = { [META_SERVER_INFO]: SERVER_INFO_WITH_ICON }
const META_PV = 'io.modelcontextprotocol/protocolVersion'
const META_CAPS = 'io.modelcontextprotocol/clientCapabilities'
const MODERN_VERSION = '2026-07-28'
/* The SDK's legacy revisions: a supported requested version is echoed,
 * anything else answers the latest legacy revision. 2025-03-26 is the one
 * uncaptured member (the shipped revision between the two captured ones). */
const LEGACY_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
const LEGACY_FALLBACK = '2025-11-25'
const CACHE_HINTS = { ttlMs: 3600000, cacheScope: 'private' }
/* The `instructions` of the initialize and server/discover answers, which
 * clients hand to the model. Codex shows only the first line, cut at 250
 * characters, until the tools load, and Claude Code cuts the text at 4,096. */
const INSTRUCTIONS = [
  'Qivo plans work as projects, sub-projects and tasks. For tasks assigned to you, call list_tasks with assignee_id "me". Add status ["todo","progress","review"] to keep only current tasks.',
  '- owner_id "me" with that status lists what is yours to act on now, reviews included. You need no get_me call and no project for either, and "me" is the user this credential acts as.',
  '- The statuses are backlog, todo, progress, review and done, which the app names Backlog, To Do, In Progress, In Review and Done. Without status, a list also holds Backlog and Done tasks and groups, the tasks that have subtasks.',
  '- To find a task by its words, call list_tasks with search. It searches every project you can read that is not archived, and project narrows it to one.',
  '- A task ref is a key such as QN-482, its number or its uuid. A project ref is its number, key or uuid.',
  '- A list that answers next_cursor holds one page. Pass next_cursor back as cursor, with the same other arguments, until it is null. A page can hold fewer rows than limit, even none.',
  '- list_tasks rows leave out the description unless the call sends include_description: true. get_task reads one task with its description.',
  "- get_me answers your user id, your organization's settings, such as the first day of its week, and whether this credential can make changes. Call it when you need one of those or the ids of your personal agents for mentions.",
  '- A read-only credential has every tool that changes data refused. Tell the person instead of retrying. A personal token or an OAuth connection cannot gain access later, so making changes takes a new token created with Allow changes, or a new connection approved with it. An organization agent key can make changes once an organization admin makes its agent an active Standard user.',
  '- A refusal that says the request changed nothing and to send it again is safe to send again unchanged. A refusal that says a field changed since you read it means the record changed after your read, so read it again before you decide.',
  '',
  "For Qivo tasks in chat, the user's scope, format and order override these defaults. Answer directly. One sentence suffices for a single fact. For plain text, omit Markdown and code fences.",
  "- Link only the task key to its returned URL in Markdown when available. Otherwise show the key. Keep titles in their original wording and language. Use Qivo's status and priority names. Show Paused separately.",
  '- For lists, prefer one compact table with Task (key and title), Project (sub-project name), Status, Priority and Due date. Omit empty columns and state shared values once above it.',
  '- For open work, put overdue tasks first. Within each set, sort by priority (Urgent, High, Medium, Low), then earliest due date, undated last. Group by sub-project and indent subtasks under listed parents when helpful and consistent with that order.',
  '- Use organization.date_format from get_me when known. Highlight unfinished tasks with due_date before today as Overdue. Keep delay.status separate. Late can mean a projected miss.',
  '- When listing your assignments and reviews together, add a "Your role" column. Distinguish Assigned to you from Waiting on your review (In Review with you as reviewer). Count each task once.',
  '- For groups (is_group: true), ignore stored status, pause and reviewer. Show progress.done / progress.total in place of status, or Completion unknown if progress.partial is true. Use group_remaining_hours, available only from get_task.',
  '- For a task overview, head it with the linked key and title. Include status or progress, priority, assignee, reviewer, project, dates, remaining hours, description and subtasks where available. Omit empty fields, internal IDs and technical metadata. Keep zero hours.',
  '- Say when results are incomplete or summarized. Do not silently truncate lists or rank a partial list as complete.',
  '- After creating or updating a task, verify it with get_task, link it and briefly summarize the confirmed change.',
].join('\n')

const withCors = (extra: Record<string, string>): Headers => new Headers({ ...CORS, ...extra })

const jsonRes = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: withCors({ 'Content-Type': 'application/json' }),
  })

/* One legacy SSE frame — exactly `event: message\ndata: <json>\n\n` (the
 * captured frames end in two newline bytes, nothing more). */
const sseRes = (status: number, payload: unknown): Response =>
  new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
    status,
    headers: withCors({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
    }),
  })

/* 202 acknowledges a notification: NO body and NO content-type — an
 * empty-string body is a spec violation some clients choke on. */
const ack202 = (): Response => new Response(null, { status: 202, headers: withCors({}) })

const INVALID_MESSAGE = {
  jsonrpc: '2.0',
  error: { code: -32600, message: 'Bad Request: the request body is not a valid JSON-RPC message' },
  id: null,
}

/* The 413 body for a request over BODY_MAX_BYTES (shared.ts readBody), in
 * INVALID_MESSAGE's form. */
const TOO_LARGE = {
  jsonrpc: '2.0',
  error: { code: -32600, message: `Bad Request: ${LIMITS.requestBody.refusal}` },
  id: null,
}

/* The 400 body for a request whose bytes are not UTF-8, which MCP requires
 * of every JSON-RPC message. Without it, readBody's replacement characters
 * would reach the tools, and attach_text_file would store them. */
const NOT_UTF8 = {
  jsonrpc: '2.0',
  error: { code: -32700, message: 'Parse error: the request body is not UTF-8' },
  id: null,
}

/* The captured -32603 body for a params-less legacy initialize: a
 * pretty-printed zod issue array AS the message string. */
const LEGACY_INIT_NO_PARAMS = JSON.stringify(
  [
    {
      expected: 'object',
      code: 'invalid_type',
      path: ['params'],
      message: 'Invalid input: expected object, received undefined',
    },
  ],
  null,
  2,
)

/* ------------------------------------------- zod-v4-flavored arg validation
 * The deployed surface validated tools/call arguments with zod@4; violations
 * became isError results prefixed `Input validation error: Invalid arguments
 * for tool <name>: `. Only the wrong-primitive-type message is byte-pinned by
 * the capture (`limit: Invalid input: expected number, received string`); the
 * other messages follow zod v4's grammar as closely as hand-rolling allows.
 * The schemas publish their lengths and ranges for clients, from the limits
 * registry (lib/limits.ts), but validation leaves them to the server, which
 * trims text first and answers each limit's own sentence, as REST does.
 * A tool that takes arguments refuses one its schema does not know, as zod's
 * strict objects do, so a misspelled argument never changes what a call does.
 * An immutable reporter on update_task is refused with its own sentence.
 * Null satisfies only the anyOf-nullable properties. Unlike zod, a string
 * with an unpaired surrogate is refused, inside an object argument too,
 * because Convex cannot pass it on to the tool's function.
 *
 * Never remove an argument from a schema. Keep the name and refuse it with
 * its own sentence in the tool (as create_task does for `archived`), because
 * a client holding a cached catalogue would otherwise meet a bare
 * `Unrecognized key`. */

const typeName = (x: unknown): string => {
  if (x === null) return 'null'
  if (Array.isArray(x)) return 'array'
  if (typeof x === 'number' && Number.isNaN(x)) return 'NaN'
  return typeof x
}

const expectedName = (p: SchemaProp): string =>
  p.type === 'integer' ? 'int' : (p.type ?? 'string')

/* Whether `x` has the JSON type `p` names, before any narrower check. */
function hasType(p: SchemaProp, x: unknown): boolean {
  switch (p.type) {
    case 'null':
      return x === null
    case 'array':
      return Array.isArray(x)
    case 'integer':
      return typeof x === 'number'
    default:
      return typeof x === p.type
  }
}

/* The issue for a string holding an unpaired surrogate, which is not text
 * (shared.ts LONE_SURROGATE). */
const UNPAIRED_SURROGATE = 'Invalid string: has an unpaired surrogate, which UTF-8 cannot encode'

/* The issue with `x` against `p`, or null. It checks the type, an enum, a
 * uuid's, user id's or date's pattern and the items of an array. A length,
 * a range or an array's size is the server's check, which answers its
 * limit's sentence (lib/limits.ts) on REST and MCP alike, so this leaves
 * them to it. */
function checkValue(p: SchemaProp, x: unknown): string | null {
  if (p.anyOf !== undefined) {
    // the alternative of the value's own type decides, else the first one
    const alternative = p.anyOf.find((option) => hasType(option, x)) ?? p.anyOf[0]
    return alternative.type === 'null' && x === null ? null : checkValue(alternative, x)
  }
  switch (p.type) {
    case 'string': {
      if (typeof x !== 'string') return `Invalid input: expected string, received ${typeName(x)}`
      // a JSON escape such as \ud800 can leave half a surrogate pair, which
      // Convex cannot pass to a function, so the call would fail later
      if (LONE_SURROGATE.test(x)) return UNPAIRED_SURROGATE
      if (p.enum !== undefined && !p.enum.includes(x)) {
        return `Invalid option: expected one of ${p.enum.map((e) => `"${e}"`).join('|')}`
      }
      if (p.format === 'uuid') {
        if (p.pattern !== undefined && !new RegExp(p.pattern).test(x)) return 'Invalid UUID'
        return null
      }
      if (p.pattern === USER_PATTERN) return new RegExp(p.pattern).test(x) ? null : NOT_A_USER
      if (p.pattern !== undefined && !new RegExp(p.pattern).test(x)) {
        return `Invalid string: must match pattern /${p.pattern}/`
      }
      return null
    }
    case 'number':
    case 'integer': {
      if (typeof x !== 'number' || Number.isNaN(x)) {
        return `Invalid input: expected number, received ${typeName(x)}`
      }
      if (p.type === 'integer' && !Number.isInteger(x)) {
        return 'Invalid input: expected int, received number'
      }
      return null
    }
    case 'boolean': {
      if (typeof x !== 'boolean') return `Invalid input: expected boolean, received ${typeName(x)}`
      return null
    }
    case 'array': {
      if (!Array.isArray(x)) return `Invalid input: expected array, received ${typeName(x)}`
      if (p.items === undefined) return null
      for (const item of x) {
        const problem = checkValue(p.items, item)
        if (problem !== null) return problem
      }
      return null
    }
    default:
      // the tool reads an object argument's fields itself, but a string in
      // it would fail at the function boundary like a top-level one
      return hasLoneSurrogate(x) ? UNPAIRED_SURROGATE : null
  }
}

/* The tools that create a kind of record whose edits take `expected`, by
 * that kind. Their schemas have no `expected`, so a call sending it would
 * meet a bare `Unrecognized key`; it gets the sentence REST gives instead
 * (model/expected.ts createExpectedSentence). set_label, set_milestone and
 * set_team, which also edit, refuse it themselves. */
const CREATES: Readonly<Record<string, string>> = {
  create_task: 'task',
  add_comment: 'comment',
  create_project: 'project',
}

/* createExpectedSentence when `tool` creates a record and the call's `raw`
 * arguments send `expected`, else null. */
function createExpectedRefusal(tool: ToolDef, raw: unknown): string | null {
  const record = Object.hasOwn(CREATES, tool.name) ? CREATES[tool.name] : undefined
  const sends = typeof raw === 'object' && raw !== null && Object.hasOwn(raw, 'expected')
  return record !== undefined && sends ? createExpectedSentence(record) : null
}

/* The tools that took no arguments until November 2026, when they began to
 * page (list_users, list_labels and list_teams). Some clients send a
 * placeholder argument, such as `random_string`, to a tool whose schema has
 * no properties, and a client can hold the older catalogue for a while. So
 * a call to one of these that sends none of the tool's own arguments is
 * read as a call of that catalogue, whose unknown arguments are dropped, as
 * they were then, and logged by name. A call that sends any of the tool's
 * own arguments refuses unknown ones as every other tool does, and so does
 * a call that sends `next_cursor`, the answer's own field, which a client
 * paging with the wrong name would otherwise loop on, answered the first
 * page each time. The exception can go once the dropped-argument logs show
 * no placeholders. */
const FORMERLY_BARE: ReadonlySet<string> = new Set(['list_users', 'list_labels', 'list_teams'])

/* null = valid; else the joined issue list for the isError text. `raw` is the
 * call's `arguments`, where absent and null both mean none. */
function validateArgs(tool: ToolDef, raw: unknown): string | null {
  const props = tool.inputSchema.properties
  // A tool that takes no arguments ignores what it is sent, because some
  // clients send a placeholder argument to such tools and there is nothing it
  // could change.
  if (Object.keys(props).length === 0) return null
  // `arguments` that is not an object, such as a string or an array, is
  // refused too, because reading it as none would run a filtered list
  // unfiltered.
  const given = raw ?? {}
  if (typeof given !== 'object' || Array.isArray(given)) {
    return `Invalid input: expected object, received ${typeName(given)}`
  }
  const args = given as Record<string, unknown>
  const required = tool.inputSchema.required ?? []
  const problems: string[] = []
  if (tool.name === 'update_task' && 'reporter_id' in args) {
    problems.push(`reporter_id: ${REPORTER_IMMUTABLE_SENTENCE}`)
  }
  for (const [key, prop] of Object.entries(props)) {
    const value = args[key]
    if (value === undefined) {
      if (required.includes(key)) {
        const base = prop.anyOf !== undefined ? prop.anyOf[0] : prop
        problems.push(`${key}: Invalid input: expected ${expectedName(base)}, received undefined`)
      }
      continue
    }
    const msg = checkValue(prop, value)
    if (msg !== null) problems.push(`${key}: ${msg}`)
  }
  // Arguments the schema does not know are refused rather than dropped,
  // except in a call of the older catalogue to a FORMERLY_BARE tool.
  const unknown = Object.keys(args).filter(
    (key) => !Object.hasOwn(props, key) && !(tool.name === 'update_task' && key === 'reporter_id'),
  )
  const olderCatalogue =
    FORMERLY_BARE.has(tool.name) &&
    unknown.length === Object.keys(args).length &&
    !unknown.includes('next_cursor')
  if (unknown.length > 0 && olderCatalogue) {
    // names only, never values, so the log shows whether placeholders still arrive
    console.info('MCP call dropped unknown arguments', {
      tool: tool.name,
      keys: unknown.slice(0, NAMES_LISTED).map(shownName),
      count: unknown.length,
    })
  } else if (unknown.length > 0) {
    // names only, never values, so the log shows whether clients send them routinely
    console.info('MCP call refused unknown arguments', {
      tool: tool.name,
      keys: unknown.slice(0, NAMES_LISTED).map(shownName),
      count: unknown.length,
    })
    problems.push(`Unrecognized key${unknown.length > 1 ? 's' : ''}: ${quotedNames(unknown)}`)
  }
  return problems.length > 0 ? problems.join(', ') : null
}

/* The arguments the schema names, with defined values only. For a tool that
 * takes arguments, validateArgs refused unknown keys already, except a call
 * of the older catalogue to a FORMERLY_BARE tool. For that call, and for a
 * tool that takes none, this is what drops whatever it was sent, such as a
 * placeholder argument, so the internal fns' validators never see it. */
function pickArgs(tool: ToolDef, raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (typeof raw !== 'object' || raw === null) return out
  const args = raw as Record<string, unknown>
  for (const key of Object.keys(tool.inputSchema.properties)) {
    if (args[key] !== undefined) out[key] = args[key]
  }
  return out
}

/* --------------------------------------------------- JSON-RPC dispatch core
 * Everything from body parse on, exported so the conformance suite can drive
 * it byte-for-byte without transport plumbing. `runTool` receives validated
 * arguments, the ones pickArgs keeps. It throws ConvexError refusals, which
 * render as isError with the bare sentence. The auth-race reasons CALLER_GONE
 * and CALLER_DEACTIVATED are the exception, rethrown for the HTTP action to
 * answer as its own 401 sentence. */

type McpHeaders = { get(name: string): string | null }
type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<string>

type ToolOutcome =
  | { kind: 'protocol'; error: { code: number; message: string } }
  | { kind: 'result'; result: Record<string, unknown> }

/* `value`, something the caller sent, as an MCP error echoes it: a string
 * cut by shownName, an array or object by its kind, such as
 * `[object Array]`, and any other value as String gives it. So an error is
 * never much longer than its request. */
const echoed = (value: unknown): string =>
  typeof value === 'string'
    ? shownName(value)
    : typeof value === 'object' && value !== null
      ? Object.prototype.toString.call(value)
      : String(value)

async function callTool(
  params: Record<string, unknown> | undefined,
  run: ToolRunner,
): Promise<ToolOutcome> {
  const name = params?.name
  const tool = typeof name === 'string' ? TOOL_INDEX.get(name)?.def : undefined
  if (tool === undefined) {
    return { kind: 'protocol', error: { code: -32602, message: `Tool ${echoed(name)} not found` } }
  }
  const raw = params?.arguments
  const creates = createExpectedRefusal(tool, raw)
  if (creates !== null) {
    return { kind: 'result', result: { content: [{ type: 'text', text: creates }], isError: true } }
  }
  const issues = validateArgs(tool, raw)
  if (issues !== null) {
    return {
      kind: 'result',
      result: {
        content: [
          {
            type: 'text',
            text: `Input validation error: Invalid arguments for tool ${tool.name}: ${issues}`,
          },
        ],
        isError: true,
      },
    }
  }
  try {
    const text = await run(tool.name, pickArgs(tool, raw))
    return { kind: 'result', result: { content: [{ type: 'text', text }] } }
  } catch (e) {
    if (e instanceof ConvexError) {
      const data = e.data as Refusal
      if (data.reason === CALLER_GONE || data.reason === CALLER_DEACTIVATED) throw e
      return {
        kind: 'result',
        result: { content: [{ type: 'text', text: data.message }], isError: true },
      }
    }
    // a failure that is no refusal, such as a Convex limit, whose own text
    // can hold a stack trace
    return {
      kind: 'result',
      result: { content: [{ type: 'text', text: internalError(e) }], isError: true },
    }
  }
}

export async function dispatchMcp(a: {
  headers: McpHeaders
  bodyText: string
  runTool: ToolRunner
  runEvent?: (method: string, params: Record<string, unknown>) => Promise<EventReply>
}): Promise<Response> {
  // ---- body shape (before leg selection; plain JSON regardless of Accept)
  let body: unknown
  try {
    body = JSON.parse(a.bodyText)
  } catch {
    return jsonRes(400, {
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error: Invalid JSON' },
      id: null,
    })
  }
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return jsonRes(400, {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Bad Request: empty JSON-RPC batch' },
        id: null,
      })
    }
    // a batch of ONE is served as a single non-array response (capture 36);
    // real multi-batches are refused — batching left the protocol in 2025-06
    if (body.length > 1) return jsonRes(400, INVALID_MESSAGE)
    body = body[0]
  }
  if (typeof body !== 'object' || body === null) return jsonRes(400, INVALID_MESSAGE)
  const msg = body as Record<string, unknown>
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return jsonRes(400, INVALID_MESSAGE)
  // JSON-RPC ids are strings, numbers or null. Any other would be echoed back
  // in full in the answer.
  if ('id' in msg && msg.id !== null && typeof msg.id !== 'string' && typeof msg.id !== 'number')
    return jsonRes(400, INVALID_MESSAGE)
  const method = msg.method
  const isNotification = !('id' in msg)
  const id = isNotification ? null : (msg.id as unknown)
  const params =
    typeof msg.params === 'object' && msg.params !== null && !Array.isArray(msg.params)
      ? (msg.params as Record<string, unknown>)
      : undefined
  const rawMeta = params?._meta
  const meta =
    typeof rawMeta === 'object' && rawMeta !== null && !Array.isArray(rawMeta)
      ? (rawMeta as Record<string, unknown>)
      : undefined

  // ---- the leg discriminator: the _meta protocol envelope selects modern
  if (meta === undefined || !(META_PV in meta)) {
    return await legacyLeg({
      headers: a.headers,
      method,
      isNotification,
      id,
      params,
      runTool: a.runTool,
    })
  }
  return await modernLeg({
    headers: a.headers,
    method,
    isNotification,
    id,
    params,
    meta,
    runTool: a.runTool,
    runEvent: a.runEvent,
  })
}

/* ---- the legacy (2025-era) leg: SSE frames behind the strict Accept gate */
async function legacyLeg(a: {
  headers: McpHeaders
  method: string
  isNotification: boolean
  id: unknown
  params: Record<string, unknown> | undefined
  runTool: ToolRunner
}): Promise<Response> {
  const accept = a.headers.get('Accept') ?? ''
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    return jsonRes(406, {
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Not Acceptable: Client must accept both application/json and text/event-stream',
      },
      id: null,
    })
  }
  if (a.isNotification) return ack202()
  const { method, id, params } = a
  if (method === 'initialize') {
    if (params === undefined) {
      return sseRes(200, {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: LEGACY_INIT_NO_PARAMS },
      })
    }
    const requested = params.protocolVersion
    const negotiated =
      typeof requested === 'string' && LEGACY_VERSIONS.includes(requested)
        ? requested
        : LEGACY_FALLBACK
    return sseRes(200, {
      result: {
        protocolVersion: negotiated,
        capabilities: { tools: { listChanged: true } },
        serverInfo: negotiated === '2025-11-25' ? SERVER_INFO_WITH_ICON : SERVER_INFO,
        instructions: INSTRUCTIONS,
      },
      jsonrpc: '2.0',
      id,
    })
  }
  if (method === 'ping') return sseRes(200, { result: {}, jsonrpc: '2.0', id })
  if (method === 'tools/list') {
    return sseRes(200, { result: { tools: TOOL_DEFS }, jsonrpc: '2.0', id })
  }
  if (method === 'tools/call') {
    const out = await callTool(params, a.runTool)
    if (out.kind === 'protocol') return sseRes(200, { jsonrpc: '2.0', id, error: out.error })
    return sseRes(200, { result: out.result, jsonrpc: '2.0', id })
  }
  return sseRes(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
}

/* ---- the modern (2026-07-28) leg: plain JSON, mirrored-header enforcement */
async function modernLeg(a: {
  headers: McpHeaders
  method: string
  isNotification: boolean
  id: unknown
  params: Record<string, unknown> | undefined
  meta: Record<string, unknown>
  runTool: ToolRunner
  runEvent?: (method: string, params: Record<string, unknown>) => Promise<EventReply>
}): Promise<Response> {
  const { method, id, params, meta } = a
  const mismatch = (sentence: string, header: string): Response =>
    jsonRes(400, {
      jsonrpc: '2.0',
      error: {
        code: -32020,
        message: `Bad Request: the request headers and body disagree: ${sentence}`,
        data: { mismatch: { header, body: sentence } },
      },
      id,
    })
  const hdrMethod = a.headers.get('Mcp-Method')
  if (hdrMethod === null) {
    return mismatch(
      `the body names method ${echoed(method)} but the required Mcp-Method header is absent`,
      '(missing)',
    )
  }
  if (hdrMethod !== method) {
    return mismatch(
      `the body names method ${echoed(method)} but the Mcp-Method header names ${echoed(hdrMethod)}`,
      echoed(hdrMethod),
    )
  }
  if (method === 'tools/call') {
    const name = typeof params?.name === 'string' ? params.name : String(params?.name)
    const hdrName = a.headers.get('Mcp-Name')
    if (hdrName === null) {
      return mismatch(
        `the body carries params.name="${echoed(params?.name)}" but the required Mcp-Name header is absent`,
        '(missing)',
      )
    }
    if (hdrName !== name) {
      return mismatch(
        `the body carries params.name="${echoed(params?.name)}" but the Mcp-Name header names "${echoed(hdrName)}"`,
        echoed(hdrName),
      )
    }
  }
  if (!(META_CAPS in meta)) {
    return jsonRes(400, {
      jsonrpc: '2.0',
      error: {
        code: -32602,
        message: `Invalid _meta envelope for protocol revision ${MODERN_VERSION}: ${META_CAPS}: missing`,
        data: { envelope: { key: META_CAPS, problem: 'missing' } },
      },
      id,
    })
  }
  const pv = meta[META_PV]
  if (pv !== MODERN_VERSION) {
    return jsonRes(400, {
      jsonrpc: '2.0',
      error: {
        code: -32022,
        message: `Unsupported protocol version: ${echoed(pv)}`,
        data: {
          supported: [MODERN_VERSION],
          requested:
            typeof pv === 'string' || (typeof pv === 'object' && pv !== null) ? echoed(pv) : pv,
        },
      },
      id,
    })
  }
  if (a.isNotification) return ack202()
  if (method === 'server/discover') {
    return jsonRes(200, {
      result: {
        supportedVersions: [MODERN_VERSION],
        capabilities: { tools: { listChanged: true }, events: {} },
        instructions: INSTRUCTIONS,
        resultType: 'complete',
        ...CACHE_HINTS,
        _meta: DISCOVERY_META,
      },
      jsonrpc: '2.0',
      id,
    })
  }
  if (method === 'tools/list') {
    return jsonRes(200, {
      result: { tools: TOOL_DEFS, resultType: 'complete', ...CACHE_HINTS, _meta: DISCOVERY_META },
      jsonrpc: '2.0',
      id,
    })
  }
  if (method === 'tools/call') {
    const out = await callTool(params, a.runTool)
    if (out.kind === 'protocol') return jsonRes(200, { jsonrpc: '2.0', id, error: out.error })
    return jsonRes(200, {
      result: { ...out.result, resultType: 'complete', _meta: SERVER_META },
      jsonrpc: '2.0',
      id,
    })
  }
  if (['events/list', 'events/subscribe', 'events/unsubscribe'].includes(method) && a.runEvent) {
    // MCP permits no expiry only when the client explicitly requests ttlMs: null.
    const eventParams =
      method === 'events/subscribe' && params?.ttlMs === undefined
        ? { ...params, ttlMs: WEBHOOK_MAX_TTL_MS }
        : (params ?? {})
    const reply = await a.runEvent(method, eventParams)
    return jsonRes(200, {
      jsonrpc: '2.0',
      id,
      ...('error' in reply
        ? reply
        : {
            result: { ...reply.result, resultType: 'complete', _meta: SERVER_META },
          }),
    })
  }
  // initialize, ping, logging/setLevel, subscriptions/* — removed or never
  // offered: the revision says 404
  return jsonRes(404, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
}

/* ------------------------------------------------------- shared fn helpers */

async function mustFindIssue(ctx: QueryCtx, me: Caller, ref: string): Promise<Doc<'issues'>> {
  const issue = await findIssue(ctx, me, ref)
  if (issue === null) throw notFound(`task "${ref}" not found (or not visible to you)`)
  return issue
}

/* A parent task named by ref, in the uniform not-found grammar. */
async function mustFindParent(ctx: QueryCtx, me: Caller, ref: string): Promise<Doc<'issues'>> {
  const parent = await findIssue(ctx, me, ref)
  if (parent === null) throw notFound(`parent task "${ref}" not found (or not visible to you)`)
  return parent
}

/* The caller's readable/writable predicates over the whole org catalogue,
 * from one by_org scan and the caller's batched project levels
 * (accessFlags), which the task tools read: list_tasks, create_task and
 * update_task's move, accepted at the design size's sum. The project tools
 * read none of it (machine/projects.ts projectPage and projectRead).
 * Writable also needs a credential that may write. */
async function catalogueFlags(ctx: QueryCtx, me: Caller, access: CredentialAccess) {
  const cat = await loadCatalogue(ctx, me)
  const flags = await accessFlags(ctx, me, cat, access)
  return {
    cat,
    readable: (id: string) => flags.get(id)?.read === true,
    writable: (id: string) => flags.get(id)?.write === true,
  }
}

/* The forbidden refusal for a project the caller can read but not write
 * (machine/shared.ts MCP_NO_WRITE). */
const noWrite = (): ConvexError<Refusal> => forbidden(MCP_NO_WRITE)

const mustWrite = async (ctx: QueryCtx, me: Caller, projectId: string): Promise<void> => {
  if (!(await hasProjectLevel(ctx, me, projectId, 'user'))) throw noWrite()
}

/* The deployed `text()` body is machine/shared.ts toolText, stringified INSIDE
 * the function so the projections' insertion key order survives the Convex
 * value boundary (which sorts object keys). Every fn below returns these
 * bytes. */

/* --------------------------------------------------- the tool internal fns
 * One per tool, `callerId` and `access` first (the profile uuid the auth
 * query resolved and what its credential may do). asMachineCaller
 * re-asserts the profile, closing the auth-to-dispatch race, and refuses a
 * write from a read-only credential before any ref resolves.
 * Refusal sentences are MCP's: the uniform not-found, the
 * `your account has no write access to that project` write refusal, the
 * machine wordings of the shared rules. */

/* get_me runs lib/core.ts meCore, shared with REST's GET /v1/me. Only this
 * function takes the credential row. */
export const getMe = internalQuery({
  args: { callerId: v.string(), access: vCredentialAccess, credential: vEventOwner },
  handler: async (ctx, { callerId, access, credential }): Promise<string> => {
    const me = await asMachineCaller(ctx, callerId, access)
    return toolText(await meCore(ctx, me, access, credential))
  },
})

/* The paging arguments of MCP's lists in name order (shared.ts
 * namedPaging), as the tool schemas publish them. */
const vNamedPaging = {
  search: v.optional(v.string()),
  limit: v.optional(v.number()),
  offset: v.optional(v.number()),
  cursor: v.optional(v.string()),
}

/* list_teams runs model/teams.ts teamPage, shared with REST's GET /v1/teams.
 * The answer's cursor comes first, so a truncated tool result still shows
 * it. */
export const listTeams = internalQuery({
  args: { callerId: v.string(), access: vCredentialAccess, ...vNamedPaging },
  handler: async (ctx, a): Promise<string> => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    return toolText(await teamPage(ctx, me, namedPaging(LIMITS.listTeams, 'teams', a)))
  },
})

/* list_team_members runs model/teams.ts memberPage, shared with REST's
 * GET /v1/teams/{id}/members, for a team of the caller's organization by
 * uuid, checked after the paging, as on REST. */
export const listTeamMembers = internalQuery({
  args: { callerId: v.string(), access: vCredentialAccess, team_id: v.string(), ...vNamedPaging },
  handler: async (ctx, a): Promise<string> => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    const paging = namedPaging(LIMITS.listTeamMembers, 'team members', a)
    const team = await orgTeam(ctx, me, a.team_id)
    if (team === null) throw mcpTeamMissing(a.team_id)
    return toolText(await memberPage(ctx, me, team, paging))
  },
})

/* list_projects runs machine/projects.ts projectPage, shared with REST's
 * GET /v1/projects, the cursor first. */
export const listProjects = internalQuery({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    archived: v.optional(v.boolean()),
    ...vNamedPaging,
  },
  handler: async (ctx, a): Promise<string> => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    const paging = namedPaging(LIMITS.listProjects, 'projects', a)
    return toolText(
      await projectPage(ctx, me, a.access, { ...paging, archived: a.archived === true }),
    )
  },
})

/* list_users runs lib/core.ts userPage, shared with REST's GET /v1/users,
 * the cursor first. */
export const listUsers = internalQuery({
  args: { callerId: v.string(), access: vCredentialAccess, ...vNamedPaging },
  handler: async (ctx, a): Promise<string> => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    return toolText(await userPage(ctx, me, namedPaging(LIMITS.listUsers, 'users', a)))
  },
})

/* list_project_users: one page of the people of a project the caller can
 * read (lib/core.ts findProject and seesProject, checked after the
 * paging), each with `assignable` (lib/core.ts projectUserPage, shared with
 * REST's GET /v1/projects/{ref}/users), the cursor first. */
export const listProjectUsers = internalQuery({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    project: v.string(),
    limit: v.optional(v.number()),
    offset: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, a): Promise<string> => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    const paging = cursorPaging(LIMITS.listProjectUsers, 'project users', a)
    const target = await findProject(ctx, me, a.project)
    if (target === null || !(await seesProject(ctx, me, target))) {
      throw notFound(`project "${a.project}" not found (or not visible to you)`)
    }
    return toolText(await projectUserPage(ctx, me, target, paging))
  },
})

export const updateUser = internalMutation({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    user_id: v.string(),
    plannable_hours: v.number(),
    expected: v.optional(vExpected),
  },
  handler: async (ctx, { callerId, access, user_id, plannable_hours, expected }) => {
    const me = await asMachineCaller(ctx, callerId, access)
    const target = await assertOwnUser(ctx, me, user_id)
    // the core refuses an agent too — this is the readable version, and it
    // keeps the "not found" answer for a uuid outside the organization
    if (target.kind === 'agent') {
      throw badRequest(
        `user "${user_id}" is an agent, which has no plannable week because its capacity is unbounded`,
      )
    }
    const fresh = await setPlannableHoursCore(ctx, {
      me,
      profile_id: target.id,
      hours: plannable_hours,
      expected,
    })
    return toolText(userJson(fresh))
  },
})

/* list_tasks answers active tasks, or with `archived: true` one project's
 * archived tasks, as `{next_cursor, tasks}`, paged with `cursor`
 * (lib/activeTaskPage.ts listActiveIssuesCore, lib/core.ts
 * listArchivedIssuesCore), and refuses any `offset` but 0 (shared.ts
 * offsetSent). Its rows carry `description` only with
 * `include_description: true`. */
export const listIssues = internalQuery({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    today: v.string(),
    project: v.optional(v.string()),
    status: v.optional(v.union(vIssueStatus, v.array(vIssueStatus))),
    priority: v.optional(vIssuePriority),
    assignee_id: v.optional(v.string()),
    owner_id: v.optional(v.string()),
    search: v.optional(v.string()),
    archived: v.optional(v.boolean()),
    include_description: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    offset: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    const { cat, readable } = await catalogueFlags(ctx, me, a.access)
    let project: Doc<'projects'> | undefined
    if (a.project !== undefined && a.project !== '') {
      project = findProjectRef(cat, a.project)
      if (project === undefined || !readable(project.id)) {
        throw notFound(`project "${a.project}" not found (or not visible to you)`)
      }
    }
    // the schema's minItems, checked here so an empty list never reads as
    // no filter
    if (Array.isArray(a.status) && a.status.length === 0) {
      throw badRequest(`status must name at least one of ${ISSUE_STATUSES.join(', ')}`)
    }
    const filters = {
      statuses: typeof a.status === 'string' ? [a.status] : a.status,
      priority: a.priority,
      assignee: callerRef(a.assignee_id, me.id)?.toLowerCase(),
      owner: callerRef(a.owner_id, me.id)?.toLowerCase(),
      search: a.search,
      stars: false, // MCP has no wildcard, so a literal `*` must not widen
      limit: pageLimit(LIMITS.listTasks, a.limit, MCP_TASK_PAGE_SIZE),
    }
    const view = {
      surface: 'mcp',
      cat,
      readable,
      description: a.include_description === true,
    } as const
    // naming a LIVE meta asks for its active tasks as it stands, so a
    // sub-project archived out of it stays out; naming an archived one asks
    // for it as it was put away, and everything under it comes (0106).
    // Archived tasks come one project at a time (taskListScope).
    const req = await taskListRequest(view, {
      flag: 'archived: true',
      archived: a.archived === true,
      project,
      offsetSent: offsetSent(a.offset),
      cursor: a.cursor,
    })
    if (req.archived === false) {
      const page = await listActiveIssuesCore(
        ctx,
        me,
        { ...filters, scope: req.scope, project: req.project, cursor: req.cursor, today: a.today },
        view,
      )
      // the cursor first, so a truncated tool result still shows it
      return toolText({ next_cursor: page.next, tasks: page.rows })
    }
    const page = await listArchivedIssuesCore(
      ctx,
      me,
      { ...filters, scope: req.scope, cursor: req.cursor },
      view,
    )
    // the cursor first, so a truncated tool result still shows it
    return toolText({
      next_cursor: page.next === null ? null : await archiveCursorText(page.next, req.project),
      tasks: page.rows,
    })
  },
})

/* get_task answers the single-task shape, the list row plus labels, a
 * group's remaining hours, whether the caller follows the task and the
 * first page of its subtasks, links, followers and attachments, each with
 * its cursor before it (lib/core.ts taskOut). `today` is the HTTP action's
 * UTC day, which the task's delay is judged by. */
export const getIssue = internalQuery({
  args: { callerId: v.string(), access: vCredentialAccess, today: v.string(), ref: v.string() },
  handler: async (ctx, { callerId, access, today, ref }) => {
    const me = await asMachineCaller(ctx, callerId, access)
    const issue = await mustFindIssue(ctx, me, ref)
    return toolText(await taskOut(ctx, issue, { surface: 'mcp', me, today }))
  },
})

/* list_comments answers a page of the thread, the newest comments or those
 * before the comment `before` names, oldest first (lib/core.ts
 * listCommentsCore), naming their authors and editors from their own
 * profiles (machineActors). `limit` is checked as REST checks it (shared.ts
 * pageLimit). */
export const listComments = internalQuery({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    ref: v.string(),
    limit: v.optional(v.number()),
    before: v.optional(v.string()),
  },
  handler: async (ctx, { callerId, access, ref, limit, before }) => {
    const me = await asMachineCaller(ctx, callerId, access)
    const issue = await mustFindIssue(ctx, me, ref)
    const rows = await listCommentsCore(ctx, issue.id, {
      limit: pageLimit(LIMITS.listComments, limit),
      before,
    })
    const actor = machineActors(ctx, me)
    const out = []
    for (const c of rows) out.push(await commentOut(c, 'mcp', actor))
    return toolText(out)
  },
})

export const addComment = internalMutation({
  args: { callerId: v.string(), access: vCredentialAccess, ref: v.string(), body: v.string() },
  handler: async (ctx, { callerId, access, ref, body }) => {
    const now = new Date().toISOString()
    const me = await asMachineCaller(ctx, callerId, access)
    const issue = await mustFindIssue(ctx, me, ref)
    const text = body.trim()
    if (text === '') throw badRequest('comment body must not be blank')
    await mustWrite(ctx, me, issue.project_id)
    // 0114 parity through model/comments.ts postComment. The id is made by
    // the server, the author subscribes, mentions fan out and subscribers
    // read 'New comment'. There is deliberately NO activity row, because the
    // comment IS its own feed entry on the discussion spine.
    const comment = await postComment(ctx, { issue, author: me, body: text, now })
    return toolText({ id: comment.id, task: issueKey(issue.num), created_at: now })
  },
})

export const createIssue = internalMutation({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    project: v.string(),
    sub_project: v.optional(v.string()),
    title: v.string(),
    description: v.optional(v.string()),
    status: v.optional(vIssueStatus),
    priority: v.optional(vIssuePriority),
    assignee_id: v.optional(v.union(v.string(), v.null())),
    reviewer_id: v.optional(v.union(v.string(), v.null())),
    reporter_id: v.optional(v.string()),
    parent: v.optional(v.union(v.string(), v.null())),
    start_week: v.optional(v.union(v.string(), v.null())),
    end_week: v.optional(v.union(v.string(), v.null())),
    due_date: v.optional(v.union(v.string(), v.null())),
    remaining_hours: v.optional(v.union(v.number(), v.null())),
    paused: v.optional(v.boolean()),
    archived: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const now = new Date().toISOString()
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    // declared in the schema so the call is refused outright, FIRST and
    // before any other validation, and the refusal names the fix rather than
    // a bare unknown key
    if (a.archived !== undefined) {
      throw badRequest('tasks are created active, so archive with update_task after creating')
    }
    const title = cleanTitle(a.title)
    assertRemainingShape(a.remaining_hours)
    const { cat, readable, writable } = await catalogueFlags(ctx, me, a.access)
    const p = findProjectRef(cat, a.project)
    if (p === undefined || !readable(p.id)) {
      throw notFound(`project "${a.project}" not found (or not visible to you)`)
    }
    /* Archived projects take no new work (0106). BEFORE the sub-project rules
     * below, or an archived meta would answer "it has no sub-projects yet" —
     * its sub-projects are archived with it (deliberately differs from REST's
     * authorize-before-pair order; both are drive-pinned). */
    assertLive(p)
    let target = p
    if (a.sub_project !== undefined) {
      // an empty ref is a caller bug, not "no sub_project"; an invisible or
      // foreign sub reads exactly like an unknown one (no oracle)
      const sp = a.sub_project.trim() !== '' ? findProjectRef(cat, a.sub_project) : undefined
      if (sp === undefined || !readable(sp.id)) throw badRequest(SUB_MUST_NAME)
      pairRule(p, sp)
      target = sp
    } else if (p.type === 'meta') {
      // an archived sub takes no tasks, so it is not one to suggest, and
      // neither is one this credential could not write to
      const kids = await childProjectsCore(ctx, p.id, { includeArchived: false, readable })
      metaNeedsSub(p, kids, { readable, writable })
    }
    // …and again on the resolved target: a sub can be archived on its own
    assertLive(target)
    const assignee =
      typeof a.assignee_id === 'string' ? callerRef(a.assignee_id, me.id).toLowerCase() : undefined
    const reviewer =
      typeof a.reviewer_id === 'string' ? callerRef(a.reviewer_id, me.id).toLowerCase() : undefined
    const reporter = typeof a.reporter_id === 'string' ? a.reporter_id.toLowerCase() : undefined
    if (assignee !== undefined) await assertAssignable(ctx, target, assignee, 'assignee', me)
    if (reviewer !== undefined) await assertAssignable(ctx, target, reviewer, 'reviewer', me)
    if (reporter !== undefined) await assertReporter(ctx, target, reporter)
    if (!writable(target.id)) throw noWrite()
    // a subtask: the model checks the parent chain, sight and Edit on it
    const parent = typeof a.parent === 'string' ? await mustFindParent(ctx, me, a.parent) : null
    const row = await createIssueCore(ctx, {
      me,
      args: {
        id: newUuid(),
        project_id: target.id,
        title,
        description: a.description ?? null,
        status: a.status ?? null,
        priority: a.priority ?? null,
        assignee_id: assignee ?? null,
        reviewer_id: reviewer ?? null,
        reporter_id: reporter,
        parent_id: parent?.id ?? null,
        start_week: a.start_week ?? null,
        end_week: a.end_week ?? null,
        due_date: a.due_date ?? null,
        remaining_hours: a.remaining_hours ?? null,
        paused: a.paused ?? null,
      },
      now,
      machine: { provenance: PROVENANCE },
    })
    return toolText({ id: row.id, key: issueKey(row.num) })
  },
})

/* update_task. The fields it always had keep their deployed check order
 * (the readable pre-checks before the write gate). A move (`project`,
 * `sub_project`, create's grammar, with Edit on both ends), `parent`, the
 * plan weeks and labels are checked after the gate. With a move, a new
 * assignee or reviewer is checked against the destination. lib/core.ts
 * applyTaskUpdate then writes the change all or nothing, in the order REST's
 * PATCH uses too. */
export const updateIssue = internalMutation({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    ref: v.string(),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    status: v.optional(vIssueStatus),
    priority: v.optional(vIssuePriority),
    assignee_id: v.optional(v.union(v.string(), v.null())),
    reviewer_id: v.optional(v.union(v.string(), v.null())),
    due_date: v.optional(v.union(v.string(), v.null())),
    start_week: v.optional(v.union(v.string(), v.null())),
    end_week: v.optional(v.union(v.string(), v.null())),
    remaining_hours: v.optional(v.union(v.number(), v.null())),
    paused: v.optional(v.boolean()),
    archived: v.optional(v.boolean()),
    archive_reason: v.optional(v.string()),
    project: v.optional(v.string()),
    sub_project: v.optional(v.string()),
    parent: v.optional(v.union(v.string(), v.null())),
    add_labels: v.optional(v.array(v.string())),
    remove_labels: v.optional(v.array(v.string())),
    expected: v.optional(vExpected),
  },
  handler: async (ctx, a) => {
    const now = new Date().toISOString()
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    const issue = await mustFindIssue(ctx, me, a.ref)
    // collect the whitelist, in the deployed order — `updated` echoes it.
    // Requested keys only: the review time the core sets on entering Review
    // is not echoed.
    const patch: IssuePatch = {}
    const updated: string[] = []
    if (a.title !== undefined) {
      patch.title = cleanTitle(a.title)
      updated.push('title')
    }
    if (a.description !== undefined) {
      patch.description = a.description
      updated.push('description')
    }
    if (a.status !== undefined) {
      patch.status = a.status
      updated.push('status')
    }
    if (a.priority !== undefined) {
      patch.priority = a.priority
      updated.push('priority')
    }
    if (a.assignee_id !== undefined) {
      patch.assignee_id =
        a.assignee_id === null ? null : callerRef(a.assignee_id, me.id).toLowerCase()
      updated.push('assignee_id')
    }
    if (a.reviewer_id !== undefined) {
      patch.reviewer_id =
        a.reviewer_id === null ? null : callerRef(a.reviewer_id, me.id).toLowerCase()
      updated.push('reviewer_id')
    }
    if (a.due_date !== undefined) {
      patch.due_date = a.due_date
      updated.push('due_date')
    }
    if (a.start_week !== undefined) {
      patch.start_week = a.start_week
      updated.push('start_week')
    }
    if (a.end_week !== undefined) {
      patch.end_week = a.end_week
      updated.push('end_week')
    }
    if (a.remaining_hours !== undefined) {
      assertRemainingShape(a.remaining_hours)
      patch.remaining_hours = a.remaining_hours
      updated.push('remaining_hours')
    }
    if (a.paused !== undefined) {
      patch.paused = a.paused
      updated.push('paused')
    }
    const moves = a.project !== undefined || a.sub_project !== undefined
    if (a.parent !== undefined) updated.push('parent_id')
    if (moves) updated.push('project_id')
    if (a.add_labels !== undefined || a.remove_labels !== undefined) updated.push('labels')
    // the request's own shape, before anything is looked up
    if (a.archive_reason !== undefined && a.archived !== true) {
      throw badRequest('archive_reason needs archived set to true')
    }
    // REST's parse-time cap, after trimming, also for a task that is
    // already archived and so posts no comment
    if (a.archive_reason !== undefined) limitedText(LIMITS.archiveReason, a.archive_reason)
    if (moves && a.project === undefined) {
      throw badRequest(
        'project is required to move a task; sub_project names one of its sub-projects',
      )
    }
    // A move checks the people at its destination after the write gate.
    const project = await byId(ctx, 'projects', issue.project_id)
    if (project === null) throw notFound('task not found')
    const checkPeople = async (where: Doc<'projects'>): Promise<void> => {
      for (const role of ['assignee', 'reviewer'] as const) {
        const field = `${role}_id` as const
        const id = patch[field]
        if (typeof id === 'string') {
          await assertAssignableChange(ctx, where, issue[field], id, role, me)
        }
      }
    }
    if (!moves) await checkPeople(project)
    // archived is a boolean on the surface, a timestamp underneath; matching
    // the current state is a no-op slot, not a toggle
    const toggles = a.archived !== undefined && a.archived !== (issue.archived_at !== undefined)
    if (toggles) updated.push('archived_at')
    if (updated.length === 0) {
      if (a.archived !== undefined)
        return toolText({ id: issue.id, key: issueKey(issue.num), updated: [] })
      throw badRequest('no fields to update')
    }
    // machine pre-check: fires on ANY non-null value, not only on change —
    // and BEFORE the write gate, as deployed (assertNoSubtasks ran ahead of
    // the RLS-refused UPDATE)
    if (patch.remaining_hours != null) await assertNoSubtasks(ctx, issue)
    await mustWrite(ctx, me, issue.project_id)
    // a group's dates come from its subtasks, so any date key on one is
    // refused, null and unchanged values included
    if (a.start_week !== undefined || a.end_week !== undefined) await assertNoGroupDates(ctx, issue)
    let destination: Doc<'projects'> | undefined
    if (a.project !== undefined) {
      const { cat, readable, writable } = await catalogueFlags(ctx, me, a.access)
      destination = destinationOf(
        cat,
        { readable, writable },
        { project: a.project, sub_project: a.sub_project },
        (ref) => notFound(`project "${ref}" not found (or not visible to you)`),
      )
      if (!writable(destination.id)) throw noWrite()
      await checkPeople(destination)
    }
    const parent =
      typeof a.parent === 'string' ? (await mustFindParent(ctx, me, a.parent)).id : a.parent
    const labels = await labelChanges(ctx, me.org_id, {
      add: a.add_labels ?? [],
      remove: a.remove_labels ?? [],
    })
    await applyTaskUpdate(ctx, {
      me,
      issue,
      destination,
      parent,
      patch,
      archive: a.archived,
      labels,
      reason: a.archive_reason,
      now,
      provenance: PROVENANCE,
      expected: a.expected,
      // the answer names the task and the fields it changed, and reads nothing
      answerReadsSubtasks: false,
    })
    return toolText({ id: issue.id, key: issueKey(issue.num), updated })
  },
})

/* delete_task moves the task to Deleted items as the app's delete does
 * (model/deletedItems.ts moveTasksToTrash), where a person can restore it in
 * the app. The item records the credential (`via`); the 'deleted' row's
 * detail stays `via MCP`. */
export const deleteIssue = internalMutation({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    credential: vEventOwner,
    ref: v.string(),
  },
  handler: async (ctx, { callerId, access, credential, ref }) => {
    const now = new Date().toISOString()
    const me = await asMachineCaller(ctx, callerId, access)
    const via = await credentialVia(ctx, me, credential)
    const issue = await mustFindIssue(ctx, me, ref)
    await mustWrite(ctx, me, issue.project_id)
    await moveTasksToTrash(ctx, {
      actor: me,
      root: issue,
      subtasks: [],
      now,
      provenance: PROVENANCE,
      via,
    })
    return toolText({ deleted: true, key: issueKey(issue.num) })
  },
})

/* set_task_link adds or removes one link, `kind` as seen from `ref`
 * (model/links.ts, the app's rule: sight of both tasks and Edit on either).
 * Asking for the current state changes nothing; `changed` says whether the
 * call did. Adding writes the 'linked' activity row, signed via MCP. */
export const setTaskLink = internalMutation({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    ref: v.string(),
    other: v.string(),
    kind: vTaskLinkKind,
    linked: v.boolean(),
  },
  handler: async (ctx, a) => {
    const now = new Date().toISOString()
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    const issue = await mustFindIssue(ctx, me, a.ref)
    const other = await mustFindIssue(ctx, me, a.other)
    if ((await linkAccess(ctx, me, issue, other)) !== 'write') throw noWrite()
    const changed = a.linked
      ? (
          await addLinkCore(ctx, {
            me,
            ...storedLink(issue.id, a.kind, other.id),
            now,
            provenance: PROVENANCE,
          })
        ).added
      : (await removeLinkCore(ctx, { me, a: issue, b: other, kind: a.kind })) > 0
    return toolText({
      key: issueKey(issue.num),
      other: issueKey(other.num),
      kind: a.kind,
      linked: a.linked,
      changed,
    })
  },
})

/** list_labels answers one page of the organization's labels in name
 * order, the same pages as REST's GET /v1/labels (model/labels.ts
 * labelPage), the cursor first. */
export const listLabels = internalQuery({
  args: { callerId: v.string(), access: vCredentialAccess, ...vNamedPaging },
  handler: async (ctx, a): Promise<string> => {
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    return toolText(await labelPage(ctx, me, namedPaging(LIMITS.listLabels, 'labels', a)))
  },
})

/* set_label creates a label without `label` (model/labels.ts
 * createLabelCore: an organization admin, or the User role with Edit on a
 * top-level project), or renames or recolors the one `label` names
 * (updateLabelCore: organization admins only, checked before the lookup).
 * `created` tells which. */
export const setLabel = internalMutation({
  args: {
    callerId: v.string(),
    access: vCredentialAccess,
    label: v.optional(v.string()),
    name: v.optional(v.string()),
    color: v.optional(v.string()),
    expected: v.optional(vExpected),
  },
  handler: async (ctx, a) => {
    const now = new Date().toISOString()
    const me = await asMachineCaller(ctx, a.callerId, a.access)
    if (a.label === undefined && a.expected !== undefined) {
      throw badRequest(createExpectedSentence('label'))
    }
    if (a.label === undefined) {
      const creator = await assertLabelCreator(ctx, me)
      if (a.name === undefined || a.color === undefined) {
        throw badRequest('a new label needs name and color')
      }
      const label = await createLabelCore(ctx, {
        me,
        creator,
        id: newUuid(),
        name: a.name,
        color: a.color,
        now,
        provenance: PROVENANCE,
      })
      return toolText({ ...labelJson(label), created: true })
    }
    assertLabelManager(me)
    const label = await findLabel(ctx, me.org_id, a.label)
    if (label === null) throw notFound(`label "${a.label}" not found`)
    if (a.name === undefined && a.color === undefined) throw badRequest('no fields to update')
    const after = await updateLabelCore(ctx, {
      me,
      label,
      name: a.name,
      color: a.color,
      expected: a.expected,
    })
    return toolText({ ...labelJson(after), created: false })
  },
})

/* --------------------------------------------------------- tool dispatcher
 * Validated wire arguments → the tool's registry entry, run with
 * the narrowest runner its access flag allows. */

async function runTool(
  ctx: ActionCtx,
  principal: Principal,
  credential: EventOwner,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const tool = TOOL_INDEX.get(name)
  // Unreachable, because callTool resolves names against TOOL_INDEX first.
  if (tool === undefined) throw new Error(`unknown tool ${name}`)
  return await runEntry(ctx, tool, { ...principal, credential, args })
}

/* Whether the named tool needs qivo:write. A known tool does unless its flag
 * is exactly 'read' (needsWrite fails closed). An unknown name needs no write
 * scope, because the dispatcher answers it with -32602 before any runner
 * exists. */
const toolWrites = (name: string): boolean => {
  const tool = TOOL_INDEX.get(name)
  return tool !== undefined && needsWrite(tool)
}

/* ------------------------------------------------------------ the transport */

const unauthorized = (message: string): Response =>
  new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: withCors({
      'Content-Type': 'application/json',
      // Clients use this scope set for their first authorization request.
      // Planning needs writes; consent can still narrow the grant to reading.
      'WWW-Authenticate': `Bearer resource_metadata="${mcpResourceMetadata()}", scope="${OAUTH_SCOPES.join(' ')}"`,
    }),
  })

/* The answer to a request whose credential its organization's deletion
 * stopped (machine/auth.ts AuthResult), the deletion's own refusal: a 403,
 * not a 401 that would send an OAuth client to sign in again. */
const orgDeleting = (): Response => jsonRes(403, { error: ORG_DELETING })

/* The 429 for a request past the rate limit, which names the seconds left
 * in the minute's window in its sentence and in Retry-After. The
 * per-profile limit answers tooManyRequests; the deployment-wide ingress
 * limit answers serviceBusy, which does not blame the caller's own rate. */
const rateLimited = (sentence: (seconds: number) => string = tooManyRequests): Response => {
  const seconds = machineRetryAfter()
  return new Response(JSON.stringify({ error: sentence(seconds) }), {
    status: 429,
    headers: withCors({ 'Content-Type': 'application/json', 'Retry-After': String(seconds) }),
  })
}

/* The 503 for a write before dispatch, such as the per-call stamp, that kept
 * conflicting with other writes or running out of time (WRITE_CONFLICT),
 * with the refusal's sentence `message`. No tool ran, so the request changed
 * nothing and can be sent again. A tool's own write that kept failing so
 * answers that sentence as its error result. */
const writeConflict = (message: string): Response =>
  new Response(JSON.stringify({ error: message }), {
    status: 503,
    headers: withCors({
      'Content-Type': 'application/json',
      'Retry-After': String(WRITE_CONFLICT_RETRY_AFTER),
    }),
  })

/* The OAuth step-up before dispatch. It answers HTTP 403 insufficient_scope
 * when the grant lacks qivo:read, or lacks qivo:write while any call in the
 * body names a tool whose registry entry is a write; null lets it through. */
const scopeChallenge = (bodyText: string, scopes: string[]): Response | null => {
  let needsWrite = false
  try {
    const parsed: unknown = JSON.parse(bodyText)
    const messages = Array.isArray(parsed) ? parsed : [parsed]
    needsWrite = messages.some((message) => {
      if (!message || typeof message !== 'object') return false
      const rpc = message as { method?: unknown; params?: { name?: unknown } }
      return (
        rpc.method === 'tools/call' &&
        typeof rpc.params?.name === 'string' &&
        toolWrites(rpc.params.name)
      )
    })
  } catch {
    return null
  } // The dispatcher owns parse errors.
  if (scopes.includes('qivo:read') && (!needsWrite || scopes.includes('qivo:write'))) return null
  const required = needsWrite ? 'qivo:read qivo:write' : 'qivo:read'
  return new Response(
    JSON.stringify({
      error: 'insufficient_scope',
      error_description: `This connection requires ${required}.`,
    }),
    {
      status: 403,
      headers: withCors({
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer error="insufficient_scope", resource_metadata="${mcpResourceMetadata()}", scope="${required}"`,
      }),
    },
  )
}

/* 405 for every non-POST verb, BEFORE any auth or work (an old client
 * probing for the removed GET stream must not cost a function call). */
const notAllowed = answerAfterBody(async () => {
  return new Response(
    JSON.stringify({ error: 'stateless MCP server, which takes JSON-RPC by POST only' }),
    {
      status: 405,
      headers: withCors({ Allow: 'POST, OPTIONS', 'Content-Type': 'application/json' }),
    },
  )
})

const preflight = answerAfterBody(async () => {
  return new Response('ok', {
    status: 200,
    headers: withCors({ 'Content-Type': 'text/plain;charset=UTF-8' }),
  })
})

/* The OAuth connection a request runs as, in webhook ownership's shape. */
const oauthOwner = (live: {
  profileId: string
  connectionId: string
  connectionRowId: string
}): EventOwner => ({
  profile_id: live.profileId,
  credential_table: 'oauth_connections',
  credential_id: live.connectionId,
  credential_row_id: live.connectionRowId,
})

/* The MCP POST handler. Every failure that mcpResponse does not answer
 * itself, from the ingress count on, gets a JSON body with CORS. A write
 * that kept conflicting or running out of time (WRITE_CONFLICT) gets the
 * retryable 503, and
 * anything else a 500 with INTERNAL_ERROR, because its own text can hold a
 * stack trace. */
const mcpPost = answerAfterBody(async (ctx, request) => {
  try {
    return await mcpResponse(ctx, request)
  } catch (e) {
    if (e instanceof ConvexError && (e.data as Refusal).reason === WRITE_CONFLICT)
      return writeConflict((e.data as Refusal).message)
    return jsonRes(500, { error: internalError(e) })
  }
})

/* Answers an MCP POST. It counts the request at ingress, authenticates it,
 * stamps the call and then dispatches it. Every mutation it runs retries
 * write conflicts and time outs (conflictRetrying). It answers the auth-to-dispatch race
 * itself and throws every other failure to mcpPost. */
/* The demo's answer to every MCP request. It accepts no credential and has no
 * authorization server, so it names none for a client to discover. */
const demoUnavailable = (): Response =>
  new Response(
    JSON.stringify({
      error: 'The Qivo demo does not serve MCP. Connect your client to a regular Qivo workspace.',
    }),
    { status: 403, headers: withCors({ 'Content-Type': 'application/json' }) },
  )

async function mcpResponse(ctx: ActionCtx, request: Request): Promise<Response> {
  if (isDemoDeployment()) return demoUnavailable()
  const runMutation = conflictRetrying(ctx)
  if (!(await runMutation(internal.billingMetering.ingress, { shard: ingressShard() })))
    return rateLimited(serviceBusy)
  // Bearer only — no X-Api-Key on MCP; the 'Bearer ' prefix match is
  // case-sensitive with one space (a lowercase `bearer` falls to `missing`)
  const auth = request.headers.get('Authorization') ?? ''
  const secret = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (secret.startsWith('qvo_')) {
    const tokenHash = await sha256hex(secret.slice(4))
    const resource = mcpResource()
    const credential = await ctx.runQuery(internal.oauthAccess.lookupAccess, {
      tokenHash,
      resource,
    })
    // whether a grant that lookupAccess refused, or that went before touch
    // stamped it, stopped only for its organization's deletion
    const deleting = () =>
      ctx.runQuery(internal.oauthAccess.refusedForDeletion, { tokenHash, resource })
    if (
      !credential ||
      !(await runMutation(internal.oauthAccess.touch, { id: credential.connectionId }))
    )
      return (await deleting())
        ? orgDeleting()
        : unauthorized('OAuth connection is invalid, expired or disconnected')
    if (
      !(await runMutation(internal.billingMetering.oauthCall, {
        connection_id: credential.connectionId,
      }))
    )
      return rateLimited()
    const body = await readBody(request)
    if (body === null) return jsonRes(413, TOO_LARGE)
    if (!body.utf8) return jsonRes(400, NOT_UTF8)
    const challenge = scopeChallenge(body.text, credential.scopes)
    if (challenge) return challenge
    const liveGrant = async () => {
      const live = await ctx.runQuery(internal.oauthAccess.lookupAccess, { tokenHash, resource })
      return live?.connectionRowId === credential.connectionRowId &&
        live.profileId === credential.profileId
        ? live
        : null
    }
    try {
      return await dispatchMcp({
        headers: request.headers,
        bodyText: body.text,
        runEvent: async (method, params) => {
          const live = await liveGrant()
          if (!live?.scopes.includes('qivo:read'))
            return {
              error: {
                code: -32012,
                message:
                  !live && (await deleting())
                    ? ORG_DELETING
                    : 'OAuth connection is invalid, expired or disconnected',
              },
            }
          const params_json = eventParamsJson(params)
          if (params_json === null) return EVENT_PARAMS_NOT_FINITE
          return ctx.runAction(internal.webhookActions.manage, {
            owner: oauthOwner(live),
            method,
            params_json,
          })
        },
        runTool: async (name, args) => {
          // Both protocol versions enter this same gate. Recheck the live grant
          // on every tool in a batch, alongside the existing permission checks,
          // and pass its live access, so scopes narrowed mid-session apply.
          const live = await liveGrant()
          if (!live)
            throw forbidden(
              (await deleting())
                ? ORG_DELETING
                : 'OAuth connection is invalid, expired or disconnected',
            )
          const scope = toolWrites(name) ? 'qivo:write' : 'qivo:read'
          if (!live.scopes.includes(scope))
            throw forbidden(`This connection does not have the ${scope} scope.`)
          return runTool(
            ctx,
            { callerId: live.profileId, access: live.access },
            oauthOwner(live),
            name,
            args,
          )
        },
      })
    } catch (error) {
      if (
        error instanceof ConvexError &&
        [CALLER_GONE, CALLER_DEACTIVATED].includes((error.data as Refusal).reason || '')
      )
        return unauthorized('OAuth connection is invalid, expired or disconnected')
      throw error
    }
  }
  const res = await authenticateSecret(ctx, secret)
  // `=== false` (not `!res.ok`): the root tsconfig typechecks this file via
  // _generated/api.d.ts under strict:false, where truthiness narrowing of the
  // discriminant does not apply
  if (res.ok === false)
    return res.why === 'org_deleting' ? orgDeleting() : unauthorized(mcpAuth401(res))
  const cred = res.cred
  // per-call last_used_at stamp — every authenticated request, before any
  // routing or work, even ones that then answer 400
  const allowed = await runMutation(internal.machine.auth.touchCredential, {
    table: cred.isAgent ? 'agent_keys' : 'mcp_tokens',
    tokenId: cred.tokenId,
    rowId: cred.rowId,
    profileId: cred.profileId,
    now: new Date().toISOString(),
  })
  if (allowed === null)
    return (await goneWithDeletion(ctx, secret))
      ? orgDeleting()
      : unauthorized('Credential is no longer valid')
  if (!allowed) return rateLimited()
  const body = await readBody(request)
  if (body === null) return jsonRes(413, TOO_LARGE)
  if (!body.utf8) return jsonRes(400, NOT_UTF8)
  // the exact credential row this request runs as, for get_me and events/*
  const owner: EventOwner = {
    profile_id: cred.profileId,
    credential_table: cred.isAgent ? 'agent_keys' : 'mcp_tokens',
    credential_id: cred.tokenId,
    credential_row_id: cred.rowId,
  }
  try {
    return await dispatchMcp({
      headers: request.headers,
      bodyText: body.text,
      runTool: (name, args) =>
        runTool(ctx, { callerId: cred.profileId, access: cred.access }, owner, name, args),
      runEvent: async (method, params) => {
        const params_json = eventParamsJson(params)
        if (params_json === null) return EVENT_PARAMS_NOT_FINITE
        return ctx.runAction(internal.webhookActions.manage, { owner, method, params_json })
      },
    })
  } catch (e) {
    // the auth-to-dispatch race: the profile flipped between lookup and
    // dispatch — answer the same 401 the auth would have given
    if (e instanceof ConvexError) {
      const reason = (e.data as Refusal).reason
      if (reason === CALLER_GONE || reason === CALLER_DEACTIVATED) {
        return unauthorized(cred.isAgent ? MCP_AUTH_401.agent : MCP_AUTH_401.person)
      }
    }
    throw e
  }
}

export function registerMcpRoutes(http: HttpRouter): void {
  http.route({ path: '/mcp', method: 'POST', handler: mcpPost })
  http.route({ path: '/mcp', method: 'OPTIONS', handler: preflight })
  // explicit per-verb 405s with the deployed body — Convex's own
  // method-mismatch answer has the wrong shape (HEAD stays unregistrable,
  // accepted edge)
  http.route({ path: '/mcp', method: 'GET', handler: notAllowed })
  http.route({ path: '/mcp', method: 'DELETE', handler: notAllowed })
  http.route({ path: '/mcp', method: 'PUT', handler: notAllowed })
  http.route({ path: '/mcp', method: 'PATCH', handler: notAllowed })
}
