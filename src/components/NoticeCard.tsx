import { CircleAlert, X } from 'lucide-react'
import { type EffectCallback, type ReactNode, useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useAfterPress } from '../lib/afterPress'
import { useHiddenNotice } from '../lib/hiddenNotice'
import { cn } from '../lib/utils'
import { Button } from './ui/button'

export function HideNoticeButton({
  onHide,
  className,
}: {
  onHide: () => void
  className?: string
}) {
  const { t } = useTranslation('common')
  return (
    <Button
      data-hide-notice
      variant="ghost"
      size="sm"
      noTooltip
      className={cn('gap-1', className)}
      onClick={onHide}
    >
      <X size={14} aria-hidden="true" />
      {t('actions.hideNotice')}
    </Button>
  )
}

/** One warning in the floating column (lib/floatStack): its title and line,
    then `details` under them and `actions` at its end when given. `kind`
    names it in data-snapshot-notice. With `about`, what it reports, it ends
    with Hide notice, and stays hidden while `about` stays the same
    (lib/hiddenNotice). It draws the app's alert icon itself, because the
    icon set (components/qivo) loads the planner store, which the operator
    console does not run. */
export function NoticeCard(props: {
  kind: string
  title: string
  line: string
  details?: ReactNode
  actions?: ReactNode
  about?: string
  deferred?: boolean
  onShow?: EffectCallback
  onHold?: EffectCallback
}) {
  const { deferred, onShow, onHold } = props
  // Keep the text and the dismissal target together through a press.
  const released = useAfterPress(deferred ? null : props, null)
  const displayed = props.kind === 'offline' || props.kind === 'slow' ? released : props
  const { kind, title, line, details, actions, about } = displayed ?? props
  const [hidden, hide] = useHiddenNotice(about === undefined ? [] : [about])
  const held = displayed === null || about !== props.about
  useLayoutEffect(() => {
    if (!hidden && !deferred) return held ? onHold?.() : onShow?.()
  }, [deferred, held, hidden, onHold, onShow])
  if (hidden || !displayed || (deferred && kind === 'offline')) return null
  return (
    <div
      data-snapshot-notice={kind}
      data-floating-surface
      // The notice is outside any modal's DOM. A press here must not close
      // the dialog or window that holds the person's draft.
      onPointerDown={(event) => event.stopPropagation()}
      className="pointer-events-auto flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl"
    >
      <div className="min-w-0 flex-1 basis-60 text-sm">
        <div className="flex items-center gap-2 font-semibold">
          <CircleAlert
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className="block shrink-0 text-[var(--warn)]"
          />
          {title}
        </div>
        <div className="mt-1 text-muted-foreground">{line}</div>
        {details}
      </div>
      {(actions || about !== undefined) && (
        <div
          className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2"
          // A focused button outside an open dialog makes the dialog take
          // focus back and select its field's text, which the next key
          // would replace. The Details text stays selectable.
          onMouseDown={(event) => event.preventDefault()}
        >
          {actions}
          {about !== undefined && <HideNoticeButton onHide={hide} />}
        </div>
      )}
    </div>
  )
}
