import { ConvexError } from 'convex/values'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../convex/_generated/api'
import { AppearanceProvider } from './AppearanceProvider'
import { AppUpdates } from './components/AppUpdates'
import { LegalLink } from './components/LegalLink'
import { Button } from './components/ui/button'
import { Progress } from './components/ui/progress'
import { Wordmark } from './components/Wordmark'
import { activeDemo, clearDemoLanguage, preparingDemo } from './i18n/demoLanguage'
import { LanguageSelect } from './i18n/LanguageSelect'
import { useText } from './i18n/text'
import { useLanguageAccount } from './i18n/useLanguageAccount'
import { armConvexAuth, authClient, clearLocalSession } from './lib/auth'
import { NO_QUERY } from './lib/authSession'
import { convex } from './lib/convex'
import { DEMO_ENDED_EVENT, workspaceSignupUrl } from './lib/demoMode'
import {
  DEMO_MARKER_KEY,
  type DemoEnding,
  type DemoLifecycle,
  type DemoProgress,
  DemoSessionEnded,
  DemoStartupError,
  demoCountdown,
  demoEnding,
  demoStartupStep,
  readDemoMarker,
  runDemoStartup,
  saveDemoMarker,
  startDemo,
} from './lib/demoSession'
import { lazyFromModule } from './lib/lazyModule'
import { reloadPage } from './lib/pageHistory'
import { loadWorkspace, preloadWorkspacePage } from './lib/workspacePreload'
import { disposeDemoStore, initStore } from './store/planner'

const App = lazyFromModule(loadWorkspace, (module) => module.default)

type Phase = 'intro' | 'preparing' | 'ready' | 'expired' | 'lost' | 'error'

function startupFailure(error: unknown) {
  if (error instanceof DemoStartupError) return { key: error.key }
  if (error instanceof ConvexError && typeof error.data === 'object' && error.data?.message)
    return { message: String(error.data.message) }
  return error instanceof Error ? { message: error.message } : { key: 'tryLater' as const }
}

