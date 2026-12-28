// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Input } from '@/components/ui/input'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { UserVM } from '../../store/planner'

/* A pending seat whose invitation email the hourly cap held back: it says
   so, and its Send invitation waits until the hour frees a send. */

type Row = { profile_id: string; email: string; state: string; free_at?: string | null }
const network = vi.hoisted(() => ({
  onUpdate: vi.fn(),
  mutation: vi.fn(),
  query: vi.fn(),
  push: (_rows: Row[]) => {},
}))
vi.mock('../../lib/convex', async () => ({
  convex: network,
  live: (await import('../../store/guard/liveDouble.setup')).liveOver(network),
}))
// UserControls reaches the store, whose auth client needs a backend URL
vi.mock('../../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: async () => ({ data: null }) },
  signOut: vi.fn(),
}))

// the component's module graph is large; load it once, outside the tests' time limit
let InviteLabel: typeof import('./UserControls').InviteLabel
let invites: typeof import('../../lib/inviteDeliveries')
beforeAll(async () => {
  InviteLabel = (await import('./UserControls')).InviteLabel
  invites = await import('../../lib/inviteDeliveries')
}, 60_000)

/* A pending row as the Users page shows it. The page reads its pending
   seats once, and InviteLabel takes the seat's row from it (InviteRows). */
function Label({ user, guest = false }: { user: UserVM; guest?: boolean }) {
  const rows = invites.useInviteDeliveries(user.org, [user.id])
  return (
    <invites.InviteRows.Provider value={rows}>
      <div data-user-row={user.id}>
        {!guest && <Input data-user-email={user.id} type="email" defaultValue={user.email} />}
        <InviteLabel user={{ id: user.id, orgId: user.org, email: user.email }} />
        <Input data-plannable-for={user.id} type="number" defaultValue="30" />
      </div>
    </invites.InviteRows.Provider>
  )
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-10-21T10:00:00.000Z') })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  network.onUpdate.mockImplementation((_ref, _args, next) => {
    network.push = next
    return () => {}
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const user = { id: 'seat-1', org: 'org-1', pending: true, email: 'anna@example.test' } as UserVM
const control = () => host.querySelector<HTMLButtonElement>('[data-invite-again]')

describe('a held invitation', () => {
  it('offers Send invitation once the hour frees a send, and only then sends', async () => {
    let finish!: () => void
    network.mutation.mockReturnValueOnce(
      new Promise<null>((resolve) => {
        finish = () => resolve(null)
      }),
    )
    act(() =>
      root.render(
        <TooltipProvider>
          <Label user={user} />
        </TooltipProvider>,
      ),
    )
    expect(control()).toBeNull()
    act(() =>
      network.push([
        {
          profile_id: user.id,
          email: 'anna@example.test',
          state: 'held',
          free_at: '2026-10-21T10:20:00.000Z',
        },
      ]),
    )
    expect(host.querySelector('[data-invite-state]')?.textContent).toBe('invitation not sent')
    expect(control()?.disabled).toBe(true)
    expect(control()?.textContent).toMatch(/^Send after \d\d:\d\d$/)
    act(() => vi.advanceTimersByTime(20 * 60_000 + 1000))
    expect(control()?.disabled).toBe(false)
    expect(control()?.textContent).toBe('Send invitation')
    await act(async () => control()?.focus())
    await act(async () => control()?.click())
    expect(network.mutation.mock.calls.at(-1)?.[1]).toEqual({
      org_id: 'org-1',
      profile_id: 'seat-1',
      expected_email: 'anna@example.test',
    })
    expect(control()?.disabled).toBe(true)
    expect(document.activeElement).toBe(host.querySelector('[data-user-email]'))
    const hours = host.querySelector<HTMLInputElement>('[data-plannable-for]')
    await act(async () => hours?.focus())
    await act(async () => finish())
    // a delivered invitation offers nothing
    act(() => network.push([{ profile_id: user.id, email: 'anna@example.test', state: 'sent' }]))
    expect(control()).toBeNull()
    expect(document.activeElement).toBe(hours)
  })

  it.each([false, true])(
    'resends on a pointer click without starting an edit (guest: %s)',
    async (guest) => {
      act(() =>
        root.render(
          <TooltipProvider>
            <Label user={user} guest={guest} />
          </TooltipProvider>,
        ),
      )
      act(() =>
        network.push([{ profile_id: user.id, email: 'anna@example.test', state: 'unsent' }]),
      )
      const send = control()
      if (!send) throw new Error('Missing Send invitation')
      network.mutation.mockResolvedValueOnce(null)
      const calls = network.mutation.mock.calls.length
      await act(async () => send.focus())
      await act(async () =>
        send.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })),
      )
      expect(network.mutation).toHaveBeenCalledTimes(calls + 1)
      expect(document.activeElement).not.toBeInstanceOf(HTMLInputElement)
    },
  )

  it('moves focus to guest hours when a corrected address removes the focused resend', async () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <Label user={user} guest />
        </TooltipProvider>,
      ),
    )
    const failed = { profile_id: user.id, email: 'anna@example.test', state: 'unsent' }
    act(() => network.push([failed]))
    await act(async () => control()?.focus())
    act(() => network.push([{ ...failed, email: 'corrected@example.test' }]))
    expect(control()).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('[data-plannable-for]'))
  })

  it('offers it at once when the answer arrives after the time it names', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <Label user={user} />
        </TooltipProvider>,
      ),
    )
    act(() => vi.advanceTimersByTime(2000))
    act(() =>
      network.push([
        {
          profile_id: user.id,
          email: 'anna@example.test',
          state: 'held',
          free_at: '2026-10-21T10:00:01.000Z',
        },
      ]),
    )
    expect(control()?.disabled).toBe(false)
    expect(control()?.textContent).toBe('Send invitation')
  })

  it('waits for the hour on a failed send too, which counts against the same cap', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <Label user={user} />
        </TooltipProvider>,
      ),
    )
    act(() =>
      network.push([
        {
          profile_id: user.id,
          email: 'anna@example.test',
          state: 'unsent',
          free_at: '2026-10-21T10:30:00.000Z',
        },
      ]),
    )
    expect(control()?.disabled).toBe(true)
    expect(control()?.textContent).toMatch(/^Send after \d\d:\d\d$/)
  })
})
