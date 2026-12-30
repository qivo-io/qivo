import {
  type ChangeEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Icon } from '@/components/qivo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useText } from '@/i18n/text'
import { portraitUrl } from '@/lib/agentPortraits'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import { AVATAR_TYPES, avatarImage } from '@/lib/images'
import { cn } from '@/lib/utils'
import { P, type AgentPicture as SavedAgentPicture } from '@/store/planner'
import { defaultPortrait, resolvePortrait } from '../../../convex/lib/agentPortraits'
import { agentPortraits } from '../../../convex/lib/avatarColors'
import { ModalShell } from '../Modals'
import type { AgentAccess } from './useAgentAccess'

type Props = {
  agent: SavedAgentPicture & {
    label: string
    initials: string
  }
  fallback?: () => HTMLElement | null
}

export type PictureEdit = { agent: Props['agent']; focusAfterClose: () => HTMLElement | null }

function SavedPicture({ agent, alt }: { agent: Props['agent']; alt: string }) {
  const src = P.agentPictureUrl(agent)
  return <Picture key={src} src={src} initials={agent.initials} alt={alt} />
}

function Picture({ src, initials, alt }: { src: string | null; initials: string; alt: string }) {
  const t = useText('access')
  const [failed, setFailed] = useState(false)
  return src && !failed ? (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      className="size-full rounded-[inherit] bg-surface-2 object-cover"
      onError={() => setFailed(true)}
    />
  ) : (
    <span
      role="img"
      aria-label={t('pictureMissing')}
      className="grid size-full place-items-center rounded-[inherit] bg-surface-2 font-semibold text-text-2"
    >
      {initials}
    </span>
  )
}

export function AgentPictureButton({
  agent,
  readOnly,
  fallback,
  open,
  onOpen,
  children,
}: Props & {
  readOnly: boolean
  open: boolean
  onOpen: (edit: PictureEdit) => void
  children?: ReactNode
}) {
  const t = useText('access')
  const trigger = useRef<HTMLButtonElement>(null)
  const heldFocus = useRef(false)
  const setTrigger = useCallback((button: HTMLButtonElement | null) => {
    heldFocus.current = !button && trigger.current === document.activeElement
    trigger.current = button
  }, [])
  useFocusWhenGone(!readOnly, () => (heldFocus.current ? (fallback?.() ?? null) : null))
  const label = t('changePicture', { agent: agent.label })
  const focusAfterClose = () => {
    const button = trigger.current
    return button?.isConnected && !button.disabled ? button : (fallback?.() ?? null)
  }
  if (readOnly)
    return (
      children ?? (
        <span className="size-9 shrink-0 rounded-[5px] [[data-phone]_&]:size-11">
          <SavedPicture agent={agent} alt={agent.label} />
        </span>
      )
    )
  return (
    <Button
      ref={setTrigger}
      type="button"
      variant="unstyled"
      className={cn('avatarpick shrink-0', !children && 'size-9 [[data-phone]_&]:size-11')}
      data-avatar-pick={agent.id}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => onOpen({ agent, focusAfterClose })}
    >
      {children ?? <SavedPicture agent={agent} alt="" />}
      <span className="avatarveil">
        <Icon name="camera" size={16} />
      </span>
    </Button>
  )
}

type Upload = { prepared: File; url: string }

