import type { KeyboardEvent } from 'react'

export function isSubmitEnter(event: KeyboardEvent) {
  return event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229
}
