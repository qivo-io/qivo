/* Shared UI primitives. The icon set is in ./icon. */

import { Check } from 'lucide-react'
import {
  type ComponentPropsWithoutRef,
  type CSSProperties,
  cloneElement,
  Fragment,
  forwardRef,
  isValidElement,
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { Badge as UiBadge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PopoverContent, PopoverTrigger, Popover as ShadcnPopover } from '@/components/ui/popover'
import { Progress as UiProgress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { HoverTooltip } from '@/components/ui/tooltip'
import { appScale } from '@/lib/appScale'
import { questionOpen } from '@/lib/discardQuestion'
import { restoreFocus } from '@/lib/focusVisibility'
import { LandscapeContext, landscapeBottomAnchor } from '@/lib/landscape'
import { type StaticControls, useStaticControls } from '@/lib/liveControls'
import { followed, type Opened, openedFrom, scrollStrands } from '@/lib/openerScroll'
import { hasTooltip } from '@/lib/passEscapeOn'
import { useMenuBackLayer } from '@/lib/useMobile'
import { usePickerPlacement } from '@/lib/usePickerPlacement'
import { usePopoverShown } from '@/lib/usePopoverShown'
import { cn } from '@/lib/utils'
import { useViewHidden } from '@/lib/viewHidden'
import { P } from '../../store/planner'
import { ESCAPE_CLEARS, escapeClearsFirst } from '../pickerWords'
import {
  type AvatarSize,
  avatar,
  glyph,
  POPOVER_CLOSED,
  priorityIcon,
  projectName,
} from '../rowElements'
import { Icon } from './icon'

/* The one paused mark: the amber pause glyph, named for readers and drives
   (`[data-paused]`). The Board card, phone task row and Overview list draw it;
   task windows use a labelled edge tab. The Roadmap deliberately draws
   neither (a glyph on the bar would take room the bar cannot spare). The
   span takes the props and ref a tooltip gives its target, which is how a
   tooltip around the mark opens. */
const PausedMark = forwardRef<
  HTMLSpanElement,
  ComponentPropsWithoutRef<'span'> & { size?: number }
>(function PausedMark({ size = 13, className, tabIndex = -1, ...props }, ref) {
  return (
    <span
      {...props}
      ref={ref}
      data-paused
      role="img"
      tabIndex={tabIndex}
      aria-label="Paused"
      className={cn('inline-flex shrink-0', className)}
    >
      {glyph('pause', size, 'var(--warn)')}
    </span>
  )
})

/* ---- Avatars ---------------------------------------------------------- */
/** A person's portrait, or Unassigned's (rowElements.tsx draws it). */
function Avatar({
  id,
  size = 28,
  ring = false,
}: {
  id?: string | null
  size?: AvatarSize
  ring?: boolean
}) {
  return avatar(useStaticControls(), id, size, ring)
}
function AvatarStack({ ids, size = 28 }: { ids: string[]; size?: AvatarSize }) {
  return (
    <div className="[display:flex]">
      {ids.map((id, i) => (
        <div key={id} style={{ marginLeft: i ? -size * 0.3 : 0, zIndex: ids.length - i }}>
          <Avatar id={id} size={size} ring />
        </div>
      ))}
    </div>
  )
}

/* ---- Issue meta glyphs ------------------------------------------------ */
/* Rank is carried TWICE by shape: the glyph fills one, two or three bars, and
   the colour steps up in lightness with it (--prio-low = --text-3, --prio-medium
   = --text-2, --prio-high = --text-1). Only `urgent` spends a hue — it is the
   one level that leaves the lightness ramp, and it drops the bars for a filled
   chip so it is still legible where colour isn't. The colours arrive as
   p.color from the store, already tokens. */
function PriorityIcon({ priority, size = 14 }: { priority: string; size?: number }) {
  return priorityIcon(useStaticControls(), priority, size)
}

/* Linear-style status glyphs, colored by the status tone: dashed ring =
   backlog, empty ring = todo, ring + pie fill = in progress / in review,
   filled circle with check = done. Unknown statuses fall back to a grey ring. */
function StatusDot({ status, size = 14 }: { status: string; size?: number }) {
  const s = P.statusOf(status)
  const tone = s ? s.tone : 'var(--text-3)'
  const id = s ? s.id : ''
  const pie = id === 'progress' ? 0.4 : id === 'review' ? 0.7 : 0
  const pieR = 1.65 // stroke-width 2r paints a disc; dasharray carves the wedge
  return (
    <HoverTooltip content={s ? s.name : status}>
      <span
        tabIndex={-1}
        role="img"
        aria-label={s ? s.name : status}
        className="[display:inline-flex] [flex-shrink:0]"
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 14 14"
          className="[display:block]"
          aria-hidden="true"
        >
          {id === 'done' ? (
            <>
              <circle cx="7" cy="7" r="6" fill={tone} />
              <path
                d="M4.4 7.3 6.2 9.1 9.8 5.3"
                fill="none"
                stroke="#fff"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              {/* 2.4 + 1.85 divides the r=5.4 circumference into 8 whole dashes */}
              <circle
                cx="7"
                cy="7"
                r="5.4"
                fill="none"
                stroke={tone}
                strokeWidth="1.5"
                strokeDasharray={id === 'backlog' ? '2.4 1.85' : undefined}
              />
              {pie > 0 && (
                <circle
                  cx="7"
                  cy="7"
                  r={pieR}
                  fill="none"
                  stroke={tone}
                  strokeWidth={pieR * 2}
                  strokeDasharray={`${pie * 2 * Math.PI * pieR} ${2 * Math.PI * pieR}`}
                  transform="rotate(-90 7 7)"
                />
              )}
            </>
          )}
        </svg>
      </span>
    </HoverTooltip>
  )
}

/* ---- Small atoms ------------------------------------------------------ */
function Chip({
  children,
  color,
  tone = 'soft',
  style,
  className,
}: {
  children?: ReactNode
  color?: string
  tone?: 'soft' | 'solid'
  style?: CSSProperties
  className?: string
}) {
  const base =
    tone === 'solid'
      ? { background: color, color: '#fff', borderColor: 'transparent' }
      : {
          background: color ? `color-mix(in oklab, ${color} 10%, transparent)` : 'var(--surface-3)',
          color: color || 'var(--text-1)',
          borderColor: color ? `color-mix(in oklab, ${color} 20%, transparent)` : 'var(--border)',
        }
  return (
    <UiBadge
      variant="outline"
      style={{ ...base, ...style }}
      className={cn(
        '[display:inline-flex] [align-items:center] [gap:5px] [height:20px] [padding:0_7px] [border-radius:var(--r-sm)] [font-size:var(--fs-xs)] [font-weight:600] [border:1px_solid] [white-space:nowrap]',
        className,
      )}
    >
      {children}
    </UiBadge>
  )
}
/* `--r-pill`, not `borderRadius: height`. Both draw the same fully-rounded bar,
   but the arithmetic version emitted whatever the caller's height happened to
   be — 4px and 5px and 6px radii that belong to no step of the scale. The
   width transition stays a width: this is the one place a length IS the thing
   being animated, and scaleX would smear the rounded caps. */
function ProgressBar({
  value,
  color = 'var(--primary)',
  height = 5,
}: {
  value: number
  color?: string
  height?: number
}) {
  return (
    <UiProgress
      value={Math.max(0, Math.min(100, value))}
      aria-label={`${Math.round(value)}% complete`}
      style={{ height }}
      indicatorStyle={{ background: color }}
      className="w-full rounded-pill bg-surface-3"
      indicatorClassName="rounded-pill transition-transform duration-200"
    />
  )
}
function IssueKey({ id, dim }: { id: string; dim?: boolean }) {
  return (
    <span className={cn('!font-mono text-sm font-medium', dim ? 'text-text-2' : 'text-text-1')}>
      {id}
    </span>
  )
}
/** A project's name, followed by its number when another project shown
    alongside it has the same name (P.projectTag). `owner` names the owning
    project first, as in "Website, Design"; spread a P.projectPlace to get both.
    By default each name truncates and the numbers stay visible; `wrap` lets
    long names wrap. Plain-text places such as <option> use P.projectLabel or
    P.placeLabel instead. */
function ProjectName(props: Parameters<typeof projectName>[0]) {
  return projectName(props)
}
/** ProjectName for a project id, after its owning project with `withOwner`;
    nothing when the project is not loaded. */
function ProjectNameOf({ id, withOwner }: { id: string | null | undefined; withOwner?: boolean }) {
  const place = P.projectPlace(id, !!withOwner)
  return place ? <ProjectName {...place} /> : null
}
/* Button-anchored portal with a transparent backdrop. It consumes outside
   clicks and the first Escape so dismissal cannot also close a parent modal.
   Portaling avoids transformed/scrolling ancestors; the backdrop stops wheel
   scrolling and resize closes the menu to preserve trigger alignment.
   wrapStyle controls the measured trigger box; flex rows may need display:flex
   and flexShrink:0. With backLayer the open menu holds a phone Back entry,
   and close(then) closes it before a callback changes the page.
   onEscapeKeyDown hears Escape before the popover closes on it, and keeps it
   open by preventing the event's default, as a search field inside that
   clears its text first does. Only the Radix popover calls it, not the
   landscape Roadmap's, whose pop stays open instead for a search box
   marked ESCAPE_CLEARS that holds text (AnchoredPop). `modal` makes the
   Radix popover modal: it keeps focus and scrolling inside itself and
   hides the rest from screen readers, which a popover over a modal dialog
   needs to scroll its own list (components/ProjectPicker.tsx inside
   Search). `collisionPadding` keeps the open popover that far inside the
   viewport's edges. `label` names the open Radix popover for screen
   readers. */
type PopoverProps = {
  button: (toggle: () => void, open: boolean) => ReactNode
  children: (close: (then?: () => void) => void) => ReactNode
  width?: number
  align?: 'left' | 'right'
  wrapStyle?: CSSProperties
  backLayer?: boolean
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  modal?: boolean
  collisionPadding?: number
  pickerListHeight?: number
  label?: string
}

function LandscapePopover({
  button,
  children,
  width = 220,
  align = 'left',
  wrapStyle,
}: PopoverProps) {
  const landscape = useContext(LandscapeContext)
  const [anchor, setAnchor] = useState<{ x: number; y: number; opener: Element } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const triggerElement = () =>
    wrapRef.current?.querySelector<HTMLElement>('button, [role="button"]')
  const close = (then?: () => void) => {
    setAnchor(null)
    triggerElement()?.focus({ preventScroll: true })
    then?.()
  }
  const toggle = () => {
    if (anchor) return close()
    const trigger = triggerElement() || wrapRef.current
    if (!trigger || !landscape) return
    const rect = trigger.getBoundingClientRect()
    // Choose the physical corner corresponding to the logical bottom edge.
    // This works for either rotation direction and for the unrotated frame.
    setAnchor({ ...landscapeBottomAnchor(rect, landscape, align), opener: trigger })
  }
  useLayoutEffect(() => {
    if (!anchor || !contentRef.current || contentRef.current.contains(document.activeElement))
      return
    const target = contentRef.current.querySelector<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]',
    )
    target?.focus({ preventScroll: true })
  }, [anchor, landscape?.host])
  const trigger = button(toggle, !!anchor)
  const triggerId = isValidElement(trigger)
    ? (trigger.props as { id?: string }).id || `${id}-trigger`
    : `${id}-trigger`
  return (
    <div ref={wrapRef} style={wrapStyle}>
      {isValidElement(trigger)
        ? cloneElement(trigger as ReactElement<Record<string, unknown>>, {
            id: triggerId,
            'aria-expanded': !!anchor,
            'aria-haspopup': 'dialog',
            'aria-controls': anchor ? id : undefined,
          })
        : trigger}
      {anchor && (
        <AnchoredPop
          x={anchor.x}
          y={anchor.y}
          width={width}
          align={align}
          gap={6}
          opener={anchor.opener}
          onClose={() => close()}
        >
          <div ref={contentRef} id={id} role="dialog" aria-labelledby={triggerId} className="p-1">
            {children(close)}
          </div>
        </AnchoredPop>
      )}
    </div>
  )
}

