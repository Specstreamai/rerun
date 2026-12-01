# Rerun desktop app

An Electron shell around the Rerun web app: the window loads the server (`https://app.rerun.build`,
or a self-hosted one) and everything a person sees is drawn by `apps/ui`. A web deploy reaches the
app without a desktop release. The shell only adds what a browser tab cannot: a native window and
menus, sign-in through the system browser, links and downloads that behave like a desktop app,
updates of its own.

```
src/main/       the main process: window, navigation rules, permissions, IPC, deep links, updater
src/worker/     the linked computer's worker, a utilityProcess: the sockets, the commands, the jobs
src/preload/    exposes window.rerunShell (to the server's pages) and window.rerunShellLocal (to the
                shell's own pages), nothing to any other origin
src/renderer/   the shell's own pages, served from rerun-shell://app: offline, find bar, server picker
src/shared/     IPC channel names, the language packs of the shell
e2e/            scenarios played by `pnpm verify:desktop`, and the update loop
```

The contract with the web app is `packages/contracts/src/desktop-shell.ts`: `window.rerunShell`, its
`apiVersion` and its `capabilities`. The web reads it in one place, `apps/ui/lib/desktop-shell`, and
checks a capability before using it: an app stays installed for months while the web ships every day.
The server recognizes the app by the `RerunDesktop/<version> (<platform>; <channel>)` token of its
User-Agent and renders the desktop chrome from the first paint (`<html data-desktop-shell>`).

## Run it

```bash
pnpm dev:desktop                 # the development app ("Rerun Dev") on this workspace's hub
RERUN_DESKTOP_URL=https://staging.rerun.build pnpm dev:desktop
```

`RERUN_DESKTOP_URL` points a development or staging build at any server; a packaged stable build
ignores it. `RERUN_DESKTOP_USER_DATA` gives a run a data folder of its own.

## Channels

| Channel | App | Id | URL scheme | Server |
|---|---|---|---|---|
| `stable` | Rerun | `build.rerun.desktop` | `rerun-desktop://` | `RERUN_DESKTOP_DEFAULT_URL` (app.rerun.build in the official build) |
| `staging` | Rerun Staging | `build.rerun.desktop.staging` | `rerun-desktop-staging://` | staging.rerun.build |
| `dev` | Rerun Dev | `build.rerun.desktop.dev` | `rerun-desktop-dev://` | the local hub |

Each has its own data folder, icon (`pnpm icons` draws them from the iOS icon) and update feed. A
build from the sources without `RERUN_DESKTOP_DEFAULT_URL` opens on "Connect to your server". The
name and the icon are build parameters: a fork ships under its own (see `TRADEMARK.md`).

## Security

The window shows remote content, so: sandboxed renderer, context isolation, no Node in any page, a
preload that exposes a fixed API and never `ipcRenderer`. Every IPC handler checks the sending frame
(main frame, the server's origin or the shell's pages). Only the server navigates in the window; the
rest of the web opens in the browser, Stripe's hosted pages in a window of the app's session.
Permissions are refused unless the server asks for one its features use (notifications, clipboard,
microphone, screen capture, full screen). Fuses: no `RunAsNode`, no `NODE_OPTIONS`, no inspector
flags, cookies encrypted with the system keychain, the app loaded from its integrity-checked asar.

## Sign-in

Google refuses embedded web views, so Google and Apple sign in through the system browser (RFC 8252,
PKCE): the app opens `/auth/desktop` with a challenge, the person confirms in the browser, the browser
hands a one-time code back through the app's URL scheme (or shows it to paste), and the app spends it
with its verifier at `/api/desktop/auth/exchange` for a session of its own. Email and phone codes work
in the window as they do on the web. A service's sign-in (Gmail, an MCP server) takes the iOS app's
chain: a ticket, the browser, a claim back through the scheme.

## Self-hosted

