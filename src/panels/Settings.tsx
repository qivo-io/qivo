/* Settings navigation, access redirects and page composition. */
import { useEffect as useEffectS, useRef as useRefS, useState as useStateS } from 'react'
import { Button } from '@/components/ui/button'
import { DOCS_PAGE } from '../../convex/lib/legalPages'
import { MoreBelow } from '../components/MoreBelow'
import { navRow } from '../components/navRow'
import { Icon } from '../components/qivo'
import { WorkspacePageHeader, WorkspaceShell } from '../components/WorkspaceShell'
import { useText } from '../i18n/text'
import type { ApiAccessEntry } from '../lib/apiAccess'
import { settingsPageKey } from '../lib/closingMoves'
import { restoreFocus } from '../lib/focusVisibility'
import { useUnsentScope } from '../lib/leaveGuard'
import { personalSettings, personalSettingsPage } from '../lib/personalSettings'
import { projectPageRef } from '../lib/router'
import { useMobile } from '../lib/useMobile'
import { websitePageHref } from '../lib/websitePages'
import { P } from '../store/planner'
import { BillingSettings } from './BillingSettings'
import '../styles/settings-layout.css'
import '../styles/mobile-settings.css'
import { AccountPage } from './settings/AccountSettings'
import { OrgApiAccessPage } from './settings/ApiAccessSettings'
import { ArchivedTasksPage } from './settings/ArchivedTasks'
import { DeletedItemsPage } from './settings/DeletedItems'
import { DesktopSettingsPage } from './settings/DesktopSettings'
import { OrgLabelsPage } from './settings/LabelsSettings'
import { OrgGeneralPage } from './settings/OrganizationSettings'
import { ArchivedProjectsPage, OrgProjectsPage } from './settings/ProjectLists'
import { ProjectPage } from './settings/ProjectSettings'
import { OrgTeamsPage, TeamPage } from './settings/TeamSettings'
import { OrgUsersPage } from './settings/UsersSettings'
import { McpDialogContext } from './settings/useMcpDialog'
import { usePersonSettings } from './settings/usePersonSettings'
import { useProjectSettings } from './settings/useProjectSettings'
import { useTeamSettings } from './settings/useTeamSettings'

