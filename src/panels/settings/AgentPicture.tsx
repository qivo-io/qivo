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
import { defaultPortrait, portraitUrl } from '@/lib/agentPortraits'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import { AVATAR_TYPES, avatarImage } from '@/lib/images'
import { portraitNames } from '@/lib/portraitNames'
import { cn } from '@/lib/utils'
import { P, type AgentPicture as SavedAgentPicture } from '@/store/planner'
import { ModalShell } from '../Modals'
import type { AgentAccess } from './useAgentAccess'
import { useMcpDialog } from './useMcpDialog'

type Props = {
  agent: SavedAgentPicture & {
    label: string
    initials: string
  }
  fallback?: () => HTMLElement | null
}

export type PictureEdit = { agent: Props['agent']; focusAfterClose: () => HTMLElement | null }

type EditorProps = {
  access: AgentAccess | { state: 'unavailable' }
  reload?: () => Promise<void>
}

function SavedPicture({ agent, alt }: { agent: Props['agent']; alt: string }) {
  const src = P.agentPictureUrl(agent)
  return <Picture key={src} src={src} initials={agent.initials} alt={alt} />
}

function Picture({ src, initials, alt }: { src: string | null; initials: string; alt: string }) {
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
      aria-label="Current picture unavailable"
      className="grid size-full place-items-center rounded-[inherit] bg-surface-2 font-semibold text-text-2"
    >
      {initials}
    </span>
  )
}

export function AgentPicture({ agent, access, reload, fallback }: Props & EditorProps) {
  const [editing, setEditing] = useState<PictureEdit>()
  useMcpDialog(!!editing)
  return (
    <>
      <AgentPictureButton
        agent={agent}
        readOnly={access.state !== 'writable'}
        fallback={fallback}
        open={!!editing}
        onOpen={setEditing}
      />
      {editing && (
        <AgentPictureDialog
          {...editing}
          access={access}
          reload={reload}
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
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
  const trigger = useRef<HTMLButtonElement>(null)
  const heldFocus = useRef(false)
  const setTrigger = useCallback((button: HTMLButtonElement | null) => {
    heldFocus.current = !button && trigger.current === document.activeElement
    trigger.current = button
  }, [])
  useFocusWhenGone(!readOnly, () => (heldFocus.current ? (fallback?.() ?? null) : null))
  const label = `Change ${agent.label}’s picture`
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
}: PictureEdit & EditorProps & { onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const uploadButton = useRef<HTMLButtonElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const original = agent.avatar ? undefined : (agent.portrait ?? null)
  const [choice, setChoice] = useState<number | null | File | undefined>(original)
  const [upload, setUpload] = useState<Upload>()
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fallback = agent.sampleUrl ? undefined : defaultPortrait(agent.id)
  const selected = choice === null ? fallback : typeof choice === 'number' ? choice : undefined
  const file = choice instanceof File ? choice : undefined
  const preview =
    upload?.url ?? (selected ? portraitUrl(selected) : choice === null ? agent.sampleUrl : null)
  const previewLabel = upload ? 'Upload preview' : 'Default picture'
  const disabled = busy || access.state === 'readOnly' || access.state === 'unavailable'
  const canSave =
    !busy && access.state === 'writable' && choice !== original && (!file || (!!upload && loaded))
  const problem =
    access.state === 'readOnly'
      ? 'Editing is paused in this organization.'
      : access.state === 'unavailable'
        ? 'You can no longer change this picture.'
        : error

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
        setError("Couldn't prepare that picture. Try a smaller image.")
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
      setError('Choose a PNG, JPEG, WebP or GIF.')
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
        setError(message)
        return
      }
      await reload?.()
      onClose()
    } catch (e) {
      setError(P.refusalSentence(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalShell
      icon="camera"
      title="Agent picture"
      width={440}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      busy={busy}
      onSubmit={save}
      canSubmit={canSave}
      submitLabel="Save"
      footerLeft={
        busy ? (
          <p ref={notice} tabIndex={-1} className="text-sm text-text-2">
            Saving…
          </p>
        ) : (
          access.state === 'loading' && <p className="text-sm text-text-2">Checking access…</p>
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
                alt={selected ? portraitNames[selected - 1] : previewLabel}
                className="size-full rounded-[inherit] object-cover"
                onLoad={() => upload && setLoaded(true)}
                onError={() => {
                  if (!upload) return
                  setUpload(undefined)
                  setChoice(original)
                  setError('Couldn’t open this image. Choose a different file.')
                }}
              />
            ) : (
              <SavedPicture agent={agent} alt="Current picture" />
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
                Upload image
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-disabled={choice === null}
                className="aria-disabled:cursor-default aria-disabled:opacity-55"
                onClick={() => choice !== null && choose(null)}
              >
                Use default
              </Button>
            </div>
          </div>
        </div>
        {file && !upload && !problem && <p role="status">Preparing picture…</p>}
        {!busy && access.state === 'failed' && (
          <p role="alert" className="flex items-center gap-2 text-danger">
            Couldn’t check whether you can change this picture.
            <Button ref={retryButton} type="button" size="sm" onClick={access.retry}>
              Retry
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
          {portraitNames.map((name, index) => {
            const id = index + 1
            const active = selected === id
            return (
              <Button
                key={name}
                type="button"
                variant="unstyled"
                noTooltip
                aria-label={`Choose ${name}`}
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
