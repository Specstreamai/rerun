# rerun-engine: complete guide

This document explains the whole project: what it is, how it is built, how data is stored, how to run it, and how every part (agents, the run loop, tools, skills, memory, self-improvement) works together. For the exact HTTP contract see [API.md](./API.md).

---

## 1. What it is

`rerun-engine` is a small, self-hostable server that runs **autonomous AI agents** (coworkers). One engine serves one workspace: a single process manages **every coworker of that workspace** and exposes everything over HTTP. There is no UI here on purpose: the Rerun app (`apps/ui`, "the hub" in the code) is the front end.

Each coworker is self-contained: its own personality, memory, skills, enabled tools and variables. The AI provider credentials are held once by the engine as **connections**, and each coworker points at one. You start the server once (`rerun run`), then create coworkers and talk to them over the API.

It is built on the **Vercel AI SDK** (`ai` + `@ai-sdk/*`), and drives the Claude Code and Codex CLIs for the subscription providers.

### Design principles

- **File-first.** Everything a coworker "is" lives in real files on disk you can open and read: personality, config, variables, skills, memories, schedules, workspace. The databases hold only what needs queries or retrieval.
- **One server, many coworkers.** Coworkers are addressed by URL (`/agents/:id/...`), not by separate ports or processes.
- **Self-improving.** Coworkers write their own memories, propose their own skills, install tools and register MCP servers, so they get better over time.
- **Contained.** The file tools are jailed to a root; the shell runs in the coworker's workspace but is not confined to it. Run the whole engine in a container so anything a coworker does stays inside it.

---

## 2. Architecture at a glance

```
HTTP (Hono)
  └── /agents/:id/{chat,sessions,runs,memories,skills,schedules,triggers,files,data,...}
      /connections  /vault  /shared/{files,data}  /brain  /desktop  /remote
        │
        ▼
  Agent registry  ──reads──►  agents/<id>/   (files = source of truth)
        │                        SOUL.md, config.json, .env,
        ▼                        workspace/, skills/, memory/, schedules/, triggers/
  Run loop (AI SDK streamText, or a CLI)   ◄── HTTP chat, scheduler (cron), trigger, another coworker
        │  multi-step tool calling, no step cap
        ├── tools: the families of section 8, plus MCP servers (its own and the Vault's)
        ├── persists transcript + telemetry ──►  agents/<id>/data/system.db
        ├── memory recall/write  ──►  memory/*.md + system.db (vector + FTS index)
        └── curator (after run)  ──►  a durable memory
        │
        ▼
  Notifications ──► POST <app>/api/webhooks/engine

  Scheduler (every 30 s)  ──reads──►  agents/<id>/schedules/<slug>.md
        └── due task ──► fresh session ──► same run loop
```

---

## 3. Storage layout

Everything lives under `RERUN_DATA_DIR` (default `~/.rerun`, `/data` in the Docker image):

```
<data-dir>/
  rerun.db                      agent index only (id, name, status)
  data-version.json             data-dir migration ladder version
  last-update.json              what the last `rerun update` did
  plan.json                     the workspace plan the app last pushed
  brand.json                    the brand the machine runs under (name, color, icon), as the app last answered (Rerun until then)
  engine.key, hub.json          a paired server's key and the app it paired with
  connections/
    <id>/connection.json        provider, name, models, base URL
    <id>/.env                   the credential (chmod 600, never returned)
    <id>/.codex/                Codex state, shared by the coworkers on that connection
    default.json                the engine default connection and model
  vault/<id>/                   Vault items: item.json, .env, tokens/<server>.json
  shared/                       files every coworker can read and write (shared_* tools)
  shared-db/shared.db           SQL database every coworker shares (shared_db_* tools)
  brain/<slug>.md               company brain pages
  brain-db/brain.db             brain index, proposals and revisions
  mcp-packages/                 MCP servers declared as `npx <package>`, installed once
  agents/
    foreman/                    the Chief of Staff, rewritten from code at every boot
    <agentId>/
      SOUL.md                   personality / system prompt
      INSTALL.md                guided setup replayed once on a new owner's account (optional)
      config.json               AgentConfig (model, tools, MCP, self-improvement, setup)
      .env                      the coworker's own variables (chmod 600, never returned)
      workspace/                private root of the fs_* tools and working directory of the shell
      skills/<slug>/SKILL.md    a reusable procedure (frontmatter + markdown) and its files
      schedules/<slug>.md       a scheduled task (cron/one-shot frontmatter + prompt)
      triggers/<slug>.md        a webhook trigger (frontmatter + prompt, holds its token)
      memory/<memId>.md         a durable memory (frontmatter + markdown)
      mcp/<server>.json         OAuth tokens of its own MCP servers
      browser-profile/          its Chromium profile
      data/system.db            the engine's records about this coworker (below)
      data/agent.db             its own SQL database (db_* tools)
```

Two filesystems coexist: each coworker's private `workspace/` (the `filesystem` / `fs_*` tools), and the global `shared/` space (the `shared` / `shared_*` tools) that every coworker can read and write to hand files to each other.

Two SQL databases a coworker writes coexist the same way: its private `data/agent.db` (the `db` / `db_*` tools), and the engine-wide `shared-db/shared.db` (the `sharedDb` / `shared_db_*` tools). The shared file sits outside `shared/` on purpose, so no file tool can truncate it. A script reaches them through `RERUN_AGENT_DB` and `RERUN_SHARED_DB`.

### Which database holds what

