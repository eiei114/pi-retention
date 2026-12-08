import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

function runPiHost({ agentDir, cli, projectDir }) {
  const result = run(
    process.execPath,
    [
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
    ],
    {
      cwd: projectDir,
      env: {
        PI_CODING_AGENT_DIR: agentDir,
        PI_CODING_AGENT_SESSION_DIR: join(agentDir, "sessions"),
        PI_OFFLINE: "1",
        PI_TELEMETRY: "0",
      },
      input: `${JSON.stringify({ type: "get_commands", id: "installed-tarball" })}\n`,
    },
  );
  const rows = parseJsonLines(result.stdout);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    response: rows.find((row) => row?.type === "response" && row.id === "installed-tarball"),
    extensionErrors: rows.filter((row) => row?.type === "extension_error"),
  };
}

test("the packed tarball loads as an installed Pi package", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "pi-retention-installed-"));
  const agentDir = join(sandbox, "agent");
  const projectDir = join(sandbox, "project");
  const packDir = join(sandbox, "pack");
  const agentNodeModules = join(agentDir, "node_modules");

  try {
    await mkdir(packDir, { recursive: true });
    await mkdir(agentNodeModules, { recursive: true });
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(join(projectDir, ".pi", "settings.json"), `${JSON.stringify({ packages: [] }, null, 2)}\n`, "utf8");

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
