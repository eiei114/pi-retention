import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const {
  PACKAGE_NAME,
  SELF_PROTECTION_NOTE,
  SELF_ROOT,
  applySelfProtectionNote,
  discoverPackages,
  hydrateManifest,
  initializeProject,
  isStartupCandidate,
  loadProjectRetention,
  loadSyncedProjectRetention,
  parsePackageMetadata,
  saveManifest,
  saveManifestAndSidecars,
  selectOldestExpiredRecord,
} = await import("../lib/retention.ts");

test("parsePackageMetadata prefers package name and detects skills", () => {
  assert.deepEqual(parsePackageMetadata({ name: "pi-demo" }, "/tmp/demo"), {
    packageName: "pi-demo",
    kind: "extension",
  });
  assert.deepEqual(parsePackageMetadata({ name: "pi-skill", pi: { skills: ["./skills/demo"] } }, "/tmp/skill"), {
    packageName: "pi-skill",
    kind: "skill",
  });
  assert.deepEqual(parsePackageMetadata(undefined, "/tmp/fallback"), {
    packageName: "fallback",
    kind: "extension",
  });
});

test("discoverPackages reads package metadata once per local root", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-discovery-"));
  const packageRoot = join(projectRoot, "packages", "demo-skill");
  await mkdir(join(projectRoot, ".pi"), { recursive: true });
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(projectRoot, ".pi", "settings.json"),
    JSON.stringify({ packages: ["./packages/demo-skill"] }),
    "utf8",
  );
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: "pi-demo-skill", pi: { skills: ["./skills/demo"] } }),
    "utf8",
  );

  const discoveries = await discoverPackages(projectRoot);
  assert.equal(discoveries.length, 1);
  assert.equal(discoveries[0].packageName, "pi-demo-skill");
  assert.equal(discoveries[0].kind, "skill");
  assert.equal(discoveries[0].entry, "./packages/demo-skill");
});

test("discoverPackages keeps malformed metadata beside a valid skill package without rewriting settings", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-discovery-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const settingsPath = join(projectRoot, ".pi", "settings.json");
  const settings = '{\n  "packages": ["./packages/malformed", "./packages/valid"]\n}\n';
  await mkdir(join(projectRoot, ".pi"));
  await writeFile(settingsPath, settings, "utf8");

  for (const [directory, metadata] of [
    ["malformed", { name: 42, pi: { skills: "./skills/demo" } }],
    ["valid", { name: "  pi-demo-skill  ", pi: { skills: ["./skills/demo"] } }],
  ]) {
    const packageRoot = join(projectRoot, "packages", directory);
    await mkdir(packageRoot, { recursive: true });
    await writeFile(join(packageRoot, "package.json"), JSON.stringify(metadata), "utf8");
  }

  const discoveries = await discoverPackages(projectRoot);
  assert.deepEqual(discoveries.map(({ entry, packageName, kind }) => ({ entry, packageName, kind })), [
    { entry: "./packages/malformed", packageName: "malformed", kind: "extension" },
    { entry: "./packages/valid", packageName: "pi-demo-skill", kind: "skill" },
  ]);
  assert.equal(await readFile(settingsPath, "utf8"), settings);
});

test("discoverPackages skips roots whose package.json is not valid JSON and hydration still completes", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-discovery-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const settingsPath = join(projectRoot, ".pi", "settings.json");
  const settings = '{\n  "packages": ["./packages/broken", "./packages/missing", "./packages/valid"]\n}\n';
  await mkdir(join(projectRoot, ".pi"));
  await writeFile(settingsPath, settings, "utf8");

  const brokenRoot = join(projectRoot, "packages", "broken");
  await mkdir(brokenRoot, { recursive: true });
  await writeFile(join(brokenRoot, "package.json"), '{ "name": "pi-broken", ', "utf8");
  await mkdir(join(projectRoot, "packages", "missing"), { recursive: true });
  const validRoot = join(projectRoot, "packages", "valid");
  await mkdir(validRoot, { recursive: true });
  await writeFile(
    join(validRoot, "package.json"),
    JSON.stringify({ name: "pi-demo-skill", pi: { skills: ["./skills/demo"] } }),
    "utf8",
  );

  const discoveries = await discoverPackages(projectRoot);
  assert.deepEqual(discoveries.map(({ entry, packageName, kind }) => ({ entry, packageName, kind })), [
    { entry: "./packages/valid", packageName: "pi-demo-skill", kind: "skill" },
  ]);

  const loaded = await loadProjectRetention(projectRoot);
  assert.deepEqual(
    loaded.records.map(({ packageName, kind, rootPath }) => ({ packageName, kind, rootPath })),
    [{ packageName: "pi-demo-skill", kind: "skill", rootPath: validRoot }],
  );

  const initialized = await initializeProject(projectRoot);
  assert.deepEqual(
    initialized.records.map(({ packageName, kind, rootPath }) => ({ packageName, kind, rootPath })),
    [{ packageName: "pi-demo-skill", kind: "skill", rootPath: validRoot }],
  );
  assert.equal(await readFile(settingsPath, "utf8"), settings);
});