function SettingsScreen({
  page: requestedPage,
  setPage,
  resetPage = setPage,
  onKeepSection,
  onBackPage = setPage,
  onExit,
  onNewProject,
  onNewSubProject,
  archivedTasksProject = null,
  onOpenArchivedTasks,
  onOpenArchivedTask,
  taskOpen = false,
  onProjectGone,
}: {
  page: string
  /** the person's move to another page, which asks first while the page
      holds unsent text */
  setPage: (page: string) => void
  resetPage?: (page: string) => void
  onKeepSection?: (page: string) => void
  onBackPage?: (page: string) => void
  onExit: () => void
  onNewProject: () => void
  /** opens New sub-project; `onCreated` hears the id of the sub-project
      it created and whether the server stored it, which Settings ›
      Projects keeps in its open list until a loaded batch holds it or,
      once stored, tells that it does not */
  onNewSubProject: (
    parent: string,
    focusAfterClose?: () => HTMLElement | null,
    onCreated?: (id: string, saved: Promise<{ num: number } | null>, name: string) => void,
  ) => void
  /** the project Archived tasks opens on, or null for the current scope's */
  archivedTasksProject?: string | null
  /** opens Archived tasks on one project, from a project row's menu */
  onOpenArchivedTasks: (projectId: string) => void
  /** opens a task of Archived tasks, by its handle or reference, in the
      task window over the page, which keeps its choice, search and page */
  onOpenArchivedTask?: (task: string) => void
  /** whether that task window shows over the page; Escape then closes the
      window, not Settings, and Archived tasks reads its page again once it
      closes */
  taskOpen?: boolean
  /** told the id of a project the person archived or deleted here, with
      its parent, null for a top-level project */
  onProjectGone?: (id: string, parent: string | null) => void
}) {
  const narrow = useMobile()
  const t = useText('settings')
  const common = useText('common')
  const preferences = common('settings.preferences')
  const settings = common('settings.title')
  const draftScope = useUnsentScope()
  const [mcpDialog, setMcpDialog] = useStateS(false)
  const page = settingsPageKey(requestedPage, narrow, {
    draft: draftScope.held().length > 0,
    mcpDialog,
  })
  const personal = personalSettingsPage(page)
  const sectionPage = narrow ? page : requestedPage
  const key = narrow && personal === page ? `${page}-menu` : (personal ?? page)
  const admin = P.isAdmin()
  const desktopSettings = window.qivoDesktop?.isElectron ? window.qivoDesktop.settings : undefined
  // Only home-organization team leaders and admins can open team settings.
  // The Teams item and the org-teams check read the signed-in person's own
  // memberships (P.isTeamLeader), which the workspace's root part sends; a
  // team's page decides from the server's answer (teamRead).
  const myTeams = P.teams.filter((t) => t.org === P.homeOrg && P.isTeamLeader(t.id))
  /* A project page's read of its settings, for the check below, the
     phone's Back and the page itself, which takes it as a prop rather than
     watching it a second time, so the check and the page follow one read.
     The page names its project by id, or a numbered page by its
     organization and number (lib/router.ts projectPageRef), never an id
     made of the key's text. */
  const projectPage = projectPageRef(page)
  const projectRead = useProjectSettings(projectPage)
  /* A team page's read of the team and the caller's rights, for the check
     below and the page itself, as the project page's. */
  const teamRead = useTeamSettings(page.startsWith('team:') ? page.slice(5) : null)
  /* A user page's read of its person, for the check below and the phone's
     user page, which takes it as a prop, as the project page's. */
  const personRead = usePersonSettings(page.startsWith('user:') ? page.slice(5) : null)

  useEffectS(() => {
    const h = (e: KeyboardEvent) => {
      // the task window over the page takes its own Escape
      if (e.key === 'Escape' && !e.defaultPrevented && !taskOpen) onExit()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onExit, taskOpen])

  useEffectS(() => {
    if (narrow && page !== requestedPage) onKeepSection?.(page)
  }, [narrow, page, requestedPage, onKeepSection])

  // A page change or resize can remove the focused control. The desktop rail
  // and sections that stay mounted keep focus on their own.
  const contentRef = useRefS<HTMLDivElement>(null)
  const shownPage = useRefS({ page, narrow })
  useEffectS(() => {
    if (shownPage.current.page === page && shownPage.current.narrow === narrow) return
    shownPage.current = { page, narrow }
    const active = document.activeElement
    if (active && active !== document.body) return
    restoreFocus(contentRef.current?.querySelector<HTMLElement>('h1, [data-settings-item]'))
  }, [page, narrow])

  /* A project page whose Archive or delete window is open. Its project may
     leave the board meanwhile: the delivery of its own delete usually lands
     before the answer, and the page then moves on by itself to where the
     delete leads, or a refused delete or someone else's change took it. The
     check below keeps the page while the window is open, so the window keeps
     what was typed in it, and runs again once the person closes it. After
     the window's own archive or delete the hold lasts until the page moves
     on, which can wait a moment (ProjectSettings.tsx onHolding). Cleared
     with every page change. */
  const [holdingProject, setHoldingProject] = useStateS<string | null>(null)
  useEffectS(() => {
    setHoldingProject(null)
  }, [page])

  /* The account and period Billing's View credentials opens API access on,
     as App hands Archived tasks its project. API access takes it for its
     first read and lets it go at once, and any other page drops it, so
     opening API access again from the menu starts on its own defaults.
     Settings keeps it in its own state: the address stays
     settings/org-api, and a reload opens the page on its defaults. */
  const [apiEntry, setApiEntry] = useStateS<ApiAccessEntry | null>(null)
  useEffectS(() => {
    if (page !== 'org-api') setApiEntry(null)
  }, [page])

  // keep the page valid for the current user
  useEffectS(() => {
    if (page === 'desktop' && !desktopSettings) {
      resetPage('preferences')
    } else if (page.indexOf('project:') === 0) {
      // the server's answer decides, whether or not the workspace holds the
      // project; nothing moves while it loads, refreshes or failed. The
      // window holds the project its answer named, by that project's id,
      // whichever form the page names it by
      const gone = projectRead.state === 'unavailable' || projectRead.state === 'archived'
      const held = holdingProject !== null && holdingProject === projectRead.answer?.project.id
      if (projectPage === null || (gone && !held)) resetPage('preferences')
    } else if (page.indexOf('team:') === 0) {
      // the server's answer decides, whether or not the workspace holds the
      // team; nothing moves while it loads, refreshes or failed
      const gone =
        teamRead.state === 'unavailable' ||
        (teamRead.state === 'ok' && !teamRead.answer?.can_manage)
      if (gone) resetPage('preferences')
    } else if (page.startsWith('user:')) {
      // the server's answer decides, whether or not the workspace holds the
      // person; a guest has no person page; nothing moves while it loads,
      // refreshes or failed
      if (!admin) resetPage('preferences')
      else if (
        personRead.state === 'unavailable' ||
        (personRead.state === 'ok' && personRead.answer?.person.org_role === 'guest')
      )
        resetPage('org-users')
    } else if (page === 'org-teams') {
      // the one org- page a team leader reaches without being an admin
      if (!admin && !myTeams.length) resetPage('preferences')
    } else if (page.indexOf('org-') === 0 && !admin) {
      resetPage('preferences')
    }
  })

  // Organization settings belong to the home organization. Projects can span
  // organizations, so their navigation remains outside that group.
  // Personal settings come first in both the desktop rail and the phone menu.
  const groups = [
    {
      label: common('settings.mine'),
      items: [
        { id: 'preferences', label: preferences, icon: 'sliders' },
        { id: 'account', label: personalSettings.account.label, icon: 'user' },
        ...(desktopSettings ? [{ id: 'desktop', label: t('desktopApp'), icon: 'monitor' }] : []),
      ],
    },
  ]
  const orgItems = []
  if (admin)
    orgItems.push(
      { id: 'org-general', label: t('general'), icon: 'cog' },
      { id: 'org-billing', label: t('billing'), icon: 'chart' },
      { id: 'org-users', label: t('users'), icon: 'people' },
      { id: 'org-api', label: t('apiAccess'), icon: 'key' },
    )
  // a team leader manages their own team without being an org admin
  if (admin || myTeams.length) orgItems.push({ id: 'org-teams', label: t('teams'), icon: 'layers' })
  if (admin) orgItems.push({ id: 'org-labels', label: t('labels'), icon: 'tag' })
  if (orgItems.length) groups.push({ label: t('organization'), items: orgItems })
  groups.push({
    label: t('projects'),
    items: [
      { id: 'projects', label: t('allProjects'), icon: 'layers' },
      // Keep the archive discoverable even when empty.
      { id: 'projects-archived', label: t('archivedProjects'), icon: 'archive' },
      // the menus' "Archived tasks" entries open it on their project
      { id: 'projects-archived-tasks', label: t('archivedTasks'), icon: 'inbox' },
      // every role has one, listing what each person may see and restore
      { id: 'projects-deleted', label: t('deletedItems'), icon: 'trash' },
    ],
  })
  let content = null
  if (personal)
    content = (
      <McpDialogContext.Provider value={setMcpDialog}>
        <AccountPage
          page={personal}
          narrow={narrow}
          section={sectionPage.startsWith('account-') ? sectionPage.slice(8) : undefined}
          draftScope={draftScope}
          setPage={setPage}
          onBackPage={onBackPage}
        />
      </McpDialogContext.Provider>
    )
  else if (page === 'desktop' && desktopSettings)
    content = <DesktopSettingsPage settings={desktopSettings} />
  else if (page === 'projects')
    content = (
      <OrgProjectsPage
        setPage={setPage}
        onNewProject={onNewProject}
        onNewSubProject={onNewSubProject}
        onOpenArchivedTasks={onOpenArchivedTasks}
      />
    )
  else if (page === 'projects-archived') content = <ArchivedProjectsPage />
  else if (page === 'projects-archived-tasks')
    content = (
      <ArchivedTasksPage
        initialProject={archivedTasksProject}
        onOpenTask={onOpenArchivedTask}
        taskOpen={taskOpen}
      />
    )
  else if (page === 'projects-deleted') content = <DeletedItemsPage />
  else if (page === 'org-general') content = <OrgGeneralPage setPage={setPage} />
  else if (page === 'org-billing')
    content = (
      <BillingSettings
        setPage={setPage}
        onViewCredentials={(entry) => {
          setApiEntry(entry)
          setPage('org-api')
        }}
      />
    )
  else if (page === 'org-api')
    content = <OrgApiAccessPage entry={apiEntry} onEntryUsed={() => setApiEntry(null)} />
  else if (page === 'org-users' || page.startsWith('user:'))
    content = (
      <OrgUsersPage
        narrow={narrow}
        person={page.startsWith('user:') ? personRead : null}
        setPage={setPage}
        onBackPage={onBackPage}
      />
    )
  else if (page === 'org-teams') content = <OrgTeamsPage setPage={setPage} />
  else if (page === 'org-labels') content = <OrgLabelsPage />
  else if (page.indexOf('team:') === 0)
    content = (
      <TeamPage teamId={page.slice(5)} read={teamRead} setPage={setPage} onBackPage={onBackPage} />
    )
  else if (page.indexOf('project:') === 0)
    content = (
      <ProjectPage
        project={projectPage ?? page.slice(8)}
        read={projectRead}
        setPage={setPage}
        onBackPage={onBackPage}
        onProjectGone={onProjectGone}
        onHolding={setHoldingProject}
      />
    )

  const navigation = (
    <aside className="settings-navigation" aria-label={common('settings.navigation')}>
      {!narrow && (
        <div className="[flex-shrink:0] [padding:8px_12px]">
          <Button
            type="button"
            variant="ghost"
            onClick={onExit}
            data-settings-back
            title={t('backShortcut')}
            className="menu-control w-full justify-start text-text-2"
          >
            <Icon name="chevronRight" size={16} className="[transform:rotate(180deg)]" />
            {t('back')}
          </Button>
        </div>
      )}
      <div className="settings-nav-scroll">
        {groups.map((g) => (
          <div key={g.items[0].id} className="[margin-bottom:24px]">
            <div className="[font-size:var(--fs-xs)] [font-weight:600] [color:var(--text-2)] [padding:0_8px_8px]">
              {g.label}
            </div>
            <div className="[display:flex] [flex-direction:column] [gap:1px]">
              {g.items.map((item) => {
                // Detail pages keep their parent list selected.
                const active =
                  page === item.id ||
                  (item.id === 'org-users' && page.startsWith('user:')) ||
                  (item.id === 'org-teams' && page.indexOf('team:') === 0) ||
                  (item.id === 'projects' && page.indexOf('project:') === 0)
                return (
                  <Button
                    type="button"
                    key={item.id}
                    data-settings-item={item.id}
                    data-on={active ? '' : undefined}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      if (item.id === personal) return
                      setPage(item.id)
                    }}
                    // a quiet row lit by `data-on`, like every other "you are
                    // here" control (deviation #232)
                    variant="quiet"
                    className={`${navRow} rounded-sm`}
                  >
                    <Icon name={item.icon} size={16} />
                    <span className="[overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]">
                      {item.label}
                    </span>
                    <Icon name="chevronRight" size={16} className="settings-menu-chevron" />
                  </Button>
                )
              })}
            </div>
          </div>
        ))}
        <MoreBelow />
      </div>
      <div className="settings-nav-footer">
        <Button
          asChild
          noTooltip
          variant="quiet"
          className={`${navRow} settings-docs-link rounded-sm`}
        >
          {/* a new tab, or the system browser in the desktop app, keeps
              unsent text on the page */}
          <a href={websitePageHref(DOCS_PAGE.path)} target="_blank" rel="noopener noreferrer">
            <Icon name="book" size={16} />
            <span className="[overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]">
              {t('documentation')}
            </span>
            <Icon name="arrowUpRight" size={14} className="ml-auto" />
          </a>
        </Button>
      </div>
    </aside>
  )
  const isMenu = narrow && page === 'menu'
  // This parent control lives outside the reading pane. A long roster or
  // Manage people jump must never scroll away the way back to its parent.
  const backTo = (destination: string) => t('backTo', { destination })
  const mobileParent = (() => {
    if (page === 'menu') return { page: null, label: t('backToPlanner') }
    if (personal && page !== personal)
      return {
        page: personal,
        label: backTo(personal === 'preferences' ? preferences : personalSettings.account.label),
      }
    if (page.startsWith('user:')) return { page: 'org-users', label: backTo(t('users')) }
    if (page.startsWith('team:')) return { page: 'org-teams', label: backTo(t('teams')) }
    if (page.startsWith('project:')) {
      // a sub-project's parent from the server's answer, which a top-level
      // project and a page still loading do not have
      const parent = projectRead.answer?.parent ?? projectRead.archived?.parent ?? null
      return parent
        ? { page: `project:${parent.id}`, label: backTo(parent.name) }
        : { page: 'projects', label: backTo(t('projects')) }
    }
    return { page: 'menu', label: t('backToSettings') }
  })()
  return (
    <WorkspaceShell
      className="settings-shell"
      header={
        narrow ? (
          <header className="settings-mobile-header">
            <Button
              type="button"
              variant="ghost"
              data-settings-back
              className="settings-mobile-header-back"
              aria-label={mobileParent.label}
              title={mobileParent.label}
              onClick={() => (mobileParent.page ? onBackPage(mobileParent.page) : onExit())}
            >
              <Icon name="chevronLeft" size={16} />
              {t('back')}
            </Button>
            <h1>{settings}</h1>
          </header>
        ) : (
          <WorkspacePageHeader label={settings} icon="cog" />
        )
      }
    >
      {!narrow && navigation}
      <main data-screen-label={settings} className="settings-main">
        <div className="settings-content-frame">
          <div
            key={key}
            ref={contentRef}
            data-settings-page={page}
            className="settings-content-scroll"
          >
            {isMenu ? navigation : content}
          </div>
        </div>
      </main>
    </WorkspaceShell>
  )
}

export { SettingsScreen }
