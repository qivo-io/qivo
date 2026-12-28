/* Invitation email from the app (invites.ts): an org admin adding a person,
 * correcting a pending person's address or inviting a new project guest
 * schedules one letter once the mutation commits. Covers the wording, the
 * guest ending, the sign-up or sign-in link, the audit record and the cases
 * that send nothing. */
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, components, internal } from '../_generated/api'
import authSchema from '../betterAuth/schema'
import type { Refusal, RefusalCode } from '../lib/functions'
import { INVITE_NOT_HELD, INVITE_SENDING, LIMITS } from '../lib/limits'
import { NAMED_READ } from '../lib/namedPages'
import { as, expectRefusal, NOW, newT, plantSeat, type T, uuid, withOrg } from './helpers.setup'

async function refused(p: Promise<unknown>, code: RefusalCode, sentence: string): Promise<void> {
  const e = await expectRefusal(p, code)
  expect((e.data as Refusal).message).toBe(sentence)
}

declare const process: { env: Record<string, string | undefined> }

const newAuthT = (): T => {
  const t = newT()
  t.registerComponent('betterAuth', authSchema, import.meta.glob('../betterAuth/**/*.ts'))
  return t
}

type Letter = { to: string[]; subject: string; text: string; html: string }

let fetch: ReturnType<typeof vi.fn>
const letters = (): Letter[] => fetch.mock.calls.map(([, init]) => JSON.parse(init.body))

function mailedToken(letter: Letter, page: 'signup' | 'signin'): string {
  const prefix = `${process.env.SITE_URL}/app#${page}?invite=`
  const url = letter.text.split('\n').find((line) => line.startsWith(prefix))
  const token = url?.slice(prefix.length) ?? ''
  expect(token).toMatch(/^[a-f0-9]+$/)
  expect(letter.html).toContain(`href="${url}"`)
  return token
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('LETTERMINT_API_KEY', 'test-only-provider-token')
  vi.stubEnv('MAIL_FROM', 'no-reply@qivo.io')
  fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message_id: 'm' }) })
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const isoNow = () => new Date().toISOString()
const flush = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers())

const person = (orgId: string, email: string, extra: Record<string, unknown> = {}) => ({
  org_id: orgId,
  id: uuid(),
  name: 'Anna Larsson',
  email,
  org_role: 'user' as const,
  kind: 'person' as const,
  color: '#123456',
  ...extra,
})

const inviteRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('platform_audit_log').collect()).filter((r) => r.action === 'invite_email'),
  )

