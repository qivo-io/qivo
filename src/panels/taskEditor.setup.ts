import type { TiptapEditorHTMLElement } from '@tiptap/core'
import { act } from 'react'
import { vi } from 'vitest'

export async function editorOf(label: string) {
  if (label === 'Task description') {
    const edit = document.querySelector<HTMLButtonElement>('[aria-label="Edit description"]')
    if (edit) await act(async () => edit.click())
  }
  return vi.waitFor(
    () => {
      const selector = `[role="textbox"][aria-label="${label}"]`
      const found = document.querySelector<TiptapEditorHTMLElement>(selector)?.editor
      if (!found) throw new Error(`missing the ${label} editor`)
      return found
    },
    { timeout: 10_000 },
  )
}
