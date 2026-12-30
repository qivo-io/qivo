import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import './styles/app.css'
import './styles/demo.css'
import { AuthGate } from './AuthGate'
import { AppUpdates } from './components/AppUpdates'
import { DiscardPrompt } from './components/DiscardPrompt'
import { SnapshotNotice } from './components/SnapshotNotice'
import { DemoGate } from './DemoGate'
import { AppLanguage } from './i18n/AppLanguage'
import { LanguageAccount } from './i18n/LanguageAccount'
import { installAnnouncer } from './lib/announce'
import { installAppScale } from './lib/appScale'
import { type AuthLanding, watchAuthLanding } from './lib/authLanding'
import { convex } from './lib/convex'
import { DEMO_MODE } from './lib/demoMode'
import { installFocusVisibility } from './lib/focusVisibility'
import { installLeaveGuard } from './lib/leaveGuard'
import { othersInFlight } from './lib/notificationFeed'
import { disarmReloadGuard, installPageHistory } from './lib/pageHistory'
import { syncStatus, watchConnection } from './lib/syncStatus'
import { P } from './store/planner'

// before anything adds a history entry (lib/pageHistory)
const removePageHistory = installPageHistory()
import.meta.hot?.dispose(removePageHistory)
const root = createRoot(document.getElementById('root')!)
if (DEMO_MODE) render()
else {
  const stopWatching = watchAuthLanding(render)
  import.meta.hot?.dispose(stopWatching)
}
// a development server's reloads go through (its full reload, the reload on
// its first update after an error and its reload once it is back)
for (const event of ['vite:beforeFullReload', 'vite:beforeUpdate', 'vite:ws:disconnect'] as const)
  import.meta.hot?.on(event, disarmReloadGuard)
const disposeAppScale = installAppScale()
import.meta.hot?.dispose(disposeAppScale)
const disposeFocusVisibility = installFocusVisibility()
import.meta.hot?.dispose(disposeFocusVisibility)
// before any dialog can open, so modal layers leave the regions exposed
const disposeAnnouncer = installAnnouncer()
import.meta.hot?.dispose(disposeAnnouncer)
// whether Qivo can save, which pauses edits (store/planner.ts write())
const stopWatchingConnection = watchConnection(syncStatus, convex)
import.meta.hot?.dispose(stopWatchingConnection)
// a change waiting for the server, or typed text an editor has not sent; the
// Convex count also covers panels that call a mutation directly, past the
// desktop alerts' beats, claims, summaries and end, which are no change the
// person made (lib/notificationFeed.ts trackNotificationCall, which the
// leader's calls go through too)
const removeLeaveGuard = installLeaveGuard(
  () => P.hasUnsavedWork() || othersInFlight(convex.connectionState().inflightMutations) > 0,
)
import.meta.hot?.dispose(removeLeaveGuard)

function render(landing?: AuthLanding) {
  root.render(
    <AppLanguage preserveLanding={landing?.scrubbed}>
      <TooltipProvider>
        <LanguageAccount client={convex} saveLanguage={P.setLanguage}>
          {DEMO_MODE ? (
            <DemoGate />
          ) : (
            <>
              <AuthGate landing={landing!} />
              <AppUpdates />
            </>
          )}
          <SnapshotNotice />
          <DiscardPrompt />
        </LanguageAccount>
      </TooltipProvider>
    </AppLanguage>,
  )
}
