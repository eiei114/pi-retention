import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stringify as stringifyYaml } from "yaml";
import test from "node:test";

const {
  DEFAULT_SKILL_TTL_DAYS,
  createRecordFromDiscovery,
  getKindDefaults,
  getSidecarPath,
  hydrateManifest,
  normalizeRootPath,
  saveManifest,
} = await import("../lib/retention.ts");

// Fixed ISO clock. Every expected timestamp below is derived from these
// constants, so no assertion depends on the wall clock.
const SIDECAR_LAST_USED_AT = "2026-01-05T00:00:00.000Z";
const SIDECAR_TTL_DAYS = 7;
// SIDECAR_LAST_USED_AT + 7 UTC days.
const SIDECAR_DUE_AT = "2026-01-12T00:00:00.000Z";
const MANIFEST_LAST_USED_AT = "2026-02-01T00:00:00.000Z";
const MANIFEST_TTL_DAYS = 30;
// MANIFEST_LAST_USED_AT + 30 UTC days.
const MANIFEST_DUE_AT = "2026-03-03T00:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;

const FIXTURE_ROOT = join(tmpdir(), "pi-retention-record-identity-fixture");

function discovery(overrides = {}) {
  return {
    entry: "./packages/demo-skill",
    rootPath: join(FIXTURE_ROOT, "packages", "demo-skill"),
    packageName: "pi-demo-skill",
    displayName: "pi-demo-skill",
    kind: "skill",
    ...overrides,
  };
}

function manifestRecord(rootPath, overrides = {}) {
  return {
    id: "manifest-id",
    kind: "skill",
    packageName: "pi-demo-skill",
    displayName: "pi-demo-skill",
    rootPath,
    ttlDays: MANIFEST_TTL_DAYS,
    usageCount: 2,
    lastUsedAt: MANIFEST_LAST_USED_AT,
    dueAt: MANIFEST_DUE_AT,
    pinned: false,
    state: "active",
    originalPackageEntry: "./packages/demo-skill",
    ...overrides,
  };
}

// A project whose single local package root is a skill, so discovery reports
// kind "skill" and `getKindDefaults` yields `DEFAULT_SKILL_TTL_DAYS`.
async function setupTrackedProject(t) {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-record-identity-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const packageEntry = "./packages/demo-skill";
  const packageRoot = join(projectRoot, "packages", "demo-skill");
  await mkdir(join(projectRoot, ".pi"), { recursive: true });
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: "pi-demo-skill", pi: { skills: ["./skills/demo"] } }),
    "utf8",
  );
  await writeFile(
    join(projectRoot, ".pi", "settings.json"),
    `${JSON.stringify({ packages: [packageEntry] }, null, 2)}\n`,
    "utf8",
  );

  return { projectRoot, packageEntry, packageRoot };
}

test("createRecordFromDiscovery slugifies the package name into the record id", () => {
  const record = createRecordFromDiscovery(
    discovery({ packageName: "Pi Demo Skill", displayName: "Pi Demo Skill" }),
  );

  assert.equal(record.id, "pi-demo-skill");
  assert.equal(record.packageName, "Pi Demo Skill");
  assert.equal(record.displayName, "Pi Demo Skill");
  assert.equal(record.kind, "skill");
  assert.equal(record.rootPath, normalizeRootPath(discovery().rootPath));
  assert.equal(record.originalPackageEntry, "./packages/demo-skill");
  // No existing record: the kind default is the ttl and usage starts empty.
  assert.equal(record.ttlDays, DEFAULT_SKILL_TTL_DAYS);
  assert.equal(record.ttlDays, getKindDefaults("skill"));
  assert.equal(record.usageCount, 0);
  assert.equal(record.pinned, false);
  assert.equal(record.state, "active");
});

test("createRecordFromDiscovery falls back to the slugified root basename", () => {
  const rootPath = join(FIXTURE_ROOT, "packages", "Demo Skill Root");

  // A package name without slug characters leaves `slugify` empty, so the root
  // basename supplies the id.
  const fallback = createRecordFromDiscovery(
    discovery({ rootPath, packageName: "日本語スキル", displayName: "日本語スキル" }),
  );
  assert.equal(fallback.id, "demo-skill-root");
  assert.equal(fallback.packageName, "日本語スキル");

  // A partially ASCII name is not empty after slugify, so it wins over the
  // basename: `pi-日本語` collapses to `pi`, which two different non-ASCII
  // `pi-*` packages would share.
  const partial = createRecordFromDiscovery(
    discovery({ rootPath, packageName: "pi-日本語", displayName: "pi-日本語" }),
  );
  assert.equal(partial.id, "pi");
});

