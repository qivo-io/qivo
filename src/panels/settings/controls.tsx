import type React from 'react'
import { SwitchRow } from '@/components/SwitchRow'
import { Button } from '@/components/ui/button'
import { limitSentence, overLimit } from '@/lib/fieldLimits'
import { isSubmitEnter } from '@/lib/isSubmitEnter'
import { cn } from '@/lib/utils'
import type { Limit } from '../../../convex/lib/limits'
import { LimitedInput, LimitedTextarea } from '../../components/LimitedField'
import { Icon } from '../../components/qivo'
import { SettingsField } from '../../components/settingsPage'
import { useText } from '../../i18n/text'
import { workspaceSignupUrl } from '../../lib/demoMode'
import { type DraftSave, type SavedDraft, TRIMMED, useSavedDraft } from '../../lib/savedDraft'
import { P } from '../../store/planner'

/* ---------- shared page atoms ---------- */
export function DemoCapabilityNotice({ children }: { children: React.ReactNode }) {
  const t = useText('settings')
  const [before, after] = t('useFeature', { createWorkspace: '\uFFFC' }).split('\uFFFC')
  return (
    <p className="my-3 max-w-lg text-sm text-muted-foreground">
      {children} {before}
      <a href={workspaceSignupUrl()} className="underline underline-offset-4">
        {t('createWorkspace')}
      </a>
      {after}
    </p>
  )
}

// Keep the parent link above titles so long names cannot push it aside.
export function BackLink({ onClick, to }: { onClick: () => void; to: string }) {
  const t = useText('settings')
  const label = t('backTo', { destination: to })
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="settings-parent-back [margin-left:-10px] [margin-bottom:8px] h-control-sm [color:var(--text-1)]"
    >
      <Icon name="chevronLeft" size={16} />
      {t('back')}
    </Button>
  )
}

/** The longest saved value a conflict line quotes whole. */
const QUOTED_MAX = 80

/** Under a field with a draft: the saved value that changed elsewhere while
    the person typed, who changed it when a refused save said so, and the
    two ways out, Use saved and Keep mine. `text` writes a saved value as
    the field shows it. The line is a polite live region, there while the
    field is, so screen readers hear a conflict as it comes; the field's
    input names it with aria-describedby (SavedDraft.conflictId). Either
    choice puts focus back in that input, so Enter saves after Keep mine.
    `onChoose` runs after either choice, for a field that holds words of
    its own about the conflict, such as a refusal, which the choice ends.
    `compact` is for a field in a roster row: the sentence over the
    buttons, both wrapping in the room the row gives them, and `end` puts
    them under the right edge of a field that sits there. */
export function DraftConflictLine<T>({
  draft,
  text,
  onChoose,
  compact = false,
  end = false,
}: {
  draft: SavedDraft<T>
  text: (value: T) => string
  onChoose?: () => void
  compact?: boolean
  end?: boolean
}) {
  const t = useText('settings')
  const conflict = draft.conflict
  let sentence = ''
  if (conflict) {
    const full = text(conflict.value).trim()
    const value = full.length > QUOTED_MAX ? `${full.slice(0, QUOTED_MAX).trimEnd()}…` : full
    const by = conflict.by
    sentence = !value
      ? by === 'you'
        ? t('youCleared')
        : by
          ? t('personCleared', { name: by.name })
          : t('cleared')
      : by === 'you'
        ? t('youChanged', { value })
        : by
          ? t('personChanged', { name: by.name, value })
          : t('changed', { value })
  }
  // the input this line describes, found before the choice renders it gone
  const choose = (choice: () => void) => () => {
    const input = [...document.querySelectorAll<HTMLElement>('[aria-describedby]')].find((el) =>
      el.getAttribute('aria-describedby')?.split(' ').includes(draft.conflictId),
    )
    choice()
    onChoose?.()
    input?.focus()
  }
  return (
    <div
      id={draft.conflictId}
      aria-live="polite"
      data-draft-conflict={conflict ? '' : undefined}
      className={cn(
        conflict && 'flex gap-x-2 gap-y-1 [color:var(--danger)] [line-height:1.5]',
        conflict &&
          (compact
            ? cn('mt-1 flex-col text-xs', end ? 'items-end text-right' : 'items-start')
            : 'mt-2 flex-wrap items-center [font-size:var(--fs-sm)]'),
      )}
    >
      {conflict && (
        <>
          <span className="min-w-0 break-words">{sentence}</span>
          <span className="flex max-w-full flex-wrap gap-1.5">
            <Button type="button" size="xs" data-draft-use-saved onClick={choose(draft.discard)}>
              {t('useSaved')}
            </Button>
            <Button type="button" size="xs" data-draft-keep-mine onClick={choose(draft.keepMine)}>
              {t('keepMine')}
            </Button>
          </span>
        </>
      )}
    </div>
  )
}