test("loadSyncedProjectRetention bumps usage for the package alias", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-sync-"));
  const manifest = {
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [
      {
        id: "self",
        kind: "extension",
        packageName: PACKAGE_NAME,
        displayName: PACKAGE_NAME,
        rootPath: projectRoot,
        ttlDays: 90,
        usageCount: 2,
        lastUsedAt: "2026-01-01T00:00:00.000Z",
        dueAt: "2026-04-01T00:00:00.000Z",
        pinned: false,
        state: "active",
      },
    ],
  };

  await saveManifestAndSidecars(projectRoot, manifest);
  const synced = await loadSyncedProjectRetention(projectRoot, PACKAGE_NAME);
  const record = synced.records.find((entry) => entry.packageName === PACKAGE_NAME);

  assert.equal(record?.usageCount, 3);
});

function selfProtectedRecord(overrides = {}) {
  return {
    id: "pi-retention",
    kind: "extension",
    packageName: PACKAGE_NAME,
    displayName: PACKAGE_NAME,
    rootPath: SELF_ROOT,
    ttlDays: 90,
    usageCount: 0,
    lastUsedAt: "2026-01-01T00:00:00.000Z",
    dueAt: "2026-01-01T00:00:00.000Z",
    pinned: false,
    state: "active",
    ...overrides,
  };
}

test("applySelfProtectionNote appends the marker once and preserves user segments", () => {
  assert.equal(applySelfProtectionNote(undefined), SELF_PROTECTION_NOTE);
  assert.equal(applySelfProtectionNote(""), SELF_PROTECTION_NOTE);
  assert.equal(applySelfProtectionNote("keep me"), `keep me; ${SELF_PROTECTION_NOTE}`);
  assert.equal(applySelfProtectionNote(`keep me; ${SELF_PROTECTION_NOTE}`), `keep me; ${SELF_PROTECTION_NOTE}`);
  assert.equal(
    applySelfProtectionNote(`${SELF_PROTECTION_NOTE}; keep me`),
    `${SELF_PROTECTION_NOTE}; keep me`,
  );
  assert.equal(
    applySelfProtectionNote(`keep me; ${SELF_PROTECTION_NOTE}; ${SELF_PROTECTION_NOTE}`),
    `keep me; ${SELF_PROTECTION_NOTE}`,
  );
});

test("hydration keeps the self-protection marker idempotent across a persisted manifest", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-self-protection-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const otherRoot = join(projectRoot, "packages", "other");
  await mkdir(join(projectRoot, ".pi"), { recursive: true });
  await mkdir(otherRoot, { recursive: true });
  await writeFile(
    join(projectRoot, ".pi", "settings.json"),
    JSON.stringify({ packages: [SELF_ROOT, "./packages/other"] }),
    "utf8",
  );
  await writeFile(join(otherRoot, "package.json"), JSON.stringify({ name: "pi-other" }), "utf8");

  const userNote = "hand-maintained root";
  const otherNote = "unrelated user note";
  // Persist only the project manifest: the self record must not gain a sidecar
  // inside the real extension checkout this fixture runs from.
  const sidecarBefore = await stat(join(SELF_ROOT, ".pi-retention.yaml")).catch(() => undefined);
  await saveManifest(projectRoot, {
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [
      selfProtectedRecord({ notes: userNote }),
      {
        id: "other",
        kind: "extension",
        packageName: "pi-other",
        displayName: "pi-other",
        rootPath: otherRoot,
        ttlDays: 90,
        usageCount: 0,
        lastUsedAt: "2026-01-01T00:00:00.000Z",
        dueAt: "2026-01-01T00:00:00.000Z",
        pinned: false,
        state: "active",
        notes: otherNote,
      },
    ],
  });

  const first = await hydrateManifest(projectRoot);
  const selfFirst = first.records.find((record) => record.rootPath === SELF_ROOT);
  assert.equal(selfFirst?.notes, `${userNote}; ${SELF_PROTECTION_NOTE}`);
  assert.equal(selfFirst?.pinned, true);
  assert.equal(selfFirst?.notes.split(SELF_PROTECTION_NOTE).length - 1, 1);
  assert.equal(first.records.find((record) => record.packageName === "pi-other")?.notes, otherNote);
  assert.equal(isStartupCandidate(selfFirst), false);
  assert.equal(selectOldestExpiredRecord(first.records, "2026-02-01T00:00:00.000Z")?.packageName, "pi-other");

  await saveManifest(projectRoot, first);

  const second = await hydrateManifest(projectRoot);
  const selfSecond = second.records.find((record) => record.rootPath === SELF_ROOT);
  assert.equal(selfSecond?.notes, `${userNote}; ${SELF_PROTECTION_NOTE}`);
  assert.equal(selfSecond?.notes.split(SELF_PROTECTION_NOTE).length - 1, 1);
  assert.equal(selfSecond?.pinned, true);
  assert.equal(second.records.find((record) => record.packageName === "pi-other")?.notes, otherNote);
  assert.equal(isStartupCandidate(selfSecond), false);

  const sidecarAfter = await stat(join(SELF_ROOT, ".pi-retention.yaml")).catch(() => undefined);
  assert.equal(sidecarAfter?.mtimeMs, sidecarBefore?.mtimeMs);
});
