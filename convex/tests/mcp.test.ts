/* The /mcp surface (phase 8): byte-pinned transport conformance plus the
 * per-tool behavior suite over the internal fns. Transport tests drive the
 * REAL route via convex-test
 * t.fetch — auth, per-call stamp, both protocol legs, tools included. */
/// <reference types="vite/client" />

import type { WithoutSystemFields } from 'convex/server'
import { describe, expect, test } from 'vitest'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { OWN_READS } from '../lib/access'
import { LIMITS } from '../lib/limits'
import { sha256hex } from '../machine/auth'
import {
  activityFor,
  drainActivity,
  expectRefusal,
  messagesFor,
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  plantProject,
  plantSeat,
  plantSubscription,
  type T,
  TODAY,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { keyOrg } from './nameKeys.setup'
import { withReach } from './projectReach.setup'
import { itemFor, plantCredential, storedRows } from './trash.setup'

/* ------------------------------------------------------------ wire helpers */

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string }
const f = (t: T) => t as unknown as { fetch(path: string, init?: FetchInit): Promise<Response> }
const bodyOf = (r: Response): Promise<string> =>
  (r as unknown as { text(): Promise<string> }).text()

const QVT = `qvt_${'a1b2c3d4'.repeat(6)}`
const QVA = `qva_${'f9e8d7c6'.repeat(6)}`

async function mintToken(
  t: T,
  profile: Doc<'profiles'>,
  secret: string,
  access: Doc<'mcp_tokens'>['access'] = 'write',
): Promise<void> {
  const token_hash = await sha256hex(secret)
  await t.run(async (ctx) => {
    await ctx.db.insert('mcp_tokens', {
      id: uuid(),
      profile_id: profile.id,
      name: 'capture token',
      token_prefix: secret.slice(0, 11),
      token_hash,
      access,
      created_at: NOW,
    })
  })
}

async function mintKey(t: T, agent: Doc<'profiles'>, secret: string): Promise<void> {
  const key_hash = await sha256hex(secret)
  await t.run(async (ctx) => {
    await ctx.db.insert('agent_keys', {
      id: uuid(),
      profile_id: agent.id,
      name: 'Default key',
      key_prefix: secret.slice(0, 11),
      key_hash,
      created_at: NOW,
    })
  })
}

const BOTH_ACCEPT = 'application/json, text/event-stream'

function post(
  t: T,
  secret: string | null,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: BOTH_ACCEPT,
    ...headers,
  }
  if (secret !== null && h.Authorization === undefined) h.Authorization = `Bearer ${secret}`
  return f(t).fetch('/mcp', { method: 'POST', headers: h, body })
}

/* The modern _meta envelope, as the capture's client sent it. */
const env = (pv = '2026-07-28'): Record<string, unknown> => ({
  'io.modelcontextprotocol/protocolVersion': pv,
  'io.modelcontextprotocol/clientInfo': { name: 'phase8-capture', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
})

const legacyBody = (method: string, params: unknown, id?: number): string =>
  JSON.stringify(
    id === undefined ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method, params, id },
  )

/* -------------------------------- expected bytes, transcribed from capture */

const E401_MISSING = '{"error":"missing credential (Authorization: Bearer qvt_… or qva_…)"}'
const E401_PERSON = '{"error":"unknown, expired or revoked MCP token"}'
const E401_AGENT = '{"error":"unknown, revoked or deactivated agent key"}'
const E405 = '{"error":"stateless MCP server, which takes JSON-RPC by POST only"}'
const E32700 =
  '{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error: Invalid JSON"},"id":null}'
const E32600_EMPTY =
  '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Bad Request: empty JSON-RPC batch"},"id":null}'
const E32600_INVALID =
  '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Bad Request: the request body is not a valid JSON-RPC message"},"id":null}'
const E406 =
  '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Not Acceptable: Client must accept both application/json and text/event-stream"},"id":null}'

/* The instructions of the initialize and server/discover answers. */
const INSTRUCTIONS = [
  'Qivo plans work as projects, sub-projects and tasks. For tasks assigned to you, call list_tasks with assignee_id "me". Add status ["todo","progress","review"] to keep only current tasks.',
  '- owner_id "me" with that status lists what is yours to act on now, reviews included. You need no get_me call and no project for either, and "me" is the user this credential acts as.',
  '- The statuses are backlog, todo, progress, review and done, which the app names Backlog, To Do, In Progress, In Review and Done. Without status, a list also holds Backlog and Done tasks and groups, the tasks that have subtasks.',
  '- To find a task by its words, call list_tasks with search. It searches every project you can read that is not archived, and project narrows it to one.',
  '- A task ref is a key such as QN-482, its number or its uuid. A project ref is its number, key or uuid.',
  '- A list that answers next_cursor holds one page. Pass next_cursor back as cursor, with the same other arguments, until it is null. A page can hold fewer rows than limit, even none.',
  '- list_tasks rows leave out the description unless the call sends include_description: true. get_task reads one task with its description.',
  "- get_me answers your user id, your organization's settings, such as the first day of its week, and whether this credential can make changes. Call it when you need one of those.",
  '- A read-only credential has every tool that changes data refused. Tell the person instead of retrying. A personal token or an OAuth connection cannot gain access later, so making changes takes a new token created with Allow changes, or a new connection approved with it. An agent key can make changes once an organization admin makes its agent an active Standard user.',
  '- A refusal that says the request changed nothing and to send it again is safe to send again unchanged. A refusal that says a field changed since you read it means the record changed after your read, so read it again before you decide.',
].join('\n')

const SERVER_INFO = { name: 'qivo', version: '1.0.0' }
const SERVER_META = { 'io.modelcontextprotocol/serverInfo': SERVER_INFO }
const SHA_QIVO_ICON = '6c78e74af42721d488f5b49a486cfdd5f3aaf6336df69a64da891aaaa11cfcf9'

async function serverInfoWithIcon(body: string) {
  const base64 = /"src":"data:image\/png;base64,([^"]+)"/.exec(body)?.[1] ?? ''
  expect(await sha256hex(base64), 'Qivo icon in serverInfo').toBe(SHA_QIVO_ICON)
  return {
    ...SERVER_INFO,
    icons: [{ src: `data:image/png;base64,${base64}`, mimeType: 'image/png', sizes: ['64x64'] }],
  }
}

const frame = (dataJson: string): string => `event: message\ndata: ${dataJson}\n\n`
const initFrame = (pv: string, id: number, serverInfo: typeof SERVER_INFO): string =>
  frame(
    `{"result":{"protocolVersion":"${pv}","capabilities":{"tools":{"listChanged":true}},"serverInfo":${JSON.stringify(serverInfo)},"instructions":${JSON.stringify(INSTRUCTIONS)}},"jsonrpc":"2.0","id":${id}}`,
  )

/* Capture 40: the -32603 message is a pretty-printed zod issue array. */
const ZOD_NO_PARAMS =
  '[\n  {\n    "expected": "object",\n    "code": "invalid_type",\n    "path": [\n      "params"\n    ],\n    "message": "Invalid input: expected object, received undefined"\n  }\n]'

const SHA_TOOLS_LEGACY = '65fac8554f92611813519c4b84b7ca40be5b9f7ed4a9297c08e0e0946040fe9b'
const SHA_TOOLS_MODERN = 'db3a8e115939e51474aa8c0e6ac57d1c78c2017b9759ddaa7b9b341549e61719'

/* ----------------------------------------------------------------- fixture */

type Fx = OrgFixture & { t: T }

/* withOrg + the machine actor: the fixture agent holds a 'user' grant on the
 * meta (reads/writes sub + sub2, blind to hidden). */
async function machineOrg(): Promise<Fx> {
  const t = newT()
  const fx = await withReadingAdmin(t)
  await t.run(async (ctx) => {
    await ctx.db.insert('project_access', {
      project_id: fx.meta.id,
      profile_id: fx.agent.id,
      level: 'user',
    })
  })
  return { t, ...fx }
}

async function plantAgent(
  t: T,
  org_id: string,
  over: Partial<WithoutSystemFields<Doc<'profiles'>>> = {},
): Promise<Doc<'profiles'>> {
  return await t.run(async (ctx) => {
    const _id = await ctx.db.insert('profiles', {
      id: uuid(),
      org_id,
      name: 'Beta agent',
      initials: 'BA',
      color: '#204060',
      org_role: 'user',
      active: true,
      kind: 'agent',
      created_at: NOW,
      ...over,
    })
    return (await ctx.db.get(_id)) as Doc<'profiles'>
  })
}

const grant = (t: T, project_id: string, profile_id: string, level: 'user' | 'viewer') =>
  t.run(async (ctx) => {
    await ctx.db.insert('project_access', { project_id, profile_id, level })
  })

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>

/* ------------------------------------------------------ transport: shells */

