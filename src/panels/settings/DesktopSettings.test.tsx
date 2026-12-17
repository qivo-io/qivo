// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../../components/ui/tooltip'
import { noteCapabilityChange } from '../../lib/notify'
import { isUpdateBlocked } from '../../lib/updateSafety'
import { DesktopSettingsPage } from './DesktopSettings'

// Shared controls import the planner through Icon, but this page uses only
// its native settings bridge and must not start an application data client.
vi.mock('../../store/planner', () => ({ P: {} }))
// the notification leader hears a saved Show notifications at once
vi.mock('../../lib/notify', () => ({ noteCapabilityChange: vi.fn() }))

const confirmedSettings: QivoDesktopSettings = {
  startAtLogin: true,
  closeToTray: true,
  minimizeToTray: false,
  showNotifications: true,
}

type SettingsBridge = NonNullable<QivoDesktopBridge['settings']>

function bridge() {
  return {
    get: vi.fn<SettingsBridge['get']>().mockResolvedValue({ ...confirmedSettings }),
    update: vi.fn<SettingsBridge['update']>(),
  }
}

function pendingSnapshot() {
  let resolve!: (value: QivoDesktopSettingsSnapshot) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<QivoDesktopSettingsSnapshot>((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { promise, resolve, reject }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.showToast = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function render(settings: SettingsBridge) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DesktopSettingsPage settings={settings} />
      </TooltipProvider>,
    ),
  )
}

function toggle(label: string) {
  const control = container.querySelector<HTMLButtonElement>(
    `[role="switch"][aria-label="${label}"]`,
  )
  if (!control) throw new Error(`Missing switch ${label}`)
  return control
}

function retryButton() {
  const button = Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === 'Retry',
  )
  if (!button) throw new Error('Missing Retry button')
  return button
}

function expectSwitchesDisabled(disabled: boolean) {
  const controls = container.querySelectorAll<HTMLButtonElement>('[role="switch"]')
  expect(controls).toHaveLength(4)
  for (const control of controls) {
    expect(control.disabled).toBe(false)
    expect(control.getAttribute('aria-disabled') === 'true').toBe(disabled)
  }
}