function Popover(props: PopoverProps) {
  const statics = useStaticControls()
  const landscape = useContext(LandscapeContext)
  if (landscape)
    return (
      <LandscapePopover
        button={props.button}
        width={props.width}
        align={props.align}
        wrapStyle={props.wrapStyle}
      >
        {props.children}
      </LandscapePopover>
    )
  if (statics) return <StaticPopover statics={statics} {...props} />
  return <LivePopover {...props} />
}

/* A closed popover in a static row (liveControls.tsx): the trigger with the
   attributes a closed Radix trigger gives it, and no Radix or Back layer.
   A press makes the row live, which opens the live trigger's popover. */
function StaticPopover({ statics, button, wrapStyle }: PopoverProps & { statics: StaticControls }) {
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = button(() => statics.activate(wrap.current), false)
  return (
    <div ref={wrap} style={wrapStyle} data-popover-wrap>
      {isValidElement(trigger)
        ? cloneElement(trigger as ReactElement<Record<string, unknown>>, POPOVER_CLOSED)
        : trigger}
    </div>
  )
}

function LivePopover({
  button,
  children,
  width = 220,
  align = 'left',
  wrapStyle,
  backLayer = false,
  onEscapeKeyDown,
  modal = false,
  pickerListHeight,
  collisionPadding = pickerListHeight ? 12 : undefined,
  label,
}: PopoverProps) {
  const [open, setOpen] = useState(false)
  const shown = usePopoverShown()
  // The search and its gap, the padding and the border need up to 48px
  // above the scrollable choices.
  const placement = usePickerPlacement(
    open,
    pickerListHeight && pickerListHeight + 48,
    collisionPadding,
  )
  const close = useMenuBackLayer(open, () => setOpen(false), backLayer)
  return (
    <ShadcnPopover
      open={open}
      modal={modal}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
    >
      <div style={wrapStyle} data-popover-wrap data-popover-shown={shown.shown || undefined}>
        <PopoverTrigger asChild ref={pickerListHeight ? placement.trigger : undefined}>
          {button(() => undefined, open)}
        </PopoverTrigger>
      </div>
      <PopoverContent
        ref={shown.content}
        align={align === 'right' ? 'end' : 'start'}
        side={placement.side}
        sideOffset={placement.sideOffset}
        collisionPadding={collisionPadding}
        aria-label={label}
        className={cn(
          'z-[120] rounded-lg p-1 shadow-pop',
          pickerListHeight && 'flex max-h-[var(--popover-available-height)] flex-col [&>*]:min-h-0',
        )}
        style={{ width }}
        onEscapeKeyDown={onEscapeKeyDown}
        onCloseAutoFocus={shown.closed}
      >
        {children(close)}
      </PopoverContent>
    </ShadcnPopover>
  )
}
/* `...rest` reaches the button so a call site can hang its own data-hook on a
   menu row — an action that moved INTO a menu keeps the selector it had when
   it was a button in the page. */
