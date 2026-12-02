# rerun-engine

A light, self-hostable engine for autonomous AI agents (coworkers). One process runs every coworker
of one workspace, each with its own personality, memory, skills, tools and variables, and exposes
all of it over HTTP. Built on the Vercel AI SDK.

It is file-first: you can open and read everything a coworker knows. SQLite (libSQL) files hold
only what needs a query or retrieval: transcripts, the memory index, run telemetry and the
coworkers' own tables.

For the whole picture see [docs/GUIDE.md](./docs/GUIDE.md); for the HTTP contract,
[docs/API.md](./docs/API.md).

## Quick start

```bash
pnpm install
pnpm build
node dist/cli/bin.js run
# or, in dev:
pnpm dev
```

The server listens on `127.0.0.1:3000` (`RERUN_HOST`, `RERUN_PORT`). Without `RERUN_API_KEY` it
answers without a key, so it only starts on this machine (`127.0.0.1`, `localhost` or `::1`): to
listen on another address, set a key. Health check:

```bash
curl localhost:3000/health
```

## What the data-dir holds

Everything lives under `RERUN_DATA_DIR` (default `~/.rerun`, `/data` in the Docker image):

```
rerun.db                    agent index (id, name, status), nothing else
data-version.json           the last step of the data-dir ladder this folder went through
last-update.json            what the last `rerun update` did, read back by /health
plan.json                   the workspace plan the app last pushed
brand.json                  the brand the machine runs under (name, color, icon), as the app last answered (Rerun until then)
engine.key, hub.json        a paired server's own API key and the app it paired with
update.log                  output of the self-updater
config.env                  environment file of the systemd unit (release layout)
agents/<id>/                one folder per coworker (below); agents/foreman/ is the Chief of Staff
connections/<id>/           an AI provider credential: connection.json, .env (0600), .codex/
connections/default.json    the connection and model a coworker with no pin of its own runs on
connections/backups.json    the models a run moves to, in order, when its subscription hits its limit
vault/<id>/                 the Vault: item.json, .env (0600), tokens/<server>.json
remote/computers.json       computers linked to the workspace, their settings and rules (0600)
shared/                     files every coworker reads and writes (shared_* tools, /shared/files)
shared-db/shared.db         SQL database every coworker shares (shared_db_* tools, /shared/data)
brain/<slug>.md             pages of the company brain, the source of truth
brain-db/brain.db           brain index: chunks and embeddings, links, proposals, revisions
brain-skills/<slug>/        skills of the Brain every coworker uses, beside .brain-skills.json (author, date)
mcp-packages/               MCP servers declared as `npx <package>`, installed once
mcp-credentials/            empty since the files of `${file:VAR}` moved to memory; removed at start
```

One coworker:

```
agents/<id>/
  SOUL.md                   personality / system prompt
  INSTALL.md                guided setup the coworker runs once on a new owner's account (optional)
  config.json               model, connection, tool families, MCP servers, self-improvement, setup state
  .env                      the coworker's own variables (0600, never returned by the API)
  workspace/                private root of the fs_* tools and working directory of the shell
                            (which is not confined to it); .rerun/services.json lists its apps,
                            .rerun/tool-results/ keeps whole the tool results cut at 40,000 chars
  skills/<slug>/SKILL.md    reusable procedures, with bundled files beside them
  memory/<id>.md            durable memories (markdown + frontmatter)
  schedules/<slug>.md       scheduled tasks (cron or one-shot)
  triggers/<slug>.md        webhook triggers
  mcp/<server>.json         OAuth tokens of its own MCP servers
  browser-profile/          its Chromium profile (never archived)
  data/system.db            sessions, messages (+ FTS), the memory index (vector + FTS), runs,
                            run steps, tool calls, compaction checkpoints, skill proposals,
                            the paid data calls behind table rows
  data/agent.db             its own SQL database (db_* tools, /agents/:id/data)
```

A script reaches the two SQL databases through `RERUN_AGENT_DB` and `RERUN_SHARED_DB`, and the
workspace through `RERUN_WORKSPACE`.

`system.db` and `agent.db` are binary SQLite files the engine keeps open. A tool that rewrites a file
by renaming a new one over it (`sed -i`, an editor, a restore) leaves the engine on the old one. The
next time the engine reaches the database:

