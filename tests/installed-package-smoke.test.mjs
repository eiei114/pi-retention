import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import test from "node:test";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  EXTENSION_LOAD_ERROR_PATTERN,
  parseJsonLines,
  UNHANDLED_ERROR_PATTERN,
} from "../scripts/pi-sdk-smoke-contract.mjs";

// `npm pack --dry-run` only proves the file list. This smoke packs the tarball
// for real, installs it into a throwaway Pi agent directory and boots the Pi
// host against it, so a missing `pi.extensions` path or a broken import inside
// the payload fails here instead of on a user's machine after `pi install`.
//
// The second test drives `retention:init` and `retention:confirm` through the
// same installed payload, because `SELF_ROOT` is derived from the location of
// the loaded `lib/retention.ts`. A payload that keeps loading while `lib/` or
// `extensions/` moves inside the package would still register its commands and
// only lose the self-protection that keeps `retention:confirm` from quarantining
// the tracker itself.
//
// The smoke stays offline. `npm pack` reads the local tree, the Pi host runs
// with `--offline`/`PI_OFFLINE=1`, no model is selected and no request is sent.
// What `pi install` would fetch from the registry is stood in for by the
// checkout's already installed dependency tree, linked into the packed package
// so the extension resolves its declared runtime dependencies.

const checkout = resolve(import.meta.dirname, "..");
const piPackage = "@earendil-works/pi-coding-agent";
const expectedCommands = [
  "retention:init",
  "retention:report",
  "retention:confirm",
  "retention:restore",
  "retention:purge",
  "retention:pin",
  "retention:unpin",
];
const commandTimeoutMs = 120_000;
const cleanupGraceMs = 10_000;
// The marker `applySelfProtectionNote` writes is spelled out here on purpose:
// reading it from the checkout's `lib/retention.ts` would keep the assertion
// green even if the packed payload shipped a different marker.
const selfProtectionNote = "self-protected";
const expiredAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? checkout,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
    input: options.input,
    maxBuffer: 16 * 1024 * 1024,
    shell: options.shell ?? false,
    timeout: commandTimeoutMs,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`${command} could not run: ${result.error.message}`);
  }
  return result;
}

// Resolve npm without relying on a shell: `npm run` exports the CLI entry, and
// a bare `node --test` run is covered by the CLI shipped next to node itself.
function npmInvocation() {
  const fromEnvironment = process.env.npm_execpath;
  if (fromEnvironment && fromEnvironment.endsWith(".js") && existsSync(fromEnvironment)) {
    return { command: process.execPath, args: [fromEnvironment], shell: false };
  }
  const bundled = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(bundled)) {
    return { command: process.execPath, args: [bundled], shell: false };
  }
  return { command: process.platform === "win32" ? "npm.cmd" : "npm", args: [], shell: process.platform === "win32" };
}

async function insideDirectory(candidate, parent) {
  const [resolvedCandidate, resolvedParent] = await Promise.all([realpath(candidate), realpath(parent)]);
  const relativePath = relative(resolvedParent, resolvedCandidate);
  return relativePath !== "" && !relativePath.startsWith("..") && !isAbsolute(relativePath);
}

async function piCliPath() {
  const manifest = JSON.parse(
    await readFile(resolve(checkout, "node_modules", ...piPackage.split("/"), "package.json"), "utf8"),
  );
  return resolve(checkout, "node_modules", ...piPackage.split("/"), manifest.bin.pi);
}

function piHostArgs(cli, agentDir) {
  return [
    cli,
    "--agent-dir",
    agentDir,
    "--offline",
    "--no-session",
    "--no-tools",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--no-mcp",
    "--approve",
    "--mode",
    "rpc",
  ];
}

function piHostEnv(agentDir) {
  return {
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: join(agentDir, "sessions"),
    PI_OFFLINE: "1",
    PI_TELEMETRY: "0",
  };
}

function runPiHost({ agentDir, cli, projectDir }) {
  const result = run(process.execPath, piHostArgs(cli, agentDir), {
    cwd: projectDir,
    env: piHostEnv(agentDir),
    input: `${JSON.stringify({ type: "get_commands", id: "installed-tarball" })}\n`,
  });
  const rows = parseJsonLines(result.stdout);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    response: rows.find((row) => row?.type === "response" && row.id === "installed-tarball"),
    extensionErrors: rows.filter((row) => row?.type === "extension_error"),
  };
}

