/* `me` in place of a user id (machine/shared.ts CALLER_ME): the caller the
 * credential acts as, the agent for an agent key and the person for a
 * personal token, where REST and MCP take a task's assignee, owner or
 * reviewer or the workload's person, and nowhere else. Requests go through
 * the real routes. */
/// <reference types="vite/client" />

import { describe, expect, it } from 'vitest'
import type { Doc } from '../_generated/dataModel'
import { byId } from '../lib/db'
import { sha256hex } from '../machine/auth'
import {
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'

const AGENT_KEY = `qva_${'callerme'.repeat(6)}`
const USER_TOKEN = `qvt_${'callerme'.repeat(6)}`

type Fx = OrgFixture & { t: T }

/* withOrg, with the agent holding User on TBED and a key, and a personal
 * token of the user, who leads TBED and SKNK. */
async function setup(): Promise<Fx> {
  const t = newT()
  const f = await withReadingAdmin(t)
  const key_hash = await sha256hex(AGENT_KEY)
  const token_hash = await sha256hex(USER_TOKEN)
  await t.run(async (ctx) => {
    await ctx.db.insert('project_access', {
      project_id: f.meta.id,
      profile_id: f.agent.id,
      level: 'user',
    })
    await ctx.db.insert('agent_keys', {
      id: uuid(),
      profile_id: f.agent.id,
      name: 'drive',
      key_prefix: AGENT_KEY.slice(0, 11),
      key_hash,
      created_at: NOW,
    })
    await ctx.db.insert('mcp_tokens', {
      id: uuid(),
      profile_id: f.user.id,
      name: 'drive',
      token_prefix: USER_TOKEN.slice(0, 11),
      token_hash,
      access: 'write',
      created_at: NOW,
    })
  })
  return { t, ...f }
}

type Http = {
  fetch(
    path: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ): Promise<{ status: number; text(): Promise<string> }>
}

/* One REST request with `secret`: its status and parsed body. */
async function rest(fx: Fx, secret: string, method: string, path: string, body?: unknown) {
  const res = await (fx.t as unknown as Http).fetch(path, {
    method,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: JSON.parse(await res.text()) }
}

type ToolResult = { content: { type: string; text: string }[]; isError?: true }

/* One MCP tools/call with `secret` on the modern leg, its result. */
async function tool(fx: Fx, secret: string, name: string, args: Record<string, unknown>) {
  const res = await (fx.t as unknown as Http).fetch('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': name,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name,
        arguments: args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'caller-me', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
      id: 1,
    }),
  })
  expect(res.status).toBe(200)
  return (JSON.parse(await res.text()) as { result: ToolResult }).result
}

/* The parsed answer of a tool call that succeeded. */
async function answer(fx: Fx, secret: string, name: string, args: Record<string, unknown>) {
  const result = await tool(fx, secret, name, args)
  expect(result.isError, result.content[0].text).toBeUndefined()
  return JSON.parse(result.content[0].text)
}

type Page = { next_cursor: string | null; tasks: { id: string }[] }

/* The task ids of every page of REST GET /v1/tasks with `query`, one task
 * a page. */
