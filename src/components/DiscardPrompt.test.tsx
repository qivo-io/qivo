// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeOrAsk } from '@/lib/discardQuestion'
import { createUnsentScope, type UnsentScope } from '../lib/leaveGuard'
import { DiscardPrompt } from './DiscardPrompt'
import { TooltipProvider } from './ui/tooltip'

/* The question before a window closes with unsent text: none while the
   window holds nothing, Keep editing keeps it open, Discard closes, and
   Save, offered when every text has a save of its own, closes once saved. */

let container: HTMLDivElement
let root: Root
let scope: UnsentScope

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  scope = createUnsentScope()
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DiscardPrompt />
      </TooltipProvider>,
    ),
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const prompt = () => document.querySelector('[data-discard-prompt]')
/** Asks to close, and lets the two ticks pass that a blur's save gets. */
async function close(go: () => void, scopes = [scope]) {
  let now = false
  await act(async () => {
    now = closeOrAsk(scopes, go)
    vi.runAllTimers()
  })
  return now
}
const press = (selector: string) =>
  act(async () => document.querySelector<HTMLElement>(selector)?.click())
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)
/** The question's buttons, in their order. */
const buttons = () =>
  [...(prompt()?.querySelectorAll('button') ?? [])].map((found) => found.textContent)

describe('closing a window with unsent text', () => {
  it('closes at once while the window holds nothing', async () => {
    const go = vi.fn()
    expect(await close(go)).toBe(true)
    expect(go).toHaveBeenCalledTimes(1)
    expect(prompt()).toBeNull()
  })

  it('asks what to do, keeps the text on Keep editing and closes on Discard', async () => {
    scope.hold('comment')
    scope.hold('title')
    const go = vi.fn()
    expect(await close(go)).toBe(false)
    expect(prompt()?.textContent).toContain('Discard your unsent comment and title?')
    await press('[data-discard-keep]')
    expect(prompt()).toBeNull()
    expect(go).not.toHaveBeenCalled()
    expect(scope.held()).toEqual(['comment', 'title'])

    await close(go)
    await press('[data-discard-confirm]')
    expect(go).toHaveBeenCalledTimes(1)
    expect(prompt()).toBeNull()
    // the window closing next finds nothing left to ask about
    expect(scope.held()).toEqual([])
  })

  it('returns focus to the text field after a close button took it', async () => {
    const field = document.createElement('textarea')
    const button = document.createElement('button')
    document.body.append(field, button)
    field.focus()
    // a press on the close button moves focus to it first
    button.focus()
    scope.hold('comment')
    await close(vi.fn())
    await press('[data-discard-keep]')
    await act(async () => vi.runAllTimers())
    expect(document.activeElement).toBe(field)
  })

  it('offers Save only when every text it names has a save of its own', async () => {
    scope.hold('comment', undefined, { run: () => true, verb: 'save' })
    const title = scope.hold('title')
    await close(vi.fn())
    expect(prompt()?.querySelector('h2')?.textContent).toBe(
      'Discard your unsent comment and title?',
    )
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'They were not sent, and Qivo keeps no copy.',
    )
    expect(buttons()).toEqual(['Keep editing', 'Discard'])
    await press('[data-discard-keep]')
    title()
    await close(vi.fn())
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Save your comment?')
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'It is not saved yet. If you discard it, Qivo keeps no copy.',
    )
    expect(buttons()).toEqual(['Keep editing', 'Discard', 'Save'])
  })

  it('counts each comment once when closing the pane, the window and its editor', async () => {
    const popout = createUnsentScope()
    const editor = createUnsentScope(popout)
    scope.hold('comment', undefined, { run: () => true, verb: 'save' })
    editor.hold('comment', undefined, { run: () => true, verb: 'save' })
    await close(vi.fn(), [scope, popout, editor])
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Save your 2 comments?')
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'They are not saved yet. If you discard them, Qivo keeps no copy.',
    )
    await press('[data-discard-keep]')
  })

  it('warns about both comments when one cannot be saved', async () => {
    scope.hold('comment', undefined, { run: () => true, verb: 'save' })
    scope.hold('comment')
    await close(vi.fn())
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Discard your 2 unsent comments?')
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'They were not sent, and Qivo keeps no copy.',
    )
    expect(buttons()).toEqual(['Keep editing', 'Discard'])
    await press('[data-discard-keep]')
  })

  /** A Roadmap planning session's save, which brings words of its own. */
  const confirmDates = {
    run: () => new Promise<boolean>(() => {}),
    verb: 'confirm' as const,
    question: {
      title: 'Confirm your planned dates for QV-12?',
      body: 'Planning ends when you leave this Roadmap. Discard restores the original dates.',
      keep: 'Keep planning',
      among: (verb: string | null) =>
        verb
          ? `${verb} also confirms your planned dates for QV-12. Discard restores the original dates.`
          : 'Discard also restores the original dates of QV-12.',
    },
  }

  it("asks in a save's own words while its lease is all the question is about", async () => {
    scope.hold('planned dates for QV-12', undefined, confirmDates)
    await close(vi.fn())
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Confirm your planned dates for QV-12?')
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'Planning ends when you leave this Roadmap. Discard restores the original dates.',
    )
    expect(buttons()).toEqual(['Keep planning', 'Discard', 'Confirm'])
    await press('[data-discard-save]')
    expect(buttons()).toEqual(['Keep planning', 'Discard', 'Confirming…'])
    // the question ends, and the confirm goes on without a close
    await press('[data-discard-keep]')
  })

  it('names the other text, and says what its Save or Discard does to a lease with words of its own', async () => {
    scope.hold('planned dates for QV-12', undefined, confirmDates)
    const note = scope.hold('note', undefined, { run: () => true, verb: 'send' })
    await close(vi.fn())
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Send your note?')
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'It is not sent yet. If you discard it, Qivo keeps no copy. Send also confirms your planned dates for QV-12. Discard restores the original dates.',
    )
    expect(buttons()).toEqual(['Keep editing', 'Discard', 'Send'])
    await press('[data-discard-keep]')

    // a text without a save of its own leaves the question no Save
    note()
    scope.hold('title')
    await close(vi.fn())
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Discard your unsent title?')
    expect(prompt()?.querySelector('p')?.textContent).toBe(
      'It was not sent, and Qivo keeps no copy. Discard also restores the original dates of QV-12.',
    )
    expect(buttons()).toEqual(['Keep editing', 'Discard'])
  })

  it('holds the window while a save from the question is awaited', async () => {
    let answer: (saved: boolean) => void = () => {}
    const save = {
      run: () => new Promise<boolean>((resolve) => (answer = resolve)),
      verb: 'save' as const,
    }
    const go = vi.fn()
    const back = vi.fn()
    const release = scope.hold('comment', undefined, save)
    await close(go)
    await press('[data-discard-save]')
    // the holder's lease ends as its save goes out
    release()
    expect(scope.held()).toEqual(['comment'])
    expect(await close(back)).toBe(false)
    expect(buttons()).toEqual(['Keep editing', 'Discard', 'Saving…'])
    await act(async () => {
      answer(true)
      await vi.runAllTimersAsync()
    })
    expect(go).toHaveBeenCalledTimes(1)
    expect(back).not.toHaveBeenCalled()
    expect(scope.held()).toEqual([])
  })

  it('does not close for a save that answers after Keep editing', async () => {
    const answers: ((saved: boolean) => void)[] = []
    const save = {
      run: () => new Promise<boolean>((resolve) => answers.push(resolve)),
      verb: 'save' as const,
    }
    const go = vi.fn()
    let release = scope.hold('comment', undefined, save)
    await close(go)
    await press('[data-discard-save]')
    // the question waits for the answer, with Discard off
    expect(buttons()).toEqual(['Keep editing', 'Discard', 'Saving…'])
    expect(button('[data-discard-confirm]')?.disabled).toBe(true)
    await act(async () => {
      release()
      answers[0](true)
      await vi.runAllTimersAsync()
    })
    expect(go).toHaveBeenCalledTimes(1)
    expect(prompt()).toBeNull()

    release = scope.hold('comment', undefined, save)
    await close(go)
    await press('[data-discard-save]')
    await press('[data-discard-keep]')
    expect(prompt()).toBeNull()
    await act(async () => {
      release()
      answers[1](true)
      await vi.runAllTimersAsync()
    })
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('closes without asking when the text was saved by the blur the close caused', async () => {
    const saved = scope.hold('remaining hours')
    const go = vi.fn()
    let now = true
    await act(async () => {
      now = closeOrAsk([scope], go)
      saved()
      vi.runAllTimers()
    })
    expect(now).toBe(false)
    expect(go).toHaveBeenCalledTimes(1)
    expect(prompt()).toBeNull()
  })
})
