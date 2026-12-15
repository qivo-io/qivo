/* Account appearance is applied live by the app's AppearanceProvider, which
   reads it for the whole app and hands it to this page (lib/appearanceContext.ts
   useAppearance), so the page holds no read of its own. While the
   provider's value is not current, as after a reconnect or while the
   socket is down, the page says so in its state attribute and keeps the
   theme and image choices disabled, since appearance.save takes both with
   no base to check, and a change made from a stale copy could put back
   another device's earlier choice. Each switch saves independently and
   waits for the same current copy. */
import { ConvexError } from 'convex/values'
import { ImageIcon } from 'lucide-react'
import { type DragEvent as ReactDragEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import {
  manualImageDimensions,
  manualImageRequirements,
  validateManualImageFile,
  validatePanoramaDimensions,
} from '../../convex/lib/panoramaImage'
import { SettingsGroup } from '../components/settingsPage'
import { ThemeSelector } from '../components/ThemeSelector'
import { announce } from '../lib/announce'
import { useAppearance, usePreview } from '../lib/appearanceContext'
import { assertDemoFileSize, DEMO_FILE_MIB } from '../lib/demoMode'
import { useUnsaved } from '../lib/leaveGuard'
import { useUpdateBlocker } from '../lib/updateSafety'
import { type AppearancePreferences, P } from '../store/planner'
import { Toggle } from './settings/controls'

/* Image of the week gets the same thumbnail frame a custom upload gets
   (deviation #237), from the provider's preview (lib/appearanceContext.ts
   usePreview): the small copy Qivo made of the week's image, read from the
   shared background cache, or where the week's image has none the image
   the canvas already shows. Settings never fetches the original for it.
   Settings shows the provider's preference, the one the renderer paints
   from, and the thumbnail and the credit under it appear once the
   provider's preview names the same selection. While the provider has no selection
   yet, as before the week's image answers, it says the preview loads. */
function WeeklyPreview({ preferences }: { preferences: AppearancePreferences }) {
  const { dailyImage } = useAppearance()
  const { preview, retry } = usePreview()
  const [broken, setBroken] = useState<string | null>(null)
  if (preferences.image_source !== 'daily') return null
  const ours = preview.key?.startsWith('daily:') ?? false
  const url = ours && preview.status === 'ready' && preview.url !== broken ? preview.url : null
  // no key yet: the provider's selection waits for the week's image
  const loading = preview.status === 'loading' && (ours || preview.key === null)
  const title = dailyImage?.title?.trim()
  const location = dailyImage?.location?.trim()
  const creator = dailyImage?.creator?.trim()
  return (
    <div className="space-y-2">
      <div className="max-w-72 overflow-hidden rounded-md border border-border bg-surface-2">
        {url ? (
          <img
            data-appearance-weekly-preview
            src={url}
            alt="This week's background"
            className="block h-auto w-full"
            onError={() => {
              setBroken(url)
              retry()
            }}
          />
        ) : (
          <span className="flex aspect-video items-center justify-center gap-2 p-4 text-sm text-text-2">
            <ImageIcon className="size-5 shrink-0" aria-hidden="true" />
            {loading ? 'Loading preview…' : 'Preview unavailable.'}
          </span>
        )}
      </div>
      {(title || location || creator) && (
        <div data-appearance-image-details className="space-y-1 text-sm text-text-2">
          {title && <p className="font-medium text-text-1">{title}</p>}
          {location && <p>{location}</p>}
          {creator && <p>{creator}</p>}
        </div>
      )}
    </div>
  )
}

function NoImagePreview({ mode }: { mode: AppearancePreferences['mode'] }) {
  return (
    <div className="max-w-72 overflow-hidden rounded-md border border-border">
      <svg
        data-appearance-layout-preview
        data-theme-preview={mode}
        viewBox="0 0 192 108"
        aria-hidden="true"
        focusable="false"
        className="block h-auto w-full bg-[var(--preview-background)]"
      >
        <rect className="theme-preview-heading" x="6" y="6" width="16" height="3" rx="1" />
        <path className="theme-preview-navigation" d="M6 22h28m-28 7h28m-28 7h28" />
        <circle className="theme-preview-avatar" cx="9" cy="102" r="2.5" />
        <rect className="theme-preview-title" x="46" y="6" width="44" height="3" />
        <rect className="theme-preview-panel" x="40.5" y="14.5" width="149" height="91" rx="3" />
        <path className="theme-preview-rule" d="M46 27.5h138M92.5 38v40M138.5 38v40" />
        <rect className="theme-preview-band" x="46" y="31" width="138" height="5" rx="1.5" />
        {[46, 92, 138].map((x) => (
          <g key={x}>
            <rect className="theme-preview-title" x={x + 3} y="21" width="20" height="2" />
            <rect className="theme-preview-task" x={x + 3} y="41" width="40" height="15" rx="1" />
            <rect className="theme-preview-task" x={x + 3} y="60" width="40" height="15" rx="1" />
          </g>
        ))}
      </svg>
    </div>
  )
}

/* The sentence of a failed appearance change, with its first letter
   capitalized, since server refusals start lowercase. */
function errorText(error: unknown): string {
  let message = error instanceof Error ? error.message : 'Could not save appearance.'
  if (error instanceof ConvexError && typeof error.data === 'object' && error.data !== null) {
    const data = (error.data as { message?: unknown }).message
    if (typeof data === 'string') message = data
  }
  return message.charAt(0).toUpperCase() + message.slice(1)
}

/** What Settings says in place of a preview the demo's full storage left no
    room for, which the demo makes once 1 MiB is free
    (convex/schema.ts custom_backgrounds.preview_skipped). */
const PREVIEW_SKIPPED =
  "No preview yet, because the demo's file storage is full. Qivo makes one once 1 MiB is free, and your background still shows."

async function inspectFile(file: File) {
  // the demo's smaller limit first, so a large pick names the one that applies
  assertDemoFileSize(file.size)
  validateManualImageFile(file.type, file.size)
  manualImageDimensions(new Uint8Array(await file.arrayBuffer()), file.type)
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    try {
      await image.decode()
    } catch {
      throw new Error('Invalid image. Choose another file.')
    }
    validatePanoramaDimensions(image.naturalWidth, image.naturalHeight)
  } finally {
    URL.revokeObjectURL(url)
  }
}

