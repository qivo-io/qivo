/* Small shared pieces for the operator views — table, badges, headings. */
import { Check, Copy, RefreshCw } from 'lucide-react'
import { type ReactNode, type Ref, useEffect, useLayoutEffect, useRef } from 'react'
import { Badge as UiBadge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { restoreFocus } from '@/lib/focusVisibility'
import { useUpdateBlocker } from '@/lib/updateSafety'
import { useConfirmArm } from '@/lib/useConfirmArm'
import { cn } from '@/lib/utils'
import { useText } from '../i18n/text'
import type { RecoveryLink } from './api'
import { useLinkCopy } from './useLinkCopy'

/* `headingRef` lets a view move focus to its title when it opens in place
   of something that had focus, such as a dialog that has just closed. The
   title is not a control, so it never shows the keyboard focus ring. */
export function AdminPageHeader({
  title,
  description,
  actions,
  headingRef,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
}) {
  return (
    <header className="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className="text-2xl font-semibold tracking-tight text-text-1 !outline-none"
        >
          {title}
        </h1>
        {description && (
          <p className="mt-2 max-w-2xl text-sm leading-6 text-text-2">{description}</p>
        )}
      </div>
      {actions && (
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
          {actions}
        </div>
      )}
    </header>
  )
}

export function AdminRefresh({
  loading,
  disabled,
  onClick,
}: {
  loading: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const t = useText('adminShell')
  const returnTo = useRef<HTMLButtonElement | null>(null)
  const off = loading || disabled
  useLayoutEffect(() => {
    if (off || !returnTo.current) return
    if (document.activeElement === document.body) restoreFocus(returnTo.current)
    returnTo.current = null
  }, [off])
  return (
    <Button
      data-admin-refresh
      type="button"
      className="min-w-[130px]"
      disabled={off}
      onClick={(event) => {
        if (document.activeElement === event.currentTarget) returnTo.current = event.currentTarget
        onClick()
      }}
    >
      <RefreshCw className="size-4" aria-hidden="true" />
      <StableLabel
        labels={[t('refresh'), t('refreshing')]}
        current={t(loading ? 'refreshing' : 'refresh')}
      />
    </Button>
  )
}

export function AdminToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-1/70 p-3 shadow-card">
      {children}
    </div>
  )
}

export function AdminStat({
  label,
  value,
  note,
  detail,
}: {
  label: string
  value: ReactNode
  note?: ReactNode
  detail?: ReactNode
}) {
  return (
    <Card className="gap-0 border-border/80 bg-surface-1 p-4 shadow-card transition-colors hover:border-border-strong">
      <h2 className="wrap-anywhere text-xs font-semibold uppercase tracking-[0.08em] text-text-2">
        {label}
      </h2>
      <p className="mt-2 text-2xl font-semibold tracking-tight text-text-1 tabular-nums">{value}</p>
      {note && <p className="mt-1 text-xs leading-5 text-text-2">{note}</p>}
      {detail && (
        <div className="mt-3 border-t border-border pt-3 text-xs text-text-2">{detail}</div>
      )}
    </Card>
  )
}

