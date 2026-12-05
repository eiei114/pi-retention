import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { parse as parseYaml } from "yaml";
import test from "node:test";

const {
  addDays,
  getLogPath,
  getSidecarPath,
  getTrashDir,
  loadManifest,
  quarantineRecord,
  restoreRecord,
  purgeRecord,
  saveManifestAndSidecars,
  SELF_ROOT,
} = await import("../lib/retention.ts");
const { default: registerExtension } = await import("../extensions/index.ts");

function activeRecord(overrides = {}) {
  return {
    id: "demo-extension",
    kind: "extension",
    packageName: "pi-demo-extension",
    displayName: "Demo Extension",
    rootPath: "/tmp/demo-extension",
    ttlDays: 90,
    usageCount: 2,
    lastUsedAt: "2026-01-01T00:00:00.000Z",
    dueAt: "2026-04-01T00:00:00.000Z",
    pinned: false,
    state: "active",
    ...overrides,
  };
}

async function readSettings(projectRoot) {
  return JSON.parse(await readFile(join(projectRoot, ".pi", "settings.json"), "utf8"));
}

async function assertPathMissing(path) {
  await assert.rejects(access(path), (error) => error.code === "ENOENT");
}

async function readSidecar(path) {
  return parseYaml(await readFile(getSidecarPath(path), "utf8"));
}

