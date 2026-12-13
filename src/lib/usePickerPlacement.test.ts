import { expect, it } from 'vitest'
import { pickerPlacement } from './usePickerPlacement'

it('keeps the last choice visible when the keyboard covers the button', () => {
  const button = { top: 620, bottom: 664 }
  const placement = pickerPlacement(button, { top: 0, bottom: 480 }, 12)
  expect(placement.side).toBe('top')
  expect(button.top - placement.sideOffset).toBe(468)
})

it('keeps the search visible when the button scrolls past the top of the visible area', () => {
  const button = { top: 30, bottom: 74 }
  const placement = pickerPlacement(button, { top: 100, bottom: 460 }, 16)
  expect(placement.side).toBe('bottom')
  expect(button.bottom + placement.sideOffset).toBe(116)
})