test("createRecordFromDiscovery keeps an existing id verbatim across rediscovery and rename", () => {
  const rootPath = join(FIXTURE_ROOT, "packages", "demo-skill");
  const first = createRecordFromDiscovery(discovery({ rootPath }), getKindDefaults("skill"), {
    id: "Legacy Id Kept Verbatim",
    ttlDays: SIDECAR_TTL_DAYS,
    usageCount: 3,
    lastUsedAt: SIDECAR_LAST_USED_AT,
  });

  // An existing id is never re-slugified.
  assert.equal(first.id, "Legacy Id Kept Verbatim");

  const renamed = createRecordFromDiscovery(
    discovery({
      rootPath,
      entry: "./packages/renamed-skill",
      packageName: "pi-renamed-skill",
      displayName: "pi-renamed-skill",
    }),
    getKindDefaults("skill"),
    first,
  );

  // Renaming the package keeps the same root's id, so hydration updates the
  // record in place instead of adding a duplicate.
  assert.equal(renamed.id, "Legacy Id Kept Verbatim");
  assert.equal(renamed.rootPath, first.rootPath);
  assert.equal(renamed.packageName, "pi-renamed-skill");
  assert.equal(renamed.displayName, "pi-renamed-skill");
  assert.equal(renamed.originalPackageEntry, "./packages/demo-skill");
  assert.equal(renamed.ttlDays, SIDECAR_TTL_DAYS);
  assert.equal(renamed.usageCount, 3);
  assert.equal(renamed.lastUsedAt, SIDECAR_LAST_USED_AT);
});

test("createRecordFromDiscovery derives dueAt from lastUsedAt plus ttlDays", () => {
  const derived = createRecordFromDiscovery(discovery(), getKindDefaults("skill"), {
    ttlDays: SIDECAR_TTL_DAYS,
    lastUsedAt: SIDECAR_LAST_USED_AT,
  });

  assert.equal(derived.lastUsedAt, SIDECAR_LAST_USED_AT);
  // 2026-01-05 + 7 UTC days, independent of the wall clock.
  assert.equal(derived.dueAt, SIDECAR_DUE_AT);

  const storedDueAt = createRecordFromDiscovery(discovery(), getKindDefaults("skill"), {
    ttlDays: SIDECAR_TTL_DAYS,
    lastUsedAt: SIDECAR_LAST_USED_AT,
    dueAt: MANIFEST_DUE_AT,
  });

  // A stored dueAt is kept verbatim rather than recomputed.
  assert.equal(storedDueAt.dueAt, MANIFEST_DUE_AT);

  // Without stored timestamps the helper reads the current clock, so pin the
  // derivation rule (dueAt - lastUsedAt == ttlDays) instead of an instant.
  const fresh = createRecordFromDiscovery(discovery(), SIDECAR_TTL_DAYS);
  assert.equal(
    new Date(fresh.dueAt).getTime() - new Date(fresh.lastUsedAt).getTime(),
    SIDECAR_TTL_DAYS * DAY_MS,
  );
});

