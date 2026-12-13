import { DESKTOP_QUERY } from './useMobile'

const FULL_WIDTH = 1400

export function installAppScale() {
  const desktop = window.matchMedia(DESKTOP_QUERY)
  const { style } = document.body
  function update() {
    const width = window.innerWidth
    const zoom = desktop.matches && width < FULL_WIDTH ? String(width / FULL_WIDTH) : ''
    style.zoom = zoom
    style.setProperty('--app-scale', zoom)
  }
  update()
  window.addEventListener('resize', update)
  desktop.addEventListener('change', update)
  return () => {
    window.removeEventListener('resize', update)
    desktop.removeEventListener('change', update)
    style.zoom = ''
    style.removeProperty('--app-scale')
  }
}

export function appScale(): number {
  return typeof document === 'undefined' ? 1 : Number(document.body?.style.zoom) || 1
}

export function appRect(element: Element, scale = appScale()): DOMRect {
  const rect = element.getBoundingClientRect()
  if (scale === 1) return rect
  return new DOMRect(rect.x / scale, rect.y / scale, rect.width / scale, rect.height / scale)
}
