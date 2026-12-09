import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const { default: registerExtension } = await import("../extensions/index.ts");
const { getManifestPath, getTrashDir, loadManifest, quarantineRecord, saveManifestAndSidecars } = await import("../lib/retention.ts");

function registerCommands() {
  const commands = new Map();
  registerExtension({
    on: () => {},
    registerCommand: (name, command) => commands.set(name, command),
  });
  return commands;
}

// Key order matches createRecordFromDiscovery so hydration rewrites sidecars
// with the same byte layout the fixture wrote.
function trackedRecord(overrides = {}) {
  return {
    id: "demo-extension",
    kind: "extension",
    packageName: "pi-demo-extension",
    displayName: "Demo Extension",
    rootPath: join(tmpdir(), "demo-extension"),
    ttlDays: 90,
    usageCount: 2,
    lastUsedAt: "2026-01-01T00:00:00.000Z",
    dueAt: "2026-04-01T00:00:00.000Z",
    pinned: false,
    state: "active",
    originalPackageEntry: "./packages/demo-extension",
    ...overrides,
  };
}

async function setupProject(t, specs) {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-command-guards-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, ".pi"), { recursive: true });

  const records = [];
  const entries = [];
  for (const spec of specs) {
    const entry = `./packages/${spec.id}`;
    const rootPath = join(projectRoot, "packages", spec.id);
    await mkdir(rootPath, { recursive: true });
    await writeFile(join(rootPath, "package.json"), JSON.stringify({ name: `pi-${spec.id}` }), "utf8");
    await writeFile(join(rootPath, "artifact.txt"), `${spec.id} artifact`, "utf8");
    records.push(trackedRecord({
      id: spec.id,
      packageName: `pi-${spec.id}`,
      displayName: `pi-${spec.id}`,
      rootPath,
      pinned: spec.pinned ?? false,
      originalPackageEntry: entry,
    }));
    entries.push(entry);
  }
  await writeFile(join(projectRoot, ".pi", "settings.json"), `${JSON.stringify({ packages: entries }, null, 2)}\n`, "utf8");

  // displayName matches what discoverPackages derives from package.json, and
  // records are saved in displayName order so hydration keeps the layout.
  records.sort((a, b) => a.displayName.localeCompare(b.displayName));
  for (const record of records) {
    if (specs.find(({ id }) => id === record.id).quarantined) {
      await quarantineRecord(projectRoot, record);
    }
  }
  await saveManifestAndSidecars(projectRoot, {
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records,
  });

  return { projectRoot, records, commands: registerCommands() };
}

// Byte-for-byte snapshot of every file in the project tree. Every command save
// refreshes the manifest's top-level updatedAt stamp even on a no-op, so that
// one line is normalized; all other bytes and the full path list must match.
async function snapshotProject(projectRoot) {
  const files = {};
  async function walk(dir) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (path === getManifestPath(projectRoot)) {
        files[relative(projectRoot, path)] = (await readFile(path, "utf8")).replace(/^updatedAt:.*$/m, "updatedAt: <stamp>");
      } else {
        files[relative(projectRoot, path)] = await readFile(path);
      }
    }
  }
  await walk(projectRoot);
  return files;
}

function makeCtx(projectRoot, { hasUI = true, selectResult } = {}) {
  const calls = { select: [], confirm: [], notify: [] };
  return {
    calls,
    ctx: {
      cwd: projectRoot,
      hasUI,
      ui: {
        select: async (title, options) => {
          calls.select.push({ title, options });
          return selectResult ? selectResult(options) : undefined;
        },
        confirm: async (title, message) => {
          calls.confirm.push({ title, message });
          return true;
        },
        notify: (message, type) => {
          calls.notify.push({ message, type });
        },
      },
    },
  };
}

const INTERACTIVE_COMMANDS = ["retention:restore", "retention:purge", "retention:pin", "retention:unpin"];

// One candidate per command: gamma is quarantined (restore/purge), alpha is
// active and unpinned (pin), beta is active and pinned (unpin).
const FULL_SPECS = [
  { id: "alpha-extension" },
  { id: "beta-extension", pinned: true },
  { id: "gamma-extension", quarantined: true },
];

