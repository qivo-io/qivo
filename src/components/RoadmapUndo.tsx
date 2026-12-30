import { Button } from '@/components/ui/button'
import { currentLocale, useText } from '@/i18n/text'
import { P } from '../store/planner'
import { menuControl } from './ground'
import { MenuLabel } from './MenuLabel'
import { Icon } from './qivo'
import { RoadmapActionLabel } from './RoadmapActionLabel'

/* `ground` follows ViewFilters (deviation #232): inside the roadmap
   toolbar's well the button is quiet, with the well's tighter radius; on the
   phone agenda, where it stands on the page, it keeps its border. */
export function RoadmapUndo({
  onUndo,
  ground = 'page',
}: {
  onUndo: () => void
  ground?: 'well' | 'page'
}) {
  const t = useText('roadmap')
  const { count, busy, disabled } = P.roadmapUndo
  const toolbar = ground === 'well'
  const showSteps = toolbar && count > 0
  const unavailable = disabled || busy || count === 0
  const title = disabled
    ? t('undoCleared')
    : busy
      ? t('undoWaiting')
      : count === 0
        ? t('undoEmpty')
        : t('undoLast')
  return (
    <Button
      type="button"
      variant={toolbar ? 'quiet' : 'default'}
      className={toolbar ? menuControl(ground) : undefined}
      data-roadmap-undo
      disabled={unavailable}
      aria-label={showSteps ? t('undoSteps', { count }) : undefined}
      title={showSteps ? t(busy ? 'undoSaved' : 'undoAvailable', { title, count }) : title}
      onClick={onUndo}
    >
      <Icon name="rotateCcw" size={16} />
      {toolbar ? (
        <RoadmapActionLabel count={count}>{t('undo')}</RoadmapActionLabel>
      ) : (
        <MenuLabel>
          {count > 0
            ? t('undoCount', {
                number: count.toLocaleString(currentLocale(), { useGrouping: false }),
              })
            : t('undo')}
        </MenuLabel>
      )}
    </Button>
  )
}
