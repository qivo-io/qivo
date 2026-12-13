const FULL_WIDTH = 1400
const MIN_SCALE = 0.8

function canScalePlanner() {
  if (typeof document === 'undefined' || !document.body?.hasAttribute('data-planner')) return false
  const probe = document.createElement('div')
  probe.style.cssText = `position: fixed; visibility: hidden; width: 100px; zoom: ${MIN_SCALE}`
  document.body.append(probe)
  const { width } = probe.getBoundingClientRect()
  probe.remove()
  return Math.round(width) === 100 * MIN_SCALE
}

const desktopWidth = canScalePlanner() ? FULL_WIDTH * MIN_SCALE : FULL_WIDTH
export const DESKTOP_QUERY = `(min-width: ${desktopWidth}px)`

export function installAppScale() {
  const desktop = window.matchMedia(DESKTOP_QUERY)
  const { style } = document.body
  function update() {
    const width = Math.max(desktopWidth, document.documentElement.clientWidth)
    document.documentElement.toggleAttribute('data-phone', !desktop.matches)
    if (desktop.matches && width < FULL_WIDTH)
      style.setProperty('--app-scale', String(width / FULL_WIDTH))
    else style.removeProperty('--app-scale')
  }
  update()
  window.addEventListener('resize', update)
  desktop.addEventListener('change', update)
  return () => {
    window.removeEventListener('resize', update)
    desktop.removeEventListener('change', update)
    document.documentElement.removeAttribute('data-phone')
    style.removeProperty('--app-scale')
  }
}

export function appScale(): number {
  return typeof document === 'undefined'
    ? 1
    : Number(document.body?.style.getPropertyValue('--app-scale')) || 1
}

export function appRect(element: Element, scale = appScale()): DOMRect {
  const rect = element.getBoundingClientRect()
  if (scale === 1) return rect
  return new DOMRect(rect.x / scale, rect.y / scale, rect.width / scale, rect.height / scale)
}
