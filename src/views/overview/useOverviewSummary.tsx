import { useText } from '@/i18n/text'
import { fmtHours } from '@/lib/workload'
import type { OverviewView } from '@/store/overviewLists'
import { ProjectName } from '../../components/qivo'
import { useWorkspaceBar } from '../../components/useWorkspaceBar'
import { WorkspaceBar } from '../../components/WorkspaceShell'
import type { ScopeInfo } from '../../store/planner'
import { OvSection } from './OvSection'
import { overviewNumber } from './overviewFacts'
import { given, narrower, placeholder, shownOf } from './overviewParts'
import { Fact, LeadFact, Sentence, type SentenceFacts } from './overviewRows'

export function useOverviewSummary(
  info: ScopeInfo,
  summary: OverviewView['summary'],
  facts: SentenceFacts,
) {
  const t = useText('overview')
  const bar = useWorkspaceBar()
  const counts = shownOf(summary, (s) => s.counts)
  const c = given(counts)
  const tasksLeft = c
    ? c.leaves.backlog + c.leaves.todo + c.leaves.progress + c.leaves.review
    : null
  const sentence = <Sentence facts={facts} tasksLeft={tasksLeft} />
  const figures = (
    <>
      <Fact label={t('tasksLeft')} name="tasks-left" state={counts.state}>
        {tasksLeft === null ? placeholder(counts) : overviewNumber(tasksLeft)}
      </Fact>
      <Fact label={t('hoursLeft')} name="hours-left" state={counts.state}>
        {c ? t('shortHours', { hours: fmtHours(c.left_tenths / 10) }) : placeholder(counts)}
      </Fact>
      {!info.mine && <LeadFact info={info} bar={bar} />}
    </>
  )
  const note = counts.state === 'unavailable' && (
    <p className={info.mine || bar ? 'pov-note' : 'pov-page-note'} data-ov-counts-note>
      {info.mine ? t('countMineFailed') : t('countFailed')}
      {narrower(info)}
    </p>
  )
  if (bar)
    return {
      panel: (
        <WorkspaceBar kind="overview">
          <span className="pov-scope">
            {info.mine ? t('myView') : <ProjectName project={info} />}
          </span>
          <span aria-hidden="true" className="workspace-bar-divider" />
          {figures}
        </WorkspaceBar>
      ),
      reading: (
        <div className="pov-reading">
          {sentence}
          {note}
        </div>
      ),
    }

  const totals = (
    <div className="pov-facts" data-ov-facts>
      {figures}
    </div>
  )
  const panel = info.mine ? (
    <OvSection title={t('yourStatus')}>
      <div className="mov-status-panel" data-ov-status>
        {sentence}
        {totals}
        {note}
      </div>
    </OvSection>
  ) : (
    <>
      <section className="pov-head" data-ov-head aria-label={t('summary')}>
        {sentence}
        {totals}
      </section>
      {note}
    </>
  )
  return { panel, reading: null }
}