- `system.db`, which only the engine writes, is written back from what the engine still holds, in WAL
  mode, and what replaced it is kept beside it as `system.db.replaced-<time>` (same for `-wal` and
  `-shm`). Only the latest replacement is kept.
- `agent.db`, which the coworker's scripts write too, is adopted when another whole database was moved
  over it (a backup, a rebuild renamed in place). It is written back the same way only when the file is
  gone or is no longer a whole SQLite database.

At start, a coworker whose `system.db` cannot be read is logged and left out, without stopping the
others.

## Sealed credentials

The credentials the engine reads itself can be sealed on disk (AES-256-GCM): the `.env` of each
connection, Vault item and coworker, the Vault's `tokens/<server>.json` and the coworkers'
`mcp/<server>.json`. `listSecretFiles()` (`src/secrets/paths.ts`) is the one list of them. A sealed
`.env` holds a single line `RERUN_SEALED_V1=<key id>:<payload>`, a sealed JSON file
`rerun-sealed:v1:<key id>:<payload>`; a file without either is in clear and reads as it always did.
Not sealed, on purpose: what another program reads (`connections/<id>/.codex/auth.json`, the browser
profile), the literal values of a `config.json` or an `item.json`, the tokens of triggers, `config.env`
and `engine.key`.

The key never touches the disk. At start, `rerun run` asks the app once (`GET /api/engines/data-key`,
10 s at most) with its `RERUN_API_KEY`; the app derives the key of its workspace from
`ENGINE_DATA_SEAL_KEY`. Then the engine is in one of three states, on `/health` as `secrets`:

- `plain`: no key (no app, an app without `ENGINE_DATA_SEAL_KEY`, a box not linked yet) and nothing
  sealed. Everything reads and writes in clear. The engine asks again every minute.
- `ready`: the key is in memory.
- `locked`: something is sealed and no key opens it. The engine starts anyway and serves `/health`;
  every route that needs a credential answers `503` with `code: "secrets_locked"`, and
  `reconcileConnections`, `reconcileVault` and the scheduler wait. It asks again every 5 s, up to every
  minute; once the key comes, they run and the caches are read again. It never exits for a missing key.

Every read goes through `src/secrets/files.ts`: a sealed file without its key throws
`SealedSecretError`, never an empty content, so a read-modify-write can never wipe it. This release
reads sealed files and writes in clear.

`migrate`, `restore-finalize`, `doctor`, `agent` and `mcp` ask the app for the key for 5 s, then go on
without it. `rerun unseal` (engine stopped) puts every sealed file back in clear, before going back to
an engine that cannot read them or moving the data-dir to another workspace; `--forget` gives up what
no key the app hands opens. It gives up nothing until the app has answered: while the app is out of
reach, refuses this engine, or links it to no workspace yet, the sealed files stay as they are and the
command exits 1. A data-dir step that reads a credential must expect to run without its key.

`RERUN_SEALED_V1` is a name the engine keeps for itself: a variable of that name is refused (`400`) in
the keys of a coworker, a connection or a Vault item, since its line would read back as a sealed file.

## Data-dir migrations

A data-dir can come back from an archive taken weeks earlier and boot on today's engine, so it carries
its own version and every change to its layout is a numbered step in a ladder:

- `src/datadir/migrations.ts`: the data-dir ladder (files, folders, `rerun.db`). The version reached
  is written to `RERUN_DATA_DIR/data-version.json` after each step; a folder without it is v0.
- `SYSTEM_DB_MIGRATIONS` (`src/db/systemDb.ts`), `SHARED_DB_MIGRATIONS` (`src/db/sharedDb.ts`) and
  `BRAIN_DB_MIGRATIONS` (`src/db/brainDb.ts`): one ladder per SQLite file, versioned with
  `PRAGMA user_version`, applied when the file is opened. `agent.db` is the coworker's own and has
  no ladder.
