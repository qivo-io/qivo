/* Audit log: what platform operators have done in the last 90 days. Older
 * entries are deleted nightly (convex/auditRetention.ts). The newest 200
 * load first; when more exist the page says so, its search and filters
 * cover the loaded entries, and Load older entries adds the next 200. Each
 * action shows its label (convex/lib/auditActions.ts). */
import { useEffect, useMemo, useRef, useState } from 'react'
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
import { auditActionLabel } from '../../../convex/lib/auditActions'
import { type AuditRow, auditLog, listOrgNames } from '../api'
import {
  AdminEmptyState,
  AdminPageHeader,
  AdminRefresh,
  AdminToolbar,
  ErrorNote,
  Loading,
} from '../ui'

/* Billing actions taken in Qivo Admin store this word in place of the
   administrator's address (convex/adminBilling.ts). */
const STORED_ADMIN_ACTOR = 'operator'
const actorLabel = (actor: string) =>
  actor === STORED_ADMIN_ACTOR ? 'Qivo IT administrator' : actor

export function Audit() {
  const [rows, setRows] = useState<AuditRow[] | null>(null)
  // the cursor of the next older page, null when every entry is loaded
  const [next, setNext] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // which load the rows belong to; a refresh starts a new one, and an older
  // page asked for by the one before is dropped
  const load = useRef(0)
  const [orgNames, setOrgNames] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('all')
  const [organization, setOrganization] = useState('all')
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingNames, setLoadingNames] = useState(true)

  useEffect(() => {
    let active = true
    load.current += 1
    setLoadingOlder(false)
    setLoading(true)
    setError('')
    auditLog()
      .then((audit) => {
        if (!active) return
        setRows(audit.rows)
        setNext(audit.next)
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not load audit log.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    setLoadingNames(true)
    listOrgNames()
      .then((orgs) => {
        if (active) setOrgNames(Object.fromEntries(orgs.map((org) => [org.id, org.name])))
      })
      .catch(() => {
        // Organization names are decoration; the audit log still renders.
      })
      .finally(() => {
        if (active) setLoadingNames(false)
      })
    return () => {
      active = false
    }
  }, [attempt])

  const actionOptions = useMemo(
    () =>
      [...new Set((rows ?? []).map((row) => row.action))].sort((a, b) =>
        auditActionLabel(a).localeCompare(auditActionLabel(b)),
      ),
    [rows],
  )
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (rows ?? [])
      .filter((row) => action === 'all' || row.action === action)
      .filter((row) => organization === 'all' || row.target_org_id === organization)
      .filter((row) => {
        if (!needle) return true
        const detail =
          row.detail && Object.keys(row.detail as object).length > 0
            ? JSON.stringify(row.detail)
            : ''
        return [
          actorLabel(row.actor_email),
          auditActionLabel(row.action),
          orgNames[row.target_org_id ?? ''] ?? '',
          detail,
        ]
          .join(' ')
          .toLowerCase()
          .includes(needle)
      })
      .sort((a, b) => (sort === 'newest' ? b.ts.localeCompare(a.ts) : a.ts.localeCompare(b.ts)))
  }, [action, organization, orgNames, rows, search, sort])
  const hasFilters = !!search || action !== 'all' || organization !== 'all'
  const loadOlder = () => {
    if (next === null || loadingOlder) return
    const asked = load.current
    setLoadingOlder(true)
    setError('')
    auditLog(next)
      .then((audit) => {
        if (load.current !== asked) return
        setRows((current) => [...(current ?? []), ...audit.rows])
        setNext(audit.next)
      })
      .catch((cause: unknown) => {
        if (load.current === asked)
          setError(cause instanceof Error ? cause.message : 'Could not load older entries.')
      })
      .finally(() => {
        if (load.current === asked) setLoadingOlder(false)
      })
  }
  const clearFilters = () => {
    setSearch('')
    setAction('all')
    setOrganization('all')
  }

  return (
    <div className="min-w-0 space-y-6">
      <AdminPageHeader
        title="Audit log"
        description="Review the actions that changed accounts, billing and image curation."
        actions={
          <AdminRefresh
            loading={loading || loadingNames}
            onClick={() => setAttempt((value) => value + 1)}
          />
        }
      />
      <AdminToolbar>
        <FilterSearch
          value={search}
          onValue={setSearch}
          placeholder="Search actions, people, organizations…"
          aria-label="Search audit log"
          className="min-w-0 flex-1 basis-72"
        />
        <NativeSelect
          aria-label="Filter audit actions"
          value={action}
          onChange={(event) => setAction(event.target.value)}
        >
          <option value="all">All actions</option>
          {actionOptions.map((key) => (
            <option key={key} value={key}>
              {auditActionLabel(key)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Filter audit organizations"
          value={organization}
          onChange={(event) => setOrganization(event.target.value)}
        >
          <option value="all">All organizations</option>
          {Object.entries(orgNames)
            .sort(([, a], [, b]) => a.localeCompare(b))
            .map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Sort audit log"
          value={sort}
          onChange={(event) => setSort(event.target.value as 'newest' | 'oldest')}
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </NativeSelect>
        {hasFilters && (
          <Button type="button" variant="ghost" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </AdminToolbar>
      {error && <ErrorNote message={error} />}
      {loading ? (
        <Loading />
      ) : (
        <>
          <p role="status" className="text-sm text-text-2">
            {filtered.length.toLocaleString()} entr{filtered.length === 1 ? 'y' : 'ies'}
            {hasFilters ? ' matching your filters' : ''}
            {next !== null &&
              `. Showing the newest ${(rows ?? []).length.toLocaleString()}; search and filters cover these.`}
          </p>
          {filtered.length === 0 ? (
            <AdminEmptyState
              title={hasFilters ? 'No matching audit entries' : 'No actions recorded yet'}
              description={
                hasFilters
                  ? 'Try a different search or clear the filters.'
                  : 'Actions taken in Qivo Admin will appear here.'
              }
              action={
                hasFilters ? (
                  <Button type="button" variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-card">
              <Table className="min-w-[960px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Done by</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Organization</TableHead>
                    <TableHead>Detail</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((row) => {
                    const detail =
                      row.detail && Object.keys(row.detail as object).length > 0
                        ? JSON.stringify(row.detail)
                        : ''
                    return (
                      <TableRow key={row.id}>
                        <TableCell className="whitespace-normal font-mono text-xs text-text-2">
                          {new Date(row.ts).toLocaleString()}
                        </TableCell>
                        <TableCell className="max-w-56 whitespace-normal break-words text-sm">
                          {actorLabel(row.actor_email) || '—'}
                        </TableCell>
                        <TableCell className="max-w-64 whitespace-normal">
                          {auditActionLabel(row.action)}
                        </TableCell>
                        <TableCell className="max-w-48 whitespace-normal">
                          {row.target_org_id
                            ? (orgNames[row.target_org_id] ?? row.target_org_id.slice(0, 8))
                            : '—'}
                        </TableCell>
                        <TableCell className="max-w-[420px] whitespace-normal break-all font-mono text-xs text-text-2">
                          {detail}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </Card>
          )}
          {next !== null && (
            <Button
              type="button"
              variant="outline"
              data-audit-older
              disabled={loadingOlder}
              onClick={loadOlder}
            >
              {loadingOlder ? 'Loading…' : 'Load older entries'}
            </Button>
          )}
        </>
      )}
    </div>
  )
}