/* `disabled` keeps a readable supporting tone and stops the row hovering,
   rather than dropping it: a menu that changes length depending on state is
   a menu you have to re-read, and a missing row cannot tell you why. */
/* Rows read like every dropdown list's (deviation #326): regular 14px text,
   at least 32px tall. `active` makes the row a choice. A chosen row is
   semibold with a check 8px from its right edge, as FieldSelect's menu and
   every select list mark theirs, and every choice row keeps that column
   clear, so a trailing note lines up whether or not its row is chosen. Leave
   `active` out on action rows; pass `checkColumn` to an action row whose
   trailing note must line up with the choice rows in the same menu. */
function MenuItem({
  active,
  checkColumn = false,
  danger,
  disabled,
  onClick,
  children,
  title,
  ...rest
}: ComponentPropsWithoutRef<'button'> & {
  active?: boolean
  checkColumn?: boolean
  danger?: boolean
  // call sites hang data-hooks on menu rows (see the comment above)
  [key: `data-${string}`]: unknown
}) {
  return (
    <Button
      {...rest}
      type="button"
      variant="ghost"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={cn(
        'h-auto min-h-8 w-full justify-start gap-2 px-2 py-1 text-left text-base font-normal text-text-1 has-[[data-slot=avatar]]:py-2',
        (active !== undefined || checkColumn) && 'relative pr-8 has-[>svg]:pr-8',
        active && 'font-semibold',
        danger && 'text-danger hover:bg-danger-soft hover:text-danger',
        disabled && 'cursor-default disabled:opacity-100',
        disabled && !danger && 'text-text-2',
      )}
    >
      {children}
      {active && (
        // 7px inside the 1px border: 8px from the edge, as in every list
        <span aria-hidden="true" className="absolute right-[7px] flex">
          <Check className="size-4 text-muted-foreground" />
        </span>
      )}
    </Button>
  )
}
function MenuDivider() {
  return <Separator className="mx-1 my-1 w-auto" />
}

/* ---- Unread mark ------------------------------------------------------
   Where the part of a conversation you haven't read begins — drawn in the
   task window's spine and in the inbox thread, from the one thing the app
   calls unread (messages.read_at), so it can never disagree with the sidebar
   badge or the row dot.

   Yes, this is a rule inside a window deviation #65 took the rules out of —
   and it stays. #65 removed rules that were decorative: hairlines separating
   zones the 20 px padding already parted. This one carries information. It
   names a position in time, and spacing cannot say that. It is --primary, not
   --border, precisely so it doesn't read as chrome coming back.

   `tail` is the case where nothing rendered sits at or after the mark (an
   unread status change while the Comments filter hides events, an unread
   comment since deleted). A rule at the bottom with nothing under it would
   lie about where the new part starts, so the caller supplies a sentence. */
function UnreadDivider({ place = 'mark', note }: { place?: 'mark' | 'tail'; note?: ReactNode }) {
  if (place === 'tail') {
    return (
      <div
        data-unread-divider="tail"
        className="[font-size:var(--fs-sm)] [color:var(--text-2)] [padding:2px_0]"
      >
        {note}
      </div>
    )
  }
  return (
    <div data-unread-divider="mark" className="[display:flex] [align-items:center] [gap:8px]">
      <span className="[font-size:var(--fs-sm)] [font-weight:600] [color:var(--text-1)]">New</span>
      <span className="[flex:1] [height:2px] [background:var(--primary)] [opacity:0.45]" />
    </div>
  )
}

/* Radix select supports glyphs, keyboard navigation and focus restoration.
   Its body portal avoids clipping; outside clicks and first Escape dismiss
   only the menu, preserving a parent task modal and its draft.
   menuWidth is a minimum; the menu respects trigger width and available height.
   An action row invokes onSelect without changing the selected value; trailing
   content belongs only to the closed trigger. backLayer gives the menu a phone
   Back entry; a pick closes the menu and applies at once, with no history
   step (lib/useMobile useMenuBackLayer). A menu open as `disabled` turns on
   closes, and a pick made then applies nothing. */
