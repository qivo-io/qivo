import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { getAppI18n } from '@/i18n/active'
import { currentLocale, useText } from '@/i18n/text'
import { dateBeforePeriod, formatMoney } from '@/lib/billingDisplay'
import {
  DEFAULT_DEMO_COST_SETTINGS,
  DEMO_CONVEX_PRICING_CHECKED_AT,
  DEMO_CONVEX_PRICING_SOURCE,
  DEMO_STORAGE_STALE_MS,
  type DemoChartPeriod,
  type DemoCostSettings,
  type DemoCountPeriod,
  demoCreationSeries,
  demoStorageSeries,
  demoSummary,
  estimateDemoMonthlyCost,
  parseDemoPrice,
  readDemoCostSettings,
} from '@/lib/demoMetrics'
import type { DemoMetricsReport, DemoMetricsResult } from '../../../convex/lib/demoMetricsReport'
import { demoMetrics, fmtBytes } from '../api'
import { adminTimestamp } from '../timestamp'
import { AdminPageHeader, AdminRefresh, AdminStat, ErrorNote, Loading } from '../ui'

const COST_KEY = 'qivo:admin:demo-cost-estimate:v1'
const number = (value: number) => value.toLocaleString(currentLocale())
const dateLabel = (date: string, monthOnly = false) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(currentLocale(), {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    ...(monthOnly ? {} : { day: 'numeric' }),
  })
const timestampLabel = (timestamp: number) =>
  `${adminTimestamp(timestamp, currentLocale(), 'UTC')} UTC`
const periodLabel = (period: DemoCountPeriod) =>
  `${dateLabel(period.start)} – ${dateLabel(period.end)}`

