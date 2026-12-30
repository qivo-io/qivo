/* Platform totals and activity, followed by the shared demo creation report. */
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { DemoMetricsResult } from '../../../convex/lib/demoMetricsReport'
import { useCurrentLocale, useText } from '../../i18n/text'
import { demoMetrics, fmtBytes, type PlatformStats, platformStats } from '../api'
import {
  AdminEmptyState,
  AdminPageHeader,
  AdminRefresh,
  AdminStat,
  ErrorNote,
  Loading,
} from '../ui'
import { DemoCreationChart, MetricsChart } from './Demos'

export function Dashboard() {
  const t = useText('adminShell')
  const ops = useText('adminOps')
  const org = useText('adminOrgs')
  const common = useText('common')
  const locale = useCurrentLocale()
  const [stats, setStats] = useState<PlatformStats | null>(null)
  const [activityError, setActivityError] = useState<string | null>('')
  const [demoResult, setDemoResult] = useState<DemoMetricsResult | null>(null)
  const [reportError, setReportError] = useState<string | null>('')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [demoLoading, setDemoLoading] = useState(true)
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setDemoLoading(true)
    setActivityError('')
    setReportError('')
    platformStats()
      .then((data) => {
        if (!active) return
        setStats(data)
        setUpdatedAt(Date.now())
      })
      .catch((error: unknown) => {
        if (active) setActivityError(error instanceof Error ? error.message : null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    demoMetrics()
      .then((data) => {
        if (active) setDemoResult(data)
      })
      .catch((error: unknown) => {
        if (active) setReportError(error instanceof Error ? error.message : null)
      })
      .finally(() => {
        if (active) setDemoLoading(false)
      })
    return () => {
      active = false
    }
  }, [attempt])

  const refresh = () => setAttempt((value) => value + 1)
  const busy = loading || demoLoading
  const error = activityError ?? t('activityError')
  const demoError = reportError ?? ops('demoLoadFailed')
  const totals = stats?.totals
  const tiles = totals
    ? [
        {
          key: 'orgs',
          label: org('orgs'),
          value: totals.orgs.toLocaleString(locale),
          note: t('platformWide'),
        },
        {
          key: 'members',
          label: org('members'),
          value: totals.members.toLocaleString(locale),
          note: t('withLogin', { number: totals.logins.toLocaleString(locale) }),
        },
        {
          key: 'teams',
          label: org('teams'),
          value: totals.teams.toLocaleString(locale),
          note: t('allOrgs'),
        },
        {
          key: 'projects',
          label: org('projects'),
          value: totals.projects.toLocaleString(locale),
          note: t('allOrgs'),
        },
        {
          key: 'tasks',
          label: org('tasks'),
          value: totals.issues.toLocaleString(locale),
          note: t('allProjects'),
        },
        {
          key: 'activityMonth',
          label: t('activityMonth'),
          value: totals.activity_30d.toLocaleString(locale),
          note: t('recordedEvents'),
        },
        {
          key: 'database',
          label: t('database'),
          value: fmtBytes(totals.db_total_bytes),
          note: t('approximateData'),
        },
      ]
    : []

  return (
    <div data-admin-dashboard className="space-y-6">
      <AdminPageHeader
        title={t('dashboard')}
        description={t('dashboardIntro')}
        actions={<AdminRefresh loading={busy} onClick={refresh} />}
      />
      <section className="space-y-4" aria-label={t('overview')} aria-busy={loading}>
        {error && (
          <div role="alert">
            <ErrorNote message={error} />
          </div>
        )}
        {!stats && loading && <Loading />}
        {!stats && error && (
          <AdminEmptyState
            title={t('overviewUnavailable')}
            description={t('overviewRetry')}
            action={
              <Button type="button" onClick={refresh} disabled={busy}>
                {common('actions.tryAgain')}
              </Button>
            }
          />
        )}
        {stats && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {tiles.map(({ key, ...tile }) => (
                <AdminStat key={key} {...tile} />
              ))}
            </div>
            {updatedAt !== null && (
              <p className="text-xs text-text-2">
                {t(loading ? 'totalsRefreshing' : 'totalsUpdated', {
                  time: new Date(updatedAt).toLocaleTimeString(locale, {
                    hour: '2-digit',
                    minute: '2-digit',
                    hourCycle: 'h23',
                  }),
                })}
              </p>
            )}
            <Card className="gap-5 p-5 sm:p-6">
              <div>
                <h2 data-weekly-activity className="text-md font-semibold">
                  {t('weeklyEvents')}
                </h2>
                <p className="mt-1 text-sm text-text-2">{t('lastWeeks')}</p>
              </div>
              {stats.weekly.length ? (
                <MetricsChart
                  label={t('weeklyEvents')}
                  rows={stats.weekly.slice(-12).map((week) => {
                    const date = new Date(week.week).toLocaleDateString(locale, {
                      timeZone: 'UTC',
                      day: 'numeric',
                      month: 'short',
                    })
                    return {
                      key: week.week,
                      label: t('weekOf', { date }),
                      shortLabel: date,
                      value: week.activity,
                      detail: t('newMembers', { count: week.new_members }),
                    }
                  })}
                  format={(value) => value.toLocaleString(locale)}
                  valueColumnLabel={t('events')}
                />
              ) : (
                <AdminEmptyState title={t('noActivity')} description={t('noActivityHint')} />
              )}
            </Card>
          </>
        )}
      </section>
      <section className="space-y-3" aria-label={t('demoGrowth')} aria-busy={demoLoading}>
        {demoError && (
          <div role="alert">
            <ErrorNote message={demoError} />
          </div>
        )}
        {!demoResult && demoLoading && (
          <Card className="gap-3 p-5 sm:p-6">
            <h2 className="text-md font-semibold">{ops('workspacesCreated')}</h2>
            <Loading />
          </Card>
        )}
        {!demoResult && demoError && (
          <AdminEmptyState
            title={t('demoUnavailable')}
            description={t('demoRetry')}
            action={
              <Button type="button" onClick={refresh} disabled={busy}>
                {common('actions.tryAgain')}
              </Button>
            }
          />
        )}
        {demoResult?.status === 'not_configured' && (
          <AdminEmptyState title={ops('demoDisconnected')} description={demoResult.message} />
        )}
        {demoResult?.status === 'ready' && (
          <DemoCreationChart report={demoResult.report} showFreshness />
        )}
      </section>
    </div>
  )
}
