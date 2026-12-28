// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
let P: typeof import('../../store/planner').P
let invites: typeof import('../../lib/inviteDeliveries')
beforeAll(async () => {
  InviteLabel = (await import('./UserControls')).InviteLabel
  P = (await import('../../store/planner')).P
  invites = await import('../../lib/inviteDeliveries')
}, 60_000)

/* A pending row as the Users page shows it. The page reads its pending
   seats once, and InviteLabel takes the seat's row from it (InviteRows). */
function Label({ user }: { user: UserVM }) {
  const rows = invites.useInviteDeliveries(user.org, [user.id])
  return (
    <invites.InviteRows.Provider value={rows}>
      <InviteLabel user={{ id: user.id, orgId: user.org, email: user.email }} />
    </invites.InviteRows.Provider>
  )
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-10-21T10:00:00.000Z') })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
    const again = vi.spyOn(P, 'sendInvitationAgain').mockResolvedValue(true)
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
    await act(async () => control()?.click())
    expect(again).toHaveBeenCalledWith('org-1', 'seat-1', 'anna@example.test')
    // a delivered invitation offers nothing
    act(() => network.push([{ profile_id: user.id, email: 'anna@example.test', state: 'sent' }]))
    expect(control()).toBeNull()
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
