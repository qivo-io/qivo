import type { ReactNode } from 'react'

/** `hide` controls Hide Done in Roadmap. Passing null simulates the
    account's appearance still loading. Use the context the view imported
    after loadBoard's reset so they share a provider. */
export function Appearance({
  context,
  hide = true,
  hideBacklog = true,
  retryPreferences,
  children,
}: {
  context: typeof import('../lib/appearanceContext')
  hide?: boolean | null
  hideBacklog?: boolean
  retryPreferences?: () => void
  children: ReactNode
}) {
  const base = context.useAppearance()
  const preferences =
    hide === null || retryPreferences
      ? null
      : {
          mode: 'dark' as const,
          image_source: 'none' as const,
          roadmap_hide_backlog: hideBacklog,
          roadmap_hide_done: hide,
          collapse_code_blocks: true,
          custom_image: null,
        }
  return (
    <context.AppearanceContext.Provider
      value={{
        ...base,
        preferences,
        preferencesState: retryPreferences ? 'failed' : preferences ? 'ok' : 'loading',
        retryPreferences: retryPreferences ?? base.retryPreferences,
        preferencesCurrent: preferences !== null,
      }}
    >
      {children}
    </context.AppearanceContext.Provider>
  )
}