export function AdminEmptyState({
  title,
  description,
  action,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <Card className="items-center gap-2 border-dashed p-10 text-center shadow-none">
      <h2 className="text-base font-semibold text-text-1">{title}</h2>
      {description && <p className="max-w-md text-sm leading-6 text-text-2">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </Card>
  )
}

export function Badge({
  kind,
  children,
}: {
  kind: 'accent' | 'danger' | 'muted'
  children: ReactNode
}) {
  return (
    <UiBadge
      variant="outline"
      className={cn(
        'h-5 rounded-pill border-0 px-2 py-0 text-xs font-semibold',
        kind === 'accent' && 'bg-primary-soft text-text-1',
        kind === 'danger' && 'bg-danger-soft text-danger',
        kind === 'muted' && 'bg-surface-3 text-text-1',
      )}
    >
      {children}
    </UiBadge>
  )
}

export function ErrorNote({ message }: { message: string }) {
  return <div className="py-2 text-base text-danger">{message}</div>
}

export function Loading() {
  const t = useText('auth')
  return <div className="py-2 text-base text-text-2">{t('form.loading')}</div>
}

/* One-shot reveal for a generated recovery link: shown once, copy and done.
   It names whose link it is, as the server found the login, so it is not
   sent to someone else. Rendered inline (not a browser dialog) so nothing
   blocks the session. */
export function LinkReveal({
  recovery,
  source,
  onClose,
}: {
  recovery: RecoveryLink
  source?: HTMLElement | null
  onClose: () => void
}) {
  const t = useText('adminShell')
  useUpdateBlocker(true)
  const { copy, copied, failed } = useLinkCopy(recovery.link)
  const reveal = useRef<HTMLDivElement>(null)
  const copyButton = useRef<HTMLButtonElement>(null)
  const manual = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const active = document.activeElement
    if (active && active !== document.body && active !== source) return
    reveal.current?.scrollIntoView?.({ block: 'nearest' })
    restoreFocus(copyButton.current)
  }, [source])
  useLayoutEffect(() => {
    if (failed && document.activeElement === copyButton.current) restoreFocus(manual.current)
  }, [failed])
  return (
    <div
      ref={reveal}
      data-link-reveal
      className="animate-in fade-in zoom-in-95 my-6 scroll-my-4 rounded-lg border border-border-strong bg-surface-2 p-5"
    >
      <div className="mb-2 break-words text-md font-semibold">
        {t('recoveryFor', { name: recovery.name, email: recovery.email })}
      </div>
      <p className="mb-2 text-sm text-text-2">{t('copyNow')}</p>
      {failed ? (
        <>
          <Textarea
            ref={manual}
            aria-label={t('recoveryLink')}
            readOnly
            value={recovery.link}
            className="mb-2 break-all font-mono text-sm"
            onFocus={(event) => event.currentTarget.select()}
          />
          <p role="alert" className="mb-2 text-sm text-danger">
            {t('copyFailed')}
          </p>
        </>
      ) : (
        <div className="mb-2 select-all break-all whitespace-normal font-mono text-sm text-text-1">
          {recovery.link}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={copyButton}
          type="button"
          variant="primary"
          className="min-w-[104px]"
          aria-live="polite"
          onClick={() => void copy()}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <StableLabel
            labels={[t('copyLink'), t('copied')]}
            current={t(copied ? 'copied' : 'copyLink')}
          />
        </Button>
        <Button type="button" data-link-reveal-done onClick={onClose}>
          {t('done')}
        </Button>
      </div>
    </div>
  )
}

/* Shows `current` at the width of the widest of `labels`, so a button whose
   label swaps keeps its size and the table around it stays put. */
export function StableLabel({ labels, current }: { labels: readonly string[]; current: string }) {
  return (
    <span className="grid place-items-center">
      <span className="col-start-1 row-start-1">{current}</span>
      {labels
        .filter((label) => label !== current)
        .map((label) => (
          <span
            key={label}
            aria-hidden="true"
            data-label={label}
            className="invisible col-start-1 row-start-1 after:content-[attr(data-label)]"
          />
        ))}
    </span>
  )
}

/* A destructive action that takes a second click, the app's in-place
   confirm (lib/useConfirmArm, as the settings rows use it). The first click
   arms the button and swaps in `confirmLabel`. The second click confirms
   only after a short pause, and the arm lapses after 3.5 seconds.
   `busyLabel` shows while the action runs.
   `blockedReason` turns the action off but keeps the button focusable, so
   the reason in its tooltip reaches the keyboard too. */
export function ConfirmAction({
  confirmKey,
  label,
  confirmLabel,
  busyLabel,
  busy = false,
  disabled = false,
  blockedReason,
  onConfirm,
}: {
  confirmKey: string
  label: string
  confirmLabel: string
  busyLabel: string
  busy?: boolean
  disabled?: boolean
  blockedReason?: string
  onConfirm: () => void
}) {
  const { armed: armedKey, press, disarm } = useConfirmArm<string>()
  const armed = armedKey === confirmKey
  const blocked = !!blockedReason
  useEffect(() => {
    if (disabled || busy || blocked || (armedKey !== null && armedKey !== confirmKey)) disarm()
  }, [disabled, busy, blocked, armedKey, confirmKey, disarm])
  return (
    <Button
      type="button"
      size="sm"
      disabled={disabled || busy}
      aria-disabled={blocked || undefined}
      title={blockedReason}
      data-armed={armed ? '' : undefined}
      className={cn(
        'px-2 text-danger aria-disabled:cursor-not-allowed aria-disabled:opacity-55',
        armed && 'border-danger bg-danger-soft hover:bg-danger-soft',
      )}
      onClick={() => {
        if (!blocked) press(confirmKey, onConfirm)
      }}
    >
      <StableLabel
        labels={[label, confirmLabel, busyLabel]}
        current={busy ? busyLabel : armed ? confirmLabel : label}
      />
    </Button>
  )
}
