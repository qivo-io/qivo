# Qivo desktop app

**Desktop builds are paused.** The `desktop:compile`, `desktop:dev`,
`desktop:build`, `desktop:package` and `desktop:package:linux` npm scripts
stop before building. Running TypeScript with `desktop/tsconfig.build.json`
checks the desktop entry points without writing files.
The **Desktop test build** workflow is disabled.
Its [definition](../.github/disabled-workflows/desktop-test-build.yml) is
kept outside the active workflows directory.

This folder contains the Electron shell for Qivo on Windows and Linux. The
shell keeps the Qivo web client in a sandboxed Chromium renderer and exposes only the native features
that the client needs:

- The window has no application menu row. Closing it keeps Qivo running in
  the system tray by default. The tray menu offers **Open Qivo** and **Quit
  Qivo**.
- A window started hidden at login reports itself hidden to the page until it
  is first shown ([windowOptions.ts](windowOptions.ts)), so the app's view
  reads stay paused while nobody can see it, as they do in a minimized or
  tray-hidden window. Electron paints a window created hidden unless told
  not to, and its page then reports visible.
- Inbox events can raise native desktop notifications. Clicking one restores
  Qivo and opens the Inbox. The shell also tells the page when the computer
  wakes from sleep ([power.ts](power.ts)), so the app checks for missed Inbox
  activity at once, and answers Show notifications afresh on each read
  (`notifications.currentPermission`).
- A packaged Windows build with a release feed built into it checks that
  feed, downloads updates in the background and shows a native “update
  ready” notification. Qivo waits for active edits and asks before restarting
  to install an update. A normal quit also completes a downloaded update.
  Linux builds have no feed and never update themselves.
- OAuth provider pages open in the system browser. A short-lived, one-time
  `qivo://` callback returns the result to the waiting Qivo window.
- Organization exports download into the Downloads folder, and the app tells
  Qivo when one finished, which deletion reminders count. The download runs
  in the app and shows no progress, and it cannot be stopped from the page.
  When the shell refuses an export link, the page downloads it as a browser
  does, which Qivo does not count.

## Security

