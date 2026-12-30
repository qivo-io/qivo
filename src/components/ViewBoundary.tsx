import { Component, type ReactNode, useId, useLayoutEffect, useSyncExternalStore } from 'react'
import { useText } from '../i18n/text'
import { useAfterPress } from '../lib/afterPress'
import { CodeWaitsForConnection, codeWaits, watchCodeWaits } from '../lib/lazyModule'
import { viewOfflineWords } from '../lib/noticeText'
import { reloadPage } from '../lib/pageHistory'
import { type SyncStatus, syncStatus } from '../lib/syncStatus'
import { isUpdateBlocked, subscribeUpdateSafety } from '../lib/updateSafety'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'

function ViewRecovery({ onBack, describedBy }: { onBack: () => void; describedBy: string }) {
  const t = useText('ui')
  const blocked = useSyncExternalStore(subscribeUpdateSafety, isUpdateBlocked, isUpdateBlocked)
  return (
    <div role="alert" data-view-recovery className="[padding:24px] [color:var(--text-2)]">
      <p id={describedBy}>{t('viewLoadFailed')}</p>
      {blocked && <p>{t('beforeReload')}</p>}
      <div className="flex flex-wrap gap-2 mt-3">
        <Button variant="outline" data-view-back onClick={onBack}>
          {t('backToWorkspace')}
        </Button>
        <Button
          data-view-reload
          disabled={blocked}
          onClick={() => {
            if (!isUpdateBlocked()) reloadPage()
          }}
        >
          {t('reload')}
        </Button>
      </div>
    </div>
  )
}

function ViewFallback({
  onBack,
  overlay,
  waiting,
  status,
}: {
  onBack: () => void
  overlay?: boolean
  waiting: boolean
  status: SyncStatus
}) {
  const t = useText('ui')
  const describedBy = useId()
  const deferred = useSyncExternalStore(status.subscribe, status.offlineDeferred)
  const held = useAfterPress(deferred)
  const loading = waiting && (held || deferred)
  useLayoutEffect(() => {
    if (waiting && !loading) return status.offlineShown()
  }, [loading, status, waiting])
  const offline = waiting && !loading ? viewOfflineWords() : null
  const title = loading ? t('loading') : (offline?.title ?? t('viewUnavailable'))
  const content = waiting ? (
    <div role={loading ? 'status' : 'alert'} className="[padding:24px] [color:var(--text-2)]">
      <p className="[color:var(--text)] [font-weight:600]">{title}</p>
      {offline && <p id={describedBy}>{offline.line}</p>}
      <div className="flex gap-2 mt-3">
        <Button variant="outline" onClick={onBack}>
          {t('backToWorkspace')}
        </Button>
      </div>
    </div>
  ) : (
    <ViewRecovery onBack={onBack} describedBy={describedBy} />
  )
  return overlay ? (
    <Dialog open onOpenChange={(open) => !open && onBack()}>
      <DialogContent
        aria-describedby={loading ? undefined : describedBy}
        overlayClassName="z-[100]"
        className="z-[101]"
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {content}
      </DialogContent>
    </Dialog>
  ) : (
    content
  )
}

type ViewBoundaryProps = { children: ReactNode; status?: SyncStatus } & (
  | { onBack: () => void; overlay?: boolean }
  /** Shown in place of the children while their code waits for the
      connection. Any other failure goes to the boundary above instead. */
  | { whileWaiting: ReactNode }
)

/** A missing route chunk must not unmount the shell, drafts or update monitor.
 * A view whose code waits for the connection (lib/lazyModule) says so and
 * mounts again once it may load. Any other failure offers a reload. */
export class ViewBoundary extends Component<
  ViewBoundaryProps,
  { error: { cause: unknown } | null }
> {
  override state: { error: { cause: unknown } | null } = { error: null }
  private stopListening = () => {}

  static getDerivedStateFromError(cause: unknown) {
    return { error: { cause } }
  }

  private get status() {
    return this.props.status ?? syncStatus
  }

  override componentDidMount() {
    this.stopListening = watchCodeWaits(this.status, () => this.resumeIfReady())
    // an error here means it shows again after it was hidden (KeptView.tsx)
    if (this.state.error) this.showAgain()
  }

  /** Tries the children again as one mounted anew would: hidden, the
      boundary did not hear the connection come back. */
  private showAgain() {
    if (this.state.error?.cause instanceof CodeWaitsForConnection) this.resumeIfReady()
    else this.setState({ error: null })
  }

  // the connection can come back between the refusal and this catch
  override componentDidCatch() {
    this.resumeIfReady()
  }

  /** Mounts the children again once code that waited for the connection may load. */
  private resumeIfReady() {
    const cause = this.state.error?.cause
    if (cause instanceof CodeWaitsForConnection && !codeWaits(this.status))
      this.setState({ error: null })
  }

  override componentWillUnmount() {
    this.stopListening()
  }

  override render() {
    const { error } = this.state
    if (!error) return this.props.children
    const waiting = error.cause instanceof CodeWaitsForConnection
    if ('whileWaiting' in this.props) {
      if (waiting) return this.props.whileWaiting
      throw error.cause
    }
    const { onBack, overlay } = this.props
    return <ViewFallback onBack={onBack} overlay={overlay} waiting={waiting} status={this.status} />
  }
}
