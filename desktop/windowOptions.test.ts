import { describe, expect, it } from 'vitest'
import { windowOptions } from './windowOptions.js'

describe('the main window options', () => {
  const icon = '/opt/Qivo/resources/app.asar/assets/qivo.png'

  it('uses the packaged icon on Linux and keeps the executable icon on Windows', () => {
    expect(windowOptions(false, '/preload.cjs', icon, 'linux').icon).toBe(icon)
    expect(windowOptions(false, '/preload.cjs', icon, 'win32')).not.toHaveProperty('icon')
  })

  it('reports a window started hidden as hidden until it is first shown', () => {
    expect(windowOptions(true, '/preload.cjs', icon)).toMatchObject({
      show: false,
      paintWhenInitiallyHidden: false,
    })
  })

  it('paints and shows a window started for the person at once', () => {
    expect(windowOptions(false, '/preload.cjs', icon)).toMatchObject({
      show: true,
      paintWhenInitiallyHidden: true,
    })
  })

  it('keeps the renderer isolated and sandboxed with the given preload either way', () => {
    for (const startHidden of [true, false]) {
      const options = windowOptions(startHidden, '/preload.cjs', icon)
      expect(options.webPreferences).toEqual({
        preload: '/preload.cjs',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      })
      expect(options).toMatchObject({ width: 1440, height: 900, minWidth: 960, minHeight: 640 })
      // backgroundThrottling stays Electron's default, which makes a hidden
      // window report hidden
      expect(options.webPreferences).not.toHaveProperty('backgroundThrottling')
    }
  })
})
