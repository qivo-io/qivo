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
import { LanguageSelect } from '../../i18n/LanguageSelect'
import { useText } from '../../i18n/text'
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
  const t = useText('settings')
  const common = useText('common')
  const sectionDetails = {
    appearance: {
      label: t('appearance'),
      icon: 'cog',
      hint: t('appearanceHint'),
    },
    notifications: {
      label: t('notifications'),
      icon: 'bell',
      hint: t('notificationsHint'),
    },
    inbox: { label: t('inbox'), icon: 'inbox', hint: t('inboxHint') },
    profile: { label: t('profile'), icon: 'user', hint: t('profileHint') },
    mcp: {
      label: t('mcpAccess'),
      icon: 'command',
      hint: DEMO_MODE ? t('demoUnavailable') : t('mcpHint'),
    },
  }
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
  const email = DEMO_MODE ? t('privateDemo') : profile?.email || t('noEmail')
  const { sections } = personalSettings[page]
  const label =
    page === 'preferences' ? common('settings.preferences') : personalSettings.account.label
  const detail = narrow ? sections.find((id) => id === section) : undefined
  const language = page === 'preferences' && !detail && (
    <SettingsField label={null} width={240}>
      <LanguageSelect />
    </SettingsField>
  )
  const legalLinks = page === 'preferences' && <LegalLinks className="settings-legal-links mt-6" />
  if (narrow && !detail) {
    return (
      <>
        <PageTitle>{label}</PageTitle>
        {language}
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
          <SettingsField label={t('signedInAs')} width={400}>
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
                      {profile.orgRole === 'admin'
                        ? t('emailAndRole', { email, role: ORG_ROLE_LABELS.admin })
                        : email}
                    </div>
                  </div>
                </>
              ) : (
                <div
                  data-account-profile={P.loaded ? 'unavailable' : 'loading'}
                  className="[flex:1] [min-width:0] [font-size:var(--fs-base)] [color:var(--text-2)]"
                >
                  {P.loaded ? t('profileFailed') : t('loadingProfile')}
                </div>
              )}
              <Button
                type="button"
                data-account-sign-out
                disabled={signingOut}
                onClick={() => {
                  const pending = P.signOut()
                  if (!pending) return
                  setSigningOut(true)
                  void pending.finally(() => setSigningOut(false))
                }}
              >
                {signingOut ? t('signingOut') : DEMO_MODE ? t('leaveDemo') : t('signOut')}
              </Button>
            </div>
          </SettingsField>
          {workSignIn?.required && (
            <SettingsField label={t('orgAccess')} width={400}>
              <Button onClick={() => workSignIn.start('required')} disabled={signingOut}>
                {t('viewSignIns')}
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
      {shown.includes('appearance') && (profile || language) && (
        <SettingsSection title={sectionDetails.appearance.label} className={sectionClass}>
          {language}
          {profile && (
            <UnsentScopeContext.Provider value={draftScope ?? pageScope}>
              <AppearanceSettings key={profile.id} />
            </UnsentScopeContext.Provider>
          )}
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
          description={DEMO_MODE ? undefined : t('mcpDescription')}
        >
          {DEMO_MODE ? (
            <DemoCapabilityNotice>{t('demoAgents')}</DemoCapabilityNotice>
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
function RetentionField({ me }: { me: Pick<UserVM, 'messageRetentionDays'> }) {
  const t = useText('settings')
  const cur = me.messageRetentionDays
  const known = cur == null || P.MESSAGE_RETENTION_DAYS.includes(cur)
  return (
    <SettingsField
      label={t('removeRead')}
      width={400}
      hint={
        cur == null ? undefined : (
          <>
            {t('retentionStart')}
            <br />
            {t('tasksKept')}
          </>
        )
      }
    >
      <NativeSelect
        value={cur == null ? 'never' : String(cur)}
        data-message-retention
        aria-label={t('removeRead')}
        onChange={(e) => {
          const v = e.target.value === 'never' ? null : Number(e.target.value)
          if (!P.setMessageRetention(v)) return
          window.showToast?.(v == null ? t('keepRead') : t('removeAfter', { count: v }))
        }}
        className="h-control w-60 bg-surface-1 font-sans text-base"
      >
        {P.MESSAGE_RETENTION_DAYS.map((d: number) => (
          <option key={d} value={d}>
            {t('afterDays', { count: d })}
          </option>
        ))}
        {!known && <option value={String(cur)}>{t('afterDays', { count: cur })}</option>}
        <option value="never">{t('never')}</option>
      </NativeSelect>
    </SettingsField>
  )
}

export function McpAccessSection() {
  const t = useText('settings')
  const access = useText('access')
  const steps = t('selectIdentity', {
    connectAs: '\uE000',
    me: '\uE001',
    createConnect: '\uE002',
    connect: '\uE003',
  }).split(/([\uE000-\uE003])/)
  const buttons = new Map([
    ['\uE000', access('connectAs')],
    ['\uE001', access('me')],
    ['\uE002', access('createConnect')],
    ['\uE003', access('connect')],
  ])
  const mcpUrl = `${import.meta.env.VITE_CONVEX_SITE_URL}/mcp`
  return (
    <div>
      <SettingsGroup legend={t('connectOAuth')} data-mcp-oauth="">
        <ol className="list-decimal space-y-3 pl-5 text-sm text-text-2">
          <li>
            {t('addServer')}
            <div className="mt-1">
              <CopyValue value={mcpUrl} label={t('copyAddress')} data-mcp-server-address="" />
            </div>
          </li>
          <li>{t('startConnection')}</li>
          <li>
            {steps.map((part) =>
              buttons.has(part) ? <strong key={part}>{buttons.get(part)}</strong> : part,
            )}
          </li>
        </ol>
      </SettingsGroup>
      {P.homeOrg ? <PersonalAgents key={P.CURRENT_USER} /> : <ConnectedApps />}
      <PersonalTokens mcpUrl={mcpUrl} />
      <p className="mt-4 text-sm text-text-2">{t('separateAccess')}</p>
    </div>
  )
}