export function Demos() {
  const t = useText('adminOps')
  function reportingNote(message: string) {
    const language = getAppI18n()
    for (const key of ['connectDemoReporting', 'waitingForDemoReport'] as const) {
      if (message === language?.getResource('en', 'adminOps', key)) return t(key)
    }
    return message
  }
  const [result, setResult] = useState<DemoMetricsResult | null>(null)
  const [error, setError] = useState<string | null>('')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    demoMetrics()
      .then((data) => {
        if (active) setResult(data)
      })
      .catch((error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [attempt])
  return (
    <div className="space-y-6" data-demo-metrics>
      <AdminPageHeader
        title={t('demos')}
        description={t('demosDescription')}
        actions={
          <AdminRefresh loading={loading} onClick={() => setAttempt((value) => value + 1)} />
        }
      />
      {error !== '' && (
        <div role="alert">
          <ErrorNote message={error ?? t('demoLoadFailed')} />
        </div>
      )}
      {!result && loading && (
        <div className="rounded-lg border border-border bg-card p-6">
          <Loading />
        </div>
      )}
      {result?.status === 'not_configured' && (
        <Card data-demo-disconnected className="gap-2 p-5 shadow-card sm:p-6">
          <h2 className="text-md font-semibold">{t('demoDisconnected')}</h2>
          <p className="text-sm text-text-2">{reportingNote(result.message)}</p>
        </Card>
      )}
      {result?.status === 'ready' && <DemoReport report={result.report} />}
    </div>
  )
}

function DemoReport({ report }: { report: DemoMetricsReport }) {
  const t = useText('adminOps')
  const [period, setPeriod] = useState<DemoChartPeriod>('30d')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const countLabel = (period: DemoCountPeriod) =>
    period.value === null
      ? t('unavailable')
      : period.complete
        ? number(period.value)
        : t('recorded', { total: number(period.value) })
  const summary = demoSummary(report)
  const year = new Date(report.generatedAt).getUTCFullYear()
  const tiles = [
    {
      id: 'totalRecorded',
      label: t('totalRecorded'),
      value: number(report.totalCreated),
      note: t('includesDeleted'),
    },
    {
      id: 'lastWeek',
      label: t('lastWeek'),
      value: countLabel(summary.last7Days),
      note: periodLabel(summary.last7Days),
      partial: !summary.last7Days.complete,
    },
    {
      id: 'lastYear',
      label: t('lastYear'),
      value: countLabel(summary.last12Months),
      note: periodLabel(summary.last12Months),
      partial: !summary.last12Months.complete,
    },
    {
      id: 'yearTotal',
      label: t('yearTotal', { year: year - 1 }),
      value: countLabel(summary.lastYear),
      note: t('previousYear'),
      partial: !summary.lastYear.complete,
    },
    {
      id: 'activeDemos',
      label: t('activeDemos'),
      value: number(report.active),
      note: t('awaitingCleanup', { total: number(report.deleting) }),
    },
  ]
  const reportStale = now - report.generatedAt > 30 * 60 * 1000
  return (
    <>
      <div className="space-y-2 text-sm text-text-2">
        <p>{t('updated', { time: timestampLabel(report.generatedAt) })}</p>
        {reportStale && (
          <p role="status" className="text-danger">
            {t('reportStale')}
          </p>
        )}
        <p>
          {report.trackingStartedAt === null
            ? t('notRecording')
            : t('recordingBegan', { time: timestampLabel(report.trackingStartedAt) })}{' '}
          {t('incomplete')}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {tiles.map((tile) => (
          <AdminStat
            key={tile.id}
            label={tile.label}
            value={tile.value}
            note={tile.note}
            detail={tile.partial ? t('partialHistory') : undefined}
          />
        ))}
      </div>
      <DemoCreationChart report={report} period={period} onPeriodChange={setPeriod} />
      <Audience report={report} period={period} />
      <Storage report={report} />
      <CostEstimate report={report} />
    </>
  )
}

export function DemoCreationChart({
  report,
  period: controlledPeriod,
  onPeriodChange,
  showFreshness = false,
}: {
  report: DemoMetricsReport
  period?: DemoChartPeriod
  onPeriodChange?: (period: DemoChartPeriod) => void
  showFreshness?: boolean
}) {
  const t = useText('adminOps')
  const [uncontrolledPeriod, setUncontrolledPeriod] = useState<DemoChartPeriod>('30d')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!showFreshness) return
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [showFreshness])
  const period = controlledPeriod ?? uncontrolledPeriod
  const setPeriod = onPeriodChange ?? setUncontrolledPeriod
  const series = demoCreationSeries(report, period)
  const rows: ChartRow[] = series.map(({ current, previous }) => ({
    key: current.start,
    label: periodLabel(current),
    shortLabel: period === '12m' ? dateLabel(current.start, true) : dateLabel(current.start),
    value: current.value,
    partial: !current.complete,
    comparison: previous.value,
    comparisonPartial: !previous.complete,
    comparisonLabel: periodLabel(previous),
  }))
  const comparisonLabels = {
    current: t('currentRange', {
      start: dateLabel(series[0].current.start),
      end: dateLabel(series.at(-1).current.end),
    }),
    previous: t('previousRange', {
      start: dateLabel(series[0].previous.start),
      end: dateLabel(series.at(-1).previous.end),
    }),
  }
  const stale = showFreshness && now - report.generatedAt > 30 * 60 * 1000
  return (
    <Card data-demo-creation-chart className="gap-5 p-5 shadow-card sm:p-6">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-2 p-2">
        <div>
          <h2 className="text-md font-semibold">{t('workspacesCreated')}</h2>
          <p className="mt-1 text-sm text-text-2">{t('comparePeriods')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="demo-chart-period">{t('period')}</Label>
          <NativeSelect
            id="demo-chart-period"
            value={period}
            onChange={(event) => setPeriod(event.target.value as DemoChartPeriod)}
          >
            <NativeSelectOption value="7d">{t('lastWeek')}</NativeSelectOption>
            <NativeSelectOption value="30d">{t('lastMonth')}</NativeSelectOption>
            <NativeSelectOption value="12m">{t('lastYear')}</NativeSelectOption>
          </NativeSelect>
        </div>
      </div>
      {showFreshness && (
        <div className="space-y-1 text-xs text-text-2">
          <p>{t('updated', { time: timestampLabel(report.generatedAt) })}</p>
          {stale && (
            <p role="status" className="text-danger">
              {t('chartStale')}
            </p>
          )}
        </div>
      )}
      <p className="text-xs text-text-2">
        {period === '12m'
          ? t('monthlyComparison')
          : t('dailyComparison', { days: period === '7d' ? 7 : 30 })}{' '}
        {t('dashed')}
      </p>
      <MetricsChart
        key={period}
        rows={rows}
        label={t('workspacesCreated')}
        format={number}
        comparisonLabels={comparisonLabels}
      />
    </Card>
  )
}

type ChartRow = {
  key: string
  label: string
  shortLabel: string
  value: number | null
  detail?: string
  partial?: boolean
  comparison?: number | null
  comparisonPartial?: boolean
  comparisonLabel?: string
}