| File | Holds |
| --- | --- |
| `rerun.db` | the `agents` index (id, name, status), for fast listing |
| `agents/<id>/data/system.db` | `sessions`, `messages` (+ `messages_fts`), `memories` (embedding + FTS, each row points to its `.md`), `runs`, `run_steps`, `tool_calls`, `compaction_checkpoints`, `skill_proposals`, and the paid data calls behind table rows |
| `agents/<id>/data/agent.db` | the coworker's own tables, plus the saved table views |
| `shared-db/shared.db` | the tables every coworker shares, who created each, and the saved views |
| `brain-db/brain.db` | `brain_pages`, `brain_chunks` (embeddings), `brain_links`, `brain_proposals`, `brain_revisions`, `brain_files` (tags, creator and Box of the shared folder's files), `brain_agent_boxes` (the Box of each coworker, sent by the app); pages, chunks and links are rebuilt from `brain/*.md` |

Skills, schedules, triggers and the canonical memory text are **not** in a database: they are the `.md` files. The `memories` table is an index that makes those files searchable.

`system.db`, `shared.db` and `brain.db` each carry their own migration ladder; the data-dir carries one more (see the README).

---

## 4. Install and run

```bash
pnpm install
pnpm build                 # compiles to dist/
node dist/cli/bin.js run   # starts the server (prepares the data-dir first)
# during development:
pnpm dev                   # tsx watch, same as `rerun run`
```

Check it:

```bash
curl localhost:3000/health
```

```json
{
  "status": "ok",
  "activeAgents": 0,
  "activeRuns": 0,
  "claimedSessions": 0,
  "desktopViewers": 0,
  "capabilities": ["files.stream", "foreman.files", "foreman.coworker", "schedules.rename", "update.artifact", "connections.opencode", "connections.custom", "vault", "vault.rename", "vault.instance", "foreman.vault", "foreman.agent", "desktop"],
  "commit": "e70322d",
  "startedAt": "2026-11-16T09:12:03.512Z",
  "layout": "monorepo",
  "lastUpdate": null,
  "dataVersion": 6,
  "dataVersionTarget": 6
}
```

### The CLI (`rerun`)

After `pnpm build`, the `rerun` bin is `dist/cli/bin.js`:

```
rerun run                       Start the API server
rerun migrate                   Run the data-dir migration ladder
rerun restore-finalize          Migrate a restored data-dir, skip the schedules it slept through
rerun agent create --name X     Create an agent  (--provider, --model, --key KEY=VALUE)
rerun agent list                List agents
rerun agent delete <id>         Delete an agent and its files
rerun skill list <agentId>      List an agent's skills
rerun schedule list <agentId>   List an agent's scheduled tasks
rerun mcp login <id> <server>   Sign in to an OAuth MCP server
rerun mcp status <agentId>      Check MCP server connections
rerun mcp logout <id> <server>  Clear a stored MCP token
rerun doctor                    Check the data-dir without changing it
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

`rerun doctor` is the fastest way to confirm a machine is healthy. It runs the same read-only checks as `GET /doctor` and exits with code 1 when one fails:

```
data dir: /home/rerun/.rerun ok
api key: set
embed: via UI (https://app.example.com)
ok   data-version: v6
ok   index: 2 agent(s)
ok   agents-on-disk
ok   system-db
ok   connections: 2 connection(s)
ok   vault: 1 item(s)
ok   secrets: ready, 14 sealed file(s)
ok   shared-db: not created yet
vector support: yes
```

A failed check reads `FAIL <name>: <what is wrong>`, for example `FAIL agents-on-disk: folder without an index row: a2`.

`secrets` fails only when the app refuses this engine its key, or hands one that opens none of the sealed files (a data-dir moved to another workspace). Sealed credentials without any key, on a machine the app does not know, pass: the data-dir is intact and opens once its engine is linked again. `rerun unseal` puts every sealed file back in clear with the key the app hands, the engine stopped; `rerun unseal --forget` gives up what no key opens, so those credentials are entered anew. It gives up nothing until the app has answered: with the app out of reach, an engine it refuses or one it links to no workspace yet, the files stay sealed and the command exits 1.

---

## 5. Configuration

Instance-level variables are parsed and validated at startup (`src/config/env.ts`): `RERUN_DATA_DIR`, `RERUN_PORT`, `RERUN_HOST`, `RERUN_API_KEY`, `RERUN_HUB_BASE_URL`, `RERUN_LOG_LEVEL`, `RERUN_CODEX_PATH` and `RERUN_DESKTOP`. Pairing (`RERUN_PAIR_TOKEN`, `RERUN_HUB_URL`, `RERUN_PUBLIC_URL`) and the service CLI (`RERUN_SERVICE`, `RERUN_SERVICE_USER`) read a few more. The table with defaults is in the [README](../README.md#configuration).

Provider credentials (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, a Claude or ChatGPT subscription, ...) are **not** environment variables of the engine: they live on connections (`POST /connections`), and each coworker points at one through `config.connectionId`.

---

## 6. Agents

### The agent model (`config.json`)

Trimmed to the fields you set most often (`src/agents/types.ts` re-exports the full schema from `@rerun/contracts`):

```json
{
  "name": "scout",
  "displayName": "Scout",
  "kind": "user",
  "enabled": true,
  "description": "",
  "connectionId": "abc...",
  "provider": "anthropic",
  "model": "claude-sonnet-4-6",
  "verbosity": "normal",
  "language": null,
  "timezone": null,
  "tools": { "filesystem": true, "shell": true, "web": true, "browser": true, "computer": true, "...": true },
  "mcpServers": [],
  "selfImprovement": { "enabled": true, "allowToolInstall": true, "allowSoulEdit": true, "autoMemory": true },
  "setup": { "required": null, "completedAt": null }
}
```

- `provider` is one of `rerun`, `anthropic`, `claude`, `codex`, `openai`, `google`, `openrouter`, `opencode`, `custom`, `grok` (`providerSchema` in `packages/contracts/src/agent.ts`). The credential lives on the connection the agent points at (`connectionId`), see Connections in `API.md`. `model: null` follows the engine default.
- `language` and `timezone` come from the workspace (the hub writes them). `timezone` is an IANA zone (`Asia/Kolkata`): the agent gives dates and hours in it, and a routine it creates without a zone runs in it. `null` keeps everything in UTC.
- `tools` switches whole tool families on or off; every flag defaults to `true`.
- `selfImprovement` controls the curator and whether the agent may install tools, register MCP servers and rewrite its soul.
- `enabled: false` switches a coworker off: it keeps everything and stops running (no chat, no schedule, no call).

### Creating an agent

Via API, once a connection exists:

```bash
curl -X POST localhost:3000/agents -H 'content-type: application/json' -d '{
  "config": { "name": "Scout", "connectionId": "<connection id>", "provider": "anthropic", "model": "claude-sonnet-4-6" },
  "soul": "You are Scout, a concise research assistant.",
  "keys": { "SERP_API_KEY": "..." }
}'
```

Only `config.name` is required. `soul` becomes `SOUL.md`, and an optional `install` becomes `INSTALL.md`, the setup the agent walks a new owner through when `config.setup.required` is true. `keys` are the agent's own variables (MCP servers, shell scripts), written to `.env`. Vector memory recall is enabled automatically when the engine can reach the app's `/api/embed` (set `RERUN_HUB_BASE_URL` + `RERUN_API_KEY`); no per-agent embedding key is needed.

Via CLI:

```bash
rerun agent create --name Scout --provider anthropic --model claude-sonnet-4-6
```

### The Chief of Staff

Every engine carries one built-in agent, the Chief of Staff (`kind: "foreman"`, id `foreman` in the code). Its configuration is rewritten from code at every boot (`ensureForeman`, `src/agents/foreman.ts`), keeping every setting a person gave it (its model, the MCP servers connected to it, its response length, its tool switches, its check-in settings, whether paid data asks before spending) and rewriting only what the engine owns (`FOREMAN_OWNED_FIELDS`: its name, display name, description, kind, self-improvement, and that it is enabled, lasting and set up; its soul, a file beside it; and the tools its kind locks on), and it is never listed in the agent index. Like any coworker it keeps a memory, skills (which it proposes with `skill_propose`), routines, webhook triggers, a database and the Vault items attached to it or shared with everyone: those are files beside its configuration, which a boot never touches. It cannot rewrite its soul, install packages or register an MCP server itself. It holds every tool family a coworker holds, switched on by default (the brain, which it writes rather than proposes to, is the one that works differently, and of the `hub` family it keeps the catalog and the publishing of its files, its docs search being the one of its brief), and on the workspace the tools the app hands it with each chat request (`foreman` in the body of `POST /agents/foreman/chat`). Those are named apart from the engine's: the app's tools that reach a coworker's database are `coworker_db_query` and `coworker_db_execute`, beside its own `db_query` and `db_execute`. A routine or a webhook run of its own runs without those workspace tools: nobody is talking to it, so the app signed nothing. It also wakes on its own for check-ins (`src/checkins/`): a hidden run that reads the workspace and only suggests, on a brief the app hands it for that purpose, with a fixed list of tools that read (`CHECKIN_TOOL_NAMES` in `src/tools/registry.ts`). See the Check-ins section of `docs/API.md`. Over HTTP it answers every route of a coworker except what its kind does not do (`AGENT_KIND_POLICY.foreman` in `@rerun/contracts`): deleting, duplicating, exporting or installing it, rewriting what the engine owns, or switching off a tool its kind locks answer `403`.

### The system prompt

On each run the system prompt is assembled (`src/agents/systemPrompt.ts`) from: the agent's `SOUL.md`, a compact **index of its skills**, the **most relevant memories** for the incoming message, and operating notes for the tools it has. Full skill bodies are loaded only when the agent calls `skill_read`, which keeps the context small. An agent whose guided setup is still pending also gets a `setup` section and the `install_complete` tool, both of which disappear the moment it closes its installation.

The product is named in it by the brand of the workspace (`src/brand/brand.ts`). The engine asks the app
for it with its key (`GET {RERUN_HUB_BASE_URL}/api/engines/brand`), at most once a minute, as a run
starts, whatever started it, and as the screen of a coworker opens. It keeps the answer (name, support
email, color and icon address) in `brand.json`, and goes on with the last one when the app does not answer
or predates the route. A text of the engine a model or a person reads names the product through
`productText` or `productName`, which leave it untouched for Rerun; tool names, environment variables and
paths never change.

Under an organization's brand, the screen of a coworker wears it too (`src/desktop/look.ts`): the engine
downloads the icon from its address and draws the wallpaper and the tiles of the dock into
`/tmp/rerun-desktop`, once per brand, and a screen already open takes a new brand on.

---

## 7. The run loop

A "run" is one turn: you send a message, the agent thinks and calls tools until it is done, and you get a reply. It uses the AI SDK `streamText` with multi-step tool calling that runs until the model stops calling tools or calls a human-in-the-loop tool such as `ask_user` (`src/runtime/loop.ts`). There is no step cap. The `claude` and `codex` providers run the Claude Code and Codex CLIs instead, with the engine's tools served to them over MCP.

Lifecycle of a run:

1. Load the session history and append the user message.
2. Build the system prompt (soul + skills index + recalled memories).
3. Build the tool set for this agent (enabled families + MCP servers). The families few runs use, and a heavy set of MCP tools, are held back and reached on demand, see [Tools on demand](#tools-on-demand) and [MCP](#mcp).
4. Start a `runs` row (`running`), mark the agent `busy`, claim the session (one run per session at a time).
5. Stream the model, executing tools each step and recording each step and tool call.
6. On finish: persist the assistant + tool messages, mark `idle`, close the `runs` row (`done`), notify the app, and run the **curator**.
7. On error: the row ends `error`, and the model stream and the tools still in flight are stopped. A run stopped through `POST /agents/:id/runs/:rid/cancel` ends `cancelled`, and the conversation keeps what it had said and done, without the card it had put up; one cut by a restart is closed `error` at the next boot.

`POST /agents/:id/chat` drives the loop over HTTP as a **stream** (SSE, AI SDK UI message stream). The session id and the run id come back in the `x-session-id` and `x-run-id` headers, and a client that lost the stream picks it up again with `GET /agents/:id/runs/:rid/stream`.

If you omit `sessionId`, a new session is created; pass it back to continue the same conversation.

### Compaction

A conversation that fills the model's window is summarised by the run's own model (`src/runtime/compaction/`). It is compacted once it reaches 75% of the model's window, and never later than 150,000 tokens on the API providers (`config.ts`). The count includes the system prompt and the tools that are sent. Everything but the last ~20,000 tokens is summarised. The summary call reads that part whole, tool results and the code a run wrote included, as long as it fits under the threshold minus the 12,000 tokens kept for the summary, counted there at three characters to the token. Past that, the tool calls and results give way first: each one over an equal share of the room left keeps its head and its tail, and a result saved whole keeps the path it can be read again at. The messages and an earlier summary are cut the same way only when they overflow the budget on their own. On `custom`, the summary is given as long as a step (60 minutes) instead of 15.

- **Before a turn.** The summary is saved as a checkpoint in `compaction_checkpoints`, and the next turns start from it.
- **During a run** on the providers whose steps the engine drives (the API providers and `opencode`). Before each step, the run is compacted once its context, by the provider's count of the last step or by the estimate, crosses the same threshold. On the OpenAI chat format (`custom`, `openrouter`, `rerun`, the OpenCode models served on it) the estimate leaves the model's reasoning out: that format never sends it back. The request being worked on is kept whole after the summary, together with the latest step. The model reads that view until the next compaction, while the stored conversation keeps every message. On the Anthropic format, the latest step and the rest of the kept tail are sent without their reasoning: Anthropic signs it with everything that came before, which the summary has just replaced. After a summary, done or failed, the next one waits until the context has grown by another 20,000 tokens: on a small model whose prompt and tools fill most of the window, the run would otherwise pay a summary on every step.
- **On `claude` and `codex`.** The CLI runs a whole turn as a single step, so it compacts the turn itself, at the same ratio for `claude`. Its compaction stays inside the turn's process and does not rewrite the stored conversation.

Each compaction streams a `data-compaction` part (`running`, then `done` or `error`), which the chat shows among the steps. What its summary cost is recorded as a row of `run_steps` with `finish_reason` `compaction`, numbered like the step it follows, and counted in the cost of the run. Its tokens are not added to the run's. A model that writes something else than the summary it was asked for (a tool call, an answer, nothing) leaves the conversation as it was: the run goes on uncompacted and no checkpoint is saved.

---

## 8. Tools

Tools are built per run and gated by `config.tools` (`src/tools/registry.ts`, the families in `src/tools/catalog.ts`, the tools in `src/tools/builtin/`). Each is a typed AI SDK `tool()` with a Zod input schema. `GET /tools` returns this catalog live.

| Family | Tools | Notes |
| --- | --- | --- |
| `filesystem` | `fs_read`, `fs_write`, `fs_list`, `fs_edit`, `fs_search` | Jailed to the agent's private `workspace/`; `fs_edit` is a surgical string-replace, `fs_search` a regex content grep |
| `shared` | `shared_read`, `shared_write`, `shared_list`, `shared_edit`, `shared_search` | Same operations on the global `shared/` space every agent can read and write: use it to pass files between agents |
| `shell` | `shell_exec` | Runs in `workspace/` (also in `RERUN_WORKSPACE`), behind a command-policy denylist |
| `web` | `web_fetch`, `web_search`, `download` | Fetch/strip a URL (a page the site refuses is read through the Rerun hub instead), search the web (through the Rerun hub), download a file into the workspace. On `claude` and `codex`, the CLI's own search replaces `web_search` |
| `memory` | `memory_write`, `memory_recall`, `memory_delete` | Writes `.md` files + index; hybrid recall |
| `db` | `db_query`, `db_execute`, `db_schema` | The agent's private `data/agent.db` |
| `sharedDb` | `shared_db_query`, `shared_db_execute`, `shared_db_schema` | `shared-db/shared.db`, shared by every agent |
| `brain` | `brain_search`, `brain_read`, `brain_write`, `brain_propose` | The company brain. A coworker writes at once only what a person told it in the conversation (`brain_write` refuses without one) and proposes the rest for review. What it writes or proposes carries its `tags` and is filed under its Box; `brain_search` ranks its Box's pages first and takes `tags` and `onlyMyBox` to narrow down. The Chief of Staff gets `brain_write`, `brain_delete`, `brain_proposals` and `brain_decide` instead of `brain_propose` |
| `skills` | `skill_list`, `skill_read`, `skill_read_file`, `skill_create`, `skill_edit`, `skill_update`, `skill_delete`, `skill_write_file`, `skill_delete_file`, `skill_import`, `skill_propose` | Skill folders (section 9). `skill_propose` needs `selfImprovement.enabled` |
| `self` | `verbosity_set`, `soul_update`, `tool_install`, `mcp_register`, `mcp_login`, `mcp_login_complete`, `mcp_status`, `request_mcp_sign_in` | Gated by `selfImprovement.enabled`; `soul_update` also by `allowSoulEdit`, the install and MCP tools by `allowToolInstall` |
| `schedule` | `schedule_list`, `schedule_get`, `schedule_create`, `schedule_update`, `schedule_edit`, `schedule_delete` | Reads/writes schedule `.md` files; the agent can plan its own recurring tasks |
| `trigger` | `trigger_list`, `trigger_create`, `trigger_get`, `trigger_edit`, `trigger_update`, `trigger_rotate_token`, `trigger_delete` | Webhook triggers; `trigger_get` is the only one that returns the URL |
| `delegate` | `delegate_tasks` | Spawns one fresh ephemeral sub-agent per task (inherits tools, model and variables), up to four at a time, runs each to completion and returns their answers. Sub-agents cannot delegate further, ask the user anything nor show cards. Each one works in the caller's workspace for the length of its task: it reads the caller's files by the same paths, and the files it writes stay there |
| `callAgent` | `call_agent` | Messages another persistent coworker of the engine, in a session of its own. The coworker called is told who calls it and whether the caller waits. The Chief of Staff (`foreman`) is one of the coworkers it reaches: called, it runs without the workspace tools of a brief nor the `agent_files_` tools on the other coworkers' files, and works the brain as a coworker does (proposes, never deletes nor decides), and the session's `agent.session.created` carries the caller's `authorId` |
| `team` | `team_status`, `team_list_schedules`, `team_list_triggers`, `team_list_runs`, `team_get_run` | Reads the other coworkers without changing anything |
| `aiProviders` | `ai_status` | Which provider and model it runs on, the other connections, and the credit or subscription quota left |
| `browser` | `browser_navigate`, `request_takeover` | Chromium driven by patchright, windowed on the agent's own Xvfb display (headless when there is none), with a persistent profile per agent: renders JS, waits out bot-protection challenges, accepts cookie banners, returns visible text, optional full-page screenshot into the workspace. `rerun run` installs Chromium when it is missing. `request_takeover` pauses the run and hands that browser to the user for a sign-in or a captcha; it only exists on an engine with the desktop packages, for an agent that is not a delegate |
| `vision` | `vision_analyze` | Analyzes a workspace image with the agent's multimodal model (e.g. a screenshot from `browser_navigate`) |
| `computer` | `computer`, `computer_open_app` | The agent's own hands on its screen (see Desktop in `API.md`): `computer` takes a screenshot, clicks, drags, scrolls, types and presses keys with `xdotool`, and answers every call with a fresh screenshot scaled to 1280x720 (`followed_by` carries up to 10 `type`, `key` or `wait` actions behind the first one, in the same call, and stops at the first that fails); `computer_open_app` opens the browser, the file manager or the terminal. Only exists on an engine with the desktop packages and `maim`, on a model that sees images, for an agent that is not a delegate. Screenshots never enter the stored conversation: the run keeps the latest in memory and attaches them to each model call. On the Anthropic format, when the oldest ones leave, the steps sent until then go without their reasoning: Anthropic signs it with the screenshots that came before. `codex` gets the path of a temporary file to open with its own `view_image`. One run drives an agent's screen at a time, capped at 200 screenshots, and it is refused while a person drives that screen. `claude` and `codex` keep every picture in their context, so their run goes by stretches of 60 screenshots, 600 in all: past 60 the tool asks the model for a note and the engine opens a new CLI session on the conversation, what the run did (without the pictures) and that note, inside the same run and the same message (`runtime/screen-stretches.ts`). The note goes to the new session only: it is neither shown nor stored. It stops instead when fewer than 6 of the 60 showed a screen the run had not seen (`runtime/screen-budget.ts`) |
| `notify` | `notify_user` | Flags something the user must see, out of band, without pausing the run |
| `hub` | `rerun_hub_service_search`, `rerun_hub_service_details`, `rerun_hub_service_install`, `rerun_hub_service_list_installed`, `rerun_hub_service_uninstall`, `rerun_hub_publish_file`, `rerun_hub_unpublish_file`, `rerun_hub_list_published`, `rerun_hub_search_docs` | The Rerun catalog of apps, public file links and the documentation, through the app |
| `paidData` | `paid_data_catalog`, `paid_data`, `paid_data_read`, `request_spend` | Live data billed on the Rerun credit once the user approves the spend; hidden where the app offers no paid data |
| `cards` | `card_table`, `card_file`, `table_view_save`, `table_view_delete` | Shows a table or a file as a card in the conversation |
| `quickReplies` | (none) | Lets the agent end a message with up to three one-click replies |
| `askUser` | `ask_user` | Asks a question with suggested answers and pauses the run |
| `requestApproval` | `request_approval` | Asks for a go-ahead before a consequential action and pauses the run |
| `suggestService` | `suggest_service` | Suggests catalog apps to set up and pauses the run |
| `requestSecret` | `request_secret` | Asks for a key through a masked form that stores it as an agent variable |

`request_feature` sits outside the families too: it is there only on a turn whose chat request carries `teamRequests: true` (an app with a team at the other end, Rerun Cloud), for a person in the chat. It shows a card with a draft feature request, improvement or bug report for the Rerun team, which the person sends, edits or skips, and pauses the run like the other cards.

`install_complete` sits outside the families because it answers to a state rather than a setting: it only exists while the agent still has a guided setup to run (`config.setup.required` true, `completedAt` null, `INSTALL.md` present). Calling it also switches on the schedules and triggers the agent carries, because a captured template usually arrives with its crons off and this is the moment its folder is finally configured (see `POST /agents/:id/automations/activate` in API.md).

### Tools on demand

Every tool sent to the model costs its name, description and JSON schema on each step of the run. The families that fewer than one run in ten uses are not sent (`onDemand` in `src/tools/catalog.ts`): `schedule`, `trigger`, `self`, `hub` and `paidData`. The run holds them back (`src/tools/tool-search.ts`, `src/tools/held-wire.ts`):

- the system prompt lists each family held back, what it is for and the names of its tools (section `tools_on_demand`), and the agent gets two more tools, `tool_search` and `tool_call`;
- `tool_search` takes exact tool names, several at once, or a few words, and optionally a `group`. It returns the name, the description and the input schema of up to 8 tools by default (20 at most), and names the tools its limit left out. A group alone, as `group` or as the query, gives that group's tools. With nothing it lists the groups and the names of their tools;
- `tool_call` takes a `tool` name and its `arguments`, and runs that tool. A call that names a tool of the list is told to call it directly, and one that names an MCP tool held back is sent to `mcp_call`;
- a tool held back checks its own arguments: called with arguments it does not take, through `tool_call` or by its own name, it runs nothing and answers with its input schema, so the next call is the right one. A card (`request_spend`, `request_mcp_sign_in`) is the exception and fails like a tool of the list;
- a family is held back whole, never part of it: a model that sees `trigger_create` in its list and not `trigger_delete` takes the one it sees;
- as for the MCP tools below, the list sent is the same on every step and every message, `tool_call` only exists between the engine and the model (the stored messages, the `tool_calls` table, the statistics and the app show `schedule_create`), a tool held back that is called by its own name still runs, and a card held back (`request_spend`, `request_mcp_sign_in`) closes the turn like any card;
- the Chief of Staff's hub tools go the same way by group: its brief names the groups to hold back (`toolsOnDemand`: the scheduled tasks, the triggers and the apps of a coworker, the shares, the Vault), each with a sentence and its tools. A group whose twin among the engine's own families is on demand is on demand too, so that the hub tool is not used in place of the twin the model cannot see. A board gesture is never held back;
- an agent none of whose families is on demand gets every tool, and neither `tool_search` nor `tool_call`.

A check-in of the Chief of Staff keeps its own short list.

On the `claude` and `codex` providers the same families and groups are held back: the bridge only serves the CLI the tools of the list, `tool_search` and `tool_call`. No middleware stands between the CLI and the bridge, so there `tool_call` runs the tool it names itself, and the engine renames the call and its result in the stream it reads back (`mcp__rerun__tool_call` to `mcp__rerun__schedule_create`).

A request never carries more than 128 tools when the engine can help it (`MAX_SENT_TOOLS`): Azure OpenAI and OpenAI's own `/chat/completions`, which a custom endpoint speaks, refuse more. When the list would pass 128, the MCP tools are held back whatever they weigh. A list still above it is logged (`more tools sent than a chat completions provider takes`).

Each run logs what it sent with its usage (`toolsSent`, `toolChars` in `run usage`).

### MCP

Each agent can declare MCP servers in `config.mcpServers`, and draws on the servers of the Vault items it holds. On a run they are connected (stdio, SSE or streamable HTTP) via the official `@modelcontextprotocol/sdk` and kept in a pool across runs, and their tools are merged into the agent's tool set under `"<server>_<tool>"` names (`mcp__<server>__<tool>` on `claude` and `codex`, which reach them through the engine's pooled connections: the `claude` CLI in process, `codex` over a loopback HTTP endpoint the run opens behind a token and closes when it ends, `src/tools/mcp-relay.ts`) (`src/tools/mcp.ts`, `src/tools/mcp-pool.ts`). On `codex` the model gets the tools the pool listed from its first step, even when the server would list them late or not at all to a new connection; Codex waits on a relayed call as long as the pool does (up to an hour while the server reports progress), and a stopped run stops the call. `mcp_register` lets an agent add one to its own config at runtime.

A tool that fails reaches the model with the server's own error text. The structured part of an error result is dropped rather than checked against the tool's output schema, so a server whose errors do not fit that schema still says why the call failed (`callMcpTool`, `src/tools/mcp.ts`).

When the MCP tools of an agent weigh more than 40,000 characters (`MCP_EAGER_PAYLOAD_CHARS`, about 10,000 tokens), or would take the list sent past 128 tools, the engine's own loop stops sending them (`src/tools/mcp-search.ts`, `src/tools/held-wire.ts`):

- the system prompt lists each server with its number of tools, and the agent gets two more tools, `mcp_search` and `mcp_call`;
- `mcp_search` takes a few words or exact tool names, and optionally a `server`. It returns the name, the description and the input schema of up to 8 tools by default (20 at most). With a `server` alone it lists that server's tool names;
- `mcp_call` takes a `tool` name and its `arguments`, and runs that tool;
- the list of tools sent to the model is the same on every step and every message of the conversation. A list that changed would change the start of the prompt, and the provider would read the whole conversation again outside its prompt cache. The schemas travel in the result of `mcp_search` instead, which is a message of the conversation and is cached like the others;
- `mcp_call` only exists between the engine and the model. A middleware renames the call to the tool it names before the loop sees it, and writes it back as `mcp_call` in the conversation sent to the model, so the stored messages, the `tool_calls` table, the statistics and the app all show `"<server>_<tool>"`;
- a held-back tool called directly by its name still runs;
- the compaction threshold counts the tools that are sent, not the ones held back. Once a compaction has summarised the result of a search, the agent searches again.

Below that weight and that count nothing changes: every MCP tool is sent on every step, and `mcp_search` and `mcp_call` do not exist. The `claude` and `codex` providers are not concerned, since the CLI lists and loads the servers' tools itself.

No tool result reaches the model past 40,000 characters (`TOOL_RESULT_CHAR_LIMIT`, `src/tools/builtin/tool-result-file.ts`), whatever answers it: a builtin tool, the hub (`team_get_run`) or an MCP server. `buildTools` wraps every tool's `execute` (`capToolSet`), and the relay that serves the pooled MCP servers to the `claude` and `codex` CLIs does the same (`src/tools/mcp-relay.ts`). A longer result is saved whole under `.rerun/tool-results/` in the agent workspace, and the model gets its first 40,000 characters, its size and that path, then reads on with `tool_result_read` (a page of up to 38,000 characters from an offset) or with grep / jq through `shell_exec`. A result under the limit, an object included, comes back untouched. `paid_data` keeps its own answers whole and is left alone. The relay drops the structured part of a cut result and lists its tools without their output schema, which a cut result could not meet. The folder is pruned past 30 days or 200 MB, compaction keeps the path of a pruned result, and archives skip it. Out of reach: the servers the pool cannot reach, which the `claude` and `codex` CLIs dial directly.

A server that needs a credential never carries it inline: it references an agent variable as `${KEY}`, resolved from the agent `.env` at connect time (`src/tools/mcp-resolve.ts`); a Vault item's server resolves against that item's `.env` only. A server that takes its credential as a file (`GOOGLE_APPLICATION_CREDENTIALS`) references it as `${file:KEY}`: at each launch the engine writes the value of `KEY` to a `0600` file of `mcp-credentials/` in memory (the service's runtime directory, else `/dev/shm`; emptied at each start) and puts the file's path in place of the placeholder (`src/tools/mcp-file-secrets.ts`); a new value gets a new path, so the server is started again with it. A box that does this announces `mcp.file-secrets` on `/health`. The agent gets that value into the `.env` by calling `request_secret`, which pauses the run and shows the user a masked form; the app writes the values through `PATCH /agents/:id/keys` and the agent is told only which variable names were filled. The secret never enters the conversation. The foreman's `request_secret` also takes a `vault` option, on a box that announces `foreman.vault`: the hub then writes the values to the workspace's Vault (a new secret, a custom MCP server, or the keys of an entry) with the rights of the person who typed them, and the call carries `v: 2` so a client that only knows the first form shows it as text.

---

## 9. Skills

A skill is a **folder**. `SKILL.md` carries the frontmatter and the procedure; everything else in the folder is a bundled file loaded only when the procedure calls for it, by convention under `references/`:

```
agents/<id>/skills/web-research/
├── SKILL.md
└── references/source-quality.md
```

```markdown
---
name: Web Research
description: How to research a topic on the web
---

1. Identify sources: read `references/source-quality.md` before ranking them
2. Fetch the pages with web_fetch
3. Summarize the findings
```

How they are used, in three layers of progressive disclosure:

- The system prompt only contains a **one-line index** of each skill (name + description).
- When relevant, the agent calls `skill_read <slug>` to load the full procedure and the list of bundled files.
- It calls `skill_read_file <slug> <path>` for a bundled file only at the step that names it. This is what keeps a large corpus out of the context until it is needed.

The agent writes its own skills: `skill_create` / `skill_edit` for the procedure, `skill_write_file` / `skill_delete_file` for the bundled files, `skill_import` to adopt a markdown file or a whole skill folder sitting in its workspace. A skill can read a sibling skill's file (`../other-skill/references/x.md`); it cannot write outside its own folder, nor read outside `skills/`.

`skill_propose` is the other way in: the agent offers to save (or update) a skill from what it just did, the user sees a card in the conversation, and accepting it (`POST /agents/:id/skill-proposals/:pid/accept`) writes the skill in the background.

A skill installed by a **connector** is the exception: the agent reads it, never writes it. The app records each install's footprint in the agent workspace at `.rerun/services.json`, and `src/services/registry.ts` turns the `skills` of that footprint into a slug → connector map. Every writing skill tool consults it at call time, so a connector attached mid-conversation is protected from the very next tool call: `skill_update`, `skill_edit`, `skill_delete`, `skill_write_file` and `skill_delete_file` refuse by slug, `skill_create` and `skill_import` refuse on `slugify(name)` because `writeSkill` overwrites whatever sits at that slug. `skill_list` and `skill_read` say so up front, so the model does not try. The HTTP routes stay open: they are how the connector installs its own skills.

**Skills of the Brain** (`brain-skills/<slug>/`, `src/skills/brain.ts`) are read by every coworker without being copied into its folder: the index of the system prompt, `skill_list`, `skill_read` and `skill_read_file` add them after the coworker's own skills, marked as shared, and a skill of its own under the same slug wins. Every writing skill tool refuses a slug only the Brain holds. A person writes them from the Brain, or moves a coworker's skill there (`POST /brain/skills/share`); they never enter an export of a coworker.

Manage them over the API (`GET/POST /agents/:id/skills`, `GET/PATCH/DELETE /agents/:id/skills/:slug`, `/agents/:id/skills/:slug/files`, `GET /agents/:id/skills/:slug/archive`) or with `rerun skill list <agentId>`.

---

## 10. Scheduled tasks (cron)

Agents can run **on a schedule**, with no user message: the engine's equivalent of cron jobs / background tasks. A scheduled task is a file (file-first, just like skills):

```
agents/<id>/schedules/daily-digest.md
```

```markdown
---
name: Daily digest
description: Morning summary
enabled: true
cron: '0 8 * * *'          # recurring  (OR runAt for a one-shot)
runAt: null                # e.g. '2026-06-03T15:00:00Z'
timezone: Europe/Paris
lastRunAt: null            # written back by the scheduler after each fire
createdAt: '2026-06-02T...'
---
Summarize yesterday's notes and email me a digest.
```

The markdown **body is the prompt** the agent runs when the task fires. A task is either **recurring** (`cron`, standard 5-field expression) or **one-shot** (`runAt`, an ISO 8601 instant).

How it works (`src/runtime/scheduler.ts`):

- `startScheduler()` is launched from `rerun run` (once the data-dir is ready) and ticks every 30 seconds.
- Each tick lists every agent on disk, loads its schedules, and asks `isDue(schedule, now)` (`src/schedules/cron.ts`, backed by [`croner`](https://www.npmjs.com/package/croner)).
- For each due task it starts a **fresh session** (`schedule: <slug>`) and calls the same `runAgent` used by the HTTP routes, so the run is recorded in the `runs` table. Continuity across fires comes from the agent's memory, not the session.
- Before the run starts it writes `lastRunAt` back into the file and disables one-shots: a fire is at most once, so a run that fails is not retried on the next tick. An in-memory guard prevents the same task from overlapping itself.
- A one-shot whose run ends `done` deletes its file, unless the file was edited during the run. One that failed, was cancelled or ended on a human-in-the-loop card stays, disabled, with its outcome. A manual `POST /agents/:id/schedules/:slug/run` never deletes anything.
- `rerun restore-finalize` marks the tasks an archived data-dir slept through as just fired, so a restore does not fire them all at once.

Manage tasks over the API (`GET/POST /agents/:id/schedules`, `GET/PATCH/DELETE /agents/:id/schedules/:slug`, `POST /agents/:id/schedules/:slug/run`), with `rerun schedule list <agentId>`, or let the agent manage its own with the `schedule_*` tools (gated by `config.tools.schedule`).

---

## 11. Memory and RAG

Memories are markdown files; the agent's `system.db` indexes them for retrieval (`src/memory/`).

```
agents/<id>/memory/<memId>.md
```

```markdown
---
id: 4laqkyyphjq7bsnsci8hq
kind: preference
tags: [style]
createdAt: '2026-06-02T14:27:54.214Z'
---

The user prefers concise answers in English.
```

- **Write** (`memory_write` or `POST /agents/:id/memories`): write the `.md` file, embed the text, and upsert a row into the `memories` table (vector + FTS), keeping the file path.
- **Recall** (`memory_recall` or `POST /agents/:id/memories/recall`): embed the query, compare it with the embedding of every memory (cosine, exact, no vector index), merge with an FTS5 keyword search, dedupe, and re-read the canonical text from the `.md` files.
- **Decay**: each memory has a strength that falls with time and rises when it is recalled. Below a threshold it is `dormant` and left out of recall unless asked for (`includeDormant`).
- Relevant memories are also injected into the system prompt automatically at the start of each run.

Embeddings use OpenAI `text-embedding-3-small` (1536 dims), computed by the app's `/api/embed` endpoint: the engine POSTs the text there (reached via `RERUN_HUB_BASE_URL`, authenticated with `RERUN_API_KEY`) so the provider key lives only in the app. **Without a reachable app, recall still works using FTS keyword search only** (no vectors).

---

## 12. Self-improvement (the curator)

When `selfImprovement.enabled` and `autoMemory` are true, after each run a curator step (`src/runtime/curator.ts`) reviews the exchange and decides, with a structured output call, whether a durable fact is worth keeping. It stores it as a memory, or updates the existing memory it refines. Anything that says how the work is done belongs to a skill, not a memory, so the curator leaves it out: skills come from `skill_propose`, which the user approves.

Combined with the `self` tools (`soul_update`, `verbosity_set`, `tool_install`, `mcp_register`), an agent can extend its own capabilities and accumulate knowledge across conversations.

---

## 13. Security and sandboxing

- **Path jail:** the file tools resolve every path inside their root (the agent's `workspace/`, the global `shared/` space, a skill folder); traversal (`../...`) and absolute paths outside the root are rejected (`resolveWithin` in `src/tools/sandbox.ts`). The same jail backs the HTTP file endpoints. The shared space is deliberately readable and writable by every agent: it is a collaboration surface, not an isolation boundary. The same holds for the shared database behind the `shared_db_*` tools.
- **No cross-database reach:** `ATTACH` is rejected on every SQL path, so an agent cannot open a database file it was not granted through its tools.
- **Command policy:** `shell_exec` blocks a denylist of destructive commands (e.g. `rm -rf /`, `mkfs`, fork bombs). It is not a jail: the shell runs as the engine's user.
- **Secrets never leave:** agent, connection and Vault `.env` files are `chmod 600` and never returned by the API; reads answer variable names only.
- **Sealed at rest:** with an app that holds `ENGINE_DATA_SEAL_KEY`, the credentials can be sealed on disk under a key of the workspace the app hands the engine at start and the engine keeps in memory only (see "Sealed credentials" in the README). It protects a copy of the data-dir, a stolen disk or snapshot and a plain read of the files; not a coworker reading its own environment, nor someone with `sudo` on the machine.
- **The Chief of Staff's identity is read-only over HTTP:** its name, soul, locked tools and existence cannot be changed. Everything else is open like a coworker's (`src/http/foreman-guard.ts`).
- **Containment:** self-improvement is powerful by design (real shell, real `npm install`). The intended deployment is the engine **inside its own Docker container**, one per workspace, so the blast radius is that container.
- **API auth:** set `RERUN_API_KEY` to require a bearer token on every route except `/health`. The desktop WebSocket takes a short-lived signed ticket instead.

---

## 14. Deployment

### Docker

Build from the repository root, the Dockerfile copies the whole workspace:

```bash
docker build -f apps/engine/Dockerfile -t rerun-engine .
docker run -d -p 127.0.0.1:3000:3000 -v rerun-engine:/data --shm-size 2g \
  -e RERUN_API_KEY=secret -e RERUN_HUB_BASE_URL=<app url> rerun-engine
```

The image runs one Node process as the `rerun` user, with Chromium, the desktop packages and the Codex CLI. `/data` is the data-dir and a volume, so agents and databases persist across restarts and image updates. Keep `RERUN_HOST` at its `0.0.0.0` default inside the container and publish the port on `127.0.0.1` when a reverse proxy on the same machine serves it.

---

## 15. End-to-end test

```bash
B=http://localhost:3000

# a connection holding the provider key
CID=$(curl -s -X POST $B/connections -H 'content-type: application/json' -d '{
  "name": "Anthropic", "provider": "anthropic", "models": ["claude-sonnet-4-6"],
  "keys": { "ANTHROPIC_API_KEY": "sk-ant-..." }
}' | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

# an agent on it
AID=$(curl -s -X POST $B/agents -H 'content-type: application/json' -d '{
  "config": { "name": "Scout", "connectionId": "'$CID'", "provider": "anthropic", "model": "claude-sonnet-4-6" },
  "soul": "You are Scout, concise. Use your tools when asked."
}' | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

# stream a chat that runs a tool
curl -N -X POST $B/agents/$AID/chat -H 'content-type: application/json' \
  -d '{"message":"Create hello.txt in your workspace with the text hi, then confirm."}'

# the file landed inside the sandbox
curl "$B/agents/$AID/files/read?path=hello.txt"

# memory + skills
curl -s -X POST $B/agents/$AID/memories -H 'content-type: application/json' -d '{"content":"User likes short answers.","kind":"preference"}'
curl -s -X POST $B/agents/$AID/memories/recall -H 'content-type: application/json' -d '{"query":"answer length"}'
curl -s $B/agents/$AID/skills
```

---

## 16. Where things live in the code

| Area | Path |
| --- | --- |
| Entry / CLI | `src/cli/bin.ts`, `src/cli/commands/` |
| Config | `src/config/env.ts`, `src/config/paths.ts` |
| Data-dir ladder and checks | `src/datadir/` (`migrations.ts`, `ladder.ts`, `checks.ts`) |
| Databases | `src/db/` (`client.ts` for `rerun.db`, `systemDb.ts`, `agentDb.ts`, `sharedDb.ts`, `brainDb.ts`, `ladder.ts`, `repos/`) |
| Agents | `src/agents/` (`types.ts`, `factory.ts`, `loader.ts`, `registry.ts`, `providers.ts`, `systemPrompt.ts`, `foreman.ts`, `archive.ts`, `import.ts`) |
| Connections | `src/connections/` |
| Vault | `src/vault/` |
| Linked computers | `src/remote/` (`socket.ts`, `connection.ts`, `registry.ts`, `store.ts`, `ticket.ts`) |
| Brain | `src/brain/` |
| Run loop | `src/runtime/` (`loop.ts`, `stream.ts`, `curator.ts`, `context.ts`, `scheduler.ts`, `notify.ts`, `run-events.ts`) |
| Tools | `src/tools/` (`catalog.ts`, `registry.ts`, `sandbox.ts`, `mcp.ts`, `mcp-pool.ts`, `mcp-search.ts`, `mcp-wire.ts`, `builtin/`) |
| Files store | `src/files/store.ts` (root-scoped fs ops shared by tools and HTTP) |
| Skills | `src/skills/` |
| Schedules / triggers | `src/schedules/`, `src/triggers/` |
| Memory | `src/memory/` (`files.ts`, `embed.ts`, `store.ts`, `decay.ts`) |
| Desktop | `src/desktop/` |
| HTTP | `src/http/` (`server.ts`, `auth.ts`, `foreman-guard.ts`, `routes/`) |
| Docs | `README.md`, `docs/API.md`, `docs/GUIDE.md` |