// `get_commands` answers inline, so `runPiHost` can end stdin together with the
// request. Extension commands cannot: the RPC host shuts down as soon as stdin
// ends, which races the `prompt` response and the command's `notify` row. This
// session keeps the same offline host open until both rows are read, the way
// `scripts/pi-sdk-smoke.mjs` already drives it.
function openPiSession({ agentDir, cli, projectDir }) {
  const child = spawn(process.execPath, piHostArgs(cli, agentDir), {
    cwd: projectDir,
    env: { ...process.env, ...piHostEnv(agentDir) },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const rows = [];
  const waiters = new Set();
  let stdout = "";
  let stderr = "";
  let partialLine = "";
  let nextRequestId = 0;

  const closed = new Promise((resolveClose) => {
    child.once("close", (code, signal) => resolveClose({ code, signal }));
  });
  const failWaiters = (error) => {
    for (const waiter of [...waiters]) waiter.reject(error);
  };
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
    partialLine += chunk.toString();
    const lines = partialLine.split(/\r?\n/);
    partialLine = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        rows.push(row);
        for (const waiter of [...waiters]) waiter.check(row);
      } catch {
        // Non-JSON output stays in the captured stdout for the error scan.
      }
    }
  });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  child.once("close", () => failWaiters(new Error("the Pi host exited before answering its RPC request")));
  child.once("error", (error) => failWaiters(error));

  const deadline = setTimeout(() => {
    failWaiters(new Error(`the Pi host exceeded its ${commandTimeoutMs}ms RPC deadline`));
    child.kill();
  }, commandTimeoutMs);

  // The predicate sees every row collected so far, so a test can wait for the
  // second notification of one command instead of the first.
  function waitForRow(predicate, description) {
    const matches = (row) => predicate(row, rows) === true;
    const existing = rows.find(matches);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolveRow, rejectRow) => {
      const waiter = {
        check(row) {
          if (!matches(row)) return;
          waiters.delete(waiter);
          resolveRow(row);
        },
        reject(error) {
          waiters.delete(waiter);
          rejectRow(new Error(`the Pi host never produced ${description}: ${error.message}`));
        },
      };
      waiters.add(waiter);
    });
  }

  function request(type, fields = {}) {
    if (child.exitCode !== null || child.signalCode !== null || !child.stdin.writable) {
      return Promise.reject(new Error(`the Pi host closed its RPC stdin before the ${type} request`));
    }
    const id = `installed-rpc-${++nextRequestId}`;
    const response = waitForRow((row) => row?.type === "response" && row.id === id, `${type} response`);
    child.stdin.write(`${JSON.stringify({ type, ...fields, id })}\n`);
    return response;
  }

  async function waitForCloseWithin(milliseconds) {
    let timer;
    const grace = new Promise((resolveGrace) => {
      timer = setTimeout(() => resolveGrace(undefined), Math.max(1, milliseconds));
    });
    const result = await Promise.race([closed, grace]);
    clearTimeout(timer);
    return result;
  }

  let closePromise;
  function close() {
    closePromise ??= (async () => {
      clearTimeout(deadline);
      if (child.exitCode === null && child.signalCode === null && child.stdin.writable) child.stdin.end();
      let result = await waitForCloseWithin(cleanupGraceMs);
      if (!result && child.exitCode === null && child.signalCode === null) {
        child.kill();
        result = await waitForCloseWithin(cleanupGraceMs);
        if (!result && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
      return {
        code: result?.code ?? child.exitCode ?? undefined,
        output: `${stdout}${partialLine}${stderr}`,
        extensionErrors: rows.filter((row) => row?.type === "extension_error"),
      };
    })();
    return closePromise;
  }

  return { request, waitForRow, close };
}

function notification(message) {
  return (row) => row?.type === "extension_ui_request"
    && row.method === "notify"
    && typeof row.message === "string"
    && row.message.includes(message);
}

function notificationCount(message, count) {
  return (_row, rows) => rows.filter(notification(message)).length >= count;
}

async function createInstalledSandbox() {
  // Node resolves ESM module URLs to real paths, so the installed package's
  // `SELF_ROOT` is canonicalized. Resolve the throwaway directory once here so
  // settings, discovery and `SELF_ROOT` compare the same path on platforms
  // where `tmpdir()` is a symlink (macOS `/var` -> `/private/var`).
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "pi-retention-installed-")));
  const agentDir = join(sandbox, "agent");
  const projectDir = join(sandbox, "project");
  const packDir = join(sandbox, "pack");
  const agentNodeModules = join(agentDir, "node_modules");
  await mkdir(packDir, { recursive: true });
  await mkdir(agentNodeModules, { recursive: true });
  await mkdir(join(projectDir, ".pi"), { recursive: true });
  await writeFile(join(projectDir, ".pi", "settings.json"), `${JSON.stringify({ packages: [] }, null, 2)}\n`, "utf8");
  return { sandbox, agentDir, projectDir, packDir, agentNodeModules };
}

