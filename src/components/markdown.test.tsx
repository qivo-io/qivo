// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { refParts } from '../lib/taskReference'
import { loadBoard } from '../views/boardFixture.setup'

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('../store/guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }) },
  signOut: vi.fn(),
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('changes only the clicked nested marker and disables the checklist for a reader', async () => {
  const { Markdown } = await import('./markdown')
  const { TooltipProvider } = await import('./ui/tooltip')
  const text = '```\r\n- [ ] sample\r\n```\r\n\r\n- [X] First  \r\n  - [ ] **Next**\r\n- [ ] Last'
  const save = vi.fn()
  const boxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
  const render = (onChecklistChange?: (text: string) => void) =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <Markdown text={text} onChecklistChange={onChecklistChange} />
        </TooltipProvider>,
      ),
    )
  await render(save)
  expect(boxes().map((box) => box.checked)).toEqual([true, false, false])
  await act(async () => boxes()[1].click())
  expect(save).toHaveBeenCalledExactlyOnceWith(text.replace('[ ] **Next**', '[x] **Next**'))
  await render()
  expect(boxes().map((box) => box.disabled)).toEqual([true, true, true])
})

it('uses the account default only for code and lets the reader toggle each block separately', async () => {
  const { Markdown } = await import('./markdown')
  const { AppearanceContext, useAppearance } = await import('../lib/appearanceContext')
  const text = '<details><summary>More</summary>Body</details>\n\n```js\na\n```\n\n```\nb\n```'
  function Reader({ collapse }: { collapse?: boolean }) {
    const base = useAppearance()
    const preferences =
      collapse === undefined
        ? null
        : {
            mode: 'dark' as const,
            image_source: 'daily' as const,
            roadmap_hide_backlog: true,
            roadmap_hide_done: true,
            collapse_code_blocks: collapse,
            custom_image: null,
          }
    return (
      <AppearanceContext.Provider value={{ ...base, preferences }}>
        <Markdown text={text} />
      </AppearanceContext.Provider>
    )
  }
  const open = () => [...container.querySelectorAll('details')].map((block) => block.open)
  await act(async () => root.render(<Reader />))
  expect(open()).toEqual([false, false, false])
  await act(async () => container.querySelectorAll('summary')[1].click())
  expect(open()).toEqual([false, true, false])
  await act(async () => root.render(<Reader collapse={false} />))
  expect(open()).toEqual([false, true, true])
  await act(async () => container.querySelectorAll('summary')[2].click())
  expect(open()).toEqual([false, true, false])
})

it('opens only plain task references in the task’s organization, even outside the loaded project', async () => {
  const orgId = crypto.randomUUID()
  await loadBoard(network, (snapshot) => {
    snapshot.orgs.push({ ...snapshot.orgs[0], id: orgId, slug: 'guest' })
    const id = crypto.randomUUID()
    snapshot.profiles.push({ ...snapshot.profiles[0], id, org_id: orgId, org_role: 'guest' })
    snapshot.myProfileIds.push(id)
  })
  const { Markdown } = await import('./markdown')
  const open = vi.fn()
  const text = '**(QN-123)** [QN-2](https://example.com) `QN-3` QN-0 QN-4b aQN-5 QN-3000000000'
  const links = () => [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
  await act(async () => root.render(<Markdown text={text} orgId={orgId} onOpenTask={open} />))
  expect(links()).toEqual(['/app/guest/tasks/qn-123', 'https://example.com'])
  const { clipboardHTML } = await import('./descPaste')
  const copy = document.createElement('div')
  copy.innerHTML = clipboardHTML(container.innerHTML)
  expect(copy.querySelector('strong')?.textContent).toBe('(QN-123)')
  expect([...copy.querySelectorAll('a')].map((a) => a.href)).toEqual(['https://example.com/'])
  await act(async () => container.querySelector('a')?.click())
  expect(refParts(open.mock.calls[0][0])).toEqual({ org: orgId, num: 123 })
  await act(async () => root.render(<Markdown text={text} orgId="missing" />))
  expect(links()).toEqual(['https://example.com'])
})