describe('transport shells (405 / OPTIONS / 401)', () => {
  test('OPTIONS answers ok with the exact CORS surface', async () => {
    const t = newT()
    const res = await f(t).fetch('/mcp', { method: 'OPTIONS' })
    expect(res.status).toBe(200)
    expect(await bodyOf(res)).toBe('ok')
    expect(res.headers.get('Content-Type')).toBe('text/plain;charset=UTF-8')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe(
      'authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id',
    )
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, DELETE, OPTIONS')
  })

  test('every non-POST verb is 405 with the deployed body, before auth', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    for (const method of ['GET', 'DELETE', 'PUT', 'PATCH']) {
      // without auth
      const bare = await f(fx.t).fetch('/mcp', { method })
      expect(bare.status).toBe(405)
      expect(await bodyOf(bare)).toBe(E405)
      expect(bare.headers.get('Allow')).toBe('POST, OPTIONS')
      expect(bare.headers.get('Content-Type')).toBe('application/json')
      // with VALID auth — still 405 (405-before-auth, capture 02/03/37)
      const authed = await f(fx.t).fetch('/mcp', {
        method,
        headers: { Authorization: `Bearer ${QVT}` },
      })
      expect(authed.status).toBe(405)
      expect(await bodyOf(authed)).toBe(E405)
    }
  })

  test('the three 401 sentences + WWW-Authenticate, lowercase bearer falls to missing', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const cases: [Record<string, string>, string][] = [
      [{}, E401_MISSING], // no Authorization at all
      [
        { Authorization: 'Bearer qvt_deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
        E401_PERSON,
      ],
      [
        { Authorization: 'Bearer qva_deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
        E401_AGENT,
      ],
      [{ Authorization: `bearer ${QVT}` }, E401_MISSING], // case-sensitive 'Bearer ' prefix
      [{ Authorization: `Bearer x_${QVT}` }, E401_MISSING], // bad prefix, no DB hit
    ]
    for (const [headers, expected] of cases) {
      const res = await post(fx.t, null, '{}', headers)
      expect(res.status).toBe(401)
      expect(await bodyOf(res)).toBe(expected)
      expect(res.headers.get('WWW-Authenticate')).toBe(
        `Bearer resource_metadata="${process.env.CONVEX_SITE_URL}/.well-known/oauth-protected-resource/mcp", scope="qivo:read qivo:write offline_access"`,
      )
      expect(res.headers.get('Content-Type')).toBe('application/json')
    }
  })

  test('revoked token / unclaimed seat / deactivated agent collapse per leg', async () => {
    const fx = await machineOrg()
    // revoked qvt_
    const revoked = `qvt_${'11223344'.repeat(6)}`
    await mintToken(fx.t, fx.admin, revoked)
    await fx.t.run(async (ctx) => {
      const row = await ctx.db
        .query('mcp_tokens')
        .withIndex('by_hash', (q) => q.eq('token_hash', ''))
        .first()
      void row // (hash lookup below instead — patch by profile)
      for (const tok of await ctx.db
        .query('mcp_tokens')
        .withIndex('by_profile', (q) => q.eq('profile_id', fx.admin.id))
        .collect()) {
        await ctx.db.patch(tok._id, { revoked_at: NOW })
      }
    })
    expect(await bodyOf(await post(fx.t, revoked, '{}'))).toBe(E401_PERSON)
    // a person token on an UNCLAIMED seat (no auth_user_id) — wrong_kind
    const seat = await plantSeat(fx.t, { org_id: fx.org.id, auth_user_id: undefined })
    const seatTok = `qvt_${'55667788'.repeat(6)}`
    await mintToken(fx.t, seat, seatTok)
    expect(await bodyOf(await post(fx.t, seatTok, '{}'))).toBe(E401_PERSON)
    // deactivated agent — the agent-leg collapse
    await mintKey(fx.t, fx.agent, QVA)
    await fx.t.run(async (ctx) => {
      const rows = await ctx.db
        .query('profiles')
        .withIndex('by_uuid', (q) => q.eq('id', fx.agent.id))
        .collect()
      await ctx.db.patch(rows[0]._id, { active: false })
    })
    expect(await bodyOf(await post(fx.t, QVA, '{}'))).toBe(E401_AGENT)
  })

  test('last_used_at stamps on every authenticated request, even a 400', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const res = await post(fx.t, QVT, '{"jsonrpc": "2.0",') // malformed JSON
    expect(res.status).toBe(400)
    expect(await bodyOf(res)).toBe(E32700)
    const stamped = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('mcp_tokens')
          .withIndex('by_profile', (q) => q.eq('profile_id', fx.admin.id))
          .first(),
    )
    expect(stamped?.last_used_at).toBeDefined()
  })
})

/* ----------------------------------------------- transport: body + legs */