describe('invitations from the app', () => {
  it('only redirects project access confirmed for the current invitation and destination', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const org_id = f.org.id
    const email = 'anna@example.se'
    const new_email = 'anna.l@example.se'
    const seat = await plantSeat(t, { org_id, email })
    const args = { org_id, profile_id: seat.id, email, new_email }
    const review = async () => {
      const token = await admin.query(api.profiles.invitationAccess, args)
      if (token === null) throw new Error('Expected to confirm existing project access')
      return token
    }
    const edit = (access_confirmation?: string, address = new_email) =>
      admin.mutation(api.profiles.update, {
        org_id,
        id: seat.id,
        patch: { email: address },
        access_confirmation,
      })
    const grant = await t.run((ctx) =>
      ctx.db.insert('project_access', {
        project_id: f.hidden.id,
        profile_id: seat.id,
        level: 'viewer',
      }),
    )
    await expectRefusal(edit(), 'rule', /Reload.*confirm/)
    await expectRefusal(as(t, f.user).query(api.profiles.invitationAccess, args), 'forbidden')
    await expectRefusal(
      as(t, f.otherAdmin).query(api.profiles.invitationAccess, { ...args, org_id: f.otherOrg.id }),
      'not_found',
    )
    await expectRefusal(
      admin.query(api.profiles.invitationAccess, { ...args, email: null }),
      'rule',
      /invitation.*changed/i,
    )
    const viewed = await review()
    expect(viewed).toMatch(/^[a-f0-9]+$/)
    await expectRefusal(edit(viewed, 'someone@example.se'), 'rule', /confirm/)
    await t.run((ctx) => ctx.db.patch(grant, { level: 'user' }))
    await expectRefusal(edit(viewed), 'rule', /confirm/)
    const upgraded = await review()
    await t.run((ctx) => ctx.db.delete(grant))
    await expectRefusal(edit(upgraded), 'rule', /confirm/)
    expect(await admin.query(api.profiles.invitationAccess, args)).toBeNull()
    await t.run((ctx) => ctx.db.patch(f.sub._id, { lead_id: seat.id, archived_at: NOW }))
    await expectRefusal(edit(), 'rule', /confirm/)
    const led = await review()
    await t.run((ctx) => ctx.db.patch(seat._id, { email: 'another@example.se' }))
    await expectRefusal(edit(led), 'rule', /confirm/)
    await t.run((ctx) => ctx.db.patch(seat._id, { email }))
    await edit(led, ' Anna.L@Example.SE ')
    await flush(t)
    expect(letters().map((letter) => letter.to)).toEqual([[new_email]])
    expect(await admin.query(api.people.get, { org_id, id: seat.id })).toMatchObject({
      person: { email: new_email },
    })
  })

  it('refuses an address change when it cannot finish checking invitation access', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const org_id = f.org.id
    const email = 'anna@example.se'
    const new_email = 'anna.l@example.se'
    const { id } = await plantSeat(t, { org_id, email })
    const admin = as(t, f.admin)
    const ranges = NAMED_READ.ranges
    try {
      NAMED_READ.ranges = 2
      await expectRefusal(
        admin.mutation(api.profiles.update, { org_id, id, patch: { email: new_email } }),
        'rule',
        /could not finish checking/,
      )
      await expectRefusal(
        admin.query(api.profiles.invitationAccess, { org_id, profile_id: id, email, new_email }),
        'rule',
        /could not finish checking/,
      )
      await admin.mutation(api.profiles.update, { org_id, id, patch: { email, name: 'Anna' } })
    } finally {
      NAMED_READ.ranges = ranges
    }
    expect(await admin.query(api.people.get, { org_id, id })).toMatchObject({
      person: { email, name: 'Anna' },
    })
  })

  it('emails a person added in Settings, and records it as the system', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const added = person(f.org.id, 'Anna.L@Example.SE')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await flush(t)
    const [letter] = letters()
    expect(letter.to).toEqual(['anna.l@example.se'])
    expect(letter.subject).toBe('You are invited to Qivo')
    expect(letter.text).toContain(
      'Testbed Labs has invited you to join their organization. Sign in or create an account with anna.l@example.se to join:',
    )
    const token = mailedToken(letter, 'signup')
    expect(await t.query(api.invites.landing, { token })).toEqual({
      email: 'anna.l@example.se',
      org_id: f.org.id,
      sign_in_method: 'any',
      org_name: 'Testbed Labs',
    })
    expect(
      (await inviteRows(t)).map((r) => [r.actor_email, r.target_profile_id, r.detail]),
    ).toEqual([
      [
        'system',
        added.id,
        { email: 'anna.l@example.se', sent: true, resend: false, settled: true, by: f.admin.id },
      ],
    ])
  })

  it('says "as a guest" when the address has a home organization elsewhere, and links to sign-in', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const now = Date.now()
    const email = 'home@example.se'
    await plantSeat(t, {
      org_id: f.otherOrg.id,
      email,
      auth_user_id: 'home-login',
      accepted_at: NOW,
    })
    await t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: { name: 'other', email, emailVerified: true, createdAt: now, updatedAt: now },
      },
    })
    await as(t, f.admin).mutation(api.profiles.create, person(f.org.id, email))
    await flush(t)
    const [letter] = letters()
    expect(letter.text).toContain(
      'Testbed Labs has invited you to join their organization as a guest.',
    )
    expect(letter.html).toContain('their organization as a guest.')
    const token = mailedToken(letter, 'signin')
    expect(await t.query(api.invites.landing, { token })).toEqual({
      email,
      org_id: f.org.id,
      sign_in_method: 'any',
      org_name: 'Testbed Labs',
    })
  })

  it('reveals no invitation for a changed link, a guessed address, the demo or a deleting organization', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const email = 'invited@example.se'
    await as(t, f.admin).mutation(api.profiles.create, person(f.org.id, email))
    await flush(t)
    const original = mailedToken(letters()[0], 'signup')
    const read = (token: string) => t.query(api.invites.landing, { token })
    expect(await read(original)).toEqual({
      email,
      org_id: f.org.id,
      org_name: 'Testbed Labs',
      sign_in_method: 'any',
    })
    const changed = (original.startsWith('0') ? '1' : '0') + original.slice(1)
    for (const token of [changed, email, '', 'a'.repeat(4096)]) {
      expect(await read(token)).toBeNull()
    }
    vi.stubEnv('APP_MODE', 'demo')
    expect(await read(original)).toBeNull()
    vi.stubEnv('APP_MODE', '')
    await t.run((ctx) =>
      ctx.db.insert('org_removals', {
        org_id: f.org.id,
        reason: 'requested',
        ended_at: NOW,
        delete_after: NOW,
        phase: 'profiles',
        progress_at: NOW,
        created_at: NOW,
      }),
    )
    expect(await read(original)).toBeNull()
  })

  it('stops showing an invitation when the address changes or the seat is deactivated, removed or claimed', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const added = person(f.org.id, 'first@example.se')
    const admin = as(t, f.admin)
    const seat = { org_id: f.org.id, id: added.id }
    await admin.mutation(api.profiles.create, added)
    await flush(t)
    const read = (index: number) =>
      t.query(api.invites.landing, { token: mailedToken(letters()[index], 'signup') })
    const email = 'corrected@example.se'
    await admin.mutation(api.profiles.update, { ...seat, patch: { email } })
    await flush(t)
    expect(await read(0)).toBeNull()
    const landing = { email, org_id: f.org.id, org_name: 'Testbed Labs', sign_in_method: 'any' }
    expect(await read(1)).toEqual(landing)
    await admin.mutation(api.profiles.update, { ...seat, patch: { active: false } })
    expect(await read(1)).toBeNull()
    await admin.mutation(api.profiles.remove, seat)
    await flush(t)
    await admin.mutation(api.profiles.create, { ...added, email })
    await flush(t)
    expect(await read(1)).toBeNull()
    expect(await read(2)).toEqual(landing)
    await t.run(async (ctx) => {
      const current = await ctx.db
        .query('profiles')
        .withIndex('by_uuid', (q) => q.eq('id', added.id))
        .unique()
      if (current) await ctx.db.patch(current._id, { auth_user_id: 'claimed', accepted_at: NOW })
    })
    expect(await read(2)).toBeNull()
  })

  it('sends corrected work sign-in instructions and applies them to the original link', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const email = 'selma@example.se'
    const added = person(f.org.id, email)
    const seat = { org_id: f.org.id, id: added.id }
    await admin.mutation(api.profiles.create, { ...added, sign_in_method: 'google' })
    await admin.mutation(api.profiles.update, {
      ...seat,
      patch: { sign_in_method: 'microsoft' },
      expected: { sign_in_method: 'google' },
    })
    await flush(t)
    expect(letters()).toHaveLength(1)
    const [letter] = letters()
    const token = mailedToken(letter, 'signin')
    const landing = () => t.query(api.invites.landing, { token })
    expect(await landing()).toEqual({
      org_id: f.org.id,
      org_name: 'Testbed Labs',
      email,
      sign_in_method: 'microsoft',
    })
    expect(letter.text).toContain('\nTestbed Labs\n')
    expect(letter.html).toMatch(/<p[^>]*><strong[^>]*>Testbed Labs<\/strong><\/p>/)
    for (const body of [letter.text, letter.html]) {
      expect(body).toContain('Microsoft work or school account')
      expect(body).toContain(email)
      expect(body).not.toMatch(/sign up|create an account/i)
    }
    await admin.mutation(api.profiles.update, {
      ...seat,
      patch: { sign_in_method: 'google' },
      expected: { sign_in_method: 'microsoft' },
    })
    await flush(t)
    const corrected = letters()[1]
    mailedToken(corrected, 'signin')
    expect(corrected.text).toContain('Google Workspace account')
    expect(corrected.html).toContain('Google Workspace account')
    expect((await landing())?.sign_in_method).toBe('google')
    await expectRefusal(
      admin.mutation(api.profiles.update, {
        ...seat,
        patch: { sign_in_method: 'any' },
        expected: { sign_in_method: 'microsoft' },
      }),
      'conflict',
    )
    expect(await admin.query(api.people.get, seat)).toMatchObject({
      person: { pending: true, sign_in_method: 'google' },
    })
    await admin.mutation(api.profiles.update, { ...seat, patch: { sign_in_method: 'any' } })
    await flush(t)
    mailedToken(letters()[2], 'signup')
    expect((await landing())?.sign_in_method).toBe('any')
  })

  it('refuses Google Workspace for a personal Gmail address but allows other methods', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const added = person(f.org.id, 'Anna+test@Gmail.com')
    await expectRefusal(
      admin.mutation(api.profiles.create, { ...added, sign_in_method: 'google' }),
      'rule',
      /anna\+test@gmail\.com.*Google Workspace/,
    )
    await admin.mutation(api.profiles.create, { ...added, sign_in_method: 'microsoft' })
    await flush(t)
    expect(letters().map((letter) => letter.text)).toEqual([
      expect.stringContaining('Microsoft work or school account'),
    ])
  })

  it('checks the saved Google Workspace requirement when only the pending email changes', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const added = person(f.org.id, 'anna@mygmail.com')
    const seat = { org_id: f.org.id, id: added.id }
    await admin.mutation(api.profiles.create, { ...added, sign_in_method: 'google' })
    const email = 'anna@gmail.com'
    await expectRefusal(
      admin.mutation(api.profiles.update, { ...seat, patch: { email } }),
      'rule',
      /Google Workspace/,
    )
    await admin.mutation(api.profiles.update, { ...seat, patch: { email, sign_in_method: 'any' } })
    expect(await admin.query(api.people.get, seat)).toMatchObject({
      person: { email, sign_in_method: 'any' },
    })
  })

  it.each([
    {
      changed: 'role during an address and method correction',
      seen: { org_role: 'viewer' },
      patch: { email: 'new@example.test', sign_in_method: 'any' },
    },
    {
      changed: 'recipient before a promotion',
      seen: { email: 'old@example.se' },
      patch: { org_role: 'admin' },
    },
    {
      changed: 'active status before granting project creation',
      seen: { active: false, can_create_projects: false },
      patch: { can_create_projects: true },
    },
    {
      changed: 'active status before an address correction',
      seen: { active: false },
      patch: { email: 'new@example.test' },
    },
    {
      changed: 'project creation permission before an address correction',
      seen: { can_create_projects: true },
      patch: { email: 'new@example.test' },
    },
    {
      changed: 'role before a method change',
      seen: { org_role: 'viewer' },
      patch: { sign_in_method: 'any' },
    },
    {
      changed: 'individual method before an address correction',
      seen: { sign_in_method: 'any' },
      patch: { email: 'new@example.test' },
    },
    {
      changed: 'destination domain before an address correction',
      seen: { new_domain_method: 'google' },
      patch: { email: 'new@example.test' },
    },
    {
      changed: 'original domain before a promotion',
      seen: { original_domain_method: 'google' },
      patch: { org_role: 'admin' },
    },
  ] as const)('refuses an invitation edit after a change of $changed', async ({ seen, patch }) => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const added = person(f.org.id, 'anna@example.se')
    const seat = { org_id: f.org.id, id: added.id }
    await admin.mutation(api.profiles.create, { ...added, sign_in_method: 'google' })
    await flush(t)
    const original = {
      email: added.email,
      org_role: added.org_role,
      sign_in_method: 'google',
    } as const
    await expectRefusal(
      admin.mutation(api.profiles.update, {
        ...seat,
        patch,
        expected_invitation: { ...original, ...seen },
      }),
      'rule',
      /invitation.*changed/i,
    )
    await flush(t)
    expect(await admin.query(api.people.get, seat)).toMatchObject({ person: original })
    expect(letters().map((letter) => letter.to)).toEqual([[added.email]])
  })

  it('refuses to redirect newly granted rights or promote a deactivated invitation', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const org_id = f.org.id
    const added = person(org_id, 'anna@example.se')
    const seat = { org_id, id: added.id }
    await admin.mutation(api.profiles.create, added)
    await flush(t)
    const expected_invitation = {
      email: added.email,
      org_role: added.org_role,
      sign_in_method: 'any',
      active: true,
      can_create_projects: false,
    } as const
    await admin.mutation(api.profiles.update, {
      ...seat,
      expected_invitation,
      patch: { can_create_projects: true },
    })
    await expectRefusal(
      admin.mutation(api.profiles.update, {
        ...seat,
        expected_invitation,
        patch: { email: 'new@example.test' },
      }),
      'rule',
      /invitation.*changed/i,
    )
    await admin.mutation(api.profiles.update, { ...seat, patch: { can_create_projects: false } })
    await admin.mutation(api.profiles.deactivate, seat)
    await expectRefusal(
      admin.mutation(api.profiles.update, {
        ...seat,
        expected_invitation,
        patch: { org_role: 'admin' },
      }),
      'rule',
      /invitation.*changed/i,
    )
    expect(await admin.query(api.people.get, seat)).toMatchObject({
      person: { email: added.email, org_role: 'user', active: false },
    })
    await flush(t)
    expect(letters().map((letter) => letter.to)).toEqual([[added.email]])
  })

  it('checks the individual fallback even when the domain still requires the same method', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const org_id = f.org.id
    const added = person(org_id, 'anna@example.se')
    await admin.mutation(api.profiles.create, { ...added, sign_in_method: 'google' })
    await flush(t)
    await t.run((ctx) =>
      ctx.db.insert('sign_in_domains', {
        org_id,
        domain: 'example.se',
        requirement: { method: 'microsoft', company: 'test-directory' },
        version: uuid(),
      }),
    )
    const correction = {
      org_id,
      id: added.id,
      patch: { email: 'anna@gmail.com', sign_in_method: 'any' },
      expected: { email: added.email, sign_in_method: 'microsoft' },
    } as const
    const seen = {
      email: added.email,
      org_role: added.org_role,
      original_domain_method: 'microsoft',
    } as const
    await expectRefusal(
      admin.mutation(api.profiles.update, {
        ...correction,
        expected_invitation: { ...seen, sign_in_method: 'any' },
      }),
      'rule',
      /invitation.*changed/i,
    )
    await admin.mutation(api.profiles.update, {
      ...correction,
      expected_invitation: { ...seen, sign_in_method: 'google' },
    })
    await flush(t)
    expect(letters().map((letter) => letter.to)).toEqual([[added.email], ['anna@gmail.com']])
    const token = mailedToken(letters()[1], 'signup')
    expect(await t.query(api.invites.landing, { token })).toMatchObject({
      email: 'anna@gmail.com',
      sign_in_method: 'any',
    })
  })

  it('refuses Google Workspace for a new guest with a googlemail.com address', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    await expectRefusal(
      as(t, f.admin).mutation(api.projects.inviteGuest, {
        org_id: f.org.id,
        project_id: f.meta.id,
        email: 'guest@GoogleMail.com',
        level: 'viewer',
        sign_in_method: 'google',
      }),
      'rule',
      /Google Workspace/,
    )
  })

  it('blocks a stale address correction that drops work sign-in but accepts a new method with it', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const org_id = f.org.id
    const added = person(org_id, 'lena@example.se')
    const seat = { org_id, id: added.id }
    await admin.mutation(api.profiles.create, added)
    await flush(t)
    for (const domain of ['example.se', 'studio.test']) {
      await t.run((ctx) =>
        ctx.db.insert('sign_in_domains', {
          org_id,
          domain,
          requirement: { method: 'google', company: domain },
          version: uuid(),
        }),
      )
    }
    const email = 'lena@example.test'
    await expectRefusal(
      admin.mutation(api.profiles.update, {
        ...seat,
        patch: { email },
        expected: { email: added.email },
      }),
      'rule',
      /sign-in requirement/,
    )
    expect(await admin.query(api.people.get, seat)).toMatchObject({
      person: { email: added.email, sign_in_method: 'google' },
    })
    const protectedEmail = 'lena@studio.test'
    await admin.mutation(api.profiles.update, { ...seat, patch: { email: protectedEmail } })
    await flush(t)
    expect(await admin.query(api.people.get, seat)).toMatchObject({
      person: { email: protectedEmail, sign_in_method: 'google', sign_in_locked: true },
    })
    await admin.mutation(api.profiles.update, {
      ...seat,
      patch: { email, sign_in_method: 'microsoft' },
      expected: { email: protectedEmail, sign_in_method: 'google' },
    })
    await flush(t)
    expect(letters().map((letter) => letter.to)).toEqual([[added.email], [protectedEmail], [email]])
    const token = mailedToken(letters()[2], 'signin')
    expect(await t.query(api.invites.landing, { token })).toMatchObject({
      email,
      sign_in_method: 'microsoft',
    })
  })

  it('follows a live domain rule without copying it to the invitation', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    const org_id = f.org.id
    const policy = await t.run((ctx) =>
      ctx.db.insert('sign_in_domains', {
        org_id,
        domain: 'example.se',
        requirement: { method: 'google', company: 'example.se' },
        version: uuid(),
      }),
    )
    const added = person(org_id, 'lena@example.se')
    await admin.mutation(api.profiles.create, { ...added, sign_in_method: 'microsoft' })
    await flush(t)
    const [letter] = letters()
    expect(letter.text).toContain('Google Workspace account')
    const token = mailedToken(letter, 'signin')
    const landing = () => t.query(api.invites.landing, { token })
    const seat = { org_id, id: added.id }
    await admin.mutation(api.profiles.update, { ...seat, patch: { sign_in_method: 'any' } })
    expect(await admin.query(api.people.get, seat)).toMatchObject({
      person: { sign_in_method: 'google', sign_in_locked: true },
    })
    expect((await landing())?.sign_in_method).toBe('google')
    await t.run((ctx) => ctx.db.patch(policy, { requirement: undefined, version: uuid() }))
    expect((await landing())?.sign_in_method).toBe('any')
  })

  it('refuses invitation sign-in choices for agents and claimed seats', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const admin = as(t, f.admin)
    await expectRefusal(
      admin.mutation(api.profiles.create, {
        ...person(f.org.id, ''),
        kind: 'agent',
        sign_in_method: 'google',
      }),
      'rule',
      /sign-in method/,
    )
    for (const { id } of [f.agent, f.user]) {
      await expectRefusal(
        admin.mutation(api.profiles.update, {
          org_id: f.org.id,
          id,
          patch: { sign_in_method: 'microsoft' },
        }),
        'rule',
        /sign-in method/,
      )
    }
  })

  it('keeps the original guest requirement when another grant uses the same address', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const invite = (sign_in_method: 'google' | 'any') =>
      as(t, f.admin).mutation(api.projects.inviteGuest, {
        org_id: f.org.id,
        project_id: f.meta.id,
        email: 'guest@example.se',
        level: 'viewer',
        sign_in_method,
      })
    await invite('google')
    await flush(t)
    const [letter] = letters()
    expect(letter.text).toContain('as a guest')
    expect(letter.html).toContain('Google Workspace account')
    const token = mailedToken(letter, 'signin')
    expect((await invite('any')).emailed).toBe(false)
    expect((await t.query(api.invites.landing, { token }))?.sign_in_method).toBe('google')
  })

  it('emails a new project guest once, with the guest ending', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const invite = () =>
      as(t, f.admin).mutation(api.projects.inviteGuest, {
        org_id: f.org.id,
        project_id: f.meta.id,
        email: 'Guest.New@Example.se',
        level: 'viewer',
      })
    await invite()
    await flush(t)
    expect(letters().map((l) => l.text.split('\n')[2])).toEqual([
      'Testbed Labs has invited you to join their organization as a guest. Sign in or create an account with guest.new@example.se to join:',
    ])
    // inviting the existing seat again only updates its access
    expect((await invite()).emailed).toBe(false)
    await flush(t)
    expect(letters()).toHaveLength(1)
  })

  it('stores a Unicode domain as punycode and names a guest by the local part, cut to 80', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const invite = (email: string) =>
      as(t, f.admin).mutation(api.projects.inviteGuest, {
        org_id: f.org.id,
        project_id: f.meta.id,
        email,
        level: 'viewer',
      })
    // the old code stored the Unicode domain and the whole local part as the name
    const local = 'g'.repeat(LIMITS.personName.max + 20)
    await invite('Anna@Bücher.DE')
    await invite(`${local}@example.se`)
    const seats = await t.run(async (ctx) =>
      (
        await ctx.db
          .query('profiles')
          .withIndex('by_org', (q) => q.eq('org_id', f.org.id))
          .collect()
      )
        .filter((p) => p.org_role === 'guest' && p.id !== f.guest.id)
        .map((p) => [p.email, p.name]),
    )
    expect(seats).toEqual([
      ['anna@xn--bcher-kva.de', 'anna'],
      [`${local}@example.se`, 'g'.repeat(LIMITS.personName.max)],
    ])
    // each invitation schedules its own send, and the two sends run at once,
    // so their letters leave in either order
    await flush(t)
    expect(
      letters()
        .map((l) => l.to[0])
        .sort(),
    ).toEqual(['anna@xn--bcher-kva.de', `${local}@example.se`])
    expect(letters().every((l) => l.to.length === 1)).toBe(true)
  })

  it('stores and emails an address with an apostrophe', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    // the old rule refused it, though Better Auth and Google accept it
    await as(t, f.admin).mutation(api.projects.inviteGuest, {
      org_id: f.org.id,
      project_id: f.meta.id,
      email: "Sean.O'Brien@Company.com",
      level: 'viewer',
    })
    const stored = await t.run((ctx) =>
      ctx.db
        .query('profiles')
        .withIndex('by_org_email', (q) =>
          q.eq('org_id', f.org.id).eq('email', "sean.o'brien@company.com"),
        )
        .unique(),
    )
    expect(stored?.org_role).toBe('guest')
    await flush(t)
    expect(letters().map((l) => l.to)).toEqual([["sean.o'brien@company.com"]])
  })

  it('emails a quickly corrected address once, and nothing for an agent', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const added = person(f.org.id, 'typo@example.se')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await as(t, f.admin).mutation(api.profiles.create, {
      ...person(f.org.id, ''),
      email: null,
      kind: 'agent',
      name: 'Release Bot',
    })
    await as(t, f.admin).mutation(api.profiles.update, {
      org_id: f.org.id,
      id: added.id,
      patch: { email: 'right@example.se' },
    })
    await flush(t)
    // the first send saw a different address than the seat now holds, so it stood down
    expect(letters().map((l) => l.to[0])).toEqual(['right@example.se'])
    await as(t, f.admin).mutation(api.profiles.update, {
      org_id: f.org.id,
      id: added.id,
      patch: { name: 'Anna L' },
    })
    await flush(t)
    expect(letters()).toHaveLength(1)
    const detail = await t.run((ctx) =>
      ctx.db
        .query('platform_audit_log')
        .withIndex('by_target_profile', (q) => q.eq('target_profile_id', added.id))
        .collect(),
    )
    expect(detail.map((r) => r.detail.email)).toEqual(['right@example.se'])
  })

  it('skips a seat claimed before its send, and emails a reactivated seat only if no delivered invitation is on record', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const claimed = person(f.org.id, 'quick@example.se')
    await as(t, f.admin).mutation(api.profiles.create, claimed)
    await t.run(async (ctx) => {
      const seat = await ctx.db
        .query('profiles')
        .withIndex('by_uuid', (q) => q.eq('id', claimed.id))
        .unique()
      if (seat) await ctx.db.patch(seat._id, { auth_user_id: 'quick-login' })
    })
    await flush(t)
    expect(letters()).toEqual([])
    expect(await inviteRows(t)).toEqual([])

    const later = person(f.org.id, 'typo@example.se')
    const update = (patch: Record<string, unknown>) =>
      as(t, f.admin).mutation(api.profiles.update, { org_id: f.org.id, id: later.id, patch })
    await as(t, f.admin).mutation(api.profiles.create, later)
    await flush(t)
    await update({ active: false })
    await update({ email: 'right@example.se' })
    await flush(t)
    expect(letters().map((l) => l.to[0])).toEqual(['typo@example.se'])
    await update({ active: true })
    await flush(t)
    expect(letters().map((l) => l.to[0])).toEqual(['typo@example.se', 'right@example.se'])
    await update({ active: false })
    await update({ active: true })
    await flush(t)
    expect(letters()).toHaveLength(2)
  })

  it('lets one person receive a letter for every correction', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const added = person(f.org.id, 'try0@example.se')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await flush(t)
    for (let i = 1; i <= 6; i++) {
      await as(t, f.admin).mutation(api.profiles.update, {
        org_id: f.org.id,
        id: added.id,
        patch: { email: `try${i}@example.se` },
      })
      await flush(t)
    }
    expect(letters().map((l) => l.to[0])).toEqual(
      [0, 1, 2, 3, 4, 5, 6].map((i) => `try${i}@example.se`),
    )
  })

  it('caps an organization at 50 letters an hour, not counting held-back or unattempted ones', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const plantSends = (n: number, detail: Record<string, unknown>) =>
      t.run(async (ctx) => {
        for (let i = 0; i < n; i++) {
          await ctx.db.insert('platform_audit_log', {
            ts: new Date().toISOString(),
            actor_email: 'system',
            action: 'invite_email',
            target_org_id: f.org.id,
            detail,
          })
        }
      })
    // 46 delivered and 3 uncertain count; held-back and never-attempted ones do not
    await plantSends(46, { email: 'earlier@example.se', sent: true, resend: false })
    await plantSends(3, {
      email: 'timeout@example.se',
      sent: false,
      resend: false,
      settled: true,
      uncertain: true,
    })
    await plantSends(3, { email: 'held@example.se', sent: false, resend: false, limited: true })
    await plantSends(3, { email: 'unsent@example.se', sent: false, resend: false, settled: true })
    await as(t, f.admin).mutation(api.profiles.create, person(f.org.id, 'fiftieth@example.se'))
    await flush(t)
    await as(t, f.admin).mutation(api.profiles.create, person(f.org.id, 'over@example.se'))
    await flush(t)
    expect(letters().map((l) => l.to[0])).toEqual(['fiftieth@example.se'])
    const rows = (await inviteRows(t)).filter((r) => r.target_profile_id !== undefined)
    expect(rows.map((r) => [r.detail.email, r.detail.sent, r.detail.limited ?? false])).toEqual([
      ['fiftieth@example.se', true, false],
      ['over@example.se', false, true],
    ])
    // the next hour starts a new count
    vi.advanceTimersByTime(3_600_001)
    await as(t, f.admin).mutation(api.profiles.create, person(f.org.id, 'later@example.se'))
    await flush(t)
    expect(letters().map((l) => l.to[0])).toEqual(['fiftieth@example.se', 'later@example.se'])
  })

  it('reserves the last slot under the cap for only one of two simultaneous sends', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    await t.run(async (ctx) => {
      for (let i = 0; i < 49; i++) {
        await ctx.db.insert('platform_audit_log', {
          ts: new Date().toISOString(),
          actor_email: 'system',
          action: 'invite_email',
          target_org_id: f.org.id,
          channel: 'app',
          detail: { email: 'earlier@example.se', sent: true, resend: false },
        })
      }
    })
    const a = await plantSeat(t, { org_id: f.org.id, email: 'a@example.se' })
    const b = await plantSeat(t, { org_id: f.org.id, email: 'b@example.se' })
    const reserve = (seat: { id: string; email?: string }) =>
      t.mutation(internal.invites.reserve, {
        profile_id: seat.id,
        org_id: f.org.id,
        email: seat.email ?? '',
        resend: false,
        actor: { email: 'system' },
        app: true,
      })
    const outcomes = await Promise.all([reserve(a), reserve(b)])
    expect(outcomes.map((o) => o.allowed).sort()).toEqual([false, true])
  })

  it('reserves nothing for a seat readdressed or removed since it was read', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const added = person(f.org.id, 'anna@example.se')
    await as(t, f.admin).mutation(api.profiles.create, added)
    const reserve = (email: string) =>
      t.mutation(internal.invites.reserve, {
        profile_id: added.id,
        org_id: f.org.id,
        email,
        resend: false,
        actor: { email: 'system' },
        app: true,
      })
    expect(await reserve('old@example.se')).toEqual({ row: null, allowed: false })
    expect((await reserve('anna@example.se')).allowed).toBe(true)
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id: added.id })
    expect(await reserve('anna@example.se')).toEqual({ row: null, allowed: false })
  })

  it('skips automatic operator mail if the saved address changed before lookup', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const first = await plantSeat(t, { org_id: f.org.id, email: 'corrected@example.se' })
    const second = await plantSeat(t, { org_id: f.org.id, email: 'anna@example.se' })
    const targets = await t.query(internal.invites.targets, {
      invites: [
        { profile_id: first.id, email: 'old@example.se' },
        { profile_id: second.id, email: 'anna@example.se' },
      ],
      operator: true,
      strict: false,
    })
    expect(targets.map((target) => target.email)).toEqual(['anna@example.se'])
  })

  it('refuses an operator resend if the address changes before reservation', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const org_id = f.org.id
    const seat = await plantSeat(t, { org_id, email: 'corrected@example.se' })
    await expectRefusal(
      t.mutation(internal.invites.reserve, {
        profile_id: seat.id,
        org_id,
        email: 'old@example.se',
        resend: true,
        actor: { email: 'operator@example.se' },
        app: false,
      }),
      'rule',
      /address changed/i,
    )
    expect(await inviteRows(t)).toEqual([])
  })

  it('skips a seat claimed since it was saved, unless the request is strict', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const targets = (strict: boolean) =>
      t.query(internal.invites.targets, {
        invites: [{ profile_id: f.user.id }],
        operator: true,
        strict,
      })
    expect(await targets(false)).toEqual([])
    await expect(targets(true)).rejects.toThrow(/invitation not found/)
  })

  it('shows app sends in the organization detail but not in the operator audit listing', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const now = Date.now()
    const user = await t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: 'op',
          email: 'op@platform.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      },
    })
    await t.run((ctx) =>
      ctx.db.insert('platform_admins', { auth_user_id: user._id, note: '', created_at: NOW }),
    )
    const op = t.withIdentity({ subject: user._id as string })
    const added = person(f.org.id, 'anna@example.se')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await flush(t)
    const detail = await op.action(api.adminPeople.orgDetail, { org_id: f.org.id })
    expect(detail.members.find((m) => m.profile_id === added.id)?.invite).toMatchObject({
      sent: true,
    })
    expect((await op.query(api.admin.auditLog, {})).rows.map((r) => r.action)).not.toContain(
      'invite_email',
    )
    // many newer app emails never push an operator action out of the listing
    await t.run(async (ctx) => {
      await ctx.db.insert('platform_audit_log', {
        ts: new Date(Date.now() - 60_000).toISOString(),
        actor_email: 'op@platform.test',
        action: 'create_org',
        target_org_id: f.org.id,
        detail: {},
      })
      for (let i = 0; i < 300; i++) {
        await ctx.db.insert('platform_audit_log', {
          ts: new Date().toISOString(),
          actor_email: 'system',
          action: 'invite_email',
          target_org_id: f.org.id,
          channel: 'app',
          detail: { email: `x${i}@example.se`, sent: true, resend: false },
        })
      }
    })
    expect(await op.query(api.admin.auditLog, { limit: 5 })).toMatchObject({
      rows: [{ action: 'create_org' }],
      next: null,
    })
  })

  it('sends and records nothing on a public demo deployment', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const seat = await plantSeat(t, { org_id: f.org.id, email: 'anna@example.se' })
    const send = () =>
      t.action(internal.invites.sendFromApp, { invites: [{ profile_id: seat.id }] })
    vi.stubEnv('APP_MODE', 'demo')
    await send()
    expect(fetch).not.toHaveBeenCalled()
    expect(await inviteRows(t)).toEqual([])
    vi.stubEnv('APP_MODE', '')
    await send()
    expect(letters().map((l) => l.to[0])).toEqual(['anna@example.se'])
    expect(await inviteRows(t)).toHaveLength(1)
  })

  it('records an unsent letter when mail is not configured', async () => {
    vi.stubEnv('LETTERMINT_API_KEY', '')
    const t = newAuthT()
    const f = await withOrg(t)
    await as(t, f.admin).mutation(api.profiles.create, person(f.org.id, 'anna@example.se'))
    await flush(t)
    expect(fetch).not.toHaveBeenCalled()
    expect((await inviteRows(t)).map((r) => [r.detail.sent, r.detail.settled])).toEqual([
      [false, true],
    ])
  })
})

