// @vitest-environment jsdom
import { type FunctionReturnType, getFunctionName } from 'convex/server'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppLanguage } from '@/i18n/AppLanguage'
import { LanguageAccount } from '@/i18n/LanguageAccount'
import { LanguageSelect } from '@/i18n/LanguageSelect'
import { useLanguageAccount } from '@/i18n/useLanguageAccount'
import { syncStatus } from '@/lib/syncStatus'
import { api } from '../../../convex/_generated/api'
import type { OrphanLoginRow, SeatRow } from '../api'
import { sendMutation } from '../convex'

/* The Users page lists every login: the seats in organizations and the
   logins that hold no seat in any organization. Convex answers one page of
   each list. */

const seat = (over: Partial<SeatRow>): SeatRow => ({
  profile_id: 'p',
  name: 'Seat',
  email: 'seat@pine.test',
  org_id: 'o-pine',
  org_name: 'Pine',
  org_role: 'user',
  active: true,
  has_login: true,
  locale: 'nb',
  last_sign_in_at: null,
  banned_until: null,
  created_at: '2026-01-01T00:00:00.000Z',
  own_login: false,
  ...over,
})

const SEATS = [
  // marked as the operator's own row, on a seat
  seat({ profile_id: 'p-ada', name: 'Ada', email: 'ada@pine.test', own_login: true }),
  seat({
    profile_id: 'p-bo',
    name: 'Bo',
    email: 'bo@alder.test',
    org_id: 'o-alder',
    org_name: 'Alder',
    org_role: 'admin',
    active: false,
    has_login: false,
    locale: null,
  }),
]

const LOGINS: OrphanLoginRow[] = [
  {
    auth_user_id: 'u-spare',
    name: 'Spare',
    email: 'spare@leftover.test',
    email_verified: true,
    locale: 'zh-Hant',
    last_sign_in_at: '2026-12-01T10:00:00.000Z',
    banned_until: null,
    // marked as the operator's own row, on a login with no seat
    own_login: true,
    sign_in_methods: ['password'],
  },
  {
    auth_user_id: 'u-loose',
    name: 'Loose',
    email: 'loose@leftover.test',
    email_verified: true,
    locale: 'en',
    last_sign_in_at: null,
    banned_until: '9999-12-31T00:00:00.000Z',
    own_login: false,
    sign_in_methods: ['google'],
  },
  // signed up with a password, and has not confirmed the address yet
  {
    auth_user_id: 'u-fresh',
    name: 'Fresh',
    email: 'fresh@leftover.test',
    email_verified: false,
    locale: 'en',
    last_sign_in_at: null,
    banned_until: null,
    own_login: false,
    sign_in_methods: ['password'],
  },
  // signed in with Microsoft, which confirms no address
  {
    auth_user_id: 'u-entra',
    name: 'Entra',
    email: 'entra@leftover.test',
    email_verified: false,
    locale: 'en',
    last_sign_in_at: null,
    banned_until: null,
    own_login: false,
    sign_in_methods: ['microsoft', 'password'],
  },
]

type Answer = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type Preference = FunctionReturnType<typeof api.preferences.language>

/** The actions the page sent, other than its reads, and the answers held
    back for the logins or seats a test names, until it gives them. */
const server = vi.hoisted(() => ({
  sent: [] as Array<[string, unknown]>,
  held: new Map<string, Answer | null>(),
  preference: null as ((value: Preference) => void) | null,
}))
const sent = server.sent
vi.mock('../../lib/convex', () => ({
  convex: {
    onUpdate(
      ref: Parameters<typeof getFunctionName>[0],
      args: unknown,
      receive: (value: Preference) => void,
    ) {
      expect([getFunctionName(ref), args]).toEqual(['preferences:language', {}])
      server.preference = receive
      return () => {
        server.preference = null
      }
    },
  },
}))
vi.mock('../convex', () => ({
  sendMutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref)
    server.sent.push([name, args])
    if (server.held.has(name))
      return new Promise((resolve, reject) => server.held.set(name, { resolve, reject }))
  },
  runAction: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref)
    if (server.held.has(name))
      return new Promise((resolve, reject) => server.held.set(name, { resolve, reject }))
    if (name === 'adminPeople:userPage') return { rows: SEATS, next: null }
    if (name === 'adminPeople:orphanLoginPage') return { rows: LOGINS, next: null }
    server.sent.push([name, args])
    const row = args as { auth_user_id?: string; profile_id?: string }
    const key = row.auth_user_id ?? row.profile_id ?? ''
    if (server.held.has(key))
      return new Promise((resolve, reject) => server.held.set(key, { resolve, reject }))
    if (key === 'u-fresh') throw new Error('this login has no recovery link')
    // whom the server found, which a row the console kept can differ from
    return { link: 'https://reset.example.test/link', name: 'Found Person', email: 'found@x.test' }
  },
}))

