import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { MenuLabel } from '@/components/MenuLabel'
import { Icon, MenuDivider, Popover, PriorityIcon, StatusDot } from '@/components/qivo'
import { Button } from '@/components/ui/button'
import { FilterMenuButton, PriorityRows } from '@/components/viewFilters'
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
    <Button
      {...props}
      type="button"
      variant="ghost"
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : () => onChange(!checked)}
      className={cn(row, 'group aria-disabled:cursor-default aria-disabled:opacity-55')}
    >
      <span aria-hidden className="pointer-events-none grid size-4 place-items-center text-text-2">
        {icon}
      </span>
      {label}
      <span
        aria-hidden
        className="ml-auto flex h-5 w-[34px] shrink-0 items-center rounded-pill bg-[var(--switch-off)] p-0.5 transition-colors group-aria-checked:bg-primary forced-colors:outline"
      >
        <span className="size-4 rounded-full bg-white shadow-card transition-transform group-aria-checked:translate-x-3.5 forced-colors:outline" />
      </span>
    </Button>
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
      ?.focus({ preventScroll: true })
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
            aria-label="Priority, back to Options"
            data-roadmap-options-back
            onClick={() => setChoosing(false)}
          >
            <Icon name="chevronLeft" size={16} />
            Priority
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
            label="Projected delay"
            checked={showProjection}
            onChange={onProjection}
          />
          <OptionSwitch
            data-roadmap-show-done
            icon={<StatusDot status="done" size={17} />}
            label="Show Done"
            {...done}
          />
          <OptionSwitch
            data-roadmap-show-backlog
            icon={<StatusDot status="backlog" size={17} />}
            label="Show Backlog"
            {...backlog}
          />
          {preferencesState === 'failed' && (
            <div
              role="status"
              className="flex flex-col items-start gap-1 px-2 py-1 text-sm text-text-2"
            >
              Couldn't load your preferences.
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
                Try again
              </Button>
            </div>
          )}
          {preferencesState === 'retrying' && (
            <div role="status" className="px-2 py-1 text-sm text-text-2">
              Loading preferences…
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
            Priority
            <span className="ml-auto inline-flex items-center gap-1 text-text-2">
              {priority ? P.PRIORITIES[priority].name : 'All'}
              <Icon name="chevronRight" size={16} />
            </span>
          </Button>
        </>
      )}
    </div>
  )
}

export function RoadmapOptions(props: OptionsProps) {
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
      label="Roadmap options"
      button={(toggle, open) => (
        <FilterMenuButton
          type="button"
          ground="well"
          lit={open || !!selected}
          data-roadmap-options
          aria-label={selected ? `Options, ${selected.name} priority` : 'Options'}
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
                  label: 'Clear priority filter',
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
          <MenuLabel>{selected?.name ?? 'Options'}</MenuLabel>
        </FilterMenuButton>
      )}
    >
      {(close) => <OptionsMenu {...props} done={done} backlog={backlog} close={close} />}
    </Popover>
  )
}