describe('body shape and leg selection', () => {
  test('malformed JSON / empty batch / non-JSON-RPC object — exact bodies', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const cases: [string, string][] = [
      ['{"jsonrpc": "2.0",', E32700],
      ['[]', E32600_EMPTY],
      ['{"hello":"world"}', E32600_INVALID],
      ['[{"jsonrpc":"2.0","id":1},{"jsonrpc":"2.0","id":2}]', E32600_INVALID], // multi-batch (uncaptured, chosen)
    ]
    for (const [body, expected] of cases) {
      const res = await post(fx.t, QVT, body)
      expect(res.status).toBe(400)
      expect(await bodyOf(res)).toBe(expected)
      expect(res.headers.get('Content-Type')).toBe('application/json')
    }
  })

  test('legacy Accept gate: both media types required, */* fails; modern leg has no gate', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const listBody = legacyBody('tools/list', {}, 2)
    for (const accept of ['application/json', 'text/event-stream', '*/*']) {
      const res = await post(fx.t, QVT, listBody, { Accept: accept })
      expect(res.status).toBe(406)
      expect(await bodyOf(res)).toBe(E406)
      expect(res.headers.get('Content-Type')).toBe('application/json')
    }
    // absent Accept — same gate (capture 34, curl default was */*; both 406)
    const noAccept = await f(fx.t).fetch('/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${QVT}`, 'Content-Type': 'application/json' },
      body: listBody,
    })
    expect(noAccept.status).toBe(406)
    // MODERN with Accept: application/json only → served (capture 41)
    const modern = await post(
      fx.t,
      QVT,
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: { _meta: env() }, id: 3 }),
      {
        Accept: 'application/json',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/list',
      },
    )
    expect(modern.status).toBe(200)
  })

  test('legacy initialize includes the icon only when it negotiates 2025-11-25', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const init = (pv: string): string =>
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'initialize',
        params: {
          protocolVersion: pv,
          capabilities: {},
          clientInfo: { name: 'phase8-capture', version: '1.0.0' },
        },
        id: 1,
      })
    const cases: [string, string][] = [
      ['2024-11-05', '2024-11-05'],
      ['2025-06-18', '2025-06-18'],
      ['2025-03-26', '2025-03-26'], // uncaptured member of the SDK list
      ['2025-11-25', '2025-11-25'],
      ['2026-07-28', '2025-11-25'], // the modern revision sent RAW is not a legacy version
      ['1999-01-01', '2025-11-25'],
    ]
    for (const [asked, negotiated] of cases) {
      const res = await post(fx.t, QVT, init(asked))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('text/event-stream')
      expect(res.headers.get('Cache-Control')).toBe('no-cache, no-transform')
      const body = await bodyOf(res)
      const info = negotiated === '2025-11-25' ? await serverInfoWithIcon(body) : SERVER_INFO
      expect(body).toBe(initFrame(negotiated, 1, info))
    }
    // params-less initialize → -32603 with the pretty zod issue array (capture 40)
    const bare = await post(fx.t, QVT, '{"jsonrpc":"2.0","method":"initialize","id":1}')
    expect(bare.status).toBe(200)
    expect(await bodyOf(bare)).toBe(
      frame(
        `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":${JSON.stringify(ZOD_NO_PARAMS)}}}`,
      ),
    )
  })

  test('notifications answer 202 with no body and no content-type, both legs', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const legacy = await post(fx.t, QVT, '{"jsonrpc":"2.0","method":"notifications/initialized"}')
    expect(legacy.status).toBe(202)
    expect(await bodyOf(legacy)).toBe('')
    expect(legacy.headers.get('Content-Type')).toBeNull()
    const modern = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: { _meta: env() },
      }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'notifications/initialized' },
    )
    expect(modern.status).toBe(202)
    expect(await bodyOf(modern)).toBe('')
    expect(modern.headers.get('Content-Type')).toBeNull()
  })

  test('ping lives on the legacy leg; modern 404s removed methods with -32601', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const ping = await post(fx.t, QVT, legacyBody('ping', {}, 5))
    expect(ping.status).toBe(200)
    expect(await bodyOf(ping)).toBe(frame('{"result":{},"jsonrpc":"2.0","id":5}'))
    // modern initialize (capture 21) and ping (capture 31) → 404 -32601
    const mInit = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'initialize',
        params: {
          protocolVersion: '2026-07-28',
          capabilities: {},
          clientInfo: { name: 'phase8-capture', version: '1.0.0' },
          _meta: env(),
        },
        id: 1,
      }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'initialize' },
    )
    expect(mInit.status).toBe(404)
    expect(await bodyOf(mInit)).toBe(
      '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Method not found"}}',
    )
    const mPing = await post(
      fx.t,
      QVT,
      JSON.stringify({ jsonrpc: '2.0', method: 'ping', params: { _meta: env() }, id: 25 }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'ping' },
    )
    expect(mPing.status).toBe(404)
    expect(await bodyOf(mPing)).toBe(
      '{"jsonrpc":"2.0","id":25,"error":{"code":-32601,"message":"Method not found"}}',
    )
  })

  test('tools/list reproduces the pinned bytes on both legs', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    // legacy: SSE frame around the id:2 result
    const legacy = await post(fx.t, QVT, legacyBody('tools/list', {}, 2))
    expect(legacy.status).toBe(200)
    expect(legacy.headers.get('Content-Type')).toBe('text/event-stream')
    const body = await bodyOf(legacy)
    expect(body.startsWith('event: message\ndata: ')).toBe(true)
    expect(body.endsWith('\n\n')).toBe(true)
    const dataJson = body.slice('event: message\ndata: '.length, -2)
    const catalogue = JSON.parse(dataJson) as { result: { tools: { name: string }[] } }
    expect(catalogue.result.tools.map((tool) => tool.name)).toEqual([
      'get_me',
      'list_teams',
      'list_team_members',
      'list_projects',
      'list_users',
      'list_project_users',
      'update_user',
      'list_tasks',
      'get_task',
      'list_task_related',
      'list_comments',
      'add_comment',
      'create_task',
      'update_task',
      'delete_task',
      'set_task_link',
      'list_labels',
      'set_label',
      'delete_attachment',
      'start_attachment_upload',
      'confirm_attachment_upload',
      'attach_text_file',
      'list_task_activity',
      'get_workload',
      'update_comment',
      'delete_comment',
      'list_inbox',
      'update_inbox',
      'set_following',
      'get_project',
      'list_project_related',
      'create_project',
      'update_project',
      'set_project_access',
      'set_milestone',
      'delete_milestone',
      'set_team',
      'set_team_member',
    ])
    expect(JSON.stringify(catalogue.result.tools)).not.toMatch(/\bissues?\b|_issues?\b/)
    expect(await sha256hex(dataJson)).toBe(SHA_TOOLS_LEGACY)
    // a BATCH OF ONE is served as the identical single non-array response
    const batched = await post(fx.t, QVT, `[${legacyBody('tools/list', {}, 2)}]`)
    expect(await bodyOf(batched)).toBe(body)
    // modern: plain JSON with resultType + cache hints + serverInfo _meta (id:3)
    const modern = await post(
      fx.t,
      QVT,
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: { _meta: env() }, id: 3 }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' },
    )
    expect(modern.status).toBe(200)
    expect(modern.headers.get('Content-Type')).toBe('application/json')
    expect(await sha256hex(await bodyOf(modern))).toBe(SHA_TOOLS_MODERN)
  })

  test('every tool repeats its title in its annotations on both legs', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const legacy = await bodyOf(await post(fx.t, QVT, legacyBody('tools/list', {}, 2)))
    const modern = await bodyOf(
      await post(
        fx.t,
        QVT,
        JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: { _meta: env() }, id: 3 }),
        { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' },
      ),
    )
    for (const json of [legacy.slice('event: message\ndata: '.length, -2), modern]) {
      const { tools } = (
        JSON.parse(json) as {
          result: { tools: { title: string; annotations: { title?: string } }[] }
        }
      ).result
      const titles = tools.map((tool) => tool.title)
      expect(titles).toContain('Who am I')
      expect(tools.map((tool) => tool.annotations.title)).toEqual(titles)
    }
  })

  test('old task tool names are refused on both protocol legs', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    for (const name of [
      'list_issues',
      'get_issue',
      'create_issue',
      'update_issue',
      'delete_issue',
    ]) {
      for (const modern of [false, true]) {
        const res = await post(
          fx.t,
          QVT,
          legacyBody('tools/call', { name, arguments: {}, ...(modern ? { _meta: env() } : {}) }, 6),
          modern
            ? { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name }
            : {},
        )
        const body = await bodyOf(res)
        const rpc = JSON.parse(modern ? body : body.slice('event: message\ndata: '.length, -2))
        expect(rpc.error).toEqual({ code: -32602, message: `Tool ${name} not found` })
      }
    }
  })

  test('modern server/discover includes the Qivo icon in serverInfo', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const res = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'server/discover',
        params: { _meta: env() },
        id: 1,
      }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'server/discover' },
    )
    expect(res.status).toBe(200)
    const body = await bodyOf(res)
    expect(body).toBe(
      JSON.stringify({
        result: {
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: { listChanged: true }, events: {} },
          instructions: INSTRUCTIONS,
          resultType: 'complete',
          ttlMs: 3600000,
          cacheScope: 'private',
          _meta: { 'io.modelcontextprotocol/serverInfo': await serverInfoWithIcon(body) },
        },
        jsonrpc: '2.0',
        id: 1,
      }),
    )
  })

  test("instructions keep their first line within Codex's 250 characters and all within Claude Code's 4,096", async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const res = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'server/discover',
        params: { _meta: env() },
        id: 1,
      }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'server/discover' },
    )
    const { instructions } = parse(await bodyOf(res)).result as { instructions: string }
    expect(instructions.split('\n')[0].length).toBeLessThanOrEqual(250)
    expect(instructions.length).toBeLessThanOrEqual(4096)
  })

  test('modern header/envelope violations — the captured -32020/-32602/-32022 bodies', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    const mismatch = (sentence: string, header: string, id: number): string =>
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32020,
          message: `Bad Request: the request headers and body disagree: ${sentence}`,
          data: { mismatch: { header, body: sentence } },
        },
        id,
      })
    // 26: Mcp-Name disagrees with body
    const r26 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_teams', arguments: {}, _meta: env() },
        id: 20,
      }),
      {
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'list_projects',
      },
    )
    expect(r26.status).toBe(400)
    expect(await bodyOf(r26)).toBe(
      mismatch(
        'the body carries params.name="list_teams" but the Mcp-Name header names "list_projects"',
        'list_projects',
        20,
      ),
    )
    // 27: Mcp-Method disagrees with body
    const r27 = await post(
      fx.t,
      QVT,
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: { _meta: env() }, id: 21 }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call' },
    )
    expect(await bodyOf(r27)).toBe(
      mismatch(
        'the body names method tools/list but the Mcp-Method header names tools/call',
        'tools/call',
        21,
      ),
    )
    // 28: Mcp-Method missing on an enveloped request
    const r28 = await post(
      fx.t,
      QVT,
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: { _meta: env() }, id: 22 }),
      { 'MCP-Protocol-Version': '2026-07-28' },
    )
    expect(await bodyOf(r28)).toBe(
      mismatch(
        'the body names method tools/list but the required Mcp-Method header is absent',
        '(missing)',
        22,
      ),
    )
    // 38: Mcp-Name missing on modern tools/call
    const r38 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_teams', arguments: {}, _meta: env() },
        id: 26,
      }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call' },
    )
    expect(await bodyOf(r38)).toBe(
      mismatch(
        'the body carries params.name="list_teams" but the required Mcp-Name header is absent',
        '(missing)',
        26,
      ),
    )
    // 29: _meta missing clientCapabilities → -32602
    const meta29 = { ...env() }
    delete (meta29 as Record<string, unknown>)['io.modelcontextprotocol/clientCapabilities']
    const r29 = await post(
      fx.t,
      QVT,
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: { _meta: meta29 }, id: 23 }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' },
    )
    expect(r29.status).toBe(400)
    expect(await bodyOf(r29)).toBe(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32602,
          message:
            'Invalid _meta envelope for protocol revision 2026-07-28: io.modelcontextprotocol/clientCapabilities: missing',
          data: {
            envelope: { key: 'io.modelcontextprotocol/clientCapabilities', problem: 'missing' },
          },
        },
        id: 23,
      }),
    )
    // 30: unsupported protocolVersion → -32022 with data.supported
    const r30 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/list',
        params: { _meta: env('2099-01-01') },
        id: 24,
      }),
      { 'MCP-Protocol-Version': '2099-01-01', 'Mcp-Method': 'tools/list' },
    )
    expect(r30.status).toBe(400)
    expect(await bodyOf(r30)).toBe(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32022,
          message: 'Unsupported protocol version: 2099-01-01',
          data: { supported: ['2026-07-28'], requested: '2099-01-01' },
        },
        id: 24,
      }),
    )
  })

  test('tools/call error grammar: unknown tool, out-of-schema arg, uniform app refusal', async () => {
    const fx = await machineOrg()
    await mintToken(fx.t, fx.admin, QVT)
    // 19: unknown tool → protocol error at HTTP 200 (legacy)
    const r19 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'does_not_exist', arguments: {} },
        id: 6,
      }),
    )
    expect(r19.status).toBe(200)
    expect(await bodyOf(r19)).toBe(
      frame(
        '{"jsonrpc":"2.0","id":6,"error":{"code":-32602,"message":"Tool does_not_exist not found"}}',
      ),
    )
    // 20: out-of-schema argument → isError with the SDK validation prefix (legacy)
    const r20 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_tasks', arguments: { project: 'USB', limit: 'abc' } },
        id: 7,
      }),
    )
    expect(await bodyOf(r20)).toBe(
      frame(
        '{"result":{"content":[{"type":"text","text":"Input validation error: Invalid arguments for tool list_tasks: limit: Invalid input: expected number, received string"}],"isError":true},"jsonrpc":"2.0","id":7}',
      ),
    )
    // half a surrogate pair cannot reach a tool's function, so the schema
    // refuses it in any string argument before the task is looked up
    const half = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'add_comment', arguments: { ref: 'QN-999999', body: 'half \ud83c' } },
        id: 8,
      }),
    )
    expect(await bodyOf(half)).toBe(
      frame(
        '{"result":{"content":[{"type":"text","text":"Input validation error: Invalid arguments for tool add_comment: body: Invalid string: has an unpaired surrogate, which UTF-8 cannot encode"}],"isError":true},"jsonrpc":"2.0","id":8}',
      ),
    )
    // so does a string inside an object argument, which the tool passes on
    // to its function
    const callText = async (name: string, args: Record<string, unknown>) => {
      const res = await post(
        fx.t,
        QVT,
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name, arguments: args },
          id: 9,
        }),
      )
      const data = (await bodyOf(res)).replace(/^event: message\ndata: /, '')
      return (JSON.parse(data) as { result: { content: { text: string }[] } }).result.content[0]
        .text
    }
    const access = { project: 'ZZZ', user_id: uuid(), level: null }
    expect(
      await callText('set_project_access', { ...access, on_held_tasks: { reassign_to: '\ud83c' } }),
    ).toBe(
      'Input validation error: Invalid arguments for tool set_project_access: on_held_tasks: Invalid string: has an unpaired surrogate, which UTF-8 cannot encode',
    )
    // a whole pair is text, and the call reaches the tool
    expect(
      await callText('set_project_access', {
        ...access,
        on_held_tasks: { reassign_to: '\ud83c\udf21' },
      }),
    ).toBe('project "ZZZ" not found (or not visible to you)')
    // 17: app refusal is the BARE sentence (legacy)
    const r17 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'get_task', arguments: { ref: 'QN-999999' } },
        id: 4,
      }),
    )
    expect(await bodyOf(r17)).toBe(
      frame(
        '{"result":{"content":[{"type":"text","text":"task \\"QN-999999\\" not found (or not visible to you)"}],"isError":true},"jsonrpc":"2.0","id":4}',
      ),
    )
    // 25: the modern isError still carries resultType + serverInfo _meta
    const r25 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'get_task', arguments: { ref: 'QN-999999' }, _meta: env() },
        id: 2,
      }),
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'get_task' },
    )
    expect(r25.status).toBe(200)
    expect(await bodyOf(r25)).toBe(
      JSON.stringify({
        result: {
          content: [{ type: 'text', text: 'task "QN-999999" not found (or not visible to you)' }],
          isError: true,
          resultType: 'complete',
          _meta: SERVER_META,
        },
        jsonrpc: '2.0',
        id: 2,
      }),
    )
    // 39: modern out-of-schema arg keeps the modern result fields
    const r39 = await post(
      fx.t,
      QVT,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_tasks', arguments: { project: 'USB', limit: 'abc' }, _meta: env() },
        id: 27,
      }),
      {
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'list_tasks',
      },
    )
    expect(await bodyOf(r39)).toBe(
      JSON.stringify({
        result: {
          content: [
            {
              type: 'text',
              text: 'Input validation error: Invalid arguments for tool list_tasks: limit: Invalid input: expected number, received string',
            },
          ],
          isError: true,
          resultType: 'complete',
          _meta: SERVER_META,
        },
        jsonrpc: '2.0',
        id: 27,
      }),
    )
  })

  test('a qva_ agent key drives a full modern write round trip, provenance signed', async () => {
    const fx = await machineOrg()
    await mintKey(fx.t, fx.agent, QVA)
    await drainActivity(fx.t)
    const res = await post(
      fx.t,
      QVA,
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          name: 'create_task',
          arguments: { project: fx.meta.key, sub_project: fx.sub.key, title: 'Wire round trip' },
          _meta: env(),
        },
        id: 9,
      }),
      {
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'create_task',
      },
    )
    expect(res.status).toBe(200)
    const rpc = parse(await bodyOf(res)) as {
      result: { content: { text: string }[]; isError?: boolean }
    }
    expect(rpc.result.isError).toBeUndefined()
    const out = parse(rpc.result.content[0].text) as { id: string; key: string }
    expect(out.key).toMatch(/^QN-\d+$/)
    // the compact body and its key order are the wire
    expect(rpc.result.content[0].text).toBe(`{"id":"${out.id}","key":"${out.key}"}`)
    const commentRes = await post(
      fx.t,
      QVA,
      legacyBody(
        'tools/call',
        {
          name: 'add_comment',
          arguments: { ref: out.key, body: 'Wire task comment' },
          _meta: env(),
        },
        10,
      ),
      {
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'add_comment',
      },
    )
    expect(commentRes.status).toBe(200)
    const commentRpc = JSON.parse(await bodyOf(commentRes))
    expect(commentRpc.result.isError).toBeUndefined()
    const comment = JSON.parse(commentRpc.result.content[0].text)
    expect(comment).toEqual({
      id: expect.any(String),
      task: out.key,
      created_at: expect.any(String),
    })
    const events = await activityFor(fx.t, fx.org.id)
    expect(events).toHaveLength(1)
    expect(events[0].verb).toBe('created')
    expect(events[0].detail).toBe('via MCP')
    expect(events[0].actor_id).toBe(fx.agent.id)
    // per-call stamp on the key
    const key = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('agent_keys')
          .withIndex('by_profile', (q) => q.eq('profile_id', fx.agent.id))
          .first(),
    )
    expect(key?.last_used_at).toBeDefined()
  })
})