/** Holds back the answer to the next request for `key`. */
const hold = (key: string) => server.held.set(key, null)
/** Gives the answer held back for `key`. */
const answer = (key: string, give: (answer: Answer) => void) =>
  act(async () => {
    const held = server.held.get(key)
    if (!held) throw new Error(`no request held for ${key}`)
    server.held.delete(key)
    give(held)
  })
const linkFor = (name: string) => ({
  link: `https://reset.example.test/${name}`,
  name,
  email: `${name.toLowerCase()}@x.test`,
})
const loadRows = () => act(async () => vi.runOnlyPendingTimersAsync())

let root: Root
let host: HTMLDivElement
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const { Users } = await import('./Users')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Users />
      </TooltipProvider>,
    ),
  )
  await loadRows()
})
afterEach(() => {
  sent.length = 0
  server.held.clear()
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const rows = () => [...host.querySelectorAll('tbody tr')]
const names = () => rows().map((row) => row.querySelector('td')?.textContent)
const row = (name: string) => {
  const found = rows().find((r) => r.querySelector('td')?.textContent === name)
  if (found === undefined) throw new Error(`no row for ${name}`)
  return found
}
const buttons = (name: string) =>
  [...row(name).querySelectorAll('button')].map((b) => b.textContent)
const summary = () => host.querySelector('[role="status"]')?.textContent

const click = (name: string, label: string) => {
  const button = [...row(name).querySelectorAll('button')].find((b) =>
    b.textContent?.startsWith(label),
  )
  if (button === undefined) throw new Error(`no ${label} for ${name}`)
  return act(async () => button.click())
}

/** Picks `value` in the select labelled `label`. */
const pick = (label: string, value: string) => {
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
  if (select === null) throw new Error(`no ${label} picker`)
  return act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('the Users page', () => {
  it('shows native language names for logins and a dash for profiles without one', () => {
    const column = [...host.querySelectorAll('th')].findIndex((th) => th.textContent === 'Language')
    const language = (name: string) => row(name).querySelectorAll('td')[column]
    expect(language('Ada')).toMatchObject({ textContent: 'Norsk bokmål', lang: 'nb' })
    expect(language('Spare')).toMatchObject({ textContent: '繁體中文', lang: 'zh-Hant' })
    expect(language('Loose')).toMatchObject({ textContent: 'English', lang: 'en' })
    expect(language('Bo')).toMatchObject({ textContent: '—', lang: '' })
  })

  it('updates the operator’s language only after saving, even across a pending search', async () => {
    const { Users } = await import('./Users')
    const accountId = 'u-spare'
    function Operator() {
      const { languageStartup } = useLanguageAccount(accountId)
      return (
        languageStartup ?? (
          <>
            <LanguageSelect />
            <Users />
          </>
        )
      )
    }
    hold('preferences:setLanguage')
    const client = {
      query: async () => ({ accountId, locale: 'zh-Hant' as const }),
      connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
    }
    syncStatus.setSocket({ connected: true, everConnected: true })
    history.replaceState(null, '', '/admin')
    try {
      await act(async () =>
        root.render(
          <AppLanguage>
            <TooltipProvider>
              <LanguageAccount
                admin
                client={client}
                saveLanguage={(choice) => sendMutation(api.preferences.setLanguage, choice)}
              >
                <Operator />
              </LanguageAccount>
            </TooltipProvider>
          </AppLanguage>,
        ),
      )
      await act(() => vi.dynamicImportSettled())
      await act(() => vi.dynamicImportSettled())
      await loadRows()
      const select = host.querySelector<HTMLSelectElement>('[data-language-select]')!
      const [, role] = host.querySelectorAll('select')
      await act(async () => {
        role.value = 'none'
        role.dispatchEvent(new Event('change', { bubbles: true }))
        select.value = 'es'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(() => vi.dynamicImportSettled())
      expect(sent).toEqual([['preferences:setLanguage', { accountId, locale: 'es' }]])
      expect(row('Spare').querySelector('[lang]')).toMatchObject({
        textContent: '繁體中文',
        lang: 'zh-Hant',
      })
      const input = host.querySelector<HTMLInputElement>('[aria-label="Buscar usuarios"]')!
      hold('adminPeople:orphanLoginPage')
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        set?.call(input, 'leftover')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await loadRows()
      await answer('preferences:setLanguage', (held) => {
        held.resolve(null)
        server.preference?.({ accountId, locale: 'es' })
      })
      await answer('adminPeople:orphanLoginPage', (held) =>
        held.resolve({ rows: LOGINS, next: null }),
      )
      expect(row('Spare').querySelector('[lang]')).toMatchObject({
        textContent: 'Español',
        lang: 'es',
      })
      expect(row('Loose').querySelector('[lang]')).toMatchObject({
        textContent: 'English',
        lang: 'en',
      })
      expect(input.value).toBe('leftover')
      expect(role.value).toBe('none')
    } finally {
      localStorage.clear()
      history.replaceState(null, '', '/')
    }
  })

  it('removes earlier matches and their actions when a new search fails', async () => {
    expect(buttons('Ada')).toContain('Recovery link')
    const input = host.querySelector<HTMLInputElement>('[aria-label="Search users"]')!
    hold('adminPeople:userPage')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      set?.call(input, 'Alder')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await loadRows()
    await answer('adminPeople:userPage', (held) => held.reject(new Error('Search failed')))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Search failed')
    expect(names()).toEqual([])
    expect(summary()).toBeUndefined()
  })

  it('lists the logins with no organization after every organization, with the actions a login has', () => {
    expect(names()).toEqual(['Bo', 'Ada', 'Entra', 'Fresh', 'Loose', 'Spare'])
    expect(summary()).toBe('6 accounts, 4 with no organization')
    expect(row('Loose').textContent).toContain('No organization')
    expect(row('Loose').textContent).toContain('banned')
    expect(row('Fresh').textContent).toContain('unverified address')
    expect(row('Entra').textContent).toContain('unverified address')
    expect(row('Spare').textContent).not.toContain('unverified address')
    expect(buttons('Loose')).toEqual(['Recovery link', 'Unban'])
    expect(buttons('Fresh')).toEqual(['Recovery link', 'Ban'])
    // Better Auth refuses a self-ban, on either kind of row.
    expect(buttons('Spare')).toEqual(['Recovery link'])
    expect(buttons('Ada')).toEqual(['Make org admin', 'Recovery link'])
  })

  it('checks the displayed seat before promotion and keeps focus on refusal', async () => {
    hold('admin:promoteOrgAdmin')
    const promote = row('Ada').querySelector('button')!
    promote.focus()
    await click('Ada', 'Make org admin')
    await act(async () => promote.click())
    expect(sent).toEqual([
      [
        'admin:promoteOrgAdmin',
        {
          profile_id: 'p-ada',
          expected: {
            name: 'Ada',
            email: 'ada@pine.test',
            org_role: 'user',
            active: true,
            sign_in_method: null,
          },
        },
      ],
    ])
    await answer('admin:promoteOrgAdmin', (held) => held.reject(new Error('Seat changed.')))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Seat changed.')
    expect(document.activeElement).toBe(promote)
    expect(promote.textContent).toBe('Make org admin')
  })

  it('returns focus to search when a promotion clears the table for reload', async () => {
    const promote = row('Ada').querySelector('button')!
    await act(async () => promote.focus())
    await click('Ada', 'Make org admin')
    expect(names()).toEqual([])
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Search users"]'))
  })

  it('names the login of a row with no organization, and the seat of a seat row', async () => {
    await click('Loose', 'Recovery link')
    await click('Loose', 'Unban')
    await loadRows()
    await click('Ada', 'Recovery link')
    expect(sent).toEqual([
      ['adminAuth:recoveryLink', { email: 'loose@leftover.test', auth_user_id: 'u-loose' }],
      ['adminAuth:unbanUser', { email: 'loose@leftover.test', auth_user_id: 'u-loose' }],
      ['adminAuth:recoveryLink', { email: 'ada@pine.test', profile_id: 'p-ada' }],
    ])
  })

  it('names whose recovery link is shown as the server found the login, and drops it when the next request is refused', async () => {
    const reveal = () => host.querySelector('[data-link-reveal]')?.textContent
    await click('Loose', 'Recovery link')
    expect(reveal()).toContain('One-time recovery link for Found Person (found@x.test)')
    expect(reveal()).toContain('https://reset.example.test/link')
    await click('Fresh', 'Recovery link')
    expect(reveal()).toBeUndefined()
    expect(host.textContent).toContain('this login has no recovery link')
  })

  it('shows only the newest recovery request, whatever order the answers come in', async () => {
    const reveal = () => host.querySelector('[data-link-reveal]')?.textContent
    // the newer request is refused before the older one answers
    hold('u-loose')
    hold('u-entra')
    await click('Loose', 'Recovery link')
    await click('Entra', 'Recovery link')
    await answer('u-entra', (held) => held.reject(new Error('no link for Entra')))
    await answer('u-loose', (held) => held.resolve(linkFor('Loose')))
    expect(reveal()).toBeUndefined()
    expect(host.textContent).toContain('no link for Entra')
    // the newer request's link stays when the older one answers after it
    hold('u-loose')
    hold('p-ada')
    await click('Loose', 'Recovery link')
    await click('Ada', 'Recovery link')
    await answer('p-ada', (held) => held.resolve(linkFor('Ada')))
    await answer('u-loose', (held) => held.resolve(linkFor('Loose')))
    expect(reveal()).toContain('One-time recovery link for Ada (ada@x.test)')
    expect(host.textContent).not.toContain('no link for Entra')
    // an older request refused late leaves the newer link alone
    hold('u-fresh')
    hold('p-ada')
    await click('Fresh', 'Recovery link')
    await click('Ada', 'Recovery link')
    await answer('p-ada', (held) => held.resolve(linkFor('Ada')))
    await answer('u-fresh', (held) => held.reject(new Error('no link for Fresh')))
    expect(reveal()).toContain('One-time recovery link for Ada (ada@x.test)')
    expect(host.textContent).not.toContain('no link for Fresh')
  })

  it('announces a refused recovery request', async () => {
    await click('Fresh', 'Recovery link')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      'this login has no recovery link',
    )
  })

  it('moves focus into the recovery panel and returns it to the row on Done', async () => {
    const trigger = row('Loose').querySelector('button')!
    await act(async () => trigger.focus())
    await click('Loose', 'Recovery link')
    const [copy, done] = host.querySelectorAll<HTMLButtonElement>('[data-link-reveal] button')
    expect(document.activeElement).toBe(copy)
    await act(async () => done.focus())
    await act(async () => done.click())
    expect(document.activeElement).toBe(trigger)
  })

  it('leaves focus with an operator who moved on while a recovery request was pending', async () => {
    hold('u-loose')
    await act(async () => row('Loose').querySelector('button')!.focus())
    await click('Loose', 'Recovery link')
    const search = host.querySelector<HTMLInputElement>('[aria-label="Search users"]')!
    await act(async () => search.focus())
    await answer('u-loose', (held) => held.resolve(linkFor('Loose')))
    expect(host.querySelector('[data-link-reveal]')?.textContent).toContain('Loose')
    expect(document.activeElement).toBe(search)
  })

  it('drops a refusal when another action starts or the list is refreshed, and keeps a link until it is closed', async () => {
    const refused = 'this login has no recovery link'
    const reveal = () => host.querySelector('[data-link-reveal]')?.textContent
    await click('Fresh', 'Recovery link')
    await click('Entra', 'Ban')
    await loadRows()
    expect(host.textContent).not.toContain(refused)
    await click('Fresh', 'Recovery link')
    expect(host.textContent).toContain(refused)
    const refresh = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Refresh')
    await act(async () => refresh?.click())
    await loadRows()
    expect(host.textContent).not.toContain(refused)
    await click('Loose', 'Recovery link')
    await click('Entra', 'Ban')
    await loadRows()
    expect(reveal()).toContain('One-time recovery link for Found Person (found@x.test)')
  })

  it('filters the logins with no organization by role and access', async () => {
    const role = 'Filter users by role'
    const access = 'Filter users by access'
    const roles = host.querySelectorAll(`select[aria-label="${role}"] option`)
    expect([...roles].map((option) => option.textContent)).toEqual([
      'All roles',
      'Org admin',
      'Standard user',
      'Viewer',
      'Guest',
      'No organization',
    ])
    expect(row('Bo').textContent).toContain('Org admin')
    expect(row('Bo').textContent).toContain('Inactive')
    expect(row('Ada').textContent).not.toContain('Inactive')
    await pick(role, 'none')
    expect(names()).toEqual(['Entra', 'Fresh', 'Loose', 'Spare'])
    expect(summary()).toBe('4 accounts matching your filters')
    await pick(role, 'user')
    expect(names()).toEqual(['Ada'])
    expect(row('Ada').textContent).toContain('Standard user')
    await pick(role, 'all')
    // Microsoft sign-in can reach "Verify your email address" even when
    // password sign-in refuses the same address.
    await pick(access, 'can-sign-in')
    expect(names()).toEqual(['Ada', 'Entra', 'Spare'])
    await pick(access, 'no-login')
    expect(names()).toEqual(['Bo'])
    await pick(access, 'banned')
    expect(names()).toEqual(['Loose'])
  })
})
