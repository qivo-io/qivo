import { useContext, useId, useState } from 'react'
import { Label } from '../components/ui/label'
import { NativeSelect } from '../components/ui/native-select'
import { isLocale, type Locale, languageNames, releasedLocales } from './locales'
import { useCurrentLocale, useText } from './text'
import { LanguageChoice } from './useLanguageAccount'

const sortedLocales = [...releasedLocales].sort((a, b) =>
  languageNames[a].localeCompare(languageNames[b], 'en'),
)

export function LanguageSelect({ onlyIfUnset = false }: { onlyIfUnset?: boolean }) {
  const t = useText('common')
  const locale = useCurrentLocale()
  const id = useId()
  const choice = useContext(LanguageChoice)
  const [standalone, setStandalone] = useState<Locale>(isLocale(locale) ? locale : 'en')
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id} className="font-normal">
        {t('language.label')}
      </Label>
      <NativeSelect
        data-language-select=""
        id={id}
        className="w-full bg-surface-1"
        value={choice?.locale ?? standalone}
        aria-busy={choice?.busy || undefined}
        aria-disabled={choice?.busy || undefined}
        onChange={(event) => {
          const value = event.currentTarget.value
          if (!isLocale(value) || choice?.busy) return
          if (choice) choice.select({ locale: value, onlyIfUnset })
          else setStandalone(value)
        }}
      >
        {sortedLocales.map((locale) => (
          <option key={locale} value={locale} lang={locale}>
            {languageNames[locale]}
          </option>
        ))}
      </NativeSelect>
    </div>
  )
}
