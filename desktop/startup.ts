import fs from 'node:fs'
import path from 'node:path'
import { unsupportedStartupPathMessage, writeFileAtomically } from './settings.js'

export const startupArgument = '--start-minimized'
const startupName = 'io.qivo.desktop'
const installedIcon = 'qivo-desktop'

type AppImageIcon = { source: string; destination: string }

type LoginItemOptions = { path: string; args: string[] }

type StartupOptions = {
  platform: NodeJS.Platform
  packaged: boolean
  executablePath: string
  appImagePath?: string
  configDirectory: string
  userDataDirectory: string
  iconPath: string
  loginItems: {
    getLoginItemSettings: (options: LoginItemOptions) => {
      openAtLogin: boolean
      executableWillLaunchAtLogin: boolean
      launchItems: { name: string; scope: string; args: string[]; enabled: boolean }[]
    }
    setLoginItemSettings: (
      options: LoginItemOptions & {
        openAtLogin: boolean
        enabled: boolean
        name: string
      },
    ) => void
  }
}

function validDesktopPath(value: string) {
  return path.isAbsolute(value) && !/[\r\n\0]/.test(value)
}

function saveStartupIcon(icon?: AppImageIcon): string {
  if (!icon || !validDesktopPath(icon.destination)) return installedIcon
  try {
    writeFileAtomically(icon.destination, fs.readFileSync(icon.source))
    return icon.destination.replaceAll('\\', '\\\\')
  } catch {
    return installedIcon
  }
}

/** Quote both the desktop-entry string and its Exec argument expansion. */
export function linuxAutostartEntry(executablePath: string, icon?: AppImageIcon): string {
  if (!validDesktopPath(executablePath))
    throw new Error('Qivo needs an absolute executable path for logon startup.')
  // GLib checks the executable before expanding escaped percent field codes.
  // Such a path can pass desktop-file validation but still fail at logon.
  if (executablePath.includes('%')) throw new Error(unsupportedStartupPathMessage)
  const argument = executablePath.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\')
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Qivo',
    `Exec="${argument}" ${startupArgument}`,
    `Icon=${saveStartupIcon(icon)}`,
    'Terminal=false',
    'StartupNotify=false',
    '',
  ].join('\n')
}

/**
 * Folders an AppImage launcher runs Qivo from after setting `APPIMAGE` to the
 * file it started: the AppImage runtime's mount and `--appimage-extract-and-run`
 * folders, `firejail --appimage` and NixOS `appimage-run`.
 */
const appImageFolders = [
  /\/\.mount_[^/]+$/,
  /\/appimage_extracted_[^/]+$/,
  /^\/run\/firejail\/appimage$/,
  /\/appimage-run\/[0-9a-f]{64}(\/squashfs-root)?$/,
]

/**
 * Returns the AppImage file to start at logon, or undefined when Qivo is not
 * running from an AppImage. Qivo reads `APPIMAGE` only when its executable
 * sits in a folder an AppImage launcher runs it from, so a value inherited
 * by a .deb or .rpm install cannot make its logon entry or updater act on
 * another file. The environment cannot move the executable.
 */
export function appImagePath(executablePath: string, env: NodeJS.ProcessEnv): string | undefined {
  const folder = path.dirname(executablePath)
  return appImageFolders.some((pattern) => pattern.test(folder)) ? env.APPIMAGE : undefined
}

/** Development launches never register the development Electron executable. */
export function createLoginStartup(options: StartupOptions) {
  const loginOptions = { path: options.executablePath, args: [startupArgument] }
  const filePath = path.join(options.configDirectory, 'autostart', `${startupName}.desktop`)
  const get = (): boolean | undefined => {
    if (!options.packaged) return undefined
    if (options.platform === 'win32') {
      const status = options.loginItems.getLoginItemSettings(loginOptions)
      return (
        status.openAtLogin &&
        status.executableWillLaunchAtLogin &&
        status.launchItems.some(
          (item) =>
            item.name === startupName &&
            item.scope === 'user' &&
            item.enabled &&
            item.args.length === 1 &&
            item.args[0] === startupArgument,
        )
      )
    }
    if (options.platform !== 'linux')
      throw new Error('Logon startup is unavailable on this operating system.')
    try {
      const contents = fs.readFileSync(filePath, 'utf8')
      return (
        /^Type=Application\r?$/m.test(contents) &&
        /^Exec=.+$/m.test(contents) &&
        !/^(Hidden=true|X-GNOME-Autostart-enabled=false)\r?$/m.test(contents)
      )
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
      throw error
    }
  }

  const set = (enabled: boolean): void => {
    if (!options.packaged) return
    if (options.platform === 'win32') {
      const previous = options.loginItems.getLoginItemSettings(loginOptions)
      const previousEnabled = get() ?? false
      options.loginItems.setLoginItemSettings({
        ...loginOptions,
        openAtLogin: enabled,
        enabled,
        name: startupName,
      })
      if (get() !== enabled) {
        options.loginItems.setLoginItemSettings({
          ...loginOptions,
          openAtLogin: previous.openAtLogin,
          enabled: previousEnabled,
          name: startupName,
        })
        throw new Error('The operating system could not change Qivo logon startup.')
      }
      return
    }
    if (options.platform !== 'linux')
      throw new Error('Logon startup is unavailable on this operating system.')
    if (!enabled) {
      fs.rmSync(filePath, { force: true })
      return
    }
    const entry = options.appImagePath
      ? linuxAutostartEntry(options.appImagePath, {
          source: options.iconPath,
          destination: path.join(options.userDataDirectory, 'startup-icon.png'),
        })
      : linuxAutostartEntry(options.executablePath)
    writeFileAtomically(filePath, entry)
  }
  return { get, set }
}