/** A settings text that saves on blur, and a single-line one also on Enter.
    It keeps what the person types as a draft of `record`'s field `limit.label`
    against the value it began from (lib/savedDraft.ts), and `onCommit`
    passes `save` to the store, so the server refuses the save when someone
    else changed the value first. A value changed elsewhere while the person
    types shows under the field, which then saves nothing until they choose
    Use saved or Keep mine. A text over `limit` is not saved: the field
    keeps it, shows it invalid and says why. Leaving the stored text
    unchanged says nothing. A save while editing is paused keeps the text.
    `readOnly` keeps what was typed, with its close warning, and saves
    nothing, for a page whose answer is not current; `disabled` shows the
    saved text and holds nothing. */
export function TextField({
  label,
  record,
  value,
  onCommit,
  width,
  probe,
  multiline = false,
  limit,
  disabled = false,
  readOnly = false,
}: {
  label: string
  /** The record the text belongs to, such as the organization's id. */
  record: string
  value: string
  onCommit: (v: string, save: DraftSave<string>) => void
  width?: number
  probe?: string
  multiline?: boolean
  limit: Limit
  disabled?: boolean
  readOnly?: boolean
}) {
  const draft = useSavedDraft(`${record}:${limit.label}`, value, TRIMMED, 'text', disabled)
  const commit = () => {
    const t = draft.text.trim()
    if (readOnly) return
    if (disabled || draft.isSaved(t)) draft.showSaved()
    // a conflict waits for Use saved or Keep mine
    else if (draft.conflict) return
    else if (overLimit(limit, t)) window.showToast?.(limitSentence(limit), 'error')
    else if (!t && !multiline) draft.showSaved()
    else if (!P.refusePausedEdit()) onCommit(t, draft.save(t))
  }
  const Control = multiline ? LimitedTextarea : LimitedInput
  return (
    <SettingsField label={label} width={width}>
      <Control
        aria-label={label}
        aria-describedby={draft.conflict ? draft.conflictId : undefined}
        limit={limit}
        value={draft.text}
        rows={multiline ? 1 : undefined}
        disabled={disabled}
        readOnly={readOnly || undefined}
        onChange={(e) => draft.edit(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (!multiline && isSubmitEnter(e)) {
            e.preventDefault()
            e.currentTarget.blur()
          }
          if (multiline && e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            draft.discard()
          }
        }}
        {...(probe ? { [probe]: '' } : {})}
        className={
          multiline
            ? 'min-h-control w-full resize-none overflow-y-auto bg-surface-1 px-2.5 py-1 text-base font-sans md:text-base'
            : 'h-control w-full bg-surface-1 px-2.5 text-base font-sans'
        }
      />
      <DraftConflictLine draft={draft} text={(saved) => saved} />
    </SettingsField>
  )
}

export function SettingsSwitch({
  id,
  label,
  hint,
  errorId,
  checked,
  disabled,
  saving,
  onClick,
  title,
}: {
  id: string
  label: string
  hint: React.ReactNode
  errorId?: string
  checked: boolean
  disabled?: boolean
  saving?: boolean
  onClick: () => void
  title?: string
}) {
  const hintId = `${id}-hint`
  return (
    <SwitchRow
      id={id}
      checked={checked}
      disabled={disabled}
      aria-disabled={saving || undefined}
      onClick={saving ? undefined : onClick}
      aria-label={label}
      aria-describedby={errorId ? `${hintId} ${errorId}` : hintId}
      title={title}
      className="-mx-2 -my-1 h-auto! w-[calc(100%+1rem)] max-w-none! gap-6 border-0 px-2 py-1 text-left text-base font-normal whitespace-normal disabled:opacity-100 disabled:hover:bg-transparent aria-disabled:opacity-55 aria-disabled:hover:bg-transparent"
    >
      <span className="min-w-0 wrap-anywhere">
        <span className="block">{label}</span>
        <span id={hintId} className="mt-1.5 block text-sm leading-normal text-text-2">
          {hint}
        </span>
      </span>
    </SwitchRow>
  )
}