const EXPECTED_CANDIDATE = {
  "retention:restore": /pi-gamma-extension · extension · quarantined · free/,
  "retention:purge": /pi-gamma-extension · extension · quarantined · free/,
  "retention:pin": /pi-alpha-extension · extension · active · free/,
  "retention:unpin": /pi-beta-extension · extension · active · pin/,
};

async function assertNoOp(projectRoot, commands, commandName, ctx, calls) {
  const before = await snapshotProject(projectRoot);
  await commands.get(commandName).handler("", ctx);
  assert.deepEqual(await snapshotProject(projectRoot), before, `${commandName} must leave every file unchanged`);
  assert.deepEqual(calls.confirm, [], `${commandName} must not ask for confirmation`);
  assert.deepEqual(calls.notify, [], `${commandName} must not report success`);
}

test("cancelled selection leaves restore, purge, pin, and unpin state untouched", async (t) => {
  const { projectRoot, commands } = await setupProject(t, FULL_SPECS);

  for (const commandName of INTERACTIVE_COMMANDS) {
    const { ctx, calls } = makeCtx(projectRoot, { selectResult: () => undefined });
    await assertNoOp(projectRoot, commands, commandName, ctx, calls);
    assert.equal(calls.select.length, 1, `${commandName} should prompt exactly once`);
    assert.equal(calls.select[0].options.length, 1);
    assert.match(calls.select[0].options[0], EXPECTED_CANDIDATE[commandName]);
  }

  // Explicit no-purge evidence: the quarantined record and its trash copy stay.
  const manifest = await loadManifest(projectRoot);
  const gamma = manifest.records.find(({ id }) => id === "gamma-extension");
  assert.equal(gamma.state, "quarantined");
  assert.ok(gamma.quarantinePath);
  assert.deepEqual((await readdir(gamma.quarantinePath)).sort(), [".pi-retention.yaml", "artifact.txt", "package.json"]);
  assert.equal((await readdir(getTrashDir(projectRoot))).length, 1);
});

test("a selection label outside the option list is treated as a cancel", async (t) => {
  const { projectRoot, commands } = await setupProject(t, FULL_SPECS);

  for (const commandName of INTERACTIVE_COMMANDS) {
    const { ctx, calls } = makeCtx(projectRoot, { selectResult: () => "not one of the offered labels" });
    await assertNoOp(projectRoot, commands, commandName, ctx, calls);
    assert.equal(calls.select.length, 1, `${commandName} should prompt exactly once`);
  }
});

test("headless context skips the selection prompt entirely for every interactive command", async (t) => {
  const { projectRoot, commands } = await setupProject(t, FULL_SPECS);

  for (const commandName of INTERACTIVE_COMMANDS) {
    const { ctx, calls } = makeCtx(projectRoot, { hasUI: false });
    await assertNoOp(projectRoot, commands, commandName, ctx, calls);
    assert.deepEqual(calls.select, [], `${commandName} must not prompt without UI`);
  }
});

test("empty candidate lists skip the selection prompt and change nothing", async (t) => {
  // Only a pinned active record: restore, purge, and pin have no candidates.
  const pinnedOnly = await setupProject(t, [{ id: "pinned-extension", pinned: true }]);
  for (const commandName of ["retention:restore", "retention:purge", "retention:pin"]) {
    const { ctx, calls } = makeCtx(pinnedOnly.projectRoot);
    await assertNoOp(pinnedOnly.projectRoot, pinnedOnly.commands, commandName, ctx, calls);
    assert.deepEqual(calls.select, [], `${commandName} must not prompt with an empty candidate list`);
  }

  // Only an unpinned active record: unpin has no candidates.
  const unpinnedOnly = await setupProject(t, [{ id: "free-extension" }]);
  const { ctx, calls } = makeCtx(unpinnedOnly.projectRoot);
  await assertNoOp(unpinnedOnly.projectRoot, unpinnedOnly.commands, "retention:unpin", ctx, calls);
  assert.deepEqual(calls.select, [], "retention:unpin must not prompt with an empty candidate list");
});
