import { useContext, useState } from 'react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { CopyValue } from '../../components/CopyValue'
import { LegalLinks } from '../../components/LegalLink'
import { Avatar, Icon } from '../../components/qivo'
import {
  PageTitle,
  SettingsField,
  SettingsGroup,
  SettingsSection,
} from '../../components/settingsPage'
import { DEMO_MODE } from '../../lib/demoMode'
import { type UnsentScope, UnsentScopeContext } from '../../lib/leaveGuard'
import {
  type PersonalSection,
  type PersonalSettingsPage,
  personalSettings,
} from '../../lib/personalSettings'
import { WorkSignInContext } from '../../lib/workSignIn'
import type { UserVM } from '../../store/planner'
import { P } from '../../store/planner'
import { usePlannerVersion } from '../../store/usePlannerVersion'
import { AppearanceSettings } from '../AppearanceSettings'
import { ConnectedApps } from '../ConnectedApps'
import { BackLink, DemoCapabilityNotice } from './controls'
import { NotificationDeliveryField } from './NotificationDeliveryField'
import { NotificationPreferencesField } from './NotificationPreferencesField'
import { PersonalAgents } from './PersonalAgents'
import { PersonalTokens } from './PersonalTokens'
import { AvatarField, NameField } from './ProfileControls'

const sectionDetails = {
  appearance: {
    label: 'Appearance',
    icon: 'cog',
    hint: 'Theme, background, Roadmap and code blocks',
  },
  notifications: {
    label: 'Notifications',
    icon: 'bell',
    hint: 'Inbox, email and desktop alerts',
  },
  inbox: { label: 'Inbox', icon: 'inbox', hint: 'How long to keep read messages' },
  profile: { label: 'Profile', icon: 'user', hint: 'Name, picture and sign out' },
  mcp: {
    label: 'MCP access',
    icon: 'command',
    hint: DEMO_MODE ? 'Unavailable in the demo' : 'Connected apps, tokens and personal agents',
  },
}

export function AccountPage({
  page,
  narrow = false,
  section,
  draftScope,
  setPage,
  onBackPage = setPage,
}: {
  page: PersonalSettingsPage
  narrow?: boolean
  section?: string
  draftScope?: UnsentScope
  setPage: (page: string) => void
  onBackPage?: (page: string) => void
}) {
  const [signingOut, setSigningOut] = useState(false)
  const workSignIn = useContext(WorkSignInContext)
  const pageScope = useContext(UnsentScopeContext)
  // P.rootStale, read below, changes with the store's health
  usePlannerVersion('health')
  // the person's seat once the store has loaded. AuthGate mounts the app
  // only then, so it is there today; a missing one says so rather than
  // showing an empty name as the saved one
  const profile = P.loaded ? P.user(P.CURRENT_USER) : undefined
  // the profile is the root part's, which may be out of date after a
  // reconnect or while the socket is down (P.rootStale). The card says so
  // in its state attribute only, and the name and picture stay editable,
  // since each save sends its base and the server refuses a stale one
  const stale = !!profile && P.rootStale()
  const { label, sections } = personalSettings[page]
  const detail = narrow ? sections.find((id) => id === section) : undefined
  const legalLinks = page === 'preferences' && <LegalLinks className="settings-legal-links mt-6" />
  if (narrow && !detail) {
    return (
      <>
        <PageTitle>{label}</PageTitle>
        <div className="settings-mobile-menu-list">
          {sections.map((id) => (
            <Button
              key={id}
              variant="unstyled"
              className="settings-mobile-menu-row"
              data-settings-account-section={id}
              onClick={() => setPage(`account-${id}`)}
            >
              <Icon name={sectionDetails[id].icon} size={20} />
              <span className="settings-mobile-menu-copy">
                <span>{sectionDetails[id].label}</span>
                <span>{sectionDetails[id].hint}</span>
              </span>
              <Icon name="chevronRight" size={16} />
            </Button>
          ))}
        </div>
        {legalLinks}
      </>
    )
  }
  const shown: readonly PersonalSection[] = detail ? [detail] : sections
  const sectionClass = narrow ? 'border-0 [&>legend]:hidden' : undefined
  const keepProfile = detail === 'mcp' && !!draftScope?.held().length
  return (
    <div data-settings-account-detail={detail}>
      {narrow && <BackLink to={label} onClick={() => onBackPage(page)} />}
      <PageTitle>{detail ? sectionDetails[detail].label : label}</PageTitle>
      {(shown.includes('profile') || keepProfile) && (
        <SettingsSection
          title={sectionDetails.profile.label}
          className={keepProfile ? 'hidden' : sectionClass}
        >
          <SettingsField label="Signed in as" width={400}>
            <div
              data-account-profile={profile ? (stale ? 'stale' : 'current') : undefined}
              aria-busy={stale || undefined}
              className="[display:flex] [align-items:center] [gap:8px] [padding:8px] [border-radius:var(--r-md)] [border:1px_solid_var(--border)] [background:var(--surface-1)]"
            >
              {profile ? (
                <>
                  <Avatar id={profile.id} size={40} />
                  <div className="[flex:1] [min-width:0]">
                    <div className="[font-size:var(--fs-base)] [font-weight:600] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]">
                      {profile.name}
                    </div>
                    <div
                      data-account-email
                      className="[font-size:var(--fs-xs)] [color:var(--text-2)] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]"
                    >
                      {DEMO_MODE ? 'Private demo' : profile.email || 'no email address'}
                      {profile.orgRole === 'admin' ? `, ${ORG_ROLE_LABELS.admin}` : ''}
                    </div>
                  </div>
                </>
              ) : (
                <div
                  data-account-profile={P.loaded ? 'unavailable' : 'loading'}
                  className="[flex:1] [min-width:0] [font-size:var(--fs-base)] [color:var(--text-2)]"
                >
                  {P.loaded ? 'Your profile could not be loaded.' : 'Loading your profile…'}
                </div>
              )}
              <Button
                type="button"
                disabled={signingOut}
                onClick={() => {
                  const pending = P.signOut()
                  if (!pending) return
                  setSigningOut(true)
                  void pending.finally(() => setSigningOut(false))
                }}
              >
                {signingOut ? 'Signing out…' : DEMO_MODE ? 'Leave demo' : 'Sign out'}
              </Button>
            </div>
          </SettingsField>
          {workSignIn?.required && (
            <SettingsField label="Organization access" width={400}>
              <Button onClick={() => workSignIn.start('required')} disabled={signingOut}>
                View required sign-ins
              </Button>
            </SettingsField>
          )}
          {profile && (
            <div className="settings-profile-fields grid w-full max-w-[470px] grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-6 [&>.settings-field]:mb-0">
              <AvatarField user={profile} />
              <UnsentScopeContext.Provider value={draftScope ?? pageScope}>
                <NameField me={profile} />
              </UnsentScopeContext.Provider>
            </div>
          )}
        </SettingsSection>
      )}
      {profile && shown.includes('appearance') && (
        <SettingsSection title={sectionDetails.appearance.label} className={sectionClass}>
          <UnsentScopeContext.Provider value={draftScope ?? pageScope}>
            <AppearanceSettings key={profile.id} />
          </UnsentScopeContext.Provider>
        </SettingsSection>
      )}
      {profile && shown.includes('notifications') && (
        <SettingsSection title={sectionDetails.notifications.label} className={sectionClass}>
          <NotificationPreferencesField linked={!narrow && section === 'notifications'} />
          <NotificationDeliveryField />
        </SettingsSection>
      )}
      {profile && shown.includes('inbox') && (
        <SettingsSection title={sectionDetails.inbox.label} className={sectionClass}>
          <RetentionField me={profile} />
        </SettingsSection>
      )}
      {shown.includes('mcp') && (
        <SettingsSection
          title={sectionDetails.mcp.label}
          className={sectionClass}
          description={
            DEMO_MODE
              ? undefined
              : 'Connect an AI agent to work in Qivo on your behalf, using your permissions.'
          }
        >
          {DEMO_MODE ? (
            <DemoCapabilityNotice>
              External agent connections and credentials are unavailable in the demo.
            </DemoCapabilityNotice>
          ) : (
            <McpAccessSection />
          )}
        </SettingsSection>
      )}
      {!narrow && legalLinks}
    </div>
  )
}

