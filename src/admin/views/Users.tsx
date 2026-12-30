/* Users: cross-org account search and recovery actions. */
import type { FunctionReturnType } from 'convex/server'
import { useContext, useEffect, useRef, useState } from 'react'
import { FilterSearch } from '@/components/FilterSearch'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NativeSelect } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { languageNames } from '@/i18n/locales'
import { useCurrentLocale, useText } from '@/i18n/text'
import { Account } from '@/i18n/useLanguageAccount'
import { convex } from '@/lib/convex'
import { restoreFocus } from '@/lib/focusVisibility'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { api } from '../../../convex/_generated/api'
import { UserActions } from '../actions'
import { fmtWhen, isBanned, listUsers, type UserRow } from '../api'
import { useRecoveryLink } from '../recoveryLink'
import {
  AdminEmptyState,
  AdminPageHeader,
  AdminRefresh,
  AdminToolbar,
  Badge,
  ErrorNote,
  LinkReveal,
  Loading,
} from '../ui'

type Preference = FunctionReturnType<typeof api.preferences.language>

export function Users() {
  const t = useText('adminOrgs')
  const common = useText('common')
  const locale = useCurrentLocale()
  const accountId = useContext(Account)?.readyAccount
  const [preference, setPreference] = useState<Preference | null>(null)
  const ownLocale = preference && preference.accountId === accountId ? preference.locale : null
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [role, setRole] = useState('all')
  const [sort, setSort] = useState('organization')
  const [rows, setRows] = useState<UserRow[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const table = useRef<HTMLTableElement>(null)
  const links = useRecoveryLink(searchInput)
  const [tick, setTick] = useState(0)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!accountId) return
    return convex.onUpdate(api.preferences.language, {}, setPreference, () => setPreference(null))
  }, [accountId])

  useEffect(() => {
    let active = true
    if (table.current?.contains(document.activeElement)) restoreFocus(searchInput.current)
    setLoading(true)
    setRows(null)
    setError(null)
    const timer = setTimeout(
      () => {
        listUsers(search.trim(), () => active)
          .then((result) => {
            if (active) setRows(result)
          })
          .catch((cause: Error) => {
            if (active) setError(cause)
          })
          .finally(() => {
            if (active) setLoading(false)
          })
      },
      search ? 250 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [search, tick])

  const filtered = [...(rows ?? [])]
    .filter(
      (user) => role === 'all' || ('profile_id' in user ? user.org_role === role : role === 'none'),
    )
    .filter((user) => {
      const hasLogin = 'profile_id' in user ? user.has_login : true
      // Password sign-in requires a verified address. Provider sign-in can
      // start a session that reaches "Verify your email address".
      const getsSession =
        'profile_id' in user ||
        user.email_verified ||
        user.sign_in_methods.some((method) => method !== 'password')
      if (status === 'banned') return isBanned(user.banned_until)
      if (status === 'no-login') return !hasLogin
      if (status === 'can-sign-in') return hasLogin && getsSession && !isBanned(user.banned_until)
      return true
    })
    .sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name)
      if (sort === 'recent') {
        return (b.last_sign_in_at ?? '').localeCompare(a.last_sign_in_at ?? '')
      }
      const orgA = 'profile_id' in a ? a.org_name : null
      const orgB = 'profile_id' in b ? b.org_name : null
      return (
        Number(orgA === null) - Number(orgB === null) ||
        (orgA ?? '').localeCompare(orgB ?? '') ||
        a.name.localeCompare(b.name)
      )
    })
  const withoutOrg = filtered.filter((user) => !('profile_id' in user)).length
  const hasFilters = !!search || role !== 'all' || status !== 'all'
  const clearFilters = () => {
    setSearch('')
    setRole('all')
    setStatus('all')
  }

  return (
    <div className="min-w-0 space-y-6">
      <AdminPageHeader
        title={t('users')}
        description={t('usersIntro')}
        actions={<AdminRefresh loading={loading} onClick={() => setTick((n) => n + 1)} />}
      />
      <AdminToolbar>
        <FilterSearch
          ref={searchInput}
          value={search}
          onValue={setSearch}
          placeholder={t('usersPlaceholder')}
          aria-label={t('usersSearch')}
          className="min-w-0 flex-1 basis-72"
        />
        <NativeSelect
          aria-label={t('usersRole')}
          value={role}
          onChange={(event) => setRole(event.target.value)}
        >
          <option value="all">{t('allRoles')}</option>
          <option value="admin">{ORG_ROLE_LABELS.admin}</option>
          <option value="user">{ORG_ROLE_LABELS.user}</option>
          <option value="viewer">{ORG_ROLE_LABELS.viewer}</option>
          <option value="guest">{ORG_ROLE_LABELS.guest}</option>
          <option value="none">{t('noOrg')}</option>
        </NativeSelect>
        <NativeSelect
          aria-label={t('usersAccess')}
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="all">{t('allAccess')}</option>
          <option value="can-sign-in">{t('canSignIn')}</option>
          <option value="no-login">{t('noLogin')}</option>
          <option value="banned">{t('banned')}</option>
        </NativeSelect>
        <NativeSelect
          aria-label={t('usersSort')}
          value={sort}
          onChange={(event) => setSort(event.target.value)}
        >
          <option value="organization">{t('sortOrg')}</option>
          <option value="name">{t('sortName')}</option>
          <option value="recent">{t('sortLogin')}</option>
        </NativeSelect>
        {hasFilters && (
          <Button type="button" variant="ghost" onClick={clearFilters}>
            {t('clearFilters')}
          </Button>
        )}
      </AdminToolbar>
      {error && (
        <div role="alert">
          <ErrorNote message={error.message} />
        </div>
      )}
      {links.link && <LinkReveal {...links.link} onClose={links.close} />}
      {loading ? (
        <Loading />
      ) : (
        rows && (
          <>
            <p role="status" className="text-sm text-text-2">
              {hasFilters
                ? t('matchingAccounts', { count: filtered.length })
                : withoutOrg > 0
                  ? t('accountsWithoutOrg', {
                      count: filtered.length,
                      without: withoutOrg.toLocaleString(locale),
                    })
                  : t('allAccounts', { count: filtered.length })}
            </p>
            {filtered.length === 0 ? (
              <AdminEmptyState
                title={hasFilters ? t('noMatchingUsers') : t('noUsers')}
                description={hasFilters ? t('usersHint') : t('usersEmpty')}
                action={
                  hasFilters ? (
                    <Button type="button" variant="outline" onClick={clearFilters}>
                      {t('clearFilters')}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-card">
                <Table ref={table} className="min-w-[960px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('name')}</TableHead>
                      <TableHead>{t('email')}</TableHead>
                      <TableHead>{t('organization')}</TableHead>
                      <TableHead>{t('roleAccess')}</TableHead>
                      <TableHead>{common('language.label')}</TableHead>
                      <TableHead>{t('lastLogin')}</TableHead>
                      <TableHead className="text-right">{t('actions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((user) => {
                      const banned = isBanned(user.banned_until)
                      const seat = 'profile_id' in user ? user : null
                      const language = user.own_login && ownLocale ? ownLocale : user.locale
                      return (
                        <TableRow
                          key={
                            'profile_id' in user
                              ? `seat:${user.profile_id}`
                              : `login:${user.auth_user_id}`
                          }
                        >
                          <TableCell className="max-w-56 whitespace-normal font-semibold">
                            {user.name}
                          </TableCell>
                          <TableCell className="max-w-64 break-words whitespace-normal text-sm">
                            {user.email ?? <span className="text-text-2">{t('noEmail')}</span>}
                          </TableCell>
                          <TableCell className="max-w-48 whitespace-normal">
                            {seat ? (
                              seat.org_name
                            ) : (
                              <span className="text-text-2">{t('noOrg')}</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex max-w-56 flex-wrap gap-1.5">
                              {seat && (
                                <Badge kind={seat.org_role === 'admin' ? 'accent' : 'muted'}>
                                  {ORG_ROLE_LABELS[seat.org_role]}
                                </Badge>
                              )}
                              {seat?.active === false && (
                                <Badge kind="muted">{t('inactive')}</Badge>
                              )}
                              {seat && !seat.has_login && (
                                <Badge kind="muted">{t('noLoginBadge')}</Badge>
                              )}
                              {!('profile_id' in user) && !user.email_verified && (
                                <Badge kind="muted">{t('unverified')}</Badge>
                              )}
                              {banned && <Badge kind="danger">{t('bannedBadge')}</Badge>}
                            </div>
                          </TableCell>
                          <TableCell className="text-sm" lang={language ?? undefined}>
                            {language ? languageNames[language] : '—'}
                          </TableCell>
                          <TableCell className="text-xs text-text-2">
                            {fmtWhen(user.last_sign_in_at)}
                          </TableCell>
                          <TableCell className="max-w-80 text-right whitespace-normal">
                            <UserActions
                              email={user.email}
                              authUserId={'profile_id' in user ? undefined : user.auth_user_id}
                              profileId={seat?.profile_id}
                              promotion={seat}
                              hasLogin={seat ? seat.has_login : true}
                              banned={banned}
                              ownLogin={user.own_login}
                              beginLink={links.begin}
                              onChanged={() => setTick((n) => n + 1)}
                              onError={setError}
                            />
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </Card>
            )}
          </>
        )
      )}
    </div>
  )
}
