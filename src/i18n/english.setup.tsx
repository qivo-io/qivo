import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { createAppI18n } from './index'

export const english = await createAppI18n(['en'])

export function renderInEnglish(root: Root, children: ReactNode) {
  return act(async () => root.render(<I18nextProvider i18n={english}>{children}</I18nextProvider>))
}