- Every-boot reconcilers (`ensureAgentsIndex`, `reconcileConnections`, `ensureForeman`,
  `reconcileVault`) are not steps: they bring the folder in line with today's code, whatever its history.
  With the credentials sealed and no key (see [Sealed credentials](#sealed-credentials)),
  `reconcileConnections` and `reconcileVault` wait for it.

Rules:

1. Any change to what lives on disk is a new step at the end of its ladder.
2. A shipped step is never edited nor removed. The registry snapshots in `src/datadir/ladder.test.ts`
   and `src/db/ladder.test.ts`, and the per-version `system.db` schema snapshot, fail when one is.
3. A step must be re-runnable (a crash between the step and the version write replays it) and must
   not break the engine still running beside it: `rerun update` migrates before the restart. Add
   first, remove in a later step. One exception so far: `brain.db` step 4 and `system.db` step 12
   drop the vector indexes, and an older engine that opens those files (a `rerun rollback`) finds
   no index, so its Brain search and memory recall fall back to keywords only.
4. A step ships with a test that starts from the previous version.

An engine older than the data-dir it finds leaves it untouched and boots; `/health` reports
`dataVersion` against `dataVersionTarget` and `GET /doctor` says what is wrong, read-only.

## CLI

```
rerun run                       Start the API server (prepares the data-dir first)
rerun migrate                   Run the data-dir migration ladder
rerun restore-finalize          Migrate a restored data-dir and skip the schedules it slept through
rerun agent create --name X     Create an agent (--provider, --model, --key KEY=VALUE)
rerun agent list                List agents
rerun agent delete <id>         Delete an agent
rerun skill list <agentId>      List an agent's skills
rerun schedule list <agentId>   List an agent's scheduled tasks
rerun mcp login <id> <server>   Sign in to an OAuth MCP server of an agent
rerun mcp status <agentId>      Check an agent's MCP server connections
rerun mcp logout <id> <server>  Clear a stored MCP token
rerun doctor                    Check the data-dir without changing it (exits 1 on a failure)
rerun unseal [--forget]         Put the sealed credentials back in clear (engine stopped)
rerun update [--no-restart]     Pull, rebuild, migrate and restart the service (git checkout)
rerun update --artifact <url> --sha256 <hex> --commit <sha>
                                Install a prebuilt release, migrate and restart the service
rerun rollback                  Go back to the previous release and restart the service (kept
                                for 5 minutes after an update, then removed)
rerun install-layout            Write the launcher and the systemd units for the release layout
rerun install-browser           Install Chromium for the browser tool
rerun install-desktop           Install the window manager and VNC server behind the screen
rerun install-pip               Install pip, so the coworkers can add the Python libraries they need
rerun update-cli-tools          Install the Codex CLI this release pins
rerun start | stop | restart    Control the systemd service
rerun status                    Show the service status
rerun logs [--no-follow]        Tail the service logs
```

The files a `${file:VAR}` of an MCP server points at (0600, per coworker and per Vault item, written
again at each launch) live in memory: `$RUNTIME_DIRECTORY/mcp-credentials` under the systemd unit
(`RuntimeDirectory=`), else `/dev/shm/rerun-<uid>-<hash of the data-dir>/mcp-credentials`, else the
data-dir on a machine without `/dev/shm`. Emptied at each start. A command run from a shell beside the
service (`rerun mcp status`) has no runtime directory and writes under `/dev/shm`: the service empties
that folder too at its next start, for a command run under its own user.

`rerun run` also installs a missing Chromium, desktop packages, pip or Codex CLI in the background.

## HTTP API

All routes except `/health` require `Authorization: Bearer $RERUN_API_KEY` when `RERUN_API_KEY` is
set. The full contract, with bodies and errors, is in [docs/API.md](./docs/API.md).

```
GET    /health                               liveness, capabilities, data-dir version
GET    /resources                            what the machine has left, and the coworkers holding the most memory
GET    /doctor                               read-only data-dir checks
POST   /update                               self-update (git or prebuilt artifact)
GET    /tools                                tool families and their tools

GET|POST /connections   PUT|DELETE /connections/default   POST /connections/probe
PATCH|DELETE /connections/:id   PATCH /connections/:id/keys   GET /connections/:id/usage

GET|POST /vault   GET|PATCH|DELETE /vault/:id   PATCH /vault/:id/env   GET /vault/:id/usage
GET /vault/:id/mcp-servers/status
POST /vault/:id/instance
PUT|DELETE /vault/:id/agents/:agentId   PUT|DELETE /vault/:id/tokens/:server

GET|POST /agents   POST /agents/import   GET|PATCH|DELETE /agents/:id   GET /agents/:id/tools
GET|PATCH /agents/:id/keys   PATCH /agents/:id/mcp-servers   GET /agents/:id/mcp-servers/status
PUT|DELETE /agents/:id/mcp/:name/token   POST /agents/:id/duplicate   POST /agents/:id/automations/activate
GET /agents/:id/archive   GET /agents/:id/archive/plan

POST   /agents/:id/chat                      stream a run (AI SDK UI message stream)
POST   /agents/:id/side-question             answer a quick question beside a conversation, outside it
GET    /agents/:id/sessions   /sessions/:sid   /sessions/:sid/messages
DELETE /agents/:id/sessions/:sid/messages/:mid
GET    /agents/:id/runs   /runs/:rid   /runs/:rid/stream   /runs/:rid/steps   /runs/:rid/tools
POST   /agents/:id/runs/:rid/cancel   /runs/:rid/tasks/:taskId/cancel
GET    /agents/:id/usage   /agents/:id/stats
GET    /usage/runs                           every run of every agent, for the usage dashboard

GET|POST|DELETE /agents/:id/memories   POST /memories/recall   DELETE /memories/:memoryId
GET|POST /agents/:id/skills   POST /skills/import   GET|PATCH|DELETE /skills/:slug   GET /skills/:slug/archive
GET /agents/:id/skill-proposals?session=   POST /skill-proposals/:pid/accept   /:pid/dismiss
GET|POST /agents/:id/schedules   GET|PATCH|DELETE /schedules/:slug   POST /schedules/:slug/run
GET|POST /agents/:id/triggers   GET|PATCH|DELETE /triggers/:slug   POST /triggers/:slug/rotate   /:slug/fire

files   /agents/:id/files   /shared/files   /agents/:id/skills/:slug/files
        GET / /read /raw   PUT / /raw   POST /raw /move /dir   DELETE /
data    /agents/:id/data   /shared/data
        GET /tables[?counts=1]   POST /query /execute /sources   GET|DELETE /tables/:name
        GET|POST /tables/:name/rows   PATCH /tables/:name/rows/:rowid   ...

GET    /brain/pages   GET|PUT|DELETE /brain/pages/:slug   ...   GET /brain/proposals   POST /brain/seed
GET|POST /brain/skills   GET|PATCH|DELETE /brain/skills/:slug   POST /brain/skills/share
GET    /desktop   POST /agents/:id/desktop/session /apps /takeover   DELETE /agents/:id/desktop/takeover
GET    /desktop/ws?ticket=…                  VNC WebSocket (ticket, no bearer)
GET    /remote/computers   PUT|DELETE /remote/computers/:id   POST /remote/computers/:id/rules
GET    /remote/ws?ticket=…                   a linked computer's socket (ticket, no bearer)
```

Create a connection, then an agent that runs on it:

```bash
curl -X POST localhost:3000/connections -H 'content-type: application/json' -d '{
  "name": "Anthropic", "provider": "anthropic", "models": ["claude-sonnet-4-6"],
  "keys": { "ANTHROPIC_API_KEY": "sk-ant-..." }
}'
curl -X POST localhost:3000/agents -H 'content-type: application/json' -d '{
  "config": { "name": "Scout", "connectionId": "<connection id>", "provider": "anthropic", "model": "claude-sonnet-4-6" },
  "soul": "You are Scout, a curious researcher."
}'
```

## Tools and self-improvement

Each coworker gets a tool set gated by the `tools` flags of its `config.json`, one flag per family:
files of its own workspace and of the shared space, shell, web, memory, its own and the shared SQL
database, the company brain, skills, schedules, triggers, `delegate_tasks` (ephemeral sub-coworkers,
up to four in parallel), calling another coworker, reading the team, the browser and its own
screen, vision, notifications, the Rerun hub catalog, paid data, cards and the human-in-the-loop
questions. The full table is in [docs/GUIDE.md](./docs/GUIDE.md#8-tools); `GET /tools` lists them
live. The families few runs use (schedules, triggers, self-improvement, the hub catalog, paid data)
are not sent to the model on every step: it finds them with `tool_search` and runs them with
`tool_call` ([docs/GUIDE.md](./docs/GUIDE.md#tools-on-demand)).

With `selfImprovement.enabled`, a coworker can also rewrite its soul, set its answer length,
install packages and register MCP servers, and after each run a curator can keep a durable memory
(`autoMemory`). Skills are written by the coworker with its skill tools, or offered with
`skill_propose` for the user to accept or dismiss.

The shell runs in the coworker's workspace behind a command-policy denylist. Run the engine in its
own container (see the Dockerfile) so arbitrary shell stays contained.

## Memory recall

`memory_recall` embeds the query (OpenAI `text-embedding-3-small`, 1536 dims), compares it with the
embedding of every memory of the coworker (cosine, exact, no vector index) and merges that with FTS5
keyword search. The engine holds no embedding key: it POSTs the text to the app's `/api/embed`
endpoint (reached at `RERUN_HUB_BASE_URL`, authenticated with `RERUN_API_KEY`), which owns the
provider key. Without a reachable app, recall falls back to FTS
only.

Every turn also recalls on its own, with the message it was sent, before the model is called. That
recall waits one second at most for the embedding (five for `memory_recall` and for a memory being
written), then goes on by keyword. The app starts that embedding as the message reaches it, so the
engine's request usually joins one already under way.

## Deployment

The engine runs in Docker, one container per workspace, next to the app or on a machine of its own.
Build it from the repository root:

```bash
docker build -f apps/engine/Dockerfile -t rerun-engine .
docker run -d -p 127.0.0.1:3000:3000 -v rerun-engine:/data --shm-size 2g \
  -e RERUN_API_KEY=<key> -e RERUN_HUB_BASE_URL=<app url> rerun-engine
```

The image carries Chromium, the desktop packages and the Codex CLI. Its data-dir is `/data`: the
databases and every file of every coworker. Updates are a new image; the data-dir migrates itself
on start.

The app attaches it to a workspace: the first one gets the engine of `docker-compose.yml`, any
other is paired from Servers, in the workspace menu (see https://docs.rerun.build/self-host/servers).

### The engine and what its coworkers start

Under systemd (the release layout, `rerun install-layout`), the unit carries `Delegate=cpu memory
pids` and the engine splits its cgroup in two at boot: `engine/` holds the engine alone
(`cpu.weight` 1000), `work/` everything its coworkers start: CLIs, shell commands, browsers, MCP
servers. A sweep every second moves each new process from `engine/` to
`work/`, and its children follow. `work/` gets `memory.max` = the machine's RAM minus 1.25 GiB,
`memory.swap.max` 512 MiB, `pids.max` 16384 and `cpu.weight` 100: when the machine saturates, the
engine keeps 90% of a CPU and answers `/health`, and a command that fills the memory is killed
alone at the ceiling. There is no `memory.high`: past it the kernel throttles a process without
ever killing it. Nor a `memory.low` on `engine/`: the kernel caps it by the `memory.low` of the
service and of `system.slice`, which have none, so the ceiling of `work/` is what keeps the engine
its memory.

`work/` has two halves. `interactive/` (`cpu.weight` 100) holds what a run started by a person in
the chat runs and what someone watches (the virtual display the browsers draw on, the desktop and
its VNC server, the browser of a takeover), `background/` (`cpu.weight` 20) the rest: routines,
check-ins, triggers, a coworker called by another, scripts, MCP servers and the engine's own
installs. The engine writes `RERUN_RUN_CLASS=interactive` in the environment of what it starts for a
person's run or for someone watching, and the sweep reads it; a process without it goes to `background/`, where it also gets an `oom_score_adj` of 200.
When the machine saturates, a person who writes keeps the hand and the routines slow down without
stopping; at the memory ceiling the kernel kills Chromium's tabs first (300 and more), then the
commands of the routines, then those of a person's run. No run waits nor is refused.

Without a delegated cgroup v2 (Docker, macOS, systemd older than the unit) the engine logs
`coworker processes share the engine cgroup` once and runs as before.

Every 5 s the engine samples what the machine has left (memory, processor pressure, the free space
of the data-dir) and `/health` answers from that sample (`resources`, see `docs/API.md`), without
the coworkers that hold the most memory: `/health` asks for no key, so `GET /resources` names them. The memory
in use is `memory.current` of `work/` less the page cache of the files its processes read and wrote
(`file` minus `shmem` of `memory.stat`), which the kernel gives back when they need it. A shell
command the kernel kills for memory tells the coworker so, a turn on a subscription CLI during which
the kernel killed a command ends on a note saying why, and no new browser opens while the memory is
full. A run whose wait for a model times out while the last sample shows the processors or the memory
`tight` or `full` says the machine was too busy; on a machine at rest the timeout stays the
provider's.

On a box or an image (never a checkout), the engine also looks after the disk. It keeps a 512 MiB
`reserve` file beside the code (`/opt/rerun/reserve`, outside the data-dir, so never archived), taken
with `fallocate` once 2.75 GiB are free. Under 2 GiB free (`tight`) it empties the caches the
coworkers' installs leave in the service user's home (`~/.cache/pip`, `~/.npm/_cacache`,
`~/.cache/yarn`) and apt's `.deb` files, at most once an hour; under 500 MiB (`full`) it gives the
reserve back and empties the rest of `~/.npm`, `~/.cache/uv` and what Hugging Face downloaded
(`hub`, `datasets` and `xet` of `~/.cache/huggingface`, never the `token` beside them) too: what
`npx` and `uvx` run from goes only then. It never touches the data-dir. What it freed shows in
`resources.disk.cleanedMb`. A write that fails for want of space (`SQLITE_FULL`, `ENOSPC`) while the
disk is `tight` or `full` answers 507 with `code: "disk_full"` instead of a 500, a run that fails on
it says the disk is full, and a shell command that hits it tells the coworker. An `ENOSPC` on a disk
with room (the inotify watches, a full `/tmp`) is left as it was said.

### Securing a public deployment

- **API key.** Always set `RERUN_API_KEY` (a paired server generates its own). Without it the API is
  open, so the engine refuses to start on any address but `127.0.0.1`, `localhost` or `::1`.
- **TLS.** Don't expose port 3000 in clear. Put a reverse proxy in front for HTTPS (with Caddy, a
  single `reverse_proxy localhost:3000` block with automatic certificates) and keep the port
  reachable from the machine only. Inside Docker, leave `RERUN_HOST` at `0.0.0.0` (a container bound
  to `127.0.0.1` answers nobody) and publish the port on the loopback instead:
  `-p 127.0.0.1:3000:3000`. Outside Docker, `RERUN_HOST` is `127.0.0.1` already.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `RERUN_DATA_DIR` | `~/.rerun` (`/data` in the image) | Root of the data-dir |
| `RERUN_PORT` | `3000` | HTTP port |
| `RERUN_HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address. Any other address than `127.0.0.1`, `localhost` or `::1` needs `RERUN_API_KEY` |
| `RERUN_API_KEY` | _unset_ | Bearer token for the API (open if unset, on this machine only); also authenticates the engine to the app (embeddings, notifications, hub tools) |
| `RERUN_HUB_BASE_URL` | _unset_ | Base URL of the app, for embeddings, notifications and the hub tools |
| `RERUN_LOG_LEVEL` | `info` | pino log level (`fatal`, `error`, `warn`, `info`, `debug`, `trace`) |
| `RERUN_CODEX_PATH` | _unset_ (`/usr/local/bin/codex` in the image) | Absolute path to the Codex CLI, when it is not on the service user's `PATH` |
| `RERUN_DESKTOP` | _unset_ | `off` keeps the screen and the computer tools shut on this engine |
| `RERUN_REMOTE_COMPUTERS` | _unset_ | `off` refuses linked computers on this engine: no `/remote/*`, no `remote_*` tools |
| `RERUN_FOREMAN_CHECKINS` | _unset_ | `off` stops every check-in of the Chief of Staff on this engine, whatever its own switch says |
| `RERUN_PAIR_TOKEN` | _unset_ | One-time token from the Servers page: the engine pairs itself with the app at `RERUN_HUB_URL` |
| `RERUN_HUB_URL` | _unset_ | Address of the app to pair with, together with `RERUN_PAIR_TOKEN` |
| `RERUN_PUBLIC_URL` | _unset_ | Address the app should reach this engine at, sent when pairing |
| `RERUN_SERVICE` | `rerun` | Name of the systemd service the CLI controls |
| `RERUN_SERVICE_USER` | current user | User the systemd unit of `rerun install-layout` runs as |