/* --------------------------------------------------------- tools: reads */

describe('read tools', () => {
  test('list_teams / list_team_members / list_projects / list_users shapes and key order', async () => {
    const fx = await machineOrg()
    await keyOrg(fx.t, fx.org.id)
    await withReach(fx.t)
    const teams = JSON.parse(
      await fx.t.query(internal.machine.mcp.listTeams, { callerId: fx.admin.id, access: 'read' }),
    )
    // a page of summaries, the cursor first; withOrg plants no count row,
    // so the count is null, never 0
    expect(teams).toEqual({
      next_cursor: null,
      teams: [{ id: fx.team.id, name: 'Hardware', member_count: null }],
    })
    expect(Object.keys(teams)).toEqual(['next_cursor', 'teams'])
    expect(Object.keys(teams.teams[0])).toEqual(['id', 'name', 'member_count'])
    const members = JSON.parse(
      await fx.t.query(internal.machine.mcp.listTeamMembers, {
        callerId: fx.admin.id,
        access: 'read',
        team_id: fx.team.id,
      }),
    )
    expect(members).toEqual({
      next_cursor: null,
      team: { id: fx.team.id, name: 'Hardware', member_count: null },
      members: [
        { id: fx.admin.id, name: 'admin', leader: false },
        { id: fx.user.id, name: 'user', leader: true },
      ],
    })
    expect(Object.keys(members)).toEqual(['next_cursor', 'team', 'members'])

    // guest reads only the granted meta tree; the admin reads the four
    // their grants reach, and an admin without grants none; each page in
    // tree order, the cursor first
    const guestPage = JSON.parse(
      await fx.t.query(internal.machine.mcp.listProjects, {
        callerId: fx.guest.id,
        access: 'read',
      }),
    ) as { next_cursor: string | null; projects: Record<string, unknown>[] }
    expect(Object.keys(guestPage)).toEqual(['next_cursor', 'projects'])
    expect(guestPage.next_cursor).toBeNull()
    const guestProjects = guestPage.projects
    expect(guestProjects.map((p) => p.key)).toEqual(['TBED', 'FW', 'PCB'])
    expect(Object.keys(guestProjects[0])).toEqual([
      'id',
      'key',
      'num',
      'name',
      'type',
      'parent_id',
      'team_id',
      'description',
      'archived',
      'archived_at',
      'access',
    ])
    expect(guestProjects[0].archived_at).toBeNull() // explicit null, never omitted
    const adminProjects = JSON.parse(
      await fx.t.query(internal.machine.mcp.listProjects, {
        callerId: fx.admin.id,
        access: 'read',
      }),
    ).projects as Record<string, unknown>[]
    expect(adminProjects.map((p) => p.key)).toEqual(['SKNK', 'TBED', 'FW', 'PCB'])
    const rowless = await plantSeat(fx.t, { org_id: fx.org.id, name: 'Ada', org_role: 'admin' })
    await keyOrg(fx.t, fx.org.id)
    expect(
      JSON.parse(
        await fx.t.query(internal.machine.mcp.listProjects, {
          callerId: rowless.id,
          access: 'read',
        }),
      ),
    ).toEqual({ next_cursor: null, projects: [] })

    const usersPage = JSON.parse(
      await fx.t.query(internal.machine.mcp.listUsers, { callerId: fx.agent.id, access: 'read' }),
    ) as { next_cursor: string | null; users: Record<string, unknown>[] }
    expect(Object.keys(usersPage)).toEqual(['next_cursor', 'users'])
    const users = usersPage.users
    const agentRow = users.find((u) => u.id === fx.agent.id)
    expect(agentRow).toBeDefined()
    expect(agentRow?.plannable_hours).toBeNull() // null for an agent, never 0
    expect(Object.keys(users[0])).toEqual([
      'id',
      'name',
      'org_role',
      'kind',
      'active',
      'plannable_hours',
    ])
    expect('email' in (users[0] as object)).toBe(false)
  })

  test('list_projects and get_project carry the caller access and archived, as REST does', async () => {
    const fx = await machineOrg()
    // Pia, a Standard user, may change FW's tasks and OLD's (an archived
    // sub-project) but only read PCB's; TBED is visible to her as FW's parent
    const pia = await plantSeat(fx.t, { org_id: fx.org.id, name: 'Pia' })
    const old = await plantProject(fx.t, {
      org_id: fx.org.id,
      type: 'project',
      parent_id: fx.meta.id,
      key: 'OLD',
      archived_at: NOW,
    })
    await grant(fx.t, fx.sub.id, pia.id, 'user')
    await grant(fx.t, fx.sub2.id, pia.id, 'viewer')
    await grant(fx.t, old.id, pia.id, 'user')
    await withReach(fx.t)
    type Access = 'read' | 'write'
    type Row = Record<string, unknown> & { key: string; access: { read: boolean; write: boolean } }
    const mcpRows = async (p: Doc<'profiles'>, access: Access, archived: boolean) =>
      JSON.parse(
        await fx.t.query(internal.machine.mcp.listProjects, { callerId: p.id, access, archived }),
      ).projects as Row[]
    const writes = async (p: Doc<'profiles'>, access: Access, archived = false) =>
      Object.fromEntries((await mcpRows(p, access, archived)).map((r) => [r.key, r.access.write]))

    // a Standard user writes where a grant gives User, not where it gives View
    expect(await writes(pia, 'write')).toEqual({ FW: true, PCB: false, TBED: false })
    expect(await writes(pia, 'write', true)).toEqual({ OLD: true })
    // a read-only credential caps every project at read
    expect(await writes(pia, 'read')).toEqual({ FW: false, PCB: false, TBED: false })
    expect(await writes(pia, 'read', true)).toEqual({ OLD: false })
    // a Viewer's User grant on TBED reaches no further than read
    expect(await writes(fx.viewer, 'write')).toEqual({ FW: false, PCB: false, TBED: false })
    // every returned row is readable; archived is archived_at as a boolean
    const active = await mcpRows(pia, 'write', false)
    expect(
      active.every((r) => r.access.read && r.archived === false && r.archived_at === null),
    ).toBe(true)
    expect((await mcpRows(pia, 'write', true))[0]).toMatchObject({
      key: 'OLD',
      archived: true,
      archived_at: NOW,
    })

    // each MCP row and get_project answer equals REST's for the same caller
    const callers: [Doc<'profiles'>, Access][] = [
      [pia, 'write'],
      [pia, 'read'],
      [fx.viewer, 'write'],
      [fx.agent, 'write'],
    ]
    for (const [p, access] of callers) {
      for (const archived of [false, true]) {
        const rows = await mcpRows(p, access, archived)
        expect(rows).toEqual(
          (
            await fx.t.query(internal.machine.rest.listProjects, {
              callerId: p.id,
              access,
              archived: String(archived),
            })
          ).projects,
        )
        for (const row of rows) {
          const one = parse(
            await fx.t.query(internal.machine.projects.mcpGetProject, {
              callerId: p.id,
              access,
              project: row.key,
            }),
          )
          expect(one).toMatchObject(row)
          expect(one).toEqual(
            await fx.t.query(internal.machine.rest.getProject, {
              callerId: p.id,
              access,
              ref: row.key,
            }),
          )
        }
      }
    }
  })

  test('list_project_users returns only visible real profiles and marks assignability', async () => {
    const fx = await machineOrg()
    const inactive = await plantSeat(fx.t, {
      org_id: fx.org.id,
      name: 'Inactive reporter',
      active: false,
    })
    const noAccess = await plantSeat(fx.t, { org_id: fx.org.id, name: 'No access' })
    await grant(fx.t, fx.meta.id, inactive.id, 'viewer')
    // the list walks the roster in name order, by each profile's name key
    await keyOrg(fx.t, fx.org.id)

    const page = JSON.parse(
      await fx.t.query(internal.machine.mcp.listProjectUsers, {
        callerId: fx.agent.id,
        access: 'read',
        project: 'FW',
      }),
    ) as { next_cursor: string | null; users: Record<string, unknown>[] }
    expect(Object.keys(page)).toEqual(['next_cursor', 'users'])
    expect(page.next_cursor).toBeNull()
    const rows = page.users
    expect(rows.map((row) => row.name)).toEqual([
      'admin',
      'guest',
      'Inactive reporter',
      'Relay',
      'user',
      'viewer',
    ])
    expect(rows.some((row) => row.id === noAccess.id)).toBe(false)
    expect(Object.keys(rows[0])).toEqual([
      'id',
      'name',
      'org_role',
      'kind',
      'active',
      'plannable_hours',
      'assignable',
    ])
    expect(rows.find((row) => row.id === inactive.id)?.assignable).toBe(false)
    expect(rows.find((row) => row.id === fx.viewer.id)?.assignable).toBe(false)
    expect(rows.find((row) => row.id === fx.agent.id)?.assignable).toBe(true)

    await expectRefusal(
      fx.t.query(internal.machine.mcp.listProjectUsers, {
        callerId: fx.agent.id,
        access: 'read',
        project: 'SKNK',
      }),
      'not_found',
      /^project "SKNK" not found \(or not visible to you\)$/,
    )
  })

  test('list_tasks search matches every partial word in any order across ID, title and description', async () => {
    const fx = await machineOrg()
    const task = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Add signed firmware updates and rollback',
      description: 'Release recovery checklist',
    })
    await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Add mobile updates',
    })
    for (const search of [
      'signed firm',
      'upd firm',
      'add back',
      'add rollback',
      'and add sign',
      '  BACK\tSIGN ',
      `qn-${task.num} firm`,
      'recovery firm',
      'signed mobile',
      'roll*back',
    ]) {
      const rows = (
        JSON.parse(
          await fx.t.query(internal.machine.mcp.listIssues, {
            today: TODAY,
            callerId: fx.guest.id,
            access: 'read',
            search,
          }),
        ) as { tasks: { id: string }[] }
      ).tasks
      expect(
        rows.map((row) => row.id),
        search,
      ).toEqual(search === 'signed mobile' || search === 'roll*back' ? [] : [task.id])
    }
    // a match in the text alone answers the row, which leaves the text out
    // unless the call asks for it
    const byText = async (args: Record<string, unknown>) =>
      (
        JSON.parse(
          await fx.t.query(internal.machine.mcp.listIssues, {
            today: TODAY,
            callerId: fx.guest.id,
            access: 'read',
            search: 'recovery checklist',
            ...args,
          }),
        ) as { tasks: Record<string, unknown>[] }
      ).tasks
    const [bare] = await byText({})
    expect(bare.id).toBe(task.id)
    expect(bare).not.toHaveProperty('description')
    expect(await byText({ include_description: true })).toMatchObject([
      { id: task.id, description: 'Release recovery checklist' },
    ])
  })

  test('list_tasks search also reads status, priority, assignee and label names', async () => {
    const fx = await machineOrg()
    const task = (extra: Partial<Doc<'issues'>>) =>
      plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id, ...extra })
    const bracket = await task({
      title: 'Bracket',
      status: 'review',
      priority: 'high',
      assignee_id: fx.user.id,
    })
    const group = await task({ title: 'Enclosure', status: 'review' })
    await task({ title: 'Gasket', status: 'todo', parent_id: group.id })
    await fx.t.run(async (ctx) => {
      const label_id = uuid()
      await ctx.db.insert('labels', {
        id: label_id,
        org_id: fx.org.id,
        name: 'Thermal',
        name_lower: 'thermal',
        color: '#4C9AFF',
        created_at: NOW,
      })
      await ctx.db.insert('issue_labels', { org_id: fx.org.id, issue_id: bracket.id, label_id })
    })
    const ids = async (search: string) =>
      (
        JSON.parse(
          await fx.t.query(internal.machine.mcp.listIssues, {
            today: TODAY,
            callerId: fx.guest.id,
            access: 'read',
            search,
          }),
        ) as { tasks: { id: string }[] }
      ).tasks.map((row) => row.id)
    for (const search of ['in review', 'high', 'user brack', 'thermal']) {
      expect(await ids(search), search).toEqual([bracket.id])
    }
    expect(await ids('enclosure review')).toEqual([])
    expect(await ids('thermal gasket')).toEqual([])
  })

  test('list_tasks: scope expansion, filters, uniform refusal, projection', async () => {
    const fx = await machineOrg()
    // created last, so creation order differs from project key order
    const i1 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Alpha widget',
      description: 'Mount it on the rail',
      assignee_id: fx.user.id,
      reporter_id: fx.viewer.id,
      created_by: fx.agent.id,
      created_at: '2026-01-03T00:00:00.000Z',
    })
    const i2 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub2.id,
      title: 'Beta gadget',
      status: 'done',
    })
    const i3 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.hidden.id,
      title: 'Sneaky task',
      created_at: '2026-01-02T00:00:00.000Z',
    })
    const i4 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Old thing',
      description: 'Replaced by the rail',
      archived_at: NOW,
    })
    /* One page of active tasks, as MCP answers it, next_cursor first. */
    const page = async (callerId: string, args: Record<string, unknown> = {}) =>
      JSON.parse(
        await fx.t.query(internal.machine.mcp.listIssues, {
          today: TODAY,
          callerId,
          access: 'read',
          ...args,
        }),
      ) as { next_cursor: string | null; tasks: Record<string, unknown>[] }
    const list = async (callerId: string, args: Record<string, unknown> = {}) =>
      (await page(callerId, args)).tasks
    expect(Object.keys(await page(fx.guest.id))).toEqual(['next_cursor', 'tasks'])
    // without a scope, everything readable and active, oldest first by
    // creation as on REST, not by project key
    expect((await list(fx.admin.id)).map((i) => i.title)).toEqual([
      'Beta gadget',
      'Sneaky task',
      'Alpha widget',
    ])
    expect((await list(fx.guest.id)).map((i) => i.title)).toEqual(['Beta gadget', 'Alpha widget'])
    // meta scope expands to its subs — by key, num or uuid ref
    for (const ref of [fx.meta.key, String(fx.meta.num), fx.meta.id, fx.meta.id.toUpperCase()]) {
      expect((await list(fx.guest.id, { project: ref })).map((i) => i.id)).toEqual([i2.id, i1.id])
    }
    // sub scope stays put
    expect((await list(fx.guest.id, { project: 'FW' })).map((i) => i.id)).toEqual([i1.id])
    // the archived axis answers one project's archived tasks as a page,
    // whose rows carry their text only on request too
    const archivedPage = async (args: Record<string, unknown> = {}) =>
      JSON.parse(
        await fx.t.query(internal.machine.mcp.listIssues, {
          today: TODAY,
          callerId: fx.guest.id,
          access: 'read',
          project: 'FW',
          archived: true,
          ...args,
        }),
      ) as { next_cursor: string | null; tasks: Record<string, unknown>[] }
    const archived = await archivedPage()
    expect(Object.keys(archived)).toEqual(['next_cursor', 'tasks'])
    expect(archived).toMatchObject({ next_cursor: null, tasks: [{ id: i4.id }] })
    expect(archived.tasks[0]).not.toHaveProperty('description')
    expect((await archivedPage({ include_description: true })).tasks).toMatchObject([
      { id: i4.id, description: 'Replaced by the rail' },
    ])
    // filters
    expect((await list(fx.guest.id, { status: 'done' })).map((i) => i.id)).toEqual([i2.id])
    expect((await list(fx.guest.id, { assignee_id: fx.user.id })).map((i) => i.id)).toEqual([i1.id])
    expect(
      (await list(fx.guest.id, { assignee_id: fx.user.id.toUpperCase() })).map((i) => i.id),
    ).toEqual([i1.id])
    expect((await list(fx.guest.id, { search: 'alpha' })).map((i) => i.id)).toEqual([i1.id])
    expect(await list(fx.guest.id, { search: '*' })).toEqual([]) // no wildcard on MCP
    const first = await page(fx.guest.id, { limit: 1 })
    expect(first.tasks.map((i) => i.id)).toEqual([i2.id])
    // the next page follows from the cursor and is the last
    const next = await page(fx.guest.id, { limit: 1, cursor: first.next_cursor ?? 'none' })
    expect(next).toMatchObject({ next_cursor: null, tasks: [{ id: i1.id }] })
    // the uniform refusal: nonexistent, invisible, foreign — one sentence shape
    for (const [caller, ref] of [
      [fx.admin.id, 'NOPE'],
      [fx.guest.id, 'SKNK'],
      [fx.guest.id, 'OTH'],
    ] as const) {
      await expectRefusal(
        fx.t.query(internal.machine.mcp.listIssues, {
          today: TODAY,
          callerId: caller,
          access: 'read',
          project: ref,
        }),
        'not_found',
        new RegExp(`^project "${ref}" not found \\(or not visible to you\\)$`),
      )
    }
    // projection: MCP subset with explicit nulls, project named, and the
    // task's text only on request
    const row = (await list(fx.guest.id, { project: 'FW' }))[0]
    const described = (await list(fx.guest.id, { project: 'FW', include_description: true }))[0]
    expect(described.description).toBe('Mount it on the rail')
    expect(Object.keys(row)).toEqual(Object.keys(described).filter((key) => key !== 'description'))
    expect(Object.keys(described)).toEqual([
      'id',
      'key',
      'num',
      'title',
      'description',
      'status',
      'is_group',
      'priority',
      'assignee_id',
      'assignee_name',
      'reviewer_id',
      'reviewer_name',
      'owner_id',
      'reporter_id',
      'reporter_name',
      'project_id',
      'project_key',
      'project_num',
      'project_name',
      'parent_id',
      'start_week',
      'end_week',
      'due_date',
      'delay',
      'remaining_hours',
      'remaining_set_at',
      'paused',
      'progress',
      'archived_at',
      'created_at',
      'updated_at',
      'last_comment_at',
      'url',
    ])
    expect(row.key).toBe(`QN-${i1.num}`)
    expect(row.owner_id).toBe(fx.user.id)
    expect(row.url).toBe(`http://localhost:5199/app/testbed/tasks/qn-${i1.num}`)
    expect(row.project_name).toBe('Firmware')
    expect(row.assignee_name).toBe('user')
    expect(row.reporter_id).toBe(fx.viewer.id)
    expect(row.reporter_name).toBe('viewer')
    expect(row).not.toHaveProperty('creator_id')
    expect(row).not.toHaveProperty('creator_name')
    expect(row.due_date).toBeNull()
    expect(row.remaining_hours).toBeNull()
    expect(row.archived_at).toBeNull()
    expect(row.progress).toBeNull()
    expect(row.last_comment_at).toBeNull()
    void i3
  })

  test('get_task: every ref grammar, archived resolution, uniform refusal', async () => {
    const fx = await machineOrg()
    const i1 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Reachable',
    })
    const hiddenIssue = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.hidden.id,
      title: 'Hidden',
    })
    const archived = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Put away',
      archived_at: NOW,
    })
    const foreign = await plantIssue(fx.t, {
      org_id: fx.otherOrg.id,
      project_id: fx.otherProject.id,
      title: 'Foreign',
    })
    const get = async (callerId: string, ref: string) =>
      JSON.parse(
        await fx.t.query(internal.machine.mcp.getIssue, {
          today: TODAY,
          callerId,
          access: 'read',
          ref,
        }),
      ) as Record<string, unknown>
    for (const ref of [
      `QN-${i1.num}`,
      `qn-${i1.num}`,
      String(i1.num),
      i1.id,
      i1.id.toUpperCase(),
    ]) {
      expect((await get(fx.guest.id, ref)).id).toBe(i1.id)
    }
    expect((await get(fx.guest.id, String(archived.num))).archived_at).toBe(NOW)
    for (const ref of [`QN-999999`, String(hiddenIssue.num), foreign.id, 'QN-3000000000', 'xyz']) {
      await expectRefusal(
        fx.t.query(internal.machine.mcp.getIssue, {
          today: TODAY,
          callerId: fx.guest.id,
          access: 'read',
          ref,
        }),
        'not_found',
        new RegExp(
          `^task "${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" not found \\(or not visible to you\\)$`,
        ),
      )
    }
  })

  test('list_comments: oldest first, MCP projection, uniform refusal', async () => {
    const fx = await machineOrg()
    const i1 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Discussed',
    })
    // posted in this order; the thread's order is the posting order
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('comments', {
        id: uuid(),
        issue_id: i1.id,
        author: fx.admin.id,
        body: 'first',
        created_at: '2026-01-01T00:00:00.000Z',
      })
      await ctx.db.insert('comments', {
        id: uuid(),
        issue_id: i1.id,
        author: fx.user.id,
        body: 'second',
        created_at: '2026-01-02T00:00:00.000Z',
      })
    })
    const rows = JSON.parse(
      await fx.t.query(internal.machine.mcp.listComments, {
        callerId: fx.guest.id,
        access: 'read',
        ref: `QN-${i1.num}`,
      }),
    ) as Record<string, unknown>[]
    expect(rows.map((c) => c.body)).toEqual(['first', 'second'])
    expect(rows[0].author_name).toBe('admin')
    expect(Object.keys(rows[0])).toEqual([
      'id',
      'body',
      'author_id',
      'author_name',
      'created_at',
      'edited_at',
      'edited_by_id',
      'edited_by_name',
    ])
    expect('issue_id' in (rows[0] as object)).toBe(false)
    await expectRefusal(
      fx.t.query(internal.machine.mcp.listComments, {
        callerId: fx.guest.id,
        access: 'read',
        ref: 'QN-999999',
      }),
      'not_found',
      /^task "QN-999999" not found \(or not visible to you\)$/,
    )
  })
})

