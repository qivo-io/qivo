/* Organization identity, access rules and shared display defaults. */
import {
  type ReactNode,
  useEffect as useEffectS,
  useRef as useRefS,
  useState as useStateS,
} from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { api } from '../../../convex/_generated/api'
import { LIMITS, type Limit } from '../../../convex/lib/limits'
import { LimitedInput } from '../../components/LimitedField'
import { Seg } from '../../components/qivo'
import { PageTitle, SettingsField, SettingsSection } from '../../components/settingsPage'
import { useText } from '../../i18n/text'
import { DEMO_MODE } from '../../lib/demoMode'
import { limitSentence, overLimit, wholeIn } from '../../lib/fieldLimits'
import { isSubmitEnter } from '../../lib/isSubmitEnter'
import { useLiveView } from '../../lib/liveView'
import { creatorPhrase } from '../../lib/projectCreators'
import { ADDRESS, type DraftSave, useSavedDraft, wholeNumber } from '../../lib/savedDraft'
import { useUpdateBlocker } from '../../lib/updateSafety'
import { DEFAULT_PLANNABLE_HOURS } from '../../lib/workload'
import type { OrgPatch, OrgVM, ProjectCreatorsAnswer } from '../../store/planner'
import { P } from '../../store/planner'
import { usePlannerVersion } from '../../store/usePlannerVersion'
import { OrganizationDeletion } from '../OrganizationDeletion'
import { OrganizationExport } from '../OrganizationExport'
import { DraftConflictLine, TextField } from './controls'
import { SignInSettings } from './SignInSettings'

// Address changes need an explicit save and an inline refusal. The store checks
// the format locally; reserved names remain a server-owned rule. A draft
// stays against the address it began from (lib/savedDraft.ts), and Save
// waits while an address changed elsewhere shows under the field.
function OrgAddressField() {
  const t = useText('settings')
  // from the live origin, so it reads truthfully in dev and on previews rather
  // than promising a production domain this build may not be served from
  const stem = `${location.host}/app/`
  // the Save below, which the close's question offers too
  const saveRef = useRefS(async () => false)
  const draft = useSavedDraft(`${P.org.id}:slug`, P.org.slug || '', ADDRESS, 'address', false, () =>
    saveRef.current(),
  )
  const [err, setErr] = useStateS('')
  const [busy, setBusy] = useStateS(false)
  // a refusal was about the address it found; a new one makes it old news
  useEffectS(() => setErr(''), [P.org.slug])
  // compared as the store will save it, so surrounding spaces are no change
  const next = draft.text.trim()
  const changed = !draft.isSaved(next)
  const tooLong = overLimit(LIMITS.slug, next)
  useUpdateBlocker(busy)
  const save = async () => {
    if (busy || !changed || tooLong || draft.conflict) return false
    setBusy(true)
    const saving = draft.save(next.toLowerCase())
    const e = await P.setOrgSlug(next, saving.as('slug'))
    setBusy(false)
    setErr(e || '')
    if (e) {
      saving.refused()
      return false
    }
    saving.accepted()
    window.showToast?.(t('addressChanged', { address: stem + next }))
    return true
  }
  saveRef.current = save
  return (
    <SettingsField label={t('address')} width={470} hint={t('addressHint')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-all text-base text-text-2 !font-mono">{stem}</span>
        <LimitedInput
          limit={LIMITS.slug}
          value={draft.text}
          data-org-slug
          aria-label={t('address')}
          aria-describedby={draft.conflict ? draft.conflictId : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          // lowercased on the way in: organizations_slug_check REFUSES an
          // uppercase letter rather than folding it, so pasting the company
          // name would otherwise bounce for a reason the hint does not cover
          onChange={(e) => {
            draft.edit(e.target.value.toLowerCase())
            setErr('')
          }}
          // show the saved address again when only spaces differ
          onBlur={() => {
            if (!changed) draft.showSaved()
          }}
          onKeyDown={(e) => {
            if (isSubmitEnter(e)) {
              e.preventDefault()
              void save()
            }
          }}
          wrapperClassName="w-[200px] max-w-full"
          className="h-control w-full bg-surface-1 px-2.5 !font-mono text-base"
        />
        <Button
          type="button"
          data-org-slug-save
          disabled={busy || !changed || tooLong || !!draft.conflict}
          onClick={() => void save()}
          className="shrink-0"
        >
          {busy ? t('saving') : t('save')}
        </Button>
      </div>
      {/* a choice ends the refusal the conflict answered */}
      <DraftConflictLine draft={draft} text={(slug) => slug} onChoose={() => setErr('')} />
      {/* a refusal is about the draft it kept, and the conflict line says
          what it would, with Use saved and Keep mine */}
      {err && draft.unsaved && !draft.conflict && (
        <div
          data-org-slug-error
          className="[font-size:var(--fs-sm)] [color:var(--danger)] [margin-top:8px] [line-height:1.5]"
        >
          {err}
        </div>
      )}
    </SettingsField>
  )
}

/* The week-start save in flight for each organization. It outlives the
   field, so a field opened again before the answer stays disabled until that
   save settles, and its next choice is sent against the saved day. */
const weekStartSaves = new Map<string, Promise<boolean>>()

// The first day of each roadmap week. The server refuses a day that would
// put two milestones of one project in one week, or that it could not check
// against every milestone; the setting stays as it was and the store toasts
// the refusal (P.setOrg). The select waits for each answer, also across
// leaving and opening the page again, so an answer always belongs to the
// choice on screen and the next choice is sent against the saved day.
function WeekStartField() {
  const t = useText('settings')
  const orgId = P.org.id
  const [busy, setBusy] = useStateS(() => weekStartSaves.has(orgId))
  const mounted = useRefS(true)
  useEffectS(() => {
    mounted.current = true
    const pending = weekStartSaves.get(orgId)
    setBusy(pending !== undefined)
    void pending?.then(() => {
      if (mounted.current) setBusy(false)
    })
    return () => {
      mounted.current = false
    }
  }, [orgId])
  return (
    <SettingsField label={t('workdaysStart')} width={330}>
      <NativeSelect
        value={P.org.weekStart ?? 1}
        aria-label={t('workdaysStart')}
        aria-busy={busy || undefined}
        disabled={busy}
        data-week-start
        onChange={(e) => {
          if (busy) return
          const d = Number(e.target.value)
          setBusy(true)
          const save = P.setOrg({ weekStart: d }).then((saved) => {
            if (weekStartSaves.get(orgId) === save) weekStartSaves.delete(orgId)
            if (mounted.current) setBusy(false)
            if (saved) window.showToast?.(t('workdaysChanged', { day: P.WEEKDAYS[d] }))
            return saved
          })
          weekStartSaves.set(orgId, save)
        }}
        className="h-control w-60 bg-surface-1 font-sans text-base"
      >
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <option key={d} value={d}>
            {P.WEEKDAYS[d]}
          </option>
        ))}
      </NativeSelect>
    </SettingsField>
  )
}

