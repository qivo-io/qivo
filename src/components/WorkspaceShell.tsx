import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useRootMark } from '@/lib/rootMark'
import { Icon } from './qivo'

/** The toolbar row's element, and a claim a toolbar holds while it shows. */
const ToolbarHost = createContext<{ host: HTMLElement | null; claim: () => () => void }>({
  host: null,
  claim: () => () => {},
})

/** Controls retain their view's state while sharing a row above both panels. */
export function WorkspaceToolbar({ children }: { children: ReactNode }) {
  const { host, claim } = useContext(ToolbarHost)
  // A hidden kept view's effects stop (KeptView.tsx), so only the shown
  // view's toolbar holds its claim and marks the row as filled.
  useLayoutEffect(() => (host ? claim() : undefined), [host, claim])
  return host ? createPortal(children, host) : null
}

/* A hidden shell takes no room, draws nothing and takes no focus, and
   keeps its elements' layout: it holds a view that stays loaded
   (KeptView.tsx) while another page owns the screen. Not `inert`, for
   the reason KeptView gives. */
const HIDDEN = '[content-visibility:hidden] !h-0'

/** The workspace frame: `header`, a toolbar row views portal into,
    `navigation` and `children`. A `hidden` shell stays in the page out of
    sight and out of use. */
export function WorkspaceShell({
  className = '',
  hidden = false,
  header,
  navigation,
  children,
}: {
  className?: string
  hidden?: boolean
  header: ReactNode
  navigation?: ReactNode
  children: ReactNode
}) {
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const [toolbars, setToolbars] = useState(0)
  const toolbar = useMemo(
    () => ({
      host: toolbarHost,
      claim: () => {
        setToolbars((count) => count + 1)
        return () => setToolbars((count) => count - 1)
      },
    }),
    [toolbarHost],
  )
  // the floating notices line up with the workspace column (float-stack.css)
  useRootMark('workspace-shell')
  return (
    <ToolbarHost.Provider value={toolbar}>
      <div
        data-hidden-view={hidden ? 'workspace' : undefined}
        className={
          hidden ? `workspace-shell ${className} ${HIDDEN}` : `workspace-shell ${className}`
        }
      >
        <div className="workspace-header">{header}</div>
        {/* data-filled: a shown view's controls are in the row (styles/flat.css) */}
        <div
          className="workspace-toolbar"
          data-filled={toolbars > 0 ? '' : undefined}
          ref={setToolbarHost}
        />
        {navigation}
        {children}
      </div>
    </ToolbarHost.Provider>
  )
}

export function WorkspaceHeader({
  left,
  actions,
  children,
}: {
  left?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <header className="planner-topbar">
      <div className="planner-view-row">
        <div className="workspace-header-context" data-scope-crumb>
          {left}
        </div>
        <div className="workspace-header-center">{children}</div>
        <div className="workspace-header-actions">{actions}</div>
      </div>
    </header>
  )
}

/** A single current page is a heading, with the same well as the view selector. */
export function WorkspacePageHeader({
  label,
  icon,
  left,
  actions,
}: {
  label: string
  icon: string
  left?: ReactNode
  actions?: ReactNode
}) {
  return (
    <WorkspaceHeader left={left} actions={actions}>
      <div data-view-switch data-page-header={label}>
        <div className="workspace-page-pill">
          <h1 className="workspace-page-current">
            <Icon name={icon} size={16} />
            {label}
          </h1>
        </div>
      </div>
    </WorkspaceHeader>
  )
}