/* -------------------------------------------------------- tools: writes */

describe('write tools', () => {
  test('add_comment: server id, subscription parity, blank and write refusals', async () => {
    const fx = await machineOrg()
    const i1 = await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id, title: 'Thread' })
    await plantSubscription(fx.t, { issue_id: i1.id, profile_id: fx.user.id })
    const out = JSON.parse(
      await fx.t.mutation(internal.machine.mcp.addComment, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        body: '  hello from the machine  ',
      }),
    ) as { id: string; task: string; created_at: string }
    expect(out.task).toBe(`QN-${i1.num}`)
    expect(Object.keys(out)).toEqual(['id', 'task', 'created_at'])
    const stored = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('comments')
          .withIndex('by_issue', (q) => q.eq('issue_id', i1.id))
          .collect(),
    )
    expect(stored).toHaveLength(1)
    expect(stored[0].id).toBe(out.id)
    expect(stored[0].author).toBe(fx.agent.id) // pinned to the caller
    expect(stored[0].body).toBe('hello from the machine') // trimmed
    // 0114 parity: the author subscribed; the prior subscriber read 'New comment'
    const subs = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('issue_subscriptions')
          .withIndex('by_issue_task_archived', (q) => q.eq('issue_id', i1.id))
          .collect(),
    )
    expect(subs.map((s) => s.profile_id).sort()).toEqual([fx.agent.id, fx.user.id].sort())
    const inbox = await messagesFor(fx.t, fx.user.id, i1.id)
    expect(inbox).toHaveLength(1)
    expect(inbox[0].detail).toBe('New comment')
    expect(inbox[0].actor_id).toBe(fx.agent.id)
    // comments write NO activity row
    expect(await activityFor(fx.t, fx.org.id)).toHaveLength(0)
    // blank body — machine wording
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.addComment, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        body: '   ',
      }),
      'bad_request',
      /^comment body must not be blank$/,
    )
    // a viewer-grant agent reads the thread but cannot write to it
    const viewerAgent = await plantAgent(fx.t, fx.org.id)
    await grant(fx.t, fx.meta.id, viewerAgent.id, 'viewer')
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.addComment, {
        callerId: viewerAgent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        body: 'hi',
      }),
      'forbidden',
      /^your account has no write access to that project$/,
    )
    // invisible issue — the uniform sentence, not the write refusal
    const hiddenIssue = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.hidden.id,
      title: 'H',
    })
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.addComment, {
        callerId: fx.agent.id,
        access: 'write',
        ref: hiddenIssue.id,
        body: 'hi',
      }),
      'not_found',
      /not found \(or not visible to you\)$/,
    )
  })

  test('create_task: happy path, MCP guard order, viewer-agent refusals', async () => {
    const fx = await machineOrg()
    await drainActivity(fx.t)
    type CreateWire = {
      project: string
      sub_project?: string
      title?: string
      assignee_id?: string | null
      archived?: boolean
    }
    const create = (callerId: string, args: CreateWire) =>
      fx.t.mutation(internal.machine.mcp.createIssue, {
        callerId,
        access: 'write',
        title: 'Machine task',
        ...args,
      })
    // happy: meta + sub_project
    const out = JSON.parse(await create(fx.agent.id, { project: 'TBED', sub_project: 'FW' })) as {
      id: string
      key: string
    }
    expect(out.key).toMatch(/^QN-\d+$/)
    const row = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('issues')
          .withIndex('by_uuid', (q) => q.eq('id', out.id))
          .unique(),
    )
    expect(row?.project_id).toBe(fx.sub.id)
    expect(row?.created_by).toBe(fx.agent.id)
    const events = await activityFor(fx.t, fx.org.id)
    expect(events).toHaveLength(1)
    expect(events[0].verb).toBe('created')
    expect(events[0].detail).toBe('via MCP') // detail is exactly the provenance
    expect(events[0].label).toBe('Machine task')
    // direct sub ref works too
    const direct = JSON.parse(await create(fx.agent.id, { project: 'PCB' })) as { id: string }
    const directRow = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('issues')
          .withIndex('by_uuid', (q) => q.eq('id', direct.id))
          .unique(),
    )
    expect(directRow?.project_id).toBe(fx.sub2.id)
    // bare meta → metaNeedsSub over live writable kids
    await expectRefusal(
      create(fx.agent.id, { project: 'TBED' }),
      'bad_request',
      /^TBED is a project, and tasks live in its sub-projects; pass sub_project \(one of: FW, PCB\)$/,
    )
    // archived arg is refused FIRST — before any other validation
    await expectRefusal(
      create(fx.agent.id, { project: 'NOPE', title: '', archived: false }),
      'bad_request',
      /^tasks are created active, so archive with update_task after creating$/,
    )
    // blank title fires before the project lookup
    await expectRefusal(
      create(fx.agent.id, { project: 'NOPE', title: '  ' }),
      'rule',
      /^title must not be blank$/,
    )
    // unknown / invisible project — the uniform sentence
    await expectRefusal(
      create(fx.agent.id, { project: 'SKNK' }),
      'not_found',
      /^project "SKNK" not found \(or not visible to you\)$/,
    )
    // empty sub_project is a caller bug, not "no sub_project"
    await expectRefusal(
      create(fx.agent.id, { project: 'TBED', sub_project: '' }),
      'bad_request',
      /^sub_project must name a sub-project by key, number or uuid$/,
    )
    // a foreign/invisible sub reads exactly like an unknown one (no oracle)
    await expectRefusal(
      create(fx.agent.id, { project: 'TBED', sub_project: 'ZZZ' }),
      'bad_request',
      /^sub_project must name a sub-project by key, number or uuid$/,
    )
    // a readable sub of ANOTHER meta → the pair rule
    const sub3 = await plantProject(fx.t, {
      org_id: fx.org.id,
      type: 'project',
      parent_id: fx.hidden.id,
      key: 'XSUB',
    })
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.createIssue, {
        callerId: fx.admin.id,
        access: 'write',
        title: 'Cross pair',
        project: 'TBED',
        sub_project: 'XSUB',
      }),
      'bad_request',
      /^sub-project XSUB does not belong to project TBED, and tasks are never created under another project's sub-project$/,
    )
    void sub3
    // an archived meta answers "archived", never "no sub-projects yet",
    // to the admin, who leads it
    await plantProject(fx.t, {
      org_id: fx.org.id,
      key: 'ARCM',
      archived_at: NOW,
      team_id: fx.team.id,
      lead_id: fx.admin.id,
    })
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.createIssue, {
        callerId: fx.admin.id,
        access: 'write',
        title: 'X',
        project: 'ARCM',
      }),
      'bad_request',
      /^ARCM is archived, so restore it in the app before adding tasks to it$/,
    )
    // assignee guard order: readable machine sentences
    await expectRefusal(
      create(fx.agent.id, { project: 'FW', assignee_id: fx.viewer.id }),
      'bad_request',
      new RegExp(
        `^user "${fx.viewer.id}" is a viewer, who reads the projects they are added to and is never assigned work$`,
      ),
    )
    await expectRefusal(
      create(fx.agent.id, { project: 'FW', assignee_id: fx.otherAdmin.id }),
      'bad_request',
      new RegExp(`^user "${fx.otherAdmin.id}" not found in your organization$`),
    )
    // the 0102 pair: a grant-viewer agent AND an org-role-viewer agent holding
    // a user grant both write nothing. The Viewer agent is refused for its
    // role before any ref resolves; the other meets the project rule.
    const grantViewer = await plantAgent(fx.t, fx.org.id)
    await grant(fx.t, fx.meta.id, grantViewer.id, 'viewer')
    const roleViewer = await plantAgent(fx.t, fx.org.id, { org_role: 'viewer' })
    await grant(fx.t, fx.meta.id, roleViewer.id, 'user')
    await expectRefusal(
      create(grantViewer.id, { project: 'FW' }),
      'forbidden',
      /^your account has no write access to that project$/,
    )
    await expectRefusal(
      create(roleViewer.id, { project: 'FW' }),
      'forbidden',
      /^this agent is a Viewer and can only read$/,
    )
  })

  test('reporter attribution is chosen only at creation and requires project access', async () => {
    const fx = await machineOrg()
    const noAccess = await plantSeat(fx.t, { org_id: fx.org.id, name: 'No project access' })
    const create = async (reporter_id?: string) =>
      JSON.parse(
        await fx.t.mutation(internal.machine.mcp.createIssue, {
          callerId: fx.agent.id,
          access: 'write',
          project: 'FW',
          title: 'Imported task',
          ...(reporter_id === undefined ? {} : { reporter_id }),
        }),
      ) as { id: string; key: string }
    const get = async (ref: string) =>
      JSON.parse(
        await fx.t.query(internal.machine.mcp.getIssue, {
          today: TODAY,
          callerId: fx.agent.id,
          access: 'read',
          ref,
        }),
      ) as Record<string, unknown>

    const defaulted = await create()
    expect(await get(defaulted.key)).toMatchObject({
      reporter_id: fx.agent.id,
      reporter_name: 'Relay',
    })
    // A viewer with destination access is a valid reporter, even when inactive.
    await fx.t.run(async (ctx) => {
      await ctx.db.patch(fx.viewer._id, { active: false })
    })
    const selected = await create(fx.viewer.id.toUpperCase())
    const selectedRow = await get(selected.key)
    expect(selectedRow).toMatchObject({ reporter_id: fx.viewer.id, reporter_name: 'viewer' })
    expect(selectedRow).not.toHaveProperty('creator_id')
    expect(selectedRow).not.toHaveProperty('creator_name')
    const activity = await activityFor(fx.t, fx.org.id)
    expect(activity.find((row) => row.target_id === selected.id)?.actor_id).toBe(fx.agent.id)

    for (const [reporter, message] of [
      [noAccess.id, `user "${noAccess.id}" has no access to this project`],
      [fx.otherAdmin.id, `user "${fx.otherAdmin.id}" not found in your organization`],
      [
        '00000000-0000-0000-0000-000000000000',
        'user "00000000-0000-0000-0000-000000000000" not found in your organization',
      ],
    ]) {
      await expectRefusal(
        fx.t.mutation(internal.machine.mcp.createIssue, {
          callerId: fx.agent.id,
          access: 'write',
          project: 'FW',
          title: 'Refused import',
          reporter_id: reporter,
        }),
        'bad_request',
        new RegExp(`^${message}$`),
      )
    }
    expect(await activityFor(fx.t, fx.org.id)).toEqual(activity)

    // Exercise the transport so an unsupported reporter argument cannot be
    // stripped before an otherwise-valid update reaches the mutation.
    await mintKey(fx.t, fx.agent, QVA)
    await plantSubscription(fx.t, { issue_id: selected.id, profile_id: fx.user.id })
    // the follower now shows in the task, so compare against this read
    const followedRow = await get(selected.key)
    for (const modern of [false, true]) {
      const headers = (name: string): Record<string, string> =>
        modern
          ? { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name }
          : {}
      const call = async (name: string, args: Record<string, unknown>) => {
        const response = await post(
          fx.t,
          QVA,
          legacyBody(
            'tools/call',
            {
              name,
              arguments: args,
              ...(modern ? { _meta: env() } : {}),
            },
            51,
          ),
          headers(name),
        )
        expect(response.status).toBe(200)
        const body = await bodyOf(response)
        return JSON.parse(modern ? body : body.slice('event: message\ndata: '.length, -2)).result
      }
      const nullReporter = await call('create_task', {
        project: 'FW',
        title: 'Refused null',
        reporter_id: null,
      })
      expect(nullReporter.isError).toBe(true)
      expect(nullReporter.content[0].text).toBe(
        'Input validation error: Invalid arguments for tool create_task: reporter_id: Invalid input: expected string, received null',
      )
      for (const reporter_id of [fx.user.id, fx.viewer.id, null, 'nope']) {
        const refused = await call('update_task', {
          ref: selected.key,
          reporter_id,
          title: 'Must not change',
          archived: true,
        })
        expect(refused.isError).toBe(true)
        expect(refused.content[0].text).toBe(
          'Input validation error: Invalid arguments for tool update_task: reporter_id: reporter_id is set when a task is created and cannot be changed',
        )
        expect(await get(selected.key)).toEqual(followedRow)
      }
    }
    expect(await activityFor(fx.t, fx.org.id)).toEqual(activity)
    expect(await messagesFor(fx.t, fx.user.id, selected.id)).toEqual([])
    const rows = JSON.parse(
      await fx.t.query(internal.machine.mcp.listIssues, {
        today: TODAY,
        callerId: fx.agent.id,
        access: 'read',
      }),
    ) as { tasks: unknown[] }
    expect(rows.tasks).toHaveLength(2)
  })

  test('update_task: the folded PATCH+archive — one write, one fan-out, one row', async () => {
    const fx = await machineOrg()
    const p1 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Parent job',
      status: 'todo',
    })
    const c1 = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Child job',
      parent_id: p1.id,
    })
    await plantSubscription(fx.t, { issue_id: p1.id, profile_id: fx.user.id })
    await plantSubscription(fx.t, { issue_id: c1.id, profile_id: fx.admin.id })
    await drainActivity(fx.t)
    const out = JSON.parse(
      await fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${p1.num}`,
        priority: 'high',
        archived: true,
      }),
    ) as { id: string; key: string; updated: string[] }
    expect(out).toEqual({ id: p1.id, key: `QN-${p1.num}`, updated: ['priority', 'archived_at'] })
    // ONE activity row: the toggle verb wins, the diff + provenance narrate
    const events = await activityFor(fx.t, fx.org.id)
    expect(events).toHaveLength(1)
    expect(events[0].verb).toBe('archived')
    expect(events[0].detail).toBe('(priority Medium → High), via MCP')
    expect(events[0].actor_id).toBe(fx.agent.id)
    // ONE message to the subscriber, carrying the field line AND the toggle line
    const inbox = await messagesFor(fx.t, fx.user.id, p1.id)
    expect(inbox).toHaveLength(1)
    expect(inbox[0].detail).toBe('Priority: Medium → High. Archived')
    // the descendant is stamped but never notified
    const c1After = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('issues')
          .withIndex('by_uuid', (q) => q.eq('id', c1.id))
          .unique(),
    )
    expect(c1After?.archived_at).toBeDefined()
    expect(await messagesFor(fx.t, fx.admin.id, c1.id)).toHaveLength(0)
    // restore from the child: the ancestor chain surfaces, pure-toggle detail
    await drainActivity(fx.t)
    const restored = JSON.parse(
      await fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: String(c1.num),
        archived: false,
      }),
    ) as { updated: string[] }
    expect(restored.updated).toEqual(['archived_at'])
    const restoreEvents = await activityFor(fx.t, fx.org.id)
    expect(restoreEvents).toHaveLength(1)
    expect(restoreEvents[0].verb).toBe('restored')
    expect(restoreEvents[0].detail).toBe('via MCP')
    const p1After = await fx.t.run(
      async (ctx) =>
        await ctx.db
          .query('issues')
          .withIndex('by_uuid', (q) => q.eq('id', p1.id))
          .unique(),
    )
    expect(p1After?.archived_at).toBeUndefined()
  })

  test('reviewer_id: written and read back, echoed alone; the review time lands unechoed; View-only refused before the write gate', async () => {
    const fx = await machineOrg()
    const task = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Needs eyes',
      status: 'progress',
      remaining_hours: 6,
      remaining_set_at: NOW,
    })
    const update = async (args: { reviewer_id?: string | null; status?: 'review' }) =>
      (
        JSON.parse(
          await fx.t.mutation(internal.machine.mcp.updateIssue, {
            callerId: fx.agent.id,
            access: 'write',
            ref: task.id,
            ...args,
          }),
        ) as { updated: string[] }
      ).updated
    const get = async () =>
      JSON.parse(
        await fx.t.query(internal.machine.mcp.getIssue, {
          today: TODAY,
          callerId: fx.agent.id,
          access: 'read',
          ref: task.id,
        }),
      ) as Record<string, unknown>
    expect(await update({ reviewer_id: fx.guest.id.toUpperCase() })).toEqual(['reviewer_id'])
    expect(await get()).toMatchObject({ reviewer_id: fx.guest.id, reviewer_name: 'guest' })
    expect(await update({ status: 'review' })).toEqual(['status'])
    const inReview = await get()
    expect(inReview).toMatchObject({ status: 'review', remaining_hours: 2 })
    expect(inReview.remaining_set_at).not.toBe(NOW)
    expect(await update({ reviewer_id: null })).toEqual(['reviewer_id'])
    expect(await get()).toMatchObject({ reviewer_id: null, reviewer_name: null })
    // guard order: the reviewer sentence answers before the write gate, so a
    // grant-viewer agent hears the same refusal as a writer
    const viewOnly = await plantSeat(fx.t, { org_id: fx.org.id, name: 'View only' })
    await grant(fx.t, fx.meta.id, viewOnly.id, 'viewer')
    const grantViewer = await plantAgent(fx.t, fx.org.id)
    await grant(fx.t, fx.meta.id, grantViewer.id, 'viewer')
    for (const caller of [fx.agent, grantViewer]) {
      await expectRefusal(
        fx.t.mutation(internal.machine.mcp.createIssue, {
          callerId: caller.id,
          access: 'write',
          project: 'FW',
          title: 'Refused review',
          reviewer_id: viewOnly.id,
        }),
        'bad_request',
        new RegExp(
          `^user "${viewOnly.id}" needs User or Lead access to this project to review work$`,
        ),
      )
    }
  })

  test('update_task: no-op archive, empty patch, guards, refusals', async () => {
    const fx = await machineOrg()
    const i1 = await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id, title: 'Steady' })
    const parent = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Has kids',
    })
    await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      title: 'Kid',
      parent_id: parent.id,
    })
    await drainActivity(fx.t)
    // archived matching the current state: clean no-op, updated: [], NO narration
    const noop = JSON.parse(
      await fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        archived: false,
      }),
    ) as { updated: string[] }
    expect(noop.updated).toEqual([])
    expect(await activityFor(fx.t, fx.org.id)).toHaveLength(0)
    // resent current values: the same answer, still no row
    const resent = JSON.parse(
      await fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        title: 'Steady',
        priority: i1.priority,
        archived: false,
      }),
    ) as { updated: string[] }
    expect(resent.updated).toEqual(['title', 'priority'])
    expect(await activityFor(fx.t, fx.org.id)).toHaveLength(0)
    // a real change writes its row
    await fx.t.mutation(internal.machine.mcp.updateIssue, {
      callerId: fx.agent.id,
      access: 'write',
      ref: `QN-${i1.num}`,
      title: 'Steady again',
    })
    expect((await activityFor(fx.t, fx.org.id)).map((row) => row.verb)).toEqual(['changed'])
    await drainActivity(fx.t)
    // nothing at all → the MCP sentence (differs from REST's wording)
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
      }),
      'bad_request',
      /^no fields to update$/,
    )
    // remaining pre-check fires on any non-null — machine wording, before the write gate
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${parent.num}`,
        remaining_hours: 4,
      }),
      'bad_request',
      /^remaining_hours cannot be set on a task with subtasks, because it is the sum of their remaining hours$/,
    )
    // assignee guard, machine sentences
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        assignee_id: fx.viewer.id,
      }),
      'bad_request',
      /is a viewer, who reads the projects they are added to and is never assigned work$/,
    )
    // the viewer-agent write refusal
    const grantViewer = await plantAgent(fx.t, fx.org.id)
    await grant(fx.t, fx.meta.id, grantViewer.id, 'viewer')
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: grantViewer.id,
        access: 'write',
        ref: `QN-${i1.num}`,
        title: 'New',
      }),
      'forbidden',
      /^your account has no write access to that project$/,
    )
    // the uniform not-found
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.updateIssue, {
        callerId: fx.agent.id,
        access: 'write',
        ref: 'QN-424242',
        title: 'X',
      }),
      'not_found',
      /^task "QN-424242" not found \(or not visible to you\)$/,
    )
  })

  test('delete_task: moves to Deleted items with the credential + provenance row; refusals', async () => {
    const fx = await machineOrg()
    const credential = await plantCredential(fx.t, fx.agent, 'agent_keys', 'Default key')
    const i1 = await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id, title: 'Doomed' })
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('comments', {
        id: uuid(),
        issue_id: i1.id,
        author: fx.user.id,
        body: 'gone too',
        created_at: NOW,
      })
    })
    await drainActivity(fx.t)
    const out = JSON.parse(
      await fx.t.mutation(internal.machine.mcp.deleteIssue, {
        callerId: fx.agent.id,
        access: 'write',
        credential,
        ref: i1.id,
      }),
    ) as { deleted: boolean; key: string }
    expect(out).toEqual({ deleted: true, key: `QN-${i1.num}` })
    const remains = await fx.t.run(async (ctx) => ({
      issue: await ctx.db
        .query('issues')
        .withIndex('by_uuid', (q) => q.eq('id', i1.id))
        .unique(),
      comments: await ctx.db
        .query('comments')
        .withIndex('by_issue', (q) => q.eq('issue_id', i1.id))
        .collect(),
    }))
    expect(remains.issue).toBeNull()
    expect(remains.comments).toEqual([])
    // both wait in Deleted items, which names the key the agent used
    const item = await itemFor(fx.t, i1.id)
    expect(item).toMatchObject({
      state: 'ready',
      deleted_by: fx.agent.id,
      via: { table: 'agent_keys', id: credential.credential_id, name: 'Default key' },
    })
    expect((await storedRows(fx.t, item.id)).map((row) => row.table).sort()).toEqual([
      'comments',
      'issues',
    ])
    const events = await activityFor(fx.t, fx.org.id)
    expect(events).toHaveLength(1)
    expect(events[0].verb).toBe('deleted')
    expect(events[0].detail).toBe('via MCP')
    expect(events[0].label).toBe('Doomed')
    // refusals
    const grantViewer = await plantAgent(fx.t, fx.org.id)
    await grant(fx.t, fx.meta.id, grantViewer.id, 'viewer')
    const viewerKey = await plantCredential(fx.t, grantViewer, 'agent_keys', 'Default key')
    const i2 = await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id, title: 'Safe' })
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.deleteIssue, {
        callerId: grantViewer.id,
        access: 'write',
        credential: viewerKey,
        ref: i2.id,
      }),
      'forbidden',
      /^your account has no write access to that project$/,
    )
    await expectRefusal(
      fx.t.mutation(internal.machine.mcp.deleteIssue, {
        callerId: fx.agent.id,
        access: 'write',
        credential,
        ref: 'QN-999999',
      }),
      'not_found',
      /^task "QN-999999" not found \(or not visible to you\)$/,
    )
  })

  test("update_user: a leader's check past its bound answers its own sentence", async () => {
    const fx = await machineOrg()
    const most = OWN_READS.teams
    // the admin is in Hardware, which the user leads, and one team more
    OWN_READS.teams = 1
    try {
      await fx.t.run(async (ctx) => {
        const id = uuid()
        await ctx.db.insert('teams', {
          id,
          org_id: fx.org.id,
          name: 'Second crew',
          track_delay_default: true,
          created_at: NOW,
        })
        await ctx.db.insert('team_members', {
          team_id: id,
          profile_id: fx.admin.id,
          is_leader: false,
        })
      })
      await expectRefusal(
        fx.t.mutation(internal.machine.mcp.updateUser, {
          callerId: fx.user.id,
          access: 'write',
          user_id: fx.admin.id,
          plannable_hours: 20,
        }),
        'rule',
        /^Qivo could not finish checking this person's teams in one request\. Ask an organization admin to change these hours\.$/,
      )
    } finally {
      OWN_READS.teams = most
    }
  })

  test('update_user: rights, agent fence, range, roster answer', async () => {
    const fx = await machineOrg()
    const set = (callerId: string, user_id: string, plannable_hours: number) =>
      fx.t.mutation(internal.machine.mcp.updateUser, {
        callerId,
        access: 'write',
        user_id,
        plannable_hours,
      })
    // an org admin may set anyone's hours; the fresh row comes back, a NUMBER
    const out = JSON.parse(await set(fx.admin.id, fx.user.id, 35)) as Record<string, unknown>
    expect(out).toEqual({
      id: fx.user.id,
      name: 'user',
      org_role: 'user',
      kind: 'person',
      active: true,
      plannable_hours: 35,
    })
    // a leader of the person's team may too (user leads Hardware; admin is a member)
    expect(
      (JSON.parse(await set(fx.user.id, fx.admin.id, 33)) as Record<string, unknown>)
        .plannable_hours,
    ).toBe(33)
    // nobody else — one sentence for unknown/foreign/unauthorized
    for (const caller of [fx.viewer.id, fx.guest.id]) {
      await expectRefusal(
        set(caller, fx.user.id, 30),
        'rule',
        /^only an organization admin or a leader of one of this person's teams can set their plannable hours$/,
      )
    }
    // Only people lead teams, so an agent's leader row on admin's team grants
    // no right to set admin's hours.
    await fx.t.run((ctx) =>
      ctx.db.insert('team_members', {
        team_id: fx.team.id,
        profile_id: fx.agent.id,
        is_leader: true,
      }),
    )
    await expectRefusal(
      set(fx.agent.id, fx.admin.id, 30),
      'rule',
      /^only an organization admin or a leader of one of this person's teams can set their plannable hours$/,
    )
    const adminRow = await fx.t.run((ctx) => ctx.db.get(fx.admin._id))
    expect(adminRow?.plannable_hours).toBe(33)
    // a foreign uuid answers "not found", learning nothing
    await expectRefusal(
      set(fx.admin.id, fx.otherAdmin.id, 30),
      'bad_request',
      new RegExp(`^user "${fx.otherAdmin.id}" not found in your organization$`),
    )
    // an agent has no plannable week — the readable pre-check sentence
    await expectRefusal(
      set(fx.admin.id, fx.agent.id, 30),
      'bad_request',
      new RegExp(
        `^user "${fx.agent.id}" is an agent, which has no plannable week because its capacity is unbounded$`,
      ),
    )
    // the whole-hours range is the model's rule, with the registry sentence
    for (const hours of [0, 169]) {
      const e = await expectRefusal(set(fx.admin.id, fx.user.id, hours), 'rule')
      expect(e.data.message).toBe(LIMITS.plannableHours.refusal)
    }
    // no activity row for capacity changes
    expect(await activityFor(fx.t, fx.org.id)).toHaveLength(0)
  })

  test('the auth-to-dispatch race: a caller deactivated after auth is refused', async () => {
    const fx = await machineOrg()
    await fx.t.run(async (ctx) => {
      const rows = await ctx.db
        .query('profiles')
        .withIndex('by_uuid', (q) => q.eq('id', fx.agent.id))
        .collect()
      await ctx.db.patch(rows[0]._id, { active: false })
    })
    const err = await expectRefusal(
      fx.t.query(internal.machine.mcp.listTeams, { callerId: fx.agent.id, access: 'read' }),
      'forbidden',
      /^this agent has been deactivated$/,
    )
    expect(err.data.reason).toBe('caller_deactivated')
  })

  test('update_inbox over the transport: the schema checks types, the server before and the task count, and the answered before goes back', async () => {
    const fx = await machineOrg()
    await mintKey(fx.t, fx.agent, QVA)
    const task = await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id })
    await fx.t.run((ctx) =>
      ctx.db.insert('messages', {
        id: uuid(),
        org_id: fx.org.id,
        recipient_id: fx.agent.id,
        issue_id: task.id,
        issue_title: task.title,
        kind: 'change',
        detail: 'Status: To Do → In Progress',
        created_at: NOW,
      }),
    )
    const call = async (args: Record<string, unknown>) => {
      const response = await post(
        fx.t,
        QVA,
        legacyBody('tools/call', { name: 'update_inbox', arguments: args, _meta: env() }, 61),
        {
          'MCP-Protocol-Version': '2026-07-28',
          'Mcp-Method': 'tools/call',
          'Mcp-Name': 'update_inbox',
        },
      )
      expect(response.status).toBe(200)
      return JSON.parse(await bodyOf(response)).result as {
        content: { text: string }[]
        isError?: boolean
      }
    }
    const first = await call({ action: 'read', all: true })
    const answer = JSON.parse(first.content[0].text)
    expect(answer).toEqual({
      action: 'read',
      tasks: [`QN-${task.num}`],
      has_more: false,
      before: expect.any(Number),
    })
    const again = await call({ action: 'read', all: true, before: answer.before })
    expect(again.isError).toBeUndefined()
    expect(JSON.parse(again.content[0].text)).toEqual({ ...answer, tasks: [] })
    const ref = `QN-${task.num}`
    const typeRefused = await call({ action: 'read', all: true, before: '1' })
    expect(typeRefused.isError).toBe(true)
    expect(typeRefused.content[0].text).toBe(
      'Input validation error: Invalid arguments for tool update_inbox: before: Invalid input: expected number, received string',
    )
    // a range or a count is the server's, answered with its own sentence
    for (const [args, sentence] of [
      [{ all: true, before: -1 }, 'before must be the number an earlier call returned'],
      [{ tasks: Array(101).fill(ref) }, LIMITS.inboxTasks.refusal],
    ] as const) {
      const refused = await call({ action: 'read', ...args })
      expect(refused.isError).toBe(true)
      expect(refused.content[0].text).toBe(sentence)
    }
    // 100 refs pass both the schema and the handler
    const atLimit = await call({ action: 'unread', tasks: Array(100).fill(ref) })
    expect(JSON.parse(atLimit.content[0].text)).toEqual({
      action: 'unread',
      tasks: [ref],
      has_more: false,
    })
  })

  test('update_task over the transport refuses a label list past its limit with the sentence, also past 8,192 entries', async () => {
    const fx = await machineOrg()
    await mintKey(fx.t, fx.agent, QVA)
    const task = await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id })
    const call = async (args: Record<string, unknown>) => {
      const response = await post(
        fx.t,
        QVA,
        legacyBody('tools/call', { name: 'update_task', arguments: args, _meta: env() }, 62),
        {
          'MCP-Protocol-Version': '2026-07-28',
          'Mcp-Method': 'tools/call',
          'Mcp-Name': 'update_task',
        },
      )
      expect(response.status).toBe(200)
      return JSON.parse(await bodyOf(response)).result as {
        content: { text: string }[]
        isError?: boolean
      }
    }
    const ref = `QN-${task.num}`
    // past Convex's 8,192 values an array fails the mutation's argument
    // check, so the tool refuses it before the mutation
    for (const n of [LIMITS.taskLabelRefs.max + 1, 8_193]) {
      for (const field of ['add_labels', 'remove_labels']) {
        const refused = await call({ ref, [field]: Array(n).fill('Missing') })
        expect(refused.isError).toBe(true)
        expect(refused.content[0].text).toBe(LIMITS.taskLabelRefs.refusal)
      }
    }
    // must fail for a bound below the limit: that many refs reach the lookup
    const atLimit = await call({ ref, add_labels: Array(LIMITS.taskLabelRefs.max).fill('Missing') })
    expect(atLimit.content[0].text).toBe('label "Missing" not found')
  })
})