test("quarantine, restore, and purge keep the package, sidecar, and log in sync", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-lifecycle-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const packageEntry = "./packages/demo-extension";
  const packageRoot = join(projectRoot, "packages", "demo-extension");
  const markerPath = join(packageRoot, "artifact.txt");
  const settingsPath = join(projectRoot, ".pi", "settings.json");
  const manifestPath = join(projectRoot, ".pi", ".pi-retention-project.yaml");
  const record = activeRecord({ rootPath: packageRoot, originalPackageEntry: packageEntry });
  const manifestContents = JSON.stringify({
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [record],
  }, null, 2) + "\n";

  await mkdir(join(projectRoot, ".pi"), { recursive: true });
  await mkdir(packageRoot, { recursive: true });
  await writeFile(markerPath, "artifact survives restore", "utf8");
  await writeFile(settingsPath, JSON.stringify({ packages: [packageEntry, "./packages/other"] }, null, 2), "utf8");
  await writeFile(manifestPath, manifestContents, "utf8");

  await quarantineRecord(projectRoot, record);

  const firstTrashPath = record.quarantinePath;
  assert.equal(record.state, "quarantined");
  assert.ok(firstTrashPath);
  assert.equal(dirname(firstTrashPath), getTrashDir(projectRoot));
  assert.match(basename(firstTrashPath), /^demo-extension-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
  await assertPathMissing(packageRoot);
  assert.equal(await readFile(join(firstTrashPath, "artifact.txt"), "utf8"), "artifact survives restore");
  assert.deepEqual((await readSettings(projectRoot)).packages, ["./packages/other"]);

  const quarantinedSidecar = await readSidecar(firstTrashPath);
  assert.equal(quarantinedSidecar.state, "quarantined");
  assert.equal(quarantinedSidecar.quarantinePath, firstTrashPath);

  // A different package may have appeared at the original path since quarantine.
  await mkdir(packageRoot);
  const replacementPath = join(packageRoot, "replacement.txt");
  await writeFile(replacementPath, "leave the replacement alone", "utf8");
  const recordBeforeRefusal = { ...record };
  const trashFilesBeforeRefusal = (await readdir(firstTrashPath)).sort();
  const unchangedPaths = [
    replacementPath,
    join(firstTrashPath, "artifact.txt"),
    getSidecarPath(firstTrashPath),
    settingsPath,
    manifestPath,
    getLogPath(projectRoot),
  ];
  const beforeRefusal = await Promise.all(unchangedPaths.map((path) => readFile(path)));

  await assert.rejects(() => restoreRecord(projectRoot, record), {
    message: `Cannot restore: destination already exists: ${packageRoot}`,
  });
  assert.deepEqual(record, recordBeforeRefusal);
  assert.deepEqual(await readdir(packageRoot), ["replacement.txt"]);
  assert.deepEqual((await readdir(firstTrashPath)).sort(), trashFilesBeforeRefusal);
  assert.deepEqual(await Promise.all(unchangedPaths.map((path) => readFile(path))), beforeRefusal);
  await rm(packageRoot, { recursive: true });

  const beforeRestore = Date.now();
  await restoreRecord(projectRoot, record);
  const afterRestore = Date.now();

  assert.equal(record.state, "active");
  assert.equal(record.quarantinePath, undefined);
  assert.ok(Date.parse(record.lastUsedAt) >= beforeRestore);
  assert.ok(Date.parse(record.lastUsedAt) <= afterRestore);
  assert.equal(record.dueAt, addDays(record.lastUsedAt, record.ttlDays));
  assert.equal(await readFile(markerPath, "utf8"), "artifact survives restore");
  await assertPathMissing(firstTrashPath);
  assert.deepEqual((await readSettings(projectRoot)).packages, ["./packages/other", packageEntry]);

  const restoredSidecar = await readSidecar(packageRoot);
  assert.equal(restoredSidecar.state, "active");
  assert.equal(restoredSidecar.quarantinePath, undefined);
  assert.equal(restoredSidecar.lastUsedAt, record.lastUsedAt);
  assert.equal(restoredSidecar.dueAt, record.dueAt);

  // Restore reactivates the record; quarantine it again to exercise the purge branch.
  await quarantineRecord(projectRoot, record);
  const purgePath = record.quarantinePath;
  assert.ok(purgePath);
  await assertPathMissing(packageRoot);
  const settingsBeforePurge = await readFile(settingsPath, "utf8");
  const manifestBeforePurge = await readFile(manifestPath, "utf8");

  await purgeRecord(projectRoot, record);

  await assertPathMissing(purgePath);
  assert.equal(await readFile(settingsPath, "utf8"), settingsBeforePurge);
  assert.equal(await readFile(manifestPath, "utf8"), manifestBeforePurge);

  const logEntries = (await readFile(getLogPath(projectRoot), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(logEntries.map(({ event }) => event), ["confirm", "restore", "confirm", "purge"]);
});

test("quarantine still rejects the self-protected root", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-self-root-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  await assert.rejects(
    () => quarantineRecord(projectRoot, activeRecord({ rootPath: SELF_ROOT, packageName: "pi-retention" })),
    /self-protected roots cannot be quarantined/,
  );
});

test("retention:restore and retention:purge offer exactly the quarantined records", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-quarantined-candidates-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const activeEntry = "./packages/active-extension";
  const quarantinedEntry = "./packages/quarantined-extension";
  const activeRoot = join(projectRoot, "packages", "active-extension");
  const quarantinedRoot = join(projectRoot, "packages", "quarantined-extension");
  const settingsPath = join(projectRoot, ".pi", "settings.json");
  const active = activeRecord({
    id: "active-extension",
    packageName: "pi-active-extension",
    displayName: "Active Extension",
    rootPath: activeRoot,
    originalPackageEntry: activeEntry,
  });
  const quarantined = activeRecord({
    id: "quarantined-extension",
    packageName: "pi-quarantined-extension",
    displayName: "Quarantined Extension",
    rootPath: quarantinedRoot,
    originalPackageEntry: quarantinedEntry,
  });

  await mkdir(join(projectRoot, ".pi"), { recursive: true });
  await mkdir(activeRoot, { recursive: true });
  await mkdir(quarantinedRoot, { recursive: true });
  await writeFile(join(activeRoot, "package.json"), JSON.stringify({ name: active.packageName }), "utf8");
  await writeFile(join(quarantinedRoot, "package.json"), JSON.stringify({ name: quarantined.packageName }), "utf8");
  await writeFile(settingsPath, JSON.stringify({ packages: [activeEntry, quarantinedEntry] }, null, 2), "utf8");

  await quarantineRecord(projectRoot, quarantined);
  await saveManifestAndSidecars(projectRoot, {
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [active, quarantined],
  });

  const commands = new Map();
  registerExtension({
    on: () => {},
    registerCommand: (name, command) => commands.set(name, command),
  });

  const selections = [];
  const ctx = {
    cwd: projectRoot,
    hasUI: true,
    ui: {
      select: async (title, options) => {
        selections.push({ title, options });
        return options[0];
      },
      confirm: async () => true,
      notify: () => {},
    },
  };
  const quarantinedLabel = `Quarantined Extension · extension · quarantined · free · ${quarantinedRoot}`;

  await commands.get("retention:restore").handler("", ctx);

  assert.equal(selections.length, 1);
  assert.match(selections[0].title, /Restore/);
  assert.deepEqual(selections[0].options, [quarantinedLabel]);
  let manifest = await loadManifest(projectRoot);
  assert.equal(manifest.records.find(({ id }) => id === quarantined.id).state, "active");
  assert.equal(manifest.records.find(({ id }) => id === active.id).state, "active");
  await access(quarantinedRoot);

  // Quarantine again so purge has a candidate; the active record must stay off the list.
  manifest = await loadManifest(projectRoot);
  await quarantineRecord(projectRoot, manifest.records.find(({ id }) => id === quarantined.id));
  await saveManifestAndSidecars(projectRoot, manifest);

  await commands.get("retention:purge").handler("", ctx);

  assert.equal(selections.length, 2);
  assert.match(selections[1].title, /Purge/);
  assert.deepEqual(selections[1].options, [quarantinedLabel]);
  manifest = await loadManifest(projectRoot);
  assert.deepEqual(manifest.records.map(({ id }) => id), [active.id]);
  await access(activeRoot);
});