The shell follows Electron's
[security checklist](https://www.electronjs.org/docs/latest/tutorial/security):

- The renderer has context isolation, the Chromium sandbox and no Node.js.
  The preload exposes only `window.qivoDesktop`, whose members are the
  settings, notifications, updates, power (the wake from sleep),
  organization export and sign-in bridges, and every IPC handler accepts
  calls only from the top-level page of the configured app origin.
- The shell downloads only organization export links the app's own page
  asks for ([exportDownload.ts](exportDownload.ts)), in the export route's
  shape. A packaged build takes them only from production's export origin,
  `https://api.qivo.io`, compared whole with its port
  ([appURL.ts](appURL.ts)). A run from source takes a Convex site over
  HTTPS or a local backend over HTTP. It downloads one at a time, a ZIP file
  up to the export's 95 MiB cap, into the Downloads folder under the name
  the answer gives, made unique, never where the page says. It removes the
  file of a download that did not finish, and names it to the page when it
  cannot. Every other download keeps Electron's own save dialog.
- The window loads only pages of the configured app origin. A link, a
  redirect or `window.open` to any other page, sign-in providers included,
  goes to the system instead: `http`, `https`, `mailto` and `tel` links open
  in the default app, and other schemes are dropped. A link that opens a
  new window to a page of the app origin outside the app, such as the
  website's terms of service, opens in the default browser too. The shell
  opens no second window.
- [permissions.ts](permissions.ts) refuses every web permission except
  `clipboard-sanitized-write`, which copying a link, text or an image needs.
  Only the app origin's top-level page gets it. Every request from another
  origin or from a frame is refused, and so is every HID, serial and USB
  device. Inbox alerts use the preload bridge, not the web Notification API.
- The hosted app's `Content-Security-Policy` (`vercel.json`) lets the app
  and Qivo Admin pages run scripts only from the deployment and, by hash,
  the one inline script that restores the theme and layout. It also blocks
  plugins, `<base>` changes to another origin and framing.
- A packaged build always loads `https://qivo.io/app`. It ignores
  `QIVO_DESKTOP_URL`, so no environment setting can make a local page the
  trusted app origin. Only a run from source reads it.
- A packaged build checks for updates only at the feed written into it when
  it was built, and a build without one never checks. No environment
  variable names another feed. `QIVO_DISABLE_UPDATES=1` can only turn checks
  off. Only a Windows build can have a feed. A Linux build cannot, because
  electron-updater checks no signature on Linux updates. Before a build with
  a feed checks, the shell removes electron-updater's test variables
  `ELECTRON_BUILDER_LINUX_PACKAGE_MANAGER`, which picks the package manager
  that would install a Linux update as root, and `TEST_UPDATER_ARCH`.
- Packaging flips Electron's
  [fuses](https://www.electronjs.org/docs/latest/tutorial/fuses): no
  `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` or `--inspect`, app code only from
  `app.asar`, which Windows checks against its hash, and no extra `file://`
  privileges.
- A packaged build refuses to start with a Chromium switch that could hand
  its page or update feed to another server or program, or run its child
  processes through one. [switches.ts](switches.ts) lists them: accepting
  untrusted certificates, host mapping, remote debugging, child-process
  launch prefixes and command-line extensions. A run from source accepts
  every switch. Windows shows the reason in a dialog. Linux writes it to
  standard error and opens no window, so start Qivo from a terminal to read
  it. Showing a window first would start the processes and the debugging
  port those switches act on.
- The logon entry of a Linux AppImage starts the file in `APPIMAGE`. Qivo
  reads the variable only when it runs from a folder that an AppImage
  launcher set it for: the AppImage runtime's temporary folder,
  `firejail --appimage` or NixOS `appimage-run`. Otherwise Qivo ignores it,
  so a .deb or .rpm install that inherits it still starts the installed
  program. A build with a feed also removes such a value before the updater
  starts, because an AppImage update replaces the file it names. Linux builds
  have no feed today, so that removal only prepares for a signed Linux feed.
- These rules keep Qivo's own settings from redirecting it. They do not
  protect against a program that already runs as the user. Such a program
  can set loader variables such as `LD_PRELOAD`, edit the per-user Windows
  install, add a trusted certificate or read Qivo's stored data from disk.
- Cookie encryption stays off. Qivo keeps its sign-in in `localStorage`, not
  in cookies, so encryption would protect nothing. On Linux it also makes the
  shell ask the keyring for its key at start, which shows an unlock prompt
  when the keyring is locked, for example after an automatic login.

## Desktop settings

Open **Settings** and choose **Desktop app** under **My settings**.
This page appears only in desktop builds that support these settings. It has
four options. **Start Qivo at logon**, **Close to tray** and **Show
notifications** are enabled by default. **Minimize to tray** starts disabled:

- **Start Qivo at logon** starts Qivo in the system tray when you sign in to
  your computer. Opening Qivo yourself shows its window.
- **Close to tray** keeps Qivo running when you close its window. Turn it off
  to quit when you close the window. **Quit Qivo** in the tray menu always
  quits, regardless of this setting.
- **Minimize to tray** hides Qivo in the tray when you minimize its window.
  When it is off, minimizing keeps Qivo in the taskbar. This setting is
  independent of **Close to tray**.
- **Show notifications** controls native Inbox and update-ready alerts.
  Turning it off leaves Inbox messages and in-app update notices available.

When a desktop update is ready, the tray menu also offers **Restart and
update**, including when notifications are off. Qivo still waits for active
edits and asks before restarting.

These preferences are saved for the current OS user on this computer, not
synced with the Qivo account. A packaged build applies the defaults on its
first run, including an upgrade from a build without desktop preferences.
Saved choices are preserved on subsequent runs. Development launches never
register themselves to start at logon.

Windows uses the current user's login startup entry. Linux uses an XDG
autostart entry. Keep an AppImage at a stable path without `%` so its startup
entry can find it. Linux launchers do not reliably support `%` in executable
paths, so Qivo reports a startup error for those paths. With logon startup
enabled, the AppImage saves `startup-icon.png` in Qivo's per-user data folder
so the icon remains available when the AppImage is unmounted. If the copy
fails, startup still works and the entry requests the `qivo-desktop` icon
that the Debian and RPM packages install.

Linux tray visibility depends on the desktop environment's tray support.
If Qivo cannot create a tray, closing the window minimizes it to the taskbar
instead of hiding it.

## Development

Install the desktop dependencies for strict type checks and unit tests:

```sh
npm run desktop:install
```

During the pause, Vitest excludes the [packaging tests](electron-builder.test.ts)
and [Electron downloader tests](../scripts/electron-download.test.mjs).
The other desktop tests still run.

### Running from source (paused)

When builds resume, start the Vite app and Electron shell together:

```sh
npm run desktop:dev
```

`desktop:dev` loads `http://localhost:5199/app`. Set `QIVO_DESKTOP_URL` when a
different local or preview origin is needed. The main process accepts only
localhost over HTTP and Qivo HTTPS origins. To run the shell from source
against another local server, compile it and start Electron yourself:

```sh
npm run desktop:compile
QIVO_DESKTOP_URL=http://localhost:5347/app npx electron desktop
```

A packaged build ignores `QIVO_DESKTOP_URL` and always loads
`https://qivo.io/app`, so test local changes with a run from source.

## Packaging and updates

The Windows and Linux instructions below apply once desktop builds resume.

On Windows, compile the desktop process and create an unsigned x64 NSIS
installer. The installer loads the hosted Qivo web app so authentication
and Convex origins remain the same as in a browser:

```sh
npm run desktop:package
```

Artifacts are written to `desktop/release/`. The normal package command never
publishes. To build a Windows release that can check a generic HTTPS feed,
provide the feed root while packaging:

```powershell
$env:QIVO_DESKTOP_UPDATE_URL = "https://downloads.example.com/qivo/win"
npm run desktop:package
```

On Windows this build also needs the signing settings described below. The
feed must be HTTPS with no credentials, query string or fragment. Upload
the generated installer and its `latest.yml`/blockmap files to that endpoint
with the same version from `package.json`. The installed app checks only this
feed and reads no feed setting at run time. `QIVO_DISABLE_UPDATES=1` turns
checks off for diagnostics. Signing the installer is required before shipping
it to users. A build for any other platform with a feed fails, as
[Linux builds have no update feed](#linux-builds-have-no-update-feed)
explains for Linux. Qivo has no macOS build configuration.

electron-updater checks the signature of a downloaded Windows update only
when the built-in `app-update.yml` names the publisher. electron-builder
writes that name from the signing settings: the common name of the
certificate in `CSC_LINK` or `win.signtoolOptions` (`certificateFile`,
`certificateSubjectName` or `certificateSha1`), or
`win.signtoolOptions.publisherName`, or `win.azureSignOptions.publisherName`
for Azure Trusted Signing. A name alone matches any trusted certificate with
that common name, so set `win.signtoolOptions.publisherName` or
`win.azureSignOptions.publisherName` to the certificate's full subject, such
as `CN=Qivo AB, O=Qivo AB, C=SE`. electron-updater then requires every field
it names to match. Keep `win.verifyUpdateCodeSignature` unset. A Windows
build with a feed whose configuration names no publisher fails, so the
signing change must set one of these. A test signed with a self-signed
certificate needs that certificate trusted on the test machine.

electron-updater checks the signature with PowerShell. When PowerShell cannot
run at all, for example where AppLocker blocks it, the library logs a warning
and installs the update without the check. Do not block PowerShell on the
computers that run a signed build.

The build refuses `--prepackaged`. electron-builder runs none of its
packing hooks for an app it did not pack itself, so the checks on the update
feed would not run. Package the app in the same run that writes the
installer. The build also refuses to write an installer when another
`afterPack` hook replaces the one in `desktop/electron-builder.cjs`, for
example with `-c.afterPack=<file>` on the command line.

On Ubuntu 26.04 (or another x64 Linux build host), create all three Linux
artifacts with:

```sh
npm run desktop:package:linux
```

The Linux builder needs the RPM toolchain in addition to Node.js:

```sh
sudo apt-get update
sudo apt-get install -y rpm
```

This produces a Debian package (`.deb`) for Ubuntu and other Debian-family
systems, an RPM (`.rpm`) for Fedora/RHEL-family systems, and a portable
AppImage. The `.deb` is the recommended Ubuntu install format because it gets
desktop integration and dependency handling from the package manager. AppImage
is useful when installation privileges are unavailable; its ability to run
depends on the host's user-namespace and desktop security policy. These
packages have no update feed and never update themselves, as
[Linux builds have no update feed](#linux-builds-have-no-update-feed)
explains. If a hardened Ubuntu installation blocks AppImage execution, use
the `.deb` or run the AppImage with `--appimage-extract-and-run` for
diagnostics.

The Linux package command is intentionally build-only.

### Linux builds have no update feed

A Linux build with an update feed fails, whether the feed comes from
`QIVO_DESKTOP_UPDATE_URL` or another publish setting. electron-updater checks
no signature on a `.deb`, `.rpm` or AppImage update. It installs the file
whose SHA-512 the same feed lists, a `.deb` or `.rpm` as root after Qivo asks,
so whoever controls the feed or its HTTPS host would decide what the app
installs. Linux builds have no feed and never check for updates.

The change that allows a Linux feed must add all of this, and remove the
refusal in [electron-builder.cjs](electron-builder.cjs) in the same change:

- **A key the app holds.** The packaged app contains one or more Ed25519
  public keys for Linux updates. The private key stays offline with the
  release signer, never on the feed host or in a workflow that builds
  unreviewed refs. A new key ships in an update signed by the old one.
- **What it signs.** For each release, a signed manifest names the version
  and, for each Linux file, its file name and SHA-512. The signature covers
  the exact manifest bytes and is published next to `latest-linux.yml`.
- **When the app checks.** The app verifies the manifest signature before it
  downloads an update, and refuses a version that is not newer than the
  installed one. After the download it checks the file's SHA-512 against the
  signed manifest, immediately before it hands the file to the package
  manager or replaces the AppImage.
- **What happens on a mismatch.** The app deletes the downloaded file,
  installs nothing, shows no restart prompt, logs the reason and keeps
  running the installed version. It tries again at the next scheduled check.
  No setting turns the check off. A feed without a manifest, or with one
  signed by an unknown key, gets the same treatment.

## Network requests

The window loads the Qivo web app, which makes the same requests as it does
in a browser. The shell itself contacts only the update feed built into it,
and only in a packaged build that has one. Local package builds and
**Desktop test build** artifacts have no feed and never check.

A packaged build checks at startup and then every 4 hours while it runs. A
check is an HTTPS `GET` for `latest.yml` at the feed root. Linux builds have
no feed. electron-updater sends the request from its own in-memory session,
so it carries no Qivo cookies or account data. It contains:

- a `noCache` query parameter holding the current time in base 32
- `User-Agent: electron-builder` and `Cache-Control: no-cache`
- `x-user-staging-id: 00000000-0000-0000-0000-000000000000`, the same value
  on every install
- Chromium's standard request headers, such as `Accept-Language` from the
  system locale and `Accept-Encoding`

electron-updater normally creates a random ID, stores it in `.updaterId` in
the user data folder and sends it in `x-user-staging-id` to place each
install in a staged rollout. The library always sends the header and has no
option to turn the ID off. Qivo does not use staged rollouts, so
`disableStagingUserId` in [privacy.ts](privacy.ts) sets the ID to the nil
UUID before the first check, and the app never reads or writes the file. If
release metadata ever sets `stagingPercentage`, every install updates at
once, and 0 holds back every install.

When the feed lists a newer version, the app downloads the files named in
that metadata, such as the installer and its blockmap, from the same feed.
On Windows, a differential download also requests the installed version's
blockmap unless it is cached, and that URL names the installed version.
Those downloads carry no staging ID.

Chromium's spellchecker normally downloads a Hunspell dictionary from a
Google server for every session, including electron-updater's. The shell
prevents those downloads. Linux has no other spellchecker, so the Linux app
does not check spelling. On Windows, Chromium uses the Windows spellchecker
where it supports the language and otherwise falls back to a downloaded
dictionary. The shell blocks that fallback, so such a language stays
unchecked. Spellchecking on a Windows build has not been tested. The
shell never starts Electron's crash reporter, so it uploads no crash
reports.

## Build dependency security

The root package overrides `tar` to `8.2.5` for every package that asks for
a version before 8.0.2. The versions before 8.0.0 are open to advisories in
which a crafted archive creates links outside the extraction folder, forges
entry names or sizes, or makes extraction hang or run out of memory, such as
[GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) and
[GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m).
Versions 8.0.0 and 8.0.1 are open to
[GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp),
where a small archive exhausts memory or CPU. Use 8.2.1 or later for the
[link extraction](https://github.com/advisories/GHSA-4fq2-59rh-c7cw) and
[Windows path](https://github.com/advisories/GHSA-q375-c72j-q2hj) fixes.
`app-builder-lib` 26.18.1 asks
for `^7.5.7`. It extracts the toolsets that electron-builder downloads for
packaging, such as the AppImage runtime, with `extract()` and a `file`, and
its `tar.*` archive targets, which Qivo does not build, write with
`create()` and a `file`. Version 8 keeps both calls and their options, and
each returns a promise.

The root package also overrides `node-gyp` to `13.2.0` for every package
that asks for a version before 13.2.0. Version 8 of `tar` has no Node.js
streams. node-gyp 12 pipes the Electron or Node.js headers it downloads into
`extract()`, which then fails with `extract needs input or file`, so no
native module would compile. Version 13.2.0 is the first that asks for
tar 8. `@electron/rebuild` 4.2.1, which electron-builder runs to compile the
app's native modules for Electron, asks for `^12.2.0`. It drives node-gyp
through `parseArgv()`, `devDir`, `todo` and `commands`, which version 13
keeps. Version 13 needs Node.js 22.22.2, 24.15.0 or 26 and later, which the
root package's `engines` meets. The desktop app has no native module today,
so a package build compiles nothing, but one added later compiles through
this path. Remove both overrides once `@electron/rebuild` asks for node-gyp
13 ([electron/rebuild#1339](https://github.com/electron/rebuild/issues/1339))
and `app-builder-lib` asks for tar 8, as the electron-builder 27 previews
do.

The root package also overrides `glob` to `15.0.21` for every package that
asks for a version before 14.0.6, the versions open to
[GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g),
where glob drops an absolute `ignore` pattern when the `root` or `cwd`
folder has braces in its name. `@electron/asar` 3.4.1 asks for `^7.1.6`, and
`rimraf` 2.6.3, which `electron-winstaller` reaches through `temp`, asks for
`^7.1.3`. Version 15 has no callback API. `@electron/asar` 3 waits for a
callback from `glob()` in `createPackage()` and `createPackageWithOptions()`,
so these never finish with it, and `rimraf` 2 calls the module as a function
for a path with glob characters, which fails. electron-builder writes
`app.asar` with `createPackageFromStreams()` and checks it with
`statFile()`, which use no glob. Only `@electron/universal` calls
`createPackage()`, for a macOS universal build, and electron-builder loads
`electron-winstaller` only for the Squirrel.Windows target. Qivo makes
neither. While the override is in place, the paused
[packaging test](electron-builder.test.ts) rejects a configuration with a
`mac` or `mas` section or a Windows target other than NSIS. Remove the
override and that test once electron-builder asks for `@electron/asar` 4
and no longer installs `electron-winstaller`, as the electron-builder 27
previews do.

The root package also overrides `minimatch` to `11.0.33` for every package
that asks for a version from 7.0.0 up to 11.0.0, the versions open to
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249).
Those from 7.4.0 on are also open to
[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4),
where the pattern that `minimatch.escape()` returns matches more or less
than the literal input. Version 11.0.12 also fixes
[GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w)
of versions 11.0.6 to 11.0.9, where a `__proto__` key in the options of one
`minimatch()` call changes the cached matcher that later calls with the same
pattern get. Version 11.0.25 fixes
[excessive CPU use when compiling patterns](https://github.com/advisories/GHSA-p9q2-3w37-w9wr).
`app-builder-lib` asks for `^10.2.5` and `@electron/universal` for `^9.0.3`,
and no electron-builder 26 release asks for version 11. Version 11 removes
`makeRe()`, the `AST` class and the regular expressions in `Minimatch.set`.
Neither package uses them. `app-builder-lib` builds `Minimatch` objects with
`dot: true`, calls `match()` with and without `partial`, and tells a literal
pattern from a glob by the strings in `set`, which version 11 keeps for
literal path portions. The releases after 11.0.9 change the matcher cache
that `minimatch()` keeps, the checks of its limit options and `unescape()`,
and match `**` patterns faster. `app-builder-lib` makes its `Minimatch`
objects itself, outside that cache, sets no limit option and calls no
`unescape()`. `@electron/universal` calls `minimatch()` with
`matchBase: true` and runs only for macOS universal builds, which Qivo does
not make. The minimatch 3 and 5 copies of other build packages are outside
these advisories' ranges and stay. Remove the override once no package in
the root package's dependency tree asks for a minimatch version from 7.0.0 up
to 11.0.0. `app-builder-lib` 26.18.1 pins `@electron/universal` 2.0.3, which
asks for `^9.0.3`, so an `app-builder-lib` that asks for version 11 is not
enough by itself.

These overrides affect only the build tools.

Both the root package and the desktop package override `semver` 7 releases
below 7.8.6 to 7.8.6. This fixes
[excessive CPU use when parsing ranges](https://github.com/advisories/GHSA-rfgr-cjwv-66j6).
`app-builder-lib` 26.18.1 uses `~7.7.3` at build time and
`electron-updater` 6.8.12 uses it in the installed app. Remove each
override once its dependency tree resolves a patched version on its own.

## Test builds and release plan

Desktop installers are not published yet. The **Desktop test build** workflow
in GitHub Actions is disabled. When enabled, it accepts a branch, tag or commit
SHA (full or short) and keeps Windows and Linux installers as workflow
artifacts for 7 days. It never creates or changes a GitHub Release and sets
no update feed, so test installs never update themselves. Windows SmartScreen
warns about the unsigned installers. The workflow can build any ref, including
unreviewed code, so it must never receive signing credentials. The Linux job uses
Ubuntu 24.04 to keep the glibc baseline portable; the resulting Debian package
is suitable for Ubuntu 26.04.

The shell loads the hosted web app, so web releases reach desktop users without
a new installer: within about 11 minutes while the window stays visible, and at
once when the window is focused after two minutes or more since the last check
(`src/lib/appUpdates.ts`). When desktop publishing starts, the
installers belong on the same GitHub Release as the web version, attached to
the draft before it is published, because the stable update feed
(`releases/latest/download/`) always reads the newest stable release. A new
shell build is only needed when the shell itself changes; rebuilding it for
every web release would make every user download and reinstall an unchanged
app. Decide the feed, signing and shell versioning before the first public
installer, because installed shells keep the feed URL they were built with.
