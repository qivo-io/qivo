// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { CONFIRM_DISARM_MS, CONFIRM_IGNORE_MS } from '@/lib/useConfirmArm'
import { ConfirmAction, LinkReveal } from './ui'

let container: HTMLDivElement
let root: Root
const onConfirm = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  onConfirm.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const render = () =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <ConfirmAction
          confirmKey="sam@pine.test"
          label="Cancel invite"
          confirmLabel="Click again to cancel"
          busyLabel="Cancelling…"
          onConfirm={onConfirm}
        />
      </TooltipProvider>,
    ),
  )
const button = () => container.querySelector('button')!
const armed = () => button().hasAttribute('data-armed')
const click = (detail = 1) =>
  act(async () => {
    button().dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  })
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms))

describe('one-time recovery link', () => {
  const link = 'https://example.invalid/recover/example'
  const show = (url = link) =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <LinkReveal
            recovery={{ name: 'Ada', email: 'ada@example.invalid', link: url }}
            onClose={vi.fn()}
          />
        </TooltipProvider>,
      ),
    )

  it('keeps a refused copy available by hand, then confirms a successful retry for two seconds', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('Denied'))
      .mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await show()
    button().focus()
    await click()
    expect(writeText).toHaveBeenCalledWith(link)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not copy. Select and copy the link.',
    )
    expect(container.textContent).toContain(link)
    const field = container.querySelector<HTMLTextAreaElement>('[aria-label="Recovery link"]')!
    expect(field?.readOnly).toBe(true)
    expect(document.activeElement).toBe(field)
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(link)
    expect(button().textContent).toBe('Copy link')
    await click()
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(button().textContent).toBe('Copied')
    await wait(2000)
    expect(button().textContent).toBe('Copy link')
  })

  it('does not report a late clipboard result beside the next link', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const writeText = vi.fn().mockReturnValueOnce(pending).mockRejectedValue(new Error('Denied'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await show()
    await click()
    expect(writeText).toHaveBeenCalledWith(link)
    await show('https://example.invalid/recover/next')
    await click()
    await act(async () => release())
    expect(button().textContent).toBe('Copy link')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not copy. Select and copy the link.',
    )
  })
})

describe('ConfirmAction', () => {
  it('stays armed through a double click and disarms after 3.5 seconds', async () => {
    await render()
    // a browser's double click, two clicks a moment apart
    await click(1)
    await wait(120)
    await click(2)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(armed()).toBe(true)

    await wait(CONFIRM_DISARM_MS - 121)
    expect(armed()).toBe(true)
    await wait(1)
    expect(armed()).toBe(false)

    // a click after the pause confirms, once
    await click()
    await wait(CONFIRM_IGNORE_MS)
    await click()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(armed()).toBe(false)
  })
})