const ACTION_VALUE = '\0action' // no option id can collide with it
function FieldSelect<T extends string>({
  value,
  options,
  onChange,
  action,
  trailing,
  placeholder = 'Select…',
  menuWidth = 200,
  style,
  className,
  disabled = false,
  title,
  'aria-label': ariaLabel,
  backLayer = false,
}: {
  // generic like Seg's: `value` alone names T, so a literal-union state
  // setter passes straight through while options keep their plain-string ids
  value?: T | null
  options: { value: string; label: string; icon?: ReactNode }[]
  onChange: (value: T) => void
  action?: { label: string; icon?: ReactNode; onSelect: () => void }
  trailing?: ReactNode
  placeholder?: string
  menuWidth?: number
  style?: CSSProperties
  className?: string
  disabled?: boolean
  title?: string
  'aria-label'?: string
  backLayer?: boolean
}) {
  const [open, setOpen] = useState(false)
  const shown = usePopoverShown()
  const close = useMenuBackLayer(open, () => setOpen(false), backLayer)
  // a menu open as its select turns off closes, and a pick then applies nothing
  useEffect(() => {
    if (disabled && open) close()
  }, [disabled])
  // a menu pick arrives just before the menu's own close, which carries it
  const pick = useRef<(() => void) | null>(null)
  // the trigger names the choice itself, also while the menu's closed list
  // is away (SelectContent)
  const chosen = options.find((o) => o.value === value)
  return (
    <Select
      value={value ?? undefined}
      disabled={disabled}
      open={open}
      onOpenChange={(next) => {
        if (next) return setOpen(true)
        const then = pick.current
        pick.current = null
        close(then ?? undefined)
      }}
      onValueChange={(next) => {
        if (disabled) return
        const apply = () => {
          if (next === ACTION_VALUE) action?.onSelect()
          else if (next !== value) onChange(next as T)
        }
        if (open) pick.current = apply
        else apply()
      }}
    >
      <SelectTrigger
        data-fieldselect
        data-popover-shown={shown.shown || undefined}
        title={title}
        aria-label={ariaLabel}
        className={cn(
          'h-control max-w-full gap-2 bg-surface-1 text-base text-text-1 has-[[data-slot=avatar]]:h-auto has-[[data-slot=avatar]]:min-h-[46px] has-[[data-slot=avatar]]:py-2',
          className,
        )}
        style={style}
      >
        <SelectValue placeholder={placeholder}>
          {chosen && (
            <>
              {chosen.icon}
              <span className="truncate">{chosen.label}</span>
            </>
          )}
        </SelectValue>
        {/* mr-auto hugs the glyph to the label: the trigger justifies its
            children between its ends, and the chevron keeps the far one */}
        {trailing && <span className="mr-auto flex items-center">{trailing}</span>}
      </SelectTrigger>
      <SelectContent
        ref={shown.content}
        onCloseAutoFocus={shown.closed}
        data-fieldselect-menu
        position="popper"
        align="start"
        className="z-[120] rounded-lg shadow-pop"
        style={{ minWidth: menuWidth }}
        // Radix restores the trigger. Shared modality styles keep pointer
        // picks quiet while preserving real focus and the next Tab stop.
      >
        {options.map((o) => (
          <SelectItem
            key={String(o.value)}
            value={String(o.value)}
            className="text-base text-text-1"
          >
            {o.icon}
            <span className="truncate">{o.label}</span>
          </SelectItem>
        ))}
        {action && (
          <>
            <SelectSeparator />
            <SelectItem value={ACTION_VALUE} className="text-base text-text-1">
              {action.icon}
              <span className="truncate">{action.label}</span>
            </SelectItem>
          </>
        )}
      </SelectContent>
    </Select>
  )
}

/* ---- Anchored pop (fixed, opens at a point; used by grid cells) -------- */
// open AnchoredPops, outermost first — Escape belongs to the TOPMOST pop
// only. Capture listeners on window fire in registration order, so without
// the stack an OUTER pop (the roadmap's WinPicker) would consume Escape and
// unmount the calendar nested inside it. ModalShell also yields Escape while
// any pop is open (via the [data-anchoredpop-backdrop] probe).
const popStack: object[] = []

type AnchoredPopProps = {
  x: number
  y: number
  width?: number
  align?: 'left' | 'center' | 'right'
  gap?: number
  onClose: () => void
  stayOnScroll?: boolean
  /** the element the pop opens from: a scroll closes the pop only once it
      moved this element or took it off the page; without one, every scroll
      outside the pop closes it. With no room below, the pop opens above
      this element rather than over it */
  opener?: Element | null
  /** the pop opens at a point inside its opener, as a menu at the pointer
      does, so with no room below it opens above that point */
  atPointer?: boolean
  /** how many changes made in the pop, such as picks in a picker, have
      reached the page so far. The render in which it grows moves the pop
      with its opener by what that render moved the opener, and a later
      scroll closes the pop only when it moves the opener from there */
  ownMoves?: number
  children?: ReactNode
}

const NOT_MOVED = { left: 0, top: 0 }

/** A pop at a point. It goes, with its listeners, while the kept view it
    opened in is hidden (lib/viewHidden.ts). */
function AnchoredPop(props: AnchoredPopProps) {
  const { opener = null, x, y, ownMoves = 0 } = props
  // Taken when the pop is anchored and again only when it is anchored anew,
  // at a new point or opener, by the first layout effect that asks: the
  // layer's runs before this one. A hidden kept view unmounts the layer and
  // runs both again as it shows, so the check keeps the first record: a pop
  // shown again stands where it was placed and measures its opener's moves
  // from where it was anchored.
  const anchored = useRef<{ opener: Element | null; x: number; y: number } | null>(null)
  const opened = useRef<Opened | null>(null)
  const openerBox = useRef<DOMRect | null>(null)
  const [moved, setMoved] = useState(NOT_MOVED)
  const recordAnchor = useRef(() => {})
  recordAnchor.current = () => {
    const was = anchored.current
    if (was?.opener === opener && was.x === x && was.y === y) return
    anchored.current = { opener, x, y }
    opened.current = opener ? openedFrom(opener) : null
    openerBox.current = opener?.isConnected ? opener.getBoundingClientRect() : null
    if (was) setMoved(NOT_MOVED)
  }
  const followedMoves = useRef(ownMoves)
  // Read while rendering: React writes this render's change to the page only
  // after every component rendered, so this is the opener before the change.
  const followFrom = ownMoves !== followedMoves.current ? opened.current : null
  const before = followFrom ? openedFrom(followFrom.opener, followFrom.point) : null
  useLayoutEffect(() => {
    if (ownMoves === followedMoves.current) return
    followedMoves.current = ownMoves
    const record = opened.current
    // a pop anchored anew in this render took its record where it stands now
    if (!before || record !== followFrom || !record.opener.isConnected) return
    const after = openedFrom(record.opener, record.point)
    opened.current = followed(record, before, after)
    const from = before.was
    const to = after.was
    if (!from || !to) return
    const left = to.left - from.left
    const top = to.top - from.top
    // the opener's edges, which place a pop that opens above it, move with
    // the point by this change alone, as the record does
    const box = openerBox.current
    if (box) openerBox.current = new DOMRect(box.x + left, box.y + top, box.width, box.height)
    setMoved((m) => ({ left: m.left + left, top: m.top + top }))
  }, [ownMoves, before, followFrom])
  useLayoutEffect(() => recordAnchor.current(), [opener, x, y])
  return useViewHidden() ? null : (
    <AnchoredPopLayer
      {...props}
      x={x + moved.left}
      y={y + moved.top}
      recordAnchor={recordAnchor}
      opened={opened}
      openerBox={openerBox}
    />
  )
}

