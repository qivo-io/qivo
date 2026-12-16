import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/qivo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { defaultPortrait, portraitUrl } from '@/lib/agentPortraits'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import { AVATAR_TYPES } from '@/lib/images'
import { portraitNames } from '@/lib/portraitNames'
import { P } from '@/store/planner'
import { ModalShell } from '../Modals'

type Props = {
  agent: {
    id: string
    label: string
    initials: string
    avatar: string | null
    portrait: number | null
    picture_version: string
  }
  readOnly: boolean
  reload: () => Promise<void>
  fallback?: () => HTMLElement | null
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

export function AgentPicture({ agent: saved, readOnly, reload, fallback }: Props) {
  const agent = { ...saved, ...P.agentPicture(saved) }
  const [editing, setEditing] = useState<Props['agent']>()
  const trigger = useRef<HTMLButtonElement>(null)
  const heldFocus = useRef(false)
  const setTrigger = useCallback((button: HTMLButtonElement | null) => {
    heldFocus.current = !button && trigger.current === document.activeElement
    trigger.current = button
  }, [])
  useFocusWhenGone(!readOnly, () => (heldFocus.current ? (fallback?.() ?? null) : null))
  const label = `Change ${agent.label}’s picture`
  return (
    <>
      {readOnly ? (
        <span className="size-9 shrink-0 rounded-[5px] [[data-phone]_&]:size-11">
          <SavedPicture agent={agent} alt={agent.label} />
        </span>
      ) : (
        <Button
          ref={setTrigger}
          type="button"
          variant="unstyled"
          className="avatarpick size-9 shrink-0 [[data-phone]_&]:size-11"
          aria-label={label}
          title={label}
          aria-haspopup="dialog"
          aria-expanded={!!editing}
          onClick={() => setEditing(agent)}
        >
          <SavedPicture agent={agent} alt="" />
          <span className="avatarveil">
            <Icon name="camera" size={16} />
          </span>
        </Button>
      )}
      {editing && (
        <PictureDialog
          agent={editing}
          readOnly={readOnly}
          reload={reload}
          onClose={() => setEditing(undefined)}
          focusAfterClose={() => {
            const button = trigger.current
            return button?.isConnected && !button.disabled ? button : (fallback?.() ?? null)
          }}
        />
      )}
    </>
  )
}

type Upload = { file: File; url: string }

function PictureDialog({
  agent,
  readOnly,
  reload,
  onClose,
  focusAfterClose,
}: Props & { onClose: () => void; focusAfterClose: () => HTMLElement | null }) {
  const input = useRef<HTMLInputElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const original = agent.avatar ? undefined : (agent.portrait ?? null)
  const [choice, setChoice] = useState<number | null | Upload | undefined>(original)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fallback = defaultPortrait(agent.id)
  const selected = choice === null ? fallback : typeof choice === 'number' ? choice : undefined
  const upload = typeof choice === 'object' ? choice : null
  const preview = upload?.url ?? (selected ? portraitUrl(selected) : null)
  const disabled = readOnly || busy
  const canSave = !disabled && choice !== original && (!upload || loaded)
  const problem = readOnly ? 'Editing is paused in this organization.' : error

  useEffect(() => {
    if (upload) return () => URL.revokeObjectURL(upload.url)
  }, [upload])
  useEffect(() => {
    if (busy || problem) notice.current?.focus()
  }, [busy, problem])

  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || disabled) return
    const type = file.type.toLowerCase().split(';')[0].trim()
    if (!AVATAR_TYPES.some((accepted) => type === accepted)) {
      setError('Choose a PNG, JPEG, WebP or GIF.')
      return
    }
    setError('')
    setLoaded(false)
    setChoice({ file, url: URL.createObjectURL(file) })
  }
  const choose = (id: number | null) => {
    setChoice(original === null && id === fallback ? null : id)
    setError('')
  }
  const save = async () => {
    if (!canSave || choice === undefined) return
    setBusy(true)
    setError('')
    try {
      const next = typeof choice === 'number' ? choice : (upload?.file ?? null)
      const message = await P.setAgentPicture(agent, next)
      if (message) {
        setError(message)
        return
      }
      await reload()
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
        busy && (
          <p ref={notice} tabIndex={-1} className="text-sm text-text-2">
            Saving…
          </p>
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
                alt={selected ? portraitNames[selected - 1] : 'Upload preview'}
                className="size-full rounded-[inherit] object-cover"
                onLoad={() => upload && setLoaded(true)}
                onError={() => {
                  if (!upload) return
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
