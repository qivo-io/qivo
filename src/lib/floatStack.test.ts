// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { floatSlot } from './floatStack'

afterEach(() => {
  document.querySelector('[data-float-stack]')?.remove()
})

describe('the floating notices', () => {
  it('keep their scrolling from a dialog’s scroll lock at the document', () => {
    const notice = document.createElement('div')
    floatSlot('snapshot').append(notice)
    const lock = vi.fn((event: Event) => event.preventDefault())
    document.addEventListener('wheel', lock)
    document.addEventListener('touchmove', lock)
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 })
    notice.dispatchEvent(wheel)
    notice.dispatchEvent(new Event('touchmove', { bubbles: true, cancelable: true }))
    document.removeEventListener('wheel', lock)
    document.removeEventListener('touchmove', lock)
    expect(lock).not.toHaveBeenCalled()
    expect(wheel.defaultPrevented).toBe(false)
  })
})