function AnchoredPopLayer({
  x,
  y,
  width = 300,
  align = 'center',
  gap = 10,
  onClose,
  stayOnScroll = false,
  atPointer = false,
  recordAnchor,
  opened,
  openerBox,
  children,
}: AnchoredPopProps & {
  recordAnchor: RefObject<() => void>
  opened: RefObject<Opened | null>
  openerBox: RefObject<DOMRect | null>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const landscape = useContext(LandscapeContext)
  const scale = appScale()
  const viewportWidth = landscape?.width ?? window.innerWidth / scale
  const viewportHeight = landscape?.height ?? window.innerHeight / scale
  const popupWidth = landscape ? Math.min(width, Math.max(0, viewportWidth - 20)) : width
  const toLocal = landscape?.toLocal ?? ((x: number, y: number) => ({ x: x / scale, y: y / scale }))
  const anchor = toLocal(x, y)
  // No hidden-until-measured state: the pop must be focusable while mount
  // effects run (autoFocus and friends fire before the reposition flushes),
  // and the layout effect below corrects the position before first paint.
  const clampLeft = (vx: number) =>
    Math.min(
      Math.max(10, vx - (align === 'left' ? 0 : align === 'right' ? popupWidth : popupWidth / 2)),
      viewportWidth - popupWidth - 10,
    )
  const [pos, setPos] = useState({ left: clampLeft(anchor.x), top: Math.max(10, anchor.y + gap) })
  // reposition reads x/y from the latest render; the ResizeObserver below
  // outlives any single render, so it calls through a ref
  const repositionRef = useRef<(() => void) | null>(null)
  repositionRef.current = () => {
    const el = ref.current
    if (!el) return
    // not getBoundingClientRect: the opening animation scales that box
    const height = el.offsetHeight
    let top = anchor.y + gap
    if (top + height > viewportHeight - 10) {
      // the opener's top and bottom edges in the pop's frame, where they
      // stood as the pop was anchored: the pop follows its opener only
      // through its own changes (ownMoves)
      const box = atPointer ? null : openerBox.current
      const ys = box
        ? [box.left, box.right].flatMap((px) =>
            [box.top, box.bottom].map((py) => toLocal(px, py).y),
          )
        : []
      // as far above the opener as it would have stood below it
      top = box ? Math.min(...ys) - (top - Math.max(...ys)) - height : anchor.y - height - gap
    }
    setPos({ left: clampLeft(anchor.x), top: Math.max(10, top) })
  }
  useLayoutEffect(() => {
    recordAnchor.current()
    repositionRef.current()
  }, [anchor.x, anchor.y, popupWidth, viewportWidth, viewportHeight, align, gap, landscape?.host])
  useEffect(() => {
    // content can grow after open (the calendar's 4→6-row months, WinPicker's
    // tab switch) — anything past the viewport bottom would be unreachable,
    // since the pop is fixed and page scrolling closes it
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => repositionRef.current())
    ro.observe(el)
    return () => ro.disconnect()
  }, [landscape?.host])
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const entry = {}
    popStack.push(entry)
    // Outside mousedowns land on the backdrop below, which consumes them —
    // no document-level listener, so the dismissing click can't also hit
    // whatever sits underneath (the issue modal's scrim in particular).
    const k = (e) => {
      if (e.key !== 'Escape' || hasTooltip()) return
      if (popStack[popStack.length - 1] !== entry) return // a pop stacked on top owns Escape
      // so does the discard question, which opens above every pop
      if (questionOpen()) return
      // A search box in the pop that holds text and clears itself on
      // Escape (ESCAPE_CLEARS) takes this one, and the pop stays open, as
      // a picker popover does (escapeClearsFirst). The prevented default
      // tells the hosts around, such as the landscape Roadmap, that the
      // Escape is taken.
      if (e.target instanceof Node && ref.current?.contains(e.target)) {
        escapeClearsFirst(ESCAPE_CLEARS)(e)
        if (e.defaultPrevented) return
      }
      e.stopImmediatePropagation()
      closeRef.current()
    }
    // The anchor is a snapshot that moves only with the pop's own changes
    // (ownMoves): close rather than drift when the page
    // scrolls or resizes under the pop (scrolls inside the pop don't count).
    // The backdrop parks wheel scrolling, but keyboard focus can Tab past it
    // and scroll a pane underneath, so the listener stays as the safety net.
    // stayOnScroll opts out for pops whose anchor sits in non-scrolling chrome
    // — their own layout changes may clamp a pane's scrollLeft mid-use.
    // A scroll that cannot have moved the opener keeps the pop
    // (scrollStrands): the browser scrolls a pane by itself to keep what
    // shows in place as rows change, in the pane or in a page behind, as when
    // a task gains a file under an open picker or a project moves in the
    // sidebar behind a task window.
    const s = (e) => {
      if (
        !stayOnScroll &&
        ref.current &&
        e.target instanceof Node &&
        !ref.current.contains(e.target) &&
        scrollStrands(e.target, opened.current)
      )
        closeRef.current()
    }
    const rz = () => closeRef.current()
    window.addEventListener('keydown', k, true)
    window.addEventListener('scroll', s, true)
    window.addEventListener('resize', rz)
    return () => {
      popStack.splice(popStack.indexOf(entry), 1)
      window.removeEventListener('keydown', k, true)
      window.removeEventListener('scroll', s, true)
      window.removeEventListener('resize', rz)
    }
  }, [stayOnScroll])
  useEffect(() => {
    // Wheel over the pop's non-scrollable chrome must not scroll the page
    // underneath (Chromium scrolls the scroller under the point regardless of
    // DOM ancestry) — that scroll would trip the close-on-scroll handler
    // above. Let inner scrollables consume the delta; block everything else.
    // Native listener because React's onWheel is passive (can't preventDefault).
    const el = ref.current
    if (!el) return
    const w = (e) => {
      let n = e.target as HTMLElement | null
      while (n && (n !== el || landscape)) {
        if (n.scrollHeight > n.clientHeight + 1) {
          if (
            (e.deltaY < 0 && n.scrollTop > 0) ||
            (e.deltaY > 0 && n.scrollTop + n.clientHeight < n.scrollHeight - 1)
          )
            return
        }
        if (n === el) break
        n = n.parentElement
      }
      e.preventDefault()
    }
    el.addEventListener('wheel', w, { passive: false })
    return () => el.removeEventListener('wheel', w)
  }, [landscape?.host])
  // Portaled to <body>: with a scrollable DOM ancestor, wheel events over the
  // pop's non-scrollable chrome would chain to that ancestor, and the scroll
  // handler above would close the pop mid-use. body is overflow:hidden, so the
  // chain dies there (this also keeps transformed ancestors from hijacking the
  // fixed positioning). The transparent backdrop makes the dismissing click
  // land nowhere else (FieldSelect's pattern) — clicking the issue modal's
  // scrim to dismiss a picker must not also close the modal.
  if (landscape && !landscape.host) return null
  return createPortal(
    <>
      {/* z 110/111: above ModalShell (100) — the calendar opens from fields
          inside the new-issue/milestone modals — and the floating notices and
          toasts (105, lib/floatStack), below palette (120) and tooltips (200).
          pointer-events-auto on both, in every case: a Radix modal dialog
          (ModalShell) turns pointer events OFF on <body> while it is open, and
          a portal to <body> inherits that — the calendar painted above the
          dialog and took no clicks (deviation #239). The dialog stays open
          when the backdrop is pressed: this portal is inside its React tree,
          so Radix counts the press as inside. */}
      <div
        data-anchoredpop-backdrop
        onMouseDown={(e) => {
          e.preventDefault()
          onClose()
        }}
        onClick={(e) => e.stopPropagation()}
        className={cn('inset-0 z-[110] pointer-events-auto', landscape ? 'absolute' : 'fixed')}
      />
      <div
        ref={ref}
        data-floating-surface
        className={cn(
          'animate-in fade-in zoom-in-95 pointer-events-auto [z-index:111] [background:var(--popover)] [border:1px_solid_var(--border)] [border-radius:var(--r-lg)] [box-shadow:var(--qivo-shadow-pop)]',
          landscape ? 'absolute overflow-y-auto overscroll-contain' : 'fixed',
        )}
        style={{
          left: pos.left,
          top: pos.top,
          width: popupWidth,
          maxHeight: landscape ? Math.max(0, viewportHeight - 20) : undefined,
        }}
      >
        {children}
      </div>
    </>,
    landscape?.host || document.body,
  )
}