const carriesFiles = (transfer: DataTransfer | null) => transfer?.types.includes('Files') ?? false

/* The custom image's preview from the provider's preview
   (lib/appearanceContext.ts usePreview), shown only for this image and
   its preview version. Settings mints no URL of its own: the provider's
   lease and shared background cache serve the canvas and this preview
   alike, and the preview's read stops when the page closes. Reload preview
   asks the provider again, which also asks again for a lease it was
   refused, failed to get or failed to renew. */
function PrivatePreview({ image }: { image: NonNullable<AppearancePreferences['custom_image']> }) {
  const { preview, retry } = usePreview()
  const [error, setError] = useState('')
  const recoveries = useRef(0)
  const ours =
    preview.key === `custom:${image.id}` &&
    preview.previewVersion ===
      (image.preview_version === null ? null : String(image.preview_version))
  const url = image.preview_ready && ours && preview.status === 'ready' ? preview.url : null
  // a new preview read starts clean
  useEffect(() => {
    if (url) setError('')
  }, [url])
  const message =
    error ||
    (!image.preview_ready
      ? image.preview_skipped
        ? PREVIEW_SKIPPED
        : 'Preparing preview…'
      : ours && preview.status === 'unavailable'
        ? 'Preview unavailable.'
        : 'Loading preview…')
  return (
    <div className="space-y-2">
      <div className="max-w-72 overflow-hidden rounded-md border border-border bg-surface-2">
        {url && !error ? (
          <img
            data-appearance-preview
            src={url}
            alt="Your custom background"
            className="block h-auto w-full"
            onLoad={() => {
              recoveries.current = 0
            }}
            onError={() => {
              // One fresh read recovers a briefly failed request; persistent
              // failures wait for an explicit retry.
              if (recoveries.current === 0) {
                recoveries.current++
                retry()
              } else setError('Could not load preview.')
            }}
          />
        ) : (
          <span className="flex aspect-video items-center justify-center gap-2 p-4 text-sm text-text-2">
            <ImageIcon className="size-5 shrink-0" aria-hidden="true" />
            {message}
          </span>
        )}
      </div>
      <p className="break-words text-xs text-text-2">
        {image.name}, {image.width} × {image.height},{' '}
        {image.byte_size < 1024 * 1024
          ? `${(image.byte_size / 1024).toFixed(1)} KB`
          : `${(image.byte_size / 1024 / 1024).toFixed(1)} MB`}
      </p>
      {(error || (image.preview_ready && ours && preview.status === 'unavailable')) && (
        <Button
          type="button"
          onClick={() => {
            recoveries.current = 0
            setError('')
            retry()
          }}
        >
          Reload preview
        </Button>
      )}
    </div>
  )
}

type AppearanceSwitches = Pick<
  AppearancePreferences,
  'roadmap_hide_backlog' | 'roadmap_hide_done' | 'collapse_code_blocks'
>