export function AgentPictureDialog({
  agent,
  access,
  reload,
  onClose,
  focusAfterClose,
}: PictureEdit & { access: AgentAccess; reload?: () => Promise<void>; onClose: () => void }) {
  const t = useText('access')
  const input = useRef<HTMLInputElement>(null)
  const uploadButton = useRef<HTMLButtonElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const original = agent.avatar
    ? undefined
    : agent.portrait == null
      ? null
      : resolvePortrait(agent.portrait)
  const [choice, setChoice] = useState<number | null | File | undefined>(original)
  const [upload, setUpload] = useState<Upload>()
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<
    '' | 'prepareFailed' | 'fileType' | 'imageFailed' | { message: string } | { reason: unknown }
  >('')
  const fallback = agent.sampleUrl
    ? agentPortraits.find(({ id }) => portraitUrl(id) === agent.sampleUrl)?.id
    : defaultPortrait(agent.id, agent.default_portrait)
  const selected = agentPortraits.find(({ id }) => id === (choice === null ? fallback : choice))
  const file = choice instanceof File ? choice : undefined
  const preview =
    upload?.url ?? (selected ? portraitUrl(selected.id) : choice === null ? agent.sampleUrl : null)
  const previewLabel = upload ? t('preview') : t('defaultPicture')
  const disabled = busy || access.state === 'readOnly' || access.state === 'unavailable'
  const canSave =
    !busy && access.state === 'writable' && choice !== original && (!file || (!!upload && loaded))
  const problem =
    access.state === 'readOnly'
      ? t('paused')
      : access.state === 'unavailable'
        ? t('cannotChangePicture')
        : typeof error === 'object'
          ? 'message' in error
            ? error.message
            : P.refusalSentence(error.reason)
          : error
            ? t(error)
            : ''

  useLayoutEffect(() => {
    if (disabled) return
    const active = document.activeElement
    if (!active || active === document.body || active.matches(':disabled'))
      (retryButton.current ?? uploadButton.current)?.focus()
  }, [access.state, disabled])
  useEffect(() => {
    if (!file) return
    let cancelled = false
    let url: string | undefined
    void avatarImage(file, { stripMetadata: true }).then((prepared) => {
      if (cancelled) return
      if (!prepared) {
        setChoice(original)
        setError('prepareFailed')
        return
      }
      url = URL.createObjectURL(prepared)
      setUpload({ prepared, url })
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [file, original])
  useEffect(() => {
    if (busy || problem) notice.current?.focus()
  }, [busy, problem])

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || disabled) return
    setUpload(undefined)
    setLoaded(false)
    const type = file.type.toLowerCase().split(';')[0].trim()
    if (!AVATAR_TYPES.some((accepted) => type === accepted)) {
      setChoice(original)
      setError('fileType')
      return
    }
    setError('')
    setChoice(file)
  }
  const choose = (id: number | null) => {
    setUpload(undefined)
    setChoice(original === null && id === fallback ? null : id)
    setError('')
  }
  const save = async () => {
    const next = choice instanceof File ? upload : choice
    if (!canSave || next === undefined) return
    setBusy(true)
    setError('')
    try {
      const message = await P.setAgentPicture(agent, next)
      if (message) {
        setError({ message })
        return
      }
      await reload?.()
      onClose()
    } catch (e) {
      setError({ reason: e })
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalShell
      icon="camera"
      title={t('agentPicture')}
      width={440}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      busy={busy}
      onSubmit={save}
      canSubmit={canSave}
      submitLabel={t('save')}
      footerLeft={
        busy ? (
          <p ref={notice} tabIndex={-1} className="text-sm text-text-2">
            {t('saving')}
          </p>
        ) : (
          access.state === 'loading' && <p className="text-sm text-text-2">{t('checkingAccess')}</p>
        )
      }
    >
      <div className="mx-auto max-w-[400px] space-y-4 text-sm text-text-1">
        <div className="flex items-center gap-3">
          <div className="size-20 shrink-0 rounded-lg bg-surface-2">
            {preview ? (
              <img
                key={preview}
                src={preview}
                alt={selected?.name ?? previewLabel}
                className="size-full rounded-[inherit] object-cover"
                onLoad={() => upload && setLoaded(true)}
                onError={() => {
                  if (!upload) return
                  setUpload(undefined)
                  setChoice(original)
                  setError('imageFailed')
                }}
              />
            ) : (
              <SavedPicture agent={agent} alt={t('currentPicture')} />
            )}
          </div>
          <div className="min-w-0 space-y-2">
            <div className="text-base font-semibold [overflow-wrap:anywhere]">{agent.label}</div>
            <div className="flex flex-wrap items-center gap-1">
              <Input
                ref={input}
                type="file"
                accept={AVATAR_TYPES.join(',')}
                className="hidden"
                disabled={disabled}
                onChange={pickFile}
              />
              <Button
                ref={uploadButton}
                type="button"
                data-autofocus
                disabled={disabled}
                onClick={() => input.current?.click()}
              >
                {t('upload')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-disabled={choice === null}
                className="aria-disabled:cursor-default aria-disabled:opacity-55"
                onClick={() => choice !== null && choose(null)}
              >
                {t('useDefault')}
              </Button>
            </div>
          </div>
        </div>
        {file && !upload && !problem && <p role="status">{t('preparing')}</p>}
        {!busy && access.state === 'failed' && (
          <p role="alert" className="flex items-center gap-2 text-danger">
            {t('pictureAccessFailed')}
            <Button ref={retryButton} type="button" size="sm" onClick={access.retry}>
              {t('retry')}
            </Button>
          </p>
        )}
        {!busy && problem && (
          <p
            ref={notice}
            role="alert"
            tabIndex={-1}
            className="text-danger [overflow-wrap:anywhere]"
          >
            {problem}
          </p>
        )}
        <div className="grid grid-cols-5 gap-2">
          {agentPortraits.map(({ id, name }) => {
            const active = selected?.id === id
            return (
              <Button
                key={id}
                type="button"
                variant="unstyled"
                noTooltip
                aria-label={t('choosePortrait', { name })}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => choose(id)}
                className="relative aspect-square min-w-0 cursor-pointer rounded-md bg-surface-2 hover:ring-2 hover:ring-border-strong disabled:cursor-default aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:ring-offset-1 aria-pressed:ring-offset-background"
              >
                <img src={portraitUrl(id)} alt="" className="size-full rounded-md object-cover" />
                {active && (
                  <span className="absolute right-0 bottom-0 grid size-5 place-items-center rounded-tl-md rounded-br-md bg-primary text-primary-foreground">
                    <Icon name="check" size={14} strokeWidth={2.5} />
                  </span>
                )}
              </Button>
            )
          })}
        </div>
      </div>
    </ModalShell>
  )
}
