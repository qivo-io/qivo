import type { Editor } from '@tiptap/core'

const listeners = new WeakMap<Editor, Set<() => void>>()

export function onEditorLanguage(editor: Editor, refresh: () => void) {
  let callbacks = listeners.get(editor)
  if (!callbacks) {
    callbacks = new Set()
    listeners.set(editor, callbacks)
  }
  callbacks.add(refresh)
  return () => callbacks.delete(refresh)
}

export function refreshEditorLanguage(editor: Editor) {
  for (const refresh of listeners.get(editor) ?? []) refresh()
}