export function AppearanceSettings() {
  const id = useId()
  const appearance = useAppearance()
  const failed = appearance.preferencesState === 'failed'
  // Try again shows Loading until the new read answers
  const retrying = appearance.preferencesState === 'retrying'
  const preferences = failed || retrying ? null : appearance.preferences
  const loadError = failed ? errorText(appearance.preferencesError) : ''
  // a value held from before a reconnect or an outage, until it arrives again
  const stale = preferences !== null && !appearance.preferencesCurrent
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Partial<AppearanceSwitches>>({})
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const takesDrop = !busy && !stale
  const dropTarget = dragOver && takesDrop
  const takeDrag = (event: ReactDragEvent) => {
    if (!carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = takesDrop ? 'copy' : 'none'
    setDragOver(true)
  }
  const customShown = preferences?.image_source === 'custom'
  useEffect(() => {
    if (!customShown) return
    /* A file dropped beside the custom image block would open in the tab
       in place of Qivo. The block's handlers run before these and have
       already taken the drags over it. */
    const refuse = (event: DragEvent) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
    }
    window.addEventListener('dragenter', refuse)
    window.addEventListener('dragover', refuse)
    window.addEventListener('drop', refuse)
    return () => {
      window.removeEventListener('dragenter', refuse)
      window.removeEventListener('dragover', refuse)
      window.removeEventListener('drop', refuse)
    }
  }, [customShown])
  useUpdateBlocker(busy || uploading)
  // an image on its way to the server is lost if the page closes
  useUnsaved(uploading, 'background image')
  const alive = useRef(false)
  const uploadController = useRef<AbortController | null>(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      uploadController.current?.abort()
    }
  }, [])
  /* A refused or failed write is toasted by the store (P.setAppearance,
     P.removeAppearanceImage, P.uploadAppearanceImage), so the page toasts
     only its own news: what saved, and a file its own check refused. */
  const update = async (changes: Partial<Pick<AppearancePreferences, 'mode' | 'image_source'>>) => {
    if (!preferences || busy || loadError || stale) return
    setBusy(true)
    try {
      await P.setAppearance({
        mode: preferences.mode,
        image_source: preferences.image_source,
        ...changes,
      })
      // The subscription owns displayed settings. An HTTP or mutation
      // acknowledgment must not overwrite a newer delivery from another tab.
      window.showToast?.('Appearance saved.')
    } catch {
      // toasted by the store
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const toggle = async (choice: keyof AppearanceSwitches, value: boolean) => {
    if (!preferences || busy || loadError || stale) return
    setBusy(true)
    setPending({ [choice]: value })
    try {
      if (choice === 'roadmap_hide_backlog') await P.setRoadmapHideBacklog(value)
      else if (choice === 'roadmap_hide_done') await P.setRoadmapHideDone(value)
      else await P.setCollapseCodeBlocks(value)
      window.showToast?.('Appearance saved.')
    } catch {
      // toasted by the store
    } finally {
      if (alive.current) {
        setBusy(false)
        setPending({})
      }
    }
  }
  const preferenceSwitch = (choice: keyof AppearanceSwitches, label: string, hint: string) => {
    const on = pending[choice] ?? preferences?.[choice] ?? true
    const saving = pending[choice] !== undefined
    const state = on ? 'on' : 'off'
    const controlId = `${id}-${choice}`
    return (
      <div
        data-appearance-hide-backlog={choice === 'roadmap_hide_backlog' ? state : undefined}
        data-appearance-hide-done={choice === 'roadmap_hide_done' ? state : undefined}
        className="flex items-center justify-between gap-6"
      >
        <div className="min-w-0">
          <Label htmlFor={controlId} className="text-base text-text-1">
            {label}
          </Label>
          <p id={`${controlId}-hint`} className="mt-1.5 text-sm leading-normal text-text-2">
            {hint}
          </p>
        </div>
        <Toggle
          id={controlId}
          aria-label={label}
          aria-describedby={`${controlId}-hint`}
          on={on}
          disabled={stale || (busy && !saving)}
          saving={saving}
          onClick={() => void toggle(choice, !on)}
        />
      </div>
    )
  }
  const upload = async (file?: File) => {
    if (!file || busy || loadError || stale || preferences?.image_source !== 'custom') return
    setBusy(true)
    setUploading(true)
    const controller = new AbortController()
    uploadController.current = controller
    // the button says it too, which a screen reader does not read out
    announce('Uploading image…')
    try {
      try {
        await inspectFile(file)
      } catch (failure) {
        if (!controller.signal.aborted) window.showToast?.(errorText(failure), 'error')
        return
      }
      if (controller.signal.aborted) return
      await P.uploadAppearanceImage(file, controller.signal)
      window.showToast?.('Custom image saved.')
    } catch {
      // toasted by the store, unless the page closed and so cancelled it
    } finally {
      if (uploadController.current === controller) uploadController.current = null
      if (alive.current) {
        setBusy(false)
        setUploading(false)
      }
    }
  }
  const remove = async () => {
    if (!preferences?.custom_image || busy || loadError || stale) return
    setBusy(true)
    try {
      await P.removeAppearanceImage()
      window.showToast?.('Custom image removed. Image of the week is selected.')
    } catch {
      // toasted by the store
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return (
    <div
      data-appearance-settings
      data-appearance-state={
        failed ? 'failed' : !preferences ? 'loading' : stale ? 'stale' : 'current'
      }
      aria-busy={stale || undefined}
    >
      {loadError ? (
        <div role="alert" data-appearance-error className="space-y-2 text-sm text-danger">
          <p>{loadError}</p>
          <Button type="button" onClick={appearance.retryPreferences}>
            Try again
          </Button>
        </div>
      ) : !preferences ? (
        <p role="status" data-appearance-loading className="text-sm text-text-2">
          Loading appearance…
        </p>
      ) : (
        <>
          <ThemeSelector
            value={preferences.mode}
            disabled={busy || stale}
            onChange={(mode) => void update({ mode })}
          />
          <SettingsGroup legend="Canvas" data-appearance-image-controls="" disabled={busy || stale}>
            {/* The controls stack is spaced inside its own wrapper: `space-y` on the
                fieldset would also pad below the legend, opening a gap above the
                first control. */}
            <div className="space-y-4">
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {(
                  [
                    ['daily', 'Image of the week'],
                    ['custom', 'Custom image'],
                    ['none', 'No image'],
                  ] as const
                ).map(([value, label]) => (
                  <Label
                    key={value}
                    title={
                      value === 'daily'
                        ? 'Updates on your first visit after midnight UTC.'
                        : undefined
                    }
                    className="flex min-h-8 items-center gap-2 text-sm"
                  >
                    <Input
                      type="radio"
                      name={`${id}-source`}
                      value={value}
                      checked={preferences.image_source === value}
                      data-appearance-source={value}
                      onChange={() => void update({ image_source: value })}
                    />
                    {label}
                  </Label>
                ))}
              </div>
              {preferences.image_source === 'custom' && (
                <div
                  data-appearance-drop={dropTarget ? 'over' : 'idle'}
                  className={cn(
                    'space-y-4 rounded-md outline-offset-4',
                    dropTarget && 'outline-2 outline-dashed outline-primary',
                  )}
                  onDragEnter={takeDrag}
                  onDragOver={takeDrag}
                  onDragLeave={(event) => {
                    const to = event.relatedTarget
                    if (!(to instanceof Node && event.currentTarget.contains(to)))
                      setDragOver(false)
                  }}
                  onDrop={(event) => {
                    if (!carriesFiles(event.dataTransfer)) return
                    // also while busy or stale: a drop left to the browser
                    // opens the image in the tab in place of Qivo
                    event.preventDefault()
                    setDragOver(false)
                    const { files } = event.dataTransfer
                    if (files.length > 1) window.showToast?.('Drop one image at a time.', 'error')
                    else void upload(files[0])
                  }}
                >
                  {preferences.custom_image && (
                    <PrivatePreview
                      key={preferences.custom_image.id}
                      image={preferences.custom_image}
                    />
                  )}
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        data-appearance-upload
                        aria-describedby={`${id}-requirements`}
                        aria-busy={uploading || undefined}
                        onClick={() => fileInput.current?.click()}
                      >
                        {uploading
                          ? 'Uploading…'
                          : preferences.custom_image
                            ? 'Replace your image'
                            : 'Choose your image'}
                      </Button>
                      {preferences.custom_image && (
                        <Button type="button" data-appearance-remove onClick={() => void remove()}>
                          Remove custom image
                        </Button>
                      )}
                    </div>
                    <Input
                      ref={fileInput}
                      hidden
                      data-appearance-file
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        event.target.value = ''
                        void upload(file)
                      }}
                    />
                    <p id={`${id}-requirements`} className="text-sm text-text-2">
                      {manualImageRequirements(DEMO_FILE_MIB)}
                    </p>
                  </div>
                </div>
              )}
              <WeeklyPreview preferences={preferences} />
              {preferences.image_source === 'none' && <NoImagePreview mode={preferences.mode} />}
            </div>
          </SettingsGroup>
          <SettingsGroup legend="Roadmap">
            <div className="space-y-4">
              {preferenceSwitch(
                'roadmap_hide_backlog',
                'Hide Backlog in Roadmap',
                'Backlog tasks take no row on the Roadmap.',
              )}
              {preferenceSwitch(
                'roadmap_hide_done',
                'Hide Done in Roadmap',
                'Done tasks take no row on the Roadmap.',
              )}
            </div>
          </SettingsGroup>
          <SettingsGroup legend="Descriptions and comments">
            {preferenceSwitch(
              'collapse_code_blocks',
              'Collapse code blocks',
              'Start with code hidden when reading. Code always stays open while editing.',
            )}
          </SettingsGroup>
        </>
      )}
    </div>
  )
}