// Retention is shared across the account's seats; null in this view means Never.
// Preserve custom values outside the preset choices when rendering the picker.
const days = (n: number) => n + (n === 1 ? ' day' : ' days')

function RetentionField({ me }: { me: Pick<UserVM, 'messageRetentionDays'> }) {
  const cur = me.messageRetentionDays
  const known = cur == null || P.MESSAGE_RETENTION_DAYS.includes(cur)
  return (
    <SettingsField
      label="Remove read messages"
      width={400}
      hint={
        cur == null ? undefined : (
          <>
            The period starts when you read the latest message on a task
            <br />
            Tasks and comments are kept
          </>
        )
      }
    >
      <NativeSelect
        value={cur == null ? 'never' : String(cur)}
        data-message-retention
        aria-label="Remove read messages"
        onChange={(e) => {
          const v = e.target.value === 'never' ? null : Number(e.target.value)
          if (!P.setMessageRetention(v)) return
          window.showToast?.(
            v == null
              ? 'Read messages are kept until you remove them'
              : `Read messages are removed after ${days(v)}`,
          )
        }}
        className="h-control w-60 bg-surface-1 font-sans text-base"
      >
        {P.MESSAGE_RETENTION_DAYS.map((d: number) => (
          <option key={d} value={d}>
            After {days(d)}
          </option>
        ))}
        {!known && <option value={String(cur)}>After {days(cur)}</option>}
        <option value="never">Never</option>
      </NativeSelect>
    </SettingsField>
  )
}

export function McpAccessSection() {
  const mcpUrl = `${import.meta.env.VITE_CONVEX_SITE_URL}/mcp`
  return (
    <div>
      <SettingsGroup legend="Connect with OAuth" data-mcp-oauth="">
        <ol className="list-decimal space-y-3 pl-5 text-sm text-text-2">
          <li>
            Add this server address in your assistant’s MCP settings.
            <div className="mt-1">
              <CopyValue value={mcpUrl} label="Copy address" data-mcp-server-address="" />
            </div>
          </li>
          <li>Start the connection from your assistant and sign in to Qivo.</li>
          <li>
            Under <strong>Connect as</strong>, keep <strong>Me</strong> to use your name. If
            available, choose or create a personal agent to give your assistant its own name and
            Inbox. Select <strong>Create and connect</strong> for a new agent or{' '}
            <strong>Connect</strong> for Me or an existing agent.
          </li>
        </ol>
      </SettingsGroup>
      {P.homeOrg ? <PersonalAgents key={P.CURRENT_USER} /> : <ConnectedApps />}
      <PersonalTokens mcpUrl={mcpUrl} />
      <p className="mt-4 text-sm text-text-2">
        For separate project access, an admin can create an organization agent in Settings →
        Organization → Users.
      </p>
    </div>
  )
}