// Pack the checkout, extract the tarball where `pi install` would put it, and
// declare it in the agent settings so the host loads it as a package.
async function installPackedTarball({ agentDir, packDir, agentNodeModules }) {
  const npm = npmInvocation();
  const pack = run(npm.command, [...npm.args, "pack", "--pack-destination", packDir], {
    env: { npm_config_audit: "false", npm_config_fund: "false", npm_config_offline: "true" },
    shell: npm.shell,
  });
  assert.equal(pack.status, 0, `npm pack failed:\n${pack.stdout}${pack.stderr}`);
  const tarball = (await readdir(packDir)).find((entry) => entry.endsWith(".tgz"));
  assert.ok(tarball, `npm pack should write a tarball into ${packDir}`);

  // Extract through a relative path: GNU tar reads `C:` in an absolute
  // Windows path as a remote host, and bsdtar has no equivalent escape.
  const extract = run("tar", ["-xzf", relative(agentNodeModules, join(packDir, tarball))], { cwd: agentNodeModules });
  assert.equal(extract.status, 0, `tar should extract ${tarball}:\n${extract.stdout}${extract.stderr}`);

  const packedManifest = JSON.parse(await readFile(join(agentNodeModules, "package", "package.json"), "utf8"));
  const installedDir = join(agentNodeModules, ...packedManifest.name.split("/"));
  await mkdir(dirname(installedDir), { recursive: true });
  await rename(join(agentNodeModules, "package"), installedDir);

  const extensions = packedManifest.pi?.extensions;
  assert.deepEqual(
    extensions,
    ["./extensions"],
    "the packed manifest should declare the shipped extension entry under pi.extensions",
  );
  for (const entry of extensions) {
    const entryPath = resolve(installedDir, entry);
    assert.ok(existsSync(entryPath), `pi.extensions entry ${entry} should exist in the packed tarball`);
    assert.ok(
      await insideDirectory(entryPath, installedDir),
      `pi.extensions entry ${entry} should stay inside the packed package`,
    );
  }

  const dependencyDir = join(installedDir, "node_modules");
  await mkdir(dependencyDir, { recursive: true });
  for (const name of Object.keys(packedManifest.dependencies ?? {})) {
    const source = join(checkout, "node_modules", ...name.split("/"));
    assert.ok(
      existsSync(source),
      `run npm install first: the packed dependency ${name} is missing from the checkout`,
    );
    const linkPath = join(dependencyDir, ...name.split("/"));
    await mkdir(dirname(linkPath), { recursive: true });
    await symlink(source, linkPath, process.platform === "win32" ? "junction" : "dir");
  }

  const packageSource = `./node_modules/${packedManifest.name}`;
  await writeFile(join(agentDir, "settings.json"), `${JSON.stringify({ packages: [packageSource] }, null, 2)}\n`, "utf8");

  return { installedDir, packedManifest, packageSource };
}

async function readProjectManifest(projectDir) {
  return parseYaml(await readFile(join(projectDir, ".pi", ".pi-retention-project.yaml"), "utf8"));
}

function hasSelfProtectionNote(record) {
  return String(record?.notes ?? "")
    .split(";")
    .map((segment) => segment.trim())
    .includes(selfProtectionNote);
}

async function assertInstalledPackageUntouched(projectDir, installedDir, step) {
  const trashDir = join(projectDir, ".pi-retention-trash");
  const trashed = existsSync(trashDir) ? await readdir(trashDir) : [];
  assert.deepEqual(
    trashed,
    [],
    `${step} should leave ${trashDir} empty, found:\n${trashed.join("\n")}`,
  );
  assert.ok(
    existsSync(join(installedDir, "extensions", "index.ts")),
    `${step} should keep the installed package in place at ${installedDir}`,
  );
  const settings = JSON.parse(await readFile(join(projectDir, ".pi", "settings.json"), "utf8"));
  assert.deepEqual(
    settings.packages,
    [installedDir],
    `${step} should keep the installed package declared in the project settings`,
  );
}