/* ---- Segmented control -------------------------------------------------- */
/* `ground` selects the surrounding surface: ordinary controls use
   --background, while controls inside raised popovers use --surface-3.
   Themes choose the fills; in Dark and Light --surface-3 is a
   translucent ink, so a raised well tints whatever popover it sits in. */
/* Generic over the value string (inferred from `value`) so a caller whose
   state is a literal union can pass its setter straight through; the store's
   option ids are plain strings, so the one cast at the onClick is the seam. */
/* `height` (24px by default) is only the fallback of `--seg-height`: each tab
   is `var(--seg-height, <height>)`, so a surrounding well can name the tab
   height from its stylesheet — the view-switch well makes it its page
   heading's 32px (appearance.css, deviation #232). */
/* Three option extras serve the top bar's switch: `badge` is drawn on the
   icon's corner (the caller styles and positions it, relative to the 16px
   icon), `divider` stands a vertical rule after the option, splitting the
   switch into groups, and `ariaLabel` names an icon-only option without the
   hover tooltip `title` would open. `disabled` keeps an option in place but
   takes no press, as Deleted items' Projects while Assigned to names
   someone. `label` names the whole control for
   assistive tech, where two segmented controls on one page share an option
   label such as "All". */
function Seg<T extends string>({
  value,
  options,
  onChange,
  height = 24,
  ground = 'page',
  fit = true,
  label,
}: {
  value: T
  options: {
    value: string
    label?: ReactNode
    icon?: string
    title?: string
    badge?: ReactNode
    divider?: boolean
    ariaLabel?: string
    disabled?: boolean
  }[]
  onChange: (value: T) => void
  height?: string | number
  ground?: 'page' | 'raised'
  fit?: boolean
  label?: string
}) {
  const page = ground === 'page'
  return (
    <ToggleGroup
      type="single"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next as T)
      }}
      spacing={3}
      className={cn(
        'shrink-0 flex-wrap gap-[3px] rounded-md border p-[3px]',
        fit ? 'w-fit' : 'w-auto',
        page ? 'border-border bg-background' : 'border-transparent bg-surface-3',
      )}
    >
      {/* `o.title` is optional, and most callers want none: an option whose
          label already names the thing needs no tooltip. One standing for a
          whole destination does — the view switcher's "Board" is "Board view" —
          and that tooltip is also the only text an icon-led option carries. */}
      {options.map((o) => (
        <Fragment key={o.value}>
          <HoverTooltip content={o.title}>
            <ToggleGroupItem
              aria-label={o.ariaLabel ?? (o.label ? undefined : o.title)}
              value={o.value}
              disabled={o.disabled}
              className={cn(
                // the lit slab is the shared toggle on-state (deviation #232);
                // on a raised well — itself --surface-3 — it is --surface-1 so
                // it still stands apart from its ground
                'h-auto gap-2 rounded-sm px-2.5 text-sm text-text-2 [&_svg]:!size-4',
                !page && 'data-[state=on]:bg-surface-1 data-[state=on]:hover:bg-surface-1',
                !fit && 'flex-1',
              )}
              style={{
                height: `var(--seg-height, ${typeof height === 'number' ? `${height}px` : height})`,
              }}
            >
              {o.icon &&
                (o.badge ? (
                  <span className="relative inline-flex">
                    <Icon name={o.icon} size={16} />
                    {o.badge}
                  </span>
                ) : (
                  <Icon name={o.icon} size={16} />
                ))}
              {o.label}
            </ToggleGroupItem>
          </HoverTooltip>
          {o.divider && (
            <span aria-hidden="true" className="h-5 w-px shrink-0 self-center bg-border-strong" />
          )}
        </Fragment>
      ))}
    </ToggleGroup>
  )
}

/* ---- Date controls --------------------------------------------------------
   The visible face is drawn in the organization's date format, and the
   calendar popup is our own: its columns start on the org's first workday
   ("Workdays start on") and its gutter shows the org's calendar week
   numbers. A native date input can do neither — its popup grid is locked
   to the browser locale — so the native control is gone entirely. */

