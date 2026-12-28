# Pi Retention Roadmap

> Local retention tracker for Pi skills and extensions. This roadmap records the
> shipped MVP, current release status, near-term priorities, and a backlog of
> bounded maintenance **seeds** (30–90 minutes each) that the weekly maintenance
> seed planner can promote into backlog issues.

## Current release status

| Field | Value |
|---|---|
| `package.json` version | `0.1.32` |
| Latest published on npm | `0.1.28` |
| Last dated `CHANGELOG.md` entry | `[0.1.18]` — 2026-10-16 (Pi SDK 1.2.0 compatibility) |
| In-tree, not yet dated in changelog | DOT-2029: linear-time retention candidate selection; no release created |
| Next planned version | `0.1.32` — smoke-test the installed tarball in a throwaway Pi agent directory (in-tree, awaiting release) |
| Release flow | npm Trusted Publishing via `auto-release.yml` → `publish.yml` (see [`docs/release.md`](docs/release.md)) |

The package is a **local-only** tracker. No cloud sync, no telemetry, no remote
reporting, and no unattended purge are planned for this MVP line.

## MVP (shipped)

### Implemented

- Local usage tracking per artifact root via sidecars and JSONL logs
- `retention:report` with a status legend and an explicit startup-candidate line
- Startup confirmation for **at most one** expired candidate per launch
- Candidate ordering: earliest `dueAt` first, then oldest `lastUsedAt` (age)
- Deny at startup leaves state unchanged and re-presents the same candidate next launch
- Pin excludes items from the startup candidate path (`P` in reports)
- Quarantined items are excluded from startup prompts (`Q` in reports)
- Manual `restore`, `purge`, `pin`, and `unpin` commands
- Project-local quarantine trash layout (`.pi-retention-trash/`)
- Preferred manifest path `.pi/.pi-retention-project.yaml` with automatic migration from the legacy root path

### Non-goals (current MVP line)

- Cloud sync or shared retention state
- Telemetry or remote reporting
- Automatic purge without explicit user confirmation
- Batch quarantine of multiple items in one startup prompt

## Roadmap review — 2026-W41

