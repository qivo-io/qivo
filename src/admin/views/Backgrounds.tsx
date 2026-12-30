/* The image library and recurring calendar are operator-curated. Imports
   always await review; only approved images appear in the date picker. */
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { Check, ImageIcon, Maximize2 } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LimitedInput, LimitedTextarea } from '@/components/LimitedField'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { HoverTooltip } from '@/components/ui/tooltip'
import { messages, useCurrentLocale, useText } from '@/i18n/text'
import {
  type BackgroundImageBatchProgress,
  type BackgroundImageBatchResult,
  creditsProblem,
  importBackgroundImages,
  prepareBackgroundImage,
} from '@/lib/backgroundImageUpload'
import { canvasDate, watchCanvasDate } from '@/lib/canvasDate'
import { overLimit } from '@/lib/fieldLimits'
import { restoreFocus } from '@/lib/focusVisibility'
import { focusAround, useFocusAfterRender, useFocusWhenGone } from '@/lib/focusWhenGone'
import type { ImageMetadata } from '@/lib/imageMetadata'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { cn } from '@/lib/utils'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { LIMITS } from '../../../convex/lib/limits'
import { panoramaFilename } from '../../../convex/lib/panoramaFilename'
import { calendarMonthForKey } from '../../../convex/lib/panoramaMonths'
import { convex } from '../../lib/convex'
import { fmtBytes } from '../api'
import { BackgroundError, readBackgroundReviewQueue } from '../backgroundReview'
import { BackgroundBoardPreview } from '../components/BackgroundBoardPreview'
import { runAction, sendMutation } from '../convex'
import { adminTimestamp } from '../timestamp'
import { AdminPageHeader, Badge, Loading } from '../ui'

type ImageStatus = 'pending' | 'approved' | 'removed'
type LibraryFilter = ImageStatus | 'all'
type AgentReview = 'approved' | 'declined'
type AgentFilter = AgentReview | 'unreviewed' | 'all'
type BackgroundImage = {
  id: string
  title: string
  location?: string
  filename?: string
  creator: string
  attribution: string
  license: string
  license_url: string
  source_url: string
  width: number
  height: number
  byte_size: number
  preview_byte_size?: number
  status: ImageStatus
  image_url: string | null
  preview_url: string | null
  imported_at: string
  reviewed_at?: string
  review_note?: string
  agent_review?: AgentReview
  agent_review_note?: string
  agent_reviewed_at?: string
  agent_review_id?: string
  agent_reviewer?: string
  requested_day?: string
}

/* The frame owns its dimensions. Absolutely positioned photos cannot use their
   intrinsic width to stretch a card, picker result or calendar row. */
const IMAGE_FRAME = 'relative block aspect-[16/10] overflow-hidden bg-surface-2'
const IMAGE_THUMBNAIL_SIZE = `${IMAGE_FRAME} w-64 max-w-full shrink-0`
const IMAGE_GALLERY_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-4'

type FailureCause = { cause: unknown }
const translate = messages('adminBackgrounds')

function imageNumber(value: number, locale: string) {
  return value.toLocaleString(locale, { useGrouping: locale !== 'en' })
}

function imageDimensions({ width, height }: { width: number; height: number }, locale: string) {
  return { width: imageNumber(width, locale), height: imageNumber(height, locale) }
}

function errorMessage(error: unknown): string {
  if (error instanceof BackgroundError) return translate(error.key)
  if (error instanceof ConvexError) {
    const data = error.data
    if (typeof data === 'object' && data !== null && 'message' in data) {
      if ('code' in data && 'reason' in data) {
        if (data.code === 'rule' && data.reason === 'override_overlap')
          return translate('overrideOverlap')
        if (data.code === 'conflict') {
          if (data.reason === 'override_changed') return translate('overrideChanged')
          if (data.reason === 'calendar_changed') return translate('monthChanged')
          if (data.reason === 'agent_review_changed') return translate('precheckChanged')
          if (data.reason === 'source_file_changed') return translate('sourceFileChanged')
        }
      }
      return String(data.message)
    }
    if (typeof data === 'string') return data
  }
  return error instanceof Error ? error.message : translate('unexpected')
}

/* AdminGate authenticates the vanilla ConvexClient. These local adapters
   subscribe on that same socket; introducing a React provider would create
   a second client and auth lifecycle for a single operator page. */
function useLiveQuery<Q extends FunctionReference<'query'>>(query: Q, args: FunctionArgs<Q>) {
  const name = getFunctionName(query)
  const stableQuery = useMemo(() => query, [name])
  const key = JSON.stringify([name, args])
  const stableArgs = useMemo(() => args, [key])
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{
    key: string
    data?: FunctionReturnType<Q>
    error?: FailureCause
  }>({ key })
  useEffect(() => {
    let active = true
    setState({ key })
    const receiveError = (error: unknown) => {
      if (active) setState({ key, error: { cause: error } })
    }
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = convex.onUpdate(
        stableQuery,
        stableArgs,
        (data) => {
          if (active) setState({ key, data })
        },
        receiveError,
      )
    } catch (error) {
      receiveError(error)
    }
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [stableQuery, stableArgs, key, attempt])
  return {
    data: state.key === key ? state.data : undefined,
    error: state.key === key && state.error ? errorMessage(state.error.cause) : '',
    retry: () => setAttempt((n) => n + 1),
  }
}

function useLiveMutation<M extends FunctionReference<'mutation'>>(mutation: M) {
  const name = getFunctionName(mutation)
  const stableMutation = useMemo(() => mutation, [name])
  return useCallback(
    async (args: FunctionArgs<M>) => {
      const releaseUpdateBlock = beginUpdateBlock()
      try {
        return await sendMutation(stableMutation, args)
      } finally {
        releaseUpdateBlock()
      }
    },
    [stableMutation],
  )
}

function useLiveAction<A extends FunctionReference<'action'>>(action: A) {
  const name = getFunctionName(action)
  const stableAction = useMemo(() => action, [name])
  return useCallback(
    async (args: FunctionArgs<A>) => {
      const releaseUpdateBlock = beginUpdateBlock()
      try {
        return await runAction(stableAction, args)
      } finally {
        releaseUpdateBlock()
      }
    },
    [stableAction],
  )
}

/** Focus props for a dialog opened without a Trigger, which Radix has
    nothing to give focus back to. The dialog notes what had focus as it
    opens and gives focus back there once it has closed, or to
    `focusAfter()` when that has left the page. */
function useReturnFocus(focusAfter?: () => HTMLElement | null) {
  const opener = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: () => {
      if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      restoreFocus(
        opener.current?.isConnected && !opener.current.matches(':disabled')
          ? opener.current
          : focusAfter?.(),
      )
    },
  }
}

function Failure({ message, retry }: { message: string; retry?: () => void }) {
  const t = useText('adminBackgrounds')
  return (
    <div role="alert" className="rounded-md border border-danger/40 bg-danger-soft p-3 text-sm">
      <p className="break-words text-danger">{message}</p>
      {retry && (
        <Button type="button" className="mt-2" onClick={retry}>
          {t('tryAgain')}
        </Button>
      )}
    </div>
  )
}

function Photo({
  image,
  className = '',
}: {
  image: Pick<BackgroundImage, 'preview_url' | 'title'>
  className?: string
}) {
  const t = useText('adminBackgrounds')
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [image.preview_url])
  return image.preview_url && !failed ? (
    <img
      src={image.preview_url}
      alt={image.title}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn('absolute inset-0 block h-full w-full object-cover', className)}
    />
  ) : (
    <div
      className={cn(
        'absolute inset-0 flex h-full w-full items-center justify-center gap-2 bg-surface-2 p-4 text-sm text-text-2',
        className,
      )}
    >
      <ImageIcon className="size-5 shrink-0" aria-hidden="true" />
      <span>{t('previewUnavailable')}</span>
    </div>
  )
}

