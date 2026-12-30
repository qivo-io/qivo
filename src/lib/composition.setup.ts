import { act } from 'react'
import { expect } from 'vitest'

export async function pressEnter(field: HTMLElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
    ...init,
  })
  await act(async () => field.dispatchEvent(event))
  return event.defaultPrevented
}

export async function confirmCandidate(field: HTMLInputElement | HTMLTextAreaElement) {
  await act(async () => field.focus())
  expect(await pressEnter(field, { isComposing: true })).toBe(false)
  expect(await pressEnter(field, { keyCode: 229 })).toBe(false)
  expect(document.activeElement).toBe(field)
}
