import { fmtHours } from '@/lib/workload'
import type { OverviewView } from '@/store/overviewLists'
import { ProjectName } from '../../components/qivo'
import { useWorkspaceBar } from '../../components/useWorkspaceBar'
import { WorkspaceBar } from '../../components/WorkspaceShell'
import type { ScopeInfo } from '../../store/planner'
import { OvSection } from './OvSection'
import { given, narrower, placeholder, shownOf } from './overviewParts'
import { Fact, LeadFact, Sentence, type SentenceFacts } from './overviewRows'

export function useOverviewSummary(
  info: ScopeInfo,
  summary: OverviewView['summary'],
  facts: SentenceFacts,
) {
  const bar = useWorkspaceBar()
  const counts = shownOf(summary, (s) => s.counts)
  const c = given(counts)
  const tasksLeft = c
    ? c.leaves.backlog + c.leaves.todo + c.leaves.progress + c.leaves.review
    : null
  const sentence = <Sentence facts={facts} tasksLeft={tasksLeft} />
  const figures = (
    <>
      <Fact label="Tasks left" name="tasks-left" state={counts.state}>
        {tasksLeft ?? placeholder(counts)}
      </Fact>
      {bar && <span className="workspace-bar-divider" />}
      <Fact label="Hours left" name="hours-left" state={counts.state}>
        {c ? `${fmtHours(c.left_tenths / 10)}h` : placeholder(counts)}
      </Fact>
      {!info.mine && <LeadFact info={info} bar={bar} />}
    </>
  )
  const note = counts.state === 'unavailable' && (
    <p className={info.mine || bar ? 'pov-note' : 'pov-page-note'} data-ov-counts-note>
      {info.mine
        ? 'Qivo could not count your tasks in one request.'
        : 'Qivo could not count the tasks here in one request.'}
      {narrower(info)}
    </p>
  )
  if (bar)
    return {
      panel: (
        <WorkspaceBar kind="overview">
          <span className="pov-scope">
            {info.mine ? 'My view' : <ProjectName project={info} />}
          </span>
          <span className="workspace-bar-divider" />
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
    <OvSection title="Your status">
      <div className="mov-status-panel" data-ov-status>
        {sentence}
        {totals}
        {note}
      </div>
    </OvSection>
  ) : (
    <>
      <section className="pov-head" data-ov-head aria-label="Summary">
        {sentence}
        {totals}
      </section>
      {note}
    </>
  )
  return { panel, reading: null }
}
