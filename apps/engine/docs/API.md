# rerun-engine: API

Base URL: `http://localhost:3000` (configurable via `RERUN_PORT` / `RERUN_HOST`).

One engine serves one workspace: every coworker of that workspace, its connections, its Vault, its
shared files and database, its company brain. The Rerun app (the "hub" in the code) is its usual
caller.

## Authentication

If `RERUN_API_KEY` is set, every route except `GET /health` requires:

```
Authorization: Bearer <RERUN_API_KEY>
```

A wrong or missing key answers `401 { "error": "Unauthorized" }`. If `RERUN_API_KEY` is unset, the
API is open (dev mode), and the engine refuses to start on any `RERUN_HOST` but `127.0.0.1`,
`localhost` or `::1`. A server paired from the app's Servers page makes up its own key at first
start. The desktop WebSocket is the one exception: it takes a signed ticket (see
[Desktop](#desktop)).

## Conventions

- Request and response bodies are JSON (`Content-Type: application/json`), except the streams
  (`POST /agents/:id/chat`, `GET /agents/:id/runs/:rid/stream`), the archives (`.tar.gz`), the raw
  file routes, the table exports and `POST /agents/import`.
- Errors return `{ "error": "<message>" }` with an appropriate status: `400` invalid body (a schema
  failure lists each field as `path: message`) or path outside its root, `401` unauthorized, `403`
  forbidden, `404` not found, `409` conflict, `500` internal. A few carry a `code` as well.
- IDs are 21-character strings of `[0-9a-z]`. Timestamps are ISO 8601.

### The Chief of Staff

`foreman` is the agent id of the Chief of Staff, the built-in agent whose configuration the engine
rewrites from code at every boot. It is not in `GET /agents`. Under `/agents/foreman` it answers
every route a coworker answers, plus `GET /checkins` (its check-ins and their settings) and
`POST /checkins/run` (a check-in now, see [Check-ins](#check-ins)), except what its kind does not do
(`AGENT_KIND_POLICY.foreman` in `@rerun/contracts`):

- `DELETE` itself, `POST /duplicate`, `GET /archive` and `/archive/plan`, `POST /automations/activate`;
- a `PATCH` that carries a field the engine owns (`name`, `kind`, `ephemeral`, `enabled`,
  `displayName`, `description`, `selfImprovement`, `setup`), a `soul` or an `install`, or that
  switches off one of the tools its kind locks (`hub`, `cards`, `askUser`, `requestApproval`,
  `requestSecret`, `suggestService`, `team`, `callAgent`, `notify`, `quickReplies`).

Those answer `403 { "error": "The foreman is managed by the engine and cannot be changed" }`. A box
that answers this way announces `foreman.agent` in `GET /health`.

---

## Health

### `GET /health`

No auth. Liveness, what is running, what this build can do, and the data-dir migration ladder: the
version the folder is at against the one this build takes it to.

```json
{
  "status": "ok",
  "activeAgents": 2,
  "activeRuns": 1,
  "claimedSessions": 1,
  "desktopViewers": 0,
  "capabilities": ["files.stream", "foreman.files", "foreman.coworker", "schedules.rename", "schedules.script", "update.artifact", "connections.opencode", "connections.custom", "connections.grok", "vault", "vault.rename", "vault.instance", "foreman.vault", "foreman.agent", "messages.edit", "mcp.file-secrets", "memories.update", "brain.search", "chat.side-question", "members.instructions", "sessions.archive", "agents.deep-effort", "desktop"],
  "commit": "e70322d",
  "startedAt": "2026-11-16T09:12:03.512Z",
  "layout": "release",
  "lastUpdate": { "status": "success", "commit": "e70322d", "at": "2026-11-16T09:11:40.020Z" },
  "dataVersion": 6,
  "dataVersionTarget": 6,
  "resources": {
    "sampledAt": "2026-11-16T09:12:30.000Z",
    "isolated": true,
    "memory": { "state": "ok", "usedMb": 2310, "limitMb": 6912, "availableMb": 4980, "pressure": 0.4, "oomKills": 0 },
    "cpu": { "state": "tight", "pressure": 67.4 },
    "disk": { "state": "ok", "freeMb": 12100, "totalMb": 19217 }
  },
  "secrets": { "state": "ready", "sealedFiles": 14, "callerMatches": true, "reason": null }
}
```

- `secrets` says whether the credentials of the box are sealed on disk and whether the engine holds
  their key (never the key itself). `state` is `plain` (no key, nothing sealed), `ready` (the key is
  in memory) or `locked` (something is sealed and no key opens it). `sealedFiles` counts the sealed
  credential files, `callerMatches` is what the app last said of the address the engine called from
  (`null` until it answered), and `reason` says why the engine holds no key: `no-hub`, `no-key`,
  `unlinked`, `refused`, `unreachable` or `unknown-key` (the app hands a key that opens none of the
  sealed files). `/health` stays `200` while `locked`: every route that needs a credential answers
  `503` with `{ "error": "...", "code": "secrets_locked" }` until the app hands the key.

- `resources` is the last sample of the machine, taken every 5 s (absent until the first one, or on a
  machine whose `/proc` the engine cannot read). Each of `memory`, `cpu` and `disk` is `ok`, `tight`
  or `full`. Memory counts what the coworkers' processes hold against `limitMb`: the memory ceiling
  of their cgroup when `isolated` (the machine's RAM minus 1.25 GiB), the whole machine otherwise.
  The page cache of the files they read and wrote is left out of `usedMb`, the kernel gives it back;
  `tight` from 85%, `full` from 95%, back 5 points under. CPU reads the processor pressure (`some
  avg10` of `/proc/pressure/cpu`): `tight` from 60, `full` from 90, back 15 under. Disk reads the free
  space of the data-dir: `tight` under 2 GiB, `full` under 500 MiB; `cleanedMb`, once present, is what
  the engine freed of the regenerable caches since it started. `oomKills` counts the commands the
  kernel killed for memory in the coworkers' cgroup. Who holds the memory is not said here, where no
  key is asked: see [`GET /resources`](#get-resources).
- A route whose write fails for want of space, on a disk that is `tight` or `full`, answers `507` with `{ "error": "...", "code": "disk_full" }`.
- `activeAgents` are the agents loaded in memory, `activeRuns` the runs in flight, `claimedSessions`
  the conversations holding a run (the two should move together, apart from the script of a routine,
  which is a run in flight with no conversation), `desktopViewers` the open screen connections.
- `capabilities`: `files.stream` (`PUT .../files/raw`), `foreman.files` (the Chief of Staff's file
  routes), `foreman.coworker` (its memories, skills, routines and connectors, and the routes for them), `foreman.checkins` (its check-ins and their settings, see [Check-ins](#check-ins)), `schedules.rename` (a schedule `PATCH` takes `name`), `schedules.script` (a schedule can be a script, `kind: "script"`, see [Script tasks](#script-tasks)), `update.artifact` (`POST /update`
  takes a prebuilt artifact), `connections.opencode`, `connections.custom`, `connections.grok`, `vault`, `vault.rename` (a
  Vault item takes `customLabel`), `vault.instance` (`POST /vault/:id/instance`), `foreman.vault`, `foreman.agent` (the Chief of
  Staff answers every coworker route but what its kind does not do, see above), `messages.edit`
  (`replaceFrom` on a chat message and `DELETE .../sessions/:sid/messages/:mid`), `mcp.file-secrets`
  (an MCP server may read a variable as `${file:VAR}`, the path of a file holding it), `memories.update`
  (`PATCH /agents/:id/memories/:memoryId`), `brain.search` (`GET /brain/search`), `chat.side-question`
  (`POST /agents/:id/side-question`), `sessions.archive` (`PATCH` and `DELETE /agents/:id/sessions/:sid`), `members.instructions` (`GET`/`PUT /members/:id/instructions`
  and the Chief of Staff's `save_instructions`, see [Member instructions](#member-instructions)),
  `agents.deep-effort` (an agent's `effort` and a chat turn's take `xhigh`, `max` and `ultra`), and `desktop`
  only when the desktop packages are installed.
- `commit` is the short commit of the build, `null` when unknown. `layout` is `release`,
  `monorepo` or `image`. `lastUpdate` is what the last `rerun update` did (`status` `running`,
  `restarting`, `success` or `error`, with `error` then), `null` before the first one.

### `GET /resources`

The same sample as `resources` of `/health`, behind the API key, with `top`: up to 5 coworkers whose
processes hold the most memory, heaviest first, from the `RERUN_AGENT_ID` the engine puts in their
environment. `resources` is `null` until the first sample, or on a machine whose `/proc` the engine
cannot read.

```json
{
  "resources": {
    "sampledAt": "2026-11-16T09:12:30.000Z",
    "isolated": true,
    "memory": { "state": "ok", "usedMb": 2310, "limitMb": 6912, "availableMb": 4980, "pressure": 0.4, "oomKills": 0 },
    "cpu": { "state": "tight", "pressure": 67.4 },
    "disk": { "state": "ok", "freeMb": 12100, "totalMb": 19217 },
    "top": [{ "agentId": "ada", "memoryMb": 1220, "processes": 9, "browserProcesses": 7 }]
  }
}
```

### `GET /doctor`

Read-only checks of the data-dir, the same as `rerun doctor`: `data-version` (ladder version),
`index` (`rerun.db` and its agent rows), `agents-on-disk` (index against agent folders, every
`config.json` readable), `system-db` (every `system.db` at its ladder's version), `connections`
(readable, the Rerun connection present), `vault` (informative: items attached to coworkers that are
gone, apps not adopted yet), `shared-db`. Nothing is migrated. `agentIds` is the engine's agent
index.

```json
{
  "ok": false,
  "dataVersion": 6,
  "dataVersionTarget": 6,
  "agentIds": ["a1"],
  "checks": [
    { "name": "data-version", "ok": true, "detail": "v6" },
    { "name": "agents-on-disk", "ok": false, "detail": "folder without an index row: a2" }
  ]
}
```

---

## Update

### `POST /update`

Starts a self-update in a detached `rerun update`: a git pull and rebuild, or the prebuilt release
named in the body, then the migration and a restart of the systemd service. Its output goes to
`update.log` in the data-dir; `GET /health` reports the outcome in `lastUpdate`.

```json
{ "force": false, "artifact": { "url": "https://.../rerun-engine.tar.gz", "sha256": "<64 hex>", "commit": "e70322d", "bytes": 52428800 } }
```

Both fields are optional. `artifact.url` must be `https`, `sha256` 64 hex characters, `commit` a git
hash; otherwise `400`. Answers:

- `202 { "started": true, "commit": "<current>", "lastUpdate": { ... } }`
- `200 { "started": false, "reason": "busy", "activeRuns": 1 }` while a run (the script of a routine
  included), a screen viewer or a browser takeover is live, unless `force` is true
- `200 { "started": false, "reason": "already-updating" }`

---

## Desktop

A screen per agent, for a person to watch and drive. Present when `/health` lists the `desktop`
capability, which means `openbox`, `x11vnc` and `xdotool` are installed. Every agent has its own
Xvfb display, so what one agent has open never shows on another's screen. Nothing runs until a
session is asked for, and an agent's window manager and VNC server stop five minutes after its last
viewer left, unless a takeover is still open. The screens are separate, the files are not: every
app runs as the engine's user.

The display is an Xvfb at 1920x1080 on the first free number (`-displayfd`), shared by the agent's
Chromium and its desktop, and stopped a minute after nothing holds it. Display `:N` is served by
x11vnc on `127.0.0.1:5900+N`. An engine started with `DISPLAY` set starts no Xvfb: every agent then
shares that display. `shell_exec` does not get the agent's display, so a program with a window
started from it shows on no screen; the terminal of the desktop does.

Every agent's processes run as that one user in one process namespace, so a command that stops
programs by name (`pkill -f`, `killall`) stops them for every agent of the engine.

Where `tint2` and `hsetroot` are installed too, the screen is a small computer: a wallpaper, a top
bar with the agent's name and the time, and a dock that opens the browser, the files and the
terminal. A screen reports it as `dock: true`; without it the caller draws its own launcher. Under
an organization's brand, the wallpaper carries its icon and its name, and its color lights the
wallpaper and the tiles of the dock.

Every route under `/agents/:id/desktop` answers `404` for an unknown agent.

### `GET /desktop`

```json
{ "available": true, "screens": [{ "agentId": "researcher", "viewers": 1, "takeover": false, "dock": true, "agentDriving": false }] }
```

`screens` lists the desktops that are running. `agentDriving` is true while a run of the agent has its
hands on the screen through the `computer` tools.

### `POST /agents/:id/desktop/session`

Starts the agent's desktop if it is not running. Returns the same status. An optional
`{ "timeZone": "Europe/Paris" }` sets the clock of a screen that is starting: the engine keeps UTC.

### `POST /agents/:id/desktop/apps`

Opens an app on the agent's screen, or brings its window forward when it is already open. Returns
the status.

```json
{ "app": "files" }
```

`app` is `browser`, `files` or `terminal`. The last two open on the agent's workspace. `browser`
is a takeover with no page, which also closes once nobody has watched the screen for a minute. The
dock of the screen calls this route itself.

### `POST /agents/:id/desktop/takeover`

Opens the agent's own browser profile in a window on its screen, optionally on a page, and keeps it open so a
person can sign in or pass a check. The profile stays locked meanwhile: a `browser_navigate` of the
same agent waits. It closes on `DELETE`, when the window is closed, or after fifteen minutes.
Returns the status.

```json
{ "url": "https://www.linkedin.com/login" }
```

### `DELETE /agents/:id/desktop/takeover`

Closes that browser and returns the page it was on. With `?keepOpen=1` the window stays and the
browser goes back to the run that asked for it (`request_takeover`), which carries on in it; `open`
is then true.

```json
{ "url": "https://www.linkedin.com/feed/", "open": false }
```

### `GET /desktop/ws?ticket=…` (WebSocket)

The VNC stream of one agent's screen, as a WebSocket a noVNC client speaks to directly. It is the only route
meant to be reached from a browser, so it does not take the bearer key: the ticket is
`base64url(JSON { "exp": <ms epoch>, "agent": "<agent id>", "mode": "watch" | "drive" }) + "." + base64url(HMAC-SHA256(payload, RERUN_API_KEY))`,
minted by the hub for one minute. The agent in the ticket is the screen that opens, so a ticket for
one agent never shows another. A `drive` connection keeps the agent's own `computer` tools off the
screen until it closes or sends no mouse or key event for two minutes; a `watch` connection does
not. A ticket without a mode drives. A bad ticket answers `401`, any other upgrade path `404`.

## Linked computers

A person links a computer to the workspace from the desktop app; the coworkers then run commands,
jobs and file operations on it. The computer is never an engine: it opens one WebSocket to this one
and answers what it is asked. These routes answer `404` on an engine started with
`RERUN_REMOTE_COMPUTERS=off`.

### `GET /remote/computers`

Every computer the hub registered, online or not, read from the live socket:

```json
{ "computers": [{ "id": "c1", "handle": "studio-pc", "name": "Studio PC", "online": true, "paused": false,
  "connectedAt": "…", "lastSeenAt": "…", "appVersion": "0.2.0", "protocol": 1,
  "capabilities": ["shell", "files", "jobs"], "facts": { "os": "mac", "shell": "zsh", "workDir": "/Users/claire/Rerun", "…": "…" },
  "settings": { "mode": "remember", "unattended": true, "allowedPrograms": ["ffmpeg"], "allowedFolders": [], "screenAlways": false },
  "runningJobs": 0 }] }
```

### `PUT /remote/computers/:id`

Registers a computer the hub linked, or renames it: `{ "handle": "studio-pc", "name": "Studio PC", "settings"?: {…} }`.
Only the settings sent change. Answers the computer as listed above.

### `POST /remote/computers/:id/rules`

An "always allow" answered on a card: `{ "kind": "program", "program": "ffmpeg" }`,
`{ "kind": "folder", "folder": "/Volumes/Rushes" }` or `{ "kind": "screen" }`. `404` for a computer it does not know.

### `DELETE /remote/computers/:id`

Unlinks the computer: its socket closes with code `4005`, which tells the app not to reconnect.

### `GET /remote/ws?ticket=…` (WebSocket)

The socket of one computer. The ticket is signed like the screen's, with
`{ "aud": "remote", "exp": <ms epoch>, "jti": "<single use>", "computer": { "id", "handle", "name" } }`:
the computer is who the hub says, and a ticket opens one handshake only. The protocol is in
`packages/contracts/src/remote-computer.ts`: the computer sends `hello` (protocol range, app version,
capabilities, facts), the engine answers `welcome` with the highest version both speak, then sends
`req` frames the computer answers with `res`, while the computer sends `event` frames (`job.finished`,
acknowledged with `ack`, and `status` when the person pauses it). Both ends ping every 25 s; two
missed pings close the socket. Close codes: `4001` no hello, `4002` bad hello, `4003` no common
protocol, `4004` replaced by a newer connection of the same computer, `4005` unlinked, `4006` unresponsive.

### The coworker's tools

A coworker gets the `remoteComputers` family (on by default, a switch per coworker) once a computer
is linked: `remote_computers` lists them with what they said about themselves, `remote_exec` runs one
command on one of them (`{ computer: "#studio-pc", command, cwd?, timeoutSeconds? }`, up to 600 s), and
`request_computer_access` is the card that asks the person's yes. A command runs without a card when the
computer's settings let it through (`full`, or `remember` and every program it starts is always
allowed and it hides nothing it runs: no substitution, no shell or relay like `bash -c`, `xargs`,
`env`, no variable set in front of the program, no program named by its path, read by
`analyzeCommand` of `@rerun/contracts` in the computer's own shell), and otherwise
only once a yes in the conversation covers it, exactly as written and in the folder the card named
(`cwd` of `request_computer_access`, the working folder without one): the yes of the latest card, for the run it starts and
the cards that run raises, until the person's next free message. Privilege raising (`sudo`, `runas`,
UAC) and the commands that wipe a disk or stop the machine never run, approved or not. The reply the
card sends is `Computer access: **APPROVED** — #studio-pc` (or `DECLINED`), read by
`parseComputerAccessDecision` of `@rerun/contracts`. The card's own result carries
`card: { computerId, always }`, the program "Always allow" would keep. A computer whose `unattended`
setting is off refuses runs nobody is in the chat for (schedules, triggers, calls between
coworkers, a run woken by the end of a job). `remote_exec` with `background: true` starts a job (`job.start`, four at most per computer) that
outlives the run; `remote_job` lists, reads, and stops them. The engine keeps them in the coworker's
`system.db` (`remote_jobs`, step 5) and hands the computer an opaque context naming the conversation,
signed with the box key for that computer (unsigned on a box without a key): an end whose context
does not check out is acknowledged and wakes no one.
The computer tells the end (`job.finished`) until it is acknowledged; the engine records it, wakes
the conversation once (`woke_at`) with a headless run whose trigger is `{ source: 'job' }`, after any
run in flight and any card waiting for the person, and only then acknowledges it: an engine that
restarts while it waits hears the end again at the computer's next connection. The job of a script
routine names its run as well (`remote_jobs.run_id`, step 9): its end settles that run and wakes no
one (see [Script tasks](#script-tasks)). `GET /remote/computers/:id/jobs`,
`GET /remote/computers/:id/jobs/:jobId` (the last 4 KB of output) and `POST …/:jobId/stop` read and
stop them from the hub; they answer `409` while the computer is offline. File tools: `remote_file_list`, `remote_file_read` (text up to 100 KB, a binary
file is described), `remote_file_write` (text), and `remote_transfer` (one file of up to 100 MB between the
computer and the coworker's workspace, in 1 MB pieces checked with a sha256, refused when the box's disk
would be left with less than 200 MB). A path inside the computer's working folder or an allowed folder
goes through; elsewhere it needs a yes (`request_computer_access` with `paths`), and where secrets live it
always does, by a yes to a path that is itself one of those: a yes to the home folder does not open the keys in it. The engine sends the computer the folders it may reach (`roots`) and whether the person said
yes to a secret (`sensitiveOk`); the computer checks them on the real path, links followed. The prompt
lists the linked computers in a `linked_computers` section.

---

## Tools

### `GET /tools`

The static catalog of every tool family and the tools it contains (name + description). This is the source of truth for which `config.tools` flags exist. For an agent's enabled state, use `GET /agents/:id/tools`.

```json
{ "families": [ { "family": "filesystem", "description": "...", "tools": [ { "name": "fs_edit", "description": "..." } ] } ] }
```

`computer` is left out on an engine without a screen, `paidData` where the app offers no paid data.

---

## Connections

An AI provider credential held by the engine, not by an agent. Plugging a subscription or an API key
once makes it available to every agent, and each agent points at one through `config.connectionId`.
Several connections can share a provider, which is the point: one Claude subscription per person.

`provider` is one of `rerun`, `anthropic`, `claude`, `codex`, `openai`, `google`, `openrouter`,
`opencode`, `custom`, `grok` (`providerSchema` in `packages/contracts/src/agent.ts`). `claude` and
`codex` are the Claude and ChatGPT subscriptions, run through the Claude Code and Codex CLIs; `grok`
is the Grok subscription, run in the engine's own loop (see Grok connections below).

Credentials live in `connections/<id>/.env` (chmod 600) and are **never returned** by any
endpoint. A Codex connection also owns `connections/<id>/.codex/`, so the agents sharing a
ChatGPT plan share one refresh lineage instead of racing to rotate their own copies.

The engine always carries a connection with id `rerun`: the keyless Rerun models, proxied by the
app. It cannot be renamed or deleted, only re-curated.

### `GET /connections`

```json
{
  "connections": [ { "id": "abc...", "name": "Claude Clement", "provider": "claude", "models": ["opus", "sonnet"], "extraModels": [], "connected": true, "createdAt": "2026-08-22T..." } ],
  "default": { "connectionId": "abc...", "model": "opus" },
  "backups": { "backups": [ { "connectionId": "def...", "model": "gpt-6-sol" } ], "rerunCreditLastResort": false }
}
```

`connected` says whether the credential is present, without disclosing it. `default` is the engine
default model (see below), `null` when nobody set one. `backups` is the backup list (see
`PUT /connections/backups`), empty with the credit off when nobody set one.

`planLimits` is the last reading of a subscription's usage windows (`session` for the five-hour
one, `weekly`, `monthly`, `model` for a per-model bucket), with `capturedAt`, or `null` before any.
Readings are kept in memory and taken:

- `claude`: in the CLI's Stop hook when a run ends well, from `https://api.anthropic.com/api/oauth/usage`
  after a run that ended without one, and from the same endpoint on this list, on `ai_status` and at
  boot when the last reading or attempt is more than 5 minutes old, so usage spent outside Rerun
  (Claude Desktop, Claude Code) shows without a run. Only a connection made through the sign-in
  is read: a token pasted from `claude setup-token` lacks the scope and has no reading.
- `codex`: from a short app-server session at the end of every run, and on this list, on
  `ai_status` and at boot when the last attempt is more than 5 minutes old.
- `opencode`: see OpenCode connections below.
- `grok`: see Grok connections below.

The list answers with the reading it holds, after waiting at most 5 seconds for one already under way.
With `?fresh=1` it starts the reads that are due first, then waits for them (5 seconds at most), so
the answer carries them: the AI providers panel asks for it when it opens, a model picker never does.

### `PUT /connections/default`

The connection and model every agent that named none of its own runs on. One record for the whole
engine, stored in `connections/default.json`.

```json
{ "connectionId": "abc...", "model": "opus" }
```

`404` when the connection is unknown, `400` when it does not offer that model. `DELETE
/connections/default` clears it (`{ "default": null }`), and resolution falls back to the keyless
`rerun` connection until a connection adopts the default again (see `POST /connections`).

### `PUT /connections/backups`

Where a run goes when the subscription it runs on hits its usage limit (`provider_usage_limit`), in
order. One record for the whole engine, stored in `connections/backups.json`; the whole list is
written at once, so a reorder is a `PUT` of the new order.

```json
{ "backups": [ { "connectionId": "def...", "model": "gpt-6-sol" } ], "rerunCreditLastResort": false }
```

Up to 5 backups. `400` for the `rerun` connection (the credit is the `rerunCreditLastResort` switch,
tried only once every listed backup is out), a duplicate pair or a model the connection does not
offer; `404` for an unknown connection. Deleting a connection drops its backups.

When a run fails on a usage limit and a backup is free (not the subscription that ran out, not
itself at its limit, usable), the same run carries on there: same run id, same stream, the user
message stored once. The stream gets a `data-provider-switch` part before the backup's answer, and
the marker is stored in the `toolCallsJson` of the first message the backup writes. While a
subscription's limit lasts, new runs on it start on the first free backup, and a scheduled run fires
there instead of being skipped. Once the limit resets, the next run is back on the subscription and
says so with a `back` marker.

### `POST /connections`

```json
{
  "name": "Claude Clement",
  "provider": "claude",
  "models": ["opus", "sonnet"],
  "keys": { "CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat-...", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN": "..." }
}
```

`models` is the curated list this connection offers: it is what a model picker shows, and what an
automation is checked against before it runs. Response `201`, same shape as the list entries.

The first connected connection on an engine adopts the engine default, on its first curated model:
with no default written, every agent that named no model of its own stays on `rerun`, so plugging in
a credential would otherwise change nothing until someone set the default by hand. It only fires
while no other connection outside `rerun` holds a credential, and `PATCH /connections/:id/keys`
does the same when the credential arrives after the connection.

### `PATCH /connections/:id`

Any subset of `name`, `models`, `baseUrl`, `extraModels`, replaced wholesale. The provider is fixed
at creation: changing it would leave a credential no provider reads, which reads as "connected"
while every run fails.

`baseUrl` points an `openrouter` connection at an OpenRouter-compatible router of your own (same
wire format, different host); empty falls back to `https://openrouter.ai/api/v1`. `extraModels`
lists model ids beyond the UI's curated catalog, served through that same connection.

On a `custom` connection, a new `baseUrl` is probed first (`POST /connections/probe`), with the key
the connection holds and, for a server that does not list its models, its first model. The address
that answered is the one saved. When none does, nothing is written and the answer is `422` with what
the probe found:

```json
{ "error": "custom endpoint did not answer", "probe": { "baseUrl": "https://ollama.example.com/api", "models": [], "problem": "model_refused", "detail": "404 404 page not found" }, "model": "qwen3:4b", "keyGiven": false }
```

```json
{ "name": "Team plan", "models": ["sonnet"], "baseUrl": "https://router.example.com/v1", "extraModels": ["acme/router-large"] }
```

### OpenCode connections

`provider: "opencode"` takes one key, `OPENCODE_API_KEY` (`oc_sk_…`), valid on both OpenCode
catalogs: **Go**, a subscription, and **Console**, paid per token from the account's credits. Model
ids carry their plan: `go/deepseek-v4-pro`, `console/claude-sonnet-5-5`. The same model sold on
both sides is two ids, and only the id without its plan is sent to OpenCode.

There is no CLI: the engine runs OpenCode in its own loop, on the SDK of the format each model is
served on (Anthropic messages, OpenAI responses, OpenAI chat, Google). Every request carries
`x-opencode-session` (the conversation id, refused without it) and follows no redirect.

- The catalog is read live from `https://opencode.ai/inference/{go/,}v1/models` (public, no key):
  at boot, on `GET /connections` when older than 30 minutes, before a new connection adopts the
  default, and after a `400 Model is unavailable`. The snapshot built into `@rerun/contracts` stands
  in until it answers. `providerModels` on the summary lists what the catalog reaches today.
- `planLimits` reads `https://opencode.ai/zen/go/v1/usage`: the five-hour `session`, `weekly` and
  `monthly` windows of the Go plan, for the whole account.
- A step records its real cost: `0` on Go, OpenCode's list price on Console.
- A refusal is rewritten into a sentence the chat knows: `402` → "OpenCode Console credits used
  up", `429` on Go once the usage read taken on the spot says a window is spent → "OpenCode Go limit
  reached", `401` → "OpenCode key refused".
- On a model without vision, the `vision_analyze` tool asks another model of the connection that
  sees, and the computer tools are not offered.

### Grok connections

`provider: "grok"` is a Grok subscription signed in through xAI's device code by the app, which
hands the tokens over once (`GROK_OAUTH_TOKEN`, `GROK_OAUTH_REFRESH_TOKEN`, `GROK_OAUTH_ID_TOKEN`,
`GROK_OAUTH_ACCOUNT_ID`, `GROK_OAUTH_EXPIRES_AT` in ms). From then on the engine alone refreshes
them against `https://auth.x.ai/oauth2/token`: two minutes before the access token lapses, under the
connection's lock, from the lineage on disk, one refresh at a time per connection (xAI rotates the
refresh token on every use). A refused grant marks the connection `credentialRejected`; a network
failure, a 429 or a 5xx keeps the token in hand while it lasts. `DELETE /connections/:id` reads the
tokens under the same lock as a refresh, removes the connection, then revokes both at
`https://auth.x.ai/oauth2/revoke`, best effort and without holding its answer for it.

There is no CLI: the engine runs Grok in its own loop, on the OpenAI SDK's Responses model, against
Grok Build's proxy `https://cli-chat-proxy.grok.com/v1`, with `store: false` and the encrypted
reasoning carried back. Every request carries the token of the moment and Grok Build's headers
(`x-grok-client-version`, `x-grok-conv-id` = the conversation id), goes nowhere but the proxy and
follows no redirect. A `401` forces one refresh and one more try; a `426` takes up the client version
the proxy asks for.

- `cliModels` lists what `GET /v1/models` of the proxy serves the account: on create (before the
  default is adopted), at boot and on `GET /connections` once a day. A model outside it is locked; a
  run refused on a model locks it for 6 hours.
- `planLimits` reads `GET /v1/billing?format=credits`: one `weekly` window, `0` while nothing of the
  week is spent, no reading when the answer has another shape.
- The context window is the 256k the subscription serves.
- A refusal is rewritten into a sentence the chat knows, never with xAI's body (it names the
  account's team): the week spent → "Grok weekly limit reached · resets …", an account xAI says has
  no Grok Build (`hasGrokCodeAccess: false` of `GET /v1/user`) → "No Grok subscription on this xAI account" (both
  send the run to the backups, neither locks a model), a refusal of the allowance neither explains →
  "Grok usage limit reached", a model not served → "Grok plan does not include" and its id, a `401`
  after the refresh → "Grok sign-in refused (401)".
- Grok 4.5 does not see images: `vision_analyze` asks the first model of the connection that does,
  and the computer tools are not offered on it.

### Custom connections

`provider: "custom"` is any server that speaks the OpenAI chat format: Ollama, LM Studio, vLLM,
LiteLLM, Groq, Together, Mistral, DeepSeek, a router of your own. `baseUrl` is required (the `/v1`
root, `/chat/completions` is appended) and the key is optional, stored as `CUSTOM_API_KEY` and sent
as `Authorization: Bearer`. The connection counts as connected as soon as it has an address.

- Requests carry nothing of OpenRouter's dialect (`reasoning`, `usage`, `provider`, `cache_control`,
  `prompt_cache_key`). A `reasoning_content` the server streams back shows as the model's thought.
- `GET {baseUrl}/models` is read at boot, on `GET /connections` when older than 30 minutes, on
  create and when `baseUrl` changes. `discoveredModels` on the summary lists what it answered, with
  the window when the server states one (`context_length`, `max_model_len`). A failed read keeps the
  previous one.
- Compaction, before a turn and in the middle of a long run, budgets against the listed window, then
  the connection's `contextWindow`, then 128k.
- `vision` (default `false`) says whether the models see images: without it no screenshot is sent
  and the computer tools are not offered.
- A run that cannot reach the server fails with "Could not reach the custom endpoint at
  host:port (ECONNREFUSED)".
- A run the server answers with a 402 fails with "Custom endpoint refused the request: " followed by
  the server's own sentence (cut at 500 characters), or by "Payment Required" when it sent none.

```json
{ "name": "Ollama", "provider": "custom", "baseUrl": "http://localhost:11434/v1", "models": ["qwen3:4b"], "contextWindow": 32768, "vision": false, "keys": {} }
```

### `POST /connections/probe`

Asks an endpoint before a connection exists, from the engine rather than the app: on a self-hosted
install the server sits on the owner's machine or network, which only the engine reaches.

```json
{ "baseUrl": "http://localhost:11434/v1", "apiKey": "optional", "model": "optional" }
```

Without `model` it reads `GET /models`; with one it also asks that model for one token, for a
server that does not list its models. Redirects are never followed. When the address as typed does
not answer for real, its near forms on the same host are tried: `host.docker.internal` for a
loopback address, `https` for a public `http` address (a tunnel that redirects to `https`), and
`/v1` added when the path lacks it. `baseUrl` in the answer is the address that answered; when none
did, the answer is what the address as typed said.

```json
{ "baseUrl": "http://host.docker.internal:11434/v1", "models": [{ "id": "qwen3:4b", "contextWindow": null }], "problem": null, "detail": null }
```

`problem` is `unreachable`, `unauthorized`, `not_listed` or `model_refused`, with the server's
answer in `detail`. Advertised by the `connections.custom` capability on `GET /health`.

### `PATCH /connections/:id/keys`

```json
{ "set": { "ANTHROPIC_API_KEY": "sk-ant-..." }, "remove": ["OPENAI_API_KEY"] }
```

Returns the resulting key names. `400` on the keyless `rerun` connection.

### `GET /connections/:id/usage`

What a delete would move back onto the engine default model.

```json
{ "agents": [ { "id": "abc...", "name": "Scout" } ], "automations": [ { "agentId": "abc...", "kind": "schedule", "slug": "weekly-digest" } ], "isBoxDefault": false }
```

An agent only counts as pointing at a connection when it also pinned a model: a `connectionId`
sitting next to `"model": null` is a leftover, and that agent already follows the engine default.
`isBoxDefault` says whether this connection holds the engine default.

### `DELETE /connections/:id`

Never refuses over usage. Every agent, schedule and trigger pointing at the connection is released
first (`connectionId`, `provider` and `model` back to `null`, which means "run whatever the engine
runs") and the engine default is cleared if this connection held it. `400` for `rerun`.

```json
{ "deleted": "abc...", "released": { "agents": [ { "id": "abc...", "name": "Scout" } ], "automations": [], "isBoxDefault": true } }
```

---

## Agents

Every route under `/agents/:id` answers `404 { "error": "agent not found" }` for an unknown agent.

### `GET /agents`

List the agent index (the Chief of Staff is not in it).

```json
{ "agents": [ { "id": "abc...", "name": "Scout", "status": "idle", "createdAt": "2026-06-02T..." } ] }
```

### `POST /agents`

Create an agent. Scaffolds `agents/<id>/` (SOUL.md, config.json, .env, workspace/, skills/, memory/), plus INSTALL.md when an `install` prompt is sent. The new agent gets the Vault items shared with everyone at once.

Request:

```json
{
  "config": {
    "name": "Scout",
    "description": "A research agent",
    "connectionId": "abc...",
    "provider": "anthropic",
    "model": "claude-sonnet-4-6",
    "tools": { "filesystem": true, "shell": true, "web": true, "schedule": true },
    "mcpServers": [],
    "selfImprovement": { "enabled": true, "allowToolInstall": true, "allowSoulEdit": true, "autoMemory": true },
    "setup": { "required": true, "completedAt": null }
  },
  "soul": "You are Scout, a curious researcher.",
  "install": "Ask the user for their SERP API key with request_secret, then run one test search.",
  "keys": { "SERP_API_KEY": "..." }
}
```

Only `config.name` is required; everything else has defaults, and `kind` cannot be set. `keys` are written to the agent's `.env` (chmod 600) and **never returned**; they are the agent's own secrets (MCP servers, connectors, shell variables), not provider credentials: those live on a connection. Vector memory recall is handled centrally by the app's `/api/embed` endpoint (see GUIDE.md), so no per-agent embedding key is required.

`install` is the guided setup an agent runs on its own the first time its owner opens it, and it lands in `INSTALL.md`. It is only replayed when `config.setup.required` is `true` and `config.setup.completedAt` is `null`; while that holds, the agent also gets an `install_complete` tool, which is how it closes its own setup. `required` is three-valued on purpose: `null` means nobody answered the question yet, which is not the same as "this agent needs nothing". An import resets `completedAt` to `null`, so every copy of an agent installs itself once.

Response `201`: the agent, in the shape of `GET /agents/:id`.

### `GET /agents/:id`

Return an agent's config, soul and install prompt (no keys).

```json
{ "id": "abc...", "config": { ... }, "soul": "You are Scout...", "install": "Ask the user...", "resolvedConnectionId": "abc...", "resolvedProvider": "anthropic", "resolvedModel": "claude-sonnet-4-6" }
```

The `resolved*` fields are what the engine would actually run this agent on once its pin, the engine default and the fallbacks are applied: a resolution, not a setting.

### `PATCH /agents/:id`

Partially update `config.json` and hot-reload the agent. Body = any subset of `config` fields, plus `soul` and `install`. The nested `tools`, `selfImprovement` and `setup` objects are deep-merged, so you can toggle a single flag without resetting the others. `mcpServers` is refused here (`400`): use `PATCH /agents/:id/mcp-servers`. A `timezone` Intl cannot read is refused (`400`).

```json
{ "model": "claude-opus-4-8", "tools": { "shell": false } }
```

`install` is written wholesale, and unlike `soul` it can be cleared: sending `""` deletes `INSTALL.md`, which is what answering "no setup needed" means.

```json
{ "setup": { "required": true }, "install": "Ask for the Stripe key, then test it." }
```

A new `name` is rewritten wherever the other agents mention the old one; a new `displayName` is rewritten in the soul. Returns the agent, as `GET /agents/:id`.

`model: null` is the switch between "this agent picked a model" and "it runs whatever the engine does". A null model follows the engine default and moves with it, whatever `connectionId` or `provider` is still sitting next to it. Sending `null` for the three is how a pinned agent goes back to that.

`connectionId` is the connection a pinned agent draws its credentials from. `null` means it has none of its own, and the engine resolves one at load time: the oldest connection matching `provider`, then the engine default, then the keyless `rerun` one. That fallback is what makes an imported template runnable: a connection id from another engine means nothing here, so an archive carries `provider` and drops `connectionId`.

```json
{ "connectionId": "abc...", "provider": "claude", "model": "opus" }
{ "connectionId": null, "provider": null, "model": null }
```

`effort` is how long the pinned model thinks before it answers, from the lightest level to the deepest: `low`, `medium`, `high`, `xhigh`, `max` or `ultra`, or `null` for the provider's own default. Each model takes its own slice of these (`reasoningEffortsOf` in `@rerun/contracts`): a level it does not take runs at the deepest one below it that it does, so `xhigh` runs Sonnet 4.6 at `high`, and `ultra` runs a Claude model at `max`. It belongs to the model it was set with: a `PATCH` that changes `model` or `connectionId` without naming an `effort` puts it back to `null`. A model that takes no effort (the `rerun` tiers, OpenCode, custom endpoints, Haiku 4.5) runs without one whatever the config says.

```json
{ "connectionId": "abc...", "provider": "anthropic", "model": "claude-opus-5-5", "effort": "high" }
```

### `DELETE /agents/:id`

First stops the agent's live runs and every run its `call_agent` calls started on other agents, dispatched
ones included, and waits up to 15 s for them to close; meanwhile the agent answers 404 and a call to it is
refused. Then closes its screen and takeover, unloads it, detaches it from every Vault item, removes the
index row and deletes `agents/<id>/` recursively.

```json
{ "deleted": "abc..." }
```

### `GET /agents/:id/tools`

List every tool family, its tools (name + description), and whether it is currently `enabled` for this agent. Use this to drive a toggle UI.

```json
{ "families": [ { "family": "browser", "description": "...", "enabled": true, "tools": [ { "name": "browser_navigate", "description": "..." } ] } ] }
```

### `GET /agents/:id/keys`

The names of the agent's own env variables, never their values, and the `RERUN_*` variables the engine itself has set.

```json
{ "keys": ["STRIPE_API_KEY"], "engineKeys": ["RERUN_API_KEY", "RERUN_DATA_DIR"] }
```

### `PATCH /agents/:id/keys`

```json
{ "set": { "STRIPE_API_KEY": "sk_test_..." }, "remove": ["OLD_KEY"] }
```

Merged into the agent's `.env` and hot-reloaded; returns `{ "keys": [...] }`, the resulting key
names. Provider credentials do not belong here: use `PATCH /connections/:id/keys`.

### `PATCH /agents/:id/mcp-servers`

Adds or replaces MCP servers by name, and removes others, in one write.

```json
{ "upsert": [{ "name": "linear", "transport": "http", "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "Bearer ${LINEAR_API_KEY}" } }], "remove": ["old-server"] }
```

`400` for a name outside `MCP_SERVER_NAME_RE` and for `rerun`, the name the engine reserves for the
bridge that serves its own tools to the CLIs. Returns the agent, as `GET /agents/:id`.

### `GET /agents/:id/mcp-servers/status`

Dials each server for real, so it is slow by nature: pass `?name=<server>` (repeatable) to ask only
for the ones you need. The Vault's servers count, the bridge does not.

```json
{ "servers": [{ "name": "linear", "status": "needs_auth", "transport": "http", "toolCount": 0, "error": "401" }] }
```

`status` is `connected`, `needs_auth` or `error`.

### `PUT /agents/:id/mcp/:name/token` · `DELETE /agents/:id/mcp/:name/token`

Store the OAuth token of one of the agent's own MCP servers, in `mcp/<name>.json`, or forget it.
Both answer `{ "ok": true }`.

```json
{ "accessToken": "...", "refreshToken": "...", "expiresAt": 1763290000000, "scope": "read", "tokenEndpoint": "https://.../token", "clientId": "...", "clientSecret": "...", "resource": "https://.../mcp" }
```

Only `accessToken` is required; `obtainedAt` defaults to now. `resource` is the RFC 8707 resource
indicator the sign-in sent: the engine sends it again on every refresh, and a server that matches it
(BrowserAct) refuses a refresh without it with `invalid_target`.

### `POST /agents/:id/automations/activate`

Switch on every schedule and trigger of the agent that is currently off, and return the slugs that changed:

```json
{ "schedules": ["daily-digest"], "triggers": ["inbound"] }
```

This is what closes an installation. The engine calls it by itself when an agent is imported with no setup pending, and when the agent calls `install_complete`; the route exists for the third case, an install the user skipped. Already-running automations are left untouched, a one-shot whose `runAt` has passed stays off, and a cron is rebaselined to now so it fires at its next genuine occurrence rather than in catch-up. An agent with `config.enabled: false` is a no-op: the host paused its schedules on purpose.

### `POST /agents/:id/duplicate`

A copy on this same engine, so it takes JSON rather than an archive: nothing leaves the engine.

```json
{ "name": "scout-2", "displayName": "Scout 2" }
```

Response `201`:

```json
{ "id": "xyz...", "name": "scout-2", "displayName": "Scout 2", "description": "", "schedules": ["daily-digest"], "triggers": ["inbound"], "memoriesIndexed": 12 }
```

Every trigger of the copy gets a URL of its own, and its schedules count from now. The copy is
attached to every Vault item the source was attached to.

### `GET /agents/:id/archive/plan`

What the archive of this agent would carry, before it is built: the review a template capture
shows. `?exclude=<path>` (repeatable) leaves paths out.

```json
{
  "agentId": "abc...", "name": "scout", "displayName": "Scout", "description": "", "provider": "anthropic", "model": "claude-sonnet-4-6",
  "tools": ["filesystem", "web"],
  "files": [{ "path": "workspace/notes.md", "bytes": 120, "flagged": [], "defaultExcluded": false, "note": "" }],
  "totalBytes": 4096,
  "connectorSlugs": ["linear"],
  "skills": [{ "slug": "web-research", "name": "Web Research", "description": "" }],
  "schedules": [{ "slug": "daily-digest", "name": "Daily digest", "cron": "0 8 * * *" }],
  "triggers": [{ "slug": "inbound", "name": "Inbound", "description": "", "methods": ["POST"], "enabled": true }],
  "strippedConfigKeys": [], "envKeys": ["SERP_API_KEY"], "mcpAuth": [{ "server": "linear", "kind": "oauth" }],
  "redactions": [], "memoryCount": 3,
  "setup": { "required": true, "completedAt": null, "prompt": "Ask the user..." },
  "engineCommit": "e70322d"
}
```

`flagged` names the secret patterns a file matched, and `defaultExcluded` what a review starts with
unchecked.

### `GET /agents/:id/archive`

The agent folder as a `.tar.gz` (`Content-Disposition: attachment; filename="<id>.tar.gz"`), with
the same `?exclude=`. It carries `SOUL.md`, `INSTALL.md`, `config.json`, `.env`, `skills/`,
`schedules/`, `triggers/`, `workspace/`, `memory/` and `data/agent.db`; never the browser profile,
the MCP tokens nor `system.db`. Literal secrets in `config.json` become `${VAR}` references, `.env`
ships its names with empty values, and every trigger ships with an empty token. `400` when a file is
over 25 MB or the whole over 150 MB.

What the agent holds from the Vault is carried as its own: the items' servers in `config.json`,
their variables as empty keys in `.env`, their apps in the connector registry back to `needs_auth`
or `needs_config`. No value and no item id leaves the engine.

### `POST /agents/import`

The body is the gzipped archive itself (not multipart), streamed to disk. `?name=` (required) is the
copy's `name`, `?displayName=` its display name.

```bash
curl -X POST "$B/agents/import?name=scout-copy&displayName=Scout" --data-binary @scout.tar.gz
```

Response `201`:

```json
{ "id": "xyz...", "name": "scout-copy", "displayName": "Scout", "description": "", "soul": "...", "envKeys": ["SERP_API_KEY"], "mcpAuth": [{ "server": "linear", "kind": "oauth" }], "connectorSlugs": ["linear"], "triggers": ["inbound"], "memoriesIndexed": 3, "skippedPaths": [] }
```

`envKeys` are the variables the copy must be given again, `mcpAuth` the servers to re-authorize,
`triggers` the webhooks it now owns behind new URLs, `skippedPaths` the entries refused on the way
in (a path outside the agent folder). `400` for a body that is not an agent archive, has no
readable `config.json`, or holds more than 100,000 entries.

---

## Chat

### `POST /agents/:id/chat`

Creates a session if `sessionId` is omitted, appends the user message, runs the agent loop
(multi-step tool calling until the model stops calling tools or asks the user something), persists
the assistant and tool messages, and runs the curator when `selfImprovement.enabled`.

```json
{
  "sessionId": "optional-existing-session",
  "message": "Write hello.txt in your workspace",
  "connectionId": "abc...",
  "provider": "claude",
  "model": "opus",
  "effort": "high",
  "source": "dashboard",
  "author": { "id": "user-uuid", "name": "Ana", "timezone": "Europe/Paris" },
  "callableAgentIds": ["abc...", "def..."],
  "install": false,
  "userLanguage": "fr",
  "teamRequests": true,
  "replaceFrom": "message-id"
}
```

Only `message` is required.

- `connectionId`, `provider` and `model` override the agent's own for this turn only; omit them to
  run on what `config.json` carries. A connection that cannot serve the model is not silently
  substituted here: that repair only happens for automations.
- `effort` is the level for this turn: `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, or `null` for
  the provider's default. Omitted, the turn runs at the agent's own `effort` when it runs on the agent's
  own model, and at the provider's default otherwise. A level the model does not take runs at the
  deepest one below it that it does, and a model that takes no effort runs without one.
- `source` names where the conversation comes from: `dashboard` (default), `builder`, `schedule`,
  `agent`, `delegate`, `api`, `trigger`.
- `author` is the person who typed, kept on the message (the engine has no users of its own). Every
  message to any coworker also records them in the foreman's `members` table: their name, the IANA
  `timezone` of their device (one Intl does not know is dropped, and a message without one keeps the
  zone already on file), and when they first and last wrote. `author.via: "foreman"` says the Chief
  of Staff sent the message in that person's name, answering a card of the coworker: it is kept on the
  message (`authorVia`) and the coworker reads it in a `<relayed>` block of its turn.
- `callableAgentIds` narrows the coworkers `call_agent` offers to the ones the author reaches, the
  Chief of Staff (`foreman`) among them when it is listed; absent, every coworker can be called.
- `install: true` on a new conversation starts the agent's guided setup there, and `userLanguage`
  tells it the language the user reads the app in.
- `teamRequests: true` says the app has a team at the other end (Rerun Cloud): for this turn the agent
  gets `request_feature`, the card that drafts a feature request, an improvement or a bug report for
  that team, which the person sends, edits or skips. Absent (a self-hosted app), the tool and its
  prompt section are not there, nor for a coworker another one called.
- `foreman` is read only on `/agents/foreman/chat`: the instructions and the tools the app hands the
  Chief of Staff for this turn.
- `replaceFrom` names a message of the conversation (`sessionId` required): that message and every
  message after it are removed, with their search index rows and the compaction summaries that
  covered them, before `message` is appended and the run starts. It edits a message of the user, or
  asks a reply again from the message before it. `404 { "code": "message_not_found" }` when the
  message is not in the conversation.

Returns an **SSE stream** (AI SDK UI message stream protocol). The session id is in the
`x-session-id` response header and the run id in `x-run-id`. Event lines look like:

```
data: {"type":"start"}
data: {"type":"text-delta","id":"0","delta":"Hi"}
data: {"type":"text-end","id":"0"}
```

Errors, before the stream opens:

- `403 { "error": "This coworker is switched off and cannot run." }` when `config.enabled` is false.
- `404 { "error": "session not found for this agent" }` for a `sessionId` the agent does not have.
- `409 { "error": "...", "code": "run_in_flight", "runId", "sessionId", "startedAt", "authorId" }`
  while another run holds the session: one run per conversation at a time.
- `409 { "error": "...", "code": "install_in_flight", "sessionId" }` for an `install` while the
  setup already runs in another conversation.
- `409 { "error": "this conversation is archived", "code": "session_archived", "sessionId" }` for a
  session archived with `PATCH /agents/:id/sessions/:sid`, until it is restored.

A client that lost the stream picks it up with `GET /agents/:id/runs/:rid/stream`.

### `POST /agents/:id/side-question`

A quick question beside a conversation (the `/btw` of the chat). One call to the model, with no tool:
it takes no claim on the session, so a run in flight goes on, and writes no message, so neither the
question nor the answer enters the history.

```json
{ "sessionId": "sess_…", "question": "how many deals are left?", "connectionId": "conn_…", "model": "claude-sonnet-4-5" }
```

- `question`: 1 to 4,000 characters. `sessionId` is optional: without it the coworker answers from
  nothing. `connectionId` and `model` name the model the conversation is set to; absent, the agent's own.
- The model reads the summary of the compacted turns, the messages after it and what the run in
  flight has done so far in its turn, the newest first up to 120,000 characters.
- `200 { "answer": "…" }`. A refusal carries a `code`: `404 session_not_found`,
  `402 rerun_budget_exhausted`, `429 provider_usage_limit`, `502 side_question_failed` (the model
  failed or took more than 3 minutes).

---

## Sessions

### `GET /agents/:id/sessions`

List the agent's sessions, most recently updated first.

```json
{ "sessions": [ { "id": "xyz...", "agentId": "abc...", "title": "Untitled", "status": "open", "source": "dashboard", "originAgentId": null, "originSessionId": null, "createdAt": "...", "updatedAt": "..." } ] }
```

`originAgentId` and `originSessionId` name the coworker and conversation that opened it through
`call_agent`.

### `GET /agents/:id/sessions/:sid`

One session, same shape. `404 { "error": "session not found" }` when it belongs to another agent.

### `GET /agents/:id/sessions/:sid/messages`

Full transcript of a session (ordered). `404` if the session does not belong to the agent.

```json
{ "messages": [ { "id": "...", "sessionId": "...", "role": "user", "contentJson": "\"hi\"", "toolCallsJson": null, "authorId": "user-uuid", "authorName": "Ana", "authorVia": null, "createdAt": "..." } ] }
```

`role` is `user` | `assistant` | `tool`. `authorVia` is `foreman` on a message the Chief of Staff sent for its author, null otherwise. `contentJson` is the JSON-encoded AI SDK message content (string for user text; arrays of parts for assistant/tool).

### `DELETE /agents/:id/sessions/:sid/messages/:mid`

Deletes a message. A `user` message goes alone. An `assistant` or `tool` message takes its whole reply
with it: every row between the user message before it and the next one, so a tool call never outlives
its result. The search index rows and the compaction summaries that covered them go too.

```json
{ "deletedIds": ["...", "..."] }
```

`404` when the session or the message is not there, `409 { "code": "run_in_flight" }` while a run
holds the conversation.

### `PATCH /agents/:id/sessions/:sid`

Archives or restores a session: `{ "archived": true }` or `{ "archived": false }`. Archiving stops the
run in flight first. An archived session has `"status": "archived"` (`"open"` once restored) and
refuses every run until it is restored: `POST /agents/:id/chat` answers
`409 { "error": "this conversation is archived", "code": "session_archived", "sessionId" }`, and the
end of a job on a linked computer no longer wakes it. Answers the session, `404` when it belongs to
another agent.

### `DELETE /agents/:id/sessions/:sid`

Deletes a session for good, stopping its run in flight first: its messages and their search index
rows, its tool calls, its compaction summaries, its skill proposals and its jobs on linked computers.
Its runs and their steps stay, for the usage they count. `204`, `404` when it belongs to another agent.

---

## Member instructions

What each member of the workspace asked the Chief of Staff to keep in every one of their
conversations: how to address them, how to write to them, how to work with them. They are kept in the
`members` table of the foreman's `system.db`, under the id the hub signs that member's messages with
(`author.id` of a chat message). Advertised by `members.instructions` on `GET /health`.

On every turn a member writes to the Chief of Staff themselves, the engine reads theirs into a
`<member_instructions>` block of that turn, which says they win over anything else it was told about
them, their first name and the greeting included. With none saved, the block tells it to save a
standing request with `save_instructions`, a tool it holds only on such a turn and that always writes
for that member. A message the Chief of Staff relayed for someone, a coworker that calls it, and
anything signed by the team of an organization (`author.id` `organization`, one author for all of
them) read none and get no such tool.

A check-in reads every member's instructions in a `<member_instructions>` section of its own prompt,
for what it writes to each of them, and never in the message it opens on: that message stays in the
session, which becomes the thread of the member it reports to. Coworkers do not read them.

### `GET /members/:id/instructions`

`200 { "instructions": "Never call me by my first name." }`, or `{ "instructions": null }` when that
member saved none. `400` for an id over 64 characters.

### `PUT /members/:id/instructions`

Body `{ "instructions": "…" }`. The text replaces what was there, tidied (trimmed, `\r\n` turned
into `\n`); an empty text or `null` clears it. At most 2,000 characters (`MEMBER_INSTRUCTIONS_MAX` in
`@rerun/contracts`), `400` beyond, or when `instructions` is not a text. A member who saves
instructions before writing any message is not counted among the people who wrote: a check-in does
not list them, the pulse does not take it for activity, and they date from their first message.
Answers `200 { "instructions": … }` with what was kept.

## Memories

Memories are markdown files (`agents/<id>/memory/<memoryId>.md`) indexed in the agent's
`system.db` for retrieval. Each has a strength that decays with time and grows when it is recalled;
below a threshold it is `dormant`.

### `GET /agents/:id/memories`

List all memory entries.

```json
{ "memories": [ { "id": "...", "kind": "preference", "tags": [], "createdAt": "...", "content": "The user prefers concise answers.", "lastAccessedAt": null, "accessCount": 0, "strength": 0.97, "status": "active" } ] }
```

### `POST /agents/:id/memories`

Write a memory (file + index, embedded when the app's `/api/embed` is reachable).

```json
{ "content": "The user prefers concise answers.", "kind": "preference", "tags": ["style"] }
```

Returns `{ "id": "..." }` `201`. `kind` defaults to `note`.

### `POST /agents/:id/memories/recall`

Hybrid recall: exact cosine similarity against every memory's embedding (if embeddings are available) + FTS5 keyword, merged. `limit` defaults to
5 (max 20); dormant memories are left out unless `includeDormant` is true. A recall through this
route does not reinforce what it finds.

```json
{ "query": "how should I answer", "limit": 5, "includeDormant": false }
```

```json
{ "memories": [ { "id": "...", "content": "The user prefers concise answers.", "kind": "preference", "tags": ["style"], "createdAt": "...", "strength": 0.97, "status": "active" } ] }
```

### `PATCH /agents/:id/memories/:memoryId`

Rewrite the content of one memory in place: its id, `kind`, `tags` and `createdAt` stay, it is
embedded and indexed again. Answers `{ "id": "..." }`, `404` when the memory does not exist.

```json
{ "content": "The user prefers concise answers, in French." }
```

### `DELETE /agents/:id/memories/:memoryId` · `DELETE /agents/:id/memories`

Delete one memory, or all of them (file and index). Both answer `204`.

---

## Skills

A skill is a **folder** on disk: `agents/<id>/skills/<slug>/`. `SKILL.md` holds the frontmatter (`name`, `description`) and the procedure; anything else in the folder is a bundled file the agent reads on demand, by convention under `references/`.

```
skills/web-research/
├── SKILL.md
└── references/sources.md
```

`files` lists those bundled files as paths relative to the skill folder.

These routes write any skill, including one a connector installed. That is deliberate: the install path itself goes through them. The read-only rule for a connector's skills is enforced one layer up, in the agent's `skill_*` tools and in the app's own writes (see [GUIDE.md](./GUIDE.md#9-skills)).

### `GET /agents/:id/skills`

```json
{ "skills": [ { "slug": "web-research", "name": "Web Research", "description": "...", "body": "1. ...", "files": ["references/sources.md"] } ] }
```

`?summary=1` leaves out each body and file list, for a listing that only shows names. It is what the coworker can call on: its own skills, then the [skills of the Brain](#skills-of-the-brain) it has none of its own under. Without it, the list is the coworker's own folder only.

### `POST /agents/:id/skills`

```json
{ "name": "Web Research", "description": "How to research a topic", "body": "1. Identify sources\n2. Fetch\n3. Summarize" }
```

Returns the created skill `201`. The slug is derived from the name.

### `POST /agents/:id/skills/import`

Import a whole skill from raw markdown, with its bundled files.

```json
{ "content": "---\nname: Web Research\n---\n\n1. ...", "files": [{ "path": "references/sources.md", "content": "..." }], "overwrite": false }
```

`name` and `description` fill a frontmatter that lacks them. `slug` names an existing skill to
replace (`404` when there is none); `overwrite: true` replaces the skill that has the derived slug.
`201` for a new skill, `200` for a replaced one, `400` on invalid markdown or an out-of-folder path,
`409` if the name is taken. Limits: 200 reference files, 10 MB per file, 50 MB total including
`SKILL.md`.

### `GET /agents/:id/skills/:slug`

Return one skill (frontmatter + body + bundled `files`). `404` if unknown.

### `GET /agents/:id/skills/:slug/archive`

The whole skill folder as a `.tar.gz`, rooted at `<slug>/`.

### `PATCH /agents/:id/skills/:slug`

Update a skill. Body: `{ "description"?, "body"? }`. Bundled files are untouched.

### `DELETE /agents/:id/skills/:slug`

Delete the skill folder. `204`.

### `/agents/:id/skills/:slug/files`

The [file routes](#files), rooted at the skill folder. `SKILL.md` cannot be deleted through it
(`400`): delete the skill instead.

---

## Skill proposals

What an agent offers to save as a skill with `skill_propose`. The user decides on a card in the
conversation; nothing is written before they accept. `status` is `proposed`, `accepted` (being
written), `applied`, `failed` or `dismissed`.

### `GET /agents/:id/skill-proposals?session=<sid>`

The proposals of one conversation. `session` is required (`400`).

```json
{ "proposals": [ { "id": "...", "sessionId": "...", "toolCallId": "...", "mode": "create", "slug": null, "title": "Weekly report", "summary": "...", "instructions": ["..."], "status": "proposed", "appliedSlug": null, "error": null, "createdAt": "..." } ] }
```

`mode` is `create` or `edit` (then `slug` names the skill to change). A rule the agent proposes
later in the same conversation joins the proposal still `proposed` as one more entry of
`instructions`, and its `title` and `summary` replace the previous ones, so they name every rule.

### `POST /agents/:id/skill-proposals/:pid/accept`

Starts writing the skill in the background and answers at once, `202 { "proposal": { ... "status": "accepted" } }`.
A proposal already past `proposed` or `failed` is returned as it is, `200`. The job opens no run and
adds nothing to the conversation; the proposal ends `applied` (with `appliedSlug`) or `failed`
(with `error`, and can be accepted again).

Optional body: `{ "connectionId": "...", "model": "..." }`, the model the conversation is set to when
the row is clicked. The skill is written on the pair the proposing conversation ran on. When that
subscription is out of its usage window, it is written on the first of these that is usable and not out:
the pair of the body, the agent's own pair (never the keyless Rerun connection it only follows as the
box default), the first free backup (`PUT /connections/backups`). The body's pair may be the Rerun
connection unless its budget is spent. A job that is the first to hit the limit latches the
subscription and moves on once, in the same order.

### `POST /agents/:id/skill-proposals/:pid/dismiss`

`{ "proposal": { ... "status": "dismissed" } }`. Both routes answer `404` for an unknown proposal.

---

## Files

Three roots share one router:

- **Per-agent (private):** `/agents/:id/files` → the agent's `agents/<id>/workspace/`. This is the same jail the `fs_*` tools use.
- **Shared (global):** `/shared/files` → `shared/`, a common space every agent can read and write (the `shared_*` tools). Use it to move files between agents.
- **Skill folder:** `/agents/:id/skills/:slug/files` → `agents/<id>/skills/<slug>/`.

All paths are relative to the root. Traversal (`../…`) or absolute paths outside the root return
`400 Path escapes the root`. A missing file answers `404 { "error": "file not found" }`, a full disk
`507`. Below, `<base>` is any of the three prefixes.

### `GET <base>?path=<dir>`

List a directory (default `path=.`). Directories sort first.

```json
{ "entries": [ { "name": "notes", "type": "dir", "size": 96, "modifiedAt": "2026-06-02T..." }, { "name": "todo.md", "type": "file", "size": 7, "modifiedAt": "..." } ] }
```

### `GET <base>/read?path=<file>&offset=<characters>`

Read a text (UTF-8) file in pages of 100,000 characters. `offset` defaults to `0`; pass the returned `nextOffset` to continue.

```json
{ "path": "notes/todo.md", "content": "# hello", "offset": 0, "nextOffset": null, "totalChars": 7, "truncated": false }
```

### `GET <base>/raw?path=<file>`

Download raw bytes. `Content-Type` is guessed from the extension (fallback `application/octet-stream`), with `Content-Disposition: inline`. A `Range: bytes=…` header answers `206` with that slice (`416` when it is outside the file). Use this for images, PDFs, video and other binary files.

### `PUT <base>`

Write a text file (creates parent directories). Body:

```json
{ "path": "notes/todo.md", "content": "# hello" }
```

Returns `{ "path": "notes/todo.md", "bytes": 7 }` `201`.

### `POST <base>/raw`

Upload a binary file as `multipart/form-data` with a `file` field. The target path is `?path=<file>`, or `?dir=<dir>` to keep the uploaded filename (defaults to the filename at the root).

```bash
curl -X POST "$BASE/shared/files/raw?dir=images" -F file=@photo.png
```

Returns `{ "path": "images/photo.png", "bytes": 12345 }` `201`.

Holds the whole file in memory. Prefer `PUT <base>/raw` for anything large.

### `PUT <base>/raw`

Upload a binary file as the raw request body, piped straight to disk. The target path is `?path=<file>`, or `?dir=<dir>&name=<file>`. Pass `?size=<bytes>` to be refused early when the file is over the limit (`Content-Length` is a forbidden header for `fetch`, hence the query parameter). Files are capped at 100 MB.

```bash
curl -X PUT "$BASE/shared/files/raw?dir=images&name=photo.png" --data-binary @photo.png
```

Returns `{ "path": "images/photo.png", "bytes": 12345 }` `201`, `400` over the cap, `507` when the disk is full.

### `POST <base>/move`

Move or rename. Body `{ "from": "...", "to": "..." }`. Returns the same.

### `POST <base>/dir`

Create a directory. Body `{ "path": "..." }`. Returns `201`.

### `DELETE <base>?path=<entry>`

Delete a file or directory (recursive). Returns `{ "path": "..." }`.

```bash
# write to one agent's private workspace, then list it
curl -X PUT $B/agents/$AID/files -H 'content-type: application/json' -d '{"path":"report.md","content":"draft"}'
curl "$B/agents/$AID/files?path=."

# hand a file to every agent via the shared space
curl -X PUT $B/shared/files -H 'content-type: application/json' -d '{"path":"datasets/users.csv","content":"id,name\n1,ana"}'
curl "$B/shared/files/read?path=datasets/users.csv"
```

---

## Data

The SQL databases, with one router mounted under two prefixes:

- `/agents/:id/data` → the agent's own `data/agent.db` (the `db_*` tools).
- `/shared/data` → `shared-db/shared.db`, shared by every agent (the `shared_db_*` tools).

Every route below exists under both. The engine's bookkeeping tables (saved views, and in the shared
database the table of who created what) are hidden from them. A failed statement answers `400` with
the database's message.

### `GET <base>/tables`

```json
{ "tables": [ { "name": "leads", "columns": [ { "name": "id", "type": "INTEGER", "pk": true, "notnull": false } ] } ] }
```

`?counts=1` adds `"rows"`, the number of rows, to each table. It counts every table, so only ask
for it when it is shown.

### `POST <base>/query`

A read-only statement (anything that writes is refused). `limit` defaults to 100, max 1000.

```json
{ "sql": "SELECT * FROM leads WHERE city = ?", "params": ["Paris"], "limit": 100 }
```

```json
{ "columns": ["id", "name"], "rows": [{ "id": 1, "name": "Ana" }], "rowCount": 1, "truncated": false }
```

### `POST <base>/execute`

One statement (`sql` + `params`), or several in one batch (`statements: [{ sql, params }]`), never
both: a request with both runs nothing and answers 400. `ATTACH` is refused.

```json
{ "statements": 1, "rowsAffected": 3, "lastInsertRowid": "42" }
```

### `GET <base>/tables/:name/rows`

A page of rows: `limit` (default 50, max 500), `offset`, `sort` + `dir`, `q` (text search),
`columns` (comma-separated) and `where` (JSON array of `{ "column", "equals" }`).

```json
{ "columns": ["id", "name"], "rows": [{ "id": 1, "name": "Ana" }], "total": 120 }
```

An unknown table or column answers `400` with its name.

### `GET <base>/tables/:name/groups?groupBy=<column>`

Row counts per value of a column (`groupBy` required), at most 50 groups, with an optional `sum`
column, and the same `where` and `q`: `{ "groups": [{ "value": "Paris", "total": 12, "sum": 3400 }] }`.

### `POST <base>/tables/:name/rows`

Adds one row: `{ "values": { "name": "Tom", "email": "tom@globex.io" } }`. Answers `201` with
`{ "row": { "__rowid": 2, ... } }`, the row as saved. An unknown column, an empty row or a broken
constraint answers `400`. A table `WITHOUT ROWID` is refused.

### `PATCH <base>/tables/:name/rows/:rowid`

`{ "values": { "status": "won" } }`. Answers `{ "row": { ... } }`.

### `DELETE <base>/tables/:name/rows`

`{ "rowids": [1, 2] }`. Answers `{ "deleted": 2 }`. `POST <base>/tables/:name/purge` empties the
table the same way.

### `DELETE <base>/tables/:name`

Drops the table and its saved views. `204`.

### `GET <base>/tables/:name/export?format=csv|json`

The whole table as a download (`csv` by default), with the same `sort`, `dir`, `q`, `where` and
`columns` as the rows route.

### `GET <base>/tables/:name/views` · `POST` · `PUT /views/:id` · `DELETE /views/:id`

Saved views of a table: a name (max 60 characters) and a layout (`table`, `list`, `gallery`,
`board`) with what it shows. The list answers `{ "views": [...] }`, a save `{ "view": { ... } }`
(`POST` creates, `400` when the name is taken; `PUT` updates by id), a delete `204`.

### `POST <base>/sources`

Which paid data calls the given rows came from, for a table built from `paid_data` answers. Body
`{ "rows": [ { ... } ] }`, at most 100 rows.

```json
{ "calls": { "c1": { "capability": "leads.search", "servedBy": "...", "at": "..." } }, "rows": [ { "sources": ["c1"], "cells": { "email": { "call": "c1", "field": "email" } } } ] }
```

---

## Brain

The company brain of the workspace: markdown pages in `brain/<slug>.md`, indexed in
`brain-db/brain.db`, with their revisions and the changes coworkers propose. The app is the only
caller and passes who acts as `author` / `decidedBy` (`seed`, `user:<id>` or `agent:<name>`). A
slug is lowercase kebab-case, at most 64 characters (`400` otherwise). `type` is one of `company`,
`offering`, `market`, `team`, `voice`, `stack`, `priorities` (the identity card, one page each) or
`customer`, `competitor`, `person`, `product`, `decision`, `note`.

Every page and every file of the shared folder can be filed: free `tags` (lowercase, `#` and spaces
dropped, at most 20), the `spaceId` of the Box it belongs to (`null` for the whole workspace) and
`createdBy`, who first put it in the Brain, which later edits never change. A page a coworker
creates is filed under that coworker's Box, as the app last sent it (`PUT /brain/agent-boxes`).

### `GET /brain/pages`

`{ "pages": [ { "slug", "title", "type", "hash", "updatedAt", "updatedBy", "tags", "createdBy", "spaceId" } ] }`

### `GET /brain/search`

The search a coworker runs with `brain_search`, by meaning (when the app's `/api/embed` is
reachable) and by keyword: `?q=<words>`, `limit` 5 by default (1 to 10), `tags` comma-separated
(a page carrying any of them), `spaceId` for the pages filed under one Box. Each page found brings
its two best passages, and `related` lists the pages linked to them.

```json
{
  "hits": [ { "slug": "refunds", "title": "Refunds", "type": "decision", "passages": [ { "heading": "Policy", "content": "Refunds are granted within 30 days…" } ], "score": 0.03, "tags": ["billing"], "spaceId": null } ],
  "related": [ { "slug": "support-desk", "title": "Support desk" } ]
}
```

### `GET /brain/pages/:slug`

```json
{
  "page": { "slug": "pricing", "title": "Pricing", "type": "offering", "hash": "...", "updatedAt": "...", "updatedBy": "user:...", "tags": ["pricing"], "createdBy": "agent:scout", "spaceId": null, "content": "...", "sources": [], "unconfirmed": [], "links": ["acme"], "backlinks": [{ "slug": "company", "title": "Company" }] },
  "revisions": [ { "id": "...", "slug": "pricing", "title": "Pricing", "hash": "...", "author": "user:...", "proposalId": null, "createdAt": "..." } ]
}
```

`unconfirmed` lists the headings of sections imported from the public web that nobody confirmed.
`404` for an unknown page.

### `PUT /brain/pages/:slug`

Create or edit a page. `baseHash` is `null` to create, and the `hash` the edit was made against
otherwise: `409` when the page moved since, or no longer exists.

```json
{ "title": "Pricing", "type": "offering", "content": "...", "sources": ["https://..."], "baseHash": "...", "author": "user:..." }
```

Answers the page, as `GET`. `content` is at most 60,000 characters.

### `PATCH /brain/pages/:slug/meta`

`{ "tags": ["acme"], "spaceId": "<box id>" }` files the page: what is sent replaces what it had, what
is left out stays. Moves neither the hash nor the history. Answers the page, `404` for an unknown page.

### `GET /brain/files/meta` · `PUT /brain/files/meta`

How the files and folders of the shared folder are filed, by path:
`{ "files": [ { "path": "brand-kit/logo.svg", "kind": "file", "tags": ["brand"], "createdBy": "user:...", "spaceId": "...", "createdAt": "..." } ] }`,
`kind` being `file` or `dir`. A path whose file is not there is left out, and forgotten after a day.
A path outside the shared folder is ignored.

`PUT` files up to 1,000 paths at once, the batch of an import, and answers the same list:

```json
{ "paths": ["brand-kit", "brand-kit/logo.svg"], "tags": ["brand"], "spaceId": "<box id>", "author": "user:..." }
```

`tags` and `spaceId` replace what a path had when they are sent; `author` becomes the creator of the
paths not filed yet. Moving or deleting a file through `/shared/files` carries its filing along, and
a file a coworker writes with `shared_write` is filed under its Box with the coworker as creator.

### `PUT /brain/agent-boxes`

`{ "boxes": { "<agent id>": "<box id>" } }`: the Box each coworker sits in, sent whole by the app.
A coworker left out sits in no Box. `{ "ok": true }`.

### `DELETE /brain/pages/:slug`

`{ "ok": true }`, `404` for an unknown page.

### `GET /brain/pages/:slug/revisions/:rid`

`{ "revision": { ... }, "content": "..." }`, `404` for an unknown revision.

### `POST /brain/pages/:slug/revert/:rid`

`{ "author": "user:...", "expectedHash": "..." }` puts the page back to that revision; `409` when
`expectedHash` is given and the page moved since. Answers the page.

### `POST /brain/pages/:slug/confirm`

`{ "headings": ["Plans"] }` marks those imported sections as confirmed, `null` every section.
Answers the page.

### `GET /brain/proposals` · `GET /brain/proposals/count`

The changes coworkers proposed with `brain_propose`, optionally `?status=proposed|accepted|dismissed`,
and the count of open ones (`{ "count": 2 }`).

```json
{ "proposals": [ { "id": "...", "agentId": "...", "agentName": "scout", "sessionId": "...", "slug": "acme", "mode": "edit", "title": "Acme", "headline": "Acme moved to Lyon", "highlights": [{ "label": "City", "before": "Paris", "after": "Lyon" }], "type": "customer", "content": "...", "reason": "...", "sources": [], "baseHash": "...", "tags": ["acme"], "status": "proposed", "outdated": false, "currentContent": "...", "createdAt": "...", "decidedAt": null, "decidedBy": null } ] }
```

`outdated` is true when the page moved since the coworker read it.

### `POST /brain/proposals/:pid/accept` · `POST /brain/proposals/:pid/dismiss`

`{ "decidedBy": "user:..." }`; an accept may also carry the `content`, `title` and `type` the person
retouched. Both answer `{ "proposal": { ... } }`, `404` for an unknown proposal.

### `POST /brain/seed`

`{ "pages": [ { "slug", "title", "type", "content", "sources" } ] }`, at most 100 pages: writes
each page the seed still owns and leaves the ones a person or a coworker wrote since.
`{ "written": ["company"], "skipped": ["pricing"] }`.

### Skills of the Brain

Skills every coworker of the box uses, kept once in `brain-skills/<slug>/` like a coworker's own skill
folder. A coworker reads them with `skill_list`, `skill_read` and `skill_read_file` and never writes
them; a skill of its own under the same slug wins. `author` follows the pages (`user:<email>`,
`agent:<handle>`), `addedAt` is when it entered the Brain, `updatedAt` its last change.

### `GET /brain/skills` · `GET /brain/skills/:slug`

```json
{ "skills": [ { "slug": "brand-voice", "name": "Brand voice", "description": "...", "body": "...", "files": [], "author": "user:ada@acme.com", "addedAt": "...", "updatedAt": "..." } ] }
```

One skill answers the object alone, `404` for an unknown slug.

### `POST /brain/skills`

`{ "name", "description"?, "body", "author" }`: the slug comes from the name. `201` with the skill, `409` when
the Brain already holds that slug.

### `PATCH /brain/skills/:slug` · `DELETE /brain/skills/:slug`

`{ "description"?, "body"? }`, the name and the author kept. `DELETE` answers `204` and takes the skill
away from every coworker.

### `POST /brain/skills/share`

`{ "agentId", "slug", "author" }`: moves the coworker's own skill, with its files, into the Brain. It
leaves the coworker's folder. `201` with the skill; `404` for an unknown coworker or skill; `409` when
the Brain already holds that slug or when an app installed the skill.

---

## Search

### `GET /search?q=<word>&agents=<id>,<id>`

Every mention of a word on the machine, for the global search of the app. The match is literal and
ignores case; `q` takes 2 to 200 characters (`400` otherwise). What the workspace shares is always
searched: the shared folder, the shared database, the Brain pages and the Brain skills. A
coworker's soul, skills, files (`workspace/`) and database are searched only when its id is in
`agents`: the app lists there the coworkers the person may reach.

```json
{
  "hits": [
    { "kind": "coworker", "agentId": "ada", "field": "soul", "line": 2, "snippet": "Every Monday, boost the best post." },
    { "kind": "skill", "agentId": null, "slug": "weekly-report", "name": "weekly-report", "snippet": "List every boost still running." },
    { "kind": "file", "agentId": null, "path": "marketing/q4-plan.md", "line": 42, "snippet": "Boost budget: $400 a month." },
    { "kind": "brain", "slug": "ad-budget", "title": "Ad budget rules", "snippet": "Any boost over $50 needs an OK." },
    { "kind": "table", "agentId": "ada", "table": "leads", "rowId": 14, "title": "Lena Hart", "snippet": "notes: came from the boost" }
  ],
  "truncated": false
}
```

`agentId` is `null` for what the workspace shares. A file hit keeps the first matching line of the
file (`line` is `null` when only its name matches); files over 1 MB, binary files, hidden files
and folders, and `node_modules` are skipped. A table hit's `rowId` is `null` for a `WITHOUT ROWID`
table. Each source stops at 20 hits, and the whole search at about 1.5 s, with `truncated: true`.

## Schedules

Scheduled tasks are markdown files (`agents/<id>/schedules/<slug>.md`) scanned from disk by the in-process scheduler every 30 seconds. A task is either **recurring** (`cron`) or **one-shot** (`runAt`). When due, the engine starts a fresh session and runs the task `body` as the agent's instruction, no user message needed. A **script** (`kind: "script"`) runs its `body` as a shell command instead, with no model and no session (see [Script tasks](#script-tasks)). Each fire is recorded in the `runs` table like any other run, and its completion is pushed to the app (see [Notifications](#notifications)).

### `GET /agents/:id/schedules`

```json
{ "schedules": [ { "slug": "daily-digest", "name": "Daily digest", "description": "...", "enabled": true, "cron": "0 8 * * *", "runAt": null, "timezone": "Europe/Paris", "lastRunAt": null, "connectionId": "abc...", "provider": "openrouter", "model": "...", "body": "Summarize yesterday's notes.", "createdAt": "..." } ] }
```

### `POST /agents/:id/schedules`

Provide exactly one of `cron` or `runAt`. The slug is derived from the name.

```json
{ "name": "Daily digest", "description": "Morning summary", "body": "Summarize yesterday's notes and email me.", "cron": "0 8 * * *", "timezone": "Europe/Paris", "provider": "openrouter", "model": "..." }
```

One-shot:

```json
{ "name": "Reminder", "body": "Ping me about the meeting.", "runAt": "2026-06-03T15:00:00Z" }
```

Without `timezone`, a new schedule takes the agent's `config.timezone` (the workspace's time zone), or none (UTC) when it has none; a schedule written again under the same name keeps its own. Returns the created schedule `201`. `400` for an invalid cron, `runAt` or time zone.

A one-shot is disabled when it fires and deleted once its run ends `done`; after a failed or cancelled run, or one that ended on a human-in-the-loop card, it stays, disabled. Its runs stay in the `runs` table either way.

### Script tasks

A schedule with `"kind": "script"` runs its `body` as a shell command, as it is: no model, no session, no credit. `connectionId`, `provider` and `model` are refused on create (`400 A script runs no model`) and dropped on read. Its settings are in `script`:

```json
{ "name": "Sync prices", "kind": "script", "body": "python3 scripts/sync_prices.py", "cron": "0 */6 * * *", "script": { "runsOn": null, "folder": "shared/scripts", "timeoutSec": 900, "notify": "failures" } }
```

- `runsOn`: `null` for the workspace machine (default), or a linked computer by its id, its `#handle` or its name; the routine keeps the id, and an unknown computer answers `400`. There it runs as a job, only when the computer is online, takes work without anyone in the chat, and its approval mode lets the program through; otherwise the run fails with the reason.
- `folder`: where the command starts. On the workspace machine `shared/` (default) or a folder under it, or `workspace/` and a folder under it for the coworker's own files; anything else is `400`. On a computer, a folder of that computer, its working folder when empty.
- `timeoutSec`: `60`, `300` (default), `900` or `3600`. Past it, the command is stopped with what it started (`SIGTERM`, then `SIGKILL` for whatever is left) and the run fails with exit code `124`. A computer that does not tell the end of its job 60 s after that fails the run too, and its job is stopped again when it reconnects.
- `notify`: `failures` (default) tells nobody of a run that exits `0`; `always` tells every run.

A script's run is in `runs` with an empty `sessionId`, `triggerSource: "schedule"`, its `exitCode`, and the last 64,000 characters it printed as the `output` of `GET /agents/:id/runs/:rid`. A coworker's `schedule_*` tools set up and change a script too (`schedule_create` with `script`): on the workspace machine only with its `shell` tool on, on a linked computer only with its `remoteComputers` tools on, a command the policy blocks refused, and a computer that will not take it without anyone in the chat named in the answer. A `script` next to `provider`, `model` or `checkIn` is ignored: the task is created as an instruction and the answer says so, unless that `script` names a linked computer, which is refused with nothing written.

While it runs, a script is a run in flight: `GET /health` counts it in `activeRuns`, `POST /update` answers `busy`, and `POST /agents/:id/runs/:rid/cancel` stops it, the command and everything it started on the workspace machine, the job on a linked computer. Its run ends `cancelled`, with the code and the output it had, and nobody is told of a failure. A computer that is offline when its job is cancelled has it stopped when it reconnects.

A restart of the engine cuts a script on the workspace machine, whose run is closed `error` like any other. A job on a linked computer runs on: its run stays `running`, the engine takes it up again at boot with what is left of its limit, counted from when the run started, and its end settles the run.

A schedule without `kind` is an instruction (`"kind": "instruction"`, `"script": null`).

### `GET /agents/:id/schedules/:slug`

Return one schedule. `404` if unknown.

### `PATCH /agents/:id/schedules/:slug`

Update a schedule. Body: any subset of `{ "name"?, "description"?, "body"?, "cron"?, "runAt"?, "timezone"?, "enabled"?, "connectionId"?, "provider"?, "model"?, "kind"?, "script"? }`. Set `"enabled": false` to pause it without deleting. A new `name` (max 120 characters) is written into the file; the slug does not change.

`model: null` means "whatever the agent runs", which is itself the engine default when the agent picked nothing: the routine follows instead of freezing today's pair. It is what a schedule created without a model gets.

An automation that does pin a pair keeps it. When that pair stops being runnable (the credential was removed, or the model was switched off on the connection) the engine falls back rather than failing: the agent's own model, then the engine default, then the keyless `rerun` connection, then the first connection that can serve something. The substitution is logged as a warning, because it changes both the bill and the answer.

### `POST /agents/:id/schedules/:slug/run`

Fires the schedule now, in a fresh session, without touching `lastRunAt`: `202 { "runId", "sessionId" }`. A script opens no session: its `sessionId` is `""`.
A manual run is a deliberate probe: it may clear a paused credit or subscription limit, or show
the failure again. `409` while the agent's guided setup is pending and the schedule is still off.

### `DELETE /agents/:id/schedules/:slug`

```json
{ "deleted": "daily-digest" }
```

Agents can also manage their own schedules at runtime with the `schedule_*` tools (gated by `config.tools.schedule`).

A schedule of the foreman can carry `checkIn: true` in its front matter, which its own `schedule_create`
sets when it promises to come back to something. Such a schedule fires as a check-in for that
promise (`reason: "promise"`, see [Check-ins](#check-ins)) rather than as a scheduled run, at most
three times a day across all of them (an occurrence over the cap is spent without a run; one due
while another check-in runs, or while the credit or the subscription it runs on is out, stays due); `run`
fires it whatever the cap says. On any other agent the field means nothing.

---

## Triggers

Triggers are the event-driven counterpart of schedules: markdown files (`agents/<id>/triggers/<slug>.md`) that expose a public URL. When an external service calls it, the engine starts a fresh session and runs the trigger `body` with the caller's payload attached below it.

The URL is served by the Rerun app, not by the engine: `<app URL>/api/t/<app agent id>/<slug>/<token>`. The app resolves the agent and forwards the payload to `POST /agents/:id/triggers/:slug/fire` with the engine's API key. So an engine with no app can define triggers, but only the app can hand out their URLs.

An agent archive carries its triggers with an empty token, and the engine that imports it mints new ones: the token of a live URL never travels into every install of a published template.

### `GET /agents/:id/triggers`

```json
{ "triggers": [ { "slug": "github-push", "name": "GitHub push", "description": "...", "enabled": true, "token": "...", "methods": ["POST"], "lastFiredAt": null, "fireCount": 0, "connectionId": "abc...", "provider": "openrouter", "model": "...", "body": "Review the incoming commit.", "createdAt": "..." } ] }
```

### `POST /agents/:id/triggers`

The slug is derived from the name and never changes afterwards, since the public URL is built from it. `methods` defaults to `["POST"]`.

```json
{ "name": "GitHub push", "description": "On main", "body": "Review the incoming commit.", "methods": ["POST"], "provider": "openrouter", "model": "..." }
```

Returns the created trigger `201`, token included.

### `GET /agents/:id/triggers/:slug` · `PATCH` · `DELETE`

Same shape as schedules, including the connection fallback. `PATCH` takes any subset of `{ "description"?, "body"?, "methods"?, "enabled"?, "connectionId"?, "provider"?, "model"? }`, never the name.

### `POST /agents/:id/triggers/:slug/rotate`

Issue a new token, which changes the public URL. Every service still calling the old one stops working.

### `POST /agents/:id/triggers/:slug/fire`

Called by the Rerun app on behalf of an anonymous caller, never by a user directly.

```json
{ "token": "...", "method": "POST", "query": "source=zapier", "contentType": "application/json", "body": "{\"ref\":\"refs/heads/main\"}", "bodyBytes": 25 }
```

Returns `202 { "runId": "...", "sessionId": "...", "triggerSlug": "..." }`.

Every rejection answers **`404`** (unknown slug, unsafe slug, wrong token, disabled trigger) so an anonymous caller cannot probe which triggers exist. The one exception is a verb the trigger does not accept, which answers **`405`** with the allowed list. The token is compared in constant time, and the payload is truncated at 64 KB before it reaches the model.

Agents can manage their own triggers at runtime with the `trigger_*` tools (gated by `config.tools.trigger`). `trigger_get` is the only one that returns the URL.

---

## Runs

Every execution (chat, scheduled fire, trigger, a call from another coworker) is recorded in the
agent's `runs` table, with each model step in `run_steps` and each tool call in `tool_calls`.

`status` is `running`, `done`, `error` or `cancelled`. A run cut by a restart is closed `error`
(`interrupted: engine restarted`) at the next boot, except the script of a routine whose job still runs
on a linked computer (see [Script tasks](#script-tasks)).

### `GET /agents/:id/runs`

List runs for an agent, newest first. `?limit=` (default `50`, max `200`), `?session=<sid>`,
`?status=<status>`, `?triggerSlug=<slug>` (the runs of one schedule or trigger). A script's run also
carries its `exitCode`; the list never carries what it printed.

```json
{ "runs": [ { "id": "...", "agentId": "abc...", "sessionId": "...", "status": "done", "stepCount": 4, "usageJson": "{\"inputTokens\":1200,\"outputTokens\":340}", "provider": "anthropic", "model": "claude-sonnet-4-6", "triggerSource": "schedule", "triggerSlug": "daily-digest", "costMicros": 1830, "inputTokens": 1200, "outputTokens": 340, "cachedInputTokens": 0, "reasoningTokens": 0, "totalTokens": 1540, "startedAt": "...", "finishedAt": "...", "error": null } ] }
```

### `GET /agents/:id/runs/:rid`

One run plus its final assistant `output` (the text produced during the run, from the session
transcript). For a script's run, `output` is the end of what the command printed. `404` if the run is unknown or belongs to another agent.

To see the full transcript (tool calls included), use the run's `sessionId` with
`GET /agents/:id/sessions/:sid/messages`.

### `GET /agents/:id/runs/:rid/stream`

Joins the live stream of a run in flight, in the same format as `POST /chat`, with a keepalive
comment line while it waits. What the run already streamed comes first, its deltas merged: consecutive
text, reasoning and tool input deltas of one part travel as one, and the input deltas of a tool call
whose whole input is already there are left out, so the message they assemble is the same in far fewer
events. What comes after is streamed as it comes. A run that ended can still be read this way for
three minutes; `204` after that, or when the run is unknown.

### `GET /agents/:id/runs/:rid/steps`

`{ "steps": [...] }`, one per model step in order: `stepNumber`, `provider`, `model`,
`finishReason`, the token counts, `costMicros`, `toolCallCount`, `textLength`, `durationMs`.

A compaction adds a row of its own for its summary call, with `finishReason` `"compaction"` and no
tool call. It carries the `stepNumber` of the step it follows, `0` when it ran before the turn, so
it shares that number with a model step.

### `GET /agents/:id/runs/:rid/tools`

`{ "tools": [...] }`, one per tool call in order: `stepNumber`, `toolCallId`, `toolName`,
`inputJson`, `resultJson`, `isError`, `durationMs`.

### `POST /agents/:id/runs/:rid/cancel`

Stops the run. `{ "ok": true, "aborted": true }`, answered once the stopped turn is stored: the
conversation keeps what the run had said and done, without the card it had put up. `aborted` is false
when no live loop held it (a row left over from a restart): the row is closed `cancelled` anyway and
the app is told, so the conversation does not stay "working". The run of a script routine is stopped
the same way: answered once its command, or its job on a linked computer, has ended.

### `POST /agents/:id/runs/:rid/tasks/:taskId/cancel`

Stops one sub-agent of a `delegate_tasks` call, by the task id the stream announced; the run
carries on. `{ "ok": true, "aborted": true }`.

### Check-ins

A check-in is a run of the Chief of Staff that nobody started: it wakes on its own, reads the
workspace and only suggests. Its run has `triggerSource: "checkin"` and a `checkinJson` that says
why it woke (`reason`: `pulse`, `promise` or `manual`) and what it concluded (`note`). Its session
has the `schedule` source and is announced to nobody. Its opening message names the people who
write in the workspace and the last five things its check-ins told someone: a check-in writes no
memory, so that list is how it knows what it already raised.

It runs on the brief the app returns to `POST {RERUN_HUB_BASE_URL}/api/foreman/checkin-brief`
(`{ "reason": "pulse" }`, with the engine key): instructions, the hub tools that read, and a token
the hub only accepts for those, for an hour. When the app has no such route or does not answer, it
runs on a charter written in the engine, with no hub tool.

Its tools only read, with one exception, `report_to_member`: `fs_`, `shared_` and `agent_files_` `read`, `list` and `search`, `web_search`
and `web_fetch`, `memory_recall`, `skill_list`, `skill_read` and `skill_read_file`, `brain_search`,
`brain_read` and `brain_proposals`, `schedule_list` and `schedule_get`, `shared_db_query` and
`shared_db_schema`, `tool_result_read` for a result cut at 40,000 characters, plus the hub tools of its brief. No shell, no sub-agent, no call to a coworker,
no browser or computer, no card that asks someone, no write and no MCP server. On Claude and Codex
the CLI starts none of its own servers, and Codex runs its shell in its `read-only` sandbox. A check-in
proposes no skill and runs no curator.

Its settings are `proactive` in the foreman's configuration, kept across boots:
`{ "enabled": true, "connectionId": null, "model": null }`. `enabled: false` stops every check-in;
`connectionId` and `model` pin what they run on, `null` runs them on the foreman's own model. A
`PATCH` merges `proactive` with what is stored: `{ "proactive": { "enabled": false } }` keeps the pin.
`RERUN_FOREMAN_CHECKINS=off` stops them on the whole engine, whatever the setting says.

A check-in that has something to say calls `report_to_member({ member?, about?, title })`: `member`
is the id of the person it is for (the owner when left out), `about` the app's ids of the coworkers
it is about, `title` the title of the thread. Its final message is what that person reads; the app
hands the thread to the owner instead when the member named does not see every Box. Once the
run is over the engine sends, in this order, `agent.session.created` (`title`, `message` the first
200 characters of the message, `source: "schedule"`, `metadata: { checkin: { reason }, memberId,
aboutAgentIds }`) then `agent.schedule.completed`. When the first is not delivered, both are sent
again on the next ticks of the scheduler, for two days, never the second alone. A check-in that does
not call it tells the app nothing.

Besides the ones asked for (`manual`) and its own promises, the engine takes a daily pulse
(`src/checkins/pulse.ts`): on a scheduler tick in the daytime of the first person who ever wrote on
the box (from 09:00 plus a delay of up to two hours of its own, until 18:00, once per local day, never
without a known time zone), it reads a digest of the box (`buildDigest`: numbers and short labels,
`checkinDigestSchema` in the contracts) and decides by its rules (`decide`): no check-in when nobody
wrote for 30 days or a pulse ran in the last 20 hours (a check-in someone asked for, or a promise,
does not count); one every day of the first 14 days of the
foreman, one when 3 runs failed in a day, a question waits on someone or a Vault account needs a
sign-in, one when a week passed without; otherwise, on something minor, it asks the app
(`POST {RERUN_HUB_BASE_URL}/api/foreman/triage`, `{ "digest": … }`, answered
`{ "checkin": true, "probability": 0.74 }`), and any failure there reads as no. A pulse that finds the
foreman busy tries again on the next tick.

#### `GET /agents/foreman/checkins`

What the card of the Chief of Staff reads: `{ "proactive", "available", "checkins", "nextAt" }`.
`proactive` is its settings, `available` is `false` when `RERUN_FOREMAN_CHECKINS=off`, `checkins` its
last 20 check-ins, newest first (`{ runId, sessionId, status, startedAt, reason, note?, title?,
reportedTo?, announcedAt? }`: `status` is the run's, `running` while it is under way, `title` and
`reportedTo` only when it decided to speak, `announcedAt` once the app was told), and `nextAt` the
earliest of its next pulse and its own promises, `null` while its check-ins are off. Any other agent
answers `404`.

#### `POST /agents/foreman/checkins/run`

Starts a check-in now. `202 { "runId", "sessionId" }`, the one already running when there is one.
`403` (`checkins_disabled`) when they are switched off. Any other agent answers `404`.

---

## Usage and stats

### `GET /agents/:id/usage?range=24h|7d|30d|all`

Token and cost totals of the agent's `done` runs, per day and model (`range` defaults to `7d`).

```json
{ "buckets": [ { "day": "2026-11-15", "model": "claude-sonnet-4-6", "inputTokens": 12000, "outputTokens": 3400, "cachedInputTokens": 0, "reasoningTokens": 0, "totalTokens": 15400, "costMicros": 18300, "runCount": 7 } ] }
```

### `GET /usage/runs?from=&to=&since=&agents=`

Every run of every agent of the machine for the usage dashboard, newest first. An engine from
before it answers `404`. `from` and `to` (ISO datetimes, required) keep the runs that started between them;
the runs still `running` come back whenever they started. `since` keeps only the runs that started
after it, the ones still running and the ones that ended after it, so a dashboard can refresh
without reading the whole window again. `agents` (engine ids, comma-separated) keeps only those
agents. At most 20,000 runs: `truncated` says when more matched. A window that ends before it
starts, or a date that is not one, answers `400 { "error": "invalid usage query" }`.

`costMicros` is `null` when the provider reported no price (a subscription, the customer's own key,
a custom endpoint), never `0`. `starterKind` says who started the run (`person`, `coworker`,
`schedule`, `webhook`, `checkin`, `job`, `api`), from the `starter_kind` and `starter_id` columns of
`runs` (system.db v9). On an older run it is read from the run's trigger or its session, or `null`
when nothing says it; `starterName` is the member's name for a `person`.

```json
{ "runs": [ { "id": "r1", "agentId": "nova", "status": "done", "startedAt": "2026-11-25T10:00:00.000Z", "finishedAt": "2026-11-25T10:01:00.000Z", "provider": "rerun", "model": "anthropic/claude-sonnet-4.5", "inputTokens": 1200, "outputTokens": 80, "costMicros": 30000, "starterKind": "person", "starterId": "user-1", "starterName": "Noa Levi" } ], "truncated": false }
```

### `GET /agents/:id/stats`

A time series for a chart. `dataset` and `metric` are required, `groupBy` defaults to `none`,
`range` to `7d` (`24h`, `7d`, `30d`, `90d`, `all`; hourly buckets on `24h`, daily otherwise).

| `dataset` | `metric` | `groupBy` |
| --- | --- | --- |
| `runs` | `count`, `totalTokens`, `inputTokens`, `outputTokens`, `cachedInputTokens`, `reasoningTokens`, `cost`, `avgDurationMs`, `errorCount`, `errorRate` | `model`, `status`, `triggerSource` |
| `runSteps` | `count`, `totalTokens`, `inputTokens`, `outputTokens`, `avgDurationMs` | `model`, `finishReason`, `stepNumber` |
| `toolCalls` | `count`, `errorCount`, `errorRate`, `avgDurationMs` | `toolName` |
| `sessions` | `count` | `source`, `status` |

`runs` also takes `status` (`all`, `done`, `error`, `cancelled`, `running`). Any other combination
answers `400 { "error": "invalid stats query" }`.

```json
{ "points": [ { "bucket": "2026-11-15", "group": "claude-sonnet-4-6", "value": 15400, "count": 7 } ] }
```

---

## Notifications

The engine pushes lifecycle events to the app it is linked to, at `POST $RERUN_HUB_BASE_URL/api/webhooks/engine`, authenticated with its own `RERUN_API_KEY`. There is no per-schedule webhook URL: everything goes to the app, which decides what to email or show. If either variable is unset nothing is sent.

Events (`src/runtime/notify.ts`):

- `agent.message.completed`: an interactive run finished, failed or was stopped, or a coworker called through `call_agent` answered.
- `agent.schedule.completed`: a scheduled run finished, failed or was stopped.
- `agent.trigger.completed`: a webhook-triggered run finished, failed or was stopped.
- `agent.session.created`: a session was opened by a schedule, a trigger or another coworker.
- `agent.notification`: the agent needs the user: it called `notify_user`, a human-in-the-loop tool paused the run, or it proposed a skill.
- `agent.schedule.created` · `agent.trigger.created`: an automation now exists, whoever made it.
- `box.connection.connected`: a connection got its credential. `message` is its provider (`claude`, `openai`…): the app takes the conversations a refusal of that provider stopped out of **To handle**.
- `box.vault.signed_out`: a Vault item lost its sign-in: its token was refused or expired with nothing to refresh it.

Payload (`content-type: application/json`):

```json
{
  "event": "agent.trigger.completed",
  "kind": "done",
  "agentId": "abc...",
  "sessionId": "...",
  "runId": "...",
  "message": "Trigger \"GitHub push\" completed",
  "metadata": { "source": "trigger", "status": "done", "triggerSlug": "github-push", "sourceName": "GitHub push", "stepCount": 4, "usage": {}, "provider": "anthropic", "model": "claude-sonnet-4-6", "costMicros": 0, "finalText": "..." },
  "title": null,
  "source": "trigger",
  "originAgentId": null,
  "timestamp": "..."
}
```

`kind` is one of `info` | `question` | `approval` | `connector` | `done` | `error`. The run events
carry `done` or `error`; `metadata.status` is `cancelled` for a run that was stopped, and
`metadata.error` holds the message of a failure. `agentId` is `null` for the engine-wide events
(`box.*`), and `sessionId` / `runId` / `metadata` may be `null`. Delivery is best-effort with a 5 s
timeout: a non-2xx response or a network error is logged and never affects the run. The app
validates `event` against a closed list, so adding one here means updating the app first.

### Agent notifications (`notify_user`)

An agent can notify its user out-of-band by calling the `notify_user` tool (the `notify` tool family, enabled by default). This is for something the user must see while they may not be watching the conversation: a result to review, a risk, a decision. The tool does **not** pause the run: it only delivers a message, then the agent keeps going. The end of a run and its errors are notified on their own, and questions go through `ask_user`.

```json
{
  "event": "agent.notification",
  "kind": "info",
  "agentId": "abc...",
  "sessionId": "...",
  "runId": "...",
  "message": "The supplier changed its prices: three quotes are now wrong.",
  "metadata": null,
  "timestamp": "..."
}
```

`notify_user` always sends `kind: "info"`, the one kind that outlives the run: the app flags the
conversation as needing an acknowledgement, and it stays flagged after the run completes until the
user marks it as read or sends the next message. The human-in-the-loop tools send `question`
(`ask_user`), `connector` (`suggest_service`, `request_secret`, `request_mcp_sign_in`) or `approval`
(`request_approval`, `request_takeover`, `request_spend`, `request_computer_access`, `request_feature`, and a skill proposal), with the tool's
`toolCallId`, `toolName` and `input` in `metadata`. When the tool is called with nothing configured,
it tells the agent the notification was not delivered.

---

## Vault

The workspace's shared accounts and keys. An item is signed in to (or filled in) once and attached to the
coworkers that use it, one by one or all at once with `sharedWithAll`. It lives in
`vault/<id>/`: `item.json` (what it is and who holds it), `.env` (its secrets, chmod 600) and
`tokens/<server>.json` (its OAuth tokens). Nothing of the Vault is copied into a coworker's folder
but the skills of the items it holds, which the engine writes into `skills/` and keeps in step.

At run time a coworker gets the MCP servers of its items before its own (an item wins over one of
its own servers of the same name), and their variables in its shell. A `${VAR}` in an item's server
resolves against that item's `.env` only, never another item's nor the coworker's. The Chief of
Staff holds no item; a delegate draws on the coworker it works for.

`GET /health` lists `vault` in `capabilities`. Every read answers names, never a value: `envKeys`
are the variables an item holds, `tokens` the servers holding an OAuth token.

Kinds: `service` (a catalog app, `slug` set), `mcp` (a custom MCP server), `secret` (variables only).
Statuses: `active`, `needs_auth`, `needs_config`.

`label` tells an account from the other ones of its app: the ordinal given to an extra account
(`Gmail 2`), or what its sign-in reported (an email, a workspace name), which every sign-in writes
again. `customLabel` (1 to 60 characters) is the name a person gave the account: only a `PATCH`
writes it, no sign-in touches it, and where both are set it is the one shown and the one the model
reads (`account Acme org`).

### `GET /vault`

`?agent=<id>` narrows the list to the items that coworker draws on, its own and the shared ones.

```json
{
  "items": [
    {
      "id": "v1x...",
      "kind": "service",
      "slug": "linear",
      "name": "Linear",
      "label": "ops@acme.test",
      "status": "active",
      "config": {},
      "mcpServers": [{ "name": "linear", "transport": "http", "url": "https://mcp.linear.app/mcp", "args": [], "env": {}, "headers": {} }],
      "skills": [{ "slug": "linear-usage", "name": "Linear", "description": "", "body": "..." }],
      "oauth": { "serverName": "linear", "url": "https://mcp.linear.app/mcp" },
      "agentIds": ["abc..."],
      "sharedWithAll": false,
      "createdBy": "user-uuid",
      "createdAt": "...",
      "updatedAt": "...",
      "envKeys": [],
      "tokens": ["linear"]
    }
  ]
}
```

### `POST /vault`

Create an item. `env` holds its secrets and is never returned. `agentIds` must name coworkers of the
engine. A paid app (`app` set) is never `sharedWithAll` (400).

```json
{ "kind": "secret", "name": "Stripe live key", "env": { "STRIPE_API_KEY": "sk_live_..." }, "agentIds": ["abc..."] }
```

Response `201`: the item, as in the list.

### `GET /vault/:id`

One item, as in the list. `404` when it does not exist.

### `PATCH /vault/:id`

Change anything but the kind, the attachments and the secrets: `slug`, `name`, `label`,
`customLabel`, `status`,
`authMethodId`, `config`, `mcpServers`, `skills`, `oauth`, `managed`, `composio`, `app`,
`sharedWithAll`. `null` removes an optional field. Answers the item.

### `PATCH /vault/:id/env`

`{ "set": { "KEY": "value" }, "remove": ["OTHER"] }`. Answers the names the item now holds:
`{ "keys": ["KEY"] }`.

### `POST /vault/:id/instance`

Only when `GET /health` lists `vault.instance`. Gives the account of an app (`kind: "service"`) an
instance of its own, so it can sit on a coworker beside another account of the same app:

```json
{
  "instanceId": "ab12cd",
  "label": "GetXAPI 2",
  "servers": { "getxapi": "getxapi-ab12cd" },
  "env": { "RERUN_SVC_GETXAPI_GETXAPI_KEY": "RERUN_SVC_GETXAPI_AB12CD_GETXAPI_KEY" }
}
```

`instanceId` is six lowercase letters or digits; `label`, `servers` and `env` are optional. The
engine renames the item's servers (old name to new name), its variables and every `${VAR}` of its
servers that reads them, the `serverName` of its `oauth`, `managed`, `composio` or `app`, and its
tokens, then records `instanceId` (and `label` when given). Values and tokens never leave the box.
A name the item does not hold is ignored. Answers the item.

`400` for an item that already has another instance or is not the account of an app, `409`
`vault_conflict` when the new names clash on a coworker, the item then left as it was. A call
stopped half way leaves an item that works: one stopped before the item took its instance is made
again, one stopped after is finished by the same call with the same `instanceId`, which is
otherwise a no-op.

### `PUT /vault/:id/agents/:agentId` · `DELETE /vault/:id/agents/:agentId`

Attach the item to a coworker, or detach it. Both answer the item and are idempotent.

### `PUT /vault/:id/tokens/:server` · `DELETE /vault/:id/tokens/:server`

Store the OAuth token of one of the item's servers (same body as `PUT /agents/:id/mcp/:name/token`),
or forget it. A token the server refuses to refresh puts the item back to `needs_auth` and sends
`box.vault.signed_out` to the app.

### `GET /vault/:id/mcp-servers/status`

Dials the item's remote servers with its own variables, whether a coworker holds it or not: the hub
calls it right after a key is stored, to refuse one the server turns away. `?name=<server>` narrows it,
as for an agent. A server the engine would have to start is left out. Same answer as
`GET /agents/:id/mcp-servers/status`; `404` for an unknown item.

### `GET /vault/:id/usage`

The coworkers that lose the item if it goes, for the UI to name them before a delete:
`{ "agentIds": ["abc..."] }`. For an item shared with everyone, every coworker of the engine.

### `DELETE /vault/:id`

Delete the item, its secrets and its tokens: `{ "deleted": "v1x...", "detached": ["abc..."] }`.

### Conflicts

A coworker never holds two items that set the same variable, carry a server under the same name or
a skill under the same slug: it would get one of them at random. A create, a change, an attachment
or a share that would do it answers `409`, naming each clash (`"*"` for two items shared with
everyone, which clash on every coworker, present and future):

```json
{
  "error": "This coworker already gets the variable LINEAR_API_KEY from another item of the Vault",
  "conflicts": [{ "agentId": "abc...", "itemId": "v2y...", "kind": "env", "name": "LINEAR_API_KEY" }]
}
```

### Archives and duplicates

`GET /agents/:id/archive` carries what a coworker holds from the Vault as its own (see
[the archive](#get-agentsidarchive)). `POST /agents/:id/duplicate` attaches the copy to every item
the source was attached to. `DELETE /agents/:id` detaches the coworker from every item.

---

## Quick smoke test

```bash
B=http://localhost:3000
# 1. a connection holding the provider key, then an agent on it
CID=$(curl -s -X POST $B/connections -H 'content-type: application/json' -d '{
  "name": "Anthropic", "provider": "anthropic", "models": ["claude-sonnet-4-6"],
  "keys": { "ANTHROPIC_API_KEY": "sk-ant-..." }
}' | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
AID=$(curl -s -X POST $B/agents -H 'content-type: application/json' -d '{
  "config": { "name": "Scout", "connectionId": "'$CID'", "provider": "anthropic", "model": "claude-sonnet-4-6" },
  "soul": "You are Scout, concise. Use your tools when asked."
}' | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

# 2. stream a chat that runs a tool
curl -N -X POST $B/agents/$AID/chat -H 'content-type: application/json' \
  -d '{"message":"Create notes.txt in your workspace with the text hello, then confirm."}'

# 3. memory + skills
curl -s -X POST $B/agents/$AID/memories -H 'content-type: application/json' -d '{"content":"User likes short answers.","kind":"preference"}'
curl -s -X POST $B/agents/$AID/memories/recall -H 'content-type: application/json' -d '{"query":"answer length"}'
curl -s $B/agents/$AID/skills
```