test("hydrateManifest lets the sidecar outrank the project manifest", async (t) => {
  const { projectRoot, packageRoot } = await setupTrackedProject(t);

  await saveManifest(projectRoot, {
    version: 1,
    updatedAt: MANIFEST_LAST_USED_AT,
    defaults: { skillTtlDays: DEFAULT_SKILL_TTL_DAYS, extensionTtlDays: 90 },
    records: [manifestRecord(packageRoot, { notes: "manifest note" })],
  });

  // The sidecar is the last writer inside the artifact root, and it disagrees
  // with the project manifest on every retention field.
  await writeFile(
    getSidecarPath(packageRoot),
    stringifyYaml({
      id: "sidecar-id",
      kind: "extension",
      packageName: "pi-stale-sidecar",
      displayName: "Stale Sidecar",
      rootPath: packageRoot,
      ttlDays: SIDECAR_TTL_DAYS,
      usageCount: 9,
      lastUsedAt: SIDECAR_LAST_USED_AT,
      dueAt: SIDECAR_DUE_AT,
      pinned: true,
      state: "active",
      originalPackageEntry: "./packages/stale-entry",
      notes: "sidecar note",
    }),
    "utf8",
  );

  const hydrated = await hydrateManifest(projectRoot);
  assert.equal(hydrated.records.length, 1);
  const record = hydrated.records[0];

  // Today's merge order: the sidecar beats the project manifest.
  assert.equal(record.ttlDays, SIDECAR_TTL_DAYS);
  assert.equal(record.usageCount, 9);
  assert.equal(record.lastUsedAt, SIDECAR_LAST_USED_AT);
  assert.equal(record.dueAt, SIDECAR_DUE_AT);
  assert.equal(record.pinned, true);
  assert.equal(record.state, "active");
  assert.equal(record.notes, "sidecar note");
  assert.equal(record.originalPackageEntry, "./packages/stale-entry");
  // `id` is not re-pinned from discovery either, so the sidecar's id survives.
  assert.equal(record.id, "sidecar-id");

  // Discovery keeps the identity fields regardless of what the sidecar claims.
  assert.equal(record.packageName, "pi-demo-skill");
  assert.equal(record.displayName, "pi-demo-skill");
  assert.equal(record.kind, "skill");
  assert.equal(record.rootPath, normalizeRootPath(packageRoot));
});

test("hydrateManifest derives dueAt from the winning sidecar timestamps", async (t) => {
  const { projectRoot, packageRoot } = await setupTrackedProject(t);

  // Neither source stores a dueAt, so hydration has to derive it.
  const manifestWithoutDueAt = manifestRecord(packageRoot);
  delete manifestWithoutDueAt.dueAt;
  await saveManifest(projectRoot, {
    version: 1,
    updatedAt: MANIFEST_LAST_USED_AT,
    defaults: { skillTtlDays: DEFAULT_SKILL_TTL_DAYS, extensionTtlDays: 90 },
    records: [manifestWithoutDueAt],
  });
  await writeFile(
    getSidecarPath(packageRoot),
    stringifyYaml({ ttlDays: SIDECAR_TTL_DAYS, usageCount: 9, lastUsedAt: SIDECAR_LAST_USED_AT }),
    "utf8",
  );

  const record = (await hydrateManifest(projectRoot)).records[0];

  assert.equal(record.ttlDays, SIDECAR_TTL_DAYS);
  assert.equal(record.usageCount, 9);
  assert.equal(record.lastUsedAt, SIDECAR_LAST_USED_AT);
  // Derived from the sidecar's lastUsedAt + the sidecar's ttlDays.
  assert.equal(record.dueAt, SIDECAR_DUE_AT);
});

test("hydrateManifest keeps the manifest id and dueAt when the sidecar omits them", async (t) => {
  const { projectRoot, packageRoot } = await setupTrackedProject(t);

  await saveManifest(projectRoot, {
    version: 1,
    updatedAt: MANIFEST_LAST_USED_AT,
    defaults: { skillTtlDays: DEFAULT_SKILL_TTL_DAYS, extensionTtlDays: 90 },
    records: [manifestRecord(packageRoot)],
  });
  // A partial sidecar overrides only the keys it carries.
  await writeFile(
    getSidecarPath(packageRoot),
    stringifyYaml({ ttlDays: SIDECAR_TTL_DAYS, usageCount: 9, lastUsedAt: SIDECAR_LAST_USED_AT }),
    "utf8",
  );

  const record = (await hydrateManifest(projectRoot)).records[0];

  assert.equal(record.id, "manifest-id");
  assert.equal(record.ttlDays, SIDECAR_TTL_DAYS);
  assert.equal(record.usageCount, 9);
  assert.equal(record.lastUsedAt, SIDECAR_LAST_USED_AT);
  // The stored manifest dueAt survives, so the merged record can disagree with
  // its own lastUsedAt + ttlDays. Pinned as today's behaviour, not endorsed.
  assert.equal(record.dueAt, MANIFEST_DUE_AT);
  assert.notEqual(record.dueAt, SIDECAR_DUE_AT);
});