describe('desktop settings page recovery', () => {
  it('retries a failed load and replaces the error with the confirmed settings', async () => {
    const settings = bridge()
    const retry = pendingSnapshot()
    settings.get
      .mockRejectedValueOnce(new Error('Settings unavailable'))
      .mockReturnValueOnce(retry.promise)
    await render(settings)

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't load desktop settings.",
    )
    expect(container.querySelector('[role="switch"]')).toBeNull()
    const retryLoad = retryButton()
    retryLoad.focus()
    await act(async () => retryLoad.click())
    expect(document.activeElement).toBe(retryLoad)
    expect(retryLoad.getAttribute('aria-disabled')).toBe('true')
    await act(async () => retryLoad.click())
    expect(settings.get).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Loading desktop settings…',
    )

    await act(async () => retry.resolve({ ...confirmedSettings }))
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(document.activeElement).toBe(toggle('Start Qivo at logon'))
    expect(toggle('Start Qivo at logon').getAttribute('aria-checked')).toBe('true')
    expect(toggle('Minimize to tray').getAttribute('aria-checked')).toBe('false')
    expectSwitchesDisabled(false)
  })

  it('keeps confirmed values after a rejected save and failed readback, then allows another save', async () => {
    const settings = bridge()
    const save = pendingSnapshot()
    settings.get
      .mockResolvedValueOnce({ ...confirmedSettings })
      .mockRejectedValueOnce(new Error('Readback unavailable'))
    settings.update.mockReturnValueOnce(save.promise).mockResolvedValueOnce({
      ...confirmedSettings,
      showNotifications: false,
    })
    await render(settings)

    const notifications = toggle('Show notifications')
    notifications.focus()
    await act(async () => notifications.click())
    expect(settings.update).toHaveBeenCalledWith({ showNotifications: false })
    expect(toggle('Show notifications').getAttribute('aria-checked')).toBe('true')
    expectSwitchesDisabled(true)
    expect(document.activeElement).toBe(notifications)
    await act(async () => notifications.click())
    expect(settings.update).toHaveBeenCalledTimes(1)
    expect(isUpdateBlocked()).toBe(true)

    await act(async () => save.reject(new Error('Save unavailable')))
    expect(settings.get).toHaveBeenCalledTimes(2)
    expect(toggle('Show notifications').getAttribute('aria-checked')).toBe('true')
    expect(window.showToast).toHaveBeenCalledWith(
      "Couldn't save desktop settings. Try again.",
      'error',
    )
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expectSwitchesDisabled(false)
    expect(isUpdateBlocked()).toBe(false)

    await act(async () => toggle('Show notifications').click())
    expect(settings.update).toHaveBeenCalledTimes(2)
    expect(toggle('Show notifications').getAttribute('aria-checked')).toBe('false')
    expect(window.showToast).toHaveBeenCalledTimes(1)
    expectSwitchesDisabled(false)
  })

  it('reads back a rejected startup warning, saves another setting and retries the unchanged startup choice', async () => {
    const settings = bridge()
    const warning = 'Qivo couldn’t apply logon startup. Change this setting or try again.'
    settings.get.mockResolvedValueOnce({ ...confirmedSettings }).mockResolvedValueOnce({
      ...confirmedSettings,
      startAtLoginError: warning,
    })
    settings.update
      .mockRejectedValueOnce(new Error('Startup registration failed'))
      .mockResolvedValueOnce({
        ...confirmedSettings,
        showNotifications: false,
        startAtLoginError: warning,
      })
      .mockResolvedValueOnce({ ...confirmedSettings, showNotifications: false })
    await render(settings)

    await act(async () => toggle('Start Qivo at logon').click())
    expect(settings.update).toHaveBeenNthCalledWith(1, { startAtLogin: false })
    expect(settings.get).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain(warning)
    expect(toggle('Start Qivo at logon').getAttribute('aria-checked')).toBe('true')
    expectSwitchesDisabled(false)

    await act(async () => toggle('Show notifications').click())
    expect(settings.update).toHaveBeenNthCalledWith(2, { showNotifications: false })
    expect(toggle('Show notifications').getAttribute('aria-checked')).toBe('false')
    expect(container.textContent).toContain(warning)
    expect(retryButton().disabled).toBe(false)

    await act(async () => retryButton().click())
    expect(settings.update).toHaveBeenNthCalledWith(3, { startAtLogin: true })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).not.toContain('Retry')
    expect(toggle('Start Qivo at logon').getAttribute('aria-checked')).toBe('true')
    expect(toggle('Show notifications').getAttribute('aria-checked')).toBe('false')
    expectSwitchesDisabled(false)
  })

  it('keeps focus on Retry after a failed startup save and returns it to the switch on success', async () => {
    const settings = bridge()
    const retry = pendingSnapshot()
    settings.get.mockResolvedValue({ ...confirmedSettings, startAtLoginError: 'Try again.' })
    settings.update.mockReturnValueOnce(retry.promise).mockResolvedValueOnce(confirmedSettings)
    await render(settings)
    const button = retryButton()
    button.focus()
    await act(async () => button.click())
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.disabled).toBe(false)
    await act(async () => button.click())
    expect(settings.update).toHaveBeenCalledTimes(1)
    await act(async () => retry.reject(new Error('Unavailable')))
    expect(document.activeElement).toBe(button)
    expect(button.hasAttribute('aria-disabled')).toBe(false)
    await act(async () => button.click())
    expect(document.activeElement).toBe(toggle('Start Qivo at logon'))
  })

  it('tells the notification leader once a save answered, and not after a refused one', async () => {
    const settings = bridge()
    settings.update
      .mockResolvedValueOnce({ ...confirmedSettings, showNotifications: false })
      .mockRejectedValueOnce(new Error('Save unavailable'))
    vi.mocked(noteCapabilityChange).mockClear()
    await render(settings)
    await act(async () => toggle('Show notifications').click())
    expect(noteCapabilityChange).toHaveBeenCalledOnce()
    await act(async () => toggle('Show notifications').click())
    expect(noteCapabilityChange).toHaveBeenCalledOnce()
  })
})