/* The creators line's states, for `data-creators-state`, which are
   checking before an answer and while the answer counted under another
   setting than the one on screen, failed, unavailable when the server
   could not count, or ok. */
type CreatorsState = 'checking' | 'failed' | 'unavailable' | 'ok'

// Who may create top-level projects besides org admins. The line under the
// control names who can right now, by the rule projects.create enforces, so
// an admin never has to work out who a setting covers. The server counts
// them (orgs.projectCreators), live while the page shows and paused while
// the tab is hidden, and the line names nobody under a setting the answer
// did not count, as after a change on screen the server has not saved yet.
function ProjectCreatorsField({ setPage }: { setPage: (page: string) => void }) {
  const t = useText('settings')
  /* The segments of "Who can create new projects?" and the toast after
     choosing each, keyed by the setting so a new value needs both. */
  const creatorSettings: Record<OrgVM['projectCreators'], { label: string; toast: string }> = {
    admins: { label: t('admins'), toast: t('adminsCreate') },
    users: { label: t('standardUsers'), toast: t('standardCreate') },
    selected: { label: t('selectedUsers'), toast: t('selectedCreate') },
  }
  const setting = P.org.projectCreators
  const question = t('whoCreates')
  const [beforeNames, afterNames] = t('creators', { names: '\uFFFC' }).split('\uFFFC')
  const [beforeUsers, afterUsers] = t('chooseCreators', { users: '\uFFFC' }).split('\uFFFC')
  const key = P.isAdmin() && P.homeOrg ? JSON.stringify({ org_id: P.homeOrg }) : null
  const view = useLiveView<ProjectCreatorsAnswer>(api.orgs.projectCreators, key)
  const answer = key !== null && view.key === key ? view.value : undefined
  const failed = key !== null && view.key === key && 'error' in view
  const state: CreatorsState = failed
    ? 'failed'
    : answer?.state === 'unavailable'
      ? 'unavailable'
      : answer?.state === 'ok' && answer.setting === setting
        ? 'ok'
        : 'checking'
  const names = answer?.state === 'ok' && state === 'ok' ? creatorPhrase(answer) : []
  return (
    <SettingsField
      label={question}
      width={560}
      hint={
        <span data-project-creators-summary data-creators-state={state}>
          {state === 'checking' && t('checkingCreators')}
          {state === 'unavailable' && t('unavailableCreators')}
          {state === 'failed' && (
            <>
              {t('creatorsFailed')}{' '}
              <Button
                type="button"
                variant="unstyled"
                data-project-creators-retry
                onClick={view.retry}
                className="align-baseline font-normal text-text-1 underline underline-offset-4"
              >
                {t('tryAgain')}
              </Button>
            </>
          )}
          {state === 'ok' && (
            <>
              {beforeNames}
              {names.map((part, i) =>
                part.name ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the phrase is re-derived each render and two people may share a name; position is a part's only identity
                  <span key={i} className="text-text-1">
                    {part.text}
                  </span>
                ) : (
                  part.text
                ),
              )}
              {afterNames}
            </>
          )}
          {setting === 'admins' && <> {t('projectLeads')}</>}
          {setting === 'selected' && (
            <>
              {' '}
              {beforeUsers}
              <Button
                type="button"
                variant="unstyled"
                data-project-creators-users
                onClick={() => setPage('org-users')}
                className="align-baseline font-normal text-text-1 underline underline-offset-4"
              >
                {t('users')}
              </Button>
              {afterUsers}
            </>
          )}
        </span>
      }
    >
      <fieldset data-project-creators className="m-0 min-w-0 border-0 p-0" aria-label={question}>
        <Seg
          value={setting}
          onChange={(next) => {
            void P.setOrg({ projectCreators: next }).then((saved) => {
              if (saved) window.showToast?.(creatorSettings[next].toast)
            })
          }}
          options={Object.entries(creatorSettings).map(([value, { label }]) => ({
            value,
            label,
          }))}
        />
      </fieldset>
    </SettingsField>
  )
}

