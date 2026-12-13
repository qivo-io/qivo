// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { appRect, appScale } from './appScale'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.removeAttribute('data-planner')
  document.body.style.removeProperty('--app-scale')
})

async function planner(measuresZoom: boolean) {
  vi.resetModules()
  document.body.setAttribute('data-planner', '')
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const zoom = measuresZoom ? Number(this.style.getPropertyValue('zoom')) || 1 : 1
    return new DOMRect(0, 0, Number.parseFloat(this.style.width) * zoom, 0)
  })
  const desktop = new EventTarget()
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(
    () => window.innerWidth,
  )
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.defineProperty(desktop, 'matches', {
      get: () => document.documentElement.clientWidth >= Number(query.match(/\d+/)?.[0]),
    }),
  )
  vi.stubGlobal('innerWidth', 1260)
  const { installAppScale } = await import('./appScale')
  return { desktop, dispose: installAppScale() }
}

function layout() {
  return {
    scale: appScale(),
    css: document.body.style.getPropertyValue('--app-scale'),
    phone: document.documentElement.hasAttribute('data-phone'),
  }
}

it('scales the narrow desktop and restores full size on phones and wide desktops', async () => {
  const { desktop, dispose } = await planner(true)
  try {
    expect(layout()).toEqual({ scale: 0.9, css: '0.9', phone: false })

    vi.stubGlobal('innerWidth', 1400)
    window.dispatchEvent(new Event('resize'))
    expect(layout()).toEqual({ scale: 1, css: '', phone: false })

    vi.stubGlobal('innerWidth', 1120)
    window.dispatchEvent(new Event('resize'))
    expect(layout()).toEqual({ scale: 0.8, css: '0.8', phone: false })

    vi.stubGlobal('innerWidth', 1119)
    desktop.dispatchEvent(new Event('change'))
    expect(layout()).toEqual({ scale: 1, css: '', phone: true })
  } finally {
    dispose()
  }
})

it('keeps the phone layout until the desktop fits when zoom leaves measurements unscaled', async () => {
  const { dispose } = await planner(false)
  try {
    expect(layout()).toEqual({ scale: 1, css: '', phone: true })
    vi.stubGlobal('innerWidth', 1400)
    window.dispatchEvent(new Event('resize'))
    expect(layout()).toEqual({ scale: 1, css: '', phone: false })
  } finally {
    dispose()
  }
})

it.each([
  { supported: true, width: 1260, scale: 0.9 },
  { supported: false, width: 1400, scale: 1 },
])(
  'keeps the desktop scale during pinch zoom at $width pixels',
  async ({ supported, width, scale }) => {
    const { dispose } = await planner(supported)
    try {
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width)
      vi.stubGlobal('innerWidth', width / 2)
      window.dispatchEvent(new Event('resize'))
      expect(appScale()).toBe(scale)
      expect(layout().phone).toBe(false)
    } finally {
      dispose()
    }
  },
)

it('measures a scaled element in the same units as its layout and scroll offsets', () => {
  document.body.style.setProperty('--app-scale', '0.8')
  const element = document.createElement('div')
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(-8, 24, 80, 40))
  expect(appRect(element)).toMatchObject({
    left: -10,
    top: 30,
    width: 100,
    height: 50,
    right: 90,
    bottom: 80,
  })
})