function Audience({ report, period }: { report: DemoMetricsReport; period: DemoChartPeriod }) {
  const t = useText('adminOps')
  const percentage = new Intl.NumberFormat(currentLocale(), {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
  const audience =
    report.audience[
      period === '7d' ? 'last7Days' : period === '30d' ? 'last30Days' : 'last12Months'
    ]
  const label = period === '7d' ? t('lastWeek') : period === '30d' ? t('lastMonth') : t('lastYear')
  return (
    <Card className="gap-5 p-5 shadow-card sm:p-6">
      <div>
        <h2 className="text-md font-semibold">{t('demoVisitors')}</h2>
        <p className="mt-2 text-sm text-text-2">{t('audience', { period: label })}</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {[
          { id: 'browser', title: t('browser'), rows: audience.browsers },
          { id: 'operatingSystem', title: t('operatingSystem'), rows: audience.operatingSystems },
        ].map((group) => {
          const total = group.rows.reduce((sum, row) => sum + row.count, 0)
          const rows = [...group.rows].sort(
            (a, b) => b.count - a.count || a.name.localeCompare(b.name),
          )
          return (
            <section
              key={group.id}
              className="min-w-0 rounded-md border border-border bg-surface-2 p-4"
            >
              <h3 className="text-sm font-semibold">{group.title}</h3>
              <p className="mt-1 mb-3 text-xs text-text-2">
                {t('recordedDemos', { count: total })}
              </p>
              {total === 0 ? (
                <p className="text-sm text-text-2">{t('noVisitors')}</p>
              ) : (
                <div className="max-h-72 overflow-auto pr-1">
                  <table className="w-full text-sm">
                    <caption className="sr-only">
                      {t('audienceCaption', {
                        platform: group.title,
                        period: currentLocale() === 'en' ? label.toLowerCase() : label,
                      })}
                    </caption>
                    <thead className="sr-only">
                      <tr>
                        <th scope="col">{group.title}</th>
                        <th scope="col">{t('demos')}</th>
                        <th scope="col">{t('shareOfDemos')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.name}>
                          <th scope="row" className="w-full py-2 pr-3 text-left font-normal">
                            <span>
                              {row.name === 'Unknown'
                                ? t('unknown')
                                : row.name === 'Other'
                                  ? t('other')
                                  : row.name}
                            </span>
                            <svg
                              viewBox="0 0 100 4"
                              className="mt-1 block h-1 w-full"
                              role="img"
                              aria-label={t('percent', {
                                value: ((row.count / total) * 100).toLocaleString(currentLocale(), {
                                  minimumFractionDigits: 1,
                                  maximumFractionDigits: 1,
                                }),
                              })}
                            >
                              <rect width={100} height={4} rx={2} fill="var(--surface-3)" />
                              <rect
                                width={(row.count / total) * 100}
                                height={4}
                                rx={2}
                                fill="var(--primary)"
                              />
                            </svg>
                          </th>
                          <td className="px-1 py-2 text-right align-top tabular-nums">
                            {number(row.count)}
                          </td>
                          <td className="py-2 pl-2 text-right align-top text-text-2 tabular-nums">
                            {percentage.format(row.count / total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )
        })}
      </div>
      <p className="text-xs text-text-2">{t('percentagesHint')}</p>
    </Card>
  )
}

export function MetricsChart({
  rows,
  label,
  format,
  line = false,
  comparisonLabels,
  valueColumnLabel,
}: {
  rows: ChartRow[]
  label: string
  format: (value: number) => string
  line?: boolean
  comparisonLabels?: { current: string; previous: string }
  valueColumnLabel?: string
}) {
  const t = useText('adminOps')
  const id = useId()
  const [focus, setFocus] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
  const targets = useRef<(SVGGElement | null)[]>([])
  const selected = rows[hover ?? focus]
  const compared = rows.some((row) => row.comparison !== undefined)
  const width = 800,
    height = 220,
    left = 72,
    bottom = 188,
    top = 18
  const slot = (width - left) / rows.length
  const maximum = Math.max(1, ...rows.flatMap((row) => [row.value ?? 0, row.comparison ?? 0]))
  const y = (value: number) => bottom - (value / maximum) * (bottom - top)
  const x = (index: number) => left + (index + 0.5) * slot
  const barWidth = Math.min(24, slot * (compared ? 0.32 : 0.65))
  const display = (value: number | null | undefined, partial?: boolean) => {
    if (value == null) return t('unavailable')
    const formatted = format(value)
    return partial ? t('partialValue', { value: formatted }) : formatted
  }
  const valueLabel = (row: ChartRow) => display(row.value, row.partial)
  const comparisonValueLabel = (row: ChartRow) => display(row.comparison, row.comparisonPartial)
  const description = (row: ChartRow) => {
    const value = t('chartPoint', { label: row.label, value: valueLabel(row) })
    const point = row.detail ? t('chartPointDetails', { point: value, detail: row.detail }) : value
    return compared
      ? t('chartComparison', {
          point,
          previous: row.comparisonLabel ?? '',
          value: comparisonValueLabel(row),
        })
      : point
  }
  // A new move command after every missing sample deliberately breaks the line.
  const path = rows
    .map((row, index) =>
      row.value === null
        ? ''
        : `${index > 0 && rows[index - 1].value !== null ? 'L' : 'M'}${x(index)},${y(row.value)}`,
    )
    .join(' ')
  return (
    <div className="min-w-0">
      {compared && (
        <div
          className="mb-3 flex flex-wrap gap-x-6 gap-y-2 text-xs text-text-2"
          data-demo-comparison-legend
        >
          <span className="flex items-start gap-2">
            <span aria-hidden="true" className="mt-0.5 size-3 shrink-0 rounded-sm bg-primary" />
            {t('leftBars', { period: comparisonLabels?.current ?? t('currentPeriod') })}
          </span>
          <span className="flex items-start gap-2">
            <span aria-hidden="true" className="mt-0.5 size-3 shrink-0 bg-warning" />
            {t('rightBars', { period: comparisonLabels?.previous ?? t('previousPeriod') })}
          </span>
        </div>
      )}
      <div className="overflow-x-auto">
        {/* biome-ignore lint/a11y/useSemanticElements: An interactive SVG group cannot be replaced by an HTML fieldset. */}
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block w-full min-w-[720px]"
          role="group"
          aria-label={label}
          aria-describedby={id}
        >
          {[...new Set([0, line ? maximum / 2 : Math.ceil(maximum / 2), maximum])].map((tick) => (
            <g key={tick}>
              <line
                x1={left}
                x2={width}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--border)"
                strokeWidth={1}
              />
              <text
                x={left - 8}
                y={y(tick) + 4}
                textAnchor="end"
                fontSize={11}
                fill="var(--text-2)"
              >
                {format(tick)}
              </text>
            </g>
          ))}
          {line && <path d={path} fill="none" stroke="var(--primary)" strokeWidth={2} />}
          {rows.map((row, index) => (
            <g key={row.key}>
              {row.comparison != null && (
                <rect
                  data-series="previous"
                  x={x(index) + 1}
                  y={y(row.comparison)}
                  width={barWidth}
                  height={Math.max(0, bottom - y(row.comparison))}
                  fill="var(--warn)"
                  fillOpacity={row.comparisonPartial ? 0.35 : 1}
                  stroke={row.comparisonPartial ? 'var(--warn)' : 'none'}
                  strokeWidth={1.5}
                  strokeDasharray={row.comparisonPartial ? '3 2' : undefined}
                />
              )}
              {row.value !== null &&
                (line ? (
                  <circle
                    cx={x(index)}
                    cy={y(row.value)}
                    r={hover === index || focus === index ? 4 : 2.5}
                    fill="var(--primary)"
                  />
                ) : (
                  <rect
                    data-series="current"
                    x={x(index) - (compared ? barWidth + 1 : barWidth / 2)}
                    y={y(row.value)}
                    width={barWidth}
                    height={Math.max(0, bottom - y(row.value))}
                    rx={2}
                    fill="var(--primary)"
                    fillOpacity={row.partial ? 0.35 : 1}
                    stroke={row.partial ? 'var(--primary)' : 'none'}
                    strokeWidth={1.5}
                    strokeDasharray={row.partial ? '3 2' : undefined}
                  />
                ))}
              {(rows.length <= 12 || index % 5 === 0 || index === rows.length - 1) && (
                <text
                  x={index === rows.length - 1 ? width - 4 : x(index)}
                  y={height - 8}
                  textAnchor={index === rows.length - 1 ? 'end' : 'middle'}
                  fontSize={10}
                  fill="var(--text-2)"
                >
                  {row.shortLabel}
                </text>
              )}
              {/* biome-ignore lint/a11y/useSemanticElements: SVG data points need button semantics; HTML buttons cannot be SVG children. */}
              <g
                ref={(node) => {
                  targets.current[index] = node
                }}
                role="button"
                tabIndex={index === focus ? 0 : -1}
                aria-label={description(row)}
                className="outline-none focus-visible:stroke-ring"
                onFocus={() => {
                  setFocus(index)
                  setHover(null)
                }}
                onPointerEnter={() => setHover(index)}
                onPointerLeave={() => setHover(null)}
                onClick={() => {
                  setFocus(index)
                  targets.current[index]?.focus()
                }}
                onKeyDown={(event) => {
                  let next = index
                  if (event.key === 'ArrowRight') next = Math.min(rows.length - 1, index + 1)
                  else if (event.key === 'ArrowLeft') next = Math.max(0, index - 1)
                  else if (event.key === 'Home') next = 0
                  else if (event.key === 'End') next = rows.length - 1
                  else if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  setFocus(next)
                  targets.current[next]?.focus()
                }}
              >
                <rect
                  x={left + index * slot}
                  y={top - 6}
                  width={slot}
                  height={bottom - top + 12}
                  fill="transparent"
                  strokeWidth={2}
                />
              </g>
            </g>
          ))}
        </svg>
      </div>
      <p id={id} role="status" className="min-h-10 text-sm text-text-2">
        {selected && description(selected)}
      </p>
      <p className="mb-2 text-xs text-text-2">{t('chartKeys')}</p>
      <p className="mb-2 text-xs text-text-2 sm:hidden">{t('chartSwipe')}</p>
      <details className="text-sm">
        <summary className="cursor-pointer py-2 font-medium">{t('viewTable')}</summary>
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{label}</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="p-2">
                  {t('periodUtc')}
                </th>
                <th scope="col" className="p-2">
                  {valueColumnLabel ??
                    (line ? t('averageStored') : compared ? t('currentPeriod') : t('created'))}
                </th>
                {compared && (
                  <th scope="col" className="p-2">
                    {t('previousPeriod')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-b border-border">
                  <th scope="row" className="p-2 font-normal">
                    {row.label}
                  </th>
                  <td className="p-2 tabular-nums">
                    {valueLabel(row)}
                    {row.detail && <span className="block text-xs text-text-2">{row.detail}</span>}
                  </td>
                  {compared && (
                    <td className="p-2 tabular-nums">
                      {comparisonValueLabel(row)}
                      <span className="block text-xs text-text-2">{row.comparisonLabel}</span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function Storage({ report }: { report: DemoMetricsReport }) {
  const t = useText('adminOps')
  const storage = report.storage
  // oxlint-disable-next-line react/purity -- an old storage sample shows as stale at the next render
  const stale = storage && Date.now() - storage.sampledAt > DEMO_STORAGE_STALE_MS
  const rows = demoStorageSeries(report).map((row) => ({
    key: row.date,
    label: t('sampleDate', { date: dateLabel(row.date), count: row.samples }),
    shortLabel: dateLabel(row.date),
    value: row.databaseBytes === null ? null : row.databaseBytes + row.fileBytes,
  }))
  return (
    <Card className="gap-4 p-5 shadow-card sm:p-6">
      <h2 className="text-md font-semibold">{t('demoStorage')}</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { id: 'databaseApprox', label: t('databaseApprox'), value: storage?.databaseBytes },
          { id: 'uploadedFiles', label: t('uploadedFiles'), value: storage?.fileBytes },
          {
            id: 'totalMeasured',
            label: t('totalMeasured'),
            value: storage ? storage.databaseBytes + storage.fileBytes : undefined,
          },
        ].map((tile) => (
          <div key={tile.id} className="rounded-md border border-border bg-surface-2 p-4">
            <p className="text-sm text-text-2">{tile.label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {tile.value === undefined ? t('unavailable') : fmtBytes(tile.value)}
            </p>
          </div>
        ))}
      </div>
      <p className="text-sm text-text-2">
        {storage
          ? t('sampled', { time: timestampLabel(storage.sampledAt) })
          : t('waitingForSample')}{' '}
        {stale && <span className="text-danger">{t('sampleStale')}</span>}
      </p>
      <p className="text-xs text-text-2">{t('storageDescription')}</p>
      <MetricsChart rows={rows} label={t('averageStorage')} format={fmtBytes} line />
    </Card>
  )
}

function CostEstimate({ report }: { report: DemoMetricsReport }) {
  const t = useText('adminOps')
  const [settings, setSettings] = useState<DemoCostSettings>(() => {
    try {
      return readDemoCostSettings(localStorage.getItem(COST_KEY))
    } catch {
      return { ...DEFAULT_DEMO_COST_SETTINGS }
    }
  })
  const [saved, setSaved] = useState(true)
  const { basis, cost } = estimateDemoMonthlyCost(report, settings)
  const save = (next: DemoCostSettings) => {
    setSettings(next)
    try {
      localStorage.setItem(COST_KEY, JSON.stringify(next))
      setSaved(true)
    } catch {
      setSaved(false)
    }
  }
  const change = (field: keyof DemoCostSettings, value: string) =>
    save({ ...settings, [field]: value })
  const money = (value: number, currency = settings.currency) =>
    formatMoney(value, currency, { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  const [beforePricing, afterPricing] = t('checked', {
    link: '\uFFFC',
    date: dateBeforePeriod(DEMO_CONVEX_PRICING_CHECKED_AT, 'UTC'),
  }).split('\uFFFC')
  const rates = DEFAULT_DEMO_COST_SETTINGS
  const databaseRate = money(Number(rates.databasePrice), rates.currency)
  const fileRate = money(Number(rates.filePrice), rates.currency)
  return (
    <Card className="gap-5 p-5 shadow-card sm:p-6">
      <div>
        <h2 className="text-md font-semibold">{t('estimatedMonthlyCost')}</h2>
        <p className="mt-2 text-sm text-text-2">
          {t('estimateDescription', { databaseRate, fileRate })}
        </p>
        <p className="mt-2 text-xs text-text-2">
          {beforePricing}
          <a
            className="underline underline-offset-2"
            href={DEMO_CONVEX_PRICING_SOURCE}
            target="_blank"
            rel="noreferrer"
          >
            {t('convexPricing')}
          </a>
          {afterPricing}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2">
          <Label htmlFor="demo-currency">{t('currencyCode')}</Label>
          <Input
            id="demo-currency"
            value={settings.currency}
            maxLength={3}
            placeholder="USD"
            onChange={(event) => change('currency', event.target.value.toUpperCase())}
            aria-invalid={!/^[A-Z]{3}$/.test(settings.currency)}
          />
          <p className="text-xs text-text-2">{t('currencyExample')}</p>
        </div>
        {(
          [
            ['databasePrice', t('databasePrice')],
            ['filePrice', t('filePrice')],
            ['otherMonthly', t('otherCosts')],
          ] as const
        ).map(([field, label]) => (
          <div key={field} className="space-y-2">
            <Label htmlFor={`demo-${field}`}>{label}</Label>
            <Input
              id={`demo-${field}`}
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={settings[field]}
              placeholder={field === 'otherMonthly' ? t('notIncluded') : t('enterPrice')}
              onChange={(event) => change(field, event.target.value)}
              aria-invalid={!!settings[field].trim() && parseDemoPrice(settings[field]) === null}
            />
          </div>
        ))}
      </div>
      <div>
        <Button
          type="button"
          variant="outline"
          className="h-auto! min-h-control max-w-full whitespace-normal"
          onClick={() =>
            save({
              ...DEFAULT_DEMO_COST_SETTINGS,
              otherMonthly: settings.currency === 'USD' ? settings.otherMonthly : '',
            })
          }
        >
          {t('useRates')}
        </Button>
      </div>
      <p className="text-xs text-text-2">
        {saved ? t('browserSaved') : t('browserUnavailable')} {t('priceInstructions')}
      </p>
      <div className="rounded-md border border-border bg-surface-2 p-4">
        <p className="text-sm text-text-2">{t('monthlyRate')}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums" data-demo-cost-total>
          {cost ? money(cost.total) : t('unavailable')}
        </p>
        <p className="mt-2 text-sm text-text-2">
          {cost
            ? t('costBreakdown', {
                database: money(cost.database),
                files: money(cost.files),
                other: money(cost.other),
              })
            : basis.samples
              ? t('invalidPrices')
              : t('waitingForMonth')}
        </p>
      </div>
      <p data-demo-samples={basis.samples} className="text-sm text-text-2">
        {t('basis', {
          count: basis.samples,
          sampledDays: basis.sampledDays,
          elapsedDays: basis.elapsedDays,
          start: dateLabel(basis.start),
          end: dateBeforePeriod(basis.end, 'UTC'),
        })}{' '}
        {basis.samples > 0 &&
          t('averageBasis', {
            database: fmtBytes(basis.databaseBytes),
            files: fmtBytes(basis.fileBytes),
          })}{' '}
        {t('unsampled')}
      </p>
      <p className="text-xs text-text-2">{t('estimateLimits')}</p>
    </Card>
  )
}
