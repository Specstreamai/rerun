# Code style

## Comments

Write self-explanatory code instead of comments. Names of variables, functions, and types should make intent clear without explanation.

Do not add comments in most cases. Only add a comment when it genuinely helps: clarifying an ambiguous type, documenting a non-obvious reason for doing something, or explaining a subtle edge case that the code alone cannot convey.

Never add comments that just restate what the code does.

## Shared helpers

Before writing a generic helper (a type guard like `isRecord`, `sleep`, `slugify`, the name of a tool part,
the text of a message), search for it first: `rg "function <name>\b|const <name> ="`. Reuse the one in
`@rerun/contracts` (shared by the engine, apps/ui, packages/ui and the mobile app) or in the app's `lib/`.

- When a second file needs a helper that is private to another file, move it to one of those places and
  import it; never paste a copy.
- Do not export a function nothing imports.
- A helper called from a single place is fine where it is: naming a block is not the problem, copies are.

# Skills

Every file under `.claude/skills/` is written in English: the frontmatter, the body, the references,
the comments and the messages printed by the scripts. The repository is international, so a new
skill is born in English even when it is designed in a French conversation.

- The conversation itself follows the user: a skill says "reply in the user's language", never
  "reply in French".
- French stays only where it is a real value: quoted trigger phrases in the `description` (next to
  their English equivalent), Notion statuses and property names, labels of the French `/admin`
  back-office as they appear on screen.

# Responsive

Every design and every UI implementation is responsive from the first version, never as a follow-up. Before calling a screen, dialog, panel or landing section done, check it at mobile (~375px), tablet (~768px) and desktop widths, and on a short viewport (~700px tall):

- nothing overflows horizontally, nothing is cut off, long text wraps or truncates on purpose
- multi-column layouts (dialogs with an illustration column, grids, side panels) stack or drop the secondary column on small screens
- fixed heights and fixed widths give way to `max-h` / `max-w` with scroll inside the content, the header and footer stay reachable
- footers and button rows wrap or stack instead of squeezing
- touch targets stay usable, hover-only affordances have a visible fallback

When a design is proposed (mockup, preview, screenshot), it shows the small-screen version too.

# Colours come from the theme

A colour that says how something went is a token of `packages/ui/src/theme.css`, never a Tailwind
hue: `success` (done, saved, live), `warning` (a warning, a degraded service), `info` (a question, an
engine waiting), `attention` (a coworker waiting for a human), `destructive` (an error, an unread dot).
Rerun's colours are `brand`, `brand-text` and `brand-tint`.

- `text-success`, `bg-warning/10 border-warning/20`: one class for both themes, no `dark:` pair.
- A palette that says nothing about a state (categories, avatars, stars, syntax) stays as it is and
  is listed in `DECORATIVE` of `apps/ui/lib/status-palette.test.ts`, which fails on any other hue.

# Where a UI component lives

`@rerun/ui` (`packages/ui`) is the kit of every app: the web app, the desktop app, the landing and
the admin.

- A generic component (a primitive, a menu, a form control, a skeleton) is born in `packages/ui/src`
  (`primitives`, `forms`…) and exported from its `index.ts`. Before writing one, look there and in
  `apps/ui/components/ui`.
- `apps/ui/components/ui/*.tsx` holds one-line re-exports of the kit, plus the few components that
  need the app itself (a store, uploads, the docs): the app imports `@/components/ui/x` either way.
- The package never imports `next/*` nor next-intl: its text goes through `useKitTranslations`.
- A component of the kit is shown in the gallery (`/render/kit` of the admin, `/brand/ui` of the
  landing), and two components never do the same job under two names.

# Dialogs share one header

Every dialog of `apps/ui` opens on the same header: `DialogHeaderBar`
(`apps/ui/components/dialogs/DialogHeaderBar.tsx`). It carries an icon tile, the title, the
description and a line under it, with the same padding in every frame. A wizard uses
`StepDialogHeader`, which is that header with the progress bars under the title.

- Never put a `className` on `DialogHeader` or `DialogTitle` to change padding, border, size or
  alignment, and never hand-roll a title row: a dialog that looks different is a bug.
