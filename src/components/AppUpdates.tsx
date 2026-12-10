import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  type AppUpdateState,
  createAppUpdateMonitor,
  UPDATE_CHECK_MS,
  UPDATE_WAKE_MS,
} from '../lib/appUpdates'
import { floatSlot } from '../lib/floatStack'
import { reloadPage } from '../lib/pageHistory'
import { isUpdateBlocked, subscribeUpdateSafety } from '../lib/updateSafety'
import { Button } from './ui/button'

export function AppUpdates() {
  const [state, setState] = useState<AppUpdateState | null>(null)
  const [noticeHidden, setNoticeHidden] = useState(false)
  const monitorRef = useRef<ReturnType<typeof createAppUpdateMonitor> | null>(null)

  // The Electron shell owns downloading and installing native updates. Keep
  // its restart guard in sync with the same draft/save leases used by the web
  // update monitor, so a Windows update can never interrupt an edit.
  useEffect(() => {
    const desktop = window.qivoDesktop?.updates
    if (!desktop) return
    const publish = () => desktop.setBlocked(isUpdateBlocked())
    publish()
    return subscribeUpdateSafety(publish)
  }, [])

  useEffect(() => {
    // Hiding a notice makes room for the editor. Once work finishes, show
    // the imminent update again; the queued version and safety leases persist.
    if (!state?.available || !state.blocked) setNoticeHidden(false)
  }, [state?.available, state?.blocked])

  useEffect(() => {
    // Vite HMR owns development reloads. The build ID and manifest belong to
    // production builds, including a local `vite preview` verification.
    if (!import.meta.env.PROD) return
    let pointerDown = false
    let composing = false
    let choosingFile = false
    // An open customizable select (tokens.css) holds focus on an option.
    const editable =
      'input:not([type="button"]):not([type="submit"]), textarea, select, select *, [contenteditable="true"], [contenteditable=""]'
    // activeElement stays on a field after the window loses focus, so without
    // hasFocus a field left focused there would hold the update for ever.
    const editableFocused = () =>
      document.hasFocus() && (document.activeElement?.matches(editable) ?? false)
    const monitor = createAppUpdateMonitor({
      buildId: __QIVO_BUILD_ID__,
      fetchVersion: async () => {
        const response = await fetch(`/version.json?t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
          throw new Error('Version unavailable')
        return response.json()
      },
      isBlocked: () =>
        isUpdateBlocked() || pointerDown || composing || choosingFile || editableFocused(),
      isOnline: () => navigator.onLine,
      reload: () => reloadPage(),
      onChange: setState,
      storage: {
        getItem: (key) => window.sessionStorage.getItem(key),
        setItem: (key, value) => window.sessionStorage.setItem(key, value),
      },
    })
    monitorRef.current = monitor
    const activity = () => monitor.activity()
    const isFileInput = (target: EventTarget | null) =>
      target instanceof HTMLInputElement && target.type === 'file'
    // A file chooser takes the window's focus and holds no lease. Some
    // browsers send no cancel and give the window no focus when it closes, so
    // the next press or key in the page also ends it.
    const onFileClick = (event: MouseEvent) => {
      if (!isFileInput(event.target)) return
      choosingFile = true
      activity()
    }
    const onChange = (event: Event) => {
      if (isFileInput(event.target)) choosingFile = false
      activity()
    }
    const onKeyDown = () => {
      choosingFile = false
      activity()
    }
    const onPointerDown = (event: PointerEvent) => {
      choosingFile = false
      if (event.target instanceof Element && event.target.closest('[data-app-update]')) return
      pointerDown = true
      activity()
    }
    const onPointerUp = () => {
      pointerDown = false
      activity()
    }
    const onCompositionStart = () => {
      composing = true
      activity()
    }
    const onCompositionEnd = () => {
      composing = false
      activity()
    }
    const wake = () => {
      pointerDown = false
      activity()
      if (document.visibilityState === 'visible' && navigator.onLine)
        void monitor.checkIfOlder(UPDATE_WAKE_MS)
    }
    // Only the window's focus ends a file chooser here, as a phone hides the
    // page while its chooser shows.
    const onFocus = () => {
      choosingFile = false
      wake()
    }
    // A chunk that no longer exists is evidence of a new build, so it always checks.
    const onPreloadError = () => {
      pointerDown = false
      activity()
      if (navigator.onLine) void monitor.check()
    }
    // dragover repeats while a dragged file hangs over the page, so the quiet
    // time starts again until the drop
    const events = ['input', 'focusin', 'focusout', 'dragover', 'drop'] as const
    for (const event of events) document.addEventListener(event, activity, true)
    document.addEventListener('click', onFileClick, true)
    document.addEventListener('change', onChange, true)
    document.addEventListener('cancel', onChange, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerUp, true)
    window.addEventListener('blur', onPointerUp)
    document.addEventListener('compositionstart', onCompositionStart, true)
    document.addEventListener('compositionend', onCompositionEnd, true)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', wake)
    window.addEventListener('offline', activity)
    window.addEventListener('vite:preloadError', onPreloadError)
    const unsubscribe = subscribeUpdateSafety(activity)
    // The minute tick only reads the clock; a request goes out once the
    // last check is UPDATE_CHECK_MS old, so a visible tab sees a release
    // within about 11 minutes, and a tab the user comes back to after two
    // minutes away checks at once (wake).
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine)
        void monitor.checkIfOlder(UPDATE_CHECK_MS)
    }, 60_000)
    void monitor.check()
    return () => {
      monitor.dispose()
      monitorRef.current = null
      unsubscribe()
      clearInterval(interval)
      for (const event of events) document.removeEventListener(event, activity, true)
      document.removeEventListener('click', onFileClick, true)
      document.removeEventListener('change', onChange, true)
      document.removeEventListener('cancel', onChange, true)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerUp, true)
      window.removeEventListener('blur', onPointerUp)
      document.removeEventListener('compositionstart', onCompositionStart, true)
      document.removeEventListener('compositionend', onCompositionEnd, true)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', wake)
      window.removeEventListener('offline', activity)
      window.removeEventListener('vite:preloadError', onPreloadError)
    }
  }, [])

  // Radix dialogs hide the app root from assistive technology. Keep this
  // live region mounted outside that root before a draft dialog can open.
  // The floating column places it, above the snapshot notice and below the
  // toasts (lib/floatStack).
  return createPortal(
    <div aria-live="polite" aria-atomic="true">
      {state?.available && !noticeHidden && (
        <div
          data-app-update
          data-floating-surface
          // The notice is outside modal DOM. Its controls must not count as
          // an outside press that closes the very draft holding this update.
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          className="pointer-events-auto flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl"
        >
          <div className="min-w-0 flex-1 basis-60 text-sm">
            <div className="font-semibold">A new version of Qivo is ready</div>
            <div className="mt-1 text-muted-foreground">
              {state.reloading
                ? 'Updating Qivo…'
                : state.blocked
                  ? 'Finish or discard your edits. Qivo will update when you’re ready.'
                  : state.offline
                    ? 'The update waits until the connection is back.'
                    : state.automaticPaused
                      ? 'Select Update now to update Qivo.'
                      : 'Qivo will update automatically in a moment.'}
            </div>
          </div>
          <Button
            variant="outline"
            disabled={state.blocked || state.reloading || state.offline}
            onClick={() => monitorRef.current?.reloadNow()}
          >
            Update now
          </Button>
          {state.blocked && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto gap-1"
              onClick={() => setNoticeHidden(true)}
            >
              <X size={14} aria-hidden="true" />
              Hide notice
            </Button>
          )}
        </div>
      )}
    </div>,
    floatSlot('update'),
  )
}
