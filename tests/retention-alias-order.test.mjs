import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const { addDays, packageAliases, syncRecordUsage } = await import("../lib/retention.ts");

// Fixed ISO clock. Every expected timestamp below derives from these constants,
// so no assertion depends on the wall clock.
const NOW = "2026-06-14T08:00:00.000Z";
const LAST_USED_AT = "2026-02-01T12:30:00.000Z";
const DUE_AT = "2026-03-10T12:30:00.000Z";
const QUARANTINED_LAST_USED_AT = "2026-01-05T06:15:00.000Z";
const QUARANTINED_DUE_AT = "2026-01-16T06:15:00.000Z";
const ACTIVE_TTL_DAYS = 37;
const QUARANTINED_TTL_DAYS = 11;
// NOW + ACTIVE_TTL_DAYS UTC days.
const RESYNCED_DUE_AT = "2026-07-21T08:00:00.000Z";

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-retention-alias-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeRecord(root, overrides = {}) {
  return {
    id: "pi-x",
    kind: "extension",
    packageName: "pi-x",
    displayName: "pi-x",
    rootPath: join(root, "local", "pi-x"),
    ttlDays: ACTIVE_TTL_DAYS,
    usageCount: 4,
    lastUsedAt: LAST_USED_AT,
    dueAt: DUE_AT,
    pinned: false,
    state: "active",
    ...overrides,
  };
}

// The quarantined namesake of `makeRecord`: a scoped package tracked from a
// directory whose basename is the plain package name, so its slugified display
// name and its root basename add "pi-x" to its alias list too.
function makeScopedQuarantinedRecord(root) {
  return makeRecord(root, {
    id: "scope-pi-x",
    packageName: "@scope/pi-x",
    displayName: "@scope/pi-x",
    rootPath: join(root, "scoped", "pi-x"),
    ttlDays: QUARANTINED_TTL_DAYS,
    usageCount: 9,
    lastUsedAt: QUARANTINED_LAST_USED_AT,
    dueAt: QUARANTINED_DUE_AT,
    state: "quarantined",
    quarantinePath: join(root, ".pi-retention-trash", "scope-pi-x-2026-05-01T00-00-00-000Z"),
  });
}

function makeManifest(records) {
  return {
    version: 1,
    updatedAt: LAST_USED_AT,
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records,
  };
}

function sharedAliases(left, right) {
  const rightAliases = new Set(packageAliases(right));
  return packageAliases(left).filter((alias) => rightAliases.has(alias));
}

function assertUsageUntouched(record, expected) {
  assert.equal(record.usageCount, expected.usageCount);
  assert.equal(record.lastUsedAt, expected.lastUsedAt);
  assert.equal(record.dueAt, expected.dueAt);
  assert.equal(record.state, expected.state);
}

test("packageAliases collides between a scoped package and its plain namesake", async (t) => {
  const root = await tempRoot(t);
  const scoped = makeScopedQuarantinedRecord(root);
  const plain = makeRecord(root);

  // The scoped record keeps its full name and its slugified display name, and
  // its root basename is the plain package name.
  assert.deepEqual(packageAliases(scoped), ["@scope/pi-x", "scope-pi-x", "pi-x"]);
  // The plain record collapses to its own name plus the pi--stripped short name.
  assert.deepEqual(packageAliases(plain), ["pi-x", "x"]);
  assert.deepEqual(sharedAliases(scoped, plain), ["pi-x"]);
});

test("packageAliases collides between two display names that slugify equal", async (t) => {
  const root = await tempRoot(t);
  const first = makeRecord(root, {
    id: "alpha-toolkit",
    packageName: "pi-alpha-toolkit",
    displayName: "Alpha Toolkit",
    rootPath: join(root, "first", "toolkit-one"),
  });
  const second = makeRecord(root, {
    id: "vendor-alpha-toolkit",
    packageName: "@vendor/alpha-toolkit",
    displayName: "Alpha Toolkit!",
    rootPath: join(root, "second", "toolkit-two"),
  });

  assert.deepEqual(packageAliases(first), ["pi-alpha-toolkit", "alpha-toolkit", "toolkit-one"]);
  assert.deepEqual(packageAliases(second), [
    "@vendor/alpha-toolkit",
    "alpha-toolkit",
    "toolkit-two",
  ]);
  // Different display names and different roots, one shared slugified alias.
  assert.deepEqual(sharedAliases(first, second), ["alpha-toolkit"]);
});

// `syncRecordUsage` picks the first alias match in manifest order (`find()`) and
// applies the active-state guard to that single record, so a quarantined record
// listed before its active namesake swallows the tool call. These tests pin that
// shipped ordering; preferring the active match is separate work (SEED-21).
for (const toolName of ["pi-x", "pi-x:run", "pi-x/run"]) {
  test(`syncRecordUsage returns undefined when the quarantined namesake precedes the active record (${toolName})`, async (t) => {
    const root = await tempRoot(t);
    const quarantined = makeScopedQuarantinedRecord(root);
    const active = makeRecord(root);
    const manifest = makeManifest([quarantined, active]);
    const before = structuredClone(manifest);

    const matched = await syncRecordUsage(manifest, toolName, NOW);

    assert.equal(matched, undefined);
    // Neither record moves: not the quarantined match, not the active namesake
    // that shares the alias.
    assertUsageUntouched(active, {
      usageCount: 4,
      lastUsedAt: LAST_USED_AT,
      dueAt: DUE_AT,
      state: "active",
    });
    assertUsageUntouched(quarantined, {
      usageCount: 9,
      lastUsedAt: QUARANTINED_LAST_USED_AT,
      dueAt: QUARANTINED_DUE_AT,
      state: "quarantined",
    });
    assert.deepEqual(manifest, before);
  });
}

test("syncRecordUsage bumps only the leading active record when it precedes the quarantined namesake", async (t) => {
  const root = await tempRoot(t);
  const quarantined = makeScopedQuarantinedRecord(root);
  const active = makeRecord(root);
  const manifest = makeManifest([active, quarantined]);

  const matched = await syncRecordUsage(manifest, "pi-x:run", NOW);

  assert.equal(matched, active);
  assert.equal(matched.usageCount, 5);
  assert.equal(matched.lastUsedAt, NOW);
  assert.equal(matched.dueAt, addDays(NOW, ACTIVE_TTL_DAYS));
  assert.equal(matched.dueAt, RESYNCED_DUE_AT);
  assert.equal(matched.state, "active");
  // Exactly one increment for the whole manifest: the trailing quarantined
  // namesake keeps its own usage, timestamps, and state.
  assertUsageUntouched(quarantined, {
    usageCount: 9,
    lastUsedAt: QUARANTINED_LAST_USED_AT,
    dueAt: QUARANTINED_DUE_AT,
    state: "quarantined",
  });
  assert.equal(
    manifest.records.reduce((total, record) => total + record.usageCount, 0),
    14,
  );
});