This historical review listed work that has since shipped. SEED-3 and SEED-4
are completed on the current `main` branch (package version `0.1.21`); do not
promote them from this snapshot. For current work, use the live candidates in
the [maintenance seed backlog](#maintenance-seed-backlog) below.

No implementation or release action is part of this historical review.

## Short-term maintenance goals (next 2–3 releases)

- **Lifecycle coverage** — completed on `main`; see [SEED-4](#seed-4). This
  roadmap note does not imply a package release.
- **0.2.0** — Optional batch review flow (explicitly **separate** from startup),
  if the single-candidate startup contract stays intact. Gated on real usage
  feedback before committing.

Each release continues to follow the existing guardrails: `npm run ci`
(typecheck + tests, including the installed-tarball smoke, + `npm pack --dry-run`)
must pass, and the `auto-release.yml`
→ `publish.yml` handoff must stay intact.

## Areas needing improvement

- **Test coverage** — startup ordering, manifest paths, the quarantine /
  restore / purge lifecycle, pin/unpin command persistence (DOT-4001), the
  extension `tool_call` usage-sync handler (DOT-4002), settings-entry path
  handling (DOT-4751, [SEED-11](#seed-11)), and the kind-default and pin-state
  helpers (DOT-4752, [SEED-12](#seed-12)), and `syncRecordUsage` alias
  matching and its active-state guard (DOT-4922, [SEED-15](#seed-15)), and
  cancelled, headless, and empty-candidate interactive selections
  (DOT-5123, [SEED-16](#seed-16)), and `createRecordFromDiscovery` identity
  plus sidecar merge precedence (DOT-5258, [SEED-19](#seed-19)), and which
  record wins when two tracked records share an alias (DOT-5259,
  [SEED-17](#seed-17)) have focused coverage, and the packed tarball is now
  loaded through the real Pi host before release (DOT-5108,
  [SEED-14](#seed-14)), and the installed payload now proves it protects its
  own self root (DOT-5260, [SEED-18](#seed-18)). Remaining gaps: preferring
  the active record when a quarantined namesake shadows it
  ([SEED-21](#seed-21)), direct `slugify` coverage for the record ids and
  trash names it feeds ([SEED-20](#seed-20)), and the `retention:report --due`
  handler that joins `hasFlag` to `formatReport` ([SEED-22](#seed-22)).
- **Library hygiene** — the unused `selectQuarantinedRecord` export was
  removed (DOT-4753, [SEED-13](#seed-13)); `retention:purge` and
  `retention:restore` keep their inline quarantined filter, now pinned by
  `tests/retention-lifecycle.test.mjs`.
- **Planner guardrails** — `tests/smoke.test.mjs` enforces at least three
  estimated live seeds and excludes completed seeds; keep each candidate
  genuinely open in the backlog below.
- **Dependency hygiene** — Dependabot keeps one weekly grouped PR per
  ecosystem: the `pi-sdk` group moves the `@earendil-works/*` packages
  together, `npm-dependencies` carries the remaining npm updates, and
  `github-actions-dependencies` covers workflow actions. Keep merging the open
  group PRs promptly to reduce conflict surface.

## Completed maintenance seeds

<a id="seed-3"></a>

### SEED-3 — Add a `--due` filter and summary footer to `retention:report`

- **Status:** Shipped in `0.1.9`.
- **Acceptance criteria:**
  - [x] `formatReport` accepts an optional filter (e.g. `{ dueOnly?: boolean }`)
        without changing default output.
  - [x] `retention:report` exposes a `--due` flag wired through the command handler.
  - [x] Report ends with a one-line summary (e.g. `due today: N`).
  - [x] Tests in `tests/retention-core.test.mjs` cover the filtered path and the
        default (unchanged) path.
  - [x] `npm run ci` passes.

<a id="seed-4"></a>

### SEED-4 — Lifecycle integration test for quarantine → restore → purge

- **Status:** Shipped on `main` in DOT-3854 (`tests/retention-lifecycle.test.mjs`).
- **Acceptance criteria:**
  - [x] A temp-project integration test drives the full lifecycle.
  - [x] Quarantine moves the directory and removes its settings entry; restore
        returns the directory and settings entry and clears `quarantinePath`;
        purge deletes the trash entry.
  - [x] Self-protected roots cannot be quarantined.
  - [x] `npm run ci` passes.

<a id="seed-5"></a>

### SEED-5 — Migrate legacy project manifests to `.pi/`

- **Status:** Shipped in `0.1.8`.
- **Acceptance criteria:**
  - [x] README "Data files" and `docs/examples.md` state that
        `.pi/.pi-retention-project.yaml` is canonical and the legacy root file
        is automatically moved only when the canonical path does not exist.
  - [x] `loadManifest` migrates the legacy file without losing its contents.
  - [x] Documentation matches `resolveManifestPath` in `lib/retention.ts`.
  - [x] `npm run ci` passes.

<a id="seed-6"></a>

### SEED-6 — Unit-test extension command flag parsing (`hasFlag`)

- **Status:** Shipped on `main` (`lib/flags.ts`, `extensions/index.ts`, and
  `tests/flags.test.mjs`).
- **Acceptance criteria:**
  - [x] `hasFlag` lives in a testable module imported by the extension.
  - [x] Tests cover positive, negative, and multi-token arguments.
  - [x] Default `retention:report` output remains unchanged.
  - [x] `npm run ci` passes.

<a id="seed-7"></a>

### SEED-7 — Smoke test: ROADMAP backlog must list ≥3 live seeds

- **Status:** Shipped in `tests/smoke.test.mjs`.
- **Acceptance criteria:**
  - [x] The smoke test counts seed headings under the maintenance backlog and
        requires at least three.
  - [x] Each live seed has an estimate, and completed seeds are excluded.
  - [x] `npm run ci` passes.

<a id="seed-8"></a>

### SEED-8 — Exercise pin and unpin command state transitions

- **Status:** Shipped on `main` in DOT-4001
  (`tests/retention-pin-unpin-command.test.mjs`).
- **Problem:** `applyPin` changes the pinned state and unpin recalculates the
  due date, but tests do not drive the `retention:pin` / `retention:unpin`
  handlers or verify their saved manifest and sidecars.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~60 min.
- **Acceptance criteria:**
  - [x] A temp-project test invokes both extension commands with a selected
        active record and verifies pin/unpin state is persisted.
  - [x] The test verifies unpin recalculates `dueAt` from `lastUsedAt` and
        `ttlDays`, and neither command moves package files.
  - [x] `npm run ci` passes.

<a id="seed-9"></a>

### SEED-9 — Document the quarantine → restore → purge walkthrough

- **Status:** Shipped on `main` in DOT-4174 (the quarantine workflow walkthrough
  in `docs/examples.md`).
- **Problem:** `docs/examples.md` lists the lifecycle commands and trash
  directory, but does not explain how the package location and tracked state
  change between those steps.
- **Scope:** Documentation only; match the behavior in `lib/retention.ts`.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] The example explains that quarantine moves the package under
        `.pi-retention-trash/` and records its path.
  - [x] It explains that restore returns the package and purge permanently
        deletes the quarantined copy (including the confirmation prompt).
  - [x] Commands, paths, and state changes match the implementation.
  - [x] `npm run ci` passes.

<a id="seed-10"></a>

### SEED-10 — Test extension `tool_call` usage synchronization

- **Status:** Shipped on `main` in DOT-4002
  (`tests/retention-tool-call-usage.test.mjs`).
- **Problem:** `loadSyncedProjectRetention` has indirect usage-sync coverage,
  but no test directly exercises `syncRecordUsage` or the extension's
  `tool_call` handler and its persistence of matching tool usage.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~60 min.
- **Acceptance criteria:**
  - [x] A temp-project test invokes the registered `tool_call` handler with a
        matching package tool name and verifies usage, timestamps, and due date
        are saved to the manifest and sidecar.
  - [x] A nonmatching tool name leaves tracked usage unchanged.
  - [x] `npm run ci` passes.

<a id="seed-11"></a>

### SEED-11 — Unit-test settings-entry path resolution

- **Status:** Shipped on `main` in DOT-4751
  (`tests/settings-entry-paths.test.mjs`).
- **Problem:** `isLocalPackageEntry`, `resolvePackageEntry` and
  `normalizeRootPath` in `lib/retention.ts` have no direct test, although
  quarantine drops a `.pi/settings.json` entry by comparing resolved paths and
  restore re-adds `originalPackageEntry` verbatim. A regression in that
  relative-vs-absolute handling would leave a stale or duplicate `packages`
  entry behind.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] A test asserts `isLocalPackageEntry` accepts relative and absolute
        paths and rejects `npm:`, `git:`, `http:`, `https:` and `file:`
        entries, blank strings, and non-strings.
  - [x] A test asserts `resolvePackageEntry` resolves a relative entry against
        the project root, leaves an absolute entry alone, and that
        `normalizeRootPath` collapses `.` and `..` segments so both spellings
        of one root compare equal.
  - [x] A test asserts the quarantine settings filter removes a
        `./packages/<name>` entry when the record's `rootPath` is the resolved
        absolute path.
  - [x] `npm run ci` passes.

<a id="seed-12"></a>

### SEED-12 — Unit-test kind TTL defaults and `applyPin` transitions

- **Status:** Shipped on `main` in DOT-4752
  (`tests/retention-kind-ttl.test.mjs`).
- **Problem:** `getKindDefaults` and `applyPin` in `lib/retention.ts` are only
  exercised indirectly through the extension command handlers
  (`tests/retention-pin-unpin-command.test.mjs`). The skill-vs-extension TTL
  contract (`DEFAULT_SKILL_TTL_DAYS = 30`, `DEFAULT_EXTENSION_TTL_DAYS = 90`)
  and the unpin due-date recomputation have no direct assertion.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~30 min.
- **Acceptance criteria:**
  - [x] A test asserts `getKindDefaults("skill")` and
        `getKindDefaults("extension")` return the exported
        `DEFAULT_SKILL_TTL_DAYS` (30) and `DEFAULT_EXTENSION_TTL_DAYS` (90).
  - [x] A test asserts `applyPin(record, true)` pins the record, forces `state`
        back to `active`, and leaves `dueAt` untouched.
  - [x] A test asserts `applyPin(record, false, now)` recomputes `dueAt` from
        `lastUsedAt` plus `ttlDays`, falling back to `now` when `lastUsedAt` is
        empty.
  - [x] `npm run ci` passes.

<a id="seed-13"></a>

### SEED-13 — Resolve the unused `selectQuarantinedRecord` helper

- **Status:** Shipped on `main` in DOT-4753 (Option A: the helper and its
  export were removed; `tests/retention-lifecycle.test.mjs` pins the
  purge/restore candidate list).
- **Problem:** `selectQuarantinedRecord` is exported from `lib/retention.ts` but
  has no caller in `lib/` or `extensions/`: `retention:purge` and
  `retention:restore` filter `state === "quarantined"` inline and let the user
  pick. An unused exported selector invites a second, divergent ordering for
  quarantined items.
- **Scope:** Pick the smaller of two outcomes and keep the interactive
  selection behavior unchanged: remove the helper, or let it define the
  quarantined ordering the purge/restore candidate list already shows. No new
  command surface.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] `selectQuarantinedRecord` either has a caller in `lib/` or
        `extensions/`, or is removed together with its export.
  - [x] If it stays, a test pins the chosen behavior: quarantined records only,
        ordered by `displayName`, and `undefined` when nothing is quarantined
        (not applicable: Option A removed the helper together with its export).
  - [x] `retention:purge` and `retention:restore` still offer exactly the
        quarantined records, and `npm run ci` passes.

<a id="seed-14"></a>

### SEED-14 — Smoke-test the installed tarball, not just pack --dry-run

- **Status:** Shipped on `main` in DOT-5108
  (`tests/installed-package-smoke.test.mjs`, `npm run test:installed-smoke`). The
  smoke also breaks an imported payload file once and asserts the same checks fail,
  so the guard is proven sensitive rather than only green.
- **Problem:** `npm run pack:check` (`npm pack --dry-run`), referenced from
  `README.md` and `docs/release.md` as the pre-release gate, proves the file list and
  nothing about whether the packed package actually loads: a missing `pi.extensions`
  path or a broken import inside `extensions/index.ts` passes `pack --dry-run` and
  only fails for a user after `pi install`.
- **Scope:** Tests only, plus the `package.json` script that exposes it. No production
  change unless the smoke reveals a broken payload.
- **Estimate:** ~90 min.
- **Acceptance criteria:**
  - [x] `npm pack` the local package into a temp dir, install the tarball into a
        throwaway Pi agent directory, and assert the extension loads
        (`pi.extensions` resolves and no load error is reported).
  - [x] The smoke runs offline (no model call, no network) and cleans up its temp dirs.
  - [x] A new `package.json` script (`test:installed-smoke`) runs it, and `npm run ci`
        or a documented `## Development` line references it.
  - [x] `npm run ci` passes.

<a id="seed-15"></a>

### SEED-15 — Unit-test `syncRecordUsage` alias matching and state guard

- **Status:** Shipped on `main` in DOT-4922
  (`tests/retention-sync-usage.test.mjs`).
- **Problem:** `syncRecordUsage` in `lib/retention.ts` matches a lowered tool
  name against `packageAliases` exactly or with `alias:` / `alias/` prefixes,
  and skips records whose `state` is not `active`. Existing coverage drives the
  extension `tool_call` handler (`tests/retention-tool-call-usage.test.mjs`)
  and `loadSyncedProjectRetention` (`tests/retention-discovery.test.mjs`) with
  exact matching names only, so a regression in the prefix rules or the
  non-active-record guard would not fail any direct assertion.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] A test asserts `syncRecordUsage` matches an exact alias plus `alias:`
        and `alias/` prefixed tool names case-insensitively, bumping
        `usageCount` and recomputing `lastUsedAt` and `dueAt` from a fixed clock.
  - [x] A test asserts a quarantined record and a nonmatching tool name return
        `undefined` and leave the manifest records unchanged.
  - [x] `npm run ci` passes.

<a id="seed-16"></a>

### SEED-16 — Unit-test interactive command cancel and headless guards

- **Status:** Shipped on `main` in DOT-5123
  (`tests/retention-command-guards.test.mjs`).
- **Problem:** `chooseRecord` in `extensions/index.ts` returns `undefined`
  when `ctx.hasUI` is false, when the candidate list is empty, or when the
  user cancels the selection, and every interactive command
  (`retention:restore`, `retention:purge`, `retention:pin`, `retention:unpin`)
  must then leave record state untouched. Existing command tests
  (`tests/retention-pin-unpin-command.test.mjs`,
  `tests/retention-lifecycle.test.mjs`) always pick the first option, so a
  regression that acts on a cancelled or headless selection would not fail
  any assertion.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] A test drives `retention:restore` and `retention:purge` with a
        cancelled selection (`ui.select` resolves `undefined`) and asserts the
        manifest records, sidecars, and package directories are unchanged
        (also covered for `retention:pin` / `retention:unpin`, plus a returned
        label that is not in the option list).
  - [x] A test asserts the same commands skip the selection prompt entirely
        when `ctx.hasUI` is false or no candidate matches, leaving record
        state unchanged.
  - [x] `npm run ci` passes.

<a id="seed-19"></a>

### SEED-19 — Pin `createRecordFromDiscovery` identity and sidecar merge precedence

- **Status:** Shipped on `main` in DOT-5258
  (`tests/retention-record-identity.test.mjs`).
- **Problem:** `createRecordFromDiscovery` in `lib/retention.ts:273-296`
  derives `id` from `slugify(packageName)` (falling back to the slugified
  root basename) unless an existing id is supplied, and `hydrateManifest`
  (`lib/retention.ts:342-371`) merges `{...existing, ...sidecar, ...discovery
  fields}`, so a stale sidecar silently outranks the project manifest for
  `ttlDays` / `usageCount` / `lastUsedAt`. No test calls
  `createRecordFromDiscovery` directly today.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] A test asserts `createRecordFromDiscovery` slugifies the package name
        into `id`, falls back to the slugified root basename when the name
        has no slug characters, and keeps an existing `id` verbatim.
  - [x] A test pins the current merge precedence: for a discovered root, the
        sidecar's `ttlDays` / `usageCount` / `lastUsedAt` win over the project
        manifest's values in `hydrateManifest`.
  - [x] `npm run ci` passes.

<a id="seed-17"></a>

### SEED-17 — Pin which record wins when two records share an alias

- **Status:** Shipped on `main` in DOT-5259
  (`tests/retention-alias-order.test.mjs`). The tests also assert the
  `packageAliases` collisions that make the ordering reachable (`@scope/pi-x`
  vs `pi-x`, and two display names that slugify equal) on a fixed ISO clock,
  and both a `find()` → `findLast()` and an active-first mutation of
  `syncRecordUsage` were verified to fail them. The quarantined-first
  swallow itself stays shipped behaviour; preferring the active match is
  [SEED-21](#seed-21).
- **Problem:** `syncRecordUsage` in `lib/retention.ts:478-482` takes the
  first record whose aliases match in manifest order (`find()`), then
  applies the `state === "active"` guard to that single match. A
  quarantined first match therefore returns `undefined` even when a later
  active record shares the same alias, and no test pins this ordering.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] A test pins the current ordering: with a quarantined record before
        an active record that shares an alias, `syncRecordUsage` returns
        `undefined` and leaves both records' usage untouched.
  - [x] A test asserts the active record is bumped when it comes first in
        manifest order.
  - [x] `npm run ci` passes.

<a id="seed-18"></a>

### SEED-18 — Assert the installed package protects itself as the self root

- **Status:** Shipped on `main` in DOT-5260
  (`tests/installed-package-smoke.test.mjs`). The smoke now drives
  `retention:init` and `retention:confirm` through the packed payload, and
  rewrites the saved record as expired and unpinned once so hydration has to
  re-derive the pin and the `self-protected` marker from the payload's own
  location instead of trusting the stored copy.
- **Problem:** `SELF_ROOT` in `lib/retention.ts` is derived from the module's own
  location, and hydration pins that record with the `self-protected` note so that
  `retention:confirm` never quarantines the tracker itself. Existing coverage drives
  that path from the repository checkout, where the derived root and the checkout
  trivially agree. `tests/installed-package-smoke.test.mjs` boots the packed tarball
  but only reads `get_commands`, so a payload that keeps loading while `lib/` or
  `extensions/` moves inside the package could leave the self root pointing at the
  wrong directory.
- **Scope:** Tests only, extending the installed-tarball smoke. No production change
  unless the smoke reveals a broken payload.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [x] The throwaway project declares the installed tarball in `.pi/settings.json`,
        runs `retention:init` through the Pi host, and asserts the saved manifest
        holds a `pinned` record carrying the `self-protected` note.
  - [x] A test asserts that record's `rootPath` is the installed package inside the
        temporary agent directory, not the checkout.
  - [x] `retention:confirm` in that project leaves the installed package in place.
  - [x] `npm run ci` passes.

## Maintenance seed backlog

Each seed is intentionally scoped to **30–90 minutes** and lists concrete
acceptance criteria so the weekly maintenance seed planner can promote it into a
backlog issue without re-scoping. Seeds are candidates, not commitments — pick
one per maintenance window.

<a id="seed-21"></a>

### SEED-21 — Prefer the active record when a quarantined namesake shadows it

- **Problem:** `syncRecordUsage` in `lib/retention.ts:478-482` keeps the
  first alias match in manifest order (`find()`) and applies the
  `state === "active"` guard to that single record.
  `tests/retention-alias-order.test.mjs` (DOT-5259,
  [SEED-17](#seed-17)) pins the consequence: when a quarantined record
  shares an alias with a later active record — reachable from roots such as
  `@scope/pi-x` and `pi-x`, or two display names that slugify equal — the
  tool call bumps neither record, so the active root keeps a stale `dueAt`
  and `retention:confirm` can offer to quarantine a package that was just
  used. Because `hydrateManifest` sorts records by `displayName`, the
  losing order depends on names the user does not control.
- **Scope:** Behaviour change confined to `syncRecordUsage`: select the
  first **active** alias match in manifest order and return `undefined`
  only when every match is quarantined. No new command surface and no
  manifest format change. Update the DOT-5259 pin to the new contract, and
  bump the patch version with a `CHANGELOG.md` entry because shipped
  behaviour changes.
- **Estimate:** ~60 min.
- **Acceptance criteria:**
  - [ ] `syncRecordUsage` bumps the first active record whose aliases
        match, in manifest order, and returns `undefined` when no active
        record matches.
  - [ ] `tests/retention-alias-order.test.mjs` asserts the new contract on
        the same fixed ISO clock, including that an all-quarantined
        collision still leaves both records untouched.
  - [ ] `package.json` patch bump, a `CHANGELOG.md` entry, and
        `npm run ci` passes.

<a id="seed-20"></a>

### SEED-20 — Unit-test `slugify` for the record ids and trash names it feeds

- **Problem:** `slugify` in `lib/retention.ts:104-110` is exported and feeds
  `createRecordFromDiscovery` record ids, `packageAliases`, and the
  `quarantineRecord` trash directory name, but no test calls it directly;
  `tests/retention-record-identity.test.mjs` only observes it through the
  derived `id`. Its rules (trim, lowercase, collapse every non-`[a-z0-9]` run
  to one `-`, strip edge dashes) mean a name without ASCII alphanumerics slugs
  to `""` and a partially ASCII name such as `pi-日本語` collapses to `pi`, so
  two different roots can share a record id, and `quarantineRecord` can build a
  trash directory whose name starts with a bare `-<timestamp>`.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~30 min.
- **Acceptance criteria:**
  - [ ] A test asserts `slugify` trims, lowercases, collapses separator runs to
        a single `-`, and strips leading and trailing dashes.
  - [ ] A test asserts the empty-result inputs (no slug characters, punctuation
        only) and pins what `quarantineRecord` names the trash directory when
        both `displayName` and `packageName` slugify to `""`.
  - [ ] `npm run ci` passes.

<a id="seed-22"></a>

### SEED-22 — Unit-test the `retention:report --due` command handler

- **Problem:** `hasFlag` (`lib/flags.ts:1-3`) is covered by `tests/flags.test.mjs`
  and `formatReport(..., { dueOnly })` by `tests/retention-core.test.mjs`, but
  nothing drives the `retention:report` handler in `extensions/index.ts:84-93`
  that joins the two: it reads the raw `args` string, derives `dueOnly`, notifies
  the rendered report, and saves the usage-synced manifest and sidecars. A
  handler that drops `args`, matches the wrong flag, or notifies without saving
  keeps every existing test green while `--due` silently returns the full report
  or each report loses the usage it just synced.
- **Scope:** Tests only. No production change unless a test reveals a bug.
- **Estimate:** ~45 min.
- **Acceptance criteria:**
  - [ ] A temp-project test calls the registered `retention:report` handler with
        `"--due"` over one due and one not-yet-due record and asserts the
        notified text lists only the due record and ends with `due today: 1`.
  - [ ] The same handler called without arguments lists both records and omits
        the `due today:` footer, so the default report output stays pinned.
  - [ ] A test asserts the handler persists the sync it performs: with the
        project declaring a local package named `pi-retention`, one report run
        bumps that record's `usageCount` in the saved manifest and its sidecar
        and recomputes `dueAt` from the synced `lastUsedAt`.
  - [ ] `npm run ci` passes.

## How seeds are picked

1. The weekly maintenance seed planner reads this backlog and the current
   release status above.
2. One seed is promoted to a backlog issue per maintenance window, scoped to the
   listed acceptance criteria (no re-scoping needed).
3. When a seed ships, record it under `## Completed maintenance seeds` without
   renumbering it, then replace it with genuinely open work. The smoke test
   verifies that at least three estimated live candidates remain and excludes
   completed seeds.
