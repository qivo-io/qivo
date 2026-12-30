import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { MenuLabel } from '@/components/MenuLabel'
import { Icon, MenuDivider, Popover, PriorityIcon, StatusDot } from '@/components/qivo'
import { SwitchRow } from '@/components/SwitchRow'
import { Button } from '@/components/ui/button'
import { FilterMenuButton, PriorityRows } from '@/components/viewFilters'
import { useText } from '@/i18n/text'
import { useAppearance } from '@/lib/appearanceContext'
import { hidesBacklog, hidesDone } from '@/lib/roadmapVisibility'
import { cn } from '@/lib/utils'
import { type IssueFilters, P } from '@/store/planner'

const row = 'h-9 w-full justify-start px-2 text-base font-normal has-[>svg]:px-2'

type SwitchState = {
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}

function useVisibilitySwitch(
  hidden: boolean,
  unavailable: boolean,
  saveHidden: (hide: boolean) => Promise<unknown>,
): SwitchState {
  const [pending, setPending] = useState<boolean>()
  return {
    checked: pending ?? !hidden,
    disabled: unavailable || pending !== undefined,
    onChange(show) {
      setPending(show)
      const settled = () => setPending(undefined)
      void saveHidden(!show).then(settled, settled)
    },
  }
}

function OptionSwitch({
  icon,
  label,
  checked,
  disabled,
  onChange,
  ...props
}: SwitchState & {
  icon: ReactNode
  label: string
  [key: `data-${string}`]: unknown
}) {
  return (
    <SwitchRow
      {...props}
      checked={checked}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : () => onChange(!checked)}
      className={cn(
        row,
        'h-auto! min-h-control text-left whitespace-normal aria-disabled:opacity-55',
      )}
    >
      <span aria-hidden className="pointer-events-none grid size-4 place-items-center text-text-2">
        {icon}
      </span>
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </SwitchRow>
  )
}

type OptionsProps = {
  priority: IssueFilters['priority']
  onPriority: (value: IssueFilters['priority']) => void
  showProjection: boolean
  onProjection: (show: boolean) => void
}

function OptionsMenu({
  priority,
  onPriority,
  showProjection,
  onProjection,
  done,
  backlog,
  close,
}: OptionsProps & { done: SwitchState; backlog: SwitchState; close: () => void }) {
  const t = useText('roadmap')
  const { preferencesState, retryPreferences } = useAppearance()
  const [choosing, setChoosing] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const wasChoosing = useRef(false)
  useLayoutEffect(() => {
    if (choosing === wasChoosing.current) return
    wasChoosing.current = choosing
    menu.current
      ?.querySelector<HTMLButtonElement>(
        choosing ? '[aria-pressed="true"]' : '[data-filter-prio-menu]',
      )
      ?.focus()
  }, [choosing])

  return (
    <div
      ref={menu}
      className="max-h-[calc(var(--popover-available-height)_-_12px)] overflow-y-auto"
    >
      {choosing ? (
        <>
          <Button
            type="button"
            variant="ghost"
            className={cn(row, 'font-semibold')}
            aria-label={t('priorityBack')}
            data-roadmap-options-back
            onClick={() => setChoosing(false)}
          >
            <Icon name="chevronLeft" size={16} />
            {t('priority')}
          </Button>
          <MenuDivider />
          <PriorityRows
            priority={priority}
            showFlag
            onPick={(value) => {
              onPriority(value)
              close()
            }}
          />
        </>
      ) : (
        <>
          <OptionSwitch
            data-roadmap-projection
            icon={<Icon name="projection" size={18} />}
            label={t('projectedDelay')}
            checked={showProjection}
            onChange={onProjection}
          />
          <OptionSwitch
            data-roadmap-show-done
            icon={<StatusDot status="done" size={17} />}
            label={t('showDone')}
            {...done}
          />
          <OptionSwitch
            data-roadmap-show-backlog
            icon={<StatusDot status="backlog" size={17} />}
            label={t('showBacklog')}
            {...backlog}
          />
          {preferencesState === 'failed' && (
            <div
              role="status"
              className="flex flex-col items-start gap-1 px-2 py-1 text-sm text-text-2"
            >
              {t('preferencesFailed')}
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={() => {
                  menu.current
                    ?.querySelector<HTMLButtonElement>('[data-roadmap-show-done]')
                    ?.focus()
                  retryPreferences()
                }}
              >
                {t('tryAgain')}
              </Button>
            </div>
          )}
          {preferencesState === 'retrying' && (
            <div role="status" className="px-2 py-1 text-sm text-text-2">
              {t('loadingPreferences')}
            </div>
          )}
          <MenuDivider />
          <Button
            type="button"
            variant="ghost"
            className={row}
            data-filter-prio-menu
            onClick={() => setChoosing(true)}
          >
            <Icon name="flag" size={16} color="var(--text-2)" />
            {t('priority')}
            <span className="ml-auto inline-flex items-center gap-1 text-text-2">
              {priority ? P.PRIORITIES[priority].name : t('all')}
              <Icon name="chevronRight" size={16} />
            </span>
          </Button>
        </>
      )}
    </div>
  )
}

export function RoadmapOptions(props: OptionsProps) {
  const t = useText('roadmap')
  const { preferences, preferencesState, preferencesCurrent } = useAppearance()
  const unavailable = !preferences || preferencesState !== 'ok' || !preferencesCurrent
  const done = useVisibilitySwitch(hidesDone(preferences), unavailable, P.setRoadmapHideDone)
  const backlog = useVisibilitySwitch(
    hidesBacklog(preferences),
    unavailable,
    P.setRoadmapHideBacklog,
  )
  const selected = props.priority ? P.PRIORITIES[props.priority] : null
  return (
    <Popover
      width={260}
      align="right"
      label={t('roadmapOptions')}
      button={(toggle, open) => (
        <FilterMenuButton
          type="button"
          ground="well"
          lit={open || !!selected}
          data-roadmap-options
          aria-label={
            selected ? t('optionsPriorityLabel', { priority: selected.name }) : t('options')
          }
          aria-expanded={open}
          onClick={toggle}
          className={cn(
            'w-32 pr-7 has-[>svg]:pr-7',
            selected && 'justify-start gap-1 pl-2 has-[>svg]:pl-2',
          )}
          clear={
            selected
              ? {
                  kind: 'priority',
                  label: t('clearPriority'),
                  onClear: () => props.onPriority(null),
                }
              : undefined
          }
        >
          <Icon name="sliders" size={16} />
          {selected && (
            <span className="pointer-events-none inline-flex">
              <PriorityIcon priority={selected.id} size={12} />
            </span>
          )}
          <MenuLabel>{selected?.name ?? t('options')}</MenuLabel>
        </FilterMenuButton>
      )}
    >
      {(close) => <OptionsMenu {...props} done={done} backlog={backlog} close={close} />}
    </Popover>
  )
}