function CalendarPop({
  x,
  y,
  opener,
  value,
  contentRef,
  onPick,
  onClear,
  onClose,
  label,
  takesFocus,
}: {
  x: number
  y: number
  opener: Element
  value?: string | null
  contentRef: RefObject<HTMLDivElement | null>
  onPick: (iso: string) => void
  onClear?: () => void
  onClose: () => void
  /** the dialog's name */
  label: string
  /** whether it takes keyboard focus as it opens, on the picked day or
      today, with the arrow keys moving between days and Tab kept inside */
  takesFocus: boolean
}) {
  const [view, setView] = useState(() => {
    const d = value ? P.isoToDate(value) : new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  const ws = P.org.weekStart ?? 1 // JS getDay numbering — the org's first workday
  // oxlint-disable-next-line react/purity -- the picker reads today from the clock at each render, also right after a resume
  const todayIso = P.isoFromDate(new Date())
  // the day the arrow keys move from: the picked one, else today; and the
  // day to focus once it renders
  const [current, setCurrent] = useState(value || todayIso)
  const toFocus = useRef<string | null>(takesFocus ? current : null)
  useLayoutEffect(() => {
    const iso = toFocus.current
    if (iso === null) return
    toFocus.current = null
    const root = contentRef.current
    const day =
      root?.querySelector<HTMLElement>(`[data-cal-day="${iso}"]`) ??
      root?.querySelector<HTMLElement>('[data-cal-day]')
    day?.focus({ preventScroll: true })
  })
  const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
  const moveFrom = (iso: string, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = STEPS[e.key]
    if (step === undefined) return
    e.preventDefault()
    const d = P.isoToDate(iso)
    d.setDate(d.getDate() + step)
    const next = P.isoFromDate(d)
    setCurrent(next)
    toFocus.current = next
    // a day the grid does not show turns the page to its month
    if (!contentRef.current?.querySelector(`[data-cal-day="${next}"]`))
      setView(new Date(d.getFullYear(), d.getMonth(), 1))
  }
  // Tab stays in the calendar, from its last control to its first and back
  const keepTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return
    const controls = [
      ...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)'),
    ].filter((b) => b.tabIndex >= 0)
    const edge = e.shiftKey ? controls[0] : controls.at(-1)
    if (document.activeElement !== edge) return
    e.preventDefault()
    ;(e.shiftKey ? controls.at(-1) : controls[0])?.focus()
  }
  // rows of 7 days from the week containing the 1st through the week
  // containing the last day of the viewed month (4–6 rows). Compared as
  // calendar days, not epoch ms: in zones whose DST skips midnight (Havana,
  // Santiago) setDate lands on 01:00 and an exact getTime comparison would
  // drop the final row when the month ends on a week-start day.
  const lastIso = P.isoFromDate(new Date(view.getFullYear(), view.getMonth() + 1, 0))
  const rows = []
  {
    const cur = P.weekStartOf(view)
    while (P.isoFromDate(cur) <= lastIso) {
      const row = []
      for (let i = 0; i < 7; i++) {
        row.push(new Date(cur))
        cur.setDate(cur.getDate() + 1)
      }
      rows.push(row)
    }
  }
  // the day Tab reaches: `current` where the grid shows it, else the first
  // of the month on the page
  const tabDay = rows.some((row) => row.some((d) => P.isoFromDate(d) === current))
    ? current
    : P.isoFromDate(view)
  const cell = (d) => {
    const iso = P.isoFromDate(d)
    const isSel = value === iso
    const isToday = iso === todayIso
    const inMonth = d.getMonth() === view.getMonth()
    return (
      <Button
        key={iso}
        type="button"
        data-cal-day={iso}
        title={P.fmtFull(d)}
        tabIndex={takesFocus ? (iso === tabDay ? 0 : -1) : undefined}
        aria-current={isToday ? 'date' : undefined}
        onKeyDown={takesFocus ? (e) => moveFrom(iso, e) : undefined}
        onClick={() => onPick(iso)}
        onMouseEnter={(e) => {
          if (!isSel) e.currentTarget.style.background = 'var(--hover)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = isSel ? 'var(--primary)' : 'transparent'
        }}
        style={{
          border: `1px solid ${isToday && !isSel ? 'var(--primary)' : 'transparent'}`,
          background: isSel ? 'var(--primary)' : 'transparent',
          color: isSel ? '#fff' : inMonth ? 'var(--text-1)' : 'var(--text-3)',
        }}
        className="grid size-control place-items-center rounded-sm p-0 text-sm font-mono cursor-pointer"
        variant="unstyled"
      >
        {d.getDate()}
      </Button>
    )
  }
  return (
    <AnchoredPop x={x} y={y} width={280} opener={opener} onClose={onClose}>
      <div
        ref={contentRef}
        data-calendar
        role="dialog"
        aria-label={label}
        onKeyDown={takesFocus ? keepTab : undefined}
        className="p-2 flex flex-col gap-2"
      >
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="w-control-sm h-control-sm"
            title="Previous month"
            aria-label="Previous month"
            onClick={() => setView((v) => new Date(v.getFullYear(), v.getMonth() - 1, 1))}
          >
            <Icon name="chevronLeft" size={16} />
          </Button>
          <div className="[flex:1] [text-align:center] [font-size:var(--fs-base)] [font-weight:600]">
            {P.MONTHS[view.getMonth()]} {view.getFullYear()}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="w-control-sm h-control-sm"
            title="Next month"
            aria-label="Next month"
            onClick={() => setView((v) => new Date(v.getFullYear(), v.getMonth() + 1, 1))}
          >
            <Icon name="chevronRight" size={16} />
          </Button>
        </div>
        <div className="grid grid-cols-[24px_repeat(7,32px)] gap-px justify-center items-center">
          <span />
          {Array.from({ length: 7 }).map((_, i) => (
            <span
              key={P.WEEKDAYS[(ws + i) % 7]}
              className="[text-align:center] [font-size:var(--fs-xs)] [font-weight:600] [color:var(--text-1)]"
            >
              {P.WEEKDAYS[(ws + i) % 7].slice(0, 2)}
            </span>
          ))}
          {rows.map((row) => {
            const wk = P.weekNumberOf(P.isoToWeek(P.isoFromDate(row[0])))
            return [
              <HoverTooltip key={`w${wk.year}-${wk.num}`} content={`Week ${wk.num} of ${wk.year}`}>
                <span className="[text-align:center] [font-size:var(--fs-xs)] !font-mono [color:var(--text-2)] [cursor:default]">
                  {wk.num}
                </span>
              </HoverTooltip>,
              ...row.map(cell),
            ]
          })}
        </div>
        <div className="flex justify-between border-t border-border pt-2">
          <Button
            type="button"
            variant="ghost"
            className="h-control-sm [font-size:var(--fs-sm)]"
            onClick={() => onPick(todayIso)}
          >
            Today
          </Button>
          {onClear && (
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm [font-size:var(--fs-sm)] [color:var(--text-1)]"
              onClick={onClear}
            >
              Clear
            </Button>
          )}
        </div>
      </div>
    </AnchoredPop>
  )
}