async function restIds(fx: Fx, secret: string, query: string): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | null = null
  do {
    const after: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`
    const { status, body } = await rest(fx, secret, 'GET', `/v1/tasks?limit=1&${query}${after}`)
    expect(status).toBe(200)
    const page = body as Page
    ids.push(...page.tasks.map((task) => task.id))
    cursor = page.next_cursor
  } while (cursor !== null)
  return ids
}

const at = (i: number) => new Date(Date.parse(NOW) + i * 60_000).toISOString()

describe('me in the task list filters', () => {
  it("lists the caller's own tasks on REST and MCP for an agent key and a personal token, and its cursor continues the caller's id", async () => {
    const fx = await setup()
    // the agent's and the user's tasks in FW and PCB, a review the agent
    // owns as reviewer and one the user owns as reviewer
    const plan: [Doc<'profiles'>, Doc<'profiles'> | undefined, 'todo' | 'review'][] = [
      [fx.agent, undefined, 'todo'],
      [fx.user, undefined, 'todo'],
      [fx.user, fx.agent, 'review'],
      [fx.agent, fx.user, 'review'],
      [fx.agent, undefined, 'todo'],
      [fx.guest, undefined, 'todo'],
      [fx.user, undefined, 'todo'],
    ]
    const tasks: Doc<'issues'>[] = []
    for (const [i, [assignee, reviewer, status]] of plan.entries())
      tasks.push(
        await plantIssue(fx.t, {
          org_id: fx.org.id,
          project_id: i % 2 === 0 ? fx.sub.id : fx.sub2.id,
          created_at: at(i),
          assignee_id: assignee.id,
          reviewer_id: reviewer?.id,
          status,
        }),
      )
    const of = (...at: number[]) => at.map((i) => tasks[i].id)
    const cases = [
      { secret: AGENT_KEY, caller: fx.agent, assignee: of(0, 3, 4), owner: of(0, 2, 4) },
      { secret: USER_TOKEN, caller: fx.user, assignee: of(1, 2, 6), owner: of(1, 3, 6) },
    ]
    for (const { secret, caller, ...expected } of cases) {
      for (const filter of ['assignee', 'owner'] as const) {
        const mine = expected[filter]
        const label = `${caller.name} ${filter}`
        expect(await restIds(fx, secret, `${filter}=me`), label).toEqual(mine)
        expect(await restIds(fx, secret, `${filter}=${caller.id}`), label).toEqual(mine)
        const mcp = (await answer(fx, secret, 'list_tasks', { [`${filter}_id`]: 'me' })) as Page
        expect(
          mcp.tasks.map((task) => task.id),
          label,
        ).toEqual(mine)
        // a cursor of `me` continues the list of the caller's id, and back
        const second = async (first: string, then: string) => {
          const page = await rest(fx, secret, 'GET', `/v1/tasks?limit=1&${filter}=${first}`)
          const cursor = encodeURIComponent((page.body as Page).next_cursor as string)
          const next = await rest(
            fx,
            secret,
            'GET',
            `/v1/tasks?limit=1&${filter}=${then}&cursor=${cursor}`,
          )
          expect(next.status, label).toBe(200)
          return (next.body as Page).tasks.map((task) => task.id)
        }
        expect(await second('me', caller.id), label).toEqual([mine[1]])
        expect(await second(caller.id, 'me'), label).toEqual([mine[1]])
        const mcpFirst = (await answer(fx, secret, 'list_tasks', {
          [`${filter}_id`]: 'me',
          limit: 1,
        })) as Page
        const mcpSecond = (await answer(fx, secret, 'list_tasks', {
          [`${filter}_id`]: caller.id,
          limit: 1,
          cursor: mcpFirst.next_cursor,
        })) as Page
        expect(
          mcpSecond.tasks.map((task) => task.id),
          label,
        ).toEqual([mine[1]])
      }
    }
  })
})

describe('me as a task assignee or reviewer', () => {
  it('sets the caller on create and update, on REST and MCP, with an agent key', async () => {
    const fx = await setup()
    const created = await rest(fx, AGENT_KEY, 'POST', '/v1/tasks', {
      project: 'FW',
      title: 'Mine',
      assignee_id: 'me',
      reviewer_id: 'me',
    })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({ assignee_id: fx.agent.id, reviewer_id: fx.agent.id })
    const theirs = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub.id,
      assignee_id: fx.guest.id,
    })
    const patched = await rest(fx, AGENT_KEY, 'PATCH', `/v1/tasks/QN-${theirs.num}`, {
      assignee_id: 'me',
      reviewer_id: 'me',
    })
    expect(patched.status).toBe(200)
    expect(patched.body).toMatchObject({ assignee_id: fx.agent.id, reviewer_id: fx.agent.id })

    const made = await answer(fx, AGENT_KEY, 'create_task', {
      project: 'FW',
      title: 'Mine too',
      assignee_id: 'me',
      reviewer_id: 'me',
    })
    const stored = (await fx.t.run((ctx) => byId(ctx, 'issues', made.id))) as Doc<'issues'>
    expect(stored).toMatchObject({ assignee_id: fx.agent.id, reviewer_id: fx.agent.id })
    const other = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub2.id,
      assignee_id: fx.guest.id,
    })
    await answer(fx, AGENT_KEY, 'update_task', {
      ref: `QN-${other.num}`,
      assignee_id: 'me',
      reviewer_id: 'me',
    })
    expect(await fx.t.run((ctx) => byId(ctx, 'issues', other.id))).toMatchObject({
      assignee_id: fx.agent.id,
      reviewer_id: fx.agent.id,
    })
  })
})

describe('me as the workload person', () => {
  it("answers the caller's own row on REST and MCP", async () => {
    const fx = await setup()
    for (const [secret, caller] of [
      [AGENT_KEY, fx.agent],
      [USER_TOKEN, fx.user],
    ] as const) {
      const viaRest = await rest(fx, secret, 'GET', '/v1/workload?person=me')
      expect(viaRest.status).toBe(200)
      expect(viaRest.body.people.map((p: { id: string }) => p.id)).toEqual([caller.id])
      const viaMcp = await answer(fx, secret, 'get_workload', { person: 'me' })
      expect(viaMcp.people.map((p: { id: string }) => p.id)).toEqual([caller.id])
    }
  })
})

describe('a user id that is neither a uuid nor me', () => {
  it('is refused with a sentence that names both forms, and no other argument takes me', async () => {
    const fx = await setup()
    const refusal = async (path: string, method = 'GET', body?: unknown) => {
      const res = await rest(fx, AGENT_KEY, method, path, body)
      expect(res.status, path).toBe(400)
      return res.body.error
    }
    expect(await refusal('/v1/tasks?assignee=Me')).toBe(
      'assignee must be a profile uuid, or me for yourself',
    )
    expect(await refusal('/v1/tasks?owner=myself')).toBe(
      'owner must be a profile uuid, or me for yourself',
    )
    expect(
      await refusal('/v1/tasks', 'POST', { project: 'FW', title: 'x', reviewer_id: 'ME' }),
    ).toBe('reviewer_id must be a profile uuid, me for yourself, or null')
    expect(
      await refusal('/v1/tasks', 'POST', { project: 'FW', title: 'x', reporter_id: 'me' }),
    ).toBe('reporter_id must be a profile uuid')
    const notUser = 'Invalid user id: expected a uuid, or "me" for yourself'
    expect(await tool(fx, AGENT_KEY, 'list_tasks', { owner_id: 'Me' })).toMatchObject({
      content: [
        {
          type: 'text',
          text: `Input validation error: Invalid arguments for tool list_tasks: owner_id: ${notUser}`,
        },
      ],
      isError: true,
    })
    expect(
      await tool(fx, AGENT_KEY, 'create_task', { project: 'FW', title: 'x', assignee_id: 'you' }),
    ).toMatchObject({
      content: [
        {
          type: 'text',
          text: `Input validation error: Invalid arguments for tool create_task: assignee_id: ${notUser}`,
        },
      ],
      isError: true,
    })
    expect(
      await tool(fx, AGENT_KEY, 'create_task', { project: 'FW', title: 'x', reporter_id: 'me' }),
    ).toMatchObject({
      content: [
        {
          type: 'text',
          text: 'Input validation error: Invalid arguments for tool create_task: reporter_id: Invalid UUID',
        },
      ],
      isError: true,
    })
  })
})