function Credit({ image, compact = false }: { image: BackgroundImage; compact?: boolean }) {
  const t = useText('adminBackgrounds')
  return (
    <div className="space-y-1 text-xs text-text-2">
      {image.location?.trim() && <p className="break-words">{image.location.trim()}</p>}
      <HoverTooltip content={compact ? image.creator : undefined}>
        <p className={cn('break-words', compact && 'line-clamp-2')}>
          {compact ? image.creator : image.attribution || image.creator}
        </p>
      </HoverTooltip>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {image.source_url && (
          <a
            href={image.source_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-text-1 underline underline-offset-4"
          >
            {t('source')}
          </a>
        )}
        {image.license_url ? (
          <a
            href={image.license_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-text-1 underline underline-offset-4"
          >
            {image.license}
          </a>
        ) : image.license && image.license !== 'Permission confirmed by uploader' ? (
          <span>{image.license}</span>
        ) : null}
      </div>
    </div>
  )
}

function ImageFileDetails({ image }: { image: BackgroundImage }) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const [decoded, setDecoded] = useState<{ url: string; width: number; height: number } | null>(
    null,
  )
  useEffect(() => {
    const url = image.preview_url
    if (!url) return
    const preview = new Image()
    // This shares the displayed thumbnail's cached file and measures the
    // actual oriented derivative, including images uploaded before these details.
    preview.onload = () =>
      setDecoded({ url, width: preview.naturalWidth, height: preview.naturalHeight })
    preview.onerror = () => setDecoded({ url, width: 0, height: 0 })
    preview.src = url
    return () => {
      preview.onload = null
      preview.onerror = null
    }
  }, [image.preview_url])
  const preview = decoded?.url === image.preview_url ? decoded : null
  return (
    <span className="block space-y-1">
      <span data-image-file-info="original" className="block">
        {t('originalDetails', {
          ...imageDimensions(image, locale),
          size: fmtBytes(image.byte_size),
        })}
      </span>
      <span
        data-image-file-info="preview"
        data-loading={image.preview_url && !preview ? '' : undefined}
        className="block"
      >
        {preview?.width && preview.height && image.preview_byte_size
          ? t('previewDetails', {
              ...imageDimensions(preview, locale),
              size: fmtBytes(image.preview_byte_size),
            })
          : image.preview_url && !preview
            ? t('loadingDetails')
            : t('previewUnavailable')}
      </span>
    </span>
  )
}

function ImageMetadataRows({
  image,
}: {
  image: Pick<BackgroundImage, 'title' | 'location' | 'creator'>
}) {
  return (
    <span className="block min-w-0 space-y-1 text-left whitespace-normal [overflow-wrap:anywhere]">
      {(['title', 'location', 'creator'] as const).map((field) => {
        const value = image[field]?.trim()
        return value ? (
          <span
            key={field}
            data-image-metadata={field}
            className={cn('block', field === 'title' ? 'text-text-1' : 'text-text-2')}
          >
            {value}
          </span>
        ) : null
      })}
    </span>
  )
}

/* Once closed, it gives focus back to the button that opened it, or to
   `focusAfter()` when an approval took that button away. */
function ImagePreview({
  image: initialImage,
  agentFilter = 'all',
  close,
  focusAfter,
}: {
  image: BackgroundImage
  agentFilter?: AgentFilter
  close: () => void
  focusAfter?: () => HTMLElement | null
}) {
  const t = useText('adminBackgrounds')
  const returnFocus = useReturnFocus(focusAfter)
  const [selectedImage, setSelectedImage] = useState(initialImage)
  // An open modal follows asynchronous preview generation and backfills too.
  const {
    data,
    error: queryError,
    retry,
  } = useLiveQuery(api.panoramaCuration.libraryImage, {
    id: selectedImage.id,
  })
  const image = data === undefined ? selectedImage : data || { ...selectedImage, preview_url: null }
  const approve = useLiveMutation(api.panoramaImages.approve)
  const approveButton = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const operation = useRef(false)
  const [error, setError] = useState<FailureCause | null>(null)
  const [notice, setNotice] = useState<
    { title: string } | 'queueEmpty' | 'filteredQueueEmpty' | null
  >(null)
  const [approvedId, setApprovedId] = useState<string | null>(null)
  const [nextFailed, setNextFailed] = useState(false)
  useUpdateBlocker(busy)
  const imageLoaded = data !== undefined
  useEffect(() => {
    if (notice && !busy && imageLoaded) approveButton.current?.focus()
  }, [selectedImage.id, notice, busy, imageLoaded])

  const showNextPending = async (reviewedId: string) => {
    setNextFailed(false)
    try {
      // The pending index starts at the oldest remaining image. Querying after
      // approval also crosses library pages and keeps the selected precheck filter.
      const pending = await readBackgroundReviewQueue<
        FunctionReturnType<typeof api.panoramaImages.library>
      >((receive, fail) =>
        convex.onUpdate(
          api.panoramaImages.library,
          {
            status: 'pending',
            ...(agentFilter !== 'all' ? { agent_review: agentFilter } : {}),
          },
          receive,
          fail,
        ),
      )
      const next = pending.images.find((candidate) => candidate.id !== reviewedId)
      if (next) {
        setSelectedImage(next)
        setApprovedId(null)
        setNotice({ title: next.title })
      } else {
        setNotice(agentFilter === 'all' ? 'queueEmpty' : 'filteredQueueEmpty')
      }
    } catch (error) {
      setNextFailed(true)
      setError({ cause: error })
    }
  }

  const approveAndNext = async () => {
    if (operation.current) return
    operation.current = true
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await approve({ id: image.id, expected_agent_review_id: image.agent_review_id ?? null })
      setApprovedId(image.id)
      setSelectedImage({ ...image, status: 'approved' })
      await showNextPending(image.id)
    } catch (error) {
      setError({ cause: error })
    } finally {
      operation.current = false
      setBusy(false)
    }
  }

  const retryNext = async () => {
    if (operation.current || !approvedId) return
    operation.current = true
    setBusy(true)
    setError(null)
    try {
      await showNextPending(approvedId)
    } finally {
      operation.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !operation.current) close()
      }}
    >
      <DialogContent
        {...returnFocus}
        data-image-review-preview={image.id}
        aria-busy={busy}
        showCloseButton={!busy}
        className="max-h-[95dvh] w-[calc(100%-2rem)] max-w-[1100px] grid-cols-[minmax(0,1fr)] overflow-x-hidden overflow-y-auto"
      >
        <DialogHeader className="min-w-0 pr-7">
          <DialogTitle className="leading-snug [overflow-wrap:anywhere]">{image.title}</DialogTitle>
          <DialogDescription>
            <ImageFileDetails image={image} />
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="board">
          <TabsList
            aria-label={t('previewMode')}
            className="max-w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto"
          >
            <TabsTrigger data-image-preview-mode="board" value="board">
              {t('boardPreview')}
            </TabsTrigger>
            <TabsTrigger data-image-preview-mode="photo" value="photo">
              {t('imageOnly')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="board">
            <BackgroundBoardPreview image={image} />
            <p className="mt-2 text-xs text-text-2">{t('boardHint')}</p>
          </TabsContent>
          <TabsContent value="photo" data-image-preview-panel="photo">
            <div className="relative h-[min(60dvh,650px)] overflow-hidden rounded-lg bg-surface-2">
              <Photo image={image} className="object-contain" />
            </div>
          </TabsContent>
        </Tabs>
        <Credit image={image} />
        <AgentPrecheck
          review={image.agent_review}
          note={image.agent_review_note}
          reviewer={image.agent_reviewer}
          reviewedAt={image.agent_reviewed_at}
        />
        {queryError && <Failure message={queryError} retry={retry} />}
        {error && (
          <Failure
            message={
              nextFailed
                ? t('nextFailed', { error: errorMessage(error.cause) })
                : errorMessage(error.cause)
            }
          />
        )}
        {notice && (
          <p role="status" data-image-review-notice className="text-sm text-text-2">
            {typeof notice === 'string' ? t(notice) : t('reviewing', { title: notice.title })}
          </p>
        )}
        <DialogFooter>
          {image.preview_url && (
            <Button asChild>
              <a
                data-image-open-preview
                href={image.preview_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('openPreview')}
              </a>
            </Button>
          )}
          {image.status === 'pending' && approvedId !== image.id && (
            <Button
              ref={approveButton}
              type="button"
              data-image-preview-approve={image.id}
              variant="primary"
              disabled={busy || data === undefined || data === null || !!queryError}
              onClick={() => void approveAndNext()}
            >
              {busy ? t('approving') : t('approveNext')}
            </Button>
          )}
          {nextFailed && (
            <Button type="button" disabled={busy} onClick={() => void retryNext()}>
              {busy ? t('loadingNext') : t('retryNext')}
            </Button>
          )}
          <Button type="button" data-image-preview-close disabled={busy} onClick={close}>
            {t('close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function Backgrounds() {
  const t = useText('adminBackgrounds')
  return (
    <div data-background-images>
      <AdminPageHeader title={t('backgroundImages')} description={t('description')} />
      <LibrarySummary />
      <DefaultBackground />
      <Tabs defaultValue="library" className="mt-6 gap-6">
        <TabsList
          aria-label={t('management')}
          className="max-w-full flex-wrap justify-start gap-1 border border-border bg-surface-1 group-data-[orientation=horizontal]/tabs:h-auto"
        >
          <TabsTrigger data-background-tab="library" value="library" className="px-4 text-text-2">
            {t('library')}
          </TabsTrigger>
          <TabsTrigger data-background-tab="calendar" value="calendar" className="px-4 text-text-2">
            {t('calendar')}
          </TabsTrigger>
          <TabsTrigger
            data-background-tab="submissions"
            value="submissions"
            className="px-4 text-text-2"
          >
            {t('submissions')}
          </TabsTrigger>
          <TabsTrigger data-background-tab="access" value="access" className="px-4 text-text-2">
            {t('agentAccess')}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="library">
          <Library />
        </TabsContent>
        <TabsContent value="calendar">
          <ImageCalendar />
        </TabsContent>
        <TabsContent value="submissions">
          <AgentSubmissions />
        </TabsContent>
        <TabsContent value="access">
          <AgentAccess />
        </TabsContent>
      </Tabs>
    </div>
  )
}

function DefaultBackground() {
  const t = useText('adminBackgrounds')
  const { data, error, retry } = useLiveQuery(api.panoramaImages.calendar, { monthly: true })
  const [editing, setEditing] = useState(false)
  const [preview, setPreview] = useState(false)
  if (error)
    return (
      <div className="mt-6">
        <Failure message={error} retry={retry} />
      </div>
    )
  if (!data) return null
  const current = data.default_image
  return (
    <Card className="mt-6 gap-3 p-5" data-default-background>
      <div className="flex flex-wrap items-start gap-5">
        {current && (
          <Button
            type="button"
            variant="unstyled"
            className={cn(IMAGE_THUMBNAIL_SIZE, 'shrink-0 overflow-hidden rounded-md')}
            aria-label={t('previewDefault', { title: current.title })}
            onClick={() => setPreview(true)}
          >
            <Photo image={current} />
          </Button>
        )}
        {!current && (
          <div className="grid aspect-[16/10] w-64 max-w-full shrink-0 place-items-center rounded-lg border border-dashed border-border bg-surface-2 p-4 text-center text-sm text-text-2">
            {t('noSelection')}
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-text-2">
            {t('canvasFallback')}
          </p>
          <h2 className="text-md font-semibold">{t('defaultBackground')}</h2>
          <p className="mt-1 text-sm text-text-2">
            {current?.title || (data.default_image_id ? t('defaultUnavailable') : t('noDefault'))}
          </p>
          <p className="mt-1 text-sm text-text-2">{t('defaultHint')}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button
            type="button"
            data-default-background-edit
            onClick={() => setEditing(true)}
            disabled={!data.default_image_id && data.approved_images.length === 0}
          >
            {current ? t('changeDefault') : t('chooseDefault')}
          </Button>
        </div>
      </div>
      {editing && (
        <DateAssignment
          current={current}
          currentId={data.default_image_id}
          images={data.approved_images}
          close={() => setEditing(false)}
        />
      )}
      {preview && current && <ImagePreview image={current} close={() => setPreview(false)} />}
    </Card>
  )
}

function LibrarySummary() {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const { data, error, retry } = useLiveQuery(api.panoramaImages.summary, {})
  if (error) return <Failure message={error} retry={retry} />
  if (!data) return <Loading />
  return (
    <Card className="gap-6 p-5" data-image-summary>
      <dl className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        {(
          [
            ['pending', data.pending],
            ['approved', data.approved],
            ['removed', data.removed],
            ['inLibrary', data.total],
          ] as const
        ).map(([label, count]) => (
          <div key={label}>
            <dt className="text-sm text-text-2">{t(label)}</dt>
            <dd className="mt-1 text-xl font-semibold text-text-1">
              {count.toLocaleString(locale)}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

function Library() {
  const t = useText('adminBackgrounds')
  const [filter, setFilter] = useState<LibraryFilter>('pending')
  const [agentFilter, setAgentFilter] = useState<AgentFilter>('all')
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined])
  const [page, setPage] = useState(0)
  const [preview, setPreview] = useState<BackgroundImage | null>(null)
  const { data, error, retry } = useLiveQuery(api.panoramaImages.library, {
    ...(filter !== 'all' ? { status: filter } : {}),
    ...(agentFilter !== 'all' ? { agent_review: agentFilter } : {}),
    ...(cursors[page] ? { cursor: cursors[page] } : {}),
  })
  const empty = useRef<HTMLHeadingElement>(null)
  const statusFilter = useRef<HTMLSelectElement>(null)
  /** Where focus goes once an approval or a removal may have taken card
      `id` off a list of one status, read as the action starts: `control`
      in the card now in its place, or that card's preview when it has
      none, else in the one before it, else the empty list's heading or
      the Status filter. The list's own cards carry data-library-image,
      because Selected image above can show one of them again. */
  const around = (id: string, control = 'button') =>
    focusAround(
      'data-library-image',
      id,
      (card) =>
        card.querySelector<HTMLElement>(`${control}:not(:disabled)`) ??
        card.querySelector('button'),
      () => empty.current ?? statusFilter.current,
    )
  // for the preview, once an approval in it took its opener away
  const previewFocus = useRef<() => HTMLElement | null>(() => null)
  // the card whose own Approve or Remove image runs, and where focus goes
  // once the card has left the list, until it leaves, its write is refused,
  // or its write landed with the card still listed, as in All images. The
  // list without it can come in the same render as the press. Focus that
  // the card left nowhere then moves.
  const [acted, setActed] = useState<{
    id: string
    focus: () => HTMLElement | null
    landed?: boolean
  } | null>(null)
  useLayoutEffect(() => {
    if (!acted) return
    if (data?.images.some((image) => image.id === acted.id)) {
      if (acted.landed) setActed(null)
      return
    }
    setActed(null)
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) return
    restoreFocus(acted.focus())
  }, [acted, data])
  return (
    <div className="space-y-6">
      <ManualImageUpload />
      <div
        data-library-filters
        className="flex flex-wrap items-end justify-between gap-4 rounded-lg border border-border bg-surface-1 p-4"
      >
        <div className="min-w-0">
          <h2 className="text-md font-semibold">{t('reviewQueue')}</h2>
          <p className="mt-1 text-sm text-text-2">{t('queueHint')}</p>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="background-status">{t('status')}</Label>
            <NativeSelect
              ref={statusFilter}
              id="background-status"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as LibraryFilter)
                setPage(0)
                setCursors([undefined])
              }}
              className="w-full min-w-44 bg-surface-1"
            >
              <option value="pending">{t('pending')}</option>
              <option value="approved">{t('approved')}</option>
              <option value="removed">{t('removed')}</option>
              <option value="all">{t('allImages')}</option>
            </NativeSelect>
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="background-precheck">{t('agentPrecheck')}</Label>
            <NativeSelect
              id="background-precheck"
              value={agentFilter}
              onChange={(e) => {
                setAgentFilter(e.target.value as AgentFilter)
                setPage(0)
                setCursors([undefined])
              }}
              className="w-full min-w-44 bg-surface-1"
            >
              <option value="all">{t('allPrechecks')}</option>
              <option value="unreviewed">{t('unreviewed')}</option>
              <option value="approved">{t('agentApproved')}</option>
              <option value="declined">{t('agentDeclined')}</option>
            </NativeSelect>
          </div>
        </div>
      </div>
      {error ? (
        <Failure message={error} retry={retry} />
      ) : !data ? (
        <Loading />
      ) : data.images.length === 0 ? (
        <Card className="items-center gap-2 px-5 py-10 text-center">
          <ImageIcon className="mb-1 size-7 text-text-2" aria-hidden="true" />
          <h2 data-library-empty ref={empty} tabIndex={-1} className="text-md font-semibold">
            {agentFilter !== 'all'
              ? t('noMatches')
              : page > 0
                ? t('emptyPage')
                : filter === 'pending'
                  ? t('noPending')
                  : filter === 'all'
                    ? t('emptyLibrary')
                    : t(filter === 'approved' ? 'noApproved' : 'noRemoved')}
          </h2>
        </Card>
      ) : (
        <div className={cn(IMAGE_GALLERY_GRID, 'items-start')}>
          {data.images.map((image) => (
            <ImageCard
              key={image.id}
              image={image}
              inLibrary
              preview={() => {
                previewFocus.current = around(image.id)
                setPreview(image)
              }}
              acting={(action) => {
                if (action === 'landed')
                  setActed((last) => (last?.id === image.id ? { ...last, landed: true } : last))
                else if (action)
                  setActed({ id: image.id, focus: around(image.id, `[data-image-${action}]`) })
                else setActed((last) => (last?.id === image.id ? null : last))
              }}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-6">
        <p className="text-sm text-text-2">
          {data
            ? t('imagePage', { page: page + 1, count: data.images.length })
            : t('page', { page: page + 1 })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={page === 0} onClick={() => setPage((n) => n - 1)}>
            {t('previous')}
          </Button>
          <Button
            type="button"
            disabled={!data || data.isDone || !data.continueCursor}
            onClick={() => {
              if (!data?.continueCursor) return
              setCursors((prev) => [...prev.slice(0, page + 1), data.continueCursor])
              setPage((n) => n + 1)
            }}
          >
            {t('next')}
          </Button>
        </div>
      </div>
      {preview && (
        <ImagePreview
          image={preview}
          agentFilter={agentFilter}
          close={() => setPreview(null)}
          focusAfter={() => previewFocus.current()}
        />
      )}
    </div>
  )
}

function ManualImageUpload() {
  const t = useText('adminBackgrounds')
  const [imageId, setImageId] = useState<string | null>(null)
  const [notice, setNotice] = useState<'alreadyAdded' | 'added' | null>(null)
  const [batchResult, setBatchResult] = useState<BackgroundImageBatchResult | null>(null)
  const [formVersion, setFormVersion] = useState(0)
  return (
    <Card data-manual-image-add className="gap-6 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-md font-semibold">{t('uploadImages')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-text-2">{t('uploadHint')}</p>
        </div>
        <Badge kind="muted">{t('manualUpload')}</Badge>
      </div>
      <ImageUpload
        key={formVersion}
        target={{
          added: (image, reused) => {
            setBatchResult(null)
            setImageId(image.id)
            setNotice(reused ? 'alreadyAdded' : 'added')
          },
          batchAdded: (result) => {
            setImageId(null)
            setNotice(null)
            setBatchResult(result)
          },
        }}
        cancel={() => setFormVersion((version) => version + 1)}
      />
      {notice && (
        <p role="status" className="text-sm text-text-1">
          {t(notice)}
        </p>
      )}
      {batchResult && (
        <div
          role="status"
          data-manual-image-batch-result
          className="space-y-2 rounded-md border border-border bg-surface-2 p-3 text-sm"
        >
          <p>
            {t('batchAdded', { count: batchResult.added })}
            {batchResult.reused > 0 && <> {t('batchReused', { count: batchResult.reused })}</>}
          </p>
          {batchResult.missingMetadata.length > 0 && (
            <div>
              <p>{t('batchSkipped', { count: batchResult.missingMetadata.length })}</p>
              <details className="mt-2">
                <summary className="cursor-pointer">{t('skippedImages')}</summary>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {Array.from(new Set(batchResult.missingMetadata)).map((name) => (
                    <li key={name} className="break-words">
                      {name}
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}
          {batchResult.failed.length > 0 && (
            <div>
              <p>{t('batchFailed', { count: batchResult.failed.length })}</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {Array.from(
                  new Set(
                    batchResult.failed.map(({ name, message }) =>
                      t('fileError', { name, message }),
                    ),
                  ),
                ).map((failure) => (
                  <li key={failure} className="break-words">
                    {failure}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {imageId && (
        <ManualImageResult
          key={imageId}
          id={imageId}
          dismiss={() => {
            setImageId(null)
            setNotice(null)
          }}
        />
      )}
    </Card>
  )
}

function ManualImageResult({ id, dismiss }: { id: string; dismiss: () => void }) {
  const t = useText('adminBackgrounds')
  const { data, error, retry } = useLiveQuery(api.panoramaCuration.libraryImage, { id })
  const [preview, setPreview] = useState(false)
  if (error) return <Failure message={error} retry={retry} />
  if (data === undefined) return <Loading />
  return (
    <div data-manual-image-result className="space-y-6 border-t border-border pt-6">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-md font-semibold">{t('selectedImage')}</h3>
        <Button type="button" onClick={dismiss}>
          {t('dismiss')}
        </Button>
      </div>
      {data ? (
        <div className="max-w-md">
          <ImageCard image={data} preview={() => setPreview(true)} />
        </div>
      ) : (
        <p className="text-sm text-text-2">{t('unavailable')}</p>
      )}
      {preview && data && <ImagePreview image={data} close={() => setPreview(false)} />}
    </div>
  )
}

/* `acting` hears that the card's own Approve or Remove image starts,
   'landed' once its write has, and null when its write is refused. `inLibrary` marks a card of the Library's
   list with data-library-image. */
function ImageCard({
  image,
  preview,
  acting,
  inLibrary = false,
}: {
  image: BackgroundImage
  preview: () => void
  acting?: (action: 'approve' | 'remove' | 'landed' | null) => void
  inLibrary?: boolean
}) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const removeNoteId = useId()
  const approve = useLiveMutation(api.panoramaImages.approve)
  const remove = useLiveMutation(api.panoramaImages.remove)
  const [removing, setRemoving] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FailureCause | null>(null)
  useUpdateBlocker(removing || busy)
  const previewButton = useRef<HTMLButtonElement>(null)
  const approveButton = useRef<HTMLButtonElement>(null)
  const removeButton = useRef<HTMLButtonElement>(null)
  const noteField = useRef<HTMLTextAreaElement>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)
  const focusAfterRender = useFocusAfterRender()
  // Remove swaps its button for the confirm panel, and Cancel swaps it
  // back. Focus that the swap left nowhere goes along.
  useFocusWhenGone(!removing, () => noteField.current)
  useFocusWhenGone(removing, () => removeButton.current)
  // A write disables its button, which a browser can take focus off, and a
  // refused write leaves the button in place
  useFocusWhenGone(busy, () => (removing ? confirmButton.current : approveButton.current))
  const perform = async (action: 'approve' | 'remove') => {
    acting?.(action)
    setBusy(true)
    setError(null)
    try {
      if (action === 'approve')
        await approve({ id: image.id, expected_agent_review_id: image.agent_review_id ?? null })
      else await remove({ id: image.id, ...(note.trim() ? { note: note.trim() } : {}) })
      setRemoving(false)
      // An approval or a removal that keeps the card, as All images and
      // Selected image do, takes away the button pressed. Focus it left
      // nowhere goes to the card's preview. Another operator's change of
      // the status moves nothing.
      focusAfterRender(() => previewButton.current)
      acting?.('landed')
    } catch (error) {
      setError({ cause: error })
      acting?.(null)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card
      data-background-image={image.id}
      data-library-image={inLibrary ? image.id : undefined}
      className="min-w-0 gap-0 overflow-hidden py-0"
    >
      <Button
        ref={previewButton}
        data-image-preview={image.id}
        type="button"
        variant="unstyled"
        onClick={preview}
        aria-label={t('preview', { title: image.title })}
        className={cn(
          IMAGE_FRAME,
          'group w-full text-left focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-ring',
        )}
      >
        <Photo image={image} />
        <span className="absolute right-2 bottom-2 rounded-md border border-white/20 bg-black/80 p-2 text-white">
          <Maximize2 className="size-4" aria-hidden="true" />
        </span>
      </Button>
      <div className="space-y-2 p-5">
        <div>
          <Badge
            kind={
              image.status === 'removed'
                ? 'danger'
                : image.status === 'approved'
                  ? 'accent'
                  : 'muted'
            }
          >
            {t(image.status)}
          </Badge>
          <h2 className="mt-2 break-words text-md leading-snug font-semibold">{image.title}</h2>
        </div>
        <Credit image={image} compact />
        <AgentPrecheck
          review={image.agent_review}
          note={image.agent_review_note}
          reviewer={image.agent_reviewer}
          reviewedAt={image.agent_reviewed_at}
        />
        {image.requested_day && (
          <p className="text-sm text-text-2">
            {t('suggestedMonth', { month: displayMonth(image.requested_day, locale) })}
          </p>
        )}
        <p className="text-sm text-text-2">
          <ImageFileDetails image={image} />
        </p>
        {image.review_note && (
          <p className="break-words text-sm text-text-2">
            {t('reviewNote', { note: image.review_note })}
          </p>
        )}
        {error && <Failure message={errorMessage(error.cause)} />}
        {image.status !== 'removed' &&
          (removing ? (
            <div className="space-y-2 rounded-md border border-danger/40 bg-danger-soft p-5">
              <p className="text-sm text-text-1">{t('removePrompt')}</p>
              <div className="space-y-2">
                <Label htmlFor={removeNoteId}>{t('optionalReason')}</Label>
                <LimitedTextarea
                  ref={noteField}
                  id={removeNoteId}
                  limit={LIMITS.imageRemoveNote}
                  value={note}
                  disabled={busy}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  className="bg-surface-1 text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  ref={confirmButton}
                  type="button"
                  data-image-remove-confirm={image.id}
                  variant="destructive"
                  className="border-red-700 bg-red-700 text-white hover:bg-red-800"
                  disabled={busy || overLimit(LIMITS.imageRemoveNote, note)}
                  onClick={() => void perform('remove')}
                >
                  {busy ? t('removing') : t('removeImage')}
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setRemoving(false)
                    setError(null)
                  }}
                >
                  {t('cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2 border-t border-border pt-6">
              {image.status === 'pending' && (
                <Button
                  ref={approveButton}
                  type="button"
                  data-image-approve={image.id}
                  variant="primary"
                  className="border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700"
                  disabled={busy}
                  onClick={() => void perform('approve')}
                >
                  {busy ? t('approving') : t('approve')}
                </Button>
              )}
              <Button
                ref={removeButton}
                type="button"
                data-image-remove={image.id}
                disabled={busy}
                className="text-danger"
                onClick={() => setRemoving(true)}
              >
                {t('remove')}
              </Button>
            </div>
          ))}
      </div>
    </Card>
  )
}

function displayMonth(day: string, locale: string) {
  const month = calendarMonthForKey(day).slice(1)
  return new Date(`2026-${month}-01T00:00:00Z`).toLocaleString(locale, {
    month: 'long',
    timeZone: 'UTC',
  })
}

function AgentPrecheck({
  review,
  note,
  reviewer,
  reviewedAt,
}: {
  review?: AgentReview
  note?: string
  reviewer?: string
  reviewedAt?: string
}) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const date = reviewedAt ? adminTimestamp(reviewedAt, locale) : ''
  if (!review) return <p className="text-sm text-text-2">{t('unreviewed')}</p>
  return (
    <details className="rounded-md border border-border px-2.5 py-2 text-sm">
      <summary className="cursor-pointer text-text-2">
        {t(review === 'approved' ? 'approvedPrecheck' : 'declinedPrecheck')}
      </summary>
      <div className="mt-2 space-y-1 text-text-2">
        <p className="break-words text-text-1">{note || t('noNote')}</p>
        {(reviewer || reviewedAt) && (
          <p>
            {reviewer
              ? date
                ? t('reviewedAt', { name: reviewer, date })
                : t('reviewer', { name: reviewer })
              : date}
          </p>
        )}
      </div>
    </details>
  )
}

type CurationKey = {
  id: string
  name: string
  key_prefix: string
  created_at: string
  last_used_at?: string
  revoked_at?: string
  expires_at: string
}

function AgentAccess() {
  const t = useText('adminBackgrounds')
  const { data, error, retry } = useLiveQuery(api.panoramaCuration.keys, {})
  const mint = useLiveMutation(api.panoramaCuration.mintKey)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<FailureCause | null>(null)
  const [revealed, setRevealed] = useState<{ secret: string; name: string } | null>(null)
  useUpdateBlocker(!!name || busy || !!revealed)
  const endpoint = `${String(import.meta.env.VITE_CONVEX_SITE_URL || '').replace(/\/+$/, '')}/v1/curation`
  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || revealed || !name.trim()) return
    setBusy(true)
    setFailure(null)
    try {
      const result = await mint({ name: name.trim() })
      // Plaintext lives only in this mounted reveal. Never cache it or include
      // it in an example, URL, toast, log, or persisted preference.
      setRevealed({ secret: result.secret, name: name.trim() })
      setName('')
    } catch (error) {
      setFailure({ cause: error })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-curation-access className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-surface-1 p-4">
        <div className="min-w-0">
          <h2 className="text-md font-semibold">{t('agentAccess')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-text-2">{t('accessHint')}</p>
        </div>
        <Badge kind="muted">{t('controlled')}</Badge>
      </div>
      <Card className="gap-2 p-5">
        <h2 className="text-md font-semibold">{t('accessKeys')}</h2>
        <p className="max-w-3xl text-sm text-text-2">{t('keysHint')}</p>
        <form onSubmit={(event) => void create(event)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-64 space-y-2">
            <Label htmlFor="curation-key-name">{t('agentName')}</Label>
            <LimitedInput
              id="curation-key-name"
              limit={LIMITS.curationKeyName}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy || !!revealed}
              className="bg-surface-1"
            />
          </div>
          <Button
            type="submit"
            data-curation-mint
            variant="primary"
            className="border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700"
            disabled={busy || !!revealed || !name.trim() || overLimit(LIMITS.curationKeyName, name)}
          >
            {busy ? t('creating') : t('createKey')}
          </Button>
        </form>
        {failure && <Failure message={errorMessage(failure.cause)} />}
        {revealed && (
          <CurationSecret
            secret={revealed.secret}
            name={revealed.name}
            done={() => setRevealed(null)}
          />
        )}
      </Card>
      {error ? (
        <Failure message={error} retry={retry} />
      ) : !data ? (
        <Loading />
      ) : data.length === 0 ? (
        <Card className="gap-2 p-5">
          <h3 className="text-md font-semibold">{t('noKeys')}</h3>
        </Card>
      ) : (
        <div className="space-y-3">
          {data.map((key) => (
            <CurationKeyRow key={key.id} item={key} />
          ))}
        </div>
      )}
      <Card className="gap-2 p-5">
        <h2 className="text-md font-semibold">{t('connectAgent')}</h2>
        <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 p-3 text-sm text-text-1">
          <code>{`POST ${endpoint}/submissions\nAuthorization: Bearer YOUR_KEY\nContent-Type: application/json\n\n${JSON.stringify({ url: 'https://unsplash.com/photos/PHOTO_ID', date: 'M12' }, null, 2)}`}</code>
        </pre>
        <p className="text-sm text-text-2">{t('urlHint')}</p>
      </Card>
    </div>
  )
}

function CurationSecret({
  secret,
  name,
  done,
}: {
  secret: string
  name: string
  done: () => void
}) {
  const t = useText('adminBackgrounds')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<'clipboardFailed' | 'clipboardUnavailable' | null>(null)
  return (
    <div
      data-curation-secret
      className="space-y-6 rounded-md border border-border-strong bg-surface-2 p-5"
    >
      <div>
        <h3 className="text-md font-semibold">{t('accessKeyFor', { name })}</h3>
        <p className="mt-2 text-sm text-text-2">{t('copyHint')}</p>
      </div>
      <code className="block select-all break-all rounded-md bg-surface-1 p-3 text-sm text-text-1">
        {secret}
      </code>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          data-curation-copy
          onClick={() => {
            setError(null)
            if (!navigator.clipboard?.writeText) {
              setError('clipboardUnavailable')
              return
            }
            void navigator.clipboard
              .writeText(secret)
              .then(() => setCopied(true))
              .catch(() => setError('clipboardFailed'))
          }}
        >
          {copied ? t('copied') : t('copyKey')}
        </Button>
        <Button type="button" data-curation-secret-done onClick={done}>
          {t('done')}
        </Button>
      </div>
      {error && <Failure message={t(error)} />}
    </div>
  )
}

function CurationKeyRow({ item }: { item: CurationKey }) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const revoke = useLiveMutation(api.panoramaCuration.revokeKey)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FailureCause | null>(null)
  useUpdateBlocker(armed || busy)
  // oxlint-disable-next-line react/purity -- a key past its expiry shows as expired at the next render
  const expired = new Date(item.expires_at).getTime() <= Date.now()
  const active = !item.revoked_at && !expired
  return (
    <Card data-curation-key={item.id} className="gap-2 p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-md font-semibold">{item.name}</h3>
          <p className="mt-2 break-all font-mono text-xs text-text-2">{item.key_prefix}</p>
        </div>
        <Badge kind={active ? 'muted' : 'danger'}>
          {item.revoked_at ? t('revoked') : expired ? t('expired') : t('active')}
        </Badge>
      </div>
      <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-text-2">{t('created')}</dt>
          <dd>{adminTimestamp(item.created_at, locale)}</dd>
        </div>
        <div>
          <dt className="text-text-2">{t('lastUsed')}</dt>
          <dd>{item.last_used_at ? adminTimestamp(item.last_used_at, locale) : t('neverUsed')}</dd>
        </div>
        <div>
          <dt className="text-text-2">{t('expires')}</dt>
          <dd>{adminTimestamp(item.expires_at, locale)}</dd>
        </div>
      </dl>
      {error && <Failure message={errorMessage(error.cause)} />}
      {active &&
        (armed ? (
          <div className="space-y-2 rounded-md border border-danger/40 bg-danger-soft p-5">
            <p className="text-sm">{t('revokePrompt', { name: item.name })}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                data-curation-revoke-confirm={item.id}
                variant="destructive"
                className="border-red-700 bg-red-700 text-white hover:bg-red-800"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  setError(null)
                  void revoke({ id: item.id })
                    .then(() => setArmed(false))
                    .catch((error) => setError({ cause: error }))
                    .finally(() => setBusy(false))
                }}
              >
                {busy ? t('revoking') : t('revokeKey')}
              </Button>
              <Button type="button" disabled={busy} onClick={() => setArmed(false)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button
              type="button"
              data-curation-revoke={item.id}
              className="text-danger"
              onClick={() => setArmed(true)}
            >
              {t('revokeAccess')}
            </Button>
          </div>
        ))}
    </Card>
  )
}

type Submission = {
  id: string
  source_url: string
  day: string
  title?: string
  creator?: string
  reason?: string
  status: 'needs_file' | 'pending' | 'accepted' | 'declined'
  submitted_at: string
  submitted_by: string
  agent_review?: AgentReview
  agent_review_note?: string
  agent_review_id?: string
  agent_reviewed_at?: string
  agent_reviewer?: string
  image_id?: string
  image_url?: string | null
  preview_url?: string | null
  existing_image_id: string | null
  existing_image_title: string | null
  review_note?: string
}
const SUBMISSION_STATUS = {
  needs_file: 'needsFile',
  pending: 'pendingHuman',
  accepted: 'accepted',
  declined: 'declined',
} as const

function AgentSubmissions() {
  const t = useText('adminBackgrounds')
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined])
  const [page, setPage] = useState(0)
  const [failure, setFailure] = useState<FailureCause | null>(null)
  const proposals = useLiveQuery(
    api.panoramaCuration.submissions,
    cursors[page] ? { cursor: cursors[page] } : {},
  )
  const calendar = useLiveQuery(api.panoramaImages.calendar, { monthly: true })
  const { data, error, retry } = proposals
  return (
    <div data-curation-submissions className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-surface-1 p-4">
        <div className="min-w-0">
          <h2 className="text-md font-semibold">{t('submissions')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-text-2">{t('submissionsHint')}</p>
        </div>
        <Badge kind="muted">{t('approvalRequired')}</Badge>
      </div>
      {failure && <Failure message={errorMessage(failure.cause)} />}
      {calendar.error && <Failure message={calendar.error} retry={calendar.retry} />}
      {error ? (
        <Failure message={error} retry={retry} />
      ) : !data ? (
        <Loading />
      ) : data.submissions.length === 0 ? (
        <Card className="gap-2 p-5">
          <h2 className="text-md font-semibold">
            {page ? t('emptySubmissionsPage') : t('noSubmissions')}
          </h2>
        </Card>
      ) : (
        <div className="space-y-6">
          {data.submissions.map((submission) => (
            <SubmissionCard
              key={submission.id}
              submission={submission}
              assignedImage={
                calendar.data?.slots.find(
                  (slot) => slot.day === calendarMonthForKey(submission.day),
                )?.image || null
              }
              onReviewError={(cause) => {
                setFailure({ cause })
                proposals.retry()
                calendar.retry()
              }}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-6">
        <p className="text-sm text-text-2">
          {data
            ? t('submissionPage', { page: page + 1, count: data.submissions.length })
            : t('page', { page: page + 1 })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={page === 0}
            onClick={() => {
              setFailure(null)
              setPage((n) => n - 1)
            }}
          >
            {t('previous')}
          </Button>
          <Button
            type="button"
            disabled={!data || data.isDone || !data.continueCursor}
            onClick={() => {
              if (!data?.continueCursor) return
              setCursors((prev) => [...prev.slice(0, page + 1), data.continueCursor])
              setPage((n) => n + 1)
              setFailure(null)
            }}
          >
            {t('next')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function SubmissionCard({
  submission,
  assignedImage,
  onReviewError,
}: {
  submission: Submission
  assignedImage: BackgroundImage | null
  onReviewError: (error: unknown) => void
}) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const accept = useLiveMutation(api.panoramaCuration.accept)
  const decline = useLiveMutation(api.panoramaCuration.decline)
  const [uploading, setUploading] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(false)
  const returnFocus = useReturnFocus()
  const [confirmation, setConfirmation] = useState<{
    id: string | null
    title: string | null
    previewUrl: string | null
    reviewId: string | null
  } | null>(null)
  useUpdateBlocker(uploading || declining || busy || !!confirmation)
  const open = submission.status === 'needs_file' || submission.status === 'pending'
  const canAccept =
    submission.status === 'pending' && !!submission.image_id && !!submission.image_url
  const month = displayMonth(submission.day, locale)
  const [beforeTitle, afterTitle] = t('replaceHint', { title: '\uFFFC', month }).split('\uFFFC')
  const sourceName = submission.title || t('proposal')
  const finalize = async (decision: 'accept' | 'decline') => {
    if (busy || (decision === 'accept' && !confirmation)) return
    setBusy(true)
    try {
      if (decision === 'accept')
        await accept({
          id: submission.id,
          expected_month: calendarMonthForKey(submission.day),
          expected_image_id: confirmation!.id,
          expected_agent_review_id: confirmation!.reviewId,
        })
      else await decline({ id: submission.id, ...(note.trim() ? { note: note.trim() } : {}) })
      setConfirmation(null)
      setDeclining(false)
    } catch (error) {
      setConfirmation(null)
      onReviewError(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card data-curation-submission={submission.id} className="gap-6 p-5">
      <div className="flex flex-wrap items-start gap-4">
        {submission.image_id && (
          <Button
            type="button"
            variant="unstyled"
            onClick={() => setPreview(true)}
            aria-label={t('preview', { title: sourceName })}
            className={cn(
              IMAGE_THUMBNAIL_SIZE,
              'shrink-0 overflow-hidden rounded-md focus-visible:outline-2 focus-visible:outline-ring',
            )}
          >
            <Photo image={{ preview_url: submission.preview_url || null, title: sourceName }} />
          </Button>
        )}
        <div className="min-w-0 flex-1 basis-64 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              kind={
                submission.status === 'declined'
                  ? 'danger'
                  : submission.status === 'accepted'
                    ? 'accent'
                    : 'muted'
              }
            >
              {t(SUBMISSION_STATUS[submission.status])}
            </Badge>
            <span className="text-sm font-semibold">{month}</span>
          </div>
          <h2 className="break-words text-md font-semibold">{sourceName}</h2>
          <p className="text-sm text-text-2">
            {t('proposedBy', {
              name: submission.submitted_by,
              date: adminTimestamp(submission.submitted_at, locale),
            })}
          </p>
          {submission.creator && (
            <p className="text-sm text-text-2">{t('photoBy', { creator: submission.creator })}</p>
          )}
          <a
            href={submission.source_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-block break-all text-sm text-text-1 underline underline-offset-4"
          >
            {t('viewSource')}
          </a>
        </div>
      </div>
      {submission.reason && (
        <details className="text-sm">
          <summary className="cursor-pointer text-text-2">{t('proposalReason')}</summary>
          <p className="mt-2 break-words">{submission.reason}</p>
        </details>
      )}
      <AgentPrecheck
        review={submission.agent_review}
        note={submission.agent_review_note}
        reviewer={submission.agent_reviewer}
        reviewedAt={submission.agent_reviewed_at}
      />
      {submission.review_note && (
        <p className="break-words text-sm text-text-2">
          {t('humanNote', { note: submission.review_note })}
        </p>
      )}
      {submission.status === 'pending' && !submission.image_url && (
        <p className="text-sm text-text-2">{t('proposalUnavailable')}</p>
      )}
      {open && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-surface-1 p-3">
          {assignedImage?.id === submission.existing_image_id && (
            <div className={cn(IMAGE_THUMBNAIL_SIZE, 'shrink-0 overflow-hidden rounded')}>
              <Photo image={assignedImage} />
            </div>
          )}
          <div className="min-w-0 text-sm">
            <p className="text-text-2">{t('assignedTo', { month })}</p>
            <p className="break-words text-text-1">
              {submission.existing_image_title ||
                (submission.existing_image_id ? t('assignedImage') : t('noAssignment'))}
            </p>
          </div>
        </div>
      )}
      {submission.status === 'needs_file' && (
        <div className="space-y-3">
          <p className="text-sm text-text-2">{t('jpegHint')}</p>
          {uploading ? (
            <ImageUpload target={{ submission }} cancel={() => setUploading(false)} />
          ) : (
            <div>
              <Button
                type="button"
                data-curation-upload-open={submission.id}
                onClick={() => setUploading(true)}
              >
                {t('addFile')}
              </Button>
            </div>
          )}
        </div>
      )}
      {open &&
        (confirmation ? (
          <div className="space-y-6 rounded-md border border-border-strong bg-surface-2 p-5">
            <h3 className="text-md font-semibold">
              {t('approvePrompt', { title: sourceName, month })}
            </h3>
            {confirmation.id ? (
              <div className="flex items-center gap-2">
                <div className={cn(IMAGE_THUMBNAIL_SIZE, 'shrink-0 overflow-hidden rounded')}>
                  <Photo
                    image={{
                      preview_url:
                        assignedImage?.id === confirmation.id
                          ? assignedImage.preview_url
                          : confirmation.previewUrl,
                      title: confirmation.title || t('calendarImage'),
                    }}
                  />
                </div>
                <p className="text-sm text-text-2">
                  {beforeTitle}
                  <span className="text-text-1">{confirmation.title || t('currentImage')}</span>
                  {afterTitle}
                </p>
              </div>
            ) : (
              <p className="text-sm text-text-2">{t('repeats')}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                data-curation-accept-confirm={submission.id}
                variant="primary"
                className="border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700"
                disabled={busy || !canAccept}
                onClick={() => void finalize('accept')}
              >
                {busy ? t('accepting') : confirmation.id ? t('approveReplace') : t('approveAssign')}
              </Button>
              <Button type="button" disabled={busy} onClick={() => setConfirmation(null)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        ) : declining ? (
          <div className="space-y-2 rounded-md border border-danger/40 bg-danger-soft p-5">
            <p className="text-sm">{t('declinePrompt')}</p>
            <p className="text-sm text-text-2">{t('linkedHint')}</p>
            <div className="space-y-2">
              <Label htmlFor={`submission-note-${submission.id}`}>{t('optionalReason')}</Label>
              <LimitedTextarea
                id={`submission-note-${submission.id}`}
                limit={LIMITS.proposalDeclineNote}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                disabled={busy}
                className="bg-surface-1"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                data-curation-decline-confirm={submission.id}
                variant="destructive"
                className="border-red-700 bg-red-700 text-white hover:bg-red-800"
                disabled={busy || overLimit(LIMITS.proposalDeclineNote, note)}
                onClick={() => void finalize('decline')}
              >
                {busy ? t('declining') : t('declineProposal')}
              </Button>
              <Button type="button" disabled={busy} onClick={() => setDeclining(false)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 border-t border-border pt-6">
            {canAccept && (
              <Button
                type="button"
                data-curation-accept={submission.id}
                variant="primary"
                className="border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700"
                onClick={() => {
                  setConfirmation({
                    id: submission.existing_image_id,
                    title: submission.existing_image_title,
                    reviewId: submission.agent_review_id || null,
                    previewUrl:
                      assignedImage?.id === submission.existing_image_id
                        ? assignedImage.preview_url
                        : null,
                  })
                }}
              >
                {t('reviewAcceptance')}
              </Button>
            )}
            <Button
              type="button"
              data-curation-decline={submission.id}
              className="text-danger"
              disabled={uploading}
              onClick={() => setDeclining(true)}
            >
              {t('decline')}
            </Button>
          </div>
        ))}
      {preview && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreview(false)
          }}
        >
          <DialogContent
            {...returnFocus}
            className="max-h-[95dvh] w-[calc(100%-2rem)] max-w-[1100px] overflow-y-auto"
          >
            <DialogHeader className="pr-7">
              <DialogTitle>{sourceName}</DialogTitle>
              <DialogDescription>
                {submission.creator
                  ? t('proposalCredit', {
                      creator: submission.creator,
                      month,
                    })
                  : t('proposedFor', { month })}
              </DialogDescription>
            </DialogHeader>
            <div className="relative h-[min(60dvh,650px)] overflow-hidden rounded-lg bg-surface-2">
              <Photo
                image={{ preview_url: submission.preview_url || null, title: sourceName }}
                className="object-contain"
              />
            </div>
            <a
              href={submission.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm underline underline-offset-4"
            >
              {t('viewCredit')}
            </a>
            <DialogFooter>
              <Button type="button" onClick={() => setPreview(false)}>
                {t('close')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  )
}

type ImageUploadTarget =
  | { submission: Submission }
  | {
      added: (image: BackgroundImage, reused: boolean) => void
      batchAdded: (result: BackgroundImageBatchResult) => void
    }

function ImageUpload({ target, cancel }: { target: ImageUploadTarget; cancel: () => void }) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const submission = 'submission' in target ? target.submission : null
  const sourceUrl = submission?.source_url || ''
  const formId = submission?.id ?? 'manual'
  const fieldId = (field: string) =>
    submission ? `submission-${field}-${formId}` : `manual-image-${field}`
  const uploadUrl = useLiveMutation(api.panoramaCuration.uploadUrl)
  const attachFile = useLiveAction(api.panoramaCuration.attachFile)
  const manualUploadUrl = useLiveMutation(api.panoramaUploads.uploadUrl)
  const addManual = useLiveAction(api.panoramaUploads.addFile)
  const [file, setFile] = useState<File | null>(null)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const [previewBlob, setPreviewBlob] = useState<Blob | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [title, setTitle] = useState(submission?.title || '')
  const [location, setLocation] = useState('')
  const [creator, setCreator] = useState(submission?.creator || '')
  const previousMetadata = useRef<ImageMetadata>({})
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const creditsOver = creditsProblem({ title, creator, location }) !== ''
  const [batchProgress, setBatchProgress] = useState<BackgroundImageBatchProgress | null>(null)
  const [error, setError] = useState<FailureCause | null>(null)
  useUpdateBlocker(
    busy ||
      checking ||
      !!file ||
      confirmed ||
      !!location ||
      title !== (submission?.title || '') ||
      creator !== (submission?.creator || ''),
  )
  useEffect(() => {
    if (!previewBlob) {
      setPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(previewBlob)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [previewBlob])
  const chooseFile = async (picked?: File) => {
    setFile(null)
    setPreviewBlob(null)
    setDimensions(null)
    setError(null)
    setConfirmed(false)
    if (!picked) return
    setChecking(true)
    try {
      const prepared = await prepareBackgroundImage(picked, {
        jpegOnly: !!submission,
        preview: true,
      })
      if (!prepared) return
      setPreviewBlob(prepared.preview)
      setDimensions(prepared.dimensions)
      const metadata = prepared.metadata
      // Replace the previous file's prefill, while retaining manual entries
      // when the new file has no corresponding metadata. Embedded text is
      // kept whole; a credit over its limit shows its count and holds Save.
      const previous = previousMetadata.current
      setTitle(
        (current) =>
          metadata.title ?? (current === previous.title ? submission?.title || '' : current),
      )
      setLocation((current) => metadata.location ?? (current === previous.location ? '' : current))
      setCreator(
        (current) =>
          metadata.creator ?? (current === previous.creator ? submission?.creator || '' : current),
      )
      previousMetadata.current = metadata
      setFile(picked)
    } catch (error) {
      setError({ cause: error })
    } finally {
      setChecking(false)
    }
  }
  const saveFile = async (
    picked: File,
    credits: { title: string; creator: string; location?: string },
  ) => {
    const url = submission
      ? await uploadUrl({ submission_id: submission.id })
      : await manualUploadUrl({})
    const namedFile = new File(
      [picked],
      panoramaFilename(credits.title, credits.creator, picked.type),
      { type: picked.type, lastModified: picked.lastModified },
    )
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': picked.type },
      body: namedFile,
    })
    if (!response.ok) throw new BackgroundError('uploadFailed')
    const uploaded: { storageId: string } = await response.json()
    const fields = {
      storage_id: uploaded.storageId as Id<'_storage'>,
      title: credits.title.trim(),
      location: credits.location?.trim() || undefined,
      creator: credits.creator.trim(),
    }
    if (submission) {
      await attachFile({ submission_id: submission.id, ...fields, license_confirmed: true })
      return null
    }
    return await addManual({ ...fields, rights_confirmed: true })
  }
  const chooseFiles = async (files: File[]) => {
    if (busy || checking) return
    if (submission || files.length < 2) {
      await chooseFile(files[0])
      return
    }
    // Keep the entire batch protected, including storage POSTs and time between files.
    const releaseUpdateBlock = beginUpdateBlock()
    setBusy(true)
    setFile(null)
    setPreviewBlob(null)
    setDimensions(null)
    setError(null)
    try {
      const result = await importBackgroundImages(
        files,
        async (file, credits) => {
          const saved = await saveFile(file, credits)
          if (!saved) throw new BackgroundError('addFailed')
          return saved
        },
        setBatchProgress,
        errorMessage,
      )
      if ('batchAdded' in target) target.batchAdded(result)
      cancel()
    } finally {
      setBatchProgress(null)
      setBusy(false)
      releaseUpdateBlock()
    }
  }
  const upload = async (event: React.FormEvent) => {
    event.preventDefault()
    if (
      !file ||
      (submission && !confirmed) ||
      !title.trim() ||
      !creator.trim() ||
      creditsOver ||
      busy ||
      checking
    )
      return
    // Protect the storage POST between the upload-URL mutation and the final
    // action, including when a view is closed while the upload finishes.
    const releaseUpdateBlock = beginUpdateBlock()
    setBusy(true)
    setError(null)
    try {
      const result = await saveFile(file, { title, location, creator })
      if (result && 'added' in target) target.added(result.image, result.reused)
      cancel()
    } catch (error) {
      setError({ cause: error })
    } finally {
      setBusy(false)
      releaseUpdateBlock()
    }
  }
  return (
    <form
      onSubmit={(event) => void upload(event)}
      className={cn('space-y-6', submission && 'rounded-md border border-border bg-surface-2 p-5')}
      data-unsplash-upload={submission ? formId : undefined}
      data-manual-image-upload={!submission ? '' : undefined}
    >
      {submission && (
        <>
          <h3 className="text-md font-semibold">{t('addLicensed')}</h3>
          <p className="text-sm text-text-2">
            <a
              href={sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-text-1 underline underline-offset-4"
            >
              {t('openUnsplash')}
            </a>
          </p>
        </>
      )}
      <div className="space-y-2">
        <Label htmlFor={fieldId('file')}>
          {submission ? t('jpegFile', { max: LIMITS.backgroundSize.max }) : t('imageFile')}
        </Label>
        <p id={fieldId('file-hint')} className="text-sm text-text-2">
          {t(submission ? 'jpegRequirements' : 'manualRequirements', {
            max: LIMITS.backgroundSize.max,
          })}
        </p>
        {!submission && (
          <div id={fieldId('batch-hint')} className="space-y-2 text-sm text-text-2">
            <p>{t('batchHint')}</p>
            <p>{t('permission')}</p>
          </div>
        )}
        <Input
          id={fieldId('file')}
          data-curation-file={submission ? formId : undefined}
          data-manual-image-file={!submission ? '' : undefined}
          type="file"
          multiple={!submission}
          accept={submission ? 'image/jpeg' : 'image/jpeg,image/png,image/webp'}
          aria-describedby={
            submission ? fieldId('file-hint') : `${fieldId('file-hint')} ${fieldId('batch-hint')}`
          }
          required
          disabled={busy || checking}
          onChange={(event) => {
            void chooseFiles(Array.from(event.target.files || []))
          }}
          className="bg-surface-1"
        />
      </div>
      {checking && (
        <p role="status" className="text-sm text-text-2">
          {t('checking')}
        </p>
      )}
      {batchProgress && (
        <p role="status" className="break-words text-sm text-text-2">
          {t('progress', {
            current: imageNumber(batchProgress.current, locale),
            total: imageNumber(batchProgress.total, locale),
            name: batchProgress.name,
          })}
        </p>
      )}
      {file && (
        <div className="space-y-2">
          <div className={cn(IMAGE_FRAME, 'w-full max-w-sm rounded-lg')}>
            <Photo
              image={{ preview_url: previewUrl, title: title || file.name }}
              className="object-contain"
            />
          </div>
          <p className="break-words text-sm text-text-2">
            {dimensions
              ? t('fileDetails', {
                  name: file.name,
                  size: fmtBytes(file.size),
                  ...imageDimensions(dimensions, locale),
                  ratio:
                    locale === 'en'
                      ? (dimensions.width / dimensions.height).toFixed(2)
                      : (dimensions.width / dimensions.height).toLocaleString(locale, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        }),
                })
              : t('fileSize', { name: file.name, size: fmtBytes(file.size) })}
          </p>
        </div>
      )}
      <div className="grid gap-6 sm:grid-cols-3">
        <div className="space-y-2">
          <Label htmlFor={fieldId('title')}>{t('title')}</Label>
          <LimitedInput
            id={fieldId('title')}
            limit={LIMITS.imageTitle}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
            disabled={busy || checking}
            className="bg-surface-1"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={fieldId('location')}>{t('location')}</Label>
          <LimitedInput
            id={fieldId('location')}
            limit={LIMITS.imageLocation}
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            disabled={busy || checking}
            className="bg-surface-1"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={fieldId('creator')}>{t('creator')}</Label>
          <LimitedInput
            id={fieldId('creator')}
            limit={LIMITS.imageCreator}
            value={creator}
            onChange={(event) => setCreator(event.target.value)}
            required
            disabled={busy || checking}
            className="bg-surface-1"
          />
        </div>
      </div>
      <div className="space-y-2">
        {submission && (
          <p className="text-sm text-text-2">
            {t('sourceLabel')}{' '}
            <a
              href={sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-text-1 underline underline-offset-4"
            >
              {t('unsplashPhoto')}
            </a>
          </p>
        )}
        {submission && (
          <div className="flex items-start gap-2">
            <Checkbox
              id={fieldId('license')}
              checked={confirmed}
              onCheckedChange={(checked) => setConfirmed(checked === true)}
              disabled={busy || checking}
              className="mt-0.5"
            />
            <Label htmlFor={fieldId('license')} className="leading-normal">
              {t('licenseConfirmation')}
            </Label>
          </div>
        )}
        {submission && <p className="text-sm text-text-2">{t('licenseExclusion')}</p>}
      </div>
      {error && <Failure message={errorMessage(error.cause)} />}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          data-curation-upload={submission ? formId : undefined}
          data-manual-image-submit={!submission ? '' : undefined}
          variant="primary"
          className="border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700"
          disabled={
            busy ||
            checking ||
            !file ||
            !title.trim() ||
            !creator.trim() ||
            creditsOver ||
            (!!submission && !confirmed)
          }
        >
          {batchProgress ? t('adding') : busy ? t('savingImage') : t('saveImage')}
        </Button>
        <Button
          type="button"
          data-manual-image-clear={!submission ? '' : undefined}
          disabled={busy || checking}
          onClick={cancel}
        >
          {submission ? t('cancel') : t('clear')}
        </Button>
      </div>
    </form>
  )
}

type BackgroundCalendar = FunctionReturnType<typeof api.panoramaImages.calendar>
type ImageOverride = BackgroundCalendar['overrides'][number]

function originalOverride({ id, start_date, end_date, image_id }: ImageOverride) {
  return { id, start_date, end_date, image_id }
}

type OverrideConflict = 'overrideMissing' | 'overrideChanged' | ''

function overrideConflict(
  opened: ImageOverride | null,
  overrides: ImageOverride[],
): OverrideConflict {
  if (!opened) return ''
  const latest = overrides.find((entry) => entry.id === opened.id)
  if (!latest) return 'overrideMissing'
  if (
    latest.start_date !== opened.start_date ||
    latest.end_date !== opened.end_date ||
    latest.image_id !== opened.image_id
  )
    return 'overrideChanged'
  return ''
}

function ImageOverrides({ calendar }: { calendar: BackgroundCalendar }) {
  const t = useText('adminBackgrounds')
  const datesText = useText('dates')
  const locale = useCurrentLocale()
  const dateFormat = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }),
    [locale],
  )
  const formatDate = (date: string) => (locale === 'en' ? date : dateFormat.format(new Date(date)))
  const overrideDates = ({ start_date, end_date }: ImageOverride) =>
    start_date === end_date
      ? formatDate(start_date)
      : datesText('timeSpan', { start: formatDate(start_date), end: formatDate(end_date) })
  const [today, setToday] = useState(canvasDate)
  useEffect(() => watchCanvasDate(setToday), [])
  const [editing, setEditing] = useState<ImageOverride | null | undefined>(undefined)
  const [removing, setRemoving] = useState<ImageOverride | null>(null)
  const conflict = overrideConflict(editing ?? removing, calendar.overrides)
  const add = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = () => (add.current?.disabled ? heading.current : add.current)
  const current = calendar.overrides.filter((entry) => entry.end_date >= today)
  const past = calendar.overrides.filter((entry) => entry.end_date < today)
  const row = (entry: ImageOverride) => {
    const status =
      entry.end_date < today ? 'past' : entry.start_date > today ? 'upcoming' : 'overrideActive'
    const dates = overrideDates(entry)
    return (
      <li
        key={entry.id}
        data-image-override={entry.id}
        className="flex flex-wrap items-center gap-3 border-t border-border py-3 last:pb-0"
      >
        {entry.image?.preview_url && (
          <span className={cn(IMAGE_THUMBNAIL_SIZE, 'rounded-md')}>
            <Photo image={entry.image} />
          </span>
        )}
        <div className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold tabular-nums">{dates}</span>
            <Badge kind={status === 'overrideActive' ? 'accent' : 'muted'}>{t(status)}</Badge>
          </div>
          <p className="break-words text-text-2">{entry.image?.title || t('imageUnavailable')}</p>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            aria-label={t('editOverrideFor', { dates })}
            onClick={() => setEditing(entry)}
          >
            {t('edit')}
          </Button>
          <Button
            type="button"
            aria-label={t('removeOverrideFor', { dates })}
            className="text-danger"
            onClick={() => setRemoving(entry)}
          >
            {t('remove')}
          </Button>
        </div>
      </li>
    )
  }
  return (
    <section className="space-y-4 rounded-lg border border-border bg-surface-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <h2
            ref={heading}
            tabIndex={-1}
            data-calendar-section="overrides"
            className="text-md font-semibold"
          >
            {t('imageOverrides')}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-text-2">{t('overridesHint')}</p>
        </div>
        <Button
          ref={add}
          data-image-override-add
          type="button"
          disabled={!calendar.approved_images.length}
          onClick={() => setEditing(null)}
        >
          {t('addOverride')}
        </Button>
      </div>
      {current.length > 0 && <ul>{current.map(row)}</ul>}
      {past.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-text-2">
            {t('pastOverrides', { count: past.length })}
          </summary>
          <ul className="mt-2">{past.reverse().map(row)}</ul>
        </details>
      )}
      {editing !== undefined && (
        <DateAssignment
          override={editing}
          conflict={conflict}
          current={editing?.image ?? null}
          currentId={editing?.image_id}
          images={calendar.approved_images}
          focusAfter={focusAfter}
          close={() => setEditing(undefined)}
        />
      )}
      {removing && (
        <RemoveOverride
          entry={removing}
          dates={overrideDates(removing)}
          conflict={conflict}
          focusAfter={focusAfter}
          close={() => setRemoving(null)}
        />
      )}
    </section>
  )
}

function useOverrideButtons(conflict: boolean) {
  const confirm = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!conflict) return
    const active = document.activeElement
    if (!active || active === document.body || active === confirm.current)
      restoreFocus(cancel.current)
  }, [conflict])
  return { confirm, cancel }
}

function RemoveOverride({
  entry,
  dates,
  conflict,
  focusAfter,
  close,
}: {
  entry: ImageOverride
  dates: string
  conflict: OverrideConflict
  focusAfter: () => HTMLElement | null
  close: () => void
}) {
  const t = useText('adminBackgrounds')
  const returnFocus = useReturnFocus(focusAfter)
  const remove = useLiveMutation(api.panoramaImages.removeOverride)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FailureCause | null>(null)
  const { confirm, cancel } = useOverrideButtons(!!conflict && !busy)
  const focusAfterRender = useFocusAfterRender()
  const submit = async () => {
    if (busy || conflict) return
    setBusy(true)
    setError(null)
    try {
      await remove(originalOverride(entry))
      close()
    } catch (error) {
      setError({ cause: error })
      setBusy(false)
      focusAfterRender(() => confirm.current)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent
        {...returnFocus}
        className="max-h-[90dvh] w-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>{t('removeOverridePrompt')}</DialogTitle>
          <DialogDescription className="break-words">
            {t('removeOverrideHint', { title: entry.image?.title || t('thisOverride'), dates })}
          </DialogDescription>
        </DialogHeader>
        {!busy && (conflict || error) && (
          <Failure message={conflict ? t(conflict) : errorMessage(error?.cause)} />
        )}
        <DialogFooter>
          <Button type="button" ref={cancel} disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            type="button"
            ref={confirm}
            variant="destructive"
            className="border-red-700 bg-red-700 text-white hover:bg-red-800"
            disabled={busy || !!conflict}
            onClick={() => void submit()}
          >
            {busy ? t('removing') : t('removeOverride')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ImageCalendar() {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const { data, error, retry } = useLiveQuery(api.panoramaImages.calendar, { monthly: true })
  const [editing, setEditing] = useState<string | null>(null)
  const [preview, setPreview] = useState<BackgroundImage | null>(null)
  const edited = data?.slots.find((slot) => slot.day === editing)
  return (
    <div className="space-y-6" data-background-calendar>
      {data && <ImageOverrides calendar={data} />}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-border bg-surface-1 p-4">
        <div className="min-w-0">
          <h2 data-calendar-section="monthly" className="text-md font-semibold">
            {t('monthlyImage')}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-text-2">{t('scheduleHint')}</p>
        </div>
        <Badge kind="muted">
          {data
            ? t('assignedMonths', { assigned: data.slots.filter((slot) => slot.image).length })
            : t('recurringMonths')}
        </Badge>
      </div>
      {error ? (
        <Failure message={error} retry={retry} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          {data.approved_images.length === 0 && (
            <Card className="gap-2 p-5">
              <h2 className="text-md font-semibold">{t('startCalendar')}</h2>
              <p className="text-sm text-text-2">{t('libraryHint')}</p>
            </Card>
          )}
          <Card className="gap-0 overflow-hidden py-0">
            {data.slots.map((slot) => (
              <div
                key={slot.day}
                data-calendar-day={slot.day}
                className="flex flex-wrap items-center gap-2 border-b border-border p-2 last:border-b-0 md:flex-nowrap"
              >
                <div className="w-24 shrink-0 text-sm text-text-1">
                  <p className="font-semibold">{displayMonth(slot.day, locale)}</p>
                </div>
                {slot.image ? (
                  <Button
                    type="button"
                    variant="unstyled"
                    className={cn(
                      IMAGE_THUMBNAIL_SIZE,
                      'shrink-0 overflow-hidden rounded-md focus-visible:outline-2 focus-visible:outline-ring',
                    )}
                    aria-label={t('preview', { title: slot.image.title })}
                    onClick={() => setPreview(slot.image)}
                  >
                    <Photo image={slot.image} />
                  </Button>
                ) : (
                  <div className="flex min-h-8 min-w-28 shrink-0 items-center gap-2 text-sm text-text-2">
                    <span className="size-2 rounded-full bg-border-strong" aria-hidden="true" />
                    <span>{t('unassigned')}</span>
                  </div>
                )}
                <div className="min-w-0 flex-1 basis-32 sm:basis-auto">
                  <p className="break-words text-sm font-medium text-text-1">
                    {slot.image?.title ||
                      (data.default_image
                        ? t('defaultTitle', { title: data.default_image.title })
                        : t('noAssignment'))}
                  </p>
                  {slot.image && (
                    <p className="truncate text-sm text-text-2">{slot.image.creator}</p>
                  )}
                </div>
                <Button
                  type="button"
                  data-calendar-edit={slot.day}
                  disabled={data.approved_images.length === 0 && !slot.image}
                  onClick={() => setEditing(slot.day)}
                  aria-label={t(slot.image ? 'changeMonth' : 'assignMonth', {
                    month: displayMonth(slot.day, locale),
                  })}
                >
                  {slot.image ? t('change') : t('assign')}
                </Button>
              </div>
            ))}
          </Card>
        </>
      )}
      {edited && data && (
        <DateAssignment
          key={edited.day}
          day={edited.day}
          current={edited.image}
          images={data.approved_images}
          close={() => setEditing(null)}
        />
      )}
      {preview && <ImagePreview image={preview} close={() => setPreview(null)} />}
    </div>
  )
}

function DateAssignment({
  day,
  override,
  conflict,
  focusAfter,
  current,
  currentId,
  images,
  close,
}: {
  day?: string
  override?: ImageOverride | null
  conflict?: OverrideConflict
  focusAfter?: () => HTMLElement | null
  current: BackgroundImage | null
  currentId?: string | null
  images: BackgroundImage[]
  close: () => void
}) {
  const t = useText('adminBackgrounds')
  const locale = useCurrentLocale()
  const assign = useLiveMutation(api.panoramaImages.assignDate)
  const setDefault = useLiveMutation(api.panoramaImages.setDefaultImage)
  const saveOverride = useLiveMutation(api.panoramaImages.saveOverride)
  const returnFocus = useReturnFocus(focusAfter)
  const focusAfterRender = useFocusAfterRender()
  const [busy, setBusy] = useState(false)
  const { confirm: saveButton, cancel } = useOverrideButtons(!!conflict && !busy)
  const isOverride = override !== undefined
  const [start, setStart] = useState(override?.start_date ?? '')
  const [end, setEnd] = useState(override?.end_date ?? '')
  const datesChanged = start !== (override?.start_date ?? '') || end !== (override?.end_date ?? '')
  const invalidRange = !!start && !!end && end < start
  const [preview, setPreview] = useState(false)
  const savedId = currentId ?? current?.id ?? null
  const [selected, setSelected] = useState<string | null>(savedId)
  const [error, setError] = useState<FailureCause | null>(null)
  const title = isOverride
    ? t(override ? 'editOverride' : 'addOverride')
    : day
      ? t('imageFor', { month: displayMonth(day, locale) })
      : t('defaultImage')
  const clearLabel = day ? t('useDefault') : t('solid')
  const selectedImage = images.find((image) => image.id === selected)
  const changed = selected !== savedId || datesChanged
  const canSave =
    !conflict &&
    changed &&
    (isOverride
      ? !!selectedImage && !!start && !!end && !invalidRange
      : selected === null || !!selectedImage)
  useUpdateBlocker(busy || changed)
  const save = async () => {
    if (busy || !canSave) return
    setBusy(true)
    setError(null)
    try {
      if (isOverride) {
        await saveOverride({
          ...(override && { expected: originalOverride(override) }),
          start_date: start,
          end_date: end,
          image_id: selectedImage!.id,
        })
      } else if (day) await assign({ day, image_id: selected })
      else await setDefault({ image_id: selected })
      close()
    } catch (error) {
      setError({ cause: error })
      setBusy(false)
      focusAfterRender(() => saveButton.current)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent
        {...returnFocus}
        className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-4xl grid-cols-[minmax(0,1fr)] overflow-x-hidden overflow-y-auto"
        showCloseButton={!busy}
        data-image-picker={isOverride ? 'override' : (day ?? 'default')}
      >
        <DialogHeader className="min-w-0 pr-7 whitespace-normal [overflow-wrap:anywhere]">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t(isOverride ? 'overrideHint' : day ? 'monthHint' : 'defaultChoiceHint')}
          </DialogDescription>
        </DialogHeader>
        {isOverride && (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="override-start">{t('startDate')}</Label>
              <Input
                type="date"
                id="override-start"
                required
                disabled={busy}
                value={start}
                onChange={(event) => {
                  setStart(event.target.value)
                  setError(null)
                }}
              />
            </div>
            <div className="min-w-0 space-y-2">
              <Label htmlFor="override-end">{t('endDate')}</Label>
              <Input
                type="date"
                id="override-end"
                required
                disabled={busy}
                value={end}
                min={start}
                aria-invalid={invalidRange}
                onChange={(event) => {
                  setEnd(event.target.value)
                  setError(null)
                }}
              />
            </div>
            {invalidRange && (
              <div className="col-span-full">
                <Failure message={t('invalidRange')} />
              </div>
            )}
          </div>
        )}
        <Command className="h-auto min-w-0 rounded-md border border-border">
          <CommandInput
            placeholder={t('searchPlaceholder')}
            aria-label={t('search')}
            disabled={busy}
          />
          <CommandList className="grid max-h-[min(65dvh,560px)] grid-cols-1 gap-2 p-2 sm:grid-cols-2">
            <CommandEmpty>{t('noSearchResults')}</CommandEmpty>
            {!isOverride && (
              <CommandItem
                value={clearLabel}
                disabled={busy}
                onSelect={() => setSelected(null)}
                className="col-span-full min-h-10 gap-2 rounded-md border border-dashed border-border p-2"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded bg-surface-2">
                  <ImageIcon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">
                  {clearLabel}
                </span>
                {selected === null && (
                  <Check className="size-4 text-text-1" aria-label={t('selected')} />
                )}
              </CommandItem>
            )}
            {images.map((image) => (
              <CommandItem
                key={image.id}
                data-image-picker-option={image.id}
                value={image.id}
                keywords={[image.title, image.location || '', image.creator]}
                disabled={busy}
                onSelect={() => {
                  setSelected(image.id)
                  setError(null)
                }}
                className="group min-w-0 items-start gap-2 rounded-md border border-border p-2"
              >
                <span className="min-w-0 flex-1">
                  <span className={cn(IMAGE_THUMBNAIL_SIZE, 'rounded-md')}>
                    <Photo image={image} />
                  </span>
                  <span className="mt-2 block min-w-0 whitespace-normal [overflow-wrap:anywhere]">
                    <ImageMetadataRows image={image} />
                  </span>
                </span>
                {selected === image.id && (
                  <Check className="size-4 text-text-1" aria-label={t('selected')} />
                )}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
        <p role="status" className={selected && !selectedImage ? 'text-sm text-text-2' : 'sr-only'}>
          {selectedImage
            ? t('selection', { title: selectedImage.title })
            : selected
              ? t('notApproved')
              : isOverride
                ? t('selectApproved')
                : day
                  ? t('willUseDefault')
                  : t('willUseSolid')}
        </p>
        {selectedImage && (
          <div
            data-image-picker-selection
            className="flex min-w-0 flex-col items-start gap-3 rounded-md border border-border bg-surface-1 p-3"
          >
            <div className="min-w-0 text-sm">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-2">
                {t('selectedImage')}
              </p>
              <ImageMetadataRows image={selectedImage} />
            </div>
            <Button type="button" onClick={() => setPreview(true)}>
              {t('previewInBoard')}
            </Button>
          </div>
        )}
        {preview && selectedImage && (
          <ImagePreview image={selectedImage} close={() => setPreview(false)} />
        )}
        {!busy && (conflict || error) && (
          <Failure message={conflict ? t(conflict) : errorMessage(error?.cause)} />
        )}
        <DialogFooter>
          <Button
            type="button"
            ref={cancel}
            data-image-picker-cancel
            disabled={busy}
            onClick={close}
          >
            {t('cancel')}
          </Button>
          <Button
            type="button"
            ref={saveButton}
            data-calendar-save={day}
            data-default-background-save={!day && !isOverride ? '' : undefined}
            variant="primary"
            className="border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700"
            disabled={busy || !canSave}
            onClick={() => void save()}
          >
            {busy
              ? t('saving')
              : isOverride
                ? t('saveOverride')
                : !day
                  ? t('saveDefault')
                  : selected === null
                    ? t('unassign')
                    : t('saveAssignment')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
