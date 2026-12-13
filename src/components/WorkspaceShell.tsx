import { type ReactNode, useContext, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useRootMark } from '@/lib/rootMark'
import { useHiddenViewMark } from '@/lib/viewHidden'
import { Icon } from './qivo'
import { ToolbarHost } from './useWorkspaceBar'

export function WorkspaceBar({
  kind,
  children,
}: {
  kind: 'overview' | 'inbox' | 'sync'
  children: ReactNode
}) {
  const bar = useRef<HTMLDivElement>(null)
  useHiddenViewMark(bar, kind)
  return (
    <WorkspaceToolbar>
      <div ref={bar} data-workspace-bar={kind}>
        <div
          data-filter-well
          className="flex w-max items-center gap-1 rounded-md border border-border bg-background p-1 whitespace-nowrap"
        >
          {children}
        </div>
      </div>
    </WorkspaceToolbar>
  )
}

/** Controls retain their view's state while sharing a row above the view. */
export function WorkspaceToolbar({ children }: { children: ReactNode }) {
  const host = useContext(ToolbarHost)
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
  // the floating notices line up with the workspace column (float-stack.css)
  useRootMark('workspace-shell')
  return (
    <ToolbarHost.Provider value={toolbarHost}>
      <div
        data-hidden-view={hidden ? 'workspace' : undefined}
        className={
          hidden ? `workspace-shell ${className} ${HIDDEN}` : `workspace-shell ${className}`
        }
      >
        <div className="workspace-header">{header}</div>
        <div className="workspace-toolbar" ref={setToolbarHost} />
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