test("the packed tarball loads as an installed Pi package", async (t) => {
  const layout = await createInstalledSandbox();
  const { sandbox, agentDir, projectDir } = layout;

  try {
    const { installedDir, packageSource } = await installPackedTarball(layout);

    const cli = await piCliPath();
    const loaded = runPiHost({ agentDir, cli, projectDir });
    assert.equal(loaded.status, 0, `the Pi host should load the installed tarball:\n${loaded.output}`);
    assert.doesNotMatch(loaded.output, EXTENSION_LOAD_ERROR_PATTERN, `the Pi host reported a load error:\n${loaded.output}`);
    assert.doesNotMatch(loaded.output, UNHANDLED_ERROR_PATTERN, `the Pi host reported an unhandled error:\n${loaded.output}`);
    assert.deepEqual(loaded.extensionErrors, [], `the Pi host reported extension errors:\n${loaded.output}`);
    assert.equal(loaded.response?.success, true, `get_commands should succeed:\n${loaded.output}`);

    const packageCommands = (loaded.response.data?.commands ?? []).filter(
      (command) => command?.sourceInfo?.origin === "package",
    );
    assert.deepEqual(
      packageCommands.map((command) => command.name).sort(),
      [...expectedCommands].sort(),
      "the installed tarball should register every retention command",
    );
    for (const command of packageCommands) {
      assert.equal(
        command.sourceInfo.source,
        packageSource,
        `${command.name} should come from the package declared in the agent settings`,
      );
      assert.ok(
        await insideDirectory(command.sourceInfo.path, installedDir),
        `${command.name} should load from the installed package at ${installedDir}, got ${command.sourceInfo.path}`,
      );
    }

    // A smoke that cannot fail proves nothing: break an import inside the
    // packed payload and confirm the same assertions reject it.
    await t.test("the same assertions fail when the packed payload is broken", async () => {
      const importedModule = resolve(installedDir, "lib", "retention.ts");
      assert.ok(existsSync(importedModule), "the packed tarball should ship the module extensions/index.ts imports");
      await rm(importedModule, { force: true });
      const broken = runPiHost({ agentDir, cli, projectDir });
      assert.notEqual(broken.status, 0, `the Pi host should exit non-zero without ${importedModule}:\n${broken.output}`);
      assert.match(
        broken.output,
        EXTENSION_LOAD_ERROR_PATTERN,
        `the Pi host should report the broken payload, got:\n${broken.output}`,
      );
      const brokenCommands = (broken.response?.data?.commands ?? []).filter(
        (command) => command?.sourceInfo?.origin === "package",
      );
      assert.deepEqual(brokenCommands, [], "a broken payload should not register retention commands");
    });
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }

  await assert.rejects(
    async () => realpath(sandbox),
    { code: "ENOENT" },
    "the smoke should remove its temporary agent, project and pack directories",
  );
});

