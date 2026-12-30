import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { useText } from '@/i18n/text'
import { appScale } from '@/lib/appScale'
import { LandscapeContext } from '@/lib/landscape'
import { useRootMark } from '@/lib/rootMark'
import { useHideOthers } from '@/lib/useHideOthers'
import { useMobileBackLayer } from '@/lib/useMobile'
import { useViewHidden } from '@/lib/viewHidden'
import { Icon } from '../components/qivo'
import { useAppearance } from '../lib/appearanceContext'

type LandscapeProps = {
  children: ReactNode
  title: string
  onClose: () => void
  planning: boolean
}

/** Portaling beside the workspace keeps its entrance animation from becoming
 * the containing block for this full-viewport screen. Task/editor layers can
 * still open above it, and its menus share the transformed coordinate space.
 * A layer like the dialogs, it goes while its kept Roadmap hides
 * (lib/viewHidden.ts) and opens again, anew, when it shows. */
export function LandscapeRoadmap(props: LandscapeProps) {
  return useViewHidden() ? null : <LandscapeLayer {...props} />
}

function LandscapeLayer({ children, title, onClose, planning }: LandscapeProps) {
  const t = useText('roadmap')
  const appearance = useAppearance()
  const [narrow] = useState(() => window.matchMedia('(max-width: 760px)'))
  const [size, setSize] = useState(() => ({ width: innerWidth, height: innerHeight }))
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  // the page behind is hidden from assistive technology while this is open;
  // aria-modal would also silence the announcer (lib/announce)
  useHideOthers(frameRef, true)
  // the floating notices keep the window's axis while this covers it
  useRootMark('landscape-roadmap')
  const closeLayer = useMobileBackLayer(true, onClose, true)
  const closeRef = useRef(closeLayer)
  closeRef.current = closeLayer
  const rotated = narrow.matches && size.height > size.width
  const scale = appScale()
  const width = (rotated ? size.height : size.width) / scale
  const height = (rotated ? size.width : size.height) / scale

  useEffect(() => {
    const resize = () => setSize({ width: innerWidth, height: innerHeight })
    window.addEventListener('resize', resize)
    narrow.addEventListener('change', resize)
    return () => {
      window.removeEventListener('resize', resize)
      narrow.removeEventListener('change', resize)
    }
  }, [narrow])
  useEffect(() => {
    frameRef.current?.querySelector<HTMLButtonElement>('[data-landscape-back]')?.focus()
  }, [])

  return createPortal(
    <LandscapeContext.Provider
      value={{
        host,
        rotated,
        width,
        height,
        toLocal: (x, y) =>
          rotated ? { x: y / scale, y: (size.width - x) / scale } : { x: x / scale, y: y / scale },
      }}
    >
      <div
        ref={frameRef}
        role="dialog"
        aria-label={t('timelineTeam')}
        data-roadmap-landscape={rotated ? 'rotated' : 'natural'}
        className="mobile-roadmap-landscape"
        style={
          {
            width,
            height,
            '--landscape-width': `${width}px`,
            '--landscape-height': `${height}px`,
            transform: rotated ? `translateX(${height}px) rotate(90deg)` : 'none',
          } as CSSProperties
        }
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.stopPropagation()
            closeRef.current()
          }
          if (event.key !== 'Tab') return
          const controls = Array.from(
            frameRef.current?.querySelectorAll<HTMLElement>(
              'button, input, select, textarea, a[href], summary, [tabindex]',
            ) ?? [],
          ).filter(
            (el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length,
          )
          const first = controls[0]
          const last = controls.at(-1)
          if (event.shiftKey && document.activeElement === first && last) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last && first) {
            event.preventDefault()
            first.focus()
          }
        }}
      >
        <div className="appearance-background" aria-hidden="true">
          {appearance.backgroundUrl && (
            <img src={appearance.backgroundUrl} alt="" draggable={false} />
          )}
        </div>
        <header className="mobile-roadmap-landscape-heading">
          <Button
            type="button"
            variant="ghost"
            data-landscape-back
            onClick={closeLayer}
            title={planning ? t('cancelAndReturn') : undefined}
          >
            <Icon name="chevronLeft" size={16} />
            {t('backToAgenda')}
          </Button>
          <h1>{title}</h1>
          <span>{t('timelineTeam')}</span>
        </header>
        {children}
        <div ref={setHost} className="mobile-roadmap-landscape-portals" />
      </div>
    </LandscapeContext.Provider>,
    document.querySelector('.planner-shell') || document.body,
  )
}
