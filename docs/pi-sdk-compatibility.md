## Pi SDK 1.8.0 compatibility

`pi-retention` is verified against the frozen Pi SDK wave:

- `@earendil-works/pi-agent-core`: `1.8.0`
- `@earendil-works/pi-ai`: `1.8.0`
- `@earendil-works/pi-coding-agent`: `1.8.0`
- `@earendil-works/pi-tui`: `1.8.0`

These are exact dev/test pins only. Public peer dependency ranges remain `*`,
so the published package still installs against whatever Pi SDK the host
provides.

This package registers **commands and event handlers only**. It does not
register custom tools, skills, prompt templates, themes, or TUI components, and
it declares no TypeBox schemas. The surfaces it uses — `pi.registerCommand`,
`pi.on("session_start")`, `pi.on("tool_call")`, `ctx.hasUI`,
`ctx.ui.notify` / `confirm` / `select`, `ctx.cwd` — typecheck and load on
1.8.0 without API migration.

### 1.7.0 and 1.8.0 migration notes

The official [Pi v1.7.0 release notes](https://github.com/earendil-works/pi/releases/tag/v1.7.0)
and [Pi v1.8.0 release notes](https://github.com/earendil-works/pi/releases/tag/v1.8.0)
list three 1.8.0 breaking changes and one 1.7.0 breaking change. None of them
reaches this package:

- `getShellConfig()` now returns `commandTransport: "env"` for Git Bash and
  other `bash.exe` on Windows, so an extension that spawns the shell from it has
  to put the command in the variable named by the new `SHELL_COMMAND_ENV_VAR`
  export instead of appending it to `args`
  ([#12340](https://github.com/earendil-works/pi/issues/12340)). Nothing here
  calls `getShellConfig()`: the smoke harness selects the native shell itself
  (Windows PowerShell on Windows, `/bin/sh` on POSIX) and passes the command as
  an argument vector, so `host_shell` is unaffected. A future `retention:*`
  command that spawns a shell through `getShellConfig()` must set that variable.
- `SessionManager.open(path)` without `sessionDir` now creates new sessions in
  the default directory of the session's cwd, and `usesDefaultSessionDir()`
  reports whether a custom directory was given. This package never touches
  `SessionManager` or Pi's session store: retention state is its own
  `.pi/.pi-retention-project.yaml` under `ctx.cwd`, and the harness only sets
  `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR` to keep its sandbox
  isolated.
- OpenRouter's chat-completions image API was renamed from `openrouter-images`
  to `openrouter-chat-images`. That is provider and model-store configuration;
  this package declares no models and makes no model requests.
- 1.7.0 removed install telemetry reporting, the `enableInstallTelemetry`
  setting and the `PI_TELEMETRY` environment variable. This package reports
  nothing, so the removal is inert; the `PI_TELEMETRY=0` the smoke harness still
  exports is ignored by 1.7.0 and later hosts and only documents intent.

The new 1.8.0 extension API `pi.appendUsage()` is deliberately unused: retention
counts package usage from `tool_call` events, and recording model usage would
change what the report shows the user.

The 1.6.0 extension component contract — `render()` returns `readonly string[]`
and `Container` returns the same cached array while its children are unchanged
([#9549](https://github.com/earendil-works/pi/issues/9549)) — still does not
apply: `extensions/index.ts` and `extensions/confirm-candidate.ts` never call
`render()` and never construct a `Container` or any other
`@earendil-works/pi-tui` component. Nothing in this repository imports
`@earendil-works/pi-tui` at runtime — it is a dev/test pin that mirrors the
host's own copy — and no render output is mutated anywhere. The real-host smoke
harness (which loads the extension into the actual pinned 1.8.0 Pi RPC host)
re-verifies this after the bump.

The 1.5.0 tool-argument validation move to `@earendil-works/pi-schema` still
does not apply here, and its guidance is unchanged: this package defines no
tools and no tool parameter schemas. If a future release adds a custom tool
here, keep the schema inside JSON Schema and validate anything outside JSON
Schema inside `execute()`. Follow the baseline guidance in
[`pi-extension-template` `docs/pi-sdk-compatibility.md`](https://github.com/eiei114/pi-extension-template/blob/main/docs/pi-sdk-compatibility.md)
for tool-bearing packages (`StringEnum` typing, `Type.Unsafe<T>` wrapping, and
importing `Type`/`Static` from `typebox` instead of `@earendil-works/pi-ai`).

`pi-coding-agent` 1.8.0 still ships `typebox` exactly at `1.3.27`, so the
lockfile keeps that version for the `typebox` peer/dev entry; moving the dev
entry off `*` toward a higher major would install a second copy next to the
host's own.

The other 1.7.0 and 1.8.0 changes (MCP `2026-07-28` and the `mcp.json` schema,
terminal program resume and `--agent-dir`, codemode image generation and
decision models, the new default models, and the RPC/session fixes) are
host-side or provider-side and do not change the retention manifest, command
handling, or startup confirmation contract. Two security bumps arrive
transitively through `pi-coding-agent` 1.8.0 and are recorded in the lockfile:
`cross-spawn` 7.1.2
([#12729](https://github.com/earendil-works/pi/issues/12729)) and `minimatch`
11.0.9. `@earendil-works/pi-schema` is now a direct dependency of
`pi-coding-agent` and `pi-mcp` as well as of `pi-agent-core` and `pi-ai`, so the
lockfile dedupes it into a single top-level `1.8.0` entry instead of the nested
per-package copies it kept at 1.7.0.

### Runtime verification

Run `npm run smoke:pi` to load the extension in the actual locally pinned Pi
host. `npm run ci` runs this harness as part of the required CI pipeline, so CI
executes the behaviour checks rather than only linting the report. The committed
result is `docs/verification/pi-sdk-smoke.json` and uses
`verification_contract=pi-sdk-behavior-v2`.

The harness asserts, against a real Pi RPC host process:

- `extension_load` — all `retention:*` commands are registered by the extension
  and the session-start hook initializes the project manifest.
- `happy_path` — `retention:init` and `retention:report` are handled by the host
  and report the configured tracked extension package.
- `error_path` — `retention:confirm` with no expired candidate is handled, adds
  no record, and notifies the user.
- `reload_cleanup` — a **second** actual Pi process re-registers the commands,
  reads the manifest written by the first process, and both processes exit with
  no unhandled, shutdown, or extension-load errors.
- `host_shell` — the native host shell launches the pinned CLI and returns its
  exact version (Windows PowerShell on Windows, `/bin/sh` on POSIX).

The harness resolves the CLI from the installed SDK manifest, checks all four
installed versions against the exact pins, and runs each case in an isolated
temporary project and agent directory, so global Pi settings are untouched.
The feature path is deterministic and offline: verification makes no paid model
requests. Pi's extension loader, host process, RPC handling, extension lifecycle,
and feature responses are real rather than mocked; provider inference is
outside this compatibility contract. Contract regression tests
(`tests/pi-sdk-smoke-contract.test.mjs`) require the reload case's
second-process response fields and reject deliberately missing or stale
responses, so the report cannot pass on exit codes alone.
