// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createAppI18n } from '@/i18n'
import { setAppI18n } from '@/i18n/active'
import type { AuditRow } from '../api'

/* The operator audit log loads its newest entries, says when older ones
   exist and loads them on request. A refresh drops an older page asked for
   before it, so no entries go missing between the pages. */

type Page = { rows: AuditRow[]; next: string | null }
const api = vi.hoisted(() => ({
  auditLog: vi.fn<(cursor?: string | null) => Promise<Page>>(),
  listOrgNames: vi.fn(async () => []),
}))
vi.mock('../api', () => api)

const entry = (n: number): AuditRow => ({
  id: `row-${n}`,
  ts: new Date(Date.UTC(2026, 9, 21, 12, 0, 0) - n * 60_000).toISOString(),
  actor_email: 'operator@example.test',
  action: 'create_org',
  target_org_id: null,
  target_profile_id: null,
  detail: { n },
})

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const shown = () => [...host.querySelectorAll('tbody tr')].length
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))

describe('the audit log', () => {
  it('finds Turkish action labels and still ignores ASCII case in email and details', async () => {
    const url = location.href
    try {
      history.replaceState(null, '', '/admin')
      setAppI18n(await createAppI18n(['tr']))
      api.auditLog.mockResolvedValue({
        rows: [
          { ...entry(1), action: 'cancel_invite', detail: { invite_id: 'abc' } },
          { ...entry(2), action: 'remove_operator', actor_email: 'iris@example.test' },
        ],
        next: null,
      })
      const { Audit } = await import('./Audit')
      await act(async () =>
        root.render(
          <TooltipProvider>
            <Audit />
          </TooltipProvider>,
        ),
      )
      const input = host.querySelector('input')!
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      const actionsFor = async (query: string) => {
        await act(async () => {
          set?.call(input, query)
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        return [...host.querySelectorAll('[data-audit-action]')].map((cell) => cell.textContent)
      }
      expect(await actionsFor('IRIS@EXAMPLE')).toEqual(['Qivo BT yöneticisi kaldırıldı'])
      expect(await actionsFor('INVITE_ID')).toEqual(['Davet iptal edildi'])
      expect(await actionsFor('İptal')).toEqual(['Davet iptal edildi'])
      expect(await actionsFor('KALDIRILDI')).toEqual(['Qivo BT yöneticisi kaldırıldı'])
    } finally {
      setAppI18n(undefined)
      history.replaceState(null, '', url)
    }
  })

  it('names the month in English and includes local hours, minutes and seconds', async () => {
    const ts = new Date(2026, 1, 3, 17, 5, 8).toISOString()
    api.auditLog.mockResolvedValue({ rows: [{ ...entry(1), ts }], next: null })
    const { Audit } = await import('./Audit')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Audit />
        </TooltipProvider>,
      ),
    )
    expect(host.querySelector('tbody td')?.textContent).toBe('Feb 3, 2026, 17:05:08')
  })

  it('says it shows the newest entries, and a refresh drops an older page asked for before it', async () => {
    let older: (page: Page) => void = () => {}
    api.auditLog.mockImplementation(async (cursor) =>
      cursor
        ? new Promise<Page>((resolve) => {
            older = resolve
          })
        : { rows: [entry(1), entry(2)], next: 'cursor-2' },
    )
    const { Audit } = await import('./Audit')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Audit />
        </TooltipProvider>,
      ),
    )
    expect(shown()).toBe(2)
    expect(host.textContent).toContain('Showing the newest 2')
    await act(async () => button('Load older entries')?.click())
    let finishNames!: () => void
    api.listOrgNames.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finishNames = resolve
      })
      return []
    })
    await act(async () => button('Refresh')?.click())
    expect(shown()).toBe(2)
    expect(button('Refreshing…')?.disabled).toBe(true)
    await act(async () => finishNames())
    expect(button('Refresh')?.disabled).toBe(false)
    // the older page answers after the refresh did
    await act(async () => older({ rows: [entry(3), entry(4)], next: null }))
    expect(shown()).toBe(2)
    expect(button('Load older entries')).toBeDefined()
  })

  it("labels every action it lists, a nightly job's and an organization deletion's included", async () => {
    api.auditLog.mockResolvedValue({
      rows: [
        { ...entry(1), action: 'reap_orphans' },
        { ...entry(2), action: 'org.deletion_requested' },
      ],
      next: null,
    })
    const { Audit } = await import('./Audit')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Audit />
        </TooltipProvider>,
      ),
    )
    const cells = [...host.querySelectorAll('tbody tr')].map((row) => row.textContent)
    expect(cells[0]).toContain('Checked for files nothing refers to')
    expect(cells[1]).toContain('Requested organization deletion')
    expect(host.textContent).not.toMatch(/reap_orphans|org\.deletion_requested/)
  })

  it('names the Qivo IT administrator where a billing action stored a word for the role', async () => {
    api.auditLog.mockResolvedValue({
      rows: [
        { ...entry(1), actor_email: 'operator', action: 'billing.grant_complimentary' },
        { ...entry(2), actor_email: 'nora@example.test' },
      ],
      next: null,
    })
    const { Audit } = await import('./Audit')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Audit />
        </TooltipProvider>,
      ),
    )
    const actors = [...host.querySelectorAll('tbody tr')].map(
      (row) => row.querySelectorAll('td')[1]?.textContent,
    )
    expect(actors).toEqual(['Qivo IT administrator', 'nora@example.test'])
  })
})