"Connect to your server" (the menu's Change Server…, or the link under the sign-in methods) asks
`/api/desktop/config` whether the address is a Rerun hub that serves this version, warns about plain
http on another machine, and moves the app there: each server keeps its own session. The IPC guard
follows the server the window shows, not only the configured one.

## Native

- Notifications: the web's notifications go through the system's (`notifications.show`) as soon as the
  person is in another app; a click brings the window back and the page opens what it was about.
  Whether someone is looking comes from the window's state (`lib/desktop-shell/attention.ts`), since
  the window keeps its timers when hidden and `document.visibilityState` stays visible.
- The count of what waits: on the Dock (macOS), a dot over the taskbar button (Windows), the tray.
- A tray icon (menu bar on macOS): open, what waits, open at login, updates, quit. On Windows and
  Linux, closing the window leaves the app there (a setting); macOS keeps the app in the Dock.
- Open at login, started hidden; settings in the Desktop tab of the account (`settings.get/set`).
- A browser that signed the app in (cookie `rr_desktop_app`) offers once per tab to open the page in
  the app (`rerun-desktop://open?path=/…`, a path of the server and nothing else): the link of an
  email lands in the browser, the work happens in the app.
- Quick ask: ⌘⇧Space (Ctrl+Shift+Space) by default, from any app, opens a small floating field for
  the Chief of Staff (`/quick-ask`). The person records another shortcut, or none, in the Desktop tab
  (`quickAsk.setShortcut`, capability `quickAskShortcut`); the shell checks it
  (`quickAskAccelerator` of `@rerun/contracts`), keeps the previous one when the system refuses the
  new keys, and holds it back while a new one is recorded (`quickAsk.pauseShortcuts`).
  Space held in the empty field records the question and sends its transcript (capability
  `quickAskVoice`: `quickAsk.hold` keeps the window up while the system asks for the microphone,
  `quickAsk.openMicrophoneSettings` opens its pane when it was refused).
  A second global shortcut, ⌥⇧Space (Alt+Shift+Space) by default, opens it listening (capability
  `quickAskVoiceShortcut`, `setShortcut('voice', …)`): the page hears it through `quickAsk.onShortcut`,
  and a second press sends instead of putting the window away. A window the shell puts away while it
  listens stops listening and sends nothing (`quickAsk.onHidden`). The text goes to the main window through the origin's localStorage, never a
  URL a link could forge, and the main window asks it in a new conversation.
- The coworker dock (`coworker-dock.ts`, capability `coworkerDock`): a transparent window as tall as
  the screen, glued to an edge (`/coworker-dock`), on top of every app and every desktop. The page
  draws the rail; outside it the clicks go through (`setIgnoreMouseEvents` with forwarding, a pointer
  poll on Linux). The main window publishes the coworkers and their counts (`coworkerDock.publish`),
  so the dock follows its workspace and its badge; a click on "+" goes back to it. With
  `coworkerDockNotes`, a click on a buddy opens its card on the dock: the page chats with the coworker
  through the hub's own chat routes, on the session it shares with the main window, and shows its
  notes. "Open in Rerun" on the card sends the conversation to the main window (`coworkerDock.openChat`,
  capability `coworkerDockChat`); an older shell opens the coworker (`coworkerDock.open`). The
  Chief of Staff is published first (`COWORKER_DOCK_FOREMAN_ID`), drawn as its orb, and opens the same
  card. With `coworkerDockArrange`, a buddy dragged up or down changes the order
  (`coworkerDock.reorder`), a right-click on a buddy hides it and "Show in Dock" brings it back. The
  order and the hidden coworkers live in `settings.json` (`coworkerDock.arrangements`), for each
  server and workspace (`workspaceKey`), the 20 last ones; a new coworker shows until it is hidden,
  and the order of the sidebar never moves. A
  workspace without coworkers publishes nothing, and "+" carries the reason it is disabled
  (`createBlockedReason`). A full navigation of the main window that publishes nothing again within
  10 s (the offline page, sign-in) hides the dock. The edge, the position along it, how tall the rail
  may grow (`maxHeight`, dragged from the bars above and below it, `COWORKER_DOCK_MIN_HEIGHT` at least),
  the display and the folded state live in `settings.json`.
- New Window (⌘⇧N): another window of the same session; each keeps its own workspace (the web
  holds it per tab).
- Menus and tray in the language the person reads Rerun in (`locale.set`), a right-click menu
  (editing, spelling, links, images).

## Release

```bash
RERUN_DESKTOP_CHANNEL=staging RERUN_DESKTOP_DEFAULT_URL=https://staging.rerun.build pnpm --filter rerun-desktop package
```

It makes one installer per architecture (a DMG for Apple Silicon and one for Intel, an NSIS installer for
x64 and one for Arm): a universal build carries Chromium twice. The updater takes the file of its own
architecture from the feed.

Unsigned (ad hoc on macOS) unless signing credentials are in the environment: see
`electron-builder.config.ts`. The signed, notarized release and its upload to the update feed
(`downloads.rerun.build/desktop/<channel>/`) run in Rerun Cloud's private repository. A bad release is
pulled by publishing a higher version; `DESKTOP_MIN_SHELL_VERSION` on the server makes older apps
update before they load anything.

## Tests

```bash
pnpm --filter rerun-desktop test                                         # the rules, without Electron
pnpm verify:desktop --scenario apps/desktop-app/e2e/shell.mjs            # the window's rules
pnpm verify:desktop --native --scenario apps/desktop-app/e2e/title-bar.mjs
pnpm verify:desktop --signed-out --scenario apps/desktop-app/e2e/sign-in.mjs
pnpm verify:desktop --scenario apps/desktop-app/e2e/links.mjs
pnpm verify:desktop --scenario apps/desktop-app/e2e/native.mjs
pnpm verify:desktop --scenario apps/desktop-app/e2e/open-links.mjs
pnpm verify:desktop --onboarded --engine --scenario apps/desktop-app/e2e/quick-ask.mjs
pnpm verify:desktop --onboarded --engine --scenario apps/desktop-app/e2e/coworker-dock.mjs
pnpm verify:desktop --signed-out --scenario apps/desktop-app/e2e/self-hosted.mjs
pnpm verify:desktop --scenario apps/desktop-app/e2e/launch.mjs
pnpm verify:desktop --packaged --scenario apps/desktop-app/e2e/shell.mjs # the packaged app, fuses on
CSC_NAME="<a signing identity>" node apps/desktop-app/e2e/update-loop.mjs # 0.0.1 updates itself to 0.0.2
```

CI builds the installers of every pull request that touches the app on macOS, Windows (NSIS) and
Linux (AppImage, deb), unsigned, and keeps them three days as artifacts of the run.

Playwright cannot click a system notification or a native menu, and under Playwright macOS does
not draw the traffic lights in a capture: those are checked by hand. Windows and Linux are built in
CI and need a real machine for the last look.

## Linked computer

A person links this computer to a workspace from the Desktop tab of their account (`remoteComputer`
capability). The coworkers of that workspace then run commands, jobs and file operations on it: the
coworker stays on the workspace's box, the computer only does what it is asked.

- The hub gives the app a token for the link (`rrn_computer_…`), kept in `remote-computers.json`
  of the data folder, encrypted with the system's keychain. A Linux desktop with no keychain keeps it
  in that file (mode 600) and the app says so. One computer can be linked to several workspaces, one
  token each.
- The main process forks the worker (`out/main/worker.js`, `src/worker/`) and restarts it when it
  dies. Before each connection the worker trades the token at `/api/remote-computers/connect` for the
  socket of the workspace's box and a one-minute ticket, then speaks the protocol of
  `packages/contracts/src/remote-computer.ts`. It pings every 25 s, hangs up after two missed pings
  and comes back with a growing, jittered delay; only the hub saying the link is gone (401, or the
  engine closing with `4005`) stops it.
- Commands run in the person's own shell (PowerShell on Windows, output in UTF-8), with the
  environment of their login shell, read once at start so an app opened from the Dock finds what
  Homebrew installed. A command that runs past its limit or is cancelled is killed with every process
  it started.
- What the person sets here is enforced by the worker whatever the engine asks: a pause refuses
  everything and stops what runs, a capability switched off is never offered nor run. Every request
  is logged with who asked, in `computer/activity.jsonl`.
- A job outlives its socket, not the worker: quitting the app stops every job, and the next worker
  marks a job it finds still running as lost. It stops what is left of it only when the process
  holding the job's pid started when the job did (`processStartedAt` in `src/worker/process-tree.ts`):
  after a reboot the system may have handed that pid to another program.
- Linked, the app stays alive with its windows closed on every system; the tray says how the
  computer is doing and pauses it. Unlinking from the app tells the hub first, then forgets the token
  whatever the hub says.
- `test/remote-link.test.ts` plays the worker against a fake hub and engine on real sockets;
  `test/remote-bench.test.ts` against the real engine, through a kill and a restart of it.