export function DemoGate() {
  const t = useText('workspace')
  const [startupPhase, setPhase] = useState<Phase>(() =>
    readDemoMarker(localStorage) ? 'preparing' : 'intro',
  )
  const [error, setError] = useState<ReturnType<typeof startupFailure> | null>(null)
  const [accountId, setAccountId] = useState<string | null>(null)
  const demoEnded = startupPhase === 'expired' || startupPhase === 'lost'
  const { prepareDemo, languageStartup, languageStartupFailed } = useLanguageAccount(
    accountId,
    demoEnded,
  )
  const phase = startupPhase === 'ready' && languageStartup ? 'preparing' : startupPhase
  // the demo backend's own sentence for a lost demo (lib/demoSession.ts demoEnding)
  const [refusal, setRefusal] = useState('')
  const [remaining, setRemaining] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [progress, setProgress] = useState<DemoProgress | null>(null)
  const lifecycle = useRef<DemoLifecycle | null>(null)
  const active = useRef(true)
  const ended = useRef(false)
  const stopLifecycle = useRef<(() => void) | null>(null)
  const stopStartup = useRef<AbortController | null>(null)
  const creationRequested = useRef(false)
  const clock = useRef({ received: 0, remaining: 0, serverNow: 0 })

  const end = useCallback((next: 'expired' | 'lost', detail?: string) => {
    if (ended.current) return
    ended.current = true
    creationRequested.current = false
    stopStartup.current?.abort(new DemoSessionEnded(next))
    stopLifecycle.current?.()
    stopLifecycle.current = null
    const marker = readDemoMarker(localStorage)
    clearDemoLanguage({ keepWelcome: marker?.state !== 'started' || marker.expiresAt === null })
    saveDemoMarker(localStorage, {
      state: next,
      expiresAt: lifecycle.current?.expiresAt ?? marker?.expiresAt ?? null,
    })
    // Unmount editors and discard their local state. No final save or browser
    // reload may put an expired snapshot back on screen.
    disposeDemoStore()
    clearLocalSession()
    if (!active.current) return
    setAccountId(null)
    setRefusal(detail ?? '')
    setPhase(next)
  }, [])

  useEffect(() => {
    active.current = true
    ended.current = false
    if (!readDemoMarker(localStorage) && !creationRequested.current) {
      setPhase('intro')
      return () => {
        active.current = false
      }
    }
    let cancelled = false
    const controller = new AbortController()
    stopStartup.current = controller
    const acceptLifecycle = (value: DemoLifecycle) => {
      if (cancelled || ended.current) return
      lifecycle.current = value
      if (value.status !== 'ready' || !value.expiresAt) {
        end(value.status === 'missing' ? 'lost' : 'expired')
        return
      }
      clock.current = {
        received: performance.now(),
        remaining: Math.max(0, value.expiresAt - value.serverNow),
        serverNow: value.serverNow,
      }
      setRemaining(clock.current.remaining)
      saveDemoMarker(localStorage, { state: 'started', expiresAt: value.expiresAt })
      if (clock.current.remaining <= 0) end('expired')
    }
    setPhase('preparing')
    setError(null)
    setProgress(null)
    void runDemoStartup(async (signal, progressed) => {
      if (cancelled) return
      let creating = readDemoMarker(localStorage)?.expiresAt === null
      const result = await startDemo(
        {
          storage: localStorage,
          create: creationRequested.current,
          configuration: () => convex.query(api.demo.configuration, {}),
          hasSession: async () => {
            const session = await authClient.getSession({
              query: { disableCookieCache: true },
              fetchOptions: { signal },
            })
            if (session.error) throw new DemoStartupError('demoSignInFailed')
            return !!session.data?.session
          },
          signIn: async () => {
            creating = true
            const result = await authClient.signIn.anonymous({
              ...NO_QUERY,
              fetchOptions: { signal },
            })
            if (result.error)
              throw result.error.message
                ? new Error(result.error.message)
                : new DemoStartupError('demoStartFailed')
          },
          authenticate: armConvexAuth,
          current: () => convex.query(api.demo.current, {}),
          ensureMine: () => convex.mutation(api.demo.ensureMine, {}),
          onProgress: (next) => {
            progressed()
            if (!cancelled) setProgress(next)
          },
        },
        signal,
      )
      if (cancelled) return
      setProgress((shown) => shown && { ...shown, step: shown.steps })
      if (!result) {
        setPhase('intro')
        return
      }
      signal.throwIfAborted()
      acceptLifecycle(result)
      if (ended.current) return
      creating = preparingDemo(creating, result.orgId, result.expiresAt)
      stopLifecycle.current = convex.onUpdate(api.demo.current, {}, acceptLifecycle, (error) => {
        // A connection drop normally stays pending in Convex. A reported
        // lifecycle refusal must never preserve editable workspace data.
        if (!cancelled) end('lost', demoEnding(error)?.detail)
      })
      const openingPath = ['/', '/app', '/app/'].includes(location.pathname)
        ? `/app/${result.orgSlug}`
        : location.pathname
      preloadWorkspacePage(openingPath, location.hash)
      let authenticatedId: string | undefined
      let openLanguage: ReturnType<typeof prepareDemo> | undefined
      const [ready] = await demoStartupStep(
        () =>
          Promise.all([
            initStore((id) => {
              if (cancelled || ended.current || signal.aborted) return
              authenticatedId = id
              openLanguage = prepareDemo(id)
            }),
            loadWorkspace(),
          ]),
        signal,
      )
      if (cancelled || ended.current) return
      signal.throwIfAborted()
      if (!ready || !authenticatedId || !openLanguage) throw new DemoSessionEnded('lost')
      openLanguage(creating)
      setAccountId(authenticatedId)
      if (['/', '/app', '/app/'].includes(location.pathname))
        history.replaceState(null, '', `/app/${result.orgSlug}`)
      setPhase('ready')
    }, controller.signal).catch((error) => {
      if (cancelled || ended.current) return
      const ending = demoEnding(error)
      if (ending) {
        end(ending.phase, ending.detail)
        return
      }
      cancelled = true
      active.current = false
      creationRequested.current = false
      controller.abort(error)
      stopLifecycle.current?.()
      stopLifecycle.current = null
      lifecycle.current = null
      disposeDemoStore()
      setAccountId(null)
      setError(startupFailure(error))
      setPhase('error')
    })
    return () => {
      cancelled = true
      active.current = false
      controller.abort()
      if (stopStartup.current === controller) stopStartup.current = null
      stopLifecycle.current?.()
      stopLifecycle.current = null
    }
  }, [attempt, end, prepareDemo])

  useEffect(() => {
    if (phase === 'ready') clearDemoLanguage()
  }, [phase])

  useEffect(() => {
    const tick = () => {
      if (!lifecycle.current || ended.current) return
      const value = Math.max(
        0,
        clock.current.remaining - (performance.now() - clock.current.received),
      )
      setRemaining(value)
      if (!value) end('expired')
    }
    const wake = () => {
      tick()
      if (ended.current || !lifecycle.current) return
      // Sleep/resume and a changed wall clock cannot renew the server's TTL.
      void convex
        .query(api.demo.current, {})
        .then((value) => {
          if (ended.current || !active.current) return
          if (value.status !== 'ready' || !value.expiresAt) {
            end(value.status === 'missing' ? 'lost' : 'expired')
            return
          }
          // Convex may reuse an unchanged query result. Its old server timestamp
          // must never reset the elapsed clock on focus or reconnection.
          if (value.serverNow > clock.current.serverNow)
            clock.current = {
              received: performance.now(),
              remaining: Math.max(0, value.expiresAt - value.serverNow),
              serverNow: value.serverNow,
            }
          tick()
        })
        .catch((error) => end('lost', demoEnding(error)?.detail))
    }
    // the refusal the store ended the demo with (lib/demoMode.ts notifyDemoEnded)
    const refused = (event: Event) => {
      const ending: DemoEnding = demoEnding((event as CustomEvent).detail) ?? { phase: 'expired' }
      end(ending.phase, ending.detail)
    }
    const storage = (event: StorageEvent) => {
      if (event.key !== DEMO_MARKER_KEY) return
      const marker = readDemoMarker(localStorage)
      if (marker?.state === 'expired' || marker?.state === 'lost') end(marker.state)
    }
    const timer = setInterval(tick, 1000)
    window.addEventListener('focus', wake)
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener(DEMO_ENDED_EVENT, refused)
    window.addEventListener('storage', storage)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', wake)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener(DEMO_ENDED_EVENT, refused)
      window.removeEventListener('storage', storage)
    }
  }, [end])

  if (startupPhase === 'ready' && languageStartupFailed && languageStartup) return languageStartup
  if (phase === 'ready')
    return (
      <AppearanceProvider>
        <div className="demo-workspace">
          <div data-demo-banner className="demo-banner">
            <span>{t('demoCountdown', { duration: demoCountdown(remaining) })}</span>
            <a href={workspaceSignupUrl()}>{t('signUp')}</a>
          </div>
          <div className="demo-workspace-content">
            <Suspense fallback={null}>
              <App />
            </Suspense>
          </div>
        </div>
        <AppUpdates />
      </AppearanceProvider>
    )

  return (
    <main className="demo-gate h-[calc(100dvh/var(--app-scale,1))] grid-cols-1 overflow-y-auto">
      <div data-floating-surface className="demo-gate-card min-w-0 wrap-anywhere">
        <a className="text-xl" href="https://qivo.io">
          <Wordmark />
        </a>
        <div className="mt-6">
          <LanguageSelect onlyIfUnset={phase === 'intro' || demoEnded} />
        </div>
        <div role="status" aria-live="polite" className="mt-6">
          <h1 data-demo-phase={phase} className="text-lg font-semibold">
            {phase === 'intro'
              ? t('demoIntro')
              : phase === 'preparing'
                ? t('demoPreparing')
                : phase === 'expired'
                  ? t('demoExpired')
                  : phase === 'lost'
                    ? t('demoLost')
                    : t('demoOpenFailed')}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {phase === 'intro'
              ? t('demoDescription')
              : phase === 'preparing'
                ? t('demoReadyHint')
                : phase === 'expired'
                  ? t('demoExpiredHint')
                  : phase === 'lost'
                    ? refusal || t('demoLostHint')
                    : error?.key
                      ? t(error.key)
                      : error?.message}
          </p>
          {phase === 'intro' && (
            <p className="mt-3 text-sm text-muted-foreground">
              {t('demoPrivacy', { privacy: '@privacy@' })
                .split(/(@privacy@)/)
                .map((part) =>
                  part === '@privacy@' ? <LegalLink key={part} page="privacy" /> : part,
                )}
            </p>
          )}
        </div>
        {phase === 'preparing' && progress && (
          <Progress
            className="mt-6"
            value={Math.round((progress.step / progress.steps) * 100)}
            aria-label={t('demoProgress')}
          />
        )}
        {phase !== 'preparing' && (
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <Button
              data-demo-action={phase}
              className="h-auto min-h-control max-w-full wrap-anywhere whitespace-normal"
              onClick={() => {
                if (phase === 'error' && readDemoMarker(localStorage)) {
                  // Reload cancels pending transport/token work and releases
                  // any browser lock. Keep the receipt marker and credential.
                  reloadPage()
                  return
                }
                if (creationRequested.current) return
                if (demoEnded) {
                  if (!activeDemo()) {
                    clearLocalSession()
                    localStorage.removeItem(DEMO_MARKER_KEY)
                  }
                  disposeDemoStore()
                  lifecycle.current = null
                  history.replaceState(null, '', '/app')
                }
                creationRequested.current = true
                setPhase('preparing')
                setAttempt((value) => value + 1)
              }}
            >
              {phase === 'intro' ? t('createDemo') : phase === 'error' ? t('retry') : t('tryAgain')}
            </Button>
          </div>
        )}
      </div>
    </main>
  )
}