/** A whole number of the organization's that saves on blur and on Enter,
    such as the attachment limit, `field` of its row. What the person types
    is a draft against the number it began from (lib/savedDraft.ts), and
    `onCommit` passes `save` to the store. A number outside `limit` stays
    typed and marked with the limit's sentence until it changes, an empty
    field puts the saved number back, and a number changed elsewhere while
    the person types shows under the field, which then saves nothing until
    they choose. `fallback` shows while nothing is stored. `what` names it
    in the close warning. */
function OrgNumberField({
  field,
  label,
  value,
  fallback,
  limit,
  what,
  unit,
  hint,
  disabled = false,
  probe,
  onCommit,
}: {
  field: string
  label: string
  value: number
  fallback: number
  limit: Limit
  what: string
  unit: string
  hint?: ReactNode
  disabled?: boolean
  probe: string
  onCommit: (n: number, save: DraftSave<number>) => void
}) {
  const form = wholeNumber<number>(fallback)
  const draft = useSavedDraft(`${P.org.id}:${field}`, value, form, what, disabled)
  // a number refused on blur stays typed and marked until the field changes,
  // or its draft goes (Use saved, Discard)
  const [refused, setRefused] = useStateS(false)
  const commit = () => {
    if (disabled) return
    const raw = draft.text.trim()
    if (!raw || draft.isSaved(raw)) return draft.showSaved()
    const n = wholeIn(limit, raw)
    if (n === null) {
      setRefused(true)
      window.showToast?.(limitSentence(limit), 'error')
      return
    }
    // a conflict waits for Use saved or Keep mine; a pause keeps the number
    if (draft.conflict || P.refusePausedEdit()) return
    onCommit(n, draft.save(n))
  }
  return (
    <SettingsField label={label} width={400} hint={hint}>
      <div className="flex items-center gap-2">
        <Input
          type="number"
          min={limit.min}
          max={limit.max}
          step={1}
          {...{ [probe]: '' }}
          aria-label={label}
          aria-invalid={(refused && draft.unsaved) || undefined}
          aria-describedby={draft.conflict ? draft.conflictId : undefined}
          value={draft.text}
          disabled={disabled}
          onChange={(e) => {
            setRefused(false)
            draft.edit(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={commit}
          className="h-control w-15 bg-surface-1 px-2.5 text-base font-sans"
        />
        <span className="text-base text-text-2">{unit}</span>
      </div>
      <DraftConflictLine draft={draft} text={form.text} />
    </SettingsField>
  )
}

/** General keeps the fields from P.org editable while the root is stale.
    Their saves wait while offline and send their base so the server
    refuses a change over another one. Sign-in, export and deletion each
    read their own state. */
export function OrgGeneralPage({ setPage }: { setPage: (page: string) => void }) {
  const t = useText('settings')
  // P.rootStale, read below, changes with the store's health
  usePlannerVersion('health')
  const canManage = P.isAdmin()
  // the store mounts the app once it has loaded (AuthGate), so neither state
  // shows today; neither shows defaults as the saved settings
  if (!P.loaded || !P.org.id)
    return (
      <>
        <PageTitle>{t('organization')}</PageTitle>
        <p data-org-state={P.loaded ? 'unavailable' : 'loading'} className="text-base text-text-2">
          {P.loaded ? t('orgFailed') : t('loadingOrg')}
        </p>
      </>
    )
  const stale = P.rootStale()
  return (
    <>
      <PageTitle>{t('organization')}</PageTitle>
      <div data-org-state={stale ? 'stale' : 'current'} aria-busy={stale || undefined}>
        <SettingsSection title={t('nameAddress')}>
          <TextField
            label={t('orgName')}
            record={P.org.id}
            value={P.org.name}
            limit={LIMITS.orgName}
            probe="data-org-name"
            onCommit={(v, save) => {
              // the toast waits for the server, so a refusal never reads as done
              void P.setOrg({ name: v }, save.as('name')).then((saved) => {
                if (saved) window.showToast?.(t('orgRenamed'))
              })
            }}
          />
          <OrgAddressField />
        </SettingsSection>
        <SettingsSection title={t('accessLimits')}>
          <OrgNumberField
            field="max_attachment_mb"
            label={t('maxAttachment')}
            value={P.org.maxAttachmentMb}
            fallback={LIMITS.attachmentLimit.max}
            limit={LIMITS.attachmentLimit}
            what="attachment size"
            unit={t('perFile')}
            probe="data-org-attachment-limit"
            disabled={!canManage}
            hint={
              canManage
                ? t('attachmentHint', {
                    min: LIMITS.attachmentLimit.min,
                    max: LIMITS.attachmentLimit.max,
                  })
                : t('adminLimit')
            }
            onCommit={(mib, save) => {
              void P.setOrg({ maxAttachmentMb: mib }, save.as('max_attachment_mb')).then(
                (saved) => {
                  if (saved) window.showToast?.(t('attachmentSaved', { size: mib }))
                },
              )
            }}
          />
        </SettingsSection>
        {canManage && !DEMO_MODE && <SignInSettings key={`sign-in:${P.org.id}`} orgId={P.org.id} />}
        <SettingsSection title={t('calendar')}>
          <SettingsField label={t('dateFormat')} width={330}>
            <NativeSelect
              aria-label={t('dateFormat')}
              value={P.org.dateFormat || 'YYYY-MM-DD'}
              onChange={(e) => {
                const format = e.target.value as NonNullable<OrgPatch['dateFormat']>
                void P.setOrg({ dateFormat: format }).then((saved) => {
                  if (saved) window.showToast?.(t('dateFormatSaved', { format }))
                })
              }}
              className="h-control w-60 bg-surface-1 font-sans text-base"
            >
              {P.DATE_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {t('dateExample', { format: f, example: P.fmtFullWith(f, new Date()) })}
                </option>
              ))}
            </NativeSelect>
          </SettingsField>
          <WeekStartField />
          <SettingsField label={t('weekOne')} width={330}>
            <NativeSelect
              value={P.org.weekOneRule || 'first4day'}
              aria-label={t('weekOne')}
              data-week-one
              onChange={(e) => {
                const rule = e.target.value as OrgPatch['weekOneRule']
                void P.setOrg({ weekOneRule: rule }).then((saved) => {
                  if (saved) window.showToast?.(t('weekUpdated'))
                })
              }}
              className="h-control w-60 bg-surface-1 font-sans text-base"
            >
              <option value="first4day">{t('firstFour')}</option>
              <option value="jan1">{t('januaryFirst')}</option>
              <option value="firstfull">{t('firstFull')}</option>
            </NativeSelect>
          </SettingsField>
        </SettingsSection>
        <SettingsSection title={t('people')}>
          <ProjectCreatorsField setPage={setPage} />
          <OrgNumberField
            field="default_plannable_hours"
            label={t('defaultHours')}
            value={P.org.defaultPlannableHours}
            fallback={DEFAULT_PLANNABLE_HOURS}
            limit={LIMITS.plannableHours}
            what="plannable hours"
            unit={t('hoursNew')}
            probe="data-org-plannable"
            onCommit={(h, save) => {
              void P.setOrg({ defaultPlannableHours: h }, save.as('default_plannable_hours')).then(
                (saved) => {
                  if (saved) window.showToast?.(t('hoursSaved', { hours: h }))
                },
              )
            }}
          />
        </SettingsSection>
        {canManage && <OrganizationExport key={P.org.id} orgId={P.org.id} />}
        {canManage && !DEMO_MODE && (
          <OrganizationDeletion
            key={`deletion:${P.org.id}`}
            orgId={P.org.id}
            orgName={P.org.name}
          />
        )}
      </div>
    </>
  )
}