/* the clickable face both date controls share */
function DateCtl({
  display,
  value,
  onPick,
  onClear,
  style,
  disabled = false,
  title,
  className,
  face,
  label,
}: {
  display: string
  value?: string | null
  onPick: (iso: string) => void
  onClear?: () => void
  style?: CSSProperties
  disabled?: boolean
  title?: string
  className?: string
  /** what the trigger shows in place of the date field, as a row's Move
      due date button, which then takes `className` alone. Its calendar
      takes keyboard focus as it opens, as a dialog named `label`, since
      Tab from such a trigger would walk on through the rows around it */
  face?: ReactNode
  /** the trigger's accessible name, with `face` */
  label?: string
}) {
  const [pop, setPop] = useState<{ x: number; y: number; opener: Element } | null>(null)
  const landscape = useContext(LandscapeContext)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const calendarRef = useRef<HTMLDivElement>(null)
  const close = () => {
    const active = document.activeElement
    // Tab can move into the underlying form and scroll its pane, which closes
    // the calendar. Keep that new focus instead of pulling it back here.
    const ownsFocus =
      active === document.body ||
      active === triggerRef.current ||
      calendarRef.current?.contains(active)
    setPop(null)
    if (ownsFocus) restoreFocus(triggerRef.current)
  }
  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        // a select-look field: lit while focused or while its calendar is open
        // (tokens.css's field rule keys on data-field-trigger + aria-expanded)
        data-field-trigger={face === undefined ? '' : undefined}
        aria-haspopup="dialog"
        aria-expanded={!!pop}
        aria-label={label}
        className={
          face === undefined
            ? cn(
                'datectl inline-flex items-center gap-2 h-control px-2.5 bg-surface-1 border border-border rounded-sm text-text-1 text-sm font-mono whitespace-nowrap cursor-pointer disabled:cursor-default disabled:opacity-100',
                className,
              )
            : className
        }
        disabled={disabled}
        title={title}
        onClick={(e) => {
          if (disabled) return
          const r = e.currentTarget.getBoundingClientRect()
          setPop({
            ...(landscape
              ? landscapeBottomAnchor(r, landscape)
              : { x: r.left + r.width / 2, y: r.bottom - 4 * appScale() }),
            opener: e.currentTarget,
          })
        }}
        style={style}
        variant="unstyled"
      >
        {face ?? (
          <>
            <span className={cn('flex-1 text-left', display ? 'text-inherit' : 'text-text-2')}>
              {display || (P.org.dateFormat || 'YYYY-MM-DD').toLowerCase()}
            </span>
            <Icon name="calendar" size={16} color="var(--text-3)" />
          </>
        )}
      </Button>
      {pop && (
        <CalendarPop
          x={pop.x}
          y={pop.y}
          opener={pop.opener}
          value={value}
          contentRef={calendarRef}
          label={label ?? 'Choose a date'}
          takesFocus={face !== undefined}
          onClose={close}
          onPick={(iso) => {
            close()
            onPick(iso)
          }}
          onClear={
            onClear
              ? () => {
                  close()
                  onClear()
                }
              : undefined
          }
        />
      )}
    </>
  )
}

/* ---- Date select (value/onChange use a week index) ------------------------ */
function DateSelect({
  value,
  onChange,
  clearable = false,
  style,
  disabled = false,
  title,
  className,
}: {
  value?: number | null
  onChange: (week: number | null) => void
  clearable?: boolean
  style?: CSSProperties
  disabled?: boolean
  title?: string
  className?: string
}) {
  // picks round to the NEAREST week-grid start; unclamped — weeks are
  // unbounded. clearable → onChange(null): the way back to "unscheduled"
  // (the new-issue modal and the drawer's Plan pickers both use it)
  return (
    <DateCtl
      style={style}
      disabled={disabled}
      title={title}
      className={className}
      display={value == null ? '' : P.fmtFull(P.weekToDate(value))}
      value={value == null ? null : P.isoFromDate(P.weekToDate(value))}
      onPick={(iso) => onChange(P.nearestWeek(iso))}
      onClear={clearable && value != null ? () => onChange(null) : undefined}
    />
  )
}

/* ---- Due-date input (value is an ISO date string) -------------------------- */
function DateInput({
  value,
  onChange,
  clearable = true,
  style,
  disabled = false,
  title,
  className,
  face,
  label,
}: {
  value?: string | null
  onChange: (iso: string | null) => void
  clearable?: boolean
  style?: CSSProperties
  disabled?: boolean
  title?: string
  className?: string
  /** DateCtl's `face` and `label`: a trigger of the caller's own look */
  face?: ReactNode
  label?: string
}) {
  return (
    <DateCtl
      style={style}
      disabled={disabled}
      title={title}
      className={className}
      face={face}
      label={label}
      display={value ? P.fmtISO(value) : ''}
      value={value || null}
      onPick={(iso) => onChange(iso)}
      onClear={clearable && value ? () => onChange(null) : undefined}
    />
  )
}

/* ---- Empty state ---------------------------------------------------------- */
function EmptyState({
  icon = 'inbox',
  title,
  hint,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
}: {
  icon?: string
  title: ReactNode
  hint?: ReactNode
  actionLabel?: ReactNode
  onAction?: () => void
  secondaryLabel?: ReactNode
  onSecondary?: () => void
}) {
  return (
    // where a task window gives focus once the last row it was opened from
    // left the view (lib/taskFocus.ts)
    <div
      data-empty-state
      className="qivo-empty-state animate-in fade-in [flex:1] [display:flex] [flex-direction:column] [align-items:center] [justify-content:center] [gap:6px] [padding:40px] [min-height:260px]"
    >
      <div className="[width:52px] [height:52px] [border-radius:var(--r-xl)] [background:var(--surface-2)] [border:1px_solid_var(--border)] [display:grid] [place-items:center] [margin-bottom:8px] [box-shadow:var(--qivo-shadow-card)]">
        <Icon name={icon} size={22} color="var(--text-3)" />
      </div>
      <div data-empty-state-title className="[font-size:var(--fs-md)] [font-weight:600]">
        {title}
      </div>
      {hint && (
        <div className="[font-size:var(--fs-base)] [color:var(--text-3)] [max-width:380px] [text-align:center] [line-height:1.5]">
          {hint}
        </div>
      )}
      {(actionLabel || secondaryLabel) && (
        <div className="[display:flex] [gap:8px] [margin-top:12px]">
          {actionLabel && (
            <Button
              type="button"
              onClick={onAction}
              className="[background:var(--primary)] [border-color:var(--primary)] [color:#fff] [font-weight:600]"
            >
              <Icon name="plus" size={14} />
              {actionLabel}
            </Button>
          )}
          {secondaryLabel && (
            <Button type="button" onClick={onSecondary}>
              {secondaryLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export type { AvatarSize }
export {
  AnchoredPop,
  Avatar,
  AvatarStack,
  Chip,
  DateInput,
  DateSelect,
  EmptyState,
  FieldSelect,
  Icon,
  IssueKey,
  MenuDivider,
  MenuItem,
  PausedMark,
  Popover,
  PriorityIcon,
  ProgressBar,
  ProjectName,
  ProjectNameOf,
  Seg,
  StatusDot,
  UnreadDivider,
}
