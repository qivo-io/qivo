import { type FocusEvent, useLayoutEffect, useRef } from 'react'
import { restoreFocus } from '@/lib/focusVisibility'

export function useAccessFocus(disabled: boolean) {
  const focused = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const control = focused.current
    if (!disabled || !control) return
    focused.current = null
    const active = document.activeElement
    if (active !== document.body && !control.contains(active)) return
    const row = control.closest('[data-user-row]')
    restoreFocus(
      row?.querySelector<HTMLInputElement>(
        'input[data-user-name]:enabled, input[data-plannable-for]:enabled',
      ) ?? row?.closest('.settings-shell')?.querySelector<HTMLElement>('[data-settings-back]'),
    )
  }, [disabled])
  return {
    onFocusCapture(event: FocusEvent<HTMLElement>) {
      focused.current = event.target.closest('select') ?? event.currentTarget
    },
    onBlurCapture() {
      if (!focused.current?.matches(':disabled')) focused.current = null
    },
  }
}