- Every dialog has an icon, from `@/lib/icons` (or the app's logo for a dialog about one app).
- The body under it uses the same `p-4`, and the footer is the plain `DialogFooter`.
- Exceptions, on purpose: confirmations (`ConfirmDialog`), the hero and marketing dialogs (sign-in,
  billing and plans, new coworker, subscription offer, changelog, deep links) and the full-screen
  viewers (Knowledge base, Desktop, template library, lightbox).

Follow the `create-dialog` skill.

# A design is written where it ships

The design of a new screen, dialog, panel or component is written from the start as the real
component in `apps/ui/components/<domain>/`, with the kit and the app's own components: its 2 or 3
variants are props or sibling files, the ones not chosen are deleted once the design is validated, and
the build carries on with that same component.

- Its lab page (`cloud/apps/admin/app/render/lab/<topic>/`, private) stays thin: it imports the
  component and only holds fixtures, states and the theme toggle.
- A change to a screen that already exists is made in that screen, without a lab, and shown with
  `pnpm verify:ui`.
- Never start from an existing lab, and never redraw in markup an element the app already has.
  Details in `apps/ui/AGENTS.md` ("Labs et UI kit").

# Verify in the app before calling it done

Rerun has paying customers: a change that shows anywhere (a screen, a dialog, a button, a flow, an
API route the UI calls, the mobile app) is not done until it has been seen working in the running
app. Tests and the typecheck are not enough. How much to run follows the size of the change:

- **Nothing to run** (a question, docs, a comment, agent configuration): no test, no environment.
- **Small** (a label, a style, a local fix): the test or the lint of the files it touches, and a single
  capture of the screen if it shows. Never small: the database, an API, the contracts, the engine, auth,
  billing, the mobile or desktop app, dependencies, a new screen, dialog or flow, a component several screens share.
- **Real** (everything else, and any doubt): the whole `verify-in-app` skill, without being asked.

Whatever the size, it runs on the local stack only, never on production. For a real change:

- start the local stack (`pnpm db:start`, `pnpm cloud env:local`)
- `pnpm verify:ui` signs in, captures every width in both themes and reports console errors,
  failed requests and load timings; a scenario in `.context/verify/` clicks the path that changed
- look at every capture, fix what the change broke, run it again
- the final message shows the captures, what was clicked, the errors found, and says plainly what
  could not be tested

# Docs follow the code

The coworkers and the Chief of Staff answer customers' questions about Rerun out of docs.rerun.build
(`rerun_hub_search_docs`), so a stale page is a wrong answer given to a customer. A change is not done
until the documentation says what the code now does. Follow the `update-docs` skill without being asked:

- a change a user, an API client or a self-hoster can notice adds, edits or deletes the pages it affects
  in the same pull request: the public site `apps/docs`, the READMEs, `apps/engine/docs`
- a feature that goes away leaves the docs with it, a renamed label or screen is renamed in them
- a link from the app into the docs (`docsUrl`, `DocsLink`, `MCP_CLIENTS[].docs`) still lands on a page
  and a heading that exist
- every number, default and limit written in a page is read from the code
- the pull request description lists the pages it changed, or says why none needed to

# A feature ships on, never behind a flag

Rerun has no feature flags: no `*_RELEASED` constant, no early access for admins or email domains,
no build variable that switches a feature on. A feature that is not ready to be seen stays on its
branch or its stack until it is.

- What really decides whether something shows (the plan, a capability of the engine, a role, the
  desktop shell) is a condition of the product, written where it applies, never a flag.
- A self-hosted install may turn a feature off with a documented setting (`RERUN_DESKTOP=off`); the
  default is on.

# i18n

Rerun ships language packs (`packages/i18n`, see its README). The source is English; French, Spanish,
Portuguese, German and Turkish (`SUPPORTED_LOCALES` in `packages/i18n/src/locales.ts`) are generated by
`pnpm i18n:translate` and committed.

- A string a person sees goes through `t()` from next-intl, never written inline in JSX, a toast or a
  zod message: `useTranslations('<namespace>')` in a client component, `getTranslations` on the server.
- One sentence is one ICU key, with its variables and plurals inside: never concatenate translated
  pieces.
- Dates, numbers, sizes and durations go through `@rerun/i18n/format` with the current locale
  (`useLocale()` in apps/ui, `useUiLocale()` in packages/ui), never `toLocaleString('en-US')`.
- Content stored in the database (templates, services, experts, blog, changelog) stays in English. The
  `/admin` back office stays in French.
- Before the pull request: `pnpm i18n:translate`, then `pnpm i18n:check`. Follow the `i18n-strings`
  skill.

# Supabase

## Reads always go through the typed helpers

Every Supabase **read** goes through the typed helpers (`selectSingle`, `selectMaybeSingle`, `selectFirst`, `selectMany`, `selectAll`, `selectCount`, `canRead`, and the `*WithJoins` variants). Never write a raw `.from(table).select(...)` for a read.

- `apps/ui` imports them from `@/supabase/supabase-helpers`
- `cloud/apps/landing` imports them from `@rerun/db`

This applies everywhere: server components, server actions, route handlers, and client components. No exception for an existence check (`select('id')` as a guard) or for `select('*')` (extract a `XXX_COLUMNS = [...] as const` list instead).

Filters are objects: `{ id }`, `{ status: 'published' }`, `{ id: { neq: current } }`, `{ slug: ids }` (array = IN), `{ name: { ilike } }`. A join config needs `as const` on the whole object, not just `columns`.

## Writes always carry their payload type

**Writes** (`insert` / `update` / `delete` / `upsert`) and storage calls stay raw `.from(...)`, including their `.select()` returning clause. Every `insert` / `update` / `upsert` states its payload type explicitly:

```ts
supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ name })
supabase.from('agents').insert<Database['public']['Tables']['agents']['Insert']>({ workspace_id, name })
supabase.from('experts').upsert<Database['public']['Tables']['experts']['Insert']>(row, { onConflict: 'slug' })
```

Always this verbose form, never `TablesInsert<'x'>`. `upsert` takes `Insert`. `delete` has no payload, so no generic. A file-local alias (`type PoolUpdate = ...`) is fine when the same table is written 3+ times in one file.

- `apps/ui` imports `Database` from `@/app/api/database.types`
- `cloud/apps/landing` imports it from `@rerun/db`

Every client is built with `<Database>`: `createClient<Database>`, `createServerClient<Database>`, `createBrowserClient<Database>`. An untyped client silently degrades every payload and every table name to `any`. Any function taking a client is typed `SupabaseClient<Database>`, never bare `SupabaseClient`.

A spread payload (`.insert({ ...row })`) escapes excess-property checking, so pin the type where the object literal is built: annotate the builder's return type as the table's `Insert` / `Update`.

Before finishing any feature touching Supabase, grep your own diff for `.from('` and check nothing reads raw and every write carries its generic.

## A table with row level security holds two-step sessions back

Every `public` table that enables row level security also gets the restrictive `two_step_required`
policy of `supabase/migrations/20261126120100_two_step_required_policies.sql`, copied as it is: an
account with two-step verification reads nothing until its session has been through its second step.
A `security definer` function that `authenticated` may call reads past every policy, so it carries the
same condition (`20261126120200_two_step_required_functions.sql`), or reads through a function that does.
`apps/ui/lib/auth/two-step/rls.test.ts` fails on a table or a function that lacks it.

# The mobile API never breaks a shipped build

A build of the app keeps the schemas it was compiled with for as long as it stays installed, while the hub
runs the latest ones. Every call of the app is an entry of `mobileApi` (`packages/contracts/src/mobile-api.ts`),
and `apps/mobile/api-contract` holds what each shipped build reads. Follow the `mobile-api-change` skill.

- The app reaches the hub only through the registry: `hub(mobileApi.x, …)` or `hubPath(mobileApi.x, …)`, never
  a path written by hand. A route of `/api/v1` the app calls is `apiRoute(mobileApi.x, { auth }, …)`, and every
  entry has a contract test that reads a real answer of its route (`expectContract`).
- Add, never take away: a response keeps every field, type and value a shipped build reads, a request never
  requires what an older build does not send. A new enum value or a new kind of part goes only to the builds
  that know it: answer by build (`x-rerun-client`, `apps/ui/app/api/v1/_lib/legacy-client.ts`).
- After a change to the registry: `pnpm build:contracts && pnpm mobile:contract`, and commit `current.json`.
  `pnpm mobile:contract:check` must pass; a file of `shipped/` is never edited to make it pass.
- A build is retired only once nobody runs it (`app_build_days`): raise `MOBILE_IOS_MIN_BUILD` or
  `MOBILE_ANDROID_MIN_BUILD` first, then delete its snapshot and the adaptations no build left needs.

# A Box is not a machine

One workspace = one engine = one machine (a VPS on Rerun Cloud). A Box (`spaces`, `space` in the code and
the API) is only a logical and visual grouping of coworkers: a rectangle on the board, who may reach its
coworkers, where the Brain files what they add. It has no process, disk, key or data of its own.

- The engine is resolved from the workspace (`findWorkspaceEngine`), never from a `space_id`. Health,
  updates, backups, archives, capacity and billing are per workspace.
- A Box isolates no data: every coworker of the workspace shares the machine, the shared folder and the
  shared database. Never propose a Box as an isolation boundary.
- In new code and copy, say "Box" for the group and "engine" or "machine" for what runs it. Older names
  keep the former meaning (`box_index`, `engine_box_metrics`, `boxes_archived_at`, `boxDefaultModel`,
  `box-0NN`): there, a lowercase box is the machine of one workspace.

# Engine data-dir migrations

An engine data-dir can be archived and restored weeks later onto a newer engine. Anything that changes what the engine keeps on disk (a file, a folder, a SQLite schema) is a new numbered step at the end of its ladder: `DATA_DIR_MIGRATIONS` in `apps/engine/src/datadir/migrations.ts`, `SYSTEM_DB_MIGRATIONS`, `SHARED_DB_MIGRATIONS` or `BRAIN_DB_MIGRATIONS` (`apps/engine/src/db/`).

- A shipped step is never edited nor removed, even once every live box has run it.
- A step is re-runnable, and leaves the old engine still running beside it working: add first, remove in a later step.
- A step ships with a test that starts from the previous version.

Details in `apps/engine/README.md`.

# Open source and Rerun Cloud

This repository is Rerun, AGPL-3.0. Rerun Cloud runs the same code with a private `cloud/` folder
cloned inside it (git-ignored here): `@rerun/cloud/<domain>` resolves to `cloud/packages/cloud/src/<domain>`
when that folder is there, and to `apps/ui/cloud-oss/<domain>` (the behaviour of a self-hosted install)
otherwise. The `paths` fallback of `apps/ui/tsconfig.json` does it for tsc, Next and Trigger.dev, the alias
of `apps/ui/vitest.config.ts` for the tests. A checkout without `cloud/` builds and runs as it is.

- What Rerun Cloud runs differently (its machine pool, the plans it sells, its support chat) is
  reached only through `@rerun/cloud/<domain>`. A new symbol there gets its self-hosted twin in
  `apps/ui/cloud-oss/`, with the behaviour of a self-hosted install.
- Directories named `ee` or `(ee)` (billing and plans, the Rerun credit and its managed models, the
  template marketplace) are public under the commercial license of `apps/ui/ee/LICENSE`. The open
  source build never switches them on: its `@rerun/cloud/billing` sells nothing.
- A test of public code that checks Rerun Cloud's behaviour pins the `@rerun/cloud/*` module it reads
  (`vi.mock`), so it passes with and without `cloud/`.
- The typecheck of the app (`pnpm --filter rerun ts-check`, also run by `pnpm typecheck`) typechecks
  `cloud/` too when it is there (`cloud/scripts/check.sh`). Run it, never a bare `tsc --noEmit`: a
  public change that breaks the code built on top of it fails there, not on a production build.

# Commits and pull requests

The repository is public: commit messages, pull request titles and descriptions are written in
English, whatever the language of the conversation.

## Work ships as a stack of pull requests

Work is delivered as a GitHub stack by default: pull requests 0, 1, 2… piled on one another, never
opened side by side nor alone on the base branch, so each diff shows one step and the chain stays
reviewable and trackable.

- The plan announces the stack before any code is written: one pull request per step, in merge order,
  each one reviewable on its own.
- One branch per step, each branched off the previous one. Step 1 targets the base
  (`gh pr create --base dev`), step N targets the branch of step N-1 (`gh pr create --base <branch N-1>`),
  so a diff only ever shows its own step.
- Every description opens with the stack, the current pull request in bold
  (`1/3 #101 ← 2/3 #102 ← **3/3 #103**`), and every description is updated as soon as one is added.
- The stack stays open until it has been gone through as a whole. The fixes and corrections found
  then land in one more pull request on top of the stack (`gh pr create --base <top branch>`), never
  in a lone pull request on the base nor by rewriting a lower step. Only then is the whole stack
  merged. With its bottom already merged, there is nothing left to pile a correction on (#192,
  13/11/2026).
- Only a slip caught while its step is still being written is fixed on that step's branch, then the
  branches above it are rebased on it and pushed with `--force-with-lease`.
- Merge from the bottom up. After a squash merge, rebase the next one with
  `git rebase --onto origin/<base> <old tip of the merged branch> <next branch>`, then retarget it on
  the base (`gh pr edit --base <base>`).
- Merge one pull request at a time: the next one is merged only once it targets the base
  (`gh pr view <n> --json baseRefName`). Merged while it still targets the branch below, it lands in
  that branch instead of the base (#85 and #86, 11/11/2026). The repository deletes a merged branch,
  so GitHub retargets the next pull request on its own.

# Security fixes

Every branch pushed to `origin` is public at once, even without a pull request. A vulnerability fix
never goes there: it starts with `pnpm security:start "<title>"` in a workspace of its own, which opens
a draft GitHub security advisory and its private fork and locks the workspace's push to that fork.
Follow the `security-fix` skill. In that workspace, never use the GitHub MCP write tools: they bypass
git and its lock.
