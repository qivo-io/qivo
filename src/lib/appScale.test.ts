// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { appRect, appScale, installAppScale } from './appScale'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.style.zoom = ''
})

it('scales the narrow desktop and restores full size on phones and wide desktops', () => {
  const desktop = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => desktop)
  vi.stubGlobal('innerWidth', 1260)
  const dispose = installAppScale()
  try {
    const sizes = () => [appScale(), document.body.style.getPropertyValue('--app-scale')]
    expect(sizes()).toEqual([0.9, '0.9'])

    vi.stubGlobal('innerWidth', 1400)
    window.dispatchEvent(new Event('resize'))
    expect(sizes()).toEqual([1, ''])

    vi.stubGlobal('innerWidth', 1120)
    window.dispatchEvent(new Event('resize'))
    expect(sizes()).toEqual([0.8, '0.8'])

    desktop.matches = false
    desktop.dispatchEvent(new Event('change'))
    expect(sizes()).toEqual([1, ''])
  } finally {
    dispose()
  }
})

it('measures a scaled element in the same units as its layout and scroll offsets', () => {
  document.body.style.zoom = '0.8'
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