test("the installed tarball protects itself as the self root", async () => {
  const layout = await createInstalledSandbox();
  const { sandbox, agentDir, projectDir } = layout;

  try {
    const { installedDir } = await installPackedTarball(layout);

    // The throwaway project declares the installed package itself, so discovery
    // resolves the directory the packed `lib/retention.ts` derives `SELF_ROOT`
    // from. Relative entries would resolve against the project instead.
    await writeFile(
      join(projectDir, ".pi", "settings.json"),
      `${JSON.stringify({ packages: [installedDir] }, null, 2)}\n`,
      "utf8",
    );

    const cli = await piCliPath();
    const session = openPiSession({ agentDir, cli, projectDir });
    let closed;
    try {
      const init = await session.request("prompt", { message: "/retention:init" });
      assert.equal(init.success, true, `retention:init should be accepted by the Pi host:\n${JSON.stringify(init)}`);
      assert.equal(
        init.data?.disposition,
        "handled",
        `the installed extension should handle retention:init:\n${JSON.stringify(init)}`,
      );
      await session.waitForRow(notification("Retention initialized:"), "the retention:init notification");

      const initialized = await readProjectManifest(projectDir);
      const protectedRecords = (initialized.records ?? []).filter(hasSelfProtectionNote);
      assert.equal(
        protectedRecords.length,
        1,
        `the saved manifest should hold exactly one ${selfProtectionNote} record:\n${stringifyYaml(initialized)}`,
      );
      const [selfRecord] = protectedRecords;
      assert.equal(selfRecord.pinned, true, `the ${selfProtectionNote} record should be pinned:\n${JSON.stringify(selfRecord)}`);
      assert.equal(
        await realpath(selfRecord.rootPath),
        await realpath(installedDir),
        `the self root should be the installed package, got ${selfRecord.rootPath}`,
      );
      assert.ok(
        await insideDirectory(selfRecord.rootPath, agentDir),
        `the self root should sit inside the temporary agent directory, got ${selfRecord.rootPath}`,
      );
      assert.notEqual(
        await realpath(selfRecord.rootPath),
        await realpath(checkout),
        "the self root should not be the repository checkout",
      );
      assert.equal(
        await insideDirectory(selfRecord.rootPath, checkout),
        false,
        `the self root should not resolve into the repository checkout, got ${selfRecord.rootPath}`,
      );

      const confirm = await session.request("prompt", { message: "/retention:confirm" });
      assert.equal(confirm.success, true, `retention:confirm should be accepted by the Pi host:\n${JSON.stringify(confirm)}`);
      assert.equal(
        confirm.data?.disposition,
        "handled",
        `the installed extension should handle retention:confirm:\n${JSON.stringify(confirm)}`,
      );
      await session.waitForRow(notification("No expired candidate found."), "the retention:confirm notification");
      await assertInstalledPackageUntouched(projectDir, installedDir, "retention:confirm");

      // A confirm against a root that is not due yet proves little on its own,
      // so rewrite the saved record as expired and unpinned and drop the
      // sidecar that repeats it. The next command has to re-derive the pin and
      // the marker from the packed payload's own location instead of trusting
      // the stored copy, which is exactly what a payload whose `lib/` moved
      // inside the package would get wrong.
      const forcedManifest = {
        ...initialized,
        records: initialized.records.map((record) => {
          const expiredRecord = { ...record, pinned: false, dueAt: expiredAt };
          delete expiredRecord.notes;
          return expiredRecord;
        }),
      };
      await writeFile(
        join(projectDir, ".pi", ".pi-retention-project.yaml"),
        stringifyYaml(forcedManifest),
        "utf8",
      );
      await rm(join(installedDir, ".pi-retention.yaml"), { force: true });

      const forcedConfirm = await session.request("prompt", { message: "/retention:confirm" });
      assert.equal(
        forcedConfirm.success,
        true,
        `the expired retention:confirm should be accepted by the Pi host:\n${JSON.stringify(forcedConfirm)}`,
      );
      assert.equal(
        forcedConfirm.data?.disposition,
        "handled",
        `the installed extension should handle the expired retention:confirm:\n${JSON.stringify(forcedConfirm)}`,
      );
      await session.waitForRow(
        notificationCount("No expired candidate found.", 2),
        "the expired retention:confirm notification",
      );
      await assertInstalledPackageUntouched(projectDir, installedDir, "the expired retention:confirm");

      const afterConfirm = await readProjectManifest(projectDir);
      const rehydrated = (afterConfirm.records ?? []).filter(hasSelfProtectionNote);
      assert.equal(
        rehydrated.length,
        1,
        `hydration should re-apply the ${selfProtectionNote} note:\n${stringifyYaml(afterConfirm)}`,
      );
      assert.equal(
        rehydrated[0].pinned,
        true,
        `hydration should re-pin the expired self root:\n${stringifyYaml(afterConfirm)}`,
      );
      assert.equal(
        await realpath(rehydrated[0].rootPath),
        await realpath(installedDir),
        `hydration should keep the installed package as the self root, got ${rehydrated[0].rootPath}`,
      );

      closed = await session.close();
    } finally {
      closed ??= await session.close();
    }

    assert.equal(closed.code, 0, `the Pi host should exit cleanly after the retention commands:\n${closed.output}`);
    assert.doesNotMatch(closed.output, EXTENSION_LOAD_ERROR_PATTERN, `the Pi host reported a load error:\n${closed.output}`);
    assert.doesNotMatch(closed.output, UNHANDLED_ERROR_PATTERN, `the Pi host reported an unhandled error:\n${closed.output}`);
    assert.deepEqual(closed.extensionErrors, [], `the Pi host reported extension errors:\n${closed.output}`);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }

  await assert.rejects(
    async () => realpath(sandbox),
    { code: "ENOENT" },
    "the self-root smoke should remove its temporary agent, project and pack directories",
  );
});
