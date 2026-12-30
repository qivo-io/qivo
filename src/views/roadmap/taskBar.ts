import { messages } from '@/i18n/text'
import { roadmapEdges } from '../../lib/roadmapEdges'
import { type IssueVM, P } from '../../store/planner'
import { type BarShapeInput, barShape } from './barShape'

const t = messages('roadmap')

type BarPaint = 'done' | 'late' | 'behind' | 'unknown' | 'todo' | 'progress' | 'review'
const STATUS_PAINT: Record<string, BarPaint> = {
  backlog: 'todo',
  todo: 'todo',
  progress: 'progress',
  review: 'review',
}

export function taskBar(
  it: IssueVM,
  started: boolean,
  layout: Pick<BarShapeInput, 'start' | 'end' | 'w0' | 'w1' | 'weekW' | 'showProjection'>,
) {
  const done = P.isDone(it)
  const group = P.isGroup(it)
  const paused = P.isPaused(it)
  const status = group ? (started ? 'progress' : 'todo') : it.status
  const tracked = P.tracksDelay(it)
  const delay = tracked && !done ? P.delayOf(it) : null
  const verdict = delay?.status
  const pressure = verdict === 'late' || verdict === 'behind'
  const unknown = tracked && !done && !delay && P.delayUnknown(it)
  const paint: BarPaint = done
    ? 'done'
    : pressure
      ? verdict
      : unknown
        ? 'unknown'
        : (STATUS_PAINT[status] ?? 'todo')
  const statusNote = done ? t('done') : (P.statusOf(status)?.name ?? t('toDo'))
  const delayNote =
    !tracked || done
      ? ''
      : `, ${verdict ? P.DELAY_LABELS[verdict] : unknown ? t('delayUnknown') : t('noDelaySignal')}`
  const notes = `${statusNote}${paused ? t('paused') : ''}${delayNote}`
  const shape = barShape({
    ...layout,
    todayWeek: P.TODAY_WEEK,
    todayPos: P.TODAY_POS,
    done,
    finish: pressure ? delay.fin : null,
  })
  const edges = roadmapEdges(layout.start, shape.stripesTo ?? shape.solidEnd, layout.w0, layout.w1)
  return { ...layout, it, group, paused, paint, pressure, notes, shape, edges }
}

export type TaskBar = ReturnType<typeof taskBar>