describe('whoever caused an app invitation sees whether it went out', () => {
  const byId = <R extends { profile_id: string }>(rows: R[]) =>
    [...rows].sort((a, b) => a.profile_id.localeCompare(b.profile_id))

  it('checks resend authority before refusing a stale address and reserving any mail', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const org_id = f.org.id
    const added = person(org_id, 'corrected@example.se')
    vi.stubEnv('LETTERMINT_API_KEY', '')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await flush(t)
    vi.stubEnv('LETTERMINT_API_KEY', 'test-only-provider-token')
    const stale = { org_id, profile_id: added.id, expected_email: 'old@example.se' }
    await expectRefusal(as(t, f.user).mutation(api.invites.sendAgain, stale), 'forbidden')
    await expectRefusal(
      as(t, f.admin).mutation(api.invites.sendAgain, stale),
      'rule',
      /address changed/i,
    )
    await flush(t)
    expect(await inviteRows(t)).toHaveLength(1)
    expect(letters()).toEqual([])
    await as(t, f.admin).mutation(api.invites.sendAgain, { ...stale, expected_email: added.email })
    await flush(t)
    expect(letters().map((letter) => letter.to)).toEqual([[added.email]])
  })

  it('shows an org admin every pending seat and a project lead only the guests they invited', async () => {
    const t = newAuthT()
    // f.user leads f.meta and is not an org admin
    const f = await withOrg(t)
    const deliveries = (who: typeof f.admin) =>
      as(t, who).query(api.invites.deliveries, { org_id: f.org.id })
    // a final refusal, such as a suppressed recipient
    fetch.mockResolvedValue({
      ok: false,
      status: 422,
      headers: { get: () => null },
      json: async () => ({}),
    })
    const added = person(f.org.id, 'refused@example.se')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await flush(t)
    fetch.mockResolvedValue({ ok: true, json: async () => ({ message_id: 'm' }) })
    const { id: guest, emailed } = await as(t, f.user).mutation(api.projects.inviteGuest, {
      org_id: f.org.id,
      project_id: f.meta.id,
      email: 'guest.new@example.se',
      level: 'viewer',
    })
    await flush(t)
    expect(emailed).toBe(true)

    expect(byId(await deliveries(f.admin))).toEqual(
      byId([
        {
          profile_id: added.id,
          email: 'refused@example.se',
          state: 'unsent',
          since: expect.any(String),
          free_at: null,
        },
        {
          profile_id: guest,
          email: 'guest.new@example.se',
          state: 'sent',
          since: expect.any(String),
        },
      ]),
    )
    expect(await deliveries(f.user)).toEqual([
      {
        profile_id: guest,
        email: 'guest.new@example.se',
        state: 'sent',
        since: expect.any(String),
      },
    ])
    expect(await deliveries(f.viewer)).toEqual([])

    // the lead may not email a delivered invitation again, and once they no
    // longer lead its project, they may not send it at all
    const again = () =>
      as(t, f.user).mutation(api.invites.sendAgain, { org_id: f.org.id, profile_id: guest })
    await refused(again(), 'rule', INVITE_NOT_HELD)
    await t.run(async (ctx) => {
      const meta = await ctx.db
        .query('projects')
        .withIndex('by_uuid', (q) => q.eq('id', f.meta.id))
        .unique()
      if (meta) await ctx.db.patch(meta._id, { lead_id: f.admin.id })
    })
    await expectRefusal(again(), 'forbidden')
    // the admin sends the refused one again, which a live demo refuses
    await t.run((ctx) =>
      ctx.db.insert('demo_sessions', {
        id: uuid(),
        auth_user_id: f.admin.auth_user_id ?? '',
        org_id: f.org.id,
        created_at: Date.now(),
        expires_at: Date.now() + 86_400_000,
        status: 'ready',
        seed_version: 1,
        anchor: '2026-09-14',
      }),
    )
    vi.stubEnv('APP_MODE', 'demo')
    await expectRefusal(
      as(t, f.admin).mutation(api.invites.sendAgain, { org_id: f.org.id, profile_id: added.id }),
      'forbidden',
      /requires a regular workspace/,
    )
    vi.stubEnv('APP_MODE', '')
    const before = (await inviteRows(t)).length
    await as(t, f.admin).mutation(api.invites.sendAgain, { org_id: f.org.id, profile_id: added.id })
    await flush(t)
    expect(letters().at(-1)?.to).toEqual(['refused@example.se'])
    expect(await inviteRows(t)).toHaveLength(before + 1)
  })

  it('reports on the seats a page names alone, under the same rules', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const ask = (who: typeof f.admin, profile_ids: string[]) =>
      as(t, who).query(api.invites.deliveries, { org_id: f.org.id, profile_ids })
    const added = person(f.org.id, 'one@example.se')
    const other = person(f.org.id, 'two@example.se')
    await as(t, f.admin).mutation(api.profiles.create, added)
    await as(t, f.admin).mutation(api.profiles.create, other)
    const { id: guest } = await as(t, f.user).mutation(api.projects.inviteGuest, {
      org_id: f.org.id,
      project_id: f.meta.id,
      email: 'guest.new@example.se',
      level: 'viewer',
    })
    // a pending seat of another organization, with a send of its own
    const foreign = person(f.otherOrg.id, 'far@example.se')
    await as(t, f.otherAdmin).mutation(api.profiles.create, foreign)
    await flush(t)
    const seats = (rows: { profile_id: string }[]) => rows.map((r) => r.profile_id).sort()

    expect(seats(await ask(f.admin, [added.id]))).toEqual([added.id])
    expect(seats(await ask(f.admin, [added.id, guest, added.id]))).toEqual([added.id, guest].sort())
    // a lead sees only the sends their own change caused
    expect(seats(await ask(f.user, [added.id, guest]))).toEqual([guest])
    expect(await ask(f.viewer, [guest])).toEqual([])
    // another organization's seat, a claimed seat and an unknown id are
    // left out, and an empty list walks nothing
    expect(await ask(f.admin, [foreign.id, f.user.id, uuid()])).toEqual([])
    expect(await ask(f.admin, [])).toEqual([])
    await expectRefusal(
      ask(
        f.admin,
        Array.from({ length: 101 }, () => added.id),
      ),
      'bad_request',
    )
    // without ids, every pending seat, as apps from before the argument read
    expect(seats(await as(t, f.admin).query(api.invites.deliveries, { org_id: f.org.id }))).toEqual(
      [added.id, other.id, guest].sort(),
    )
  })

  it('tells a send in flight, a held-back one and an uncertain one apart, for the current address only', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const seats = await Promise.all(
      ['sending', 'held', 'uncertain', 'readdressed', 'stuck'].map(async (name) => {
        const seat = person(f.org.id, `${name}@example.se`)
        await as(t, f.admin).mutation(api.profiles.create, seat)
        return seat
      }),
    )
    // the scheduled sends never run here, so only the planted rows count
    const plant = (seat: { id: string }, detail: Record<string, unknown>, ts = isoNow()) =>
      t.run((ctx) =>
        ctx.db.insert('platform_audit_log', {
          ts,
          actor_email: 'system',
          action: 'invite_email',
          channel: 'app',
          target_org_id: f.org.id,
          target_profile_id: seat.id,
          detail: { resend: false, by: f.admin.id, ...detail },
        }),
      )
    const [sending, held, uncertain, readdressed, stuck] = seats
    await plant(sending, { email: sending.email, sent: false })
    await plant(held, { email: held.email, sent: false, limited: true })
    await plant(uncertain, { email: uncertain.email, sent: false, settled: true, uncertain: true })
    await plant(readdressed, { email: 'old@example.se', sent: false, settled: true })
    // reserved ten minutes ago and never settled: its action died
    await plant(
      stuck,
      { email: stuck.email, sent: false },
      new Date(Date.now() - 10 * 60_000).toISOString(),
    )
    // an operator's later entries for the same seat do not hide its send
    for (let i = 0; i < 25; i++)
      await t.run((ctx) =>
        ctx.db.insert('platform_audit_log', {
          ts: `2099-01-01T00:00:${String(i).padStart(2, '0')}.000Z`,
          actor_email: 'operator@example.se',
          action: 'set_member_role',
          target_org_id: f.org.id,
          target_profile_id: held.id,
          detail: {},
        }),
      )
    expect(byId(await as(t, f.admin).query(api.invites.deliveries, { org_id: f.org.id }))).toEqual(
      byId([
        {
          profile_id: sending.id,
          email: sending.email,
          state: 'sending',
          since: expect.any(String),
        },
        // the planted rows leave the hour free, so it may go again now
        {
          profile_id: held.id,
          email: held.email,
          state: 'held',
          since: expect.any(String),
          free_at: null,
        },
        {
          profile_id: uncertain.id,
          email: uncertain.email,
          state: 'uncertain',
          since: expect.any(String),
        },
        { profile_id: stuck.id, email: stuck.email, state: 'uncertain', since: expect.any(String) },
      ]),
    )
  })

  it(`says when the hourly cap frees a held send, refuses to send it again before, and sends it after`, async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const first = Date.now()
    // the hour's 50 counted sends, a minute apart from `first`
    await t.run(async (ctx) => {
      for (let i = 0; i < LIMITS.invitesPerHour.max; i++) {
        await ctx.db.insert('platform_audit_log', {
          ts: new Date(first + i * 60_000 - 3_000_000).toISOString(),
          actor_email: 'system',
          action: 'invite_email',
          channel: 'app',
          target_org_id: f.org.id,
          detail: { email: `earlier${i}@example.se`, sent: true, resend: false, settled: true },
        })
      }
    })
    const seat = person(f.org.id, 'later@example.se')
    await as(t, f.admin).mutation(api.profiles.create, seat)
    await flush(t)
    const freeAt = new Date(first - 3_000_000 + 3_600_000).toISOString()
    const row = async () =>
      (await as(t, f.admin).query(api.invites.deliveries, { org_id: f.org.id })).find(
        (r) => r.profile_id === seat.id,
      )
    expect(await row()).toMatchObject({ state: 'held', free_at: freeAt })
    const again = () =>
      as(t, f.admin).mutation(api.invites.sendAgain, { org_id: f.org.id, profile_id: seat.id })
    await refused(again(), 'rule', LIMITS.invitesPerHour.refusal)
    // someone who did not cause the send may not send it
    await expectRefusal(
      as(t, f.user).mutation(api.invites.sendAgain, { org_id: f.org.id, profile_id: seat.id }),
      'forbidden',
    )
    expect(letters()).toEqual([])
    // once the oldest send leaves the hour, it goes, and counts as a resend;
    // the seat shows it in flight at once, and a second click waits for it
    vi.setSystemTime(Date.parse(freeAt) + 1)
    await again()
    expect(await row()).toMatchObject({ state: 'sending' })
    await refused(again(), 'rule', INVITE_SENDING)
    await flush(t)
    expect(letters().map((l) => l.to[0])).toEqual(['later@example.se'])
    expect(await row()).toMatchObject({ state: 'sent' })
    expect((await inviteRows(t)).at(-1)?.detail).toMatchObject({ resend: true, by: f.admin.id })
  })
})
